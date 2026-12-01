import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { Duplex, Readable, Writable } from 'node:stream'

import { Service } from '@deepseek-ai/cordis'
import { renderIndexInjections } from '@deepseek-ai/dsh-host-webserver'

const LOOPBACK_HOST = '127.0.0.1'

function routePath(value) {
  if (typeof value !== 'string' || value === '' || value[0] !== '/' || (value.length > 1 && value.endsWith('/')) || /[?#\0\r\n]/u.test(value)) {
    throw new TypeError('desktop pipe route path is invalid')
  }
  return value
}

function headersRecord(headers) {
  const out = Object.create(null)
  for (const [name, value] of headers.entries()) out[name.toLowerCase()] = value
  // Requests can only arrive after the Electron main process has authenticated
  // to the private pipe. Present that trusted local carrier to official Host
  // routes as the loopback HTTP authority they already validate.
  out.host = LOOPBACK_HOST
  out.origin = `http://${LOOPBACK_HOST}`
  out['sec-fetch-site'] = 'same-origin'
  return out
}

function nodeRequest(request) {
  const stream = request.body === null
    ? Readable.from([])
    : Readable.fromWeb(request.body)
  stream.method = request.method
  const url = new URL(request.url)
  stream.url = `${url.pathname}${url.search}`
  stream.headers = headersRecord(request.headers)
  stream.socket = { remoteAddress: LOOPBACK_HOST }
  // node:http owns an error listener for IncomingMessage. This carrier is a
  // plain Readable, so retain the same crash-safe baseline when cancellation
  // destroys a request before a route consumes it.
  stream.on('error', () => {})
  if (request.signal.aborted) stream.destroy(request.signal.reason instanceof Error ? request.signal.reason : undefined)
  else request.signal.addEventListener('abort', () => {
    stream.emit('aborted')
    stream.destroy(request.signal.reason instanceof Error ? request.signal.reason : undefined)
  }, { once: true })
  return stream
}

const CARRIER_CHUNK_BYTES = 192 * 1024
const MAX_CARRIER_WRITE_BYTES = 32 * 1024 * 1024

class CarrierDuplex extends Duplex {
  #input
  #reading = false
  #writer
  #outputController

  constructor(input) {
    super({ writableHighWaterMark: 64 * 1024 })
    this.#input = input[Symbol.asyncIterator]?.() ?? input[Symbol.iterator]()
    const output = new TransformStream({ start: controller => { this.#outputController = controller } })
    this.#writer = output.writable.getWriter()
    this.output = output.readable
    this.remoteAddress = LOOPBACK_HOST
    // Closing the consumer must release a writer even when the upgrade
    // handler did not attach its own error listener.
    this.on('error', () => {})
    void this.#writer.closed.catch(error => this.destroy(error ?? new Error('desktop pipe WebSocket consumer closed')))
  }

  _read() {
    if (this.#reading || this.#input === undefined) return
    this.#reading = true
    void this.#readInput(this.#input).catch(error => this.destroy(error)).finally(() => { this.#reading = false })
  }

  async #readInput(input) {
    while (!this.destroyed) {
      const { value, done } = await input.next()
      if (this.destroyed) return
      if (done) {
        this.#input = undefined
        this.push(null)
        return
      }
      if (typeof value !== 'string' || value.length > 700_000) throw new Error('desktop pipe WebSocket frame is invalid')
      if (!this.push(Buffer.from(value, 'base64'))) return
    }
  }

  write(chunk, encoding, callback) {
    if (this.#exceedsWriteBudget(chunk, encoding)) {
      this.#rejectWrite(typeof encoding === 'function' ? encoding : callback)
      return false
    }
    return super.write(chunk, encoding, callback)
  }

  end(chunk, encoding, callback) {
    if (chunk != null && typeof chunk !== 'function' && this.#exceedsWriteBudget(chunk, encoding)) {
      this.#rejectWrite(typeof encoding === 'function' ? encoding : callback)
      return this
    }
    return super.end(chunk, encoding, callback)
  }

  #exceedsWriteBudget(chunk, encoding) {
    return !this.destroyed && !this.writableEnded && this.writableLength + Buffer.byteLength(chunk,
      typeof encoding === 'string' ? encoding : undefined) > MAX_CARRIER_WRITE_BYTES
  }

  #rejectWrite(callback) {
    const error = new Error('desktop pipe WebSocket write budget exceeded')
    if (typeof callback === 'function') queueMicrotask(() => callback(error))
    this.destroy(error)
  }

  _write(chunk, _encoding, callback) {
    void this.#writeChunks(chunk).then(() => callback(),
      error => callback(error ?? new Error('desktop pipe WebSocket consumer closed')))
  }

  async #writeChunks(bytes) {
    if (bytes.length > MAX_CARRIER_WRITE_BYTES) throw new Error('desktop pipe WebSocket write budget exceeded')
    for (let offset = 0; offset < bytes.length; offset += CARRIER_CHUNK_BYTES) {
      await this.#writer.write(bytes.subarray(offset, offset + CARRIER_CHUNK_BYTES).toString('base64'))
    }
  }

  _final(callback) {
    void this.#writer.close().then(() => callback(), callback)
  }

  _destroy(error, callback) {
    const input = this.#input
    this.#input = undefined
    // An in-flight read can be waiting on the outer pipe. Close our own
    // stream now and let that pipe's cancellation release the iterator.
    if (input?.return) void Promise.resolve().then(() => input.return()).catch(() => {})
    if (!this.writableFinished) {
      if (error) this.#outputController.error(error)
      else this.#outputController.terminate()
      void this.#writer.abort(error).catch(() => {})
    }
    callback(error)
  }

  setTimeout() { return this }
  setNoDelay() { return this }
  setKeepAlive() { return this }
}

