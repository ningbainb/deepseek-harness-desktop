/**
 * Browser-side API client for the /api/dsh-ssh route family. The only data
 * access path the panel components use — plain fetch/WebSocket, same origin.
 */

import {
  parseTransferStreamLine,
  SSH_API,
  sshDownloadFilename,
  type ClusterResult,
  type ConfirmedHostKey,
  type ExecResult,
  type HostPayload,
  type ImportResult,
  type LegacyHostImportResult,
  type RemoteDirEntry,
  type SshHostSummary,
  type TerminalClientFrame,
  type TerminalServerFrame,
  type TestResult,
  type TransferProgress,
  type TunnelInfo,
} from '../protocol.ts'

/** Minimal File System Access API surface (not in all lib.dom versions). */
interface DownloadWritable {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  abort?(): Promise<void>
}

interface DownloadFileHandle {
  createWritable(): Promise<DownloadWritable>
}

interface WindowWithFileSystemAccess {
  showSaveFilePicker?: (options: { suggestedName?: string }) => Promise<DownloadFileHandle>
}

/** Error carrying the route's JSON error message. */
export class SshApiError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SshApiError'
  }
}

export class SshDownloadCancelled extends DOMException {
  constructor() { super('Save dialog cancelled', 'AbortError') }
}

/** Parse a JSON response or throw an SshApiError. */
async function readJson<T>(response: Response): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new SshApiError(`HTTP ${response.status}: invalid JSON response`)
  }
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `HTTP ${response.status}`
    throw new SshApiError(message)
  }
  return body as T
}

async function withTransferReader<T>(body: ReadableStream<Uint8Array>, read: (reader: ReadableStreamDefaultReader<Uint8Array>) => Promise<T>): Promise<T> {
  const reader = body.getReader()
  try { return await read(reader) } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function reportTransferProgress(observer: ((progress: TransferProgress) => void) | undefined, progress: TransferProgress): void {
  if (!observer) return
  try { void Promise.resolve(observer(progress)).catch(() => {}) } catch { /* Transfer outcome belongs to the transport. */ }
}

function declaredDownloadLength(response: Response): number | undefined {
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase()
  const length = response.headers.get('content-length')
  if ((encoding && encoding !== 'identity') || length === null || !/^\d+$/u.test(length)) return undefined
  const total = Number(length)
  return Number.isSafeInteger(total) ? total : undefined
}

/** Query-string helper. */
function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : '?' + text
}

/** One open terminal connection (WebSocket JSON frames). */
export interface TerminalConnection {
  /** Fired on the ready frame (shell is up). */
  onReady: (() => void) | undefined
  /** Fired on every output frame. */
  onOutput: ((data: string) => void) | undefined
  /** Fired on the exit frame (or transport error). */
  onExit: ((code: number | null, error?: string) => void) | undefined
  /** Send raw input to the remote shell. */
  send(data: string): void
  /** Resize the remote PTY. */
  resize(cols: number, rows: number): void
  /** Close the socket and the remote session. */
  close(): void
}

/** The browser half's only data entry point. */
export class SshApi {
  // -------------------------------------------------------------- hosts
  async listHosts(queryText?: string): Promise<SshHostSummary[]> {
    const response = await fetch(SSH_API.hosts + query({ query: queryText }))
    const body = await readJson<{ hosts: SshHostSummary[] }>(response)
    return body.hosts
  }

