import { randomUUID } from 'node:crypto'
import { abortableStreamNext, createRuntimeStreamFlow, runtimeStreamItemBytes } from './runtime-stream-flow.mjs'
import { layerRuntimeStylesheet } from './skin-cascade.mjs'

export const DESKTOP_RUNTIME_SCHEME = 'dsh-runtime'
export const DESKTOP_RUNTIME_ORIGIN = `${DESKTOP_RUNTIME_SCHEME}://app`

const STREAM_OPEN_CHANNEL = 'desktop:runtime-stream-open'
const STREAM_CANCEL_CHANNEL = 'desktop:runtime-stream-cancel'
const STREAM_WRITE_CHANNEL = 'desktop:runtime-stream-write'
const STREAM_END_CHANNEL = 'desktop:runtime-stream-end'
const STREAM_FRAME_CHANNEL = 'desktop:runtime-stream-frame'
const STREAM_ACK_CHANNEL = 'desktop:runtime-stream-ack'
const ENDPOINT_PATTERN = /^[A-Za-z0-9_$.-]+(?:\/[A-Za-z0-9_$.-]+)*$/u
const MAX_STREAM_PAYLOAD_BYTES = 4 * 1024 * 1024
const MAX_STREAM_ITEM_BYTES = 700 * 1024

export function registerDesktopRuntimeScheme(protocol) {
  if (typeof protocol?.registerSchemesAsPrivileged !== 'function') {
    throw new TypeError('Electron protocol registry is required')
  }
  protocol.registerSchemesAsPrivileged([{
    scheme: DESKTOP_RUNTIME_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      allowServiceWorkers: false,
    },
  }, {
    scheme: 'dsh-privacy',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, allowServiceWorkers: false },
  }])
}

function runtimeRequest(request) {
  const source = new URL(request.url)
  if (source.protocol !== `${DESKTOP_RUNTIME_SCHEME}:` || source.hostname !== 'app') {
    return undefined
  }
  const target = new URL('http://dsh.internal')
  target.pathname = source.pathname
  target.search = source.search
  return new Request(target, request)
}

export async function installDesktopRuntimeProtocol({ protocol, getProvider, beforeFetch, afterFetch, transformResponse }) {
  if (typeof protocol?.handle !== 'function' || typeof getProvider !== 'function') {
    throw new TypeError('runtime protocol and provider getter are required')
  }
  let quiescing = false
  const closeOnQuiesce = response => {
    if (response.body === null) return response
    const reader = response.body.getReader()
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const result = await reader.read()
          if (result.done) controller.close()
          else controller.enqueue(result.value)
        } catch (error) {
          if (quiescing) controller.close()
          else controller.error(error)
        }
      },
      cancel: reason => reader.cancel(reason),
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
  await protocol.handle(DESKTOP_RUNTIME_SCHEME, async (request) => {
    const forwarded = runtimeRequest(request)
    if (forwarded === undefined) return new Response('not found', { status: 404 })
    const provider = getProvider()
    if (provider?.status?.state !== 'ready' || typeof provider.fetch !== 'function') {
      if (quiescing) return new Response(null, { status: 204 })
      return new Response('runtime unavailable', { status: 503 })
    }
    try {
      const override = await beforeFetch?.(forwarded)
      const response = override instanceof Response ? override : await provider.fetch(forwarded)
      if (afterFetch) {
        try { await afterFetch(forwarded, response) } catch { /* observer must not break Runtime transport */ }
      }
      const transformed = transformResponse ? await transformResponse(forwarded, response) : response
      return closeOnQuiesce(layerRuntimeStylesheet(forwarded, transformed))
    } catch (error) {
      if (quiescing) return new Response(null, { status: 204 })
      throw error
    }
  })
  return Object.freeze({
    quiesce() { quiescing = true },
    resume() { quiescing = false },
  })
}

function validateStreamRequest(value) {
  if (
    value === null
    || typeof value !== 'object'
    || Array.isArray(value)
    || typeof value.endpoint !== 'string'
    || !ENDPOINT_PATTERN.test(value.endpoint)
  ) throw new TypeError('runtime stream request is invalid')
  const bytes = Buffer.byteLength(JSON.stringify(value.payload ?? null))
  if (bytes > MAX_STREAM_PAYLOAD_BYTES) throw new RangeError('runtime stream payload exceeded the limit')
  return { endpoint: value.endpoint, payload: structuredClone(value.payload), flowControl: value.flowControl === true }
}

