import assert from 'node:assert/strict'
import test from 'node:test'

import { StartupRepairCoordinator } from '../src/startup-repair-coordinator.mjs'

function fakeProvider({ profileName, dshHome = 'C:\\same-home', failures = 0, calls }) {
  let remainingFailures = failures
  return {
    profileName,
    dshHome,
    status: { state: 'stopped' },
    async ensureProfile() {
      calls.push(['ensure', profileName])
    },
    async start() {
      calls.push(['start', profileName])
      if (remainingFailures > 0) {
        remainingFailures -= 1
        this.status = { state: 'crashed' }
        throw new Error('bounded fake startup failure')
      }
      this.status = { state: 'ready', url: `http://127.0.0.1/${profileName}` }
      return this.status.url
    },
    async stop() {
      calls.push(['stop', profileName])
      this.status = { state: 'stopped' }
    },
    async forceStop() {
      calls.push(['force-stop', profileName])
      this.status = { state: 'stopped' }
    },
  }
}

test('full startup retries once then reaches same-home builtins without a model', async () => {
  const calls = []
  const states = []
  const providerRequests = []
  const full = fakeProvider({ profileName: 'desktop', failures: 2, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  const providers = new Map([[full.profileName, full], [builtins.profileName, builtins]])
  let repairCalls = 0
  const coordinator = new StartupRepairCoordinator({
    createProvider: (request) => {
      providerRequests.push(request)
      return providers.get(request.profileName)
    },
    canRepair: async () => false,
    runRepair: async () => { repairCalls += 1; return { status: 'unavailable' } },
    publishState: (state) => states.push(state),
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-builtins')
  assert.equal(result.provider, builtins)
  assert.equal(full.dshHome, builtins.dshHome)
  assert.deepEqual(providerRequests, [
    { profileName: 'desktop', mode: 'full' },
    { profileName: 'desktop-builtins', mode: 'builtins' },
  ])
  assert.deepEqual(calls, [
    ['ensure', 'desktop'],
    ['start', 'desktop'],
    ['stop', 'desktop'],
    ['ensure', 'desktop'],
    ['start', 'desktop'],
    ['stop', 'desktop'],
    ['ensure', 'desktop-builtins'],
    ['start', 'desktop-builtins'],
  ])
  assert.equal(repairCalls, 0)
  assert.deepEqual(states, [
    'starting-full',
    'retrying-full',
    'starting-builtins',
    'ready-builtins',
  ])
})

test('repair availability errors fail closed before the repairing state', async () => {
  const calls = []
  const states = []
  const full = fakeProvider({ profileName: 'desktop', failures: 2, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  let repairCalls = 0
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => { throw new Error('bounded repair availability failure') },
    runRepair: async () => { repairCalls += 1; return { status: 'unavailable' } },
    publishState: (state) => states.push(state),
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-builtins')
  assert.equal(repairCalls, 0)
  assert.equal(states.includes('repairing'), false)
})

test('healthy full startup never creates a fallback provider or calls repair', async () => {
  const calls = []
  const states = []
  const full = fakeProvider({ profileName: 'desktop', calls })
  let repairCalls = 0
  let fallbackCalls = 0
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => {
      if (profileName === 'desktop-builtins') fallbackCalls += 1
      return full
    },
    runRepair: async () => { repairCalls += 1; return { status: 'unavailable' } },
    publishState: (state) => states.push(state),
  })

  assert.throws(() => coordinator.start({ builtinsOnly: 'force' }), /builtinsOnly must be a boolean/u)
  const result = await coordinator.start({ fullAttempts: -1, repairBudget: 'force', repairOutcome: 'execute-shell' })
  assert.equal(result.state, 'ready-full')
  assert.deepEqual(calls, [['ensure', 'desktop'], ['start', 'desktop']])
  assert.equal(repairCalls, 0)
  assert.equal(fallbackCalls, 0)
  assert.deepEqual(states, ['starting-full', 'ready-full'])
})

test('a blocked profile recovery starts builtins without touching the full profile or repair path', async () => {
  const calls = []
  const states = []
  const outcomes = []
  const full = fakeProvider({ profileName: 'desktop', calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  let repairCalls = 0
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => { repairCalls += 1; return true },
    runRepair: async () => { repairCalls += 1; return { status: 'applied' } },
    publishState: (state) => states.push(state),
    onOutcome: async (outcome) => { outcomes.push(outcome) },
  })

  const result = await coordinator.start({ builtinsOnly: true })

  assert.equal(result.state, 'ready-builtins')
  assert.equal(result.recoveryBlocked, true)
  assert.equal(result.fullAttempts, 0)
  assert.deepEqual(calls, [
    ['ensure', 'desktop-builtins'],
    ['start', 'desktop-builtins'],
  ])
  assert.equal(repairCalls, 0)
  assert.deepEqual(states, ['starting-builtins', 'ready-builtins'])
  assert.deepEqual(outcomes, [result])
})

for (const [builtinsOnly, profileName] of [[false, 'desktop'], [true, 'desktop-builtins']]) {
  test(`relocation verification stops ${profileName} after one failed start`, async () => {
    const calls = []
    const coordinator = new StartupRepairCoordinator({
      createProvider: ({ profileName: requested }) => {
        calls.push(['create', requested])
        return fakeProvider({ profileName: requested, failures: requested === profileName ? 1 : 0, calls })
      },
      canRepair: async () => { calls.push(['can-repair']); return true },
      runRepair: async () => { calls.push(['repair']); return { status: 'unavailable' } },
    })

    await assert.rejects(coordinator.start({ builtinsOnly, relocationVerification: true }), /bounded fake startup failure/u)
    assert.deepEqual(calls, [
      ['create', profileName],
      ['ensure', profileName],
      ['start', profileName],
      ['stop', profileName],
    ])
  })
}

test('fallback rejects a different Home instead of creating an isolated session', async () => {
  const calls = []
  const full = fakeProvider({ profileName: 'desktop', failures: 2, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', dshHome: 'D:\\other-home', calls })
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    runRepair: async () => ({ status: 'unavailable' }),
  })

  await assert.rejects(coordinator.start(), /same DSH Home/u)
  assert.equal(calls.some(([operation, profileName]) => operation === 'start' && profileName === 'desktop-builtins'), false)
})

test('applied repair commits only after the repaired full Runtime is ready', async () => {
  const calls = []
  const states = []
  const full = fakeProvider({ profileName: 'desktop', failures: 2, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  let repairInput
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => true,
    runRepair: async (input) => {
      repairInput = input
      calls.push(['repair'])
      return {
        status: 'applied',
        async commit() { calls.push(['commit']) },
        async rollback() { calls.push(['rollback']) },
      }
    },
    publishState: (state) => states.push(state),
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-full')
  assert.equal(result.repaired, true)
  assert.equal(repairInput.fullAttempts, 2)
  assert.equal(repairInput.failures.length, 2)
  assert.equal(repairInput.failures.every(error => error instanceof Error), true)
  assert.deepEqual(calls.slice(-4), [
    ['repair'],
    ['ensure', 'desktop'],
    ['start', 'desktop'],
    ['commit'],
  ])
  assert.equal(calls.some(([operation]) => operation === 'rollback'), false)
  assert.deepEqual(states, ['starting-full', 'retrying-full', 'repairing', 'ready-full'])
})

test('failed repaired full start rolls back before the same-home builtins fallback', async () => {
  const calls = []
  const states = []
  const full = fakeProvider({ profileName: 'desktop', failures: 3, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => true,
    runRepair: async () => ({
      status: 'applied',
      async commit() { calls.push(['commit']) },
      async rollback() { calls.push(['rollback']) },
    }),
    publishState: (state) => states.push(state),
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-builtins')
  assert.equal(calls.some(([operation]) => operation === 'commit'), false)
  assert.ok(calls.findIndex(([operation]) => operation === 'rollback')
    < calls.findIndex(([operation, profileName]) => operation === 'start' && profileName === 'desktop-builtins'))
  assert.deepEqual(states, [
    'starting-full',
    'retrying-full',
    'repairing',
    'rolling-back',
    'starting-builtins',
    'ready-builtins',
  ])
})

test('rollback failure is contained and builtins still becomes ready', async () => {
  const calls = []
  const full = fakeProvider({ profileName: 'desktop', failures: 3, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => true,
    runRepair: async () => ({
      status: 'applied',
      async rollback() {
        calls.push(['rollback'])
        throw new Error('bounded rollback failure')
      },
    }),
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-builtins')
  assert.equal(result.rollbackFailed, true)
})

test('builtins fallback start failure surfaces a dedicated outcome before rejecting', async () => {
  const calls = []
  const outcomes = []
  const full = fakeProvider({ profileName: 'desktop', failures: 2, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', failures: 1, calls })
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => false,
    onOutcome: async (outcome) => { outcomes.push(outcome) },
  })

  await assert.rejects(coordinator.start(), /bounded fake startup failure/u)
  assert.deepEqual(outcomes, [{
    state: 'builtins-start-failed',
    profileName: 'desktop-builtins',
  }])
})

test('a converged builtins fallback publishes its terminal outcome including rollback failure', async () => {
  const calls = []
  const outcomes = []
  const full = fakeProvider({ profileName: 'desktop', failures: 3, calls })
  const builtins = fakeProvider({ profileName: 'desktop-builtins', calls })
  const coordinator = new StartupRepairCoordinator({
    createProvider: ({ profileName }) => profileName === 'desktop' ? full : builtins,
    canRepair: async () => true,
    runRepair: async () => ({
      status: 'applied',
      async rollback() { calls.push(['rollback']); throw new Error('bounded rollback failure') },
    }),
    onOutcome: async (outcome) => { outcomes.push(outcome) },
  })

  const result = await coordinator.start()

  assert.equal(result.state, 'ready-builtins')
  assert.deepEqual(outcomes, [{ state: 'ready-builtins', provider: builtins, fullAttempts: 2, rollbackFailed: true }])
})