  async createHost(payload: HostPayload): Promise<SshHostSummary> {
    const response = await fetch(SSH_API.hosts, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const body = await readJson<{ host: SshHostSummary }>(response)
    return body.host
  }

  async updateHost(alias: string, patch: HostPayload): Promise<SshHostSummary> {
    const response = await fetch(SSH_API.hosts + query({ alias }), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const body = await readJson<{ host: SshHostSummary }>(response)
    return body.host
  }

  async deleteHost(alias: string): Promise<void> {
    const response = await fetch(SSH_API.hosts + query({ alias }), { method: 'DELETE' })
    await readJson<{ ok: boolean }>(response)
  }

  async importSshConfig(): Promise<ImportResult> {
    const response = await fetch(SSH_API.importSshConfig, { method: 'POST' })
    const body = await readJson<{ result: ImportResult }>(response)
    return body.result
  }

  async importLegacyHosts(): Promise<LegacyHostImportResult> {
    const response = await fetch(SSH_API.importLegacyHosts, {
      method: 'POST', headers: { 'x-dsh-ssh-legacy-import': '1' },
    })
    const body = await readJson<{ result: LegacyHostImportResult }>(response)
    return body.result
  }

  // ---------------------------------------------------------------- ops
  async testHost(alias: string, confirmHostKey?: ConfirmedHostKey): Promise<TestResult> {
    const response = await fetch(SSH_API.test, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ alias, confirmHostKey }),
    })
    const body = await readJson<{ result: TestResult }>(response)
    return body.result
  }

  async exec(alias: string, command: string, timeoutMs?: number): Promise<ExecResult> {
    const response = await fetch(SSH_API.exec, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ alias, command, timeoutMs }),
    })
    const body = await readJson<{ result: ExecResult }>(response)
    return body.result
  }

  async cluster(options: {
    command: string
    aliases?: string[]
    environment?: string
    tags?: string[]
    timeoutMs?: number
    maxWorkers?: number
  }): Promise<ClusterResult[]> {
    const response = await fetch(SSH_API.cluster, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(options),
    })
    const body = await readJson<{ results: ClusterResult[] }>(response)
    return body.results
  }

  // ----------------------------------------------------------------- ls
  async ls(alias: string, path: string): Promise<RemoteDirEntry[]> {
    const response = await fetch(SSH_API.ls + query({ alias, path }))
    const body = await readJson<{ entries: RemoteDirEntry[] }>(response)
    return body.entries
  }

  // ------------------------------------------------------------- tunnel
  async listTunnels(): Promise<TunnelInfo[]> {
    const response = await fetch(SSH_API.tunnel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'list' }),
    })
    const body = await readJson<{ tunnels: TunnelInfo[] }>(response)
    return body.tunnels
  }

  async startTunnel(options: { alias: string; remotePort: number; remoteHost?: string; localPort?: number }): Promise<TunnelInfo> {
    const response = await fetch(SSH_API.tunnel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'start', ...options }),
    })
    const body = await readJson<{ tunnel: TunnelInfo }>(response)
    return body.tunnel
  }

  async stopTunnel(tunnelId: string): Promise<boolean> {
    const response = await fetch(SSH_API.tunnel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'stop', tunnelId }),
    })
    const body = await readJson<{ ok: boolean }>(response)
    return body.ok
  }

  async stopAllTunnels(alias?: string): Promise<number> {
    const response = await fetch(SSH_API.tunnel, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'stop-all', alias }),
    })
    const body = await readJson<{ stopped: number }>(response)
    return body.stopped
  }

  // ------------------------------------------------------------ transfer
  /**
   * Upload one file (raw bytes) to a remote path. Progress arrives through
   * the NDJSON response stream; resolves when the result frame lands.
   */
  async uploadFile(
    file: File,
    alias: string,
    remotePath: string,
    onProgress?: (progress: TransferProgress) => void,
  ): Promise<{ transferredBytes: number }> {
    const response = await fetch(SSH_API.upload + query({ alias, remotePath }), {
      method: 'POST',
      body: file,
    })
    if (!response.ok || response.body === null) {
      throw new SshApiError(`upload failed: HTTP ${response.status}`)
    }
    return withTransferReader(response.body, async reader => {
      const decoder = new TextDecoder()
      let pending = ''
      const readLine = (line: string): { transferredBytes: number } | undefined => {
        const frame = parseTransferStreamLine(line)
        if (frame?.type === 'progress') reportTransferProgress(onProgress, frame.progress)
        if (frame?.type !== 'result') return undefined
        if (!frame.ok) throw new SshApiError(frame.error ?? 'upload failed')
        return { transferredBytes: frame.transferredBytes ?? 0 }
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          const result = readLine(pending + decoder.decode())
          if (result !== undefined) return result
          throw new SshApiError('upload ended without a result frame — the transfer did not complete')
        }
        const lines = (pending + decoder.decode(value, { stream: true })).split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) {
          const result = readLine(line)
          if (result !== undefined) return result
        }
      }
    })
  }

  /**
   * Download a remote file with client-side progress. Streams straight to
   * disk when the File System Access API is available (no full-file RAM
   * copy); otherwise falls back to an in-memory Blob.
   */
  async downloadFile(
    alias: string,
    remotePath: string,
    onProgress?: (progress: TransferProgress) => void,
  ): Promise<{ blob?: Blob; filename: string; streamed: boolean; bytes: number }> {
    const response = await fetch(SSH_API.download + query({ alias, remotePath }))
    if (!response.ok || response.body === null) {
      const text = await response.text().catch(() => '')
      throw new SshApiError(text !== '' && text.startsWith('{') ? text : `download failed: HTTP ${response.status}`)
    }
    const expectedBytes = declaredDownloadLength(response)
    const total = expectedBytes ?? 0
    const filename = sshDownloadFilename(response.headers.get('content-disposition') ?? '', remotePath)
    const picker = typeof window !== 'undefined'
      ? (window as WindowWithFileSystemAccess).showSaveFilePicker
      : undefined
    return withTransferReader(response.body, async reader => {
      let handle: DownloadFileHandle | undefined
      if (picker !== undefined) {
        try {
          handle = await picker.call(window, { suggestedName: filename })
        } catch (error) {
          if (error !== null && typeof error === 'object' && 'name' in error && error.name === 'AbortError') throw new SshDownloadCancelled()
        }
      }
      const writable = await handle?.createWritable()
      const chunks: Uint8Array<ArrayBuffer>[] = []
      let received = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          received += value.length
          if (expectedBytes !== undefined && received > expectedBytes) throw new SshApiError('download exceeded the advertised length')
          if (writable) await writable.write(value)
          else chunks.push(value as Uint8Array<ArrayBuffer>)
          reportTransferProgress(onProgress, {
            phase: 'transferring', file: remotePath, transferred: received, total,
            percent: total > 0 ? Math.round((received / total) * 1000) / 10 : 0,
          })
        }
        if (expectedBytes !== undefined && received !== expectedBytes) throw new SshApiError('download ended before the advertised length')
        await writable?.close()
      } catch (error) {
        try { await writable?.abort?.() } catch { /* Keep the original transfer error. */ }
        throw error
      }
      reportTransferProgress(onProgress, { phase: 'done', file: remotePath, transferred: received, total: received || total, percent: 100 })
      return { blob: writable ? undefined : new Blob(chunks), filename, streamed: writable !== undefined, bytes: received }
    })
  }

  // ------------------------------------------------------------ terminal
  /** Open a WebSocket terminal session. */
  openTerminal(alias: string, cols: number, rows: number): TerminalConnection {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const url = scheme + '://' + window.location.host + SSH_API.terminal + query({ alias, cols, rows })
    const socket = new WebSocket(url)
    const connection: TerminalConnection = {
      onReady: undefined,
      onOutput: undefined,
      onExit: undefined,
      send: (data) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'input', data } satisfies TerminalClientFrame))
        }
      },
      resize: (cols, rows) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'resize', cols, rows } satisfies TerminalClientFrame))
        }
      },
      close: () => {
        try { socket.close() } catch { /* already closed */ }
      },
    }
    socket.onmessage = (event: MessageEvent<string>) => {
      let frame: TerminalServerFrame
      try {
        frame = JSON.parse(event.data) as TerminalServerFrame
      } catch {
        return
      }
      if (frame.type === 'ready') connection.onReady?.()
      else if (frame.type === 'output') connection.onOutput?.(frame.data)
      else if (frame.type === 'exit') connection.onExit?.(frame.code, frame.error)
    }
    socket.onclose = () => { connection.onExit?.(null, 'connection closed') }
    socket.onerror = () => { connection.onExit?.(null, 'connection error') }
    return connection
  }
}
