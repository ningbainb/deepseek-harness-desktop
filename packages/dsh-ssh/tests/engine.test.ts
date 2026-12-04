/**
 * Engine integration tests against the embedded ssh2 test server:
 * exec (success/exit codes/stderr/timeout), connection pooling and
 * reconnect, key auth, cluster, PTY shell, local-port-forward tunnel,
 * SFTP upload/download/ls, and the connection probe.
 */

import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, createServer, type AddressInfo } from 'node:net'
import type { Client } from 'ssh2'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SshEngine } from '../src/engine.ts'
import { HostStore } from '../src/store.ts'
import type { HostPayload } from '../src/protocol.ts'
import { SFTP_DOWNLOAD, TEST_PASSWORD, TEST_USER, TestSshServer } from './helpers/ssh-server.ts'
import { TestSshd } from './helpers/sshd.ts'

let server: TestSshServer
let store: HostStore
let engine: SshEngine
const dir = mkdtempSync(join(tmpdir(), 'dsh-ssh-engine-'))

function addHost(alias: string, overrides: Partial<HostPayload> = {}): void {
  store.create({
    alias,
    host: '127.0.0.1',
    port: server.port,
    user: TEST_USER,
    auth: { kind: 'password', password: TEST_PASSWORD },
    ...overrides,
  } as HostPayload)
}

/** The slice of PoolRecord the fake SFTP tests need to inject. */
interface FakePoolRecord {
  client: Client
  hops: Client[]
  idleAt: number
  pinned: boolean
  broken: boolean
  inFlight: number
}

/** Minimal stats shape consumed by the engine SFTP paths. */
interface FakeStats {
  isDirectory: () => boolean
  isFile: () => boolean
  size: number
  mtime: number
  mode: number
}

const FILE_STATS: FakeStats = {
  isDirectory: () => false,
  isFile: () => true,
  size: 4,
  mtime: 1_700_000_000,
  mode: 0o644,
}

interface FakeSftpOptions {
  statMode?: 'missing' | 'file'
  writeError?: Error
  readError?: Error
  readText?: string
  readdirError?: Error
}

/** SFTPWrapper stand-in that records end() calls and honors the close guard. */
class FakeSftp extends EventEmitter {
  endCalls = 0
  statCalls = 0
  mkdirCalls = 0
  writeOpens = 0
  readOpens = 0
  readdirCalls = 0
  onStat?: () => void
  onFileClose?: (finish: () => void) => void
  onReaddir?: () => void
  private readonly statMode: 'missing' | 'file'
  private readonly writeError?: Error
  private readonly readError?: Error
  private readonly readData: Buffer
  private readonly readdirError?: Error

  constructor(options: FakeSftpOptions = {}) {
    super()
    this.statMode = options.statMode ?? 'missing'
    this.writeError = options.writeError
    this.readError = options.readError
    this.readData = Buffer.from(options.readText ?? 'pong', 'utf8')
    this.readdirError = options.readdirError
  }

  emitClose(): void {
    this.emit('close')
  }

  end(): void {
    this.endCalls += 1
  }

  stat(_path: string, cb: (error: Error | undefined, stats?: FakeStats) => void): void {
    this.statCalls += 1
    this.onStat?.()
    if (this.statMode === 'file') cb(undefined, FILE_STATS)
    else cb(new Error('no such file'), undefined)
  }

  mkdir(_path: string, cb: (error?: Error) => void): void {
    this.mkdirCalls += 1
    cb()
  }

  open(_path: string, mode: 'r' | 'w', cb: (error: undefined, handle: Buffer) => void): void {
    if (mode === 'r') this.readOpens += 1
    else this.writeOpens += 1
    cb(undefined, Buffer.alloc(1))
  }

  fstat(_handle: Buffer, cb: (error: undefined, attrs: FakeStats) => void): void {
    cb(undefined, FILE_STATS)
  }

  read(_handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, cb: (error?: Error, bytes?: number) => void): void {
    if (this.readError) {
      cb(this.readError)
      return
    }
    const bytes = this.readData.subarray(position, position + length).copy(buffer, offset)
    cb(undefined, bytes)
  }

