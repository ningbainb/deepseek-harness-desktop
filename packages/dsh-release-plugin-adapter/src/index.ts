import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from './host/sdk-adapter.ts'
import { PLUGIN_IDS, REQUIREMENTS, STATUS_PATH, assessPlugin, type PluginAssessment } from './core/contracts.ts'
import { makeIslandAssetRoute, makeIslandRecordRoute } from './host/whale-island.ts'

export const name = 'release-plugin-adapter'
export const inject = ['connection']

interface LoaderEntryLike {
  options?: { id?: unknown; name?: unknown; disabled?: unknown }
  fiber?: unknown
}
interface LoaderLike {
  entries?: () => Iterable<LoaderEntryLike>
}

function isHostPluginActive(ctx: Context, rowId: string, packageName: string): boolean | undefined {
  try {
    const loader = ctx.get('loader' as never, false) as LoaderLike | undefined
    if (typeof loader?.entries !== 'function') return undefined
    for (const entry of loader.entries()) {
      const id = entry?.options?.id
      const mod = entry?.options?.name
      if (id === rowId || mod === packageName) {
        if (entry.fiber !== undefined && entry.options?.disabled !== true) return true
      }
    }
    return false
  } catch {
    return undefined
  }
}

/** The existing Connection carrier applies owner authentication before dispatch. */
export function makeStatusRoute(
  snapshot: () => PluginAssessment[],
  activeSnapshot?: () => Readonly<Record<string, boolean>>,
): ConnectionFetchRoute {
  return {
    path: STATUS_PATH, methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
      const active = activeSnapshot?.()
      return Response.json(
        active ? { schemaVersion: 1, plugins: snapshot(), active } : { schemaVersion: 1, plugins: snapshot() },
        { headers: { 'cache-control': 'no-store' } },
      )
    },
  }
}

/** Supplement vendor rows; never duplicate their tools, projections, routes, or client factories. */
export function apply(ctx: Context): void {
  const services = [...new Set(Object.values(REQUIREMENTS).flat().map(path => path.split('.')[0]!))]
  const snapshot = () => {
    const current: Record<string, unknown> = {}
    for (const service of services) {
      try { current[service] = ctx.get(service, false) } catch { current[service] = undefined }
    }
    return PLUGIN_IDS.map(id => assessPlugin(id, current))
  }
  const activeSnapshot = (): Readonly<Record<string, boolean>> => {
    const dafeiyu = isHostPluginActive(ctx, 'dafeiyu-pet', 'dsh-dafeiyu-pet')
    return dafeiyu === undefined ? {} : { 'dafeiyu-pet': dafeiyu }
  }
  ctx.effect(() => ctx.connection.fetch.register(makeStatusRoute(snapshot, activeSnapshot)), 'release plugins: prerequisite route')
  ctx.effect(() => ctx.connection.fetch.register(makeIslandAssetRoute()), 'Whale Island: packaged resources')
  ctx.effect(() => {
    const saves = makeIslandRecordRoute()
    const unregister = ctx.connection.fetch.register(saves)
    return async () => {
      try { await unregister() }
      finally { await saves.drain() }
    }
  }, 'Whale Island: local record')
}
