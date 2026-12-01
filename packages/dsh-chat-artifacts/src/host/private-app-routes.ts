import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from './private-app-sdk.ts'
import { asObject, McpAppError, type JsonRecord } from '../core/mcp-apps.ts'
import {
  APP_STORAGE_QUOTA, PRIVATE_APP_API, appStorageInput, parseFlashcardReview, parsePrivateAppBundle, type AppStorageOperation,
} from '../core/private-app.ts'
import { privateAppOwner, type PrivateAppStore } from './private-app-store.ts'

const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function allowed(req: IncomingMessage, peer: Parameters<WebRoute['handler']>[2]): boolean {
  if (peer?.principal.kind !== 'owner' || !LOCAL_ADDRESSES.has(req.socket.remoteAddress ?? '')
    || req.headers['x-dsh-private-apps'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try { return new URL(origin).host === req.headers.host } catch { return false }
}

function respond(res: ServerResponse, status: number, payload: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(payload))
}

async function body(req: IncomingMessage, limit = 128 * 1024): Promise<JsonRecord> {
  if (!/^application\/json(?:;|$)/iu.test(req.headers['content-type'] ?? '')) throw new McpAppError(-32602, 'Expected JSON')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const item = Buffer.from(chunk)
    bytes += item.byteLength
    if (bytes > limit) throw new McpAppError(-32602, 'App input is too large')
    chunks.push(item)
  }
  try {
    const parsed = asObject(JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')))
    if (parsed) return parsed
  } catch {}
  throw new McpAppError(-32602, 'Invalid JSON')
}

export function registerPrivateAppRoutes(ctx: Context, store: PrivateAppStore): () => void {
  return ctx.webServer.register({
    kind: 'prefix', path: PRIVATE_APP_API, auth: 'required',
    async handler(req, res, peer) {
      try {
        if (!allowed(req, peer)) throw new McpAppError(-32001, 'Access denied')
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(PRIVATE_APP_API.length)
        const owner = privateAppOwner(ctx)
        const app = /^\/(app_[a-f0-9]{32})(?:\/(pin|export|storage|review))?$/u.exec(path)
        let result: unknown
        if (req.method === 'GET' && path === '/pinned') {
          result = await store.pinned(owner)
        } else if (req.method === 'POST' && path === '/import') {
          result = await store.importApp(owner, parsePrivateAppBundle(await body(req, APP_STORAGE_QUOTA + 256 * 1024)))
        } else if (app && req.method === 'GET' && !app[2]) {
          result = await store.describe(owner, app[1]!)
        } else if (app?.[2] && req.method === 'POST') {
          const data = await body(req)
          const appId = app[1]!
          const route = app[2]
          if (route === 'pin' && typeof data.pinned === 'boolean') result = await store.pin(owner, appId, data.pinned)
          else if (route === 'export') result = await store.exportApp(owner, appId, data.withData === true)
          else if (route === 'review') result = await store.reviewFlashcard(owner, appId, parseFlashcardReview(data))
          else if (route === 'storage' && typeof data.operation === 'string') {
            const args = appStorageInput(data.operation, asObject(data.data) ?? {})
            result = await store.storage(owner, appId, data.operation as AppStorageOperation, args)
          } else throw new McpAppError(-32602, 'Invalid app action')
        } else {
          throw new McpAppError(-32004, 'Private app route is unavailable')
        }
        respond(res, 200, { result })
      } catch (error) {
        const code = error instanceof McpAppError ? error.code : -32000
        const message = error instanceof McpAppError ? error.message : 'Private app request failed'
        const status = code === -32004 ? 404 : code === -32001 ? 403 : code === -32029 ? 429
          : code === -32005 || code === -32009 ? 409 : code === -32602 ? 400 : 500
        respond(res, status, { error: { code, message } })
      }
    },
  })
}
