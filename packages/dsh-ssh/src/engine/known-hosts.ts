import { createHash, createHmac, randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConfirmedHostKey } from '../protocol.ts'
import { matchesHostGlob, matchesHostPatterns } from '../host-pattern.ts'

export class HostIdentityError extends Error {
  constructor(readonly reason: 'unknown' | 'changed' | 'revoked' | 'certificate', readonly endpoint: string, readonly fingerprint: string) {
    super(`SSH host key ${reason} for ${endpoint} (${fingerprint}). Verify the server key in OpenSSH known_hosts before reconnecting.`)
  }
}

function matchesPattern(pattern: string, host: string): boolean {
  if (pattern.startsWith('|1|')) {
    const [, , salt, expected] = pattern.split('|')
    return !!salt && !!expected && createHmac('sha1', Buffer.from(salt, 'base64')).update(host).digest('base64') === expected
  }
  return matchesHostGlob(pattern, host)
}

function readOptional(path: string): string | undefined {
  try { return readFileSync(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function savePin(dir: string, path: string, identity: ConfirmedHostKey): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, randomUUID() + '.tmp')
  const record = JSON.stringify(identity) + '\n'
  writeFileSync(temp, record, { flag: 'wx', mode: 0o600 })
  try {
    // Exclusive publication prevents concurrent first approvals replacing a pin.
    try { linkSync(temp, path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (readOptional(path) !== record) throw new HostIdentityError('changed', identity.endpoint, identity.fingerprint)
    }
  } finally { unlinkSync(temp) }
}

/** Verify the presented SSH wire key before ssh2 sends authentication. */
export function verifyKnownHost(path: string, pinDir: string, hostname: string, port: number, key: Buffer, confirmation?: ConfirmedHostKey): void {
  const name = hostname.toLowerCase()
  const endpoint = port === 22 ? name : `[${name}]:${port}`
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/u, '')
  const content = readOptional(path) ?? ''
  const pinPath = join(pinDir, createHash('sha256').update(endpoint).digest('hex') + '.json')
  const pin = readOptional(pinPath)
  let known = false
  let accepted = false
  let authority = false
  for (const raw of content.split(/\r?\n/u)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/u)
    const marker = parts[0].startsWith('@') ? parts.shift() : undefined
    const [hosts, , encoded] = parts
    if (!hosts || !matchesHostPatterns(hosts.split(','), pattern => matchesPattern(pattern, endpoint))) continue
    if (marker !== '@revoked') known = true
    if (marker === '@cert-authority') authority = true
    if (!encoded || !Buffer.from(encoded, 'base64').equals(key)) continue
    if (marker === '@revoked') throw new HostIdentityError('revoked', endpoint, fingerprint)
    if (!marker) accepted = true
  }
  if (pin !== undefined) {
    const stored = JSON.parse(pin) as ConfirmedHostKey
    if (stored.endpoint !== endpoint || stored.fingerprint !== fingerprint) throw new HostIdentityError('changed', endpoint, fingerprint)
  }
  if (accepted) return
  if (known) throw new HostIdentityError(authority ? 'certificate' : 'changed', endpoint, fingerprint)
  if (pin !== undefined) return
  if (confirmation?.endpoint === endpoint && confirmation.fingerprint === fingerprint) {
    savePin(pinDir, pinPath, { endpoint, fingerprint })
    return
  }
  throw new HostIdentityError('unknown', endpoint, fingerprint)
}