  write(_handle: Buffer, _buffer: Buffer, _offset: number, _length: number, _position: number, cb: (error?: Error) => void): void {
    cb(this.writeError)
  }

  close(_handle: Buffer, cb: () => void): void {
    if (this.onFileClose) this.onFileClose(cb)
    else cb()
  }

  readdir(_path: string, cb: (error: Error | undefined, list?: Array<{ filename: string; attrs: FakeStats }>) => void): void {
    this.readdirCalls += 1
    if (this.onReaddir) {
      this.onReaddir()
      return
    }
    if (this.readdirError !== undefined) cb(this.readdirError, undefined)
    else cb(undefined, [{ filename: 'a.txt', attrs: FILE_STATS }])
  }
}

/** Insert a fake connected client into one engine's private pool. */
function seedPooledSftp(engine: SshEngine, alias: string, client: Client): void {
  const pool = (engine as unknown as { pool: Map<string, FakePoolRecord> }).pool
  pool.set(alias, { client, hops: [], idleAt: Date.now(), pinned: false, broken: false, inFlight: 0 })
}

beforeAll(async () => {
  server = await TestSshServer.start()
  store = new HostStore(join(dir, 'hosts.json'), join(dir, 'config'))
  writeFileSync(store.knownHostsPath, server.knownHostLine)
  engine = new SshEngine(store, { idleTimeoutMs: 60_000, connectTimeoutMs: 5_000, defaultExecTimeoutMs: 5_000 })
})

