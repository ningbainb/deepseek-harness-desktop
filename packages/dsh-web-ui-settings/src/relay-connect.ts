import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { RELAY_HOME_URL, type RelayConnection } from './relay-protocol.ts'

export interface RelayConnectionOptions {
  codeOf?: (error: unknown) => string | undefined
  onError?: (code: string | undefined, error: unknown) => void
}

function safeErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(value) ? value : undefined
}

function failurePageMessage(code: string | undefined): string {
  switch (code) {
    case 'offline-mode':
      return '隐私护盾当前处于严格离线模式，已拦截中转站连接。请关闭严格离线模式或放行中转域名后重试。 / Privacy Shield strict offline mode blocked the relay connection. Disable strict offline mode or allow the relay host and retry.'
    case 'relay-unreachable':
    case 'relay-server':
    case 'relay-http':
    case 'relay-malformed-response':
    case 'relay-response-too-large':
      return '本机软件暂时无法访问中转站接口（请检查代理设置或开启 TUN 模式后重试，或使用手动接入）。 / Desktop could not reach the relay API. Check proxy settings or retry with an API Key.'
    case 'relay-auth':
      return '中转站拒绝了所选 Key，请重新选择或新建 Key 后重试。 / The relay rejected this Key. Select or create another Key and retry.'
    case 'relay-account-quota':
      return '中转站账户额度不足，请检查钱包余额。 / Insufficient account credit. Check your wallet balance.'
    case 'relay-key-quota':
      return '所选 Key 额度不足，请检查其限额。 / Check the spending limit for the selected Key.'
    case 'relay-permission':
      return '中转站拒绝访问，请检查所选 Key 的模型权限。 / Check model permissions for the selected Key.'
    case 'relay-rate-limit':
      return '中转站暂时限流，请稍后返回软件重试。 / The relay is temporarily rate-limiting requests. Retry in Desktop shortly.'
    case 'no-models':
      return '该 Key 当前没有可用模型，请检查令牌分组和模型权限后重试。 / No usable models were returned for this Key. Check token permissions and retry.'
    case 'credential-save-failed':
    case 'credential-unavailable':
    case 'credential-rollback-failed':
      return '本机凭据写入失败，请检查软件数据目录权限后重试。 / Local credential storage failed. Check Desktop permissions and retry.'
    case 'settings-save-failed':
    case 'default-save-failed':
      return '本机模型配置写入失败，请重启软件后重试。 / Local model settings could not be saved. Restart Desktop and retry.'
    case 'busy':
      return '软件正在执行另一项配置，请稍后返回重试。 / Desktop is busy with another configuration. Retry shortly.'
    default:
      return '连接未完成，请返回软件重试或手动接入。 / Connection failed. Retry in Desktop or use an API Key.'
  }
}

/** Short-lived, single-use browser handoff. Secrets travel only in the POST body. */
export class RelayConnectionController {
  private server?: Server
  private starting?: Promise<RelayConnection>
  private timer?: ReturnType<typeof setTimeout>
  private state = ''
  private current: RelayConnection = { phase: 'idle' }
  constructor(
    private readonly configure: (key: unknown) => Promise<unknown>,
    private readonly lifetimeMs = 300_000,
    private readonly options?: RelayConnectionOptions,
  ) {}

  status(): RelayConnection { return { ...this.current } }

  async start(): Promise<RelayConnection> {
    if (this.starting) return this.starting
    if (this.current.phase === 'pending' || this.current.phase === 'connecting') return this.status()
    this.starting = this.listen()
    try { return await this.starting }
    finally { this.starting = undefined }
  }

