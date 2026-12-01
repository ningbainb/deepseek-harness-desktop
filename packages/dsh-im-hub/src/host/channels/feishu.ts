import { createRequire } from 'node:module'
import type { WSClient } from '@larksuiteoapi/node-sdk'
import { StreamConnection } from './stream-connection.ts'
import type { ChannelStatusSnapshot, FeishuChannelConfig } from '../../core/settings.ts'
import type {
  ChannelAdapter,
  FetchLike,
  InboundMessage,
  OutboundReply,
  WebSocketFactory,
  WebSocketLike,
} from './../core/types.ts'

type FeishuHttpInstance = NonNullable<ConstructorParameters<typeof WSClient>[0]['httpInstance']>
type FeishuDiscoveryRequest = Parameters<FeishuHttpInstance['request']>[0]

const require = createRequire(import.meta.url)

function loadFeishuSdk(): typeof import('@larksuiteoapi/node-sdk') {
  const entry = require.resolve('@larksuiteoapi/node-sdk')
  const sdkRequire = createRequire(entry)
  const protobuf = sdkRequire('protobufjs/minimal') as { util: { Long: unknown }; configure(): void }
  const existingLong = protobuf.util.Long
  try {
    return require(entry)
  } finally {
    // The SDK sets a process-wide protobuf preference on load. Keep the host's
    // existing uint64 representation for other plugins using this dependency.
    if (protobuf.util.Long !== existingLong) {
      protobuf.util.Long = existingLong
      protobuf.configure()
    }
  }
}

export interface FeishuAdapterOptions {
  getConfig: () => FeishuChannelConfig
  onMessage: (message: InboundMessage) => Promise<void> | void
  onEvent?: (level: 'info' | 'warn' | 'error', message: string) => void
  fetchImpl?: FetchLike
  webSocketFactory?: WebSocketFactory
}

export function resolveFeishuBaseUrl(domain: FeishuChannelConfig['domain']): string {
  return domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
}

export function extractFeishuTextContent(rawContent: string | undefined): string {
  if (!rawContent) return ''
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>
    if (typeof parsed.text === 'string') return parsed.text.trim()
  } catch {
    // Plain text fallback when content is not wrapped in JSON.
  }
  return rawContent.trim()
}

export class FeishuAdapter implements ChannelAdapter {
  readonly id = 'feishu' as const

  private readonly getConfig: FeishuAdapterOptions['getConfig']
  private readonly onMessage: FeishuAdapterOptions['onMessage']
  private readonly onEvent?: FeishuAdapterOptions['onEvent']
  private readonly fetchImpl: FetchLike
  private readonly webSocketFactory?: WebSocketFactory
  private sdkClient?: WSClient

  private tokenCache: { token: string; expiresAt: number } | null = null
  private readonly stream = new StreamConnection()
  private readonly dedupIds = new Set<string>()
  private status: ChannelStatusSnapshot = {
    id: 'feishu',
    enabled: false,
    state: 'disabled',
    messageCount: 0,
  }

  constructor(options: FeishuAdapterOptions) {
    this.getConfig = options.getConfig
    this.onMessage = options.onMessage
    this.onEvent = options.onEvent
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.webSocketFactory = options.webSocketFactory
  }

  getStatus(): ChannelStatusSnapshot {
    return { ...this.status }
  }

  async start(): Promise<void> {
    const signal = this.stream.reset()
    this.closeSdkClient()
    this.tokenCache = null
    const cfg = this.getConfig()
    if (!cfg.enabled) {
      this.status = { id: 'feishu', enabled: false, state: 'disabled', messageCount: this.status.messageCount }
      return
    }
    if (!cfg.appId || !cfg.appSecret) {
      this.status = {
        id: 'feishu',
        enabled: true,
        state: 'error',
        lastError: 'missing appId or appSecret',
        messageCount: this.status.messageCount,
      }
      return
    }
    if (!this.webSocketFactory && !/^cli_[0-9a-f]{16}$/i.test(cfg.appId)) {
      this.status = { ...this.status, enabled: true, state: 'error', lastError: 'invalid feishu appId' }
      return
    }

    this.status = {
      id: 'feishu',
      enabled: true,
      state: 'connecting',
      detail: 'requesting ws endpoint',
      messageCount: this.status.messageCount,
    }

    try {
      if (!this.webSocketFactory) {
        await this.openSdkConnection(cfg, signal)
        return
      }
      const wsUrl = await this.requestWsEndpoint(cfg, signal)
      if (signal.aborted) return
      this.openWebSocket(this.webSocketFactory(wsUrl), signal)
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      this.status = {
        id: 'feishu',
        enabled: true,
        state: 'error',
        lastError: message,
        messageCount: this.status.messageCount,
      }
      this.onEvent?.('error', `feishu start failed: ${message}`)
      this.stream.retry(signal, () => this.start())
    }
  }