afterAll(async () => {
  engine.dispose()
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('exec', () => {
  it('rejects unknown keys before use, reconfirms the exact key, and persists first trust across engines', async () => {
    const isolated = join(dir, 'isolated')
    const fresh = new HostStore(join(isolated, 'hosts.json'), join(isolated, 'config'))
    fresh.create({ alias: 'confirmed', host: '127.0.0.1', port: server.port, user: TEST_USER, auth: { kind: 'password', password: TEST_PASSWORD } })
    const original = new SshEngine(fresh)
    const reopened = new SshEngine(fresh)
    try {
      await expect(original.exec('confirmed', 'true')).rejects.toMatchObject({ reason: 'unknown' })
      const probe = await original.test('confirmed')
      expect(probe.hostKey).toMatchObject({ reason: 'unknown', endpoint: `[127.0.0.1]:${server.port}` })
      const identity = probe.hostKey!
      expect((await original.test('confirmed', { ...identity, fingerprint: 'SHA256:wrong' })).ok).toBe(false)
      expect((await original.test('confirmed', identity)).ok).toBe(true)
      expect((await reopened.test('confirmed')).ok).toBe(true)
    } finally { original.dispose(); reopened.dispose() }
  })

  it('runs a command and captures stdout', async () => {
    addHost('exec-ok')
    const result = await engine.exec('exec-ok', 'echo hello')
    expect(result.success).toBe(true)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('hello')
    expect(result.durationMs).toBeGreaterThan(0)
  })

  it('reports remote exit codes as failures', async () => {
    addHost('exec-code')
    const result = await engine.exec('exec-code', 'exit 7')
    expect(result.success).toBe(false)
    expect(result.exitCode).toBe(7)
  })

  it('captures stderr separately', async () => {
    addHost('exec-err')
    const result = await engine.exec('exec-err', 'out-and-err')
    expect(result.stdout).toContain('hello out')
    expect(result.stderr).toContain('hello err')
  })

  it('times out and reports timedOut', async () => {
    addHost('exec-timeout')
    const started = Date.now()
    const result = await engine.exec('exec-timeout', 'hang', 400)
    expect(result.timedOut).toBe(true)
    expect(result.success).toBe(false)
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('fails cleanly for unknown aliases', async () => {
    await expect(engine.exec('nope', 'true')).rejects.toThrow(/not found/)
  })

  it('fails cleanly on authentication errors', async () => {
    addHost('exec-badauth', { auth: { kind: 'password', password: 'wrong' } })
    await expect(engine.exec('exec-badauth', 'true')).rejects.toThrow(/authentication/i)
  })
})

describe('connection pool', () => {
  it('rejects a removed alias even if its authenticated connection is still pooled', async () => {
    addHost('removed-connection')
    expect((await engine.test('removed-connection')).ok).toBe(true)
    store.delete('removed-connection')
    await expect(engine.exec('removed-connection', 'true')).rejects.toThrow(/not found/u)
  })
  it('reuses one connection across execs', async () => {
    addHost('pool-reuse')
    const before = server.connectCount
    await engine.exec('pool-reuse', 'true')
    await engine.exec('pool-reuse', 'echo hello')
    expect(server.connectCount).toBe(before + 1)
  })

  it('reconnects after the server drops the connection', async () => {
    addHost('pool-reconnect')
    await engine.exec('pool-reconnect', 'true')
    const before = server.connectCount
    server.killAllClients()
    await new Promise(resolve => setTimeout(resolve, 150))
    const result = await engine.exec('pool-reconnect', 'echo hello')
    expect(result.success).toBe(true)
    expect(server.connectCount).toBe(before + 1)
  })

  it('contains repeated ProxyJump client errors and marks the pooled chain broken', async () => {
    addHost('pool-jump')
    addHost('pool-via-jump', { proxyJump: ['pool-jump'] })
    await engine.exec('pool-via-jump', 'true')
    const record = engine.pool.get('pool-via-jump')
    expect(record?.hops).toHaveLength(1)
    const hop = record!.hops[0]!
    expect(() => {
      hop.emit('error', new Error('first simulated hop failure'))
      hop.emit('error', new Error('second simulated hop failure'))
    }).not.toThrow()
    expect(record?.broken).toBe(true)
  })
})

describe('key auth', () => {
  it('connects with a generated private key', async () => {
    addHost('key-auth', { auth: { kind: 'key', keyPath: server.keyPair.privateKey } })
    const result = await engine.exec('key-auth', 'echo hello')
    expect(result.success).toBe(true)
    expect(result.stdout).toContain('hello')
  })
})

describe('cluster', () => {
  it('runs one command on every matched host concurrently', async () => {
    addHost('cluster-a')
    addHost('cluster-b')
    addHost('cluster-c', { environment: 'staging' })
    // The store accumulates hosts from every test; scope by explicit aliases.
    const aliases = ['cluster-a', 'cluster-b', 'cluster-c']
    const results = await engine.cluster({ command: 'echo hello', aliases })
    expect(results).toHaveLength(3)
    for (const result of results) {
      expect(result.ok).toBe(true)
      expect(result.stdout).toContain('hello')
    }
    const scoped = await engine.cluster({ command: 'true', aliases: ['cluster-a'] })
    expect(scoped).toHaveLength(1)
    expect(scoped[0]?.alias).toBe('cluster-a')
    const staging = await engine.cluster({ command: 'true', aliases, environment: 'staging' })
    expect(staging).toHaveLength(1)
    expect(staging[0]?.alias).toBe('cluster-c')
    const none = await engine.cluster({ command: 'true', aliases, environment: 'production' })
    expect(none).toHaveLength(0)
  })
})

describe('shell', () => {
  it('opens a PTY, echoes input, resizes, and exits', async () => {
    addHost('shell-host')
    const session = await engine.openShell('shell-host', { cols: 80, rows: 24 })
    const outputs: string[] = []
    let exited = false
    session.onData = (data) => outputs.push(data.toString('utf8'))
    session.onExit = () => { exited = true }
    await new Promise(resolve => setTimeout(resolve, 200))
    // Bidirectional flow: input written to the shell is echoed back.
    session.send('ping\r')
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(outputs.join('')).toContain('ping')
    session.resize(100, 30)
    await new Promise(resolve => setTimeout(resolve, 100))
    session.close()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(exited).toBe(true)
  })
})

describe('tunnel', () => {
  it('forwards a local port to the remote echo server', async () => {
    addHost('tunnel-host')
    const tunnel = await engine.startTunnel('tunnel-host', { remotePort: server.echoPort })
    expect(tunnel.localPort).toBeGreaterThan(0)
    expect(engine.listTunnels()).toHaveLength(1)
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(tunnel.localPort, '127.0.0.1')
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('tunnel echo timed out')) }, 3_000)
      socket.on('connect', () => socket.write('ping-through-tunnel'))
      socket.on('data', (chunk: Buffer) => {
        clearTimeout(timer)
        socket.destroy()
        resolve(chunk.toString('utf8'))
      })
      socket.on('error', (error) => { clearTimeout(timer); reject(error) })
    })
    expect(reply).toBe('ping-through-tunnel')
    expect(engine.stopTunnel(tunnel.id)).toBe(true)
    expect(engine.listTunnels()).toHaveLength(0)
  })
})

