/**
 * Host config store: one JSON file (`~/.dsh/dsh-ssh.json`) holding every
 * SSH host entry, written atomically (tmp + rename). Also parses the user's
 * standard `~/.ssh/config` for one-shot import. Desktop supplies authenticated
 * encryption via its Host service; standalone Hosts retain their private JSON.
 */

import { randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { HostPayload, ImportResult, LegacyHostImportResult, SshHostEntry, SshHostSummary } from './protocol.ts'
import { matchesHostGlob, matchesHostPatterns } from './host-pattern.ts'
import {
  isDesktopCredentialEnvelope,
  openDesktopCredentialEnvelope,
  type DesktopCredentialStorage,
} from './desktop-credential-storage.ts'

/** File format version. */
const FORMAT_VERSION = 1
const LEGACY_STORE_MAX_BYTES = 1024 * 1024

/** Keep relative DSH_HOME literals consistent with other Host settings. */
export function storePath(environment: NodeJS.ProcessEnv = process.env): string {
  return join(environment.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'dsh-ssh.json')
}

// Older v1 records can omit empty arrays. Never replace an explicit
// jump chain (or an invalid value) with a direct connection.
function fillMissingLists(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  if (!('tags' in value)) Object.assign(value, { tags: [] })
  if (!('proxyJump' in value)) Object.assign(value, { proxyJump: [] })
}

function readLegacyHosts(path: string, storage: DesktopCredentialStorage): unknown[] {
  let fd: number
  try {
    if (!lstatSync(dirname(path)).isDirectory() || !lstatSync(path).isFile()) {
      throw new Error('Legacy SSH settings must be a regular file in the OS user Home')
    }
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('Could not read legacy SSH settings')
  }
  try {
    const entry = fstatSync(fd)
    if (!entry.isFile()) throw new Error('Legacy SSH settings must be a regular file')
    if (entry.size > LEGACY_STORE_MAX_BYTES) throw new Error('Legacy SSH settings file is too large')
    const buffer = Buffer.alloc(LEGACY_STORE_MAX_BYTES + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, null)
      if (count === 0) break
      bytes += count
    }
    if (bytes > LEGACY_STORE_MAX_BYTES) throw new Error('Legacy SSH settings file is too large')
    let value: unknown
    try { value = JSON.parse(buffer.toString('utf8', 0, bytes).replace(/^\uFEFF/u, '')) } catch { throw new Error('Invalid legacy SSH settings') }
    // Only the selected Desktop vault can authenticate a source. Never
    // load another Home's key or fall back to plaintext on failure.
    if (isDesktopCredentialEnvelope(value)) value = openDesktopCredentialEnvelope(storage, 'ssh', value)
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== FORMAT_VERSION
      || !('hosts' in value) || !Array.isArray(value.hosts)) throw new Error('Invalid legacy SSH settings')
    value.hosts.forEach(fillMissingLists)
    return value.hosts
  } finally {
    closeSync(fd)
  }
}

function parseLegacyHost(value: unknown): SshHostEntry | undefined {
  if (validateHostPayload(value) !== undefined) return undefined
  const host = value as SshHostEntry
  if (typeof host.alias !== 'string' || validateAlias(host.alias) !== undefined || !host.auth
    || !Number.isInteger(host.port) || !Array.isArray(host.proxyJump) || !Array.isArray(host.tags)
    || ![host.createdAt, host.updatedAt].every(time => Number.isFinite(time) && time >= 0)
    || ![host.description, host.environment, host.location, host.auth.passphrase]
      .every(field => field === undefined || typeof field === 'string')) return undefined
  return {
    alias: host.alias, host: host.host, port: host.port, user: host.user,
    auth: host.auth.kind === 'key'
      ? { kind: 'key', keyPath: host.auth.keyPath, passphrase: host.auth.passphrase }
      : { kind: 'password', password: host.auth.password },
    proxyJump: host.proxyJump, tags: host.tags, description: host.description,
    environment: host.environment, location: host.location, createdAt: host.createdAt, updatedAt: host.updatedAt,
  }
}

