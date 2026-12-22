import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, open } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileIfPresent } from '../read-file-if-present.mjs'
import { decryptSafeStorageEnvelope, runSafeStorageTransaction, writeSafeStorageEnvelope } from '../safe-storage-envelope.mjs'

export const RUNTIME_CREDENTIAL_HANDOFF_ENV = 'DSH_DESKTOP_CREDENTIAL_HANDOFF'
export const DESKTOP_CREDENTIAL_SERVICE = 'desktopCredentialStorage'
const ENVELOPE_FORMAT = 'dsh-desktop-credentials'
const VERSION = 1
// Vault lock contention and OS unlock can outlive the ticket handshake.
const VAULT_TIMEOUT_MS = 12_000
const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const STORAGE_FILES = ['dsh-ssh.json', 'im-hub.json']
const LOCKED_STORAGE = Object.freeze({ seal: unavailable, open: unavailable })

function unavailable() {
  throw new Error('Desktop credential storage is unavailable')
}

function withStorageKey(key) {
  const associatedData = scope => Buffer.from(`${ENVELOPE_FORMAT}:${VERSION}:${scope}`)
  return Object.freeze({
    seal(scope, value) {
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(associatedData(scope))
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
      const payload = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64')
      return { format: ENVELOPE_FORMAT, version: VERSION, payload }
    },
    open(scope, envelope) {
      try {
        if (envelope.format !== ENVELOPE_FORMAT || envelope.version !== VERSION || typeof envelope.payload !== 'string') {
          throw new Error()
        }
        const packed = Buffer.from(envelope.payload, 'base64')
        const nonce = packed.subarray(0, NONCE_BYTES)
        const tag = packed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES)
        if (packed.length <= NONCE_BYTES + TAG_BYTES) throw new Error()
        const decipher = createDecipheriv('aes-256-gcm', key, nonce)
        decipher.setAAD(associatedData(scope))
        decipher.setAuthTag(tag)
        const plaintext = Buffer.concat([decipher.update(packed.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()])
        return JSON.parse(plaintext.toString('utf8'))
      } catch {
        // JSON parser and OS decryption errors must never flow into Host logs.
        throw new Error('Desktop credential data could not be opened')
      }
    },
  })
}

