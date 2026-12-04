/**
 * rc.6-compatible settings scope for the Web UI plugin group.
 *
 * The official settings scope answers "unavailable" for every third-party
 * namespace on rc.6 hosts (the apiproxy allowlist is hard-coded), which turns
 * every family plugin card into a read-only explanation. This binder wraps
 * the official scope: when it reports the namespace ready, the wrapper is a
 * pass-through; when it reports unavailable on a loopback connection, a
 * bridge controller takes over and serves the same SettingsScope contract
 * from this package's host-side bridge routes (/api/dsh-web-ui-settings).
 * Remote browsers (non-loopback) never use the bridge, matching the official
 * process-local policy. Family plugins opt in through ctx.get('webUiSettings')
 * without a hard service dependency, so a deployment without this package
 * keeps the previous behavior.
 */

import { Service, type Context } from '@deepseek-ai/cordis'
// Type-only: pulls the settings-surface Context merge (ctx.settingsScope) and
// the forwarded settings invalidation face (ctx.remote).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm as SettingsScope, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'

export type SettingsScopeSnapshot<T> = ConfigFormSnapshot<T> & { mode?: 'host' }
type SettingsScopeSpec<T> = { namespace: string; decode?: (section: unknown) => T | undefined }
import { WEB_UI_SETTINGS_BRIDGE_PREFIX } from '../protocol.ts'
import type { BridgeDescribeResult, BridgeMutateRequest, BridgeMutateResult } from '../protocol.ts'
import { isLoopbackHostname as isNormalizedLoopbackHostname } from '../loopback-hostname.ts'
import { resolveSettingsNamespaceCandidates, resolveSettingsProfileEntry } from '../allowlist.ts'

function isNamespaceView(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const view = value as Record<string, unknown>
  return typeof view.ns === 'string' && Number.isSafeInteger(view.revision) && Object.hasOwn(view, 'value')
}

/** Check the shape of the result before handing it to the scope. */
function isBridgeResult(value: unknown, operation: '/describe' | '/mutate'): value is BridgeDescribeResult | BridgeMutateResult {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.ok !== 'boolean') return false
  if (!record.ok) return typeof record.code === 'string' && typeof record.message === 'string'
  if (operation === '/mutate') return isNamespaceView(record.value)
  if (typeof record.value !== 'object' || record.value === null) return false
  const data = record.value as Record<string, unknown>
  return typeof data.writable === 'boolean' && Array.isArray(data.namespaces) && data.namespaces.every(isNamespaceView)
}

/** The settings wire face the bridge controller consumes. */
export interface BridgeSettingsFace {
  settings: {
    describe: (payload: Record<string, never>, signal?: AbortSignal) => Promise<{ result: BridgeDescribeResult }>
    mutate: (payload: BridgeMutateRequest) => Promise<{ result: BridgeMutateResult }>
  }
}

/** True only for browser hostnames that resolve to the local machine. */
export function isLoopbackHostname(hostname: string): boolean {
  return isNormalizedLoopbackHostname(hostname === '::1' ? '[::1]' : hostname)
}

/** One settled bridge POST, always shaped as an RPC result envelope. */
interface EnvelopedResult {
  result: BridgeDescribeResult | BridgeMutateResult
}

/**
 * Build the fetch-backed settings face for the bridge routes. Network and
 * HTTP failures collapse into an ok:false envelope so the controller keeps
 * its unavailable state instead of throwing into plugin activation.
 * @param fetchFn - the fetch implementation (the global fetch on loopback).
 * @returns the settings face.
 */
export function createBridgeApi(fetchFn: typeof fetch): BridgeSettingsFace {
  const post = async (path: '/describe' | '/mutate', body: unknown, signal?: AbortSignal): Promise<EnvelopedResult> => {
    try {
      const response = await fetchFn(WEB_UI_SETTINGS_BRIDGE_PREFIX + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      })
      if (!response.ok) return { result: { ok: false, code: 'internal', message: 'bridge HTTP ' + response.status } }
      const parsed: unknown = await response.json()
      if (!isBridgeResult(parsed, path)) return { result: { ok: false, code: 'internal', message: 'bridge malformed response' } }
      return { result: parsed }
    } catch {
      return { result: { ok: false, code: 'internal', message: 'settings bridge unreachable' } }
    }
  }
  return {
    settings: {
      describe: async (payload, signal) => post('/describe', payload, signal) as Promise<{ result: BridgeDescribeResult }>,
      mutate: async payload => post('/mutate', payload) as Promise<{ result: BridgeMutateResult }>,
    },
  }
}

