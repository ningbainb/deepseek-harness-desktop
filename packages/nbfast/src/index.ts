import type { Context } from '@deepseek-ai/cordis'
import { sendJson } from './host/no-store-json-response.ts'
import {
  getHostService,
  type UserScopeServiceLike,
  type WebRoutePeerLike,
  type WebRouteRequestLike,
  type WebRouteResponseLike,
  type WebServerLike,
} from './core/host-types.ts'
import {
  REQUEST_HEADER,
  ROUTE_PREFIX,
  defaultSettings,
  normalizeSettings,
  type FastOpsSettings,
} from './core/settings.ts'
import { readSettings, resolveDshHome, writeSettingsAtomic } from './host/settings-store.ts'
import { FAST_OPS_RESULTS_SERVICE, FastOpsController, type FastOpsResultsService } from './host/tool-registry.ts'

export {
  INLINE_BYTE_OPTIONS,
  PACKAGE_ID,
  REQUEST_HEADER,
  ROUTE_PREFIX,
  SETTINGS_FILE,
  TTL_MS_OPTIONS,
  defaultSettings,
  normalizeSettings,
} from './core/settings.ts'
export type { FastOpsSettings } from './core/settings.ts'
export { readSettings, resolveDshHome, writeSettingsAtomic } from './host/settings-store.ts'
export { resolveSafeWorkspacePath, sha256Hex } from './host/workspace-path.ts'
export { ResultCache } from './host/result-cache.ts'
export {
  buildCompactDiff,
  diffPreview,
  editFilesBatch,
  parseDelimitedTable,
  readFilesBatch,
  readTableFile,
  replaceAcrossFiles,
  searchWorkspace,
  statFile,
} from './host/file-ops.ts'
export {
  ALL_FAST_OPS_TOOLS,
  FAST_OPS_RESULTS_SERVICE,
  FastOpsController,
  RESIDENT_TOOLS,
  SPECIALIZED_TOOLS,
  type FastOpsResultsService,
} from './host/tool-registry.ts'

const routePrefixes = [ROUTE_PREFIX, '/api/dsh-fast-ops'] as const

class SettingsBodyTooLarge extends Error {}

async function readJsonBody(request: WebRouteRequestLike): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  if (Symbol.asyncIterator in request && typeof request[Symbol.asyncIterator] === 'function') {
    for await (const chunk of request as AsyncIterable<Uint8Array | string>) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
      total += buf.byteLength
      if (total > 64 * 1024) throw new SettingsBodyTooLarge()
      chunks.push(buf)
    }
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  return text === '' ? undefined : JSON.parse(text)
}

function isAuthorizedRequest(ctx: Context, request: WebRouteRequestLike, peer?: WebRoutePeerLike): boolean {
  const addr = request.socket?.remoteAddress
  if (addr !== undefined && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr)) return false
  if (request.headers[REQUEST_HEADER] !== '1' && request.headers['x-dsh-fast-ops'] !== '1') return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  if (peer?.principal?.kind !== undefined && peer.principal.kind !== 'owner') return false

  const userScope = getHostService<UserScopeServiceLike>(ctx, 'userScope')
  if (userScope?.currentScope) {
    const current = userScope.currentScope()
    const scope = userScope.desktopScope?.()
    if (current?.source !== undefined && current.source !== 'desktop') return false
    if (current !== undefined && scope !== undefined && current.principalId !== scope.principalId) return false
  }
  return true
}

export function apply(ctx: Context): void {
  const home = resolveDshHome()
  let cachedSettings: FastOpsSettings = defaultSettings()

  const controller = new FastOpsController({
    ctx,
    getSettings: () => cachedSettings,
  })
  const results: FastOpsResultsService = { putText: input => controller.putText(input) }
  ctx.provide(FAST_OPS_RESULTS_SERVICE, results)
  ctx.provide('fastOpsTableCapability', {
    state: controller.tableAnalysisState.bind(controller),
    enable: controller.enableTableAnalysis.bind(controller),
  })

  const initialSettings = readSettings(home).then((loaded) => {
    cachedSettings = loaded
    controller.reapply()
  }).catch(() => {})

  const handleRequest = async (
    request: WebRouteRequestLike,
    response: WebRouteResponseLike,
    peer?: WebRoutePeerLike,
  ): Promise<void> => {
    if (!isAuthorizedRequest(ctx, request, peer)) {
      sendJson(response, 403, { error: 'forbidden' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://localhost')
    const prefix = routePrefixes.find(base => url.pathname.startsWith(base + '/'))
    const path = prefix && url.pathname.slice(prefix.length)
    const method = (request.method ?? 'GET').toUpperCase()
    try {
      await initialSettings
      if (method === 'GET' && path === '/state') {
        sendJson(response, 200, {
          settings: cachedSettings,
          counters: controller.counters,
          astAvailable: await controller.isAstAvailable(),
          cache: controller.cache.stats(),
        })
        return
      }
      if (method === 'GET' && path === '/settings') {
        cachedSettings = await readSettings(home)
        controller.reapply()
        sendJson(response, 200, { settings: cachedSettings })
        return
      }
      if (method === 'POST' && path === '/settings') {
        let body: unknown
        try {
          body = await readJsonBody(request)
        } catch (error) {
          sendJson(response, error instanceof SettingsBodyTooLarge ? 413 : 400, { error: 'invalid-settings-body' })
          return
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(response, 400, { error: 'invalid-settings-body' })
          return
        }
        const saved = await writeSettingsAtomic(body, home)
        cachedSettings = saved.settings
        controller.reapply()
        sendJson(response, 200, saved)
        return
      }
      if (method === 'POST' && path === '/cache/reclaim') {
        const reclaimed = controller.cache.reclaimAll()
        sendJson(response, 200, { reclaimed, cache: controller.cache.stats() })
        return
      }
      sendJson(response, 404, { error: 'not-found' })
    } catch (error) {
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  ctx.effect(() => controller.mount())
  const mountWebServer = (webServer: WebServerLike): (() => void) => {
    const stops = routePrefixes.flatMap(prefix => {
      if (webServer.register) return [webServer.register({ path: prefix, kind: 'prefix', handler: handleRequest })]
      return [
        ['GET', '/state'], ['GET', '/settings'], ['POST', '/settings'], ['POST', '/cache/reclaim'],
      ].map(([method, path]) => webServer.route?.(method, prefix + path, handleRequest))
    })
    return () => { for (const stop of stops) stop?.() }
  }

  const existingWebServer = getHostService<WebServerLike>(ctx, 'webServer')
  if (existingWebServer) {
    ctx.effect(() => mountWebServer(existingWebServer))
  } else if (typeof (ctx as unknown as { inject?: unknown }).inject === 'function') {
    (ctx as unknown as {
      inject: (deps: string[], cb: (scoped: { webServer?: WebServerLike }) => (() => void) | void) => void
    }).inject(['webServer'], (scoped) => {
      const ws = scoped?.webServer ?? getHostService<WebServerLike>(ctx, 'webServer')
      if (!ws) return
      return mountWebServer(ws)
    })
  }
}