export function registerDesktopRuntimeStreamIpc({ ipcMain, getProvider, schedule = setImmediate }) {
  if (typeof ipcMain?.handle !== 'function' || typeof getProvider !== 'function') {
    throw new TypeError('runtime stream IPC and provider getter are required')
  }
  const active = new Map()
  const senderWatches = new Map()
  const suspendedSenders = new Set()
  const pendingOperations = new Set()
  let quiescing = false
  const finishSourceOperation = async (entry, action) => {
    const pending = Promise.resolve().then(() => controllerAborted(entry) ? undefined : action())
    pendingOperations.add(pending)
    try {
      await pending
      return !controllerAborted(entry)
    } catch (error) {
      if (controllerAborted(entry) && error === entry.controller.signal.reason) return false
      throw error
    } finally {
      pendingOperations.delete(pending)
    }
  }
  const suspend = sender => {
    if (sender.isDestroyed?.() || suspendedSenders.has(sender)) return
    suspendedSenders.add(sender)
    sender.send(STREAM_FRAME_CHANNEL, { type: 'lifecycle', phase: 'quiescing' })
  }
  const cancel = (id, reason = new Error('runtime stream cancelled')) => {
    const entry = active.get(id)
    if (entry === undefined) return false
    active.delete(id)
    unwatch(entry.sender, id)
    entry.resolveSource(undefined)
    entry.controller.abort(reason)
    try { Promise.resolve(entry.source?.cancel?.(reason)).catch(() => {}) } catch {}
    return true
  }
  const unwatch = (sender, id) => {
    const watch = senderWatches.get(sender)
    if (!watch) return
    watch.ids.delete(id)
    if (watch.ids.size !== 0) return
    for (const [name, listener] of watch.listeners) sender.removeListener?.(name, listener)
    senderWatches.delete(sender)
  }
  const watch = (sender, id) => {
    let watch = senderWatches.get(sender)
    if (!watch) {
      const ids = new Set()
      const stop = () => {
        for (const streamId of [...ids]) cancel(streamId, new Error('runtime stream renderer closed'))
        suspendedSenders.delete(sender)
      }
      const navigate = (details, _url, isInPlace, isMainFrame) => {
        if ((details?.isSameDocument ?? isInPlace) === true || (details?.isMainFrame ?? isMainFrame) === false) return
        stop()
      }
      watch = { ids, listeners: [['destroyed', stop], ['render-process-gone', stop], ['did-start-navigation', navigate]] }
      senderWatches.set(sender, watch)
      for (const [name, listener] of watch.listeners) sender.on?.(name, listener)
    }
    watch.ids.add(id)
  }

  ipcMain.handle(STREAM_OPEN_CHANNEL, (event, value) => {
    const request = validateStreamRequest(value)
    if (quiescing) {
      suspend(event.sender)
      const id = randomUUID()
      schedule(() => {
        if (!event.sender.isDestroyed?.()) event.sender.send(STREAM_FRAME_CHANNEL, { id, type: 'end' })
      })
      return id
    }
    const provider = getProvider()
    if (provider?.status?.state !== 'ready' || typeof provider.openDuplex !== 'function') {
      throw new Error('runtime stream is unavailable')
    }
    const id = randomUUID()
    const controller = new AbortController()
    let resolveSource
    const entry = {
      controller, sender: event.sender, ownerFrame: event.senderFrame, source: undefined,
      sourceReady: new Promise(resolve => { resolveSource = resolve }),
      flow: request.flowControl ? createRuntimeStreamFlow(controller.signal) : undefined,
    }
    entry.resolveSource = resolveSource
    active.set(id, entry)
    watch(event.sender, id)
    schedule(() => {
      void (async () => {
        let iterator
        let completed = false
        try {
          if (controller.signal.aborted) return
          if (event.sender.isDestroyed?.()) { cancel(id); return }
          const source = provider.openDuplex(request.endpoint, request.payload, controller.signal)
          entry.source = source
          resolveSource(source)
          iterator = source[Symbol.asyncIterator]()
          for (;;) {
            await entry.flow?.wait()
            const result = await abortableStreamNext(iterator, controller.signal)
            if (result.done) { completed = true; break }
            if (controller.signal.aborted || event.sender.isDestroyed?.()) return
            if (entry.flow) {
              const bytes = runtimeStreamItemBytes(result.value)
              await entry.flow.wait(bytes)
              const sequence = entry.flow.sent(bytes)
              event.sender.send(STREAM_FRAME_CHANNEL, { id, type: 'item', value: result.value, sequence })
            } else {
              event.sender.send(STREAM_FRAME_CHANNEL, { id, type: 'item', value: result.value })
            }
          }
          await entry.flow?.drain()
          if (!controller.signal.aborted && !event.sender.isDestroyed?.()) {
            event.sender.send(STREAM_FRAME_CHANNEL, { id, type: 'end' })
          }
        } catch (error) {
          resolveSource(undefined)
          if (!controller.signal.aborted && !event.sender.isDestroyed?.()) {
            event.sender.send(STREAM_FRAME_CHANNEL, {
              id,
              type: 'error',
              message: error instanceof Error ? error.message.slice(0, 1_000) : 'Runtime stream failed',
            })
          }
        } finally {
          if (!completed) {
            try { Promise.resolve(iterator?.return?.()).catch(() => {}) } catch {}
          }
          active.delete(id)
          unwatch(entry.sender, id)
        }
      })()
    })
    return id
  })
  ipcMain.handle(STREAM_ACK_CHANNEL, (event, id, sequence) => {
    if (typeof id !== 'string') return false
    const entry = active.get(id)
    if (entry?.sender !== event.sender || entry.ownerFrame !== event.senderFrame) return false
    return entry.flow?.acknowledge(sequence) ?? false
  })
  ipcMain.handle(STREAM_CANCEL_CHANNEL, (event, id) => {
    if (typeof id !== 'string') return false
    const entry = active.get(id)
    if (entry?.sender !== event.sender) return false
    return cancel(id)
  })
  ipcMain.handle(STREAM_WRITE_CHANNEL, async (event, id, value) => {
    if (typeof id !== 'string') return false
    const entry = active.get(id)
    if (entry?.sender !== event.sender) return false
    if (Buffer.byteLength(JSON.stringify(value ?? null)) > MAX_STREAM_ITEM_BYTES) {
      throw new RangeError('runtime stream item exceeded the limit')
    }
    const source = entry.source ?? await entry.sourceReady
    if (typeof source?.write !== 'function' || controllerAborted(entry)) return false
    return finishSourceOperation(entry, () => source.write(structuredClone(value)))
  })

  ipcMain.handle(STREAM_END_CHANNEL, async (event, id) => {
    if (typeof id !== 'string') return false
    const entry = active.get(id)
    if (entry?.sender !== event.sender) return false
    const source = entry.source ?? await entry.sourceReady
    if (typeof source?.close !== 'function' || controllerAborted(entry)) return false
    return finishSourceOperation(entry, () => source.close())
  })

  const beginQuiesce = () => {
    quiescing = true
    for (const entry of active.values()) suspend(entry.sender)
    for (const [id, entry] of active) {
      if (!entry.sender.isDestroyed?.()) entry.sender.send(STREAM_FRAME_CHANNEL, { id, type: 'end' })
      cancel(id, new Error('runtime stream IPC quiesced'))
    }
  }
  const quiesce = async () => {
    beginQuiesce()
    await new Promise(resolve => setImmediate(resolve))
    let timer
    try {
      await Promise.race([
        Promise.allSettled([...pendingOperations]),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('runtime stream IPC shutdown timed out')), 5_000)
        }),
      ])
    } finally { clearTimeout(timer) }
  }
  const dispose = () => {
    ipcMain.removeHandler?.(STREAM_OPEN_CHANNEL)
    ipcMain.removeHandler?.(STREAM_CANCEL_CHANNEL)
    ipcMain.removeHandler?.(STREAM_WRITE_CHANNEL)
    ipcMain.removeHandler?.(STREAM_END_CHANNEL)
    ipcMain.removeHandler?.(STREAM_ACK_CHANNEL)
    beginQuiesce()
    suspendedSenders.clear()
  }
  dispose.quiesce = quiesce
  // App termination can still deliver queued renderer messages. Keep the
  // quiesced handlers available until the process ends; reusable hosts can
  // still explicitly dispose and unregister every handler.
  dispose.shutdown = () => {
    beginQuiesce()
    suspendedSenders.clear()
  }
  dispose.resume = () => {
    quiescing = false
    for (const sender of suspendedSenders) {
      if (!sender.isDestroyed?.()) sender.send(STREAM_FRAME_CHANNEL, { type: 'lifecycle', phase: 'resumed' })
    }
    suspendedSenders.clear()
  }
  return dispose
}

function controllerAborted(entry) {
  return entry.controller.signal.aborted
}

export const RUNTIME_STREAM_FRAME_CHANNEL = STREAM_FRAME_CHANNEL
export const RUNTIME_STREAM_WRITE_CHANNEL = STREAM_WRITE_CHANNEL