  async stop(): Promise<void> {
    this.stream.reset()
    this.closeSdkClient()
    this.tokenCache = null
    const cfg = this.getConfig()
    this.status = {
      id: 'feishu',
      enabled: cfg.enabled,
      state: cfg.enabled ? 'idle' : 'disabled',
      messageCount: this.status.messageCount,
    }
  }

  private closeSdkClient(): void {
    const client = this.sdkClient
    this.sdkClient = undefined
    client?.close({ force: true })
  }

  private markConnected(): void {
    this.status = {
      id: 'feishu', enabled: true, state: 'connected', detail: 'websocket connected',
      lastEventAt: Date.now(), messageCount: this.status.messageCount,
    }
    this.onEvent?.('info', 'feishu websocket connected')
  }

  private async openSdkConnection(cfg: FeishuChannelConfig, signal: AbortSignal): Promise<void> {
    const { EventDispatcher, LoggerLevel, WSClient } = loadFeishuSdk()
    const ignore = () => {}
    const logger = { error: ignore, warn: ignore, info: ignore, debug: ignore, trace: ignore }
    const client = new WSClient({
      appId: cfg.appId,
      appSecret: cfg.appSecret,
      domain: resolveFeishuBaseUrl(cfg.domain),
      logger,
      loggerLevel: LoggerLevel.error,
      handshakeTimeoutMs: 15_000,
      wsConfig: { pingTimeout: 15 },
      // WSClient only invokes request for endpoint discovery.
      httpInstance: {
        request: async <T, R = T>({ url, method, headers, data, timeout }: FeishuDiscoveryRequest): Promise<R> => {
          if (!url) throw new Error('missing Feishu discovery URL')
          const response = await this.fetchImpl(url, {
            method,
            headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify(data),
            signal: timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal,
          })
          if (!response.ok) throw new Error(`feishu ws endpoint HTTP ${response.status}`)
          return await response.json() as R
        },
      } as FeishuHttpInstance,
      onReady: () => { if (!signal.aborted) this.markConnected() },
      onReconnected: () => { if (!signal.aborted) this.markConnected() },
      onReconnecting: () => {
        if (!signal.aborted) this.status = { ...this.status, state: 'connecting', detail: 'reconnecting' }
      },
      onError: () => {
        if (signal.aborted) return
        const message = 'feishu long connection failed'
        this.status = { ...this.status, state: 'error', lastError: message }
        this.onEvent?.('error', message)
      },
    })
    this.sdkClient = client
    await client.start({
      eventDispatcher: new EventDispatcher({ logger }).register({
        'im.message.receive_v1': async event => {
          if (!signal.aborted) this.dispatchEvent(cfg.appId, event)
        },
      }),
    })
  }