describe.skipIf(!existsSync('/usr/sbin/sshd'))('sftp (real sshd)', () => {
  it('uploads, lists, and downloads files', async () => {
    const sshd = await TestSshd.start()
    try {
      writeFileSync(store.knownHostsPath, sshd.knownHostLine, { flag: 'a' })
      store.create({
        alias: 'sftp-real',
        host: '127.0.0.1',
        port: sshd.port,
        user: process.env.USER ?? 'root',
        auth: { kind: 'key', keyPath: sshd.clientKey },
      })
      const remoteDir = join(sshd.root, 'up')
      const local = join(sshd.root, 'payload.txt')
      const content = 'sftp roundtrip payload ' + Math.random()
      writeFileSync(local, content, 'utf8')

      const uploaded = await engine.upload('sftp-real', local, join(remoteDir, 'payload.txt'), false)
      expect(uploaded.bytes).toBe(content.length)

      const listing = await engine.ls('sftp-real', remoteDir)
      expect(listing.some(entry => entry.name === 'payload.txt' && entry.type === 'file')).toBe(true)

      const downloaded = await engine.download('sftp-real', join(remoteDir, 'payload.txt'), join(sshd.root, 'out.txt'))
      expect(downloaded.bytes).toBe(content.length)
      expect(readFileSync(join(sshd.root, 'out.txt'), 'utf8')).toBe(content)
    } finally {
      await sshd.stop()
    }
  })
})

