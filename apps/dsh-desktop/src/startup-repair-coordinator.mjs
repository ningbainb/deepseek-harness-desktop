import { MANAGED_DESKTOP_PROFILE_NAMES } from './desktop-profile-identity.mjs'

function assertProvider(provider, profileName) {
  if (
    provider === null
    || typeof provider !== 'object'
    || provider.profileName !== profileName
    || typeof provider.dshHome !== 'string'
    || provider.dshHome.length === 0
    || typeof provider.ensureProfile !== 'function'
    || typeof provider.start !== 'function'
    || typeof provider.stop !== 'function'
  ) {
    throw new TypeError(`startup provider ${profileName} is invalid`)
  }
  return provider
}

export class StartupRepairCoordinator {
  constructor({
    createProvider,
    canRepair = async () => false,
    runRepair = async () => ({ status: 'unavailable' }),
    publishState = () => {},
    publishAttempt = () => {},
    classifyFailure = () => undefined,
    activateProvider = () => {},
    onOutcome = async () => {},
    stopTimeoutMs = 7_500,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
  } = {}) {
    if (typeof createProvider !== 'function') throw new TypeError('startup provider factory is required')
    if (typeof canRepair !== 'function') throw new TypeError('startup repair availability callback must be a function')
    if (typeof runRepair !== 'function') throw new TypeError('startup repair callback must be a function')
    if (
      typeof publishState !== 'function'
      || typeof publishAttempt !== 'function'
      || typeof classifyFailure !== 'function'
      || typeof activateProvider !== 'function'
    ) {
      throw new TypeError('startup coordinator callbacks must be functions')
    }
    if (typeof onOutcome !== 'function') throw new TypeError('startup outcome callback must be a function')
    if (!Number.isInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 60_000) {
      throw new TypeError('startup stop timeout must be between 1 and 60000 milliseconds')
    }
    this.createProvider = createProvider
    this.canRepair = canRepair
    this.runRepair = runRepair
    this.publishState = publishState
    this.publishAttempt = publishAttempt
    this.classifyFailure = classifyFailure
    this.activateProvider = activateProvider
    this.onOutcome = onOutcome
    this.stopTimeoutMs = stopTimeoutMs
    this.schedule = schedule
    this.cancelSchedule = cancelSchedule
    this.operation = undefined
    this.directAttempt = 0
  }

  start({ builtinsOnly = false, relocationVerification = false } = {}) {
    if (typeof builtinsOnly !== 'boolean') throw new TypeError('builtinsOnly must be a boolean')
    if (typeof relocationVerification !== 'boolean') throw new TypeError('relocationVerification must be a boolean')
    if (this.operation !== undefined) return this.operation
    this.operation = relocationVerification ? this.#verifyRelocation(builtinsOnly) : this.#run({ builtinsOnly })
    return this.operation
  }