class FetchResponseBridge extends Writable {
  #headers = new Headers()
  #writer
  #readable
  #transformController
  #resolve
  #settled = false

  statusCode = 200
  statusMessage = undefined
  headersSent = false

  constructor(method) {
    super({ highWaterMark: 64 * 1024 })
    const transform = new TransformStream({ start: controller => { this.#transformController = controller } })
    this.#writer = transform.writable.getWriter()
    this.#readable = transform.readable
    this.response = new Promise(resolve => { this.#resolve = resolve })
    this.method = method
    this.on('error', () => {})
    void this.#writer.closed.catch(error => this.destroy(error))
  }

  setHeader(name, value) {
    if (this.destroyed) return this
    if (this.headersSent) throw new Error('headers already sent')
    this.#headers.set(name, Array.isArray(value) ? value.join(', ') : String(value))
    return this
  }

  getHeader(name) {
    return this.#headers.get(name) ?? undefined
  }

  hasHeader(name) {
    return this.#headers.has(name)
  }

  removeHeader(name) {
    if (this.destroyed) return
    if (this.headersSent) throw new Error('headers already sent')
    this.#headers.delete(name)
  }

  writeHead(statusCode, statusMessageOrHeaders, maybeHeaders) {
    if (this.destroyed) return this
    this.statusCode = statusCode
    const headers = typeof statusMessageOrHeaders === 'string' ? maybeHeaders : statusMessageOrHeaders
    if (typeof statusMessageOrHeaders === 'string') this.statusMessage = statusMessageOrHeaders
    if (headers !== undefined) {
      for (const [name, value] of Object.entries(headers)) this.setHeader(name, value)
    }
    this.flushHeaders()
    return this
  }

  flushHeaders() {
    if (this.headersSent) return
    this.headersSent = true
    this.#settled = true
    const body = this.method === 'HEAD' || this.statusCode === 204 || this.statusCode === 304
      ? null
      : this.#readable
    this.#resolve(new Response(body, { status: this.statusCode, headers: this.#headers }))
  }

  write(chunk, encoding, callback) {
    if (this.destroyed || this.writableEnded) return false
    this.flushHeaders()
    return super.write(chunk, encoding, callback)
  }

  _write(chunk, _encoding, callback) {
    if (this.method === 'HEAD' || this.statusCode === 204 || this.statusCode === 304) {
      callback()
      return
    }
    void this.#writer.write(chunk).then(() => callback(), callback)
  }

  end(chunk, encoding, callback) {
    if (this.destroyed || this.writableEnded) return this
    this.flushHeaders()
    return super.end(chunk, encoding, callback)
  }

  _final(callback) {
    void this.#writer.close().then(() => callback(), callback)
  }

  _destroy(error, callback) {
    if (!this.#settled) {
      this.statusCode = 500
      this.flushHeaders()
    }
    if (!this.writableFinished) this.#transformController.error(error ?? new Error('desktop pipe response closed'))
    void this.#writer.abort(error).catch(() => {})
    callback(error)
  }
}

function safeLogError(ctx, error) {
  ctx.logger.warn(error instanceof Error ? new Error(`desktop pipe route failed: ${error.name}`) : new Error('desktop pipe route failed'))
}

export class DesktopPipeWebServer extends Service {
  exact = new Map()
  prefixes = new Map()
  upgrades = new Map()
  indexTaps = []
  fallback

  constructor(ctx) {
    super(ctx, 'webServer')
  }

  get host() {
    return LOOPBACK_HOST
  }

  get port() {
    return 0
  }

  register(route) {
    if (route?.kind !== 'exact' && route?.kind !== 'prefix') throw new TypeError('desktop pipe route kind is invalid')
    if (typeof route.handler !== 'function' && typeof route.resource !== 'function') throw new TypeError('desktop pipe route responder is invalid')
    const path = routePath(route.path)
    const table = route.kind === 'exact' ? this.exact : this.prefixes
    if (table.has(path)) throw new Error(`desktop pipe: duplicate ${route.kind} route ${JSON.stringify(path)}`)
    table.set(path, { ...route, path })
    return () => { table.delete(path) }
  }

  registerUpgrade(route) {
    const path = routePath(route?.path)
    if (typeof route.handler !== 'function') throw new TypeError('desktop pipe upgrade handler is invalid')
    if (this.upgrades.has(path)) throw new Error(`desktop pipe: duplicate upgrade route ${JSON.stringify(path)}`)
    this.upgrades.set(path, { ...route, path })
    return () => { this.upgrades.delete(path) }
  }

  registerFallback(fallback) {
    const responder = typeof fallback === 'function' ? { handler: fallback } : fallback
    if (typeof responder?.handler !== 'function' && typeof responder?.resource !== 'function') throw new TypeError('desktop pipe fallback is invalid')
    if (this.fallback !== undefined) throw new Error('desktop pipe: fallback already registered')
    this.fallback = responder
    return () => { this.fallback = undefined }
  }

  tapIndex(transform) {
    if (typeof transform !== 'function') throw new TypeError('desktop pipe index transform is invalid')
    this.indexTaps.push(transform)
    return () => {
      const at = this.indexTaps.indexOf(transform)
      if (at !== -1) this.indexTaps.splice(at, 1)
    }
  }

  collectIndexInjections(peer) {
    const table = []
    this.ctx.emit('webserver/index-inject', table, peer)
    return table
  }

  applyIndexTaps(html) {
    let output = html
    for (const transform of this.indexTaps) output = transform(output)
    return output
  }

  renderIndex(html, peer) {
    return this.applyIndexTaps(renderIndexInjections(html, this.collectIndexInjections(peer)))
  }

  match(pathname) {
    const exact = this.exact.get(pathname)
    if (exact !== undefined) return exact
    let best
    for (const [prefix, route] of this.prefixes) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      if (best === undefined || prefix.length > best.path.length) best = route
    }
    return best
  }

  upgrade(pathname) {
    return this.upgrades.get(pathname)
  }

  getOrigin() {
    return `http://${this.host}`
  }

  routeAdmission(route, req, url, transport, signal) {
    const facts = { headers: req.headers, method: req.method, url, transport, signal, socket: req.socket }
    const policy = typeof route.auth === 'function' ? route.auth(facts) : route.auth ?? 'required'
    if (policy === 'deny') return { kind: 'deny', status: 403 }
    return this.ctx.bail(this, 'webserver/authorize', facts, policy)
      ?? (typeof route.resource === 'function' || typeof this.ctx.get('connection')?.admit === 'function'
        ? { kind: 'deny', status: 503 }
        : { kind: 'allow' })
  }

  async readResource(request, peer) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
    const url = new URL(request.url)
    const route = this.match(url.pathname) ?? this.fallback
    if (typeof route?.resource !== 'function') return new Response(null, { status: 404 })
    const policy = typeof route.auth === 'function' ? route.auth({ url, headers: request.headers, method: request.method, transport: 'http', signal: request.signal }) : route.auth
    if (policy === 'deny') return new Response(null, { status: 403 })
    const response = await route.resource(request, peer)
    if (request.method !== 'HEAD') return response
    await response.body?.cancel()
    return new Response(null, response)
  }

  async fetch(request) {
    const url = new URL(request.url)
    const route = this.match(url.pathname) ?? this.fallback
    if (route === undefined) return new Response('not found', { status: 404 })
    if (route.resource !== undefined && request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
    }
    const req = nodeRequest(request)
    const res = new FetchResponseBridge(request.method)
    Promise.resolve()
      .then(() => this.ctx.waterfall(this, 'webserver/request', req, res, async () => {
        const admission = this.routeAdmission(route, req, url, 'http', request.signal)
        if (admission.kind === 'deny') {
          res.writeHead(admission.status, { 'cache-control': 'no-store' })
          res.end()
          return
        }
        if (route.resource === undefined) return route.handler(req, res, admission.peer)
        const resourceRequest = new Request(request, { headers: req.headers })
        const response = await route.resource(resourceRequest, admission.peer)
        const headers = Object.fromEntries(response.headers)
        const cookies = response.headers.getSetCookie()
        if (cookies.length > 0) headers['set-cookie'] = cookies
        res.writeHead(response.status, headers)
        if (request.method === 'HEAD') await response.body?.cancel()
        else if (response.body !== null) {
          for await (const chunk of response.body) {
            if (!res.write(chunk)) await once(res, 'drain', { signal: request.signal })
          }
        }
        res.end()
      }))
      .catch(error => {
        safeLogError(this.ctx, error)
        if (res.headersSent) res.destroy(error instanceof Error ? error : undefined)
        else {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('request failed')
        }
      })
    request.signal.addEventListener('abort', () => res.destroy(request.signal.reason instanceof Error ? request.signal.reason : undefined), { once: true })
    return res.response
  }

  get protocol() {
    return 'http:'
  }

  authenticatedEntryUrl() {
    const base = `http://${this.host}/`
    const connection = this.ctx.get('connection')
    if (typeof connection?.authenticatedUrl === 'function') return connection.authenticatedUrl(base)
    const entries = []
    this.ctx.emit('webserver/entry-url', base, entries)
    const entry = entries.find(candidate => candidate.label === 'dsh web')
    if (entry === undefined) throw new Error('desktop pipe requires the official browser entry URL')
    return entry.url
  }

  async authorizeIndex(request) {
    const connection = this.ctx.get('connection')
    if (connection === undefined) throw new Error('desktop pipe index authorization requires Connection')
    const req = nodeRequest(request)
    const res = new FetchResponseBridge(request.method)
    if (typeof connection.authorizeIndex === 'function') {
      return connection.authorizeIndex(req, res) ? undefined : res.response
    }
    let authorized = false
    await this.ctx.waterfall(this, 'webserver/request', req, res, async () => {
      const admission = this.ctx.bail(this, 'webserver/authorize', {
        headers: req.headers, method: req.method, url: new URL(request.url), transport: 'http', signal: request.signal,
      }, 'required')
      const allowed = admission === undefined ? connection.admit(req) : admission
      if (allowed.kind === 'allow' || 'peer' in allowed) {
        authorized = true
        return
      }
      res.writeHead(allowed.status ?? allowed.rejection, { 'cache-control': 'no-store' })
      res.end()
    })
    return authorized ? undefined : res.response
  }

  openDuplex(endpoint, payload, input, signal, browserCookie) {
    if (endpoint !== 'websocket' || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError('desktop pipe duplex request is invalid')
    }
    if (typeof payload.url !== 'string' || payload.url.length === 0 || payload.url.length > 4_096) {
      throw new TypeError('desktop pipe WebSocket URL is invalid')
    }
    const url = new URL(payload.url, `http://${LOOPBACK_HOST}`)
    if (url.origin !== `http://${LOOPBACK_HOST}`) throw new TypeError('desktop pipe WebSocket authority is invalid')
    const route = this.upgrade(url.pathname)
    if (route === undefined) throw new Error('desktop pipe WebSocket route is unavailable')
    if (browserCookie !== undefined && (typeof browserCookie !== 'string' || browserCookie.length === 0
      || browserCookie.length > 4096 || /[\r\n]/u.test(browserCookie))) {
      throw new TypeError('desktop pipe WebSocket browser cookie is invalid')
    }
    const protocols = Array.isArray(payload.protocols)
      ? payload.protocols.filter(value => typeof value === 'string' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(value)).slice(0, 8)
      : []
    const socket = new CarrierDuplex(input)
    const headers = {
      host: LOOPBACK_HOST,
      origin: `http://${LOOPBACK_HOST}`,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-fetch-site': 'same-origin',
      'sec-websocket-key': randomBytes(16).toString('base64'),
      'sec-websocket-version': '13',
      ...(browserCookie === undefined ? {} : { cookie: browserCookie }),
      ...(protocols.length === 0 ? {} : { 'sec-websocket-protocol': protocols.join(', ') }),
    }
    const req = Readable.from([])
    req.method = 'GET'
    req.url = `${url.pathname}${url.search}`
    req.headers = headers
    req.rawHeaders = Object.entries(headers).flatMap(([name, value]) => [name, value])
    req.httpVersion = '1.1'
    req.httpVersionMajor = 1
    req.httpVersionMinor = 1
    req.socket = socket
    const stop = () => socket.destroy(signal.reason instanceof Error ? signal.reason : undefined)
    if (signal.aborted) stop()
    else {
      signal.addEventListener('abort', stop, { once: true })
      socket.once('close', () => signal.removeEventListener('abort', stop))
    }
    const head = Buffer.alloc(0)
    Promise.resolve().then(async () => {
      const admission = this.routeAdmission(route, req, url, 'upgrade', signal)
      if (admission.kind === 'deny') {
        socket.end(`HTTP/1.1 ${admission.status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
        return
      }
      await this.ctx.waterfall(this, 'webserver/upgrade', req, socket, head, admission.peer, async () => {
        if (!socket.destroyed) await route.handler(req, socket, head, admission.peer)
      })
    }).catch(error => socket.destroy(error instanceof Error ? error : undefined))
    return socket.output
  }
}

class DesktopPipeWebRuntime extends Service {
  trustedHosts = []

  constructor(ctx) {
    super(ctx, 'webRuntime')
  }
}

export const name = 'desktop-pipe-webserver'
export const inject = []

export function apply(ctx) {
  new DesktopPipeWebServer(ctx)
  new DesktopPipeWebRuntime(ctx)
  ctx.provide('webApp', { getAdvertisedUrl: () => 'dsh-runtime://app/' })
}
