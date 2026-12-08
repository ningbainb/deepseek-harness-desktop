import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createConnection, createServer } from 'node:net'
import { posix } from 'node:path'
import { tmpdir } from 'node:os'
import { MAX_POSIX_PIPE_ADDRESS_BYTES } from './runtime-pipe.mjs'

export const RUNTIME_SHUTDOWN_CONTROL_ENV = 'DSH_DESKTOP_SHUTDOWN_CONTROL'
export const WINDOWS_RUNTIME_CLEANUP_TIMEOUT_MS = 7_000
export const RUNTIME_SHUTDOWN_ACK_TIMEOUT_MS = WINDOWS_RUNTIME_CLEANUP_TIMEOUT_MS + 500
export const WINDOWS_RUNTIME_FORCE_TIMEOUT_MS = RUNTIME_SHUTDOWN_ACK_TIMEOUT_MS + 500

// A private reply can carry approximately one million 64-character catalog tags.
const MAX_RELOCATION_REPLY_BYTES = 64 * 1024 * 1024

function shutdownControlPath(platform, temporaryDirectory, name) {
  if (platform === 'win32') return `\\\\.\\pipe\\${name}`
  const socketName = `${name}.sock`
  const preferred = posix.join(temporaryDirectory, socketName)
  return posix.isAbsolute(preferred) && Buffer.byteLength(preferred, 'utf8') <= MAX_POSIX_PIPE_ADDRESS_BYTES
    ? preferred : posix.join('/tmp', socketName)
}

export function createRuntimeShutdownControl(platform = process.platform, { temporaryDirectory = tmpdir() } = {}) {
  const name = `dsh-stop-${randomBytes(16).toString('hex')}`
  return {
    path: shutdownControlPath(platform, temporaryDirectory, name),
    token: randomBytes(32).toString('hex'),
  }
}

export function consumeRuntimeShutdownControl(environment = process.env, { platform = process.platform, temporaryDirectory = tmpdir() } = {}) {
  const raw = environment[RUNTIME_SHUTDOWN_CONTROL_ENV]
  delete environment[RUNTIME_SHUTDOWN_CONTROL_ENV]
  if (!raw) return undefined
  let control
  try { control = JSON.parse(raw) } catch { throw new Error('Invalid Desktop shutdown control') }
  const name = typeof control?.path === 'string' ? /[/\\](dsh-stop-[a-f0-9]{32})(?:\.sock)?$/u.exec(control.path)?.[1] : undefined
  if (name === undefined || control.path !== shutdownControlPath(platform, temporaryDirectory, name)
    || typeof control?.token !== 'string' || control.token.length !== 64
    || !/^[a-f0-9]{64}$/.test(control.token)) throw new Error('Invalid Desktop shutdown control')
  return control
}

/** Private capability, not an HTTP route or a command execution interface. */
export async function listenRuntimeShutdownControl(control, shutdown, { relocate, onStopped = () => {} } = {}) {
  if (!control) return () => {}
  let stopping = false
  const sockets = new Set()
  const server = createServer(socket => {
    if (stopping || sockets.size >= 4) { socket.destroy(); return }
    sockets.add(socket)
    socket.setTimeout(1000, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
    let input = ''
    socket.on('data', chunk => {
      if (stopping) { socket.destroy(); return }
      input += chunk.toString('utf8')
      if (input.length > 80) { socket.destroy(); return }
      if (!input.endsWith('\n')) return
      const request = /^(stop|relocate) ([a-f0-9]{64})\n$/u.exec(input)
      const relocating = request?.[1] === 'relocate'
      const handler = relocating ? relocate : shutdown
      if (request?.[0] !== input || typeof handler !== 'function'
        || !timingSafeEqual(Buffer.from(request[2]), Buffer.from(control.token))) {
        socket.destroy(); return
      }
      stopping = true
      socket.setTimeout(0)
      socket.removeAllListeners('data')
      for (const other of sockets) if (other !== socket) other.destroy()
      server.close()
      // A failed cleanup is not a successful acknowledgement. The Desktop's
      // existing process-tree timeout remains the final authority.
      void Promise.resolve().then(handler).then(catalog => {
        if (socket.destroyed) { onStopped(); return }
        // A locally written acknowledgement can be lost on Windows if the
        // Runtime exits before the controller reads and closes the pipe.
        socket.once('close', onStopped)
        socket.setTimeout(1000)
        const reply = relocating ? JSON.stringify({ catalog: catalog ?? null }) + '\n' : 'stopped\n'
        if (relocating && Buffer.byteLength(reply) > MAX_RELOCATION_REPLY_BYTES) { socket.destroy(); return }
        socket.write(reply)
      }).catch(() => socket.destroy())
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(control.path, () => { server.off('error', reject); resolve() })
  })
  server.on('error', () => {})
  server.unref()
  return () => {
    stopping = true
    server.close()
    for (const socket of sockets) socket.destroy()
  }
}

function requestShutdownControl(control, command, timeoutMs, readChunk) {
  return new Promise(resolve => {
    const socket = createConnection(control.path)
    let settled = false
    const finish = reply => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(reply)
    }
    const timer = setTimeout(finish, timeoutMs)
    socket.once('connect', () => socket.write(`${command} ${control.token}\n`))
    socket.on('data', chunk => readChunk(chunk, finish))
    socket.once('error', () => finish())
    socket.once('close', () => finish())
  })
}

export async function requestRuntimeShutdown(control, timeoutMs = 3000) {
  let response = ''
  const reply = await requestShutdownControl(control, 'stop', timeoutMs, (chunk, finish) => {
    response += chunk.toString('utf8')
    if (response === 'stopped\n') finish(true)
    else if (response.length >= 8) finish()
  })
  return reply === true
}

export function requestRuntimeRelocationShutdown(control, timeoutMs = 3000) {
  const chunks = []
  let bytes = 0
  return requestShutdownControl(control, 'relocate', timeoutMs, (chunk, finish) => {
    bytes += chunk.length
    if (bytes > MAX_RELOCATION_REPLY_BYTES) { finish(); return }
    chunks.push(chunk)
    const newline = chunk.indexOf(0x0a)
    if (newline === -1) return
    if (newline !== chunk.length - 1) { finish(); return }
    try {
      const reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)))
      if (reply && typeof reply === 'object' && Object.keys(reply).length === 1 && Object.hasOwn(reply, 'catalog')) {
        const { catalog } = reply
        if (catalog === null || (typeof catalog === 'object' && !Array.isArray(catalog))) { finish({ catalog }); return }
      }
    } catch { /* malformed private reply */ }
    finish()
  })
}