describe('sftp transfers over the SSH connection', () => {
  function errorBeforeTimeout(operation: Promise<unknown>): Promise<string> {
    return Promise.race([
      operation.then(() => 'unexpected success', (error: Error) => error.message),
      new Promise<string>(resolve => setTimeout(() => resolve('operation left pending'), 1_500).unref()),
    ])
  }

  it('settles when the server closes an open download before returning its file attributes', async () => {
    addHost('sftp-closed-before-fstat')
    const destination = join(dir, 'sftp-closed-before-fstat.bin')
    writeFileSync(destination, 'previous contents', 'utf8')
    const outcome = await errorBeforeTimeout(engine.download('sftp-closed-before-fstat', '/closed-before-fstat.bin', destination))
    expect(outcome).toMatch(/SFTP channel (?:closed|ended)/u)
    expect(readFileSync(destination, 'utf8')).toBe('previous contents')
    const record = (engine as unknown as { pool: Map<string, FakePoolRecord> }).pool.get('sftp-closed-before-fstat')
    expect(record?.inFlight).toBe(0)
    const connections = server.connectCount
    await expect(engine.download('sftp-closed-before-fstat', '/download.bin', destination)).resolves.toEqual({ bytes: SFTP_DOWNLOAD.length })
    expect(server.connectCount).toBe(connections)
  })

  it('releases outstanding range requests when another range fails', async () => {
    addHost('sftp-failed-range')
    const directory = mkdtempSync(join(dir, 'sftp-failed-range-'))
    const outcome = await errorBeforeTimeout(engine.download('sftp-failed-range', '/read-fails-with-pending.bin', join(directory, 'download.bin')))
    expect(outcome).toBe('fixture first range failed')
    expect(readdirSync(directory)).toEqual([])
  })

  it('cleans the staging directory when the channel closes immediately after returning its file attributes', async () => {
    addHost('sftp-closed-after-fstat')
    const directory = mkdtempSync(join(dir, 'sftp-closed-after-fstat-'))
    await expect(engine.download('sftp-closed-after-fstat', '/closed-after-fstat.bin', join(directory, 'download.bin')))
      .rejects.toThrow(/SFTP channel (?:closed|ended)/u)
    expect(readdirSync(directory)).toEqual([])
  })

  it('keeps the upload successful when the server closes the channel with its final acknowledgement', async () => {
    addHost('sftp-upload-ack')
    const source = join(dir, 'sftp-upload-ack.bin')
    writeFileSync(source, SFTP_DOWNLOAD)
    await expect(engine.upload('sftp-upload-ack', source, '/close-after-upload.bin', false))
      .resolves.toEqual({ bytes: SFTP_DOWNLOAD.length, files: 1 })
  })

  it('only publishes a zero-length download when both remote size checks agree', async () => {
    addHost('sftp-empty-on-open')
    const destination = join(dir, 'sftp-empty-on-open.bin')
    writeFileSync(destination, 'previous contents', 'utf8')
    await expect(engine.download('sftp-empty-on-open', '/empty-at-open.bin', destination)).rejects.toThrow(/download length/u)
    expect(readFileSync(destination, 'utf8')).toBe('previous contents')
    await expect(engine.download('sftp-empty-on-open', '/empty.bin', destination)).resolves.toEqual({ bytes: 0 })
    expect(readFileSync(destination)).toHaveLength(0)
  })

  it('preserves the destination after a remote read failure and can retry on a new channel', async () => {
    addHost('sftp-download-wire')
    const destination = join(dir, 'sftp-download-wire.bin')
    writeFileSync(destination, 'previous contents', 'utf8')
    await expect(engine.download('sftp-download-wire', '/interrupted.bin', destination)).rejects.toThrow(/fixture read interrupted/u)
    expect(readFileSync(destination, 'utf8')).toBe('previous contents')
    await expect(engine.download('sftp-download-wire', '/download.bin', destination)).resolves.toEqual({ bytes: SFTP_DOWNLOAD.length })
    expect(readFileSync(destination).equals(SFTP_DOWNLOAD)).toBe(true)
    const newDestination = join(dir, 'sftp-download-wire-new.bin')
    await expect(engine.download('sftp-download-wire', '/download.bin', newDestination)).resolves.toEqual({ bytes: SFTP_DOWNLOAD.length })
    expect(readFileSync(newDestination).equals(SFTP_DOWNLOAD)).toBe(true)
  })
})

