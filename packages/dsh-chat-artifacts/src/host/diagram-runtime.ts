import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { MINDMAP_RUNTIME_PATH } from '../core/mindmap.ts'
import { VISUALIZATION_RUNTIME } from '../core/visualization.ts'

const require = createRequire(import.meta.url)
function registerRuntime(ctx: Context, path: string, locate: () => string | URL, sizeLimit: number, keepInMemory = true): () => void {
  let bundledRuntime: Promise<string> | undefined
  async function readRuntime(): Promise<string> {
    const location = locate()
    if ((await stat(location)).size > sizeLimit) throw new Error('Diagram runtime exceeds its size limit.')
    return readFile(location, 'utf8')
  }
  return ctx.webServer.register({
    kind: 'exact', path,
    async handler(request, response, route) {
      if (request.method !== 'GET' || route?.principal?.kind !== 'owner'
        || request.headers['x-dsh-artifact-runtime'] !== '1' || request.headers['sec-fetch-site'] === 'cross-site') {
        response.writeHead(403).end()
        return
      }
      try {
        const source = await (keepInMemory ? (bundledRuntime ??= readRuntime()) : readRuntime())
        response.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, max-age=3600',
        }).end(source)
      } catch { bundledRuntime = undefined; response.writeHead(503).end() }
    },
  })
}

export function mountDiagramRuntime(ctx: Context): void {
  ctx.inject(['webServer'], scope => {
    scope.effect(() => registerRuntime(scope, '/api/dsh-artifacts/mermaid-runtime',
      () => require.resolve('@mermaid-js/tiny'), 8 * 1024 * 1024))
    scope.effect(() => registerRuntime(scope, MINDMAP_RUNTIME_PATH,
      () => new URL('./markmap-renderer.js', import.meta.url), 1024 * 1024))
    for (const kind of ['echarts', 'excalidraw'] as const) {
      scope.effect(() => registerRuntime(scope, VISUALIZATION_RUNTIME[kind],
        () => new URL(`./${kind}-renderer.js`, import.meta.url), 5 * 1024 * 1024, false))
    }
  })
}
