import { open, readFile, stat } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'

const CONTENT_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
})

// Large bundles can be consumed by the pipe a chunk at a time. Small static
// resources and index templates still share in-flight reads between requests.
const ASSET_CHUNK_BYTES = 128 * 1024

async function openAssetStream(path, signal) {
  signal.throwIfAborted()
  const file = await open(path, 'r')
  let abort
  const close = () => {
    signal.removeEventListener('abort', abort)
    return file.close()
  }
  return new ReadableStream({
    start(controller) {
      abort = () => {
        controller.error(signal.reason)
        void close().catch(() => {})
      }
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    },
    async pull(controller) {
      try {
        const { bytesRead, buffer } = await file.read({ buffer: new Uint8Array(ASSET_CHUNK_BYTES) })
        if (bytesRead === 0) {
          await close()
          controller.close()
        } else controller.enqueue(buffer.subarray(0, bytesRead))
      } catch (error) {
        await close()
        throw error
      }
    },
    cancel: close,
  }, { highWaterMark: 0 })
}

function safeFrontendPath(dist, pathname) {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return undefined }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')
    || decoded.split('/').some(segment => /[. ]$/u.test(segment))) return undefined
  const candidate = resolve(dist, `.${decoded}`)
  const difference = relative(dist, candidate)
  return difference !== '..' && !difference.startsWith(`..${sep}`) ? candidate : undefined
}

export function createDesktopFrontendFetch({ dist, authorizeIndex, renderIndex, bootstrap, readAsset = readFile }) {
  const root = resolve(dist)
  const indexPath = join(root, 'index.html')
  const pending = new Map()
  const isIndexPath = path => path.toLowerCase() === indexPath.toLowerCase()
  const read = path => {
    let operation = pending.get(path)
    if (operation === undefined) {
      operation = (async () => {
        if (!isIndexPath(path)) {
          const info = await stat(path)
          if (!info.isFile()) throw new Error('not a frontend file')
          if (info.size >= ASSET_CHUNK_BYTES) return null
        }
        return readAsset(path)
      })().finally(() => pending.delete(path))
      pending.set(path, operation)
    }
    return operation
  }
  return async (request, peer) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
    const { pathname } = new URL(request.url)
    let filePath = pathname === '/' ? indexPath : safeFrontendPath(root, pathname)
    if (filePath === undefined) return new Response('not found', { status: 404 })
    let body
    try {
      if (request.method === 'HEAD' && !isIndexPath(filePath)) {
        const file = await open(filePath, 'r')
        try {
          if (!(await file.stat()).isFile()) return new Response('not found', { status: 404 })
        } finally {
          await file.close()
        }
      } else {
        body = await read(filePath) ?? await openAssetStream(filePath, request.signal)
      }
    } catch (error) {
      request.signal.throwIfAborted()
      if (error?.code !== 'ENOENT' || isIndexPath(filePath) || extname(pathname) !== '') return new Response('not found', { status: 404 })
      filePath = indexPath
      try { body = await read(filePath) } catch { return new Response('not found', { status: 404 }) }
    }
    const isIndex = isIndexPath(filePath)
    if (isIndex) {
      const authorizationResponse = await authorizeIndex(request)
      if (authorizationResponse !== undefined) return authorizationResponse
      body = renderIndex(body.toString('utf8').replace('</head>', `${bootstrap}</head>`), peer)
    }
    return new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        'content-type': CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': isIndex ? 'no-store' : 'public, max-age=31536000, immutable',
      },
    })
  }
}
