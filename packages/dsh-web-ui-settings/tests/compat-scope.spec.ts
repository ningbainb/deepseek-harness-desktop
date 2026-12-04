/** @vitest-environment jsdom */

/**
 * Compatibility scope state machine: the official scope stays authoritative
 * while it serves the namespace; the bridge controller takes over its
 * unavailable state on loopback; writes route to the active transport; and a
 * remote browser (no fetch) keeps the official process-local behavior.
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ConfigForm as SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsScopeSnapshot } from '../src/client/compat-settings-scope.ts'
import { createCompatScope, isLoopbackHostname, WebUiSettingsBinder } from '../src/client/compat-settings-scope.ts'
import { WEB_UI_SETTINGS_BRIDGE_PREFIX } from '../src/protocol.ts'
import { makeBridgeHandlers } from '../src/bridge.ts'

// The rc.6 runtime client bundle registers itself through the GUI module
// loader, so importing its value under vitest yields no exports. Provide a
// minimal snapshot store with the same contract (getSnapshot / subscribe /
// set / draft-style update) for the bridge controller and the fake primary.
vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: <T>(initial: T) => {
    let snapshot = { ...initial }
    const listeners = new Set<() => void>()
    const publish = (): void => {
      for (const listener of listeners) listener()
    }
    return {
      getSnapshot: (): T => snapshot,
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      set: (next: T): void => {
        snapshot = { ...next }
        publish()
      },
      update: (mutator: (draft: T) => void): void => {
        const draft = { ...snapshot }
        mutator(draft)
        snapshot = { ...draft }
        publish()
      },
    }
  },
}))

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

/** A manual primary scope: a snapshot store plus recorded writes. */
function fakePrimary<T>(initial: SettingsScopeSnapshot<T>) {
  const store = createSnapshotStore<SettingsScopeSnapshot<T>>(initial)
  const sets: Array<[string, unknown]> = []
  return {
    scope: {
      getSnapshot: () => store.getSnapshot(),
      subscribe: (listener: () => void) => store.subscribe(listener),
      mutate: async () => true,
      set: async (field: string, value: unknown) => { sets.push([field, value]); return true },
      unset: async () => true,
    } satisfies SettingsScope<T>,
    update: (patch: Partial<SettingsScopeSnapshot<T>>) => { store.set({ ...store.getSnapshot(), ...patch }) },
    sets,
  }
}

/** A bridge describe payload for one namespace. */
function bridgeView(ns: string, value: unknown, revision: number) {
  return { ns, schema: {}, value, revision }
}

/** The describe result the fake host bridge answers. */
function describeResult(namespaces: ReturnType<typeof bridgeView>[]) {
  return { ok: true, value: { namespaces, writable: true } }
}

/** A fetch stub serving the bridge route pair (the spy counts calls). */
function fakeFetch(handler: (url: string, init: RequestInit) => Promise<unknown> | unknown) {
  const spy = vi.fn(handler)
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const payload = await spy(url, init ?? {})
    return { ok: true, status: 200, json: async () => payload } as unknown as Response
  }) as unknown as typeof fetch
  return { fetchFn, handler: spy }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}

const ready = <T>(value: T, revision = 1): SettingsScopeSnapshot<T> => ({
  status: 'ready',
  value,
  base: undefined,
  user: undefined,
  revision,
  writable: true,
  mode: 'host',
})

const unavailable = (): SettingsScopeSnapshot<never> => ({
  status: 'unavailable',
  value: undefined,
  base: undefined,
  user: undefined,
  revision: undefined,
  writable: false,
  mode: 'host',
})