describe('sftp channel release', () => {
  it.each([
    [new Error('No response from server'), 'SFTP channel ended before the request completed'],
    [Object.assign(new Error('No response from server'), { code: 4 }), 'No response from server'],
  ])('distinguishes ssh2 EOF request cleanup from an explicit SFTP status error', async (error, message) => {
    const wrapper = new FakeSftp({ statMode: 'file' })
    wrapper.read = (_handle, _buffer, _offset, _length, _position, finish) => {
      finish(error)
      wrapper.emit('end')
    }
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'download-channel-eof', client)
      const directory = mkdtempSync(join(dir, 'download-channel-eof-'))
      await expect(engine2.download('download-channel-eof', '/remote/file.bin', join(directory, 'file.bin')))
        .rejects.toThrow(message)
      expect(readdirSync(directory)).toEqual([])
      expect(wrapper.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })


  it.each([
    [new Error('remote read interrupted'), /interrupted/u],
    [undefined, /before the reported file size/u],
  ])('keeps the old file after an incomplete SFTP download', async (readError, message) => {
    const destinationDir = mkdtempSync(join(dir, 'sftp-download-rollback-'))
    const destination = join(destinationDir, 'artifact.txt')
    writeFileSync(destination, 'previous contents', 'utf8')
    const wrapper = new FakeSftp({ statMode: 'file', readError, readText: 'po' })
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'download-rollback', client)
      await expect(engine2.download('download-rollback', '/remote/artifact.txt', destination)).rejects.toThrow(message)
      expect(readFileSync(destination, 'utf8')).toBe('previous contents')
      expect(readdirSync(destinationDir)).toEqual(['artifact.txt'])
      expect(wrapper.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })

  it('publishes a completed file even if its progress observer throws', async () => {
    const destinationDir = mkdtempSync(join(dir, 'sftp-download-commit-'))
    const destination = join(destinationDir, 'artifact.txt')
    writeFileSync(destination, 'previous contents', 'utf8')
    const wrapper = new FakeSftp({ statMode: 'file' })
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'download-commit', client)
      await expect(engine2.download('download-commit', '/remote/artifact.txt', destination, () => {
        throw new Error('progress observer failed')
      })).resolves.toEqual({ bytes: 4 })
      expect(readFileSync(destination, 'utf8')).toBe('pong')
      expect(readdirSync(destinationDir)).toEqual(['artifact.txt'])
      expect(wrapper.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })

  it('updates an existing file without breaking its hard links', async () => {
    const destinationDir = mkdtempSync(join(dir, 'sftp-download-linked-'))
    const destination = join(destinationDir, 'artifact.txt')
    const linked = join(destinationDir, 'linked.txt')
    writeFileSync(destination, 'previous contents', 'utf8')
    linkSync(destination, linked)
    const wrapper = new FakeSftp({ statMode: 'file' })
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'download-linked', client)
      await expect(engine2.download('download-linked', '/remote/artifact.txt', destination)).resolves.toEqual({ bytes: 4 })
      expect(readFileSync(destination, 'utf8')).toBe('pong')
      expect(readFileSync(linked, 'utf8')).toBe('pong')
    } finally {
      engine2.dispose()
    }
  })

  it('reports what SFTP uploaded if the local file became empty before it was opened', async () => {
    const source = join(dir, 'empty-upload.txt')
    writeFileSync(source, 'previous contents', 'utf8')
    const wrapper = new FakeSftp({ statMode: 'file' })
    wrapper.onStat = () => { writeFileSync(source, '') }
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'empty-upload', client)
      await expect(engine2.upload('empty-upload', source, '/remote/empty.txt', false)).resolves.toEqual({ bytes: 0, files: 1 })
    } finally {
      engine2.dispose()
    }
  })

  it('ends every SFTP channel exactly once after repeated upload, download, and list calls', async () => {
    const wrappers: FakeSftp[] = []
    const statModes: Array<'missing' | 'file'> = ['missing', 'missing', 'file']
    let opened = 0
    const client = {
      sftp(cb: (error: Error | undefined, sftp: unknown) => void): void {
        const wrapper = new FakeSftp({ statMode: statModes[Math.min(opened, statModes.length - 1)] })
        opened += 1
        wrappers.push(wrapper)
        cb(undefined, wrapper)
      },
    } as unknown as Client
    const engine2 = new SshEngine(store, { idleTimeoutMs: 60_000, connectTimeoutMs: 5_000, defaultExecTimeoutMs: 5_000 })
    const local = join(dir, 'sftp-release-src.txt')
    const localOut = join(dir, 'sftp-release-out.txt')
    writeFileSync(local, 'ping', 'utf8')
    writeFileSync(localOut, 'pong', 'utf8')
    try {
      seedPooledSftp(engine2, 'sftp-release', client)
      await engine2.upload('sftp-release', local, '/remote/one.txt', false)
      await engine2.upload('sftp-release', local, '/remote/two.txt', false)
      await engine2.download('sftp-release', '/remote/one.txt', localOut)
      await engine2.ls('sftp-release', '/remote')

      expect(wrappers).toHaveLength(4)
      expect(wrappers[0]?.writeOpens).toBe(1)
      expect(wrappers[1]?.writeOpens).toBe(1)
      expect(wrappers[2]?.readOpens).toBe(1)
      expect(wrappers[3]?.readdirCalls).toBe(1)
      for (const wrapper of wrappers) {
        expect(wrapper.endCalls).toBe(1)
        // A late peer close after release must not end the channel twice.
        wrapper.emitClose()
        expect(wrapper.endCalls).toBe(1)
      }
    } finally {
      engine2.dispose()
    }
  })

  it('ends the SFTP channel when an upload or list fails', async () => {
    const wrappers: FakeSftp[] = []
    let opened = 0
    const client = {
      sftp(cb: (error: Error | undefined, sftp: unknown) => void): void {
        const wrapper = opened === 0
          ? new FakeSftp({ statMode: 'missing', writeError: new Error('remote write failed') })
          : new FakeSftp({ readdirError: new Error('readdir failed') })
        opened += 1
        wrappers.push(wrapper)
        cb(undefined, wrapper)
      },
    } as unknown as Client
    const engine2 = new SshEngine(store, { idleTimeoutMs: 60_000, connectTimeoutMs: 5_000, defaultExecTimeoutMs: 5_000 })
    const local = join(dir, 'sftp-release-error-src.txt')
    writeFileSync(local, 'ping', 'utf8')
    try {
      seedPooledSftp(engine2, 'sftp-release-error', client)
      await expect(engine2.upload('sftp-release-error', local, '/remote/bad.txt', false)).rejects.toThrow(/remote write failed/)
      await expect(engine2.ls('sftp-release-error', '/remote')).rejects.toThrow(/readdir failed/)

      expect(wrappers).toHaveLength(2)
      expect(wrappers[0]?.endCalls).toBe(1)
      expect(wrappers[1]?.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })

  it.each(['before', 'after'])('ends the channel once if it closes %s the upload acknowledgement', async when => {
    const wrapper = new FakeSftp({ statMode: 'missing' })
    wrapper.onFileClose = finish => {
      if (when === 'before') wrapper.emitClose()
      finish()
      if (when === 'after') wrapper.emitClose()
    }
    const client = {
      sftp(cb: (error: Error | undefined, sftp: unknown) => void): void {
        cb(undefined, wrapper)
      },
    } as unknown as Client
    const engine2 = new SshEngine(store, { idleTimeoutMs: 60_000, connectTimeoutMs: 5_000, defaultExecTimeoutMs: 5_000 })
    const local = join(dir, 'sftp-release-selfclose-src.txt')
    writeFileSync(local, 'ping', 'utf8')
    try {
      seedPooledSftp(engine2, 'sftp-release-selfclose', client)
      const outcome = engine2.upload('sftp-release-selfclose', local, '/remote/ok.txt', false)
      if (when === 'before') await expect(outcome).rejects.toThrow(/SFTP channel closed/u)
      else await expect(outcome).resolves.toEqual({ bytes: 4, files: 1 })
      expect(wrapper.endCalls).toBe(1)
      expect(wrapper.listenerCount('error')).toBe(0)
    } finally {
      engine2.dispose()
    }
  })

  it('returns the channel error when a directory listing never calls back', async () => {
    const wrapper = new FakeSftp()
    wrapper.onReaddir = () => wrapper.emit('error', new Error('directory channel failed'))
    const client = { sftp: (callback: (error: undefined, channel: FakeSftp) => void) => callback(undefined, wrapper) } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'sftp-list-channel-error', client)
      await expect(engine2.ls('sftp-list-channel-error', '/')).rejects.toThrow('directory channel failed')
      expect(wrapper.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })

  it('skips the remote request if the subsystem closes in the open callback', async () => {
    const wrapper = new FakeSftp()
    const client = {
      sftp(callback: (error: undefined, channel: FakeSftp) => void) {
        callback(undefined, wrapper)
        wrapper.emitClose()
      },
    } as unknown as Client
    const engine2 = new SshEngine(store)
    try {
      seedPooledSftp(engine2, 'sftp-closed-on-open', client)
      await expect(engine2.ls('sftp-closed-on-open', '/')).rejects.toThrow(/SFTP channel closed/u)
      expect(wrapper.readdirCalls).toBe(0)
      expect(wrapper.endCalls).toBe(1)
    } finally {
      engine2.dispose()
    }
  })
})