  private async listen(): Promise<RelayConnection> {
    this.dispose()
    this.state = randomBytes(32).toString('hex')
    this.current = { phase: 'starting' }
    const server = createServer((request, response) => { void this.complete(request, response).catch(() => {
      if (!response.writableEnded) this.respond(response, 500, '连接未完成，请返回软件重试。 / Connection failed. Return to Desktop and retry.')
    }) })
    server.requestTimeout = 15_000
    server.headersTimeout = 10_000
    this.server = server
    try {
      await new Promise<void>((resolve, reject) => {
        const settled = () => {
          server.off('error', reject)
          server.off('close', settled)
          resolve()
        }
        server.once('error', reject)
        server.once('close', settled)
        server.listen(0, '127.0.0.1', settled)
      })
      if (this.server !== server) return this.status()
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('listener-unavailable')
      const url = new URL('/dsh-desktop-connect.html', RELAY_HOME_URL)
      url.hash = new URLSearchParams({ port: String(address.port), state: this.state }).toString()
      this.current = { phase: 'pending', url: url.href, expiresAt: Date.now() + this.lifetimeMs }
      this.timer = setTimeout(() => {
        if (this.current.phase !== 'pending') return
        this.current = { phase: 'expired' }
        this.close()
      }, this.lifetimeMs)
      this.timer.unref()
      server.unref()
      return this.status()
    } catch {
      this.current = { phase: 'failed' }
      this.close()
      return this.status()
    }
  }

  cancel(): RelayConnection {
    // Once an authorized write has started it must settle before another action.
    if (this.current.phase === 'connecting' || this.current.phase === 'starting' || this.current.phase === 'connected') return this.status()
    this.current = { phase: 'cancelled' }
    this.close()
    return this.status()
  }

  private close(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.state = ''
    this.server?.close()
    this.server?.closeIdleConnections()
    this.server = undefined
  }
  dispose(): void { this.close(); this.current = { phase: 'idle' } }

  private respond(response: ServerResponse, status: number, text: string): void {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', connection: 'close' })
    const returnHint = status === 200 || status === 400 ? '<p>可以关闭此标签页，切回刚才打开的 DSH 窗口继续。 / You can close this tab and switch back to the DSH window you started from.</p>' : ''
    response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DeepSeek Harness Desktop</title><h1>' + text + '</h1>' + returnHint)
  }

  private async complete(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const address = this.server?.address()
    const host = address && typeof address !== 'string' ? '127.0.0.1:' + address.port : ''
    if (request.method !== 'POST' || request.url !== '/complete' || request.headers.host !== host || request.headers.origin !== new URL(RELAY_HOME_URL).origin || request.socket.remoteAddress !== '127.0.0.1' || request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      this.respond(response, 403, '无效的连接请求 / Invalid connection request'); return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const part of request) {
      const chunk = Buffer.from(part)
      size += chunk.length
      if (size > 16_384) { this.respond(response, 413, '请求过大 / Request too large'); return }
      chunks.push(chunk)
    }
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
    const state = body.get('state') ?? ''
    if (this.current.phase !== 'pending' || Date.now() >= (this.current.expiresAt ?? 0) || body.getAll('state').length !== 1 || body.getAll('apiKey').length !== 1 || !/^[a-f0-9]{64}$/.test(state) || !this.state || !timingSafeEqual(Buffer.from(state), Buffer.from(this.state))) {
      this.respond(response, 403, '连接已失效，请从软件重新发起 / Connection expired. Start again in Desktop.'); return
    }
    this.current = { phase: 'connecting' }
    this.state = ''
    clearTimeout(this.timer)
    try {
      await this.configure(body.get('apiKey'))
      this.current = { phase: 'connected', returnReceipt: createHash('sha256').update(state).digest('hex') }
      this.respond(response, 200, '已连接，请返回桌面软件选择模型。首次调用前请确认账户余额。 / Connected. Return to Desktop to choose a model. Check your balance before your first request.')
    } catch (error) {
      const code = safeErrorCode(this.options?.codeOf?.(error))
      try { this.options?.onError?.(code, error) } catch {}
      this.current = code ? { phase: 'failed', errorCode: code } : { phase: 'failed' }
      this.respond(response, 400, failurePageMessage(code))
    } finally { this.close() }
  }
}
