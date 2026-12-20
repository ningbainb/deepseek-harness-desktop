/**
 * Connection pool: per-alias persistent ssh2 connections with multi-hop jump
 * support, the acquire / dispose / sweep lifecycle, and the pooled exec path.
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { StringDecoder } from 'node:string_decoder'
import type { Client, ConnectConfig } from 'ssh2'
import type { ConfirmedHostKey, ExecResult, SshHostEntry } from '../protocol.ts'
import { expandHome, type HostStore } from '../store.ts'
import { verifyKnownHost } from './known-hosts.ts'

const require = createRequire(import.meta.url)

/** Default engine knobs. */
export interface EngineOptions {
  /** Connections idle longer than this are closed (ms). */
  idleTimeoutMs?: number
  /** SSH handshake timeout (ms). */
  connectTimeoutMs?: number
  /** Keepalive ping interval (ms). */
  keepaliveIntervalMs?: number
  /** Cap on captured stdout/stderr bytes per exec (ms). */
  maxOutputBytes?: number
  /** Default exec timeout (ms). */
  defaultExecTimeoutMs?: number
  /** Default cluster concurrency. */
  defaultMaxWorkers?: number
  /** Number of file ranges SFTP can transfer in parallel on one channel. */
  sftpConcurrency?: number
}

/** Default engine knobs (applied when an option is omitted). */
export const DEFAULTS: Required<EngineOptions> = {
  idleTimeoutMs: 30 * 60_000,
  connectTimeoutMs: 15_000,
  keepaliveIntervalMs: 15_000,
  maxOutputBytes: 2 * 1024 * 1024,
  defaultExecTimeoutMs: 60_000,
  defaultMaxWorkers: 8,
  sftpConcurrency: 8,
}

/** One pooled connection record. */
export interface PoolRecord {
  client: Client
  /** Jump-chain clients kept alive under the target. */
  hops: Client[]
  idleAt: number
  /** Pinned connections (tunnels) are never swept. */
  pinned: boolean
  broken: boolean
  /** Operations currently running on this connection (sweep guard). */
  inFlight: number
  isCurrent?: () => boolean
}

/**
 * The slice of the engine the pool and exec paths need. The host class
 * (engine.ts facade) satisfies this structurally.
 */
export interface PoolEngine {
  readonly store: HostStore
  readonly opts: Required<EngineOptions>
  readonly pool: Map<string, PoolRecord>
  readonly acquireQueue: Map<string, Promise<PoolRecord>>
}

/** Build the ssh2 connect config for one entry (key read from disk). */
export function buildConnectConfig(entry: SshHostEntry, sock?: ConnectConfig['sock']): ConnectConfig {
  const config: ConnectConfig = {
    host: entry.host,
    port: entry.port,
    username: entry.user,
    readyTimeout: 15_000,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
  }
  if (sock !== undefined) config.sock = sock
  if (entry.auth.kind === 'password') {
    config.password = entry.auth.password
    config.tryKeyboard = true
  } else {
    const keyPath = entry.auth.keyPath === undefined ? undefined : expandHome(entry.auth.keyPath)
    if (keyPath === undefined || !existsSync(keyPath)) {
      throw new Error('private key not found: ' + (entry.auth.keyPath ?? '(unset)'))
    }
    config.privateKey = readFileSync(keyPath, 'utf8')
    if (entry.auth.passphrase !== undefined && entry.auth.passphrase !== '') {
      config.passphrase = entry.auth.passphrase
    }
  }
  return config
}

export function installKeyboardInteractiveFallback(client: Client, password: string | undefined): void {
  let keyboardAttempts = 0
  client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
    if (prompts.length === 0) {
      finish([])
      return
    }
    if (password === undefined || keyboardAttempts >= 1) {
      finish([])
      return
    }
    keyboardAttempts += 1
    finish(prompts.map(() => password))
  })
}

