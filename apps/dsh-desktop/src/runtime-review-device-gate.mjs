import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const RUNTIME_REVIEW_DEVICE_GATE_ENV = 'DSH_DESKTOP_REVIEW_DEVICE_GATE'
const IDLE_SECONDS = 15
const DEADLINE_MS = 750
const WINDOWS = process.platform === 'win32'
const PREFIX = WINDOWS ? '\\\\.\\pipe\\dsh-review-' : join(tmpdir(), 'dsh-review-')
const ADDRESS_PREFIX = !WINDOWS && Buffer.byteLength(PREFIX) + 29 > 100 ? '/tmp/dsh-review-' : PREFIX
const ADDRESS_SUFFIX = WINDOWS ? '' : '.sock'
const ADDRESS_TAIL = WINDOWS ? /^[a-f0-9]{24}$/u : /^[a-f0-9]{24}\.sock$/u

function permitsLocalReview(powerMonitor) {
  try {
    if (powerMonitor.isOnBatteryPower() !== false) return false
    const state = powerMonitor.getSystemIdleState(IDLE_SECONDS)
    return state === 'idle' || state === 'locked'
  } catch {
    return false
  }
}

/** Desktop main exposes only a fresh eligibility bit to its local Runtime. */
export async function createDesktopReviewDeviceGate(powerMonitor) {
  const address = ADDRESS_PREFIX + randomBytes(12).toString('hex') + ADDRESS_SUFFIX
  const token = randomBytes(32)
  const sockets = new Set()
  const server = createServer(socket => {
    if (sockets.size >= 4) { socket.destroy(); return }
    sockets.add(socket)
    const deadline = setTimeout(() => socket.destroy(), DEADLINE_MS)
    socket.on('error', () => {})
    socket.once('close', () => { clearTimeout(deadline); sockets.delete(socket) })
    const presented = Buffer.alloc(token.length)
    let received = 0
    socket.on('data', function authenticate(chunk) {
      if (received + chunk.length > token.length) { socket.destroy(); return }
      chunk.copy(presented, received)
      received += chunk.length
      if (received < token.length) return
      socket.off('data', authenticate)
      if (!timingSafeEqual(token, presented)) { socket.destroy(); return }
      socket.end(Buffer.from([permitsLocalReview(powerMonitor) ? 1 : 0]))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(address, () => { server.off('error', reject); resolve() })
  })
  server.on('error', () => {})
  server.unref()
  let closing
  const close = () => {
    if (closing) return closing
    for (const socket of sockets) socket.destroy()
    closing = new Promise(resolve => server.close(resolve))
    return closing
  }
  if (!WINDOWS) {
    try { await chmod(address, 0o600) } catch (error) { await close(); throw error }
  }
  return { value: JSON.stringify({ address, token: token.toString('hex') }), close }
}

/** Consume before loading settings or making child process environments. */
export function consumeRuntimeReviewDeviceGate(environment = process.env) {
  const value = environment[RUNTIME_REVIEW_DEVICE_GATE_ENV]
  delete environment[RUNTIME_REVIEW_DEVICE_GATE_ENV]
  let capability
  try { capability = JSON.parse(value) } catch { return async () => false }
  const { address, token } = capability ?? {}
  if (typeof address !== 'string' || !address.startsWith(ADDRESS_PREFIX) || !ADDRESS_TAIL.test(address.slice(ADDRESS_PREFIX.length))
    || typeof token !== 'string' || !/^[a-f0-9]{64}$/u.test(token)) return async () => false
  const proof = Buffer.from(token, 'hex')
  return () => new Promise(resolve => {
    const socket = createConnection(address)
    let byte
    const finish = allowed => { clearTimeout(deadline); socket.destroy(); resolve(allowed) }
    const deadline = setTimeout(() => finish(false), DEADLINE_MS)
    socket.once('connect', () => socket.write(proof))
    socket.on('data', chunk => {
      if (chunk.length !== 1 || byte !== undefined) { finish(false); return }
      byte = chunk[0]
    })
    socket.once('end', () => finish(byte === 1))
    socket.once('error', () => finish(false))
    socket.once('close', () => finish(false))
  })
}