describe('createCompatScope', () => {
  it('accepts mode-less official snapshots without replacing their values or transport', async () => {
    const primary = fakePrimary<{ enabled: boolean }>({
      status: 'ready', value: { enabled: true }, base: {}, user: {}, revision: 7, writable: true,
    })
    const { fetchFn, handler } = fakeFetch(async () => describeResult([]))
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    expect(scope.getSnapshot()).toStrictEqual(primary.scope.getSnapshot())
    expect(scope.getSnapshot().value).toBe(primary.scope.getSnapshot().value)
    expect(scope.getSnapshot()).not.toHaveProperty('mode')
    expect(scope.getSnapshot().revision).toBe(7)
    expect(await scope.set('enabled', false)).toBe(true)
    expect(primary.sets).toEqual([['enabled', false]])
    expect(handler).not.toHaveBeenCalled()
  })

  it('passes the official scope through while it serves the namespace', () => {
    const primary = fakePrimary<{ enabled: boolean }>(ready({ enabled: true }))
    const { fetchFn, handler } = fakeFetch(async () => describeResult([]))
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    expect(scope.getSnapshot().status).toBe('ready')
    expect(scope.getSnapshot().value).toEqual({ enabled: true })
    expect(handler).not.toHaveBeenCalled()
  })

  it('bridges the namespace when the official scope reports unavailable', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const { fetchFn, handler } = fakeFetch(async () => describeResult([bridgeView('task-board', { enabled: true }, 3)]))
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('ready') })
    expect(scope.getSnapshot().value).toEqual({ enabled: true })
    expect(scope.getSnapshot().revision).toBe(3)
    expect(scope.getSnapshot().writable).toBe(true)
    expect(handler).toHaveBeenCalled()
  })

  it('stays unavailable when the bridge does not serve the namespace', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const { fetchFn } = fakeFetch(async () => describeResult([]))
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('unavailable') })
    expect(scope.getSnapshot().status).toBe('unavailable')
  })

  it('never builds a bridge without a fetch (remote browser)', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('unavailable') })
    expect(scope.getSnapshot().status).toBe('unavailable')
  })

  it('routes writes to the official scope while it is ready', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(ready({ enabled: true }))
    const { fetchFn } = fakeFetch(async () => describeResult([]))
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await scope.set('enabled', false)
    expect(primary.sets).toEqual([['enabled', false]])
  })

  it('keeps a loading official scope authoritative and skips unnecessary bridge refreshes', async () => {
    const primary = fakePrimary<{ enabled: boolean }>({ ...unavailable(), status: 'loading' })
    const { fetchFn, handler } = fakeFetch(async () => describeResult([]))
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await scope.load()
    expect(await scope.set('enabled', false)).toBe(true)
    primary.update({ status: 'ready', writable: true, value: { enabled: false } })
    await scope.load()
    expect(primary.sets).toEqual([['enabled', false]])
    expect(handler).not.toHaveBeenCalled()
  })

  it('loads a fresh bridge snapshot when the official scope becomes unavailable again', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const pending = deferred<unknown>()
    let reads = 0
    const { fetchFn, handler } = fakeFetch(async url => {
      if (!url.endsWith('/describe')) throw new Error('Unexpected bridge write while resuming')
      if (++reads === 1) return describeResult([bridgeView('task-board', { enabled: true }, 3)])
      return pending.promise
    })
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(3))
    primary.update(ready({ enabled: false }, 4))
    primary.update(unavailable())

    expect(scope.getSnapshot()).toMatchObject({ status: 'loading', writable: false })
    expect(await scope.set('enabled', false)).toBe(false)
    pending.resolve(describeResult([bridgeView('task-board', { enabled: false }, 8)]))
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(8))
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('drops queued bridge edits on handoff and reports a write the host already accepted', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const started = deferred<void>()
    const finish = deferred<void>()
    let writes = 0
    const { fetchFn } = fakeFetch(async url => {
      if (url.endsWith('/describe')) return describeResult([bridgeView('task-board', { enabled: true }, 3)])
      writes++
      started.resolve()
      await finish.promise
      return { ok: true, value: bridgeView('task-board', { enabled: false }, 4) }
    })
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(3))
    const sent = scope.set('enabled', false)
    await started.promise
    const queued = scope.set('enabled', true)
    primary.update(ready({ enabled: true }, 12))
    finish.resolve()

    expect(await Promise.all([sent, queued])).toEqual([true, false])
    expect(writes).toBe(1)
    expect(scope.getSnapshot()).toEqual(primary.scope.getSnapshot())
    await scope.dispose()
    primary.update(ready({ enabled: false }, 13))
    expect(scope.getSnapshot().revision).toBe(12)
    expect(await scope.set('enabled', false)).toBe(false)
  })

  it('routes writes through the bridge when it took over', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const mutateCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    const { fetchFn } = fakeFetch(async (url, init) => {
      if (url === WEB_UI_SETTINGS_BRIDGE_PREFIX + '/describe') return describeResult([bridgeView('task-board', { enabled: true }, 3)])
      mutateCalls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> })
      return { ok: true, value: bridgeView('task-board', { enabled: false }, 4) }
    })
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('ready') })
    await scope.set('enabled', false)
    expect(mutateCalls).toHaveLength(1)
    expect(mutateCalls[0].url).toBe(WEB_UI_SETTINGS_BRIDGE_PREFIX + '/mutate')
    expect(mutateCalls[0].body.ns).toBe('task-board')
    expect(mutateCalls[0].body.expectedRevision).toBe(3)
  })

  it('preserves atomic path operations and an explicit revision fence', async () => {
    const primary = fakePrimary<{ enabled: boolean; nested?: { label?: string } }>(unavailable())
    const mutateCalls: Array<Record<string, unknown>> = []
    const { fetchFn } = fakeFetch(async (url, init) => {
      if (url === WEB_UI_SETTINGS_BRIDGE_PREFIX + '/describe') {
        return describeResult([bridgeView('task-board', { enabled: true }, 7)])
      }
      mutateCalls.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return { ok: true, value: bridgeView('task-board', { enabled: false, nested: {} }, 8) }
    })
    const scope = createCompatScope<{ enabled: boolean; nested?: { label?: string } }>({
      namespace: 'task-board', primary: primary.scope, fetchFn,
    })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('ready') })
    const path = ['nested', 'label']
    await scope.mutate([
      { op: 'set', path: ['enabled'], value: false },
      { op: 'unset', path },
    ], 6)
    path[0] = 'changed-after-call'
    expect(mutateCalls).toEqual([{
      ns: 'task-board',
      ops: [
        { op: 'set', path: ['enabled'], value: false },
        { op: 'unset', path: ['nested', 'label'] },
      ],
      expectedRevision: 6,
    }])
    expect(scope.getSnapshot().revision).toBe(8)
    expect(scope.getSnapshot().value).toEqual({ enabled: false, nested: {} })
  })

  it('does not retarget a queued edit if a different bridge namespace appears at the same revision', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const refreshing = deferred<void>()
    const finish = deferred<unknown>()
    let reads = 0
    const { fetchFn, handler } = fakeFetch(url => {
      if (!url.endsWith('/describe')) throw new Error('Queued edit reached a different namespace')
      if (++reads === 1) return describeResult([bridgeView('task-board', { enabled: true }, 1)])
      refreshing.resolve()
      return finish.promise
    })
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(1))
    const refresh = scope.load()
    await refreshing.promise
    const save = scope.mutate([{ op: 'set', path: ['enabled'], value: false }], 1)
    finish.resolve(describeResult([bridgeView('ui-task-board', { enabled: true }, 1)]))
    await refresh
    expect(await save).toBe(false)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('does not publish superseded writes over a newer slider value and carries the revision forward', async () => {
    const primary = fakePrimary<{ blur: number }>(unavailable())
    let releaseFirst!: () => void
    const firstWrite = new Promise<void>(resolve => { releaseFirst = resolve })
    const revisions: unknown[] = []
    const { fetchFn } = fakeFetch(async (url, init) => {
      if (url.endsWith('/describe')) return describeResult([bridgeView('skin-background', { blur: 0 }, 1)])
      const body = JSON.parse(String(init.body))
      revisions.push(body.expectedRevision)
      if (revisions.length === 1) await firstWrite
      return { ok: true, value: bridgeView('skin-background', { blur: body.ops[0].value }, revisions.length + 1) }
    })
    const scope = createCompatScope<{ blur: number }>({ namespace: 'skin-background', primary: primary.scope, fetchFn })
    await scope.load()
    const published: number[] = []
    scope.subscribe(() => { published.push(scope.getSnapshot().value!.blur) })
    const older = scope.set('blur', 8)
    await vi.waitFor(() => { expect(revisions).toHaveLength(1) })
    const newer = scope.set('blur', 0)
    releaseFirst()
    await Promise.all([older, newer])
    expect(revisions).toEqual([1, 2])
    expect(published).toEqual([0])
    expect(scope.getSnapshot().revision).toBe(3)
  })

  it('takes ownership of nested settings operations before they enter the bridge queue', async () => {
    const primary = fakePrimary<{ filter: { labels: string[] } }>(unavailable())
    const firstEntered = deferred<void>()
    const finishFirst = deferred<void>()
    const writes: Array<{ ops: unknown[] }> = []
    const { fetchFn } = fakeFetch(async (url, init) => {
      if (url.endsWith('/describe')) return describeResult([bridgeView('task-board', { filter: { labels: [] } }, 1)])
      const request = JSON.parse(String(init.body))
      writes.push(request)
      if (writes.length === 1) {
        firstEntered.resolve()
        await finishFirst.promise
      }
      return { ok: true, value: bridgeView('task-board', {}, writes.length + 1) }
    })
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => expect(scope.getSnapshot().status).toBe('ready'))
    const first = scope.set('other', true)
    await firstEntered.promise
    const value = { labels: ['original'] }
    const second = scope.mutate([{ op: 'set', path: ['filter'], value }])
    value.labels[0] = 'edited later'
    finishFirst.resolve()
    await Promise.all([first, second])
    expect(writes[1]?.ops).toEqual([{ op: 'set', path: ['filter'], value: { labels: ['original'] } }])
  })

  it('fences a refresh that began before a newer local edit', async () => {
    const primary = fakePrimary<{ blur: number }>(unavailable())
    let releaseRead!: () => void
    const readGate = new Promise<void>(resolve => { releaseRead = resolve })
    let holdRead = false
    let readStarted = false
    const revisions: unknown[] = []
    const { fetchFn } = fakeFetch(async (url, init) => {
      if (url.endsWith('/describe')) {
        if (holdRead) {
          readStarted = true
          await readGate
          return describeResult([bridgeView('skin-background', { blur: 8 }, 2)])
        }
        return describeResult([bridgeView('skin-background', { blur: 0 }, 1)])
      }
      revisions.push(JSON.parse(String(init.body)).expectedRevision)
      return { ok: true, value: bridgeView('skin-background', { blur: 0 }, 3) }
    })
    const scope = createCompatScope<{ blur: number }>({ namespace: 'skin-background', primary: primary.scope, fetchFn })
    await scope.load()
    const published: number[] = []
    scope.subscribe(() => { published.push(scope.getSnapshot().value!.blur) })
    holdRead = true
    const refresh = scope.load()
    await vi.waitFor(() => { expect(readStarted).toBe(true) })
    const edit = scope.set('blur', 0)
    releaseRead()
    await Promise.all([refresh, edit])
    expect(published).toEqual([0])
    expect(revisions).toEqual([2])
  })

  it('recovers the actual Host value when the newest queued edit is refused', async () => {
    const primary = fakePrimary<{ blur: number }>(unavailable())
    let hostValue = 0
    let hostRevision = 1
    let mutations = 0
    const { fetchFn } = fakeFetch(async (url) => {
      if (url.endsWith('/describe')) return describeResult([bridgeView('skin-background', { blur: hostValue }, hostRevision)])
      if (++mutations === 1) {
        hostValue = 8
        hostRevision = 2
        return { ok: true, value: bridgeView('skin-background', { blur: hostValue }, hostRevision) }
      }
      return { ok: false, code: 'conflict', message: 'fixture refusal' }
    })
    const scope = createCompatScope<{ blur: number }>({ namespace: 'skin-background', primary: primary.scope, fetchFn })
    await scope.load()
    const published: number[] = []
    scope.subscribe(() => { published.push(scope.getSnapshot().value!.blur) })
    await Promise.all([scope.set('blur', 8), scope.set('blur', 0)])
    expect(mutations).toBe(2)
    expect(published).toEqual([8])
    expect(scope.getSnapshot().revision).toBe(2)
  })

  it('turns a dropped bridge call into a quiet unavailable', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const { fetchFn } = fakeFetch(async () => { throw new Error('network down') })
    const scope = createCompatScope<{ enabled: boolean }>({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await vi.waitFor(() => { expect(scope.getSnapshot().status).toBe('unavailable') })
    expect(scope.getSnapshot().status).toBe('unavailable')
  })

  it('cancels a pending bridge read when the official scope takes over', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    const entered = deferred<void>()
    let oldSignal: AbortSignal | null | undefined
    let reads = 0
    const { fetchFn } = fakeFetch((_url, init) => {
      if (++reads > 1) return describeResult([bridgeView('task-board', { enabled: false }, 15)])
      oldSignal = init.signal
      entered.resolve()
      return new Promise((_, reject) => oldSignal?.addEventListener('abort', () => reject(oldSignal?.reason), { once: true }))
    })
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await entered.promise
    primary.update(ready({ enabled: true }, 12))
    expect(oldSignal?.aborted).toBe(true)
    primary.update(unavailable())
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(15))
    await scope.dispose()
  })

  it('recovers from malformed successful bridge responses without authorizing a write', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    let payload: unknown = { ok: true, value: { namespaces: {}, writable: true } }
    const { fetchFn } = fakeFetch(() => payload)
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn })
    await scope.load()
    expect(scope.getSnapshot()).toMatchObject({ status: 'unavailable', writable: false })
    expect(await scope.set('enabled', true)).toBe(false)
    payload = describeResult([bridgeView('task-board', { enabled: true }, 4)])
    await scope.load()
    expect(scope.getSnapshot().revision).toBe(4)
  })

  it('keeps undecodable bridge state unavailable until a fresh view passes the decoder', async () => {
    const primary = fakePrimary<{ enabled: boolean }>(unavailable())
    let section: unknown = { enabled: 'invalid' }
    const { fetchFn } = fakeFetch(() => describeResult([bridgeView('task-board', section, 3)]))
    const scope = createCompatScope({ namespace: 'task-board', primary: primary.scope, fetchFn,
      decode(value) {
        if (typeof (value as { enabled: unknown }).enabled !== 'boolean') throw new Error('Bad field')
        return value as { enabled: boolean }
      },
    })
    await scope.load()
    expect(scope.getSnapshot()).toMatchObject({ status: 'unavailable', writable: false })
    section = { enabled: true }
    await scope.load()
    expect(scope.getSnapshot().value).toEqual(section)
  })
})

