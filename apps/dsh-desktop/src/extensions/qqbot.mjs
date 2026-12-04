import { writeFileAtomic } from '../atomic-write-adapter.mjs'
import { readFileIfPresent } from '../read-file-if-present.mjs'
import { decryptSafeStorageEnvelope, runSafeStorageTransaction, writeSafeStorageEnvelope } from '../safe-storage-envelope.mjs'
import { EventEmitter } from 'node:events'
import { rm } from 'node:fs/promises'

import { emitBestEffort } from '../best-effort-events.mjs'
import { renderQrDataUrl } from '../optional-integrations.mjs'

export const QQBOT_PACKAGE = '@tencent-connect/dsh-qqbot'
export { reconcileManagedPatch } from '../managed-profile-patch.mjs'
export { mergeQqBotPatch, QQBOT_PATCH_END, QQBOT_PATCH_START, qqBotPatchSection, readQqBotPatchEnabled, setQqBotProfileEnabled } from './qqbot-profile-patch.mjs'

function assertCredentials(credentials) {
  if (
    credentials === null
    || typeof credentials !== 'object'
    || typeof credentials.appId !== 'string'
    || credentials.appId.trim().length === 0
    || typeof credentials.appSecret !== 'string'
    || credentials.appSecret.length === 0
  ) {
    throw new TypeError('QQ Bot credentials are invalid')
  }
  return { appId: credentials.appId.trim(), appSecret: credentials.appSecret }
}

export function maskAppId(appId) {
  const value = String(appId)
  if (value.length <= 4) return '*'.repeat(value.length)
  return `${value.slice(0, 2)}${'*'.repeat(Math.min(8, value.length - 4))}${value.slice(-2)}`
}

export class QqBotCredentialStore {
  constructor({ path, safeStorage }) {
    if (typeof path !== 'string' || path.length === 0) throw new TypeError('credential path is required')
    if (!safeStorage) throw new TypeError('safeStorage is required')
    this.path = path
    this.safeStorage = safeStorage
  }

  async load() {
    const content = await readFileIfPresent(this.path, 'utf8')
    if (content === undefined) return undefined
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('operating-system credential encryption is unavailable')
    }
    try {
      const plaintext = decryptSafeStorageEnvelope(this.safeStorage, content)
      return assertCredentials(JSON.parse(plaintext))
    } catch {
      throw new Error('QQ Bot credential store is invalid')
    }
  }

  #write(path, normalized) {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('operating-system credential encryption is unavailable')
    }
    return writeSafeStorageEnvelope(path, this.safeStorage, JSON.stringify(normalized))
  }

  async save(credentials) {
    const normalized = assertCredentials(credentials)
    return runSafeStorageTransaction(this.path, path => this.#write(path, normalized))
  }

  clear() {
    return runSafeStorageTransaction(this.path, path => rm(path, { force: true }))
  }

  /** Keep the preceding encrypted file available until the binding operation settles. */
  runMutation(perform) {
    return runSafeStorageTransaction(this.path, path => perform(async credentials => {
      const next = credentials === undefined ? undefined : assertCredentials(credentials)
      const previous = await readFileIfPresent(path)
      if (next === undefined) await rm(path, { force: true })
      else await this.#write(path, next)
      return () => previous === undefined ? rm(path, { force: true }) : writeFileAtomic(path, previous, { mode: 0o600 })
    }))
  }
}

export function createQrDataUrl(url) {
  return renderQrDataUrl(url, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 360,
    color: { dark: '#061017ff', light: '#ffffffff' },
  })
}

function errorMessage(error) {
  return String(error instanceof Error ? error.message : error).slice(0, 1_000)
}

class QqBotOperationCanceledError extends Error {
  constructor() {
    super('QQ Bot operation was canceled')
    this.name = 'QqBotOperationCanceledError'
  }
}

function isQqBotOperationCanceled(error) {
  return error instanceof QqBotOperationCanceledError
}