describe('cluster filters', () => {
  it('matches hosts carrying ALL requested tags', async () => {
    addHost('tag-web', { tags: ['web'] })
    addHost('tag-both', { tags: ['web', 'staging'] })
    addHost('tag-staging', { tags: ['staging'] })
    const results = await engine.cluster({ command: 'true', tags: ['web', 'staging'] })
    expect(results.map(r => r.alias)).toEqual(['tag-both'])
  })

  it('rejects invalid maxWorkers', async () => {
    await expect(engine.cluster({ command: 'true', maxWorkers: 0 })).rejects.toThrow(/maxWorkers/)
    await expect(engine.cluster({ command: 'true', maxWorkers: -2 })).rejects.toThrow(/maxWorkers/)
  })
})

describe('tunnel safety', () => {
  it('rejects out-of-range ports', async () => {
    addHost('tun-port')
    await expect(engine.startTunnel('tun-port', { remotePort: 0 })).rejects.toThrow(/remotePort/)
    await expect(engine.startTunnel('tun-port', { remotePort: 70_000 })).rejects.toThrow(/remotePort/)
    await expect(engine.startTunnel('tun-port', { remotePort: 22, localPort: 0 })).rejects.toThrow(/localPort/)
  })

  it('rolls back the connection when the local port is taken', async () => {
    addHost('tun-conflict')
    const blocker = createServer(() => undefined)
    await new Promise<void>((resolve) => { blocker.listen(0, '127.0.0.1', resolve) })
    const takenPort = (blocker.address() as AddressInfo).port
    await expect(
      engine.startTunnel('tun-conflict', { remotePort: server.echoPort, localPort: takenPort }),
    ).rejects.toThrow()
    expect(engine.listTunnels()).toHaveLength(0)
    // The failed tunnel must not pin a leaked connection: exec still works.
    const result = await engine.exec('tun-conflict', 'true')
    expect(result.success).toBe(true)
    await new Promise<void>((resolve) => { blocker.close(() => resolve()) })
  })

  it('stops tunnels scoped by alias', async () => {
    addHost('tun-a')
    addHost('tun-b')
    const a = await engine.startTunnel('tun-a', { remotePort: server.echoPort })
    const b = await engine.startTunnel('tun-b', { remotePort: server.echoPort })
    const stopped = engine.stopAllTunnels('tun-a')
    expect(stopped).toBe(1)
    expect(engine.listTunnels().map(t => t.id)).toEqual([b.id])
    expect(engine.stopTunnel(b.id)).toBe(true)
    expect(engine.listTunnels()).toHaveLength(0)
  })
})

