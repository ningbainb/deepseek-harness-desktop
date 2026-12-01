import { createCipheriv, createDecipheriv, pbkdf2, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

export const SYNC_DOMAINS = Object.freeze(['memory', 'plays', 'apps'])
export const MAX_SYNC_PLAINTEXT = 32 * 1024 * 1024
const MAGIC = Buffer.from('DSHSYNC\x01', 'ascii')
const SALT_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = MAGIC.length + SALT_BYTES + NONCE_BYTES
export const MAX_SYNC_ENVELOPE = HEADER_BYTES + MAX_SYNC_PLAINTEXT + TAG_BYTES
const derive = promisify(pbkdf2)
const decoder = new TextDecoder('utf-8', { fatal: true })
const secretKey = /(?:^|[._ -])(?:credentials?|cookies?|authorization|pass(?:words?|phrases?|code)|passwd|secrets?|tokens?|api[-_ ]?key|private[-_ ]?key)(?:$|[._ -])|(?:api.?key|bearer.?token|access.?key|client.?secret|private.?key|session.?token|refresh.?token|access.?token|auth.?token)/iu
const secretValue = /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----|\b(?:sk|rk|pk)-(?:proj-)?[A-Za-z0-9_-]{16,}\b|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b|\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\b(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|password|passphrase|passwd|cookie|authorization|secret(?:[ _-]?key)?)\b[\s"']*[:=][\s"']*[^\s"']{4,}|\b(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]{12,}|\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/iu

export class SyncError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'SyncError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export function isRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validateData(value, forbidden, depth = 0, budget = { nodes: 500_000 }) {
  if (--budget.nodes < 0 || depth > 24) throw new SyncError('invalid-snapshot', 'Backup data is too complex.')
  if (typeof value === 'string') {
    if (secretValue.test(value) || forbidden.some(secret => value.includes(secret))) {
      throw new SyncError('secret-detected', 'Backup data contains a possible credential.')
    }
    return
  }
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return
  if (Array.isArray(value)) {
    for (const item of value) validateData(item, forbidden, depth + 1, budget)
    return
  }
  if (!isRecord(value)) throw new SyncError('invalid-snapshot', 'Backup contains unsupported data.')
  // .dshapp entries keep their app-defined field name in a "key" value.
  if (typeof value.key === 'string' && Object.hasOwn(value, 'value') && secretKey.test(value.key)) {
    throw new SyncError('secret-detected', 'Backup data contains a possible credential field.')
  }
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) {
      throw new SyncError('invalid-snapshot', 'Backup contains an unsupported data field.')
    }
    if (secretKey.test(key) || secretValue.test(key) || forbidden.some(secret => key.includes(secret))) {
      throw new SyncError('secret-detected', 'Backup data contains a possible credential field.')
    }
    validateData(child, forbidden, depth + 1, budget)
  }
}

function validateSnapshot(snapshot, forbidden = []) {
  if (!isRecord(snapshot) || Object.keys(snapshot).length !== SYNC_DOMAINS.length
    || SYNC_DOMAINS.some(domain => !Object.hasOwn(snapshot, domain) || !Array.isArray(snapshot[domain]))) {
    throw new SyncError('invalid-snapshot', 'Backup must contain only memory, verified scripts and private apps.')
  }
  validateData(snapshot, forbidden)
  return snapshot
}

export function validateSyncPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.trim().length < 12 || Buffer.byteLength(passphrase) > 1_024) {
    throw new SyncError('invalid-passphrase', 'Enter a backup passphrase of at least 12 characters.')
  }
}

async function deriveKey(passphrase, salt) {
  const password = Buffer.from(passphrase, 'utf8')
  try {
    // The version byte fixes the KDF and work factor so remote content cannot request arbitrary work.
    return await derive(password, salt, 600_000, 32, 'sha256')
  } finally {
    password.fill(0)
  }
}

export async function encryptSyncSnapshot(snapshot, passphrase, credentialValues = []) {
  validateSyncPassphrase(passphrase)
  validateSnapshot(snapshot, [passphrase, ...credentialValues].filter(value => typeof value === 'string' && value.length >= 4))
  const serialized = JSON.stringify(snapshot)
  if (Buffer.byteLength(serialized) > MAX_SYNC_PLAINTEXT) throw new SyncError('oversized-backup', 'Backup exceeds the size limit.')
  const salt = randomBytes(SALT_BYTES)
  const nonce = randomBytes(NONCE_BYTES)
  const header = Buffer.concat([MAGIC, salt, nonce])
  const key = await deriveKey(passphrase, salt)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES })
    cipher.setAAD(header)
    const ciphertext = cipher.update(serialized, 'utf8')
    return Buffer.concat([header, ciphertext, cipher.final(), cipher.getAuthTag()])
  } finally {
    key.fill(0)
  }
}

export async function decryptSyncSnapshot(envelope, passphrase) {
  validateSyncPassphrase(passphrase)
  if (!Buffer.isBuffer(envelope) || envelope.length > MAX_SYNC_ENVELOPE || envelope.length <= HEADER_BYTES + TAG_BYTES
    || !envelope.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new SyncError('invalid-envelope', 'This file is not a supported encrypted backup.')
  }
  const header = envelope.subarray(0, HEADER_BYTES)
  const key = await deriveKey(passphrase, header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES))
  let plaintext
  let remaining
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, header.subarray(HEADER_BYTES - NONCE_BYTES), { authTagLength: TAG_BYTES })
    cipher.setAAD(header)
    cipher.setAuthTag(envelope.subarray(-TAG_BYTES))
    plaintext = cipher.update(envelope.subarray(HEADER_BYTES, -TAG_BYTES))
    remaining = cipher.final()
  } catch {
    plaintext?.fill(0)
    throw new SyncError('authentication-failed', 'The backup passphrase is incorrect or the file was modified.')
  } finally {
    key.fill(0)
  }
  let snapshot
  const bytes = Buffer.concat([plaintext, remaining])
  try {
    snapshot = JSON.parse(decoder.decode(bytes))
  } catch {
    throw new SyncError('invalid-snapshot', 'Backup data cannot be read.')
  } finally {
    bytes.fill(0)
    plaintext.fill(0)
    remaining.fill(0)
  }
  return validateSnapshot(snapshot)
}