async function rollbackStateChange({ label, error, steps, restartRuntime, restartRequired }) {
  const rollbackErrors = []
  for (const step of [...steps].reverse()) {
    try {
      await step()
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
  }
  if (restartRequired) {
    try {
      await restartRuntime()
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
  }
  if (rollbackErrors.length === 0) return error
  return new Error(
    `${label} failed and rollback failed: ${errorMessage(error)}; ${rollbackErrors.map(errorMessage).join('; ')}`,
    { cause: new AggregateError([error, ...rollbackErrors]) },
  )
}

export class QqBotBindingService extends EventEmitter {
  constructor({
    initialCredentials,
    credentialStore,
    startQrConnect,
    renderQr = createQrDataUrl,
    setProfileEnabled,
    setRuntimeCredentials,
    restartRuntime,
    onEventError = () => {},
  }) {
    super()
    if (typeof credentialStore?.runMutation !== 'function' || typeof startQrConnect !== 'function') {
      throw new TypeError('credentialStore and startQrConnect are required')
    }
    if (typeof onEventError !== 'function') throw new TypeError('onEventError must be a function')
    this.credentials = initialCredentials ? assertCredentials(initialCredentials) : undefined
    this.credentialStore = credentialStore
    this.startQrConnect = startQrConnect
    this.renderQr = renderQr
    this.setProfileEnabled = setProfileEnabled
    this.setRuntimeCredentials = setRuntimeCredentials
    this.restartRuntime = restartRuntime
    this.onEventError = onEventError
    this.binding = false
    this.settling = false
    this.qrImage = undefined
    this.stopQr = undefined
    this.operationPromise = undefined
    this.generation = 0
    this.quiesced = false
    this.disposed = false
  }

  status() {
    return Object.freeze({
      bound: Boolean(this.credentials),
      binding: this.binding,
      pending: this.settling,
      appId: this.credentials ? maskAppId(this.credentials.appId) : undefined,
      qrImage: this.qrImage,
    })
  }

  #publish(type, details = {}) {
    emitBestEffort(
      this,
      'event',
      [Object.freeze({ type, ...details, status: this.status() })],
      (error) => this.onEventError(error),
    )
  }

  #operationIsCurrent(generation) {
    return !this.disposed && !this.quiesced && generation === this.generation
  }

  #assertOperationCurrent(generation) {
    if (!this.#operationIsCurrent(generation)) throw new QqBotOperationCanceledError()
  }

  #trackOperation(operation) {
    this.operationPromise = operation
    void operation.then(
      () => {
        if (this.operationPromise === operation) this.operationPromise = undefined
      },
      () => {
        if (this.operationPromise === operation) this.operationPromise = undefined
      },
    )
    return operation
  }

  #invalidateQr({ publish = false } = {}) {
    const stop = this.stopQr
    const wasBinding = this.binding
    this.binding = false
    this.qrImage = undefined
    this.stopQr = undefined
    this.generation += 1
    try {
      stop?.()
    } catch (error) {
      this.onEventError(error)
    }
    if (publish && wasBinding) this.#publish('canceled')
  }

  start() {
    if (this.disposed || this.quiesced || this.credentials || this.binding || this.settling) return this.status()
    this.binding = true
    this.qrImage = undefined
    const generation = ++this.generation
    const current = () => this.binding && generation === this.generation
    try {
      const connector = this.startQrConnect({
        onQrDisplayed: (url) => {
          void Promise.resolve(this.renderQr(url)).then((image) => {
            if (!current()) return
            this.qrImage = image
            this.#publish('qr')
          }).catch((error) => {
            if (current()) this.#fail(error)
          })
        },
        onQrExpired: () => {
          if (!current()) return
          this.qrImage = undefined
          this.#publish('refreshing')
        },
        onSuccess: (credentials) => {
          if (!current()) return
          this.binding = false
          this.settling = true
          this.qrImage = undefined
          this.stopQr = undefined
          const submitted = Promise.try(() => assertCredentials(credentials?.[0]))
          this.#trackOperation(this.#complete(submitted, generation))
          this.#publish('saving')
        },
        onFailure: (error) => {
          if (current()) this.#fail(error)
        },
      }, {
        displayQrCodeToConsole: false,
        source: 'dsh-desktop',
      })
      if (connector && typeof connector.then === 'function') {
        void Promise.resolve(connector).then((stop) => {
          if (typeof stop !== 'function') throw new TypeError('QQ Bot connector did not return a stop function')
          if (!current()) {
            stop()
            return
          }
          this.stopQr = stop
        }).catch((error) => {
          if (current()) this.#fail(error)
        })
      } else {
        if (typeof connector !== 'function') throw new TypeError('QQ Bot connector did not return a stop function')
        if (!current()) {
          connector()
          return this.status()
        }
        this.stopQr = connector
      }
      if (current()) this.#publish('waiting')
    } catch (error) {
      this.#fail(error)
    }
    return this.status()
  }

  async #changeBinding(next, generation) {
    const previous = this.credentials
    const outcome = await this.credentialStore.runMutation(async replaceCredentials => {
      const rollbackSteps = []
      let restartRequired = false
      try {
        this.#assertOperationCurrent(generation)
        rollbackSteps.push(await replaceCredentials(next))
        this.#assertOperationCurrent(generation)
        const profileChanged = await this.setProfileEnabled(Boolean(next))
        if (profileChanged) {
          restartRequired = true
          rollbackSteps.push(() => this.setProfileEnabled(!next))
        }
        this.#assertOperationCurrent(generation)
        this.setRuntimeCredentials(next)
        restartRequired = true
        rollbackSteps.push(() => this.setRuntimeCredentials(previous))
        this.#assertOperationCurrent(generation)
        this.#publish('restarting')
        this.#assertOperationCurrent(generation)
        await this.restartRuntime()
        this.#assertOperationCurrent(generation)
        this.credentials = next
        return { committed: true }
      } catch (error) {
        const canceled = isQqBotOperationCanceled(error) || !this.#operationIsCurrent(generation)
        const restoredError = await rollbackStateChange({
          label: next ? 'QQ Bot binding' : 'QQ Bot unbind',
          error,
          steps: rollbackSteps,
          restartRuntime: this.restartRuntime,
          restartRequired: restartRequired && !canceled,
        })
        return canceled ? { committed: false } : { committed: false, error: restoredError }
      }
    })
    if (Object.hasOwn(outcome, 'error')) throw outcome.error
    return outcome.committed
  }

  async #complete(submitted, generation) {
    try {
      const committed = await this.#changeBinding(await submitted, generation)
      this.settling = false
      if (committed) this.#publish('bound')
    } catch (error) {
      this.settling = false
      if (this.#operationIsCurrent(generation)) this.#fail(error)
    }
  }

  #fail(error) {
    const stop = this.stopQr
    this.binding = false
    this.settling = false
    this.qrImage = undefined
    this.stopQr = undefined
    this.generation += 1
    stop?.()
    this.#publish('error', { error: error instanceof Error ? error.message : String(error) })
  }

  cancel() {
    if (!this.binding) return this.status()
    this.#invalidateQr({ publish: true })
    return this.status()
  }

  async #unbind(previousOperation) {
    this.settling = true
    await previousOperation?.catch(() => {})
    if (this.quiesced || this.disposed) {
      this.settling = false
      return this.status()
    }
    // The preceding bind clears its own pending state when it settles.
    this.settling = true
    if (this.binding) this.#invalidateQr()
    const generation = this.generation
    try {
      const committed = await this.#changeBinding(undefined, generation)
      this.settling = false
      if (committed) this.#publish('unbound')
      return this.status()
    } catch (error) {
      this.settling = false
      if (!this.#operationIsCurrent(generation)) return this.status()
      throw error
    }
  }

  unbind() {
    const previousOperation = this.operationPromise
    return this.#trackOperation(this.#unbind(previousOperation))
  }

  async quiesce() {
    this.quiesced = true
    this.#invalidateQr()
    const operation = this.operationPromise
    await operation?.catch(() => {})
    this.settling = false
    return this.status()
  }

  resume() {
    if (this.disposed) return false
    this.quiesced = false
    return true
  }

  async dispose() {
    this.disposed = true
    await this.quiesce()
    this.removeAllListeners()
  }
}