async function getStorageKey(home, safeStorage, platform) {
  if (!safeStorage?.isEncryptionAvailable()
    || (platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text')) return undefined
  const target = join(home, 'desktop-credential-key.json')
  return runSafeStorageTransaction(target, async () => {
    const entry = await lstat(target).catch(error => {
      if (error?.code !== 'ENOENT') throw error
    })
    if (entry && !entry.isFile()) return undefined
    const content = await readFileIfPresent(target, 'utf8')
    if (content === undefined) {
      for (const filename of STORAGE_FILES) {
        const raw = await readFileIfPresent(join(home, filename), 'utf8')
        let saved
        try { if (raw !== undefined) saved = JSON.parse(raw.replace(/^\uFEFF/u, '')) } catch { /* Invalid settings are handled by their plugin. */ }
        if (saved?.format === ENVELOPE_FORMAT) return undefined
      }
      const key = randomBytes(KEY_BYTES)
      await writeSafeStorageEnvelope(target, safeStorage, key.toString('hex'))
      // Persist the protected key before the Host can replace either legacy file.
      await syncPath(target, 'r+')
      if (process.platform !== 'win32') {
        await syncPath(home, 'r').catch(error => {
          if (!['EINVAL', 'ENOTSUP', 'EBADF'].includes(error?.code)) throw error
        })
      }
      return key
    }
    const key = decryptSafeStorageEnvelope(safeStorage, content.replace(/^\uFEFF/u, ''))
    if (!/^[a-f0-9]{64}$/u.test(key)) return undefined
    return Buffer.from(key, 'hex')
  })
}

async function syncPath(path, flags) {
  const file = await open(path, flags)
  try { await file.sync() } finally { await file.close() }
}

function handoffPrefix() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\dsh-credentials-'
  const preferred = join(tmpdir(), 'dsh-credentials-')
  return Buffer.byteLength(preferred, 'utf8') + 32 <= 100 ? preferred : '/tmp/dsh-credentials-'
}

/** The one-time bootstrap pipe is usable through the Windows Runtime console holder. */
export async function createDesktopCredentialHandoff({ home, safeStorage, platform = process.platform }) {
  const address = handoffPrefix() + randomBytes(16).toString('hex')
  const tickets = new Set()
  const sockets = new Set()
  const server = createServer(socket => {
    if (sockets.size >= 4) { socket.destroy(); return }
    sockets.add(socket)
    let deadline = setTimeout(() => socket.destroy(), 2_000)
    socket.on('error', () => {})
    socket.on('close', () => { clearTimeout(deadline); sockets.delete(socket) })
    let input = ''
    socket.on('data', function readTicket(chunk) {
      input += chunk.toString('ascii')
      if (input.length < 65) return
      if (input.length !== 65 || !/^[a-f0-9]{64}\n$/u.test(input)) { socket.destroy(); return }
      const presented = Buffer.from(input.slice(0, 64), 'hex')
      const match = [...tickets].find(ticket => timingSafeEqual(ticket, presented))
      if (!match) { socket.destroy(); return }
      tickets.delete(match)
      clearTimeout(deadline)
      deadline = setTimeout(() => socket.destroy(), VAULT_TIMEOUT_MS)
      socket.off('data', readTicket)
      void getStorageKey(home, safeStorage, platform).catch(() => undefined).then(value => {
        if (!socket.destroyed) socket.end(value)
      })
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(address, () => { server.off('error', reject); resolve() })
  })
  server.on('error', () => {})
  server.unref()
  if (process.platform !== 'win32') {
    try { await chmod(address, 0o600) } catch (error) { server.close(); throw error }
  }
  let closed
  return {
    issue() {
      const ticket = randomBytes(32)
      tickets.add(ticket)
      return { value: JSON.stringify({ address, ticket: ticket.toString('hex') }), revoke: () => tickets.delete(ticket) }
    },
    close() {
      if (closed) return closed
      tickets.clear()
      for (const socket of sockets) socket.destroy()
      closed = new Promise(resolve => server.close(resolve))
      return closed
    },
  }
}

/** Remove the capability before layered environment or any plugin code can see it. */
export async function loadCredentialStorage(environment = process.env) {
  const raw = environment[RUNTIME_CREDENTIAL_HANDOFF_ENV]
  delete environment[RUNTIME_CREDENTIAL_HANDOFF_ENV]
  if (raw === undefined) return undefined
  try {
    const { address, ticket } = JSON.parse(raw)
    const prefix = handoffPrefix()
    if (typeof address !== 'string' || !address.startsWith(prefix)
      || !/^[a-f0-9]{32}$/u.test(address.slice(prefix.length)) || !/^[a-f0-9]{64}$/u.test(ticket)) return LOCKED_STORAGE
    const key = await new Promise(resolve => {
      const socket = createConnection(address)
      let response = Buffer.alloc(0)
      const finish = value => { resolve(value); socket.destroy() }
      socket.setTimeout(3_000, () => finish(undefined))
      socket.once('connect', () => {
        socket.setTimeout(VAULT_TIMEOUT_MS + 1_000)
        socket.write(`${ticket}\n`)
      })
      socket.on('data', chunk => {
        response = Buffer.concat([response, chunk])
        if (response.length > KEY_BYTES) finish(undefined)
      })
      socket.once('end', () => finish(response.length === KEY_BYTES ? response : undefined))
      socket.once('error', () => finish(undefined))
      socket.once('close', () => finish(undefined))
    })
    return key === undefined ? LOCKED_STORAGE : withStorageKey(key)
  } catch {
    return LOCKED_STORAGE
  }
}