/** Connect one ssh2 client and retain an error sink after the handshake. */
function connectClient(config: ConnectConfig, entry: SshHostEntry, store: HostStore, confirmation?: ConfirmedHostKey): Promise<Client> {
  return new Promise((resolve, reject) => {
    // The driver is CommonJS. Its module cache shares successful loads across
    // handshakes and allows another attempt if a previous load failed.
    const { Client } = require('ssh2') as typeof import('ssh2')
    const client = new Client()
    let settled = false
    let verificationError: Error | undefined
    config.hostVerifier = (key: Buffer) => {
      try {
        verifyKnownHost(store.knownHostsPath, store.pinDirectory, entry.host, entry.port, key, confirmation)
        return true
      } catch (cause) {
        verificationError = cause instanceof Error ? cause : new Error(String(cause))
        return false
      }
    }
    installKeyboardInteractiveFallback(client, config.password)
    client.once('ready', () => {
      if (settled) return
      settled = true
      resolve(client)
    })
    client.on('error', (error) => {
      if (settled) return
      settled = true
      reject(verificationError ?? (error instanceof Error ? error : new Error(String(error))))
    })
    client.once('close', () => {
      if (settled) return
      settled = true
      reject(new Error('SSH connection closed before handshake completed'))
    })
    try {
      client.connect(config)
    } catch (error) {
      if (!settled) {
        settled = true
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
  })
}

/** Cap captured output at the configured byte budget (marks truncation). */
export function appendOutput(target: { text: string; truncated: boolean }, chunk: Buffer | string, maxBytes: number): void {
  if (target.truncated) return
  const textChunk = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
  const currentBytes = Buffer.byteLength(target.text, 'utf8')
  const chunkBytes = Buffer.byteLength(textChunk, 'utf8')
  if (currentBytes + chunkBytes > maxBytes) {
    const budget = Math.max(0, maxBytes - currentBytes)
    let cut = Buffer.from(textChunk, 'utf8').subarray(0, budget).toString('utf8')
    // Drop a trailing replacement char caused by slicing a multibyte sequence.
    if (cut.endsWith('\uFFFD') && !textChunk.startsWith(cut)) {
      cut = cut.slice(0, -1)
    }
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
    target.text += cut + '…[output truncated]'
    target.truncated = true
    return
  }
  target.text += textChunk
}

/**
 * Build one full jump chain for an entry: hop clients connected through in
 * order, each forwarding a stream to the next destination, ending with the
 * target client. Shared by the pool and standalone shell sessions.
 */
export async function connectChain(engine: PoolEngine, entry: SshHostEntry, confirmation?: ConfirmedHostKey): Promise<{ client: Client; hops: Client[]; isCurrent: () => boolean }> {
  const hops: Client[] = []
  let sock: ConnectConfig['sock']
  const chain = entry.proxyJump
  const revisions = [entry.alias, ...chain].map(alias => ({ alias, revision: engine.store.hostRevision(alias) }))
  const isCurrent = () => revisions.every(({ alias, revision }) => engine.store.hostRevision(alias) === revision)
  try {
    for (let index = 0; index < chain.length; index += 1) {
      const hopAlias = chain[index]
      const hop = engine.store.find(hopAlias)
      if (hop === undefined) throw new Error('proxyJump alias \'' + hopAlias + '\' not found — create it first')
      const hopClient = await connectClient(buildConnectConfig(hop, sock), hop, engine.store, confirmation)
      hops.push(hopClient)
      const next = index + 1 < chain.length ? engine.store.find(chain[index + 1]) : entry
      if (!next) throw new Error('proxyJump alias not found')
      sock = await new Promise<ConnectConfig['sock']>((resolve, reject) => {
        hopClient.forwardOut('127.0.0.1', 0, next.host, next.port, (error, stream) => {
          if (error !== undefined) reject(error)
          else resolve(stream)
        })
      })
    }
    const client = await connectClient(buildConnectConfig(entry, sock), entry, engine.store, confirmation)
    if (!isCurrent()) {
      client.end()
      throw new Error('SSH configuration changed during connection')
    }
    return { client, hops, isCurrent }
  } catch (error) {
    for (const client of hops) client.end()
    throw error
  }
}

/** Connect (or reuse) the pooled chain for one alias; pins nothing. */
export async function acquire(engine: PoolEngine, alias: string): Promise<PoolRecord> {
  const pending = engine.acquireQueue.get(alias)
  if (pending !== undefined) return pending
  const task = doAcquire(engine, alias)
  engine.acquireQueue.set(alias, task)
  try {
    return await task
  } finally {
    if (engine.acquireQueue.get(alias) === task) engine.acquireQueue.delete(alias)
  }
}

async function doAcquire(engine: PoolEngine, alias: string): Promise<PoolRecord> {
  // Reuse the healthy pooled record: replacing it would orphan a live
  // connection (and its keepalive) outside the pool map where no sweep or
  // dispose can ever reach it again.
  const existing = engine.pool.get(alias)
  if (existing !== undefined) {
    if (!existing.broken && existing.isCurrent?.() !== false) return existing
    disposeRecord(engine, alias, existing)
  }
  const entry = engine.store.find(alias)
  if (entry === undefined) throw new Error('alias \'' + alias + '\' not found — add it first')
  const { client, hops, isCurrent } = await connectChain(engine, entry)
  const record: PoolRecord = { client, hops, isCurrent, idleAt: Date.now(), pinned: false, broken: false, inFlight: 0 }
  const markBroken = (): void => { record.broken = true }
  for (const connection of [client, ...hops]) {
    connection.on('error', markBroken)
    connection.on('close', markBroken)
  }
  engine.pool.set(alias, record)
  return record
}

/**
 * Tear down one alias's record. When `record` is given and no longer the
 * pooled record for the alias (a concurrent acquire replaced it), nothing
 * is torn down — the connection belongs to someone else now.
 */
export function disposeRecord(engine: PoolEngine, alias: string, record?: PoolRecord): void {
  const current = engine.pool.get(alias)
  if (record !== undefined && current !== record) return
  if (current === undefined) return
  engine.pool.delete(alias)
  try { current.client.end() } catch { /* already closed */ }
  for (const hop of current.hops) {
    try { hop.end() } catch { /* already closed */ }
  }
}

/** Close connections idle beyond the threshold (skips pinned and in-flight). */
export function sweepPool(engine: PoolEngine): void {
  const cutoff = Date.now() - engine.opts.idleTimeoutMs
  for (const [alias, record] of engine.pool) {
    if (!record.pinned && record.inFlight === 0 && record.idleAt < cutoff) {
      disposeRecord(engine, alias, record)
    }
  }
}

/**
 * Run `fn` with a live client for `alias`, reconnecting (up to the
 * attempt budget) when the connection broke mid-flight.
 */
export async function withClient<T>(engine: PoolEngine, alias: string, fn: (client: Client) => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const record = await acquire(engine, alias)
    record.idleAt = Date.now()
    record.inFlight += 1
    try {
      const result = await fn(record.client)
      record.idleAt = Date.now()
      return result
    } catch (error) {
      lastError = error
      // Retry only a connection-level failure (the record was marked broken
      // by its error/close listener); an application error from `fn` must
      // surface immediately so non-idempotent operations never run twice.
      if (!record.broken || attempt >= attempts) throw error
      // Tear the dead record down so the next attempt reconnects instead of
      // reusing the broken client.
      disposeRecord(engine, alias, record)
    } finally {
      record.inFlight -= 1
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Run one command on `alias` (reusing the pooled connection). */
export async function execCommand(engine: PoolEngine, alias: string, command: string, timeoutMs?: number): Promise<ExecResult> {
  const started = Date.now()
  const budget = timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : engine.opts.defaultExecTimeoutMs
  return withClient(engine, alias, async (client) => {
    return await new Promise<ExecResult>((resolve, reject) => {
      client.exec(command, (error, stream) => {
        if (error !== undefined) {
          reject(error)
          return
        }
        const stdout = { text: '', truncated: false }
        const stderr = { text: '', truncated: false }
        const stdoutDecoder = new StringDecoder('utf8')
        const stderrDecoder = new StringDecoder('utf8')
        let timedOut = false
        let settled = false
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({
            success: false,
            exitCode: null,
            timedOut,
            stdout: stdout.text,
            stderr: stderr.text,
            durationMs: Date.now() - started,
            error: timedOut ? 'command timed out after ' + budget + ' ms' : undefined,
          })
        }
        const timer = setTimeout(() => {
          timedOut = true
          try { stream.signal('KILL') } catch { /* channel gone */ }
          try { stream.close() } catch { /* channel gone */ }
          // Hard deadline: settle now even if the peer never acks the
          // channel close (the stream 'close' handler is then a no-op).
          finish()
        }, budget)
        stream.on('data', (chunk: Buffer) => {
          const decoded = stdoutDecoder.write(chunk)
          if (decoded.length > 0) appendOutput(stdout, decoded, engine.opts.maxOutputBytes)
        })
        stream.stderr.on('data', (chunk: Buffer) => {
          const decoded = stderrDecoder.write(chunk)
          if (decoded.length > 0) appendOutput(stderr, decoded, engine.opts.maxOutputBytes)
        })
        stream.on('close', (code: number | null) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          const stdoutTail = stdoutDecoder.end()
          const stderrTail = stderrDecoder.end()
          if (stdoutTail.length > 0) appendOutput(stdout, stdoutTail, engine.opts.maxOutputBytes)
          if (stderrTail.length > 0) appendOutput(stderr, stderrTail, engine.opts.maxOutputBytes)
          resolve({
            success: code === 0 && !timedOut,
            exitCode: code,
            timedOut,
            stdout: stdout.text,
            stderr: stderr.text,
            durationMs: Date.now() - started,
          })
        })
        stream.on('error', (streamError: Error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(streamError)
        })
      })
    })
  })
}