  async fetchTenantAccessToken(cfg: FeishuChannelConfig = this.getConfig()): Promise<string> {
    if (!cfg.appId || !cfg.appSecret) {
      throw new Error('feishu appId and appSecret are required')
    }
    const signal = this.stream.signal
    const now = Date.now()
    if (this.tokenCache && now < this.tokenCache.expiresAt) {
      return this.tokenCache.token
    }
    const baseUrl = resolveFeishuBaseUrl(cfg.domain)
    const response = await this.fetchImpl(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
    })
    if (!response.ok) {
      throw new Error(`feishu token HTTP ${response.status}`)
    }
    const json = await response.json() as {
      code?: number
      msg?: string
      tenant_access_token?: string
      expire?: number
    }
    if ((json.code !== undefined && json.code !== 0) || !json.tenant_access_token) {
      throw new Error(`feishu token error: ${json.msg ?? json.code ?? 'missing token'}`)
    }
    signal.throwIfAborted()
    const ttlMs = Math.max(60, (json.expire ?? 7200) - 300) * 1000
    this.tokenCache = {
      token: json.tenant_access_token,
      expiresAt: now + ttlMs,
    }
    return json.tenant_access_token
  }

  async send(conversationId: string, reply: OutboundReply): Promise<void> {
    const cfg = this.getConfig()
    const token = await this.fetchTenantAccessToken(cfg)
    const baseUrl = resolveFeishuBaseUrl(cfg.domain)

    const body = reply.title || reply.text.includes('\n')
      ? {
          receive_id: conversationId,
          msg_type: 'interactive',
          content: JSON.stringify({
            header: {
              title: { tag: 'plain_text', content: reply.title ?? 'DeepSeek Harness' },
            },
            elements: [
              { tag: 'markdown', content: reply.text },
            ],
          }),
        }
      : {
          receive_id: conversationId,
          msg_type: 'text',
          content: JSON.stringify({ text: reply.text }),
        }

    const response = await this.fetchImpl(
      `${baseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(body),
      },
    )
    if (!response.ok) {
      throw new Error(`feishu send HTTP ${response.status}`)
    }
    const data = await response.json() as { code?: number; msg?: string }
    if (data.code !== undefined && data.code !== 0) {
      throw new Error(`feishu send error: ${data.msg ?? data.code}`)
    }
  }

  async testConnection(): Promise<{ ok: boolean; detail: string }> {
    const cfg = this.getConfig()
    if (!cfg.appId || !cfg.appSecret) {
      return { ok: false, detail: 'App ID 或 App Secret 为空' }
    }
    try {
      this.tokenCache = null
      await this.fetchTenantAccessToken(cfg)
      return { ok: true, detail: `已成功获取 Feishu (${cfg.domain}) tenant_access_token` }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  private async requestWsEndpoint(cfg: FeishuChannelConfig, signal: AbortSignal): Promise<string> {
    const baseUrl = resolveFeishuBaseUrl(cfg.domain)
    const response = await this.fetchImpl(`${baseUrl}/callback/ws/endpoint`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        AppID: cfg.appId,
        AppSecret: cfg.appSecret,
      }),
    })
    if (!response.ok) {
      throw new Error(`feishu ws endpoint HTTP ${response.status}`)
    }
    const json = await response.json() as {
      code?: number
      msg?: string
      data?: { URL?: string; url?: string }
    }
    const url = json.data?.URL ?? json.data?.url
    if ((json.code !== undefined && json.code !== 0) || !url) {
      throw new Error(`feishu ws endpoint error: ${json.msg ?? json.code ?? 'missing URL'}`)
    }
    return url
  }

  private openWebSocket(ws: WebSocketLike, signal: AbortSignal): void {
    this.stream.attach(signal, ws, {
      open: () => this.markConnected(),
      message: data => { this.handleWsFrame(ws, data) },
      error: () => { this.status = { ...this.status, state: 'error', lastError: 'feishu websocket error' } },
      close: () => {
        this.status = { ...this.status, state: 'connecting', detail: 'reconnecting' }
        this.stream.retry(signal, () => this.start())
      },
      ping: () => {
        try { ws.send(JSON.stringify({ type: 'ping', ts: Date.now() })) }
        catch { /* socket close schedules reconnection */ }
      },
    })
  }

  private handleWsFrame(ws: WebSocketLike, rawData: unknown): void {
    const text = decodeFrameText(rawData)
    if (!text) return

    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(text) as Record<string, unknown>
      if (!frame || typeof frame !== 'object') return
    } catch {
      return
    }

    let code = 200
    const header = frame.header as Record<string, unknown> | undefined
    const eventType = header?.event_type ?? frame.event_type
    if (eventType === 'im.message.receive_v1') {
      const event = (frame.event ?? frame.data ?? frame) as Record<string, unknown>
      try {
        this.dispatchEvent(this.getConfig().appId, event, header?.event_id)
      } catch {
        code = 500
        this.onEvent?.('warn', 'feishu callback queue unavailable')
      }
    }

    const frameId = frame.message_id ?? frame.seq ?? (frame.headers as Record<string, unknown> | undefined)?.message_id
    if (frameId !== undefined && frame.type !== 'pong') {
      try {
        ws.send(JSON.stringify({ code, message_id: frameId, data: '{}' }))
      } catch {
        // Ignore send errors.
      }
    }

  }

  private dispatchEvent(appId: string, event: Record<string, unknown>, eventId: unknown = event.event_id): void {
    const msg = event.message as Record<string, unknown> | undefined
    const sender = event.sender as Record<string, unknown> | undefined
    const senderIds = sender?.sender_id as Record<string, unknown> | undefined
    if (!msg) return

    const messageId = String(msg.message_id ?? eventId ?? '')
    const chatId = String(msg.chat_id ?? '')
    const senderId = String(senderIds?.open_id ?? senderIds?.user_id ?? senderIds?.union_id ?? '')
    const rawContent = typeof msg.content === 'string' ? msg.content : undefined
    const textContent = extractFeishuTextContent(rawContent)
    if (!messageId || !chatId || !senderId || !textContent) return
    const key = JSON.stringify([appId, messageId])
    if (this.dedupIds.has(key)) return
    const chatType = msg.chat_type === 'group' ? 'group' : 'direct'
    const mentions = Array.isArray(msg.mentions) ? msg.mentions : []

    const receivedAt = Date.now()
    const completion = this.onMessage({
      channel: 'feishu',
      messageId,
      conversationId: chatId,
      chatType,
      senderId,
      text: textContent,
      mentioned: mentions.length > 0,
      replyContext: { chatId, messageId },
      receivedAt,
    })
    this.recordSeen(key)
    this.status.lastEventAt = receivedAt
    this.status.messageCount += 1
    void Promise.resolve(completion).catch(() => { this.onEvent?.('error', 'feishu callback processing failed') })
  }

  private recordSeen(messageId: string): void {
    this.dedupIds.add(messageId)
    if (this.dedupIds.size > 512) {
      const oldest = this.dedupIds.values().next().value
      if (oldest !== undefined) this.dedupIds.delete(oldest)
    }
  }
}

function decodeFrameText(raw: unknown): string | null {
  if (typeof raw === 'string') return raw
  if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
    const view = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw
    const decoded = new TextDecoder('utf-8').decode(view)
    const jsonStart = decoded.indexOf('{')
    if (jsonStart >= 0) return decoded.slice(jsonStart)
  }
  return null
}
