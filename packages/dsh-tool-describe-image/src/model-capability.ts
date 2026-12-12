/** Live image-input verdict from official Host model metadata. */
import type { Context as HostContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'

type Agent = NonNullable<ReturnType<HostContext['agents']['get']>>
type LlmResolvedModelInfo = Awaited<ReturnType<HostContext['llm']['resolveModelInfo']>>

interface ModelRoute { provider: string; model: string }
export interface ImageCapability {
  acceptsImages: boolean
  known: boolean
  interceptImageSend?: false
  fallbackReady?: boolean
  selectionChanged?: true
}

const UNKNOWN: ImageCapability = { acceptsImages: false, known: false }
const PROBE_TIMEOUT_MS = 1200

/** Narrow only complete provider-owned model routes; names alone are ambiguous. */
function routeOf(value: unknown): ModelRoute | undefined {
  const route = value as Partial<ModelRoute> | null
  return typeof route?.provider === 'string' && route.provider !== ''
    && typeof route.model === 'string' && route.model !== ''
    ? { provider: route.provider, model: route.model } : undefined
}

/**
 * The ModelDirectory catalog does not expose modalities in DSH 0.1.5.
 * Match the official Session controller's next-selection precedence on Host:
 * pending durable selection, last request, then the live default.
 */
export function createImageCapabilityProbe(ctx: HostContext, send?: {
  intercept(): boolean
  prepareVision(): Promise<unknown>
}): (sessionId: string) => Promise<ImageCapability> {
  const service = (name: string): unknown => (ctx.get as (name: string) => unknown).call(ctx, name)
  function currentRoute(sessionId: string): ModelRoute | undefined {
    try {
      const agents = service('agents') as { get(id: string): Agent | undefined } | undefined
      const agent = agents?.get(sessionId)
      if (agent === undefined) return undefined
      const projections = service('sessionProjections') as {
        stateOf(session: Agent['session'], key: 'modelSelection'): { pending?: unknown } | undefined
      } | undefined
      const defaults = service('agentDefaultModel') as { currentSelection(): unknown } | undefined
      return routeOf(projections?.stateOf(agent.session, 'modelSelection')?.pending)
        ?? routeOf(agent.session.requestHeader()?.config)
        ?? routeOf(defaults?.currentSelection())
    } catch {
      return undefined
    }
  }

  async function probe(route: ModelRoute | undefined, timeout: number): Promise<ImageCapability> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const llm = service('llm') as {
        resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo>
      } | undefined
      if (route === undefined || llm === undefined) return UNKNOWN
      const budget = ctx.get('contextBudget', false) as {
        resolveModel?: (provider: string, model: string) => Promise<LlmResolvedModelInfo | undefined>
      } | undefined
      const metadata = await Promise.race([
        budget?.resolveModel?.(route.provider, route.model) ??
          llm.resolveModelInfo(route.provider, route.model, controller.signal),
        new Promise<undefined>(resolve => {
          timer = setTimeout(() => { controller.abort(); resolve(undefined) }, timeout)
        }),
      ])
      const modalities = metadata?.inputModalities
      return modalities === undefined ? UNKNOWN : { acceptsImages: modalities.includes('image'), known: true }
    } catch {
      return UNKNOWN
    } finally {
      clearTimeout(timer)
    }
  }

  return async sessionId => {
    // A send can retry one changed selection inside the original time budget.
    // A plain capability query still discards stale metadata without retrying.
    const deadline = Date.now() + PROBE_TIMEOUT_MS
    let fallbackReady: boolean | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const route = currentRoute(sessionId)
      const remaining = deadline - Date.now()
      if (attempt && (!route || remaining <= 0)) break
      const unchanged = () => {
        const latest = currentRoute(sessionId)
        return latest?.provider === route?.provider && latest?.model === route?.model
      }
      const capability = await probe(route, remaining)
      if (!send) return unchanged() ? capability : UNKNOWN
      if (!send.intercept()) return { ...capability, interceptImageSend: false }
      if (!unchanged()) continue
      if (capability.acceptsImages) return capability
      if (attempt && !capability.known && Date.now() >= deadline) break
      if (fallbackReady === undefined) {
        // Resolve credentials before the client times out and treats the
        // Host as an older installation. A slow keychain is not approval.
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          fallbackReady = await Promise.race([
            send.prepareVision().then(() => true),
            new Promise<false>(resolve => {
              timer = setTimeout(() => resolve(false), Math.max(1, deadline + 300 - Date.now()))
            }),
          ])
        } catch { fallbackReady = false }
        finally { clearTimeout(timer) }
      }
      if (!send.intercept()) return { ...capability, interceptImageSend: false }
      if (unchanged()) return { ...capability, fallbackReady }
    }
    return { ...UNKNOWN, selectionChanged: true }
  }
}
