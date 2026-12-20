import { desktopModuleLayerBootstrap } from './skin-cascade.mjs'

export function installDesktopTransportBridge(target = globalThis, { accountCallbackOrigin, workbenchFeatures = {}, primeEvents = false } = {}) {
  if (accountCallbackOrigin !== undefined && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(accountCallbackOrigin)) {
    throw new TypeError('Desktop account callback requires a loopback HTTP origin')
  }
  if (accountCallbackOrigin !== undefined && Number(new URL(accountCallbackOrigin).port) > 65535) {
    throw new TypeError('Desktop account callback port is invalid')
  }
  const bridge = target.dshDesktopTransport ?? target.dshDesktop
  if (!bridge || typeof bridge.openRuntimeStream !== 'function') {
    throw new Error('Desktop transport bridge is unavailable')
  }

  const queues = new Map()
  const pendingFrames = new Map()
  const featureIds = new Map(Object.entries(workbenchFeatures))
  const featureListeners = new Set()
  let features = Object.freeze(Object.create(null))
  let inventoryGeneration = 0
  function publishFeatures(next) {
    features = Object.freeze(next)
    for (const listener of featureListeners) {
      try { listener() } catch { /* An optional view subscriber cannot fail the SDK request. */ }
    }
  }
  // The native manager already requests this inventory together with listBundles. Observe its
  // JSON read once, without another scan, another body decode, or changing the public response.
  async function readFeatureInventory(input, init) {
    const generation = ++inventoryGeneration
    let response
    try { response = await target.fetch(input, init) }
    catch (error) {
      if (generation === inventoryGeneration) publishFeatures(Object.create(null))
      throw error
    }
    if (!response.ok && generation === inventoryGeneration) publishFeatures(Object.create(null))
    const read = response.json.bind(response)
    response.json = async () => {
      let envelope
      try { envelope = await read() }
      catch (error) {
        if (generation === inventoryGeneration) publishFeatures(Object.create(null))
        throw error
      }
      if (generation === inventoryGeneration) {
        const next = Object.create(null)
        if (response.ok && envelope?.type === 'server-response' && envelope.result?.ok && Array.isArray(envelope.result.value)) {
          for (const row of envelope.result.value) {
            const ids = featureIds.get(row?.moduleName)
            if (!ids || typeof row.enabled !== 'boolean' || typeof row.entryId !== 'string') continue
            const id = ids.find(id => row.entryId === 'include:' + id && (row.patchId == null || row.patchId === id))
            if (!id) continue
            // Ambiguous composition has no single switch. Never operate on a legacy wrapper or another driver.
            next[row.moduleName] = Object.hasOwn(next, row.moduleName) ? null : Object.freeze({
              entryId: row.entryId, rowId: id, enabled: row.enabled, phase: row.fiberPhase,
              readOnlyReason: row.readOnlyReason ?? (row.patchId !== id ? 'unaddressable' : undefined),
            })
          }
        }
        publishFeatures(next)
      }
      return envelope
    }
    return response
  }
  async function observeFeatureToggle(input, init) {
    let entryId
    let requestedEnabled
    try {
      const rawBody = typeof init?.body === 'string'
        ? init.body
        : input instanceof target.Request ? await input.clone().text() : undefined
      if (typeof rawBody === 'string' && rawBody.length <= 16_384) {
        const parsed = JSON.parse(rawBody)
        const args = parsed?.payload?.args
        if (Array.isArray(args)) {
          if (typeof args[0] === 'string') entryId = args[0]
          if (typeof args[1] === 'boolean') requestedEnabled = args[1]
        } else if (args && typeof args === 'object') {
          const rawId = args.id ?? args.entryId
          if (typeof rawId === 'string') entryId = rawId
          if (typeof args.enabled === 'boolean') requestedEnabled = args.enabled
        }
      }
    } catch { /* Never interfere with the underlying SDK RPC. */ }
    const response = await target.fetch(input, init)
    if (!entryId || typeof requestedEnabled !== 'boolean' || !response.ok) return response
    const read = response.json.bind(response)
    response.json = async () => {
      const envelope = await read()
      if (envelope?.type === 'server-response' && envelope.result?.ok) {
        const nextEnabled = typeof envelope.result.value?.enabled === 'boolean'
          ? envelope.result.value.enabled
          : requestedEnabled
        let changed = false
        const next = Object.create(null)
        for (const [pkgName, row] of Object.entries(features)) {
          if (row && row.entryId === entryId && row.enabled !== nextEnabled) {
            next[pkgName] = Object.freeze({ ...row, enabled: nextEnabled })
            changed = true
          } else {
            next[pkgName] = row
          }
        }
        if (changed) publishFeatures(next)
      }
      return envelope
    }
    return response
  }

  let opening = 0
  let quiescing = false
  let reservation
  bridge.onRuntimeStream(frame => {
    if (frame.type === 'lifecycle') {
      if (frame.phase === 'quiescing') {
        quiescing = true
        reservation?.discard()
        inventoryGeneration++
        publishFeatures(Object.create(null))
      }
      else if (frame.phase === 'resumed') {
        quiescing = false
        for (const queue of queues.values()) queue.wake?.()
      }
      return
    }
    const queue = queues.get(frame.id)
    if (queue === undefined) {
      if (opening === 0) return
      const pending = pendingFrames.get(frame.id) ?? []
      pending.push(frame)
      pendingFrames.set(frame.id, pending)
      return
    }
    queue.frames.push(frame)
    queue.wake?.()
  })

  // RC2 starts the catalog watches just before the event handshake. Their
  // cold snapshots can occupy the Host for seconds. Admit $events first,
  // with a bounded fallback for clients that never subscribe to events.
  let eventsStarted = false
  let releaseCatalog
  let catalogWait
  function startStream(endpoint, payload, signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new target.DOMException('The operation was aborted.', 'AbortError'))
    }
    if (endpoint === '$events') {
      eventsStarted = true
      releaseCatalog?.()
    }
    if (!eventsStarted && (endpoint === 'sessionStatus/follow' || endpoint === 'workspace/follow')) {
      catalogWait ??= new Promise(resolve => {
        const timer = setTimeout(() => releaseCatalog?.(), 250)
        releaseCatalog = () => {
          clearTimeout(timer)
          releaseCatalog = undefined
          resolve()
        }
      })
      return catalogWait.then(() => {
        signal.throwIfAborted()
        return bridge.openRuntimeStream(endpoint, payload)
      })
    }
    return bridge.openRuntimeStream(endpoint, payload)
  }

  function openStream(endpoint, payload, signal, uplink) {
    if (endpoint === '$events' && reservation) {
      const lease = reservation
      if (!signal?.aborted && !quiescing && uplink === undefined && payload?.args
        && Object.keys(payload).length === 1 && Object.keys(payload.args).length === 0
        && Object.getPrototypeOf(payload.args) === Object.prototype && !lease.failed) {
        lease.release()
        if (signal) {
          const abort = () => lease.stream.cancel(signal.reason)
          signal.addEventListener('abort', abort, { once: true })
          lease.detach = () => signal.removeEventListener('abort', abort)
        }
        return lease.stream
      }
      lease.discard()
    }
    return createStream(endpoint, payload, signal, uplink)
  }

  function createStream(endpoint, payload, signal, uplink, lease) {
    const controller = signal === undefined ? new target.AbortController() : undefined
    const activeSignal = signal ?? controller.signal
    const state = {
      id: undefined, frames: [], wake: undefined, cancelled: activeSignal.aborted, finished: false,
      reason: activeSignal.reason, consumed: 0, acknowledged: 0, ackTimer: undefined,
    }
    const flushAcknowledgement = () => {
      clearTimeout(state.ackTimer)
      state.ackTimer = undefined
      if (state.cancelled || state.finished || state.consumed <= state.acknowledged) return
      state.acknowledged = state.consumed
      Promise.resolve(bridge.acknowledgeRuntimeStream(state.id, state.consumed)).catch(error => stop(error))
    }
    const consumed = frame => {
      if (!Number.isSafeInteger(frame.sequence) || typeof bridge.acknowledgeRuntimeStream !== 'function') return
      state.consumed = frame.sequence
      if (state.consumed - state.acknowledged >= 16) flushAcknowledgement()
      else if (state.ackTimer === undefined) state.ackTimer = setTimeout(flushAcknowledgement, 0)
    }
    const cleanup = () => {
      lease?.detach?.()
      clearTimeout(state.ackTimer)
      state.ackTimer = undefined
      state.frames.length = 0
      queues.delete(state.id)
      pendingFrames.delete(state.id)
      activeSignal.removeEventListener('abort', abort)
      state.wake?.()
    }
    const stop = reason => {
      if (state.cancelled || state.finished) return
      state.cancelled = true
      state.reason = reason ?? new Error('Runtime stream cancelled')
      cleanup()
      if (state.id !== undefined) bridge.cancelRuntimeStream(state.id)
    }
    const abort = () => stop(activeSignal.reason)
    opening += 1
    const started = startStream(endpoint, payload, activeSignal).then(id => {
      state.id = id
      if (state.cancelled) {
        bridge.cancelRuntimeStream(id)
        return id
      }
      queues.set(id, state)
      const pending = pendingFrames.get(id)
      if (pending !== undefined) {
        state.frames.push(...pending)
        pendingFrames.delete(id)
        state.wake?.()
      }
      return id
    }, error => {
      if (lease) lease.failed = true
      state.finished = true
      cleanup()
      throw error
    }).finally(() => {
      opening -= 1
      if (opening === 0) pendingFrames.clear()
    })
    if (!state.cancelled) activeSignal.addEventListener('abort', abort, { once: true })
    void started.catch(() => {})
    if (endpoint !== 'websocket') {
      void (async () => {
        const id = await started
        if (uplink !== undefined) {
          for await (const value of uplink) {
            activeSignal.throwIfAborted()
            if (state.cancelled || state.finished) return
            if (!await bridge.writeRuntimeStream(id, value)) throw new Error('Runtime stream input is closed')
          }
        }
        if (!state.cancelled && !state.finished && typeof bridge.endRuntimeStream === 'function') {
          await bridge.endRuntimeStream(id)
        }
      })().catch(error => {
        if (state.cancelled || state.finished) return
        state.frames.push({ type: 'error', message: error instanceof Error ? error.message : 'Runtime stream input failed' })
        state.wake?.()
      })
    }
    return {
      async *[Symbol.asyncIterator]() {
        try {
          await started
          for (;;) {
            while (!state.cancelled && (state.frames.length === 0 || (quiescing && state.frames[0].type !== 'item'))) {
              await new Promise(resolve => { state.wake = resolve })
            }
            state.wake = undefined
            if (state.cancelled) throw state.reason ?? new Error('Runtime stream cancelled')
            const frame = state.frames.shift()
            if (frame.type === 'item') {
              yield frame.value
              consumed(frame)
            }
            else if (frame.type === 'end') return
            else throw new Error(frame.message ?? 'Runtime stream failed')
          }
        } finally {
          state.finished = true
          cleanup()
          if (state.id !== undefined) bridge.cancelRuntimeStream(state.id)
        }
      },
      write: async value => {
        const id = await started
        if (!await bridge.writeRuntimeStream(id, value)) throw new Error('Runtime stream input is closed')
      },
      close: async () => {
        stop(new Error('Runtime stream closed'))
        controller?.abort(new Error('Runtime stream closed'))
      },
      cancel: reason => {
        stop(reason)
        if (controller !== undefined) controller.abort(reason)
      },
    }
  }

  // Start the real RC2 handshake while the shell loads its plugin bundles.
  // The first consumer takes the same flow-controlled stream and must parse
  // the Host's actual ready frame. Never synthesize or replay readiness.
  if (primeEvents && target.location?.protocol === 'dsh-runtime:' && target.location.hostname === 'app') {
    const lease = {}
    const release = () => {
      clearTimeout(lease.timer)
      target.removeEventListener('pagehide', lease.discard)
      if (reservation === lease) reservation = undefined
    }
    lease.release = release
    lease.discard = () => {
      release()
      lease.stream.cancel(new Error('Unclaimed Desktop event stream'))
    }
    lease.stream = createStream('$events', { args: {} }, undefined, undefined, lease)
    lease.timer = setTimeout(lease.discard, 15000)
    target.addEventListener('pagehide', lease.discard, { once: true })
    reservation = lease
  }

  const remap = input => {
    const url = new URL(input instanceof target.Request ? input.url : String(input), target.location.href)
    if (url.protocol === 'dsh-runtime:' && url.hostname === 'app') return url
    if ((url.hostname === target.location.hostname || url.origin === accountCallbackOrigin) && (url.protocol === 'http:' || url.protocol === 'https:')) {
      return new URL(url.pathname + url.search, 'dsh-runtime://app/')
    }
    return url
  }

  // Connection unary calls use this carrier. Keep reads in the SDK worker and
  // hand mutations to Desktop main, which can replace that worker mid-request.
  const pluginApiPrefix = '/api/pluginManager/'
  const pluginReads = new Set([
    'inspect', 'listBundles', 'listPlugins', 'listVersionExemptions',
    'listVersions', 'readBundleDetail', 'registries', 'waitForInstall',
  ])
  // These official controls write only entry enablement or version metadata.
  // Bundle selection and package changes remain Desktop transactions.
  const workerPluginControls = new Set(['setPluginEnabled', 'setVersionExemption'])
  const pluginMutations = new Set(['installBundle', 'updateBundle', 'removeBundle', 'setBundleEnabled'])
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  const rpcFailure = message => ({ ok: false, error: { code: 'gateway/internal', message, details: {} } })

  async function mutatePlugin(url, input, init, operation) {
    const request = new target.Request(input, init)
    const { signal } = request
    signal.throwIfAborted()
    const badRequest = () => new target.Response(null, { status: 400 })
    if (url.username || url.password || url.port || url.search || url.hash || request.method !== 'POST'
      || request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return badRequest()

    const method = `pluginManager/${operation}`
    let message
    try {
      const body = await request.text()
      if (body.length > 16_384) return badRequest()
      message = JSON.parse(body)
    } catch { signal.throwIfAborted(); return badRequest() }
    signal.throwIfAborted()
    if (!object(message) || message.type !== 'client-request' || message.method !== method
      || typeof message.rpcId !== 'string' || message.rpcId.length === 0 || message.rpcId.length > 128
      || !object(message.payload?.args)) return badRequest()

    const respond = result => target.Response.json({ type: 'server-response', rpcId: message.rpcId, method, result })
    if (!pluginMutations.has(operation) || typeof target.dshDesktop?.mutateNativePlugin !== 'function') {
      return respond(rpcFailure('This plugin operation is not available in the Desktop plugin manager.'))
    }

    let onAbort
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const result = await Promise.race([target.dshDesktop.mutateNativePlugin({ method, args: message.payload.args }), aborted])
      signal.throwIfAborted()
      if (object(result) && (result.ok === true && Object.hasOwn(result, 'value')
        || result.ok === false && object(result.error) && typeof result.error.code === 'string'
          && typeof result.error.message === 'string' && object(result.error.details))) return respond(result)
      return respond(rpcFailure('Desktop did not report a plugin operation result.'))
    } catch {
      signal.throwIfAborted()
      return respond(rpcFailure('The Desktop plugin operation could not be completed.'))
    } finally { signal.removeEventListener('abort', onAbort) }
  }

  target.__DSH_TRANSPORT__ = Object.freeze({
    workbenchFeatures: Object.freeze({
      has: name => featureIds.has(name),
      getSnapshot: () => features,
      subscribe(listener) { featureListeners.add(listener); return () => featureListeners.delete(listener) },
    }),
    ...(accountCallbackOrigin === undefined ? {} : { streamBaseUrl: accountCallbackOrigin }),
    ownsHost: true,
    fetch(input, init) {
      const url = remap(input)
      const forwarded = input instanceof target.Request ? new target.Request(url, input) : url
      if (url.protocol === 'dsh-runtime:' && url.hostname === 'app' && url.pathname.startsWith(pluginApiPrefix)) {
        const operation = url.pathname.slice(pluginApiPrefix.length)
        if (operation === 'listPlugins' && featureIds.size) return readFeatureInventory(forwarded, init)
        if (operation === 'setPluginEnabled' && featureIds.size) return observeFeatureToggle(forwarded, init)
        if (!pluginReads.has(operation) && !workerPluginControls.has(operation)) return mutatePlugin(url, forwarded, init, operation)
      }
      return target.fetch(forwarded, init)
    },
    openStream,
  })

  if (typeof bridge.writeRuntimeStream !== 'function' || typeof target.WebSocket !== 'function') return

  const NativeWebSocket = target.WebSocket
  const textEncoder = new target.TextEncoder()
  const textDecoder = new target.TextDecoder('utf-8', { fatal: false })
  const MAX_MESSAGE_BYTES = 16 * 1024 * 1024
  const MAX_CLIENT_FRAME_BYTES = 480 * 1024

  function decodeBase64(value) {
    if (typeof value !== 'string') throw new TypeError('Desktop WebSocket carrier frame is invalid')
    const binary = target.atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }

  function encodeBase64(bytes) {
    let binary = ''
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
    }
    return target.btoa(binary)
  }

  function concatBytes(parts, total = parts.reduce((sum, part) => sum + part.length, 0)) {
    const output = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      output.set(part, offset)
      offset += part.length
    }
    return output
  }

  function clientFrame(opcode, payload) {
    if (payload.length > MAX_CLIENT_FRAME_BYTES) throw new RangeError('Desktop WebSocket frame exceeded the limit')
    const extended = payload.length < 126 ? 0 : payload.length <= 0xffff ? 2 : 8
    const header = new Uint8Array(2 + extended + 4)
    header[0] = 0x80 | opcode
    if (extended === 0) header[1] = 0x80 | payload.length
    else if (extended === 2) {
      header[1] = 0x80 | 126
      header[2] = payload.length >>> 8
      header[3] = payload.length
    } else {
      header[1] = 0x80 | 127
      new DataView(header.buffer).setBigUint64(2, BigInt(payload.length))
    }
    const maskOffset = 2 + extended
    target.crypto.getRandomValues(header.subarray(maskOffset, maskOffset + 4))
    const output = new Uint8Array(header.length + payload.length)
    output.set(header)
    for (let index = 0; index < payload.length; index += 1) {
      output[header.length + index] = payload[index] ^ header[maskOffset + (index % 4)]
    }
    return output
  }

  function eventWith(type, fields) {
    const event = new target.Event(type)
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(event, name, { value, enumerable: true })
    return event
  }

  class DesktopWebSocket extends target.EventTarget {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3

    constructor(input, protocols) {
      super()
      const url = new URL(String(input), target.location.href)
      const isOwned = target.location.protocol === 'dsh-runtime:'
        && (url.hostname === target.location.hostname || (accountCallbackOrigin !== undefined && url.origin.replace(/^ws/u, 'http') === accountCallbackOrigin))
        && (url.protocol === 'ws:' || url.protocol === 'wss:')
      if (!isOwned) return protocols === undefined ? new NativeWebSocket(input) : new NativeWebSocket(input, protocols)

      this.url = url.href
      this.protocol = ''
      this.extensions = ''
      this.binaryType = 'blob'
      this.bufferedAmount = 0
      this.readyState = DesktopWebSocket.CONNECTING
      this.onopen = null
      this.onmessage = null
      this.onerror = null
      this.onclose = null
      this._buffer = new Uint8Array(0)
      this._handshakeComplete = false
      this._fragmentOpcode = undefined
      this._fragmentParts = []
      this._fragmentBytes = 0
      this._closeSent = false
      this._closeReceived = false
      this._protocols = typeof protocols === 'string' ? [protocols] : protocols === undefined ? [] : Array.from(protocols)
      const unique = new Set(this._protocols)
      if (unique.size !== this._protocols.length || this._protocols.some(value => !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(value))) {
        throw new target.DOMException('Invalid WebSocket subprotocol', 'SyntaxError')
      }
      this._controller = new target.AbortController()
      this._stream = openStream('websocket', {
        url: `${url.pathname}${url.search}`,
        protocols: this._protocols,
      }, this._controller.signal)
      void this._consume()
    }

    _emit(type, fields = {}) {
      const event = eventWith(type, fields)
      this.dispatchEvent(event)
      const handler = this[`on${type}`]
      if (typeof handler === 'function') handler.call(this, event)
    }

    _fail() {
      if (this.readyState === DesktopWebSocket.CLOSED) return
      this._emit('error')
      this._finishClose(1006, '', false)
    }

    _finishClose(code, reason, wasClean) {
      if (this.readyState === DesktopWebSocket.CLOSED) return
      this.readyState = DesktopWebSocket.CLOSED
      this._controller.abort(new Error('Desktop WebSocket closed'))
      this._emit('close', { code, reason, wasClean })
    }

    async _writeFrame(opcode, payload) {
      const frame = clientFrame(opcode, payload)
      this.bufferedAmount += payload.length
      try {
        await this._stream.write(encodeBase64(frame))
      } finally {
        this.bufferedAmount = Math.max(0, this.bufferedAmount - payload.length)
      }
    }

    _append(chunk) {
      this._buffer = concatBytes([this._buffer, chunk])
      if (!this._handshakeComplete) {
        let headerEnd = -1
        for (let index = 3; index < this._buffer.length; index += 1) {
          if (this._buffer[index - 3] === 13 && this._buffer[index - 2] === 10 && this._buffer[index - 1] === 13 && this._buffer[index] === 10) {
            headerEnd = index + 1
            break
          }
        }
        if (headerEnd === -1) {
          if (this._buffer.length > 16 * 1024) throw new Error('Desktop WebSocket handshake exceeded the limit')
          return
        }
        const headers = textDecoder.decode(this._buffer.subarray(0, headerEnd))
        if (!/^HTTP\/1\.[01] 101(?: |\r)/u.test(headers)) throw new Error('Desktop WebSocket upgrade was rejected')
        const selected = /^sec-websocket-protocol:\s*([^\r\n]+)/imu.exec(headers)?.[1]?.trim() ?? ''
        if (selected !== '' && !this._protocols.includes(selected)) throw new Error('Desktop WebSocket selected an invalid protocol')
        this.protocol = selected
        this._buffer = this._buffer.subarray(headerEnd)
        this._handshakeComplete = true
        this.readyState = DesktopWebSocket.OPEN
        this._emit('open')
      }
      this._parseFrames()
    }

    _parseFrames() {
      for (;;) {
        if (this._buffer.length < 2) return
        const first = this._buffer[0]
        const second = this._buffer[1]
        const fin = (first & 0x80) !== 0
        const opcode = first & 0x0f
        if ((first & 0x70) !== 0 || (second & 0x80) !== 0) throw new Error('Desktop WebSocket received an invalid frame')
        let length = second & 0x7f
        let offset = 2
        if (length === 126) {
          if (this._buffer.length < 4) return
          length = new DataView(this._buffer.buffer, this._buffer.byteOffset + 2, 2).getUint16(0)
          offset = 4
        } else if (length === 127) {
          if (this._buffer.length < 10) return
          const wide = new DataView(this._buffer.buffer, this._buffer.byteOffset + 2, 8).getBigUint64(0)
          if (wide > BigInt(MAX_MESSAGE_BYTES)) throw new RangeError('Desktop WebSocket message exceeded the limit')
          length = Number(wide)
          offset = 10
        }
        if (length > MAX_MESSAGE_BYTES || this._buffer.length < offset + length) return
        const payload = this._buffer.slice(offset, offset + length)
        this._buffer = this._buffer.subarray(offset + length)
        if (opcode >= 8) {
          if (!fin || length > 125) throw new Error('Desktop WebSocket received an invalid control frame')
          if (opcode === 8) {
            const code = length >= 2 ? new DataView(payload.buffer, payload.byteOffset, 2).getUint16(0) : 1005
            const reason = length > 2 ? textDecoder.decode(payload.subarray(2)) : ''
            this._closeReceived = true
            if (!this._closeSent) {
              this._closeSent = true
              void this._writeFrame(8, payload).catch(() => {})
            }
            this._finishClose(code, reason, true)
            return
          }
          if (opcode === 9) void this._writeFrame(10, payload).catch(() => this._fail())
          else if (opcode !== 10) throw new Error('Desktop WebSocket received an unknown control frame')
          continue
        }
        if (opcode === 0) {
          if (this._fragmentOpcode === undefined) throw new Error('Desktop WebSocket continuation is invalid')
        } else if (opcode === 1 || opcode === 2) {
          if (this._fragmentOpcode !== undefined) throw new Error('Desktop WebSocket fragmentation is invalid')
          this._fragmentOpcode = opcode
        } else {
          throw new Error('Desktop WebSocket received an unknown data frame')
        }
        this._fragmentParts.push(payload)
        this._fragmentBytes += payload.length
        if (this._fragmentBytes > MAX_MESSAGE_BYTES) throw new RangeError('Desktop WebSocket message exceeded the limit')
        if (!fin) continue
        const message = concatBytes(this._fragmentParts, this._fragmentBytes)
        const messageOpcode = this._fragmentOpcode
        this._fragmentOpcode = undefined
        this._fragmentParts = []
        this._fragmentBytes = 0
        const data = messageOpcode === 1
          ? textDecoder.decode(message)
          : this.binaryType === 'arraybuffer'
            ? message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength)
            : new target.Blob([message])
        this._emit('message', { data, origin: `dsh-runtime://app` })
      }
    }

    async _consume() {
      try {
        for await (const value of this._stream) this._append(decodeBase64(value))
        if (this.readyState !== DesktopWebSocket.CLOSED) {
          this._finishClose(this._closeReceived ? 1000 : 1006, '', this._closeReceived)
        }
      } catch {
        this._fail()
      }
    }

    send(data) {
      if (this.readyState !== DesktopWebSocket.OPEN) throw new target.DOMException('WebSocket is not open', 'InvalidStateError')
      let opcode = 2
      let payload
      if (typeof data === 'string') {
        opcode = 1
        payload = textEncoder.encode(data)
      } else if (data instanceof target.ArrayBuffer) {
        payload = new Uint8Array(data)
      } else if (target.ArrayBuffer.isView(data)) {
        payload = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      } else {
        throw new TypeError('Desktop WebSocket send supports strings and binary buffers')
      }
      void this._writeFrame(opcode, payload).catch(() => this._fail())
    }

    close(code = 1000, reason = '') {
      if (this.readyState === DesktopWebSocket.CLOSED || this.readyState === DesktopWebSocket.CLOSING) return
      if (code !== 1000 && (code < 3000 || code > 4999)) throw new target.DOMException('Invalid WebSocket close code', 'InvalidAccessError')
      const reasonBytes = textEncoder.encode(String(reason))
      if (reasonBytes.length > 123) throw new target.DOMException('WebSocket close reason is too long', 'SyntaxError')
      this.readyState = DesktopWebSocket.CLOSING
      this._closeSent = true
      const payload = new Uint8Array(2 + reasonBytes.length)
      new DataView(payload.buffer).setUint16(0, code)
      payload.set(reasonBytes, 2)
      void this._writeFrame(8, payload).catch(() => this._fail())
    }
  }

  target.WebSocket = DesktopWebSocket
}

export function transportBootstrapScript(options = {}) {
  return `(${installDesktopTransportBridge.toString()})(globalThis, ${JSON.stringify(options)});\n${desktopModuleLayerBootstrap()}`
}
