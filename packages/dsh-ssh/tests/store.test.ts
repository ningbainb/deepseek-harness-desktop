/**
 * HostStore unit tests: CRUD, validation, ssh-config import. No network.
 */

import { mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostStore, expandHome, storePath, validateAlias, validateHostPayload } from '../src/store.ts'
import type { HostPayload } from '../src/protocol.ts'

const dirs: string[] = []

function makeStore(sshConfig?: string): HostStore {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ssh-store-'))
  dirs.push(dir)
  const storePath = join(dir, 'hosts.json')
  // Always pin the config path into the sandbox so the real ~/.ssh/config is
  // never touched, even when no fixture is provided (missing-file case).
  const configPath = join(dir, 'config')
  if (sshConfig !== undefined) writeFileSync(configPath, sshConfig, 'utf8')
  return new HostStore(storePath, configPath)
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const basePayload: HostPayload = {
  alias: 'web-01',
  host: '192.168.1.10',
  port: 22,
  user: 'root',
  auth: { kind: 'password', password: 'pw' },
  description: 'web server',
  environment: 'production',
  tags: ['web', 'nginx'],
  location: 'dc-a',
}

describe('validation', () => {
  it('accepts a valid alias', () => {
    expect(validateAlias('web-01')).toBeUndefined()
    expect(validateAlias('a')).toBeUndefined()
    // IP / domain / uppercase aliases are accepted (imported from ~/.ssh/config)
    expect(validateAlias('192.168.40.90')).toBeUndefined()
    expect(validateAlias('Web_01')).toBeUndefined()
    expect(validateAlias('c2.hpcmaster.com')).toBeUndefined()
  })

  it('rejects invalid aliases', () => {
    expect(validateAlias('a b')).toBeDefined()
    expect(validateAlias('-abc')).toBeDefined()
    expect(validateAlias('abc!')).toBeDefined()
  })

  it('rejects malformed payloads', () => {
    expect(validateHostPayload({})).toBeDefined()
    expect(validateHostPayload({ host: 'h', user: 'u', auth: { kind: 'key' } })).toContain('keyPath')
    // A missing/empty password is accepted (filled later in the GUI after import)
    expect(validateHostPayload({ host: 'h', user: 'u', auth: { kind: 'password' } })).toBeUndefined()
    expect(validateHostPayload({ host: 'h', user: 'u', auth: { kind: 'password', password: 123 } })).toContain('password')
    expect(validateHostPayload({ host: 'h', user: 'u', auth: { kind: 'bogus' } })).toContain('kind')
  })
})

describe('CRUD', () => {
  it('reads older version-one rows without optional lists and preserves credentials through migration', () => {
    const file = makeStore()
    const first = file.create(basePayload)
    const second = file.create({ ...basePayload, alias: 'old', proxyJump: ['web-01'] })
    const document = { version: 1, hosts: [{ ...first, tags: undefined, proxyJump: undefined }, second] }
    writeFileSync(file.path, JSON.stringify(document))
    let saved: unknown
    const desktop = new HostStore(file.path, undefined, {
      seal(_scope, data) { saved = structuredClone(data); return { format: 'dsh-desktop-credentials' } },
      open: () => structuredClone(saved),
    })
    expect(desktop.list().map(row => desktop.summarize(row).alias)).toEqual(['web-01', 'old'])
    expect(desktop.find('old')?.proxyJump).toEqual(['web-01'])
    expect(desktop.find('web-01')?.auth.password === basePayload.auth?.password).toBe(true)
    expect(desktop.find('web-01')?.tags).toEqual([])
  })

  it('reads BOM-prefixed Windows stores without treating them as corrupt or skipping legacy import', () => {
    const legacy = makeStore()
    const row = legacy.create(basePayload)
    const original = '\uFEFF' + JSON.stringify({ version: 1, hosts: [{ ...row, tags: undefined }] })
    writeFileSync(legacy.path, original)
    const desktop = new HostStore(makeStore().path, undefined, {
      seal: () => ({ format: 'dsh-desktop-credentials' }), open: () => { throw new Error() },
    })
    expect(desktop.importLegacyHosts(legacy.path)).toEqual({ added: 1, skipped: 0 })
    expect(legacy.list()).toHaveLength(1)
    expect(readFileSync(legacy.path, 'utf8')).toBe(original)
  })

  it('imports a compatible encrypted older store only after confirmation and leaves both files intact on key mismatch', () => {
    const legacy = makeStore()
    const old = legacy.create(basePayload)
    const original = JSON.stringify({ format: 'dsh-desktop-credentials', version: 1, payload: 'fixture' })
    writeFileSync(legacy.path, original)
    const target = makeStore()
    target.create({ ...basePayload, alias: 'current' })
    const before = readFileSync(target.path, 'utf8')
    let unlock = false
    let saved: unknown
    const desktop = new HostStore(target.path, undefined, {
      seal(_scope, data) { saved = structuredClone(data); return { format: 'dsh-desktop-credentials' } },
      open(scope, envelope) {
        if (!unlock || scope !== 'ssh') throw new Error('unavailable')
        return (envelope as { payload?: string }).payload ? { version: 1, hosts: [old] } : structuredClone(saved)
      },
    })
    expect(() => desktop.importLegacyHosts(legacy.path)).toThrow()
    expect(readFileSync(target.path, 'utf8') === before).toBe(true)
    unlock = true
    expect(desktop.importLegacyHosts(legacy.path)).toEqual({ added: 1, skipped: 0 })
    expect(desktop.list().map(host => host.alias)).toEqual(['current', 'web-01'])
    expect(desktop.importLegacyHosts(legacy.path)).toEqual({ added: 0, skipped: 1 })
    expect(readFileSync(legacy.path, 'utf8')).toBe(original)
  })

  it('imports a bounded legacy SSH store only into encrypted storage and keeps existing aliases', () => {
    const legacy = makeStore()
    const target = makeStore()
    const fixture = 'legacy-import-fixture-only'
    legacy.create({ ...basePayload, host: 'legacy.example.invalid' })
    legacy.create({ ...basePayload, alias: 'old-01', auth: { kind: 'password', password: fixture } })
    legacy.create({ ...basePayload, alias: 'old-02', proxyJump: ['web-01'] })
    target.create({ ...basePayload, host: 'target.example.invalid' })
    const originalSource = readFileSync(legacy.path, 'utf8')
    let sealedValue: unknown
    const desktop = new HostStore(target.path, undefined, {
      seal(_scope, value) {
        sealedValue = value
        return { format: 'dsh-desktop-credentials', version: 1, payload: 'synthetic ciphertext' }
      },
      open: () => structuredClone(sealedValue),
    })
    expect(() => target.importLegacyHosts(legacy.path)).toThrow(/Desktop credential/i)
    expect(desktop.importLegacyHosts(legacy.path)).toEqual({ added: 1, skipped: 2 })
    expect(desktop.find('old-01')?.auth.password === fixture).toBe(true)
    expect(desktop.find('web-01')?.host).toBe('target.example.invalid')
    expect(desktop.importLegacyHosts(legacy.path)).toEqual({ added: 0, skipped: 3 })
    expect(readFileSync(target.path, 'utf8').includes(fixture)).toBe(false)
    expect(readFileSync(legacy.path, 'utf8') === originalSource).toBe(true)
    writeFileSync(legacy.path, Buffer.alloc(1024 * 1024 + 1))
    expect(() => desktop.importLegacyHosts(legacy.path)).toThrow(/too large/i)
    expect(desktop.list()).toHaveLength(2)
  })

  it('migrates legacy credentials atomically in the selected Desktop Home and retries a failed seal', () => {
    const legacy = makeStore()
    const credential = 'synthetic-ssh-migration-value'
    legacy.create({ ...basePayload, auth: { kind: 'password', password: credential } })
    const before = readFileSync(legacy.path, 'utf8')
    let available = false
    let sealedValue: unknown
    const desktop = new HostStore(legacy.path, undefined, {
      seal(_scope: string, value: unknown) {
        if (!available) throw new Error('Desktop credential storage is unavailable')
        sealedValue = value
        return { format: 'dsh-desktop-credentials', version: 1, payload: 'synthetic ciphertext' }
      },
      open: () => structuredClone(sealedValue),
    })
    expect(() => desktop.list()).toThrow(/unavailable/i)
    expect(readFileSync(legacy.path, 'utf8') === before).toBe(true)
    available = true
    expect(desktop.find('web-01')?.auth.password === credential).toBe(true)
    expect(readFileSync(legacy.path, 'utf8').includes(credential)).toBe(false)
    expect(() => legacy.list()).toThrow(/Desktop credential/i)
    expect(readdirSync(join(legacy.path, '..'))).toEqual(['hosts.json'])
    desktop.update('web-01', { description: 'changed' })
    expect(desktop.find('web-01')?.auth.password === credential).toBe(true)
  })

  it('uses DSH_HOME for the default SSH store when provided', () => {
    const home = join(tmpdir(), 'isolated-ssh-home')
    expect(storePath({ DSH_HOME: home })).toBe(join(home, 'dsh-ssh.json'))
    expect(storePath({})).toBe(join(homedir(), '.dsh', 'dsh-ssh.json'))
  })

  it('creates, lists, finds and summarizes', () => {
    const store = makeStore()
    expect(store.list()).toHaveLength(0)
    const entry = store.create(basePayload)
    expect(entry.createdAt).toBeGreaterThan(0)
    expect(store.list()).toHaveLength(1)
    expect(store.find('web-01')?.host).toBe('192.168.1.10')
    const summary = store.summarize(entry)
    expect(summary.auth).toBe('password')
    expect('password' in summary).toBe(false)
  })

  it('rejects duplicate and invalid aliases', () => {
    const store = makeStore()
    store.create(basePayload)
    expect(() => store.create(basePayload)).toThrow(/already exists/)
    expect(() => store.create({ ...basePayload, alias: 'Bad Alias' })).toThrow(/alias/)
  })

  it('updates fields and timestamps', () => {
    const store = makeStore()
    store.create(basePayload)
    const updated = store.update('web-01', { ...basePayload, description: 'renewed', port: 2222 })
    expect(updated.description).toBe('renewed')
    expect(updated.port).toBe(2222)
    expect(updated.updatedAt).toBeGreaterThanOrEqual(updated.createdAt)
    expect(store.find('web-01')?.description).toBe('renewed')
  })

  it('deletes entries', () => {
    const store = makeStore()
    store.create(basePayload)
    store.delete('web-01')
    expect(store.find('web-01')).toBeUndefined()
    expect(() => store.delete('web-01')).toThrow(/not found/)
  })

  it('expands ~ in key paths', () => {
    const store = makeStore()
    const entry = store.create({ ...basePayload, auth: { kind: 'key', keyPath: '~/keys/id' } })
    expect(entry.auth.keyPath).not.toContain('~')
    expect(entry.auth.keyPath).toContain(join('keys', 'id'))
  })
})

describe('import from ssh config', () => {
  it('resolves all literal aliases, file order and wildcard defaults without inheriting Match commands', () => {
    const store = makeStore([
      'Host dev qa', ' HostName %h.example.test', ' User operator', ' User ignored',
      ' IdentityFile "~/.ssh/team #1"', 'Match exec "do not execute"',
      ' Port 9000', ' HostName other.example.test', 'Host * !qa', ' Port 2222 # development',
      'Host *', ' Port 22', ' ProxyJump none',
    ].join('\n'))
    expect(store.importFromSshConfig().added).toBe(2)
    expect(store.find('dev')).toMatchObject({ host: 'dev.example.test', user: 'operator', port: 2222, proxyJump: [] })
    expect(store.find('qa')).toMatchObject({ host: 'qa.example.test', user: 'operator', port: 22 })
    expect(store.find('dev')?.auth.keyPath).toContain('team #1')
  })

  it('reports aliases with unsupported transport or trust-file settings instead of silently connecting directly', () => {
    const store = makeStore(['Host custom', ' HostName example.test', ' ProxyCommand custom-wrapper',
      'Host alternate', ' HostName example.test', ' UserKnownHostsFile custom-trust'].join('\n'))
    expect(store.importFromSshConfig()).toMatchObject({ added: 0, skippedNames: ['custom', 'alternate'] })
  })
  const config = [
    '# comments are ignored',
    '',
    'Host prod-web-01',
    '    HostName 10.0.0.1',
    '    User deploy',
    '    Port 2222',
    '    IdentityFile ~/.ssh/id_ed25519',
    '    ProxyJump bastion',
    '    # description: prod web',
    '    # environment: production',
    '    # tags: web,nginx',
    '',
    'Host dev-db',
    '    HostName 10.0.0.2',
    '    User root',
    '    IdentityFile ~/.ssh/dev_key',
    '',
    'Host *.cluster',
    '    HostName 10.0.0.99',
    '',
    'Host nohost',
    '    User root',
    '',
  ].join('\n')

  it('imports usable blocks and skips wildcards/missing HostName', () => {
    const store = makeStore(config)
    const result = store.importFromSshConfig()
    expect(result.parsed).toBe(4)
    expect(result.added).toBe(2)
    expect(result.skipped).toBe(2)
    expect(store.find('prod-web-01')?.host).toBe('10.0.0.1')
    expect(store.find('prod-web-01')?.user).toBe('deploy')
    expect(store.find('prod-web-01')?.port).toBe(2222)
    expect(store.find('prod-web-01')?.auth.kind).toBe('key')
    expect(store.find('prod-web-01')?.proxyJump).toEqual(['bastion'])
    expect(store.find('dev-db')?.auth.kind).toBe('key')
  })

  it('skips existing aliases on re-import', () => {
    const store = makeStore(config)
    store.importFromSshConfig()
    const again = store.importFromSshConfig()
    expect(again.added).toBe(0)
    // 2 unimportable blocks + 2 existing aliases, all counted as skipped.
    expect(again.skipped).toBe(4)
    expect(again.skippedNames).toContain('prod-web-01')
  })

  it('handles a missing config file', () => {
    const store = makeStore()
    expect(store.importFromSshConfig()).toEqual({ parsed: 0, added: 0, skipped: 0, skippedNames: [] })
  })

  it('imports a lowercase `Hostname` keyword (case-insensitive ssh_config)', () => {
    const store = makeStore([
      'Host lower-host',
      '    Hostname 10.9.9.9',
      '    User root',
      '    IdentityFile ~/.ssh/id_ed25519',
    ].join('\n'))
    const result = store.importFromSshConfig()
    expect(result.added).toBe(1)
    expect(store.find('lower-host')?.host).toBe('10.9.9.9')
  })
})

describe('file safety', () => {
  it('writes the store with owner-only permissions', () => {
    const store = makeStore()
    store.create(basePayload)
    const mode = statSync(store.path).mode & 0o777
    if (process.platform === 'win32') {
      // Windows does not expose POSIX owner/group/other permission bits.
      expect(mode & 0o200).toBe(0o200)
    } else {
      expect(mode).toBe(0o600)
    }
  })

  it('renames a corrupt store aside instead of silently overwriting it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ssh-corrupt-'))
    dirs.push(dir)
    const storePath = join(dir, 'hosts.json')
    writeFileSync(storePath, '{not json!!', 'utf8')
    const store = new HostStore(storePath, join(dir, 'config'))
    expect(store.list()).toHaveLength(0)
    // The damaged bytes must survive the next mutation.
    store.create(basePayload)
    const backups = readdirSync(dir).filter(name => name.startsWith('hosts.json.corrupt-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe('{not json!!')
    expect(store.list()).toHaveLength(1)
    rmSync(dir, { recursive: true, force: true })
    const index = dirs.indexOf(dir)
    if (index >= 0) dirs.splice(index, 1)
  })
})

describe('partial updates', () => {
  it('updates only the present fields and keeps auth when omitted', () => {
    const store = makeStore()
    store.create(basePayload)
    const updated = store.update('web-01', { tags: ['web', 'nginx', 'new'] })
    expect(updated.tags).toEqual(['web', 'nginx', 'new'])
    expect(updated.host).toBe('192.168.1.10')
    expect(updated.auth.password).toBe('pw')
  })

  it('rejects an empty host on update but accepts other fields', () => {
    const store = makeStore()
    store.create(basePayload)
    expect(() => store.update('web-01', { host: '  ' })).toThrow(/host/)
    expect(() => store.update('web-01', { port: 0 })).toThrow(/port/)
  })

  it('accepts updating a password-auth entry with an empty password (filled later)', () => {
    const store = makeStore()
    store.create(basePayload)
    // Mirrors create/import: an empty/omitted password is a to-be-filled
    // credential, not a validation error (kept in sync with validateHostPayload).
    const updated = store.update('web-01', { auth: { kind: 'password', password: '' } })
    expect(updated.auth.kind).toBe('password')
    expect(updated.auth.password).toBe('')
    expect(() => store.update('web-01', { auth: { kind: 'password', password: 123 as unknown as string } }))
      .toThrow(/password/)
  })

  it('drops the stored passphrase when the key path changes without one', () => {
    const store = makeStore()
    store.create({ ...basePayload, auth: { kind: 'key', keyPath: '~/keys/old', passphrase: 'secret' } })
    const switched = store.update('web-01', { auth: { kind: 'key', keyPath: '~/keys/new' } })
    expect(switched.auth.keyPath).toContain(join('keys', 'new'))
    expect(switched.auth.passphrase).toBeUndefined()
  })

  it('keeps the stored passphrase when the key path is unchanged', () => {
    const store = makeStore()
    store.create({ ...basePayload, auth: { kind: 'key', keyPath: '~/keys/same', passphrase: 'secret' } })
    const touched = store.update('web-01', { auth: { kind: 'key', keyPath: '~/keys/same' } })
    expect(touched.auth.passphrase).toBe('secret')
  })

  it('expandHome unwraps quotes and expands Windows ~\\ paths', () => {
    expect(expandHome('"~/.ssh/id_ed25519"')).toBe(join(homedir(), '.ssh', 'id_ed25519'))
    expect(expandHome("'~\\keys\\work'")).toBe(join(homedir(), 'keys', 'work'))
    expect(expandHome('~\\id_rsa')).toBe(join(homedir(), 'id_rsa'))
  })

  it('importFromSshConfig parses Key=Value, unquotes IdentityFile, detects default keys, and falls back to USERNAME', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ssh-import-'))
    dirs.push(dir)
    const sshDir = join(dir, 'ssh-import')
    mkdirSync(sshDir, { recursive: true })
    const defaultKey = join(sshDir, 'id_ed25519')
    writeFileSync(defaultKey, 'dummy-key', 'utf8')
    const cfgPath = join(sshDir, 'config')
    writeFileSync(cfgPath, [
      'Host quoted-box',
      '  HostName=10.20.30.40',
      '  Port = 2222',
      '  IdentityFile "~/.ssh/custom_ed25519"',
      '',
      'Host default-key-box',
      '  HostName 10.20.30.41',
    ].join('\n'), 'utf8')
    const prevUser = process.env.USER
    const prevUsername = process.env.USERNAME
    delete process.env.USER
    process.env.USERNAME = 'win-alice'
    try {
      const store = new HostStore(join(dir, 'import-store.json'), cfgPath)
      const result = store.importFromSshConfig()
      expect(result.added).toBe(2)
      const quoted = store.find('quoted-box')!
      expect(quoted.host).toBe('10.20.30.40')
      expect(quoted.port).toBe(2222)
      expect(quoted.user).toBe('win-alice')
      expect(quoted.auth.kind).toBe('key')
      expect(quoted.auth.keyPath).toBe(join(homedir(), '.ssh', 'custom_ed25519'))
      const inferred = store.find('default-key-box')!
      expect(inferred.auth.kind).toBe('key')
      expect(inferred.auth.keyPath).toBe(defaultKey)
    } finally {
      if (prevUser === undefined) delete process.env.USER
      else process.env.USER = prevUser
      if (prevUsername === undefined) delete process.env.USERNAME
      else process.env.USERNAME = prevUsername
    }
  })
})