function pathsMatch(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isCurrentStore(source: string, target: string): boolean {
  if (pathsMatch(source, target)) return true
  try {
    return pathsMatch(realpathSync.native(source), realpathSync.native(target))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error('Could not resolve legacy SSH settings')
  }
}

/** The user's standard OpenSSH config path. */
export function sshConfigPath(): string {
  return join(homedir(), '.ssh', 'config')
}

interface StoreFile {
  version: number
  hosts: SshHostEntry[]
}

/** Validate the wire shape of a host payload; returns a message or undefined. */
export function validateHostPayload(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return 'body must be a JSON object'
  const p = payload as Record<string, unknown>
  if (typeof p.host !== 'string' || p.host.trim() === '') return 'host is required'
  if (typeof p.user !== 'string' || p.user.trim() === '') return 'user is required'
  const auth = p.auth as Record<string, unknown> | undefined
  if (auth !== undefined) {
    if (typeof auth !== 'object' || auth === null) return 'auth must be an object'
    if (auth.kind !== 'key' && auth.kind !== 'password') return 'auth.kind must be key or password'
    if (auth.kind === 'key' && (typeof auth.keyPath !== 'string' || auth.keyPath.trim() === '')) {
      return 'auth.keyPath is required for key auth'
    }
    if (auth.kind === 'password' && auth.password !== undefined && typeof auth.password !== 'string') {
      return 'auth.password must be a string when provided'
    }
  }
  if (p.port !== undefined && (typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535)) {
    return 'port must be an integer in 1..65535'
  }
  if (p.proxyJump !== undefined && (!Array.isArray(p.proxyJump) || p.proxyJump.some(x => typeof x !== 'string' || x === ''))) {
    return 'proxyJump must be an array of alias strings'
  }
  if (p.tags !== undefined && (!Array.isArray(p.tags) || p.tags.some(x => typeof x !== 'string'))) {
    return 'tags must be an array of strings'
  }
  return undefined
}

/** Alias grammar: letters/digits plus dots, hyphens, underscores (IP/domain aliases included). */
const ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** Validate an alias for creation. */
export function validateAlias(alias: string): string | undefined {
  if (!ALIAS_RE.test(alias)) return 'alias must be letters, digits, dots, hyphens or underscores'
  return undefined
}

/**
 * The host store. Pure file I/O — no cordis dependency, unit-testable.
 */
export class HostStore {
  private readonly revisions = new Map<string, number>()
  private revision = 0
  hostRevision(alias: string): number { return this.revisions.get(alias) ?? 0 }
  /** The JSON file path. */
  readonly path: string
  readonly knownHostsPath: string
  readonly pinDirectory: string
  /** Optional override of the ~/.ssh/config path (tests). */
  private readonly sshConfigOverride: string | undefined
  private readonly credentialStorage: DesktopCredentialStorage | undefined

  /**
   * @param path - store file path (defaults to the standard location).
   * @param sshConfigOverride - ssh config path override (tests only).
   */
  constructor(path?: string, sshConfigOverride?: string, credentialStorage?: DesktopCredentialStorage) {
    this.path = resolve(path ?? storePath())
    this.sshConfigOverride = sshConfigOverride
    this.credentialStorage = credentialStorage
    this.knownHostsPath = join(dirname(sshConfigOverride ?? sshConfigPath()), 'known_hosts')
    this.pinDirectory = join(dirname(this.path), 'ssh-host-keys')
  }

  /** Load all entries (empty store when the file is absent). */
  list(): SshHostEntry[] {
    const file = this.load()
    return file.hosts
  }

  /** Find one entry by alias. */
  find(alias: string): SshHostEntry | undefined {
    return this.list().find(entry => entry.alias === alias)
  }

  /** Secret-free projection for the browser and agent surfaces. */
  summarize(entry: SshHostEntry): SshHostSummary {
    let keyReady = true
    if (entry.auth.kind === 'key' && entry.auth.keyPath) {
      keyReady = existsSync(expandHome(entry.auth.keyPath))
    }
    return {
      alias: entry.alias,
      host: entry.host,
      port: entry.port,
      user: entry.user,
      auth: entry.auth.kind,
      keyReady,
      proxyJump: [...entry.proxyJump],
      // Optional fields are spread conditionally: the tool bridge rejects
      // undefined-valued properties as non-lossless JSON.
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.environment !== undefined ? { environment: entry.environment } : {}),
      tags: [...entry.tags],
      ...(entry.location !== undefined ? { location: entry.location } : {}),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }
  }

  /** Create one entry. Throws on alias collision or invalid payload. */
  create(payload: HostPayload): SshHostEntry {
    const alias = payload.alias?.trim()
    if (!alias) throw new Error('alias is required')
    const aliasError = validateAlias(alias)
    if (aliasError !== undefined) throw new Error(aliasError)
    const bodyError = validateHostPayload(payload)
    if (bodyError !== undefined) throw new Error(bodyError)
    if (payload.auth === undefined) throw new Error('auth is required')
    const file = this.load()
    if (file.hosts.some(entry => entry.alias === alias)) throw new Error(`alias '${alias}' already exists`)
    const now = Date.now()
    const entry: SshHostEntry = {
      alias,
      host: payload.host.trim(),
      port: payload.port ?? 22,
      user: payload.user.trim(),
      auth: {
        kind: payload.auth.kind,
        keyPath: payload.auth.kind === 'key' ? expandHome(payload.auth.keyPath?.trim() ?? '') : undefined,
        passphrase: payload.auth.kind === 'key' ? payload.auth.passphrase ?? undefined : undefined,
        password: payload.auth.kind === 'password' ? payload.auth.password : undefined,
      },
      proxyJump: [...(payload.proxyJump ?? [])],
      description: payload.description?.trim() || undefined,
      environment: payload.environment?.trim() || undefined,
      tags: [...(payload.tags ?? [])].map(tag => tag.trim()).filter(tag => tag !== ''),
      location: payload.location?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    }
    file.hosts.push(entry)
    this.save(file)
    this.revisions.set(alias, ++this.revision)
    return entry
  }

  /** Update the fields present in `patch`; unknown aliases throw. */
  update(alias: string, patch: Partial<HostPayload>): SshHostEntry {
    const file = this.load()
    const entry = file.hosts.find(candidate => candidate.alias === alias)
    if (entry === undefined) throw new Error(`alias '${alias}' not found`)
    // Partial-patch validation: only the present fields are checked (a
    // caller may update just tags without resending host/user).
    if (patch.host !== undefined && (typeof patch.host !== 'string' || patch.host.trim() === '')) {
      throw new Error('host is required')
    }
    if (patch.user !== undefined && (typeof patch.user !== 'string' || patch.user.trim() === '')) {
      throw new Error('user is required')
    }
    if (patch.port !== undefined && (typeof patch.port !== 'number' || !Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535)) {
      throw new Error('port must be an integer in 1..65535')
    }
    if (patch.proxyJump !== undefined && (!Array.isArray(patch.proxyJump) || patch.proxyJump.some(x => typeof x !== 'string' || x === ''))) {
      throw new Error('proxyJump must be an array of alias strings')
    }
    if (patch.tags !== undefined && (!Array.isArray(patch.tags) || patch.tags.some(x => typeof x !== 'string'))) {
      throw new Error('tags must be an array of strings')
    }
    if (patch.host !== undefined) entry.host = patch.host.trim()
    if (patch.port !== undefined) entry.port = patch.port
    if (patch.user !== undefined) entry.user = patch.user.trim()
    if (patch.auth !== undefined) {
      const auth = patch.auth
      if (auth.kind !== 'key' && auth.kind !== 'password') throw new Error('auth.kind must be key or password')
      if (auth.kind === 'key' && (typeof auth.keyPath !== 'string' || auth.keyPath.trim() === '')) {
        throw new Error('auth.keyPath is required for key auth')
      }
      if (auth.kind === 'password' && auth.password !== undefined && typeof auth.password !== 'string') {
        throw new Error('auth.password must be a string when provided')
      }
      // A changed key path with no passphrase means the new key has none;
      // only keep the old passphrase when the key path is unchanged.
      const keyChanged = auth.kind === 'key'
        && auth.keyPath !== undefined
        && expandHome(auth.keyPath.trim()) !== entry.auth.keyPath
      entry.auth = {
        kind: auth.kind,
        keyPath: auth.kind === 'key' ? expandHome(auth.keyPath?.trim() ?? '') : undefined,
        passphrase: auth.kind === 'key'
          ? (auth.passphrase !== undefined ? auth.passphrase : (keyChanged ? undefined : entry.auth.passphrase))
          : undefined,
        password: auth.kind === 'password' ? auth.password : undefined,
      }
    }
    if (patch.proxyJump !== undefined) entry.proxyJump = [...patch.proxyJump]
    if (patch.description !== undefined) entry.description = patch.description.trim() || undefined
    if (patch.environment !== undefined) entry.environment = patch.environment.trim() || undefined
    if (patch.tags !== undefined) entry.tags = [...patch.tags].map(tag => tag.trim()).filter(tag => tag !== '')
    if (patch.location !== undefined) entry.location = patch.location.trim() || undefined
    entry.updatedAt = Date.now()
    this.save(file)
    this.revisions.set(alias, ++this.revision)
    return entry
  }

  /** Remove one entry. */
  delete(alias: string): void {
    const file = this.load()
    const index = file.hosts.findIndex(candidate => candidate.alias === alias)
    if (index < 0) throw new Error(`alias '${alias}' not found`)
    file.hosts.splice(index, 1)
    this.save(file)
    this.revisions.set(alias, ++this.revision)
  }

  /** Copy only missing hosts into the selected encrypted Desktop store. */
  importLegacyHosts(sourcePath = join(homedir(), '.dsh', 'dsh-ssh.json')): LegacyHostImportResult {
    if (!this.credentialStorage) throw new Error('Desktop credential storage is required for legacy SSH import')
    const source = resolve(sourcePath)
    if (isCurrentStore(source, this.path)) return { added: 0, skipped: 0 }
    const legacy = readLegacyHosts(source, this.credentialStorage)
    if (legacy.length === 0) return { added: 0, skipped: 0 }
    const current = this.load(false)
    const existing = new Map(current.hosts.map(host => [host.alias, host]))
    const candidates = legacy.map(parseLegacyHost).filter(entry => entry !== undefined)
    const conflictingJumps = new Set<string>()
    for (const entry of candidates) {
      const previous = existing.get(entry.alias)
      if (previous && (entry.host !== previous.host || entry.port !== previous.port || entry.user !== previous.user)) {
        conflictingJumps.add(entry.alias)
      }
    }
    const added: SshHostEntry[] = []
    for (const entry of candidates) {
      if (existing.has(entry.alias) || entry.proxyJump.some(alias => conflictingJumps.has(alias))) continue
      existing.set(entry.alias, entry)
      added.push(entry)
    }
    if (added.length > 0) {
      current.hosts.push(...added)
      this.save(current)
      for (const entry of added) this.revisions.set(entry.alias, ++this.revision)
    }
    return { added: added.length, skipped: legacy.length - added.length }
  }

  /**
   * Import concrete aliases and their effective options in file order.
   * @returns import statistics.
   */
  importFromSshConfig(): ImportResult {
    const skippedNames = new Set<string>()
    const configPath = this.sshConfigOverride ?? sshConfigPath()
    if (!existsSync(configPath)) return { parsed: 0, added: 0, skipped: 0, skippedNames: [] }
    const lines = readFileSync(configPath, 'utf8').split(/\r?\n/)
    type Block = { patterns: string[]; props: Map<string, string> }
    const defaults: Block = { patterns: ['*'], props: new Map() }
    const blocks: Block[] = []
    let current: Block | undefined = defaults
    for (const raw of lines) {
      const line = raw.trim()
      if (line === '' || line.startsWith('#')) continue
      const match = /^([A-Za-z0-9_\-]+)(?:\s*=\s*|\s+)(.+)$/.exec(line)
      if (match === null) continue
      const key = match[1].toLowerCase()
      const value = unwrapQuotes(stripComment(match[2]))
      if (key === 'host') {
        current = { patterns: value.split(/\s+/u), props: new Map() }
        blocks.push(current)
      } else if (key === 'match') {
        current = undefined
      } else if (current && !current.props.has(key)) {
        current.props.set(key, value)
      }
    }
    const aliases = new Set<string>()
    for (const { patterns } of blocks) {
      const literal = patterns.filter(pattern => validateAlias(pattern) === undefined)
      if (!literal.length) skippedNames.add(patterns.join(' '))
      for (const alias of literal) aliases.add(alias)
    }
    const existing = new Set(this.list().map(entry => entry.alias))
    let added = 0
    for (const pattern of aliases) {
      const props: Record<string, string> = Object.create(null)
      for (const block of [defaults, ...blocks]) {
        if (!matchesHostPatterns(block.patterns, glob => matchesHostGlob(glob, pattern))) continue
        for (const [option, value] of block.props) props[option] ??= value
      }
      const hostName = props.hostname?.replaceAll('%h', pattern)
      if (!hostName || existing.has(pattern) || (props.proxycommand && props.proxycommand.toLowerCase() !== 'none')
        || props.hostkeyalias || props.userknownhostsfile || props.globalknownhostsfile) {
        skippedNames.add(pattern)
        continue
      }
      let detectedKeyPath: string | undefined
      if (props.identityfile === undefined && props.password === undefined) {
        const sshDir = dirname(configPath)
        for (const candidateName of ['id_ed25519', 'id_rsa', 'id_ecdsa']) {
          const candidatePath = join(sshDir, candidateName)
          if (existsSync(candidatePath)) {
            detectedKeyPath = candidatePath
            break
          }
        }
      }
      const keyPath = props.identityfile ?? detectedKeyPath
      const payload: HostPayload = {
        alias: pattern,
        host: hostName,
        port: props.port !== undefined ? Number(props.port) : 22,
        user: props.user ?? process.env.USER ?? process.env.USERNAME ?? 'root',
        auth: {
          kind: keyPath !== undefined ? 'key' : 'password',
          keyPath,
          password: props.password,
        },
        proxyJump: props.proxyjump && props.proxyjump.toLowerCase() !== 'none'
          ? props.proxyjump.split(',').map(hop => hop.trim()).filter(hop => hop !== '')
          : [],
        description: props.description,
        environment: props.environment,
        tags: (props.tags ?? '').split(',').map(tag => tag.trim()).filter(tag => tag !== ''),
        location: props.location,
      }
      try {
        this.create(payload)
        added += 1
      } catch {
        // Unusable entry (bad alias grammar etc.) — count as skipped.
        skippedNames.add(pattern)
      }
    }
    return { parsed: blocks.length, added, skipped: skippedNames.size, skippedNames: [...skippedNames] }
  }

  private load(migrateLegacy = true): StoreFile {
    if (this.credentialStorage) {
      try {
        if (!lstatSync(this.path).isFile()) throw new Error('Desktop SSH settings path must be a regular file')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: FORMAT_VERSION, hosts: [] }
        throw error
      }
    } else if (!existsSync(this.path)) {
      return { version: FORMAT_VERSION, hosts: [] }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8').replace(/^\uFEFF/u, ''))
    } catch {
      return this.recoverInvalidLegacyFile()
    }
    const encrypted = isDesktopCredentialEnvelope(parsed)
    if (encrypted) parsed = openDesktopCredentialEnvelope(this.credentialStorage, 'ssh', parsed)
    if (typeof parsed !== 'object' || parsed === null || !('hosts' in parsed) || !Array.isArray(parsed.hosts)) {
      return this.recoverInvalidLegacyFile()
    }
    const file = parsed as StoreFile
    if (file.version === FORMAT_VERSION) file.hosts.forEach(fillMissingLists)
    if (this.credentialStorage) {
      if (file.version !== FORMAT_VERSION) throw new Error('Unsupported SSH settings file version')
      if (!encrypted && migrateLegacy) this.save(file)
    }
    return file
  }

  private recoverInvalidLegacyFile(): StoreFile {
    if (this.credentialStorage) throw new Error('Invalid Desktop SSH settings file')
    // Preserve standalone's recovery of a corrupt legacy file.
    try {
      renameSync(this.path, `${this.path}.corrupt-${Date.now()}`)
    } catch { /* best effort */ }
    return { version: FORMAT_VERSION, hosts: [] }
  }

  private save(file: StoreFile): void {
    const document = this.credentialStorage ? this.credentialStorage.seal('ssh', file) : file
    const dir = dirname(this.path)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${this.path}.tmp-${randomUUID()}`
    try {
      writeFileSync(tmp, JSON.stringify(document, null, 2) + '\n', {
        encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true,
      })
      renameSync(tmp, this.path)
    } catch {
      throw new Error('Could not save SSH settings')
    } finally {
      try { rmSync(tmp, { force: true }) } catch { /* preserve the original save error */ }
    }
  }
}

function stripComment(value: string): string {
  let quote = ''
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (char === '\\') { index++; continue }
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '#' && (index === 0 || /\s/u.test(value[index - 1]))) return value.slice(0, index).trim()
  }
  return value.trim()
}

function unwrapQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/** Expand a leading `~` in a filesystem path and unwrap surrounding quotes. */
export function expandHome(path: string): string {
  const unwrapped = unwrapQuotes(path)
  if (unwrapped === '~') return homedir()
  if (unwrapped.startsWith('~/')) return join(homedir(), unwrapped.slice(2))
  if (unwrapped.startsWith('~\\')) return join(homedir(), ...unwrapped.slice(2).split(/[\\/]/u))
  return unwrapped
}