/**
 * A minimal SettingsScopeController over the bridge face. Mirrors the
 * official controller's ordering (serialized queue, revision-fenced writes,
 * recovery read after a refusal). The Host validates bridge values, and a
 * plugin can additionally supply its own decoder.
 */
class BridgeScopeController<T> implements SettingsScope<T> {
  private readonly store: SnapshotStore<SettingsScopeSnapshot<T>>
  private readonly namespaceCandidates: readonly string[]
  private tail: Promise<void> = Promise.resolve()
  private activation: AbortController | undefined
  private writeGeneration = 0
  private bridgeNamespace: string | undefined
  private pendingRevision: number | undefined

  constructor(
    private readonly api: BridgeSettingsFace,
    private readonly spec: SettingsScopeSpec<T>,
  ) {
    this.store = createSnapshotStore<SettingsScopeSnapshot<T>>(this.loading())
    this.namespaceCandidates = resolveSettingsNamespaceCandidates(spec.namespace)
  }

  private loading(): SettingsScopeSnapshot<T> {
    return {
      status: 'loading',
      value: undefined,
      base: undefined,
      user: undefined,
      revision: undefined,
      writable: false,
      mode: 'host',
    }
  }

  activate(): void {
    this.activation = new AbortController()
    this.bridgeNamespace = undefined
    this.pendingRevision = undefined
    this.store.set(this.loading())
    void this.load()
  }

  deactivate(): void {
    this.activation?.abort()
    this.activation = undefined
  }

  getSnapshot(): SettingsScopeSnapshot<T> {
    return this.store.getSnapshot()
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  /** Queue a Host refresh through the bridge. */
  async load(): Promise<void> {
    const generation = this.writeGeneration
    await this.enqueue(signal => this.read(generation, signal))
  }

  set(field: string, value: unknown): Promise<boolean> {
    return this.queueMutation([{ op: 'set', path: [field], value }])
  }

  unset(field: string): Promise<boolean> {
    return this.mutate([{ op: 'unset', path: [field] }])
  }

  mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number): Promise<boolean> {
    return this.queueMutation(ops, expectedRevision)
  }

  private queueMutation(ops: readonly BridgeMutateRequest['ops'][number][], expectedRevision?: number): Promise<boolean> {
    const { status, writable } = this.getSnapshot()
    const namespace = this.bridgeNamespace
    if (!this.activation || !namespace || status !== 'ready' || !writable) return Promise.resolve(false)
    const owned = structuredClone([...ops])
    const generation = ++this.writeGeneration
    return this.enqueue(signal => {
      if (namespace !== this.bridgeNamespace || !this.getSnapshot().writable) return Promise.resolve(false)
      return this.write(namespace, owned, generation, signal, expectedRevision)
    })
  }

  /** Stop queued operations and wait for the current bridge call to settle. */
  async dispose(): Promise<void> {
    this.deactivate()
    await this.tail
  }

  private enqueue(operation: (signal: AbortSignal) => Promise<boolean | void>): Promise<boolean> {
    const signal = this.activation?.signal
    if (!signal) return Promise.resolve(false)
    const task = this.tail.then(async () => {
      if (signal.aborted) return false
      return await operation(signal) === true
    })
    this.tail = task.then(() => {}, () => {})
    return task
  }

  private async read(generation: number, signal: AbortSignal): Promise<void> {
    let response: { result: BridgeDescribeResult }
    try {
      response = await this.api.settings.describe({}, signal)
    } catch {
      // A dropped bridge call must not strand the card in a permanent
      // loading state: report the namespace unavailable, which the card
      // renders as its explanation instead of a form.
      if (!signal.aborted && generation === this.writeGeneration) {
        this.markUnavailable()
      }
      return
    }
    if (!response.result.ok || signal.aborted) {
      if (!signal.aborted && generation === this.writeGeneration) {
        this.markUnavailable()
      }
      return
    }
    const { namespaces, writable } = response.result.value
    const view = this.namespaceCandidates.map(namespace => namespaces.find(candidate => candidate.ns === namespace)).find(Boolean)
    if (view === undefined) {
      this.markUnavailable()
      return
    }
    if (generation !== this.writeGeneration && view.ns === this.bridgeNamespace && writable) {
      this.pendingRevision = view.revision
      return
    }
    this.bridgeNamespace = view.ns
    this.pendingRevision = undefined
    this.accept(view.value, view, writable)
  }