describe('shell isolation', () => {
  it('shell sessions use their own connection and never disturb pooled execs', async () => {
    addHost('shell-iso')
    await engine.exec('shell-iso', 'true')
    const before = server.connectCount
    const session = await engine.openShell('shell-iso', { cols: 80, rows: 24 })
    // Opening the shell must not reuse the pooled connection.
    expect(server.connectCount).toBe(before + 1)
    session.close()
    await new Promise(resolve => setTimeout(resolve, 300))
    const result = await engine.exec('shell-iso', 'echo hello')
    expect(result.success).toBe(true)
    expect(result.stdout).toContain('hello')
    // The exec reused the ORIGINAL pooled connection (no new connect).
    expect(server.connectCount).toBe(before + 1)
  })
})

describe('sweep safety', () => {
  it('does not sweep an in-flight exec past the idle timeout', async () => {
    addHost('sweep-exec')
    const engine2 = new SshEngine(store, { idleTimeoutMs: 300, defaultExecTimeoutMs: 2_000 })
    try {
      let resolved = false
      const pending = engine2.exec('sweep-exec', 'hang', 1_500).then(result => {
        resolved = true
        return result
      })
      await new Promise(resolve => setTimeout(resolve, 800))
      // Still running well past the idle timeout: the sweep must not kill it.
      expect(resolved).toBe(false)
      const result = await pending
      expect(result.timedOut).toBe(true)
    } finally {
      engine2.dispose()
    }
  })
})

describe('upload path rules', () => {
  it('rejects relative remote paths', async () => {
    addHost('rel-path')
    await expect(
      engine.upload('rel-path', join(process.cwd(), 'package.json'), 'relative/dir/file.txt', false),
    ).rejects.toThrow(/absolute/)
  })
})

describe('probe', () => {
  it('reports a working connection', async () => {
    addHost('probe-host')
    const result = await engine.test('probe-host')
    expect(result.ok).toBe(true)
    expect(result.latencyMs).toBeGreaterThan(0)
  })

  it('reports failures', async () => {
    addHost('probe-bad', { auth: { kind: 'password', password: 'nope' } })
    const result = await engine.test('probe-bad')
    expect(result.ok).toBe(false)
    expect(result.error).toBeDefined()
  })
})