  async #provider(mode) {
    const profileName = MANAGED_DESKTOP_PROFILE_NAMES[mode]
    const provider = await this.createProvider({ profileName, mode })
    return assertProvider(provider, profileName)
  }

  async #publish(state) {
    await this.publishState(state)
  }

  async #publishAttempt(detail) {
    try {
      await this.publishAttempt(Object.freeze({ ...detail }))
    } catch {
      // Attempt diagnostics are best effort and must never change startup policy.
    }
  }

  async #outcome(detail) {
    try {
      await this.onOutcome(Object.freeze({ ...detail }))
    } catch {
      // Outcome consumers are diagnostics-only and must never change startup policy.
    }
  }

  async #startProvider(provider, {
    phase,
    attempt,
    failureDetails,
  }) {
    const startedAt = Date.now()
    const startupAttempt = this.directAttempt + 1
    this.directAttempt = startupAttempt
    await this.#publishAttempt({
      event: 'started',
      phase,
      attempt,
      startupAttempt,
      directAttempt: startupAttempt,
      profileName: provider.profileName,
    })
    let failurePhase = 'provider-activation'
    try {
      await this.activateProvider(provider)
      failurePhase = 'profile-bootstrap'
      await provider.ensureProfile()
      failurePhase = 'runtime-start'
      await provider.start()
    } catch (error) {
      const failureCategory = await Promise.resolve()
        .then(() => this.classifyFailure(error, {
          phase: failurePhase,
          profileName: provider.profileName,
        }))
        .catch(() => undefined)
      const detail = Object.freeze({
        event: 'failed',
        phase,
        failurePhase,
        attempt,
        startupAttempt,
        directAttempt: startupAttempt,
        profileName: provider.profileName,
        failureCategory: typeof failureCategory === 'string' ? failureCategory : 'UNKNOWN_FATAL',
        durationMs: Math.max(0, Date.now() - startedAt),
      })
      failureDetails?.push(detail)
      await this.#publishAttempt(detail)
      throw error
    }
    await this.#publishAttempt({
      event: 'ready',
      phase,
      attempt,
      startupAttempt,
      directAttempt: startupAttempt,
      profileName: provider.profileName,
      durationMs: Math.max(0, Date.now() - startedAt),
    })
  }

  async #stopProvider(provider) {
    let timeout
    const timedOut = new Promise((resolve) => {
      timeout = this.schedule(() => resolve(true), this.stopTimeoutMs)
      timeout?.unref?.()
    })
    let stopFailed = false
    const stopped = Promise.resolve()
      .then(() => provider.stop())
      .then(() => false, () => { stopFailed = true; return false })
    const needsForce = await Promise.race([stopped, timedOut])
    this.cancelSchedule(timeout)
    if (needsForce === true || stopFailed) {
      if (typeof provider.forceStop !== 'function') {
        throw new Error('runtime provider could not be reclaimed after startup failure')
      }
      await provider.forceStop()
    }
  }

  async #startBuiltins(full, { fullAttempts, rollbackFailed = false, recoveryBlocked = false }) {
    const builtins = await this.#provider('builtins')
    if (builtins.dshHome !== full.dshHome) {
      throw new Error('fallback Runtime must use the same DSH Home')
    }
    await this.#publish('starting-builtins')
    try {
      await this.#startProvider(builtins, {
        phase: 'builtins',
        attempt: 1,
        failureDetails: [],
      })
    } catch (error) {
      // A failed builtins start must stay observable instead of surfacing as an
      // anonymous crash page; consumers log and record it before rethrowing.
      await this.#outcome({
        state: 'builtins-start-failed',
        profileName: builtins.profileName,
        ...(recoveryBlocked ? { recoveryBlocked: true } : {}),
      })
      throw error
    }
    const outcome = Object.freeze({
      state: 'ready-builtins',
      provider: builtins,
      fullAttempts,
      ...(rollbackFailed ? { rollbackFailed: true } : {}),
      ...(recoveryBlocked ? { recoveryBlocked: true } : {}),
    })
    await this.#outcome(outcome)
    await this.#publish('ready-builtins')
    return outcome
  }

  async #verifyRelocation(builtinsOnly) {
    const mode = builtinsOnly ? 'builtins' : 'full'
    const provider = await this.#provider(mode)
    await this.#publish(`starting-${mode}`)
    try {
      await this.#startProvider(provider, { phase: mode, attempt: 1 })
      const outcome = Object.freeze({ state: `ready-${mode}`, provider, fullAttempts: builtinsOnly ? 0 : 1 })
      if (builtinsOnly) await this.#outcome(outcome)
      await this.#publish(outcome.state)
      return outcome
    } catch (error) {
      await this.#stopProvider(provider)
      throw error
    }
  }

  async #run({ builtinsOnly }) {
    const full = await this.#provider('full')
    if (builtinsOnly) {
      return this.#startBuiltins(full, { fullAttempts: 0, recoveryBlocked: true })
    }
    const failures = []
    const failureDetails = []
    await this.#publish('starting-full')
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.#startProvider(full, {
          phase: 'full',
          attempt,
          failureDetails,
        })
        await this.#publish('ready-full')
        return Object.freeze({ state: 'ready-full', provider: full, fullAttempts: attempt })
      } catch (error) {
        failures.push(error)
        await this.#stopProvider(full)
        if (attempt === 1) await this.#publish('retrying-full')
      }
    }

    const repairInput = Object.freeze({
      fullAttempts: 2,
      failureCount: failures.length,
      failures: Object.freeze([...failures]),
      failureDetails: Object.freeze([...failureDetails]),
    })
    const repairAvailable = await Promise.resolve()
      .then(() => this.canRepair(repairInput))
      .then(value => value === true, () => false)
    let repair = { status: 'unavailable', reason: 'model-unavailable' }
    if (repairAvailable) {
      await this.#publish('repairing')
      repair = await this.runRepair(repairInput).catch(() => ({ status: 'failed' }))
    }
    let rollbackFailed = false
    if (repair?.status === 'applied') {
      try {
        await this.#startProvider(full, {
          phase: 'full-repaired',
          attempt: 3,
          failureDetails: [],
        })
        if (typeof repair.commit === 'function') await repair.commit()
        await this.#publish('ready-full')
        return Object.freeze({ state: 'ready-full', provider: full, fullAttempts: 3, repaired: true })
      } catch {
        await this.#stopProvider(full)
        await this.#publish('rolling-back')
        try {
          if (typeof repair.rollback === 'function') await repair.rollback()
        } catch {
          rollbackFailed = true
        }
      }
    }

    return this.#startBuiltins(full, { fullAttempts: 2, rollbackFailed })
  }
}