it.each([
  ['model-preferences', 'ui-model-preferences', 'ui-model-preferences'],
  ['community-plugins', 'web-ui-community-plugins', 'ui-community-plugins'],
])('serves and refreshes the actual Host entry for %s before disposing both subscriptions', async (namespace, directoryId, hostId) => {
  const ctx = new Context()
  const primary = fakePrimary<{ enabled: boolean }>(unavailable())
  const get = vi.fn(() => primary.scope)
  let notify: ((entry?: string) => void) | undefined
  ctx.provide('configForms', { get } as never)
  ctx.provide('connection', { isLoopback: true } as never)
  ctx.provide('remote', {
    $on(_event: string, callback: (entry?: string) => void) {
      notify = callback
      return () => { notify = undefined }
    },
  } as never)
  let revision = 1
  let enabled = true
  const mutate = vi.fn(async (_ns: string, ops: Array<{ value: boolean }>, expectedRevision?: number) => {
    expect(expectedRevision).toBe(revision)
    enabled = ops[0]?.value ?? enabled
    revision++
  })
  const bridge = makeBridgeHandlers({ readSettingsYaml: () => '', settings: {
    describe: () => [bridgeView(hostId, { enabled }, revision)],
    mutate,
    writable: true,
  } as never })
  const { fetchFn, handler } = fakeFetch((url, init) => url.endsWith('/describe')
    ? bridge.describe()
    : bridge.mutate(JSON.parse(String(init.body))))
  vi.stubGlobal('fetch', fetchFn)
  try {
    const scope = new WebUiSettingsBinder(ctx).bind<{ enabled: boolean }>({ namespace })
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(1))
    expect(get).toHaveBeenCalledWith(directoryId)
    revision = 2
    notify?.(hostId)
    await vi.waitFor(() => expect(scope.getSnapshot().revision).toBe(2))
    expect(await scope.set('enabled', false)).toBe(true)
    expect(mutate).toHaveBeenCalledExactlyOnceWith(hostId, [{ op: 'set', path: ['enabled'], value: false }], 2)
    expect(handler).toHaveBeenCalledTimes(3)

    await ctx.fiber.dispose()
    expect(notify).toBeUndefined()
    primary.update(ready({ enabled: false }, 10))
    expect(scope.getSnapshot().revision).toBe(3)
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

describe('isLoopbackHostname', () => {
  it('accepts only local browser hostnames', () => {
    expect(['localhost', '127.0.0.1', '127.23.4.5', '::1', '[::1]'].every(isLoopbackHostname)).toBe(true)
    expect(['example.com', '192.168.1.4', 'localhost.example.com', ''].some(isLoopbackHostname)).toBe(false)
  })
})