  private async write(
    namespace: string,
    ops: BridgeMutateRequest['ops'],
    generation: number,
    signal: AbortSignal,
    expectedRevision = this.pendingRevision ?? this.getSnapshot().revision,
  ): Promise<boolean> {
    let response: { result: BridgeMutateResult }
    try {
      response = await this.api.settings.mutate({
        ns: namespace,
        ops,
        ...expectedRevision === undefined ? {} : { expectedRevision },
      })
    } catch {
      if (!signal.aborted && generation === this.writeGeneration) await this.read(generation, signal)
      return false
    }
    if (!response.result.ok || response.result.value.ns !== namespace) {
      if (!signal.aborted && generation === this.writeGeneration) await this.read(generation, signal)
      return false
    }
    if (signal.aborted) return true
    // A newer user edit is already queued. Retain the revision fence without
    // publishing an intermediate value over the controller's latest preview.
    if (generation !== this.writeGeneration) {
      this.pendingRevision = response.result.value.revision
      return true
    }
    this.pendingRevision = undefined
    this.accept(response.result.value.value, response.result.value, undefined)
    return true
  }

  /** Publish one accepted Host view (value narrowed by the optional decoder). */
  private accept(section: unknown, view: { base?: unknown; user?: unknown; revision: number }, writable: boolean | undefined): void {
    let decoded: T | undefined
    try { decoded = this.spec.decode === undefined ? section as T : this.spec.decode(section) }
    catch { /* Treat invalid compatibility data as unavailable. */ }
    if (decoded === undefined) {
      this.markUnavailable()
      return
    }
    this.store.update((draft) => {
      draft.revision = view.revision
      draft.base = view.base
      draft.user = view.user
      if (writable !== undefined) draft.writable = writable
      draft.status = 'ready'
      draft.value = decoded
    })
  }

  private markUnavailable(): void {
    this.bridgeNamespace = undefined
    this.pendingRevision = undefined
    this.store.set({ ...this.loading(), status: 'unavailable' })
  }
}

/** Options of the compatibility scope wrapper. */
export interface CompatScopeOptions<T> extends SettingsScopeSpec<T> {
  /** The official settings scope (already bound by the official binder). */
  primary: SettingsScope<T>
  /** The fetch implementation; absent on remote browsers (no bridge). */
  fetchFn?: typeof fetch
}

/**
 * Wrap the official settings scope with the bridge fallback. The official
 * scope stays authoritative whenever it serves the namespace; the bridge
 * controller answers only its unavailable state on a loopback connection.
 * @param options - the official scope, the namespace, and the loopback fetch.
 * @returns the compatibility scope implementing the SettingsScope contract.
 */
export function createCompatScope<T>(options: CompatScopeOptions<T>): SettingsScope<T> & { load(): Promise<void>; dispose(): Promise<void> } {
  const { namespace, decode, primary } = options
  const fallback = options.fetchFn === undefined
    ? undefined
    : new BridgeScopeController<T>(createBridgeApi(options.fetchFn), { namespace, ...(decode && { decode }) })
  const store = createSnapshotStore<SettingsScopeSnapshot<T>>(project())
  let fallbackActive = false
  let disposed = false
  const publish = (): void => { store.set(project()) }
  const sync = (): void => {
    const useFallback = fallback !== undefined && primary.getSnapshot().status === 'unavailable'
    if (useFallback && !fallbackActive) {
      fallbackActive = true
      fallback.activate()
      return
    }
    if (fallbackActive && !useFallback) {
      fallbackActive = false
      fallback?.deactivate()
    }
    publish()
  }
  function project(): SettingsScopeSnapshot<T> {
    const primarySnapshot = primary.getSnapshot()
    if (primarySnapshot.status !== 'unavailable' || fallback === undefined) return primarySnapshot
    const bridgeSnapshot = fallback.getSnapshot()
    if (bridgeSnapshot.status === 'ready') return bridgeSnapshot
    if (bridgeSnapshot.status === 'loading') return { ...primarySnapshot, status: 'loading', writable: false }
    return { ...primarySnapshot, writable: false }
  }
  const stopPrimary = primary.subscribe(sync)
  const stopFallback = fallback?.subscribe(publish)
  sync()
  return {
    getSnapshot: () => store.getSnapshot(),
    subscribe: listener => store.subscribe(listener),
    mutate: (ops, expectedRevision) => write(scope => scope.mutate(ops, expectedRevision)),
    set: (field, value) => write(scope => scope.set(field, value)),
    unset: field => write(scope => scope.unset(field)),
    load: async () => {
      if (fallbackActive && !disposed) await fallback?.load()
    },
    dispose: async () => {
      if (disposed) return
      disposed = true
      stopPrimary()
      stopFallback?.()
      await fallback?.dispose()
    },
  }
  function write(operation: (scope: SettingsScope<T>) => Promise<boolean>): Promise<boolean> {
    if (disposed) return Promise.resolve(false)
    return operation(fallbackActive ? fallback ?? primary : primary)
  }
}

/** The optional compat binder surface family plugins read from ctx. */
export interface WebUiSettingsBinderFace {
  bind<T>(spec: SettingsScopeSpec<T>): SettingsScope<T>
}

/**
 * The rc.6 compatibility binder, provided as the webUiSettings service. Its
 * bind() rides the official binder first and hands the bridge controller in
 * only when the official scope settles as unavailable on a loopback
 * connection, so official behavior stays untouched wherever it works.
 */
export class WebUiSettingsBinder extends Service {
  constructor(ctx: Context) {
    super(ctx, 'webUiSettings')
  }

  bind<T>(spec: SettingsScopeSpec<T>): SettingsScope<T> {
    const ctx = this.ctx
    const entryId = resolveSettingsProfileEntry(spec.namespace)
    const namespaceCandidates = resolveSettingsNamespaceCandidates(spec.namespace)
    const primary = ctx.configForms.get<T>(entryId)
    const connectionValue = ctx.get('connection')
    const connection = isConnectionHandle(connectionValue) ? connectionValue : undefined
    // rc.6 Electron connections can omit or misreport isLoopback. The browser
    // URL is still an independent process-local boundary: a remote deployment
    // cannot reach these bridge routes from a non-loopback origin.
    const loopback = connection?.isLoopback === true
      || isLoopbackHostname(globalThis.location?.hostname ?? '')
    const scope = createCompatScope<T>({
      ...spec,
      primary,
      fetchFn: loopback ? ((input, init) => fetch(input, init)) : undefined,
    })
    // Bridge refreshes ride the same invalidation edges as the official
    // scope: forwarded settings-document updates and connection resets.
    ctx.effect(() => {
      const remoteValue = ctx.get('remote')
      const remote = isRemoteFace(remoteValue) ? remoteValue : undefined
      const disposers: Array<() => void> = []
      if (remote !== undefined) {
        disposers.push(remote.$on('settings/document-updated', (namespace) => {
          if (namespace !== undefined && (typeof namespace !== 'string' || !namespaceCandidates.includes(namespace))) return
          void scope.load()
        }))
      }
      disposers.push(ctx.on('connection/reset', () => { void scope.load() }))
      return async () => {
        for (const dispose of disposers) dispose()
        await scope.dispose()
      }
    }, 'web-ui-settings: compat scope invalidation')
    return scope
  }
}

/** True when the value looks like the client connection handle this wrapper reads. */
function isConnectionHandle(value: unknown): value is ConnectionHandle {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return record.isLoopback === undefined || typeof record.isLoopback === 'boolean'
}

/** True when the value exposes the settings invalidation face the wrapper listens to. */
function isRemoteFace(value: unknown): value is { $on: (event: string, callback: (namespace?: unknown) => void) => () => void } {
  return typeof value === 'object' && value !== null && typeof (value as { $on?: unknown }).$on === 'function'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** rc.6-compatible settings binder (bridge fallback over the official scope). */
    webUiSettings?: WebUiSettingsBinder
  }
}
