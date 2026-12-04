import { statusPath, type CliModel, type Diagnostic } from '../config.ts'
import { readEventStream } from './sse-stream.ts'

export interface AcpConfigOption {
  id: string
  name?: string
  category?: string
  currentValue?: string
  options?: Array<{ value: string; name?: string }>
}

export interface AcpEngine {
  id: string
  name: string
  installCommand?: string
  custom?: boolean
}

export interface AcpEngineProbe {
  agentId: string
  state: 'installed' | 'ready' | 'not-installed' | 'not-authenticated' | 'error'
  authHint?: 'credentials-present'
  error?: string
}

export interface AcpPlanEntry {
  content: string
  status?: string
  priority?: string
}

export interface AcpToolCallItem {
  toolCallId: string
  title?: string
  kind?: string
  status?: string
  diff?: { path: string; oldText?: string; newText?: string }
}

export interface AcpPermissionPrompt {
  permissionId: string
  title?: string
  kind?: string
  rawInput?: unknown
  options: Array<{ optionId: string; name?: string; kind?: string }>
  resolving?: boolean
}

export interface AcpChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  thoughts?: string
  plan?: AcpPlanEntry[]
  toolCalls?: AcpToolCallItem[]
  pendingPermission?: AcpPermissionPrompt
  queuedPermissions?: AcpPermissionPrompt[]
  usage?: { used?: number; size?: number }
  modelId?: string
  streaming?: boolean
  error?: string
}

export interface AcpStoreState {
  active: boolean
  agentId: string
  conversationId?: string
  diagnostic: Diagnostic | null
  selectedModelId?: string
  cwd?: string
  dshSessionId?: string
  acpSessionId?: string
  availableModels: CliModel[]
  configOptions: AcpConfigOption[]
  messages: AcpChatMessage[]
  busy: boolean
  starting: boolean
  error?: string
}

interface AcpTurn {
  assistantId: string
  controller: AbortController
  sessionId?: string
  stopPending?: boolean
}

export const STATUS_UPDATED_EVENT = 'dsh-antigravity-status-updated'
export const ACP_OPEN_EVENT = 'dsh-antigravity-acp-open'
const ACP_SELECTION_EVENT = 'dsh-antigravity-acp-selection'
const PANEL_ACTIVATE_EVENT = 'dsh-panel-activate'
const ACP_PANEL_NAME = 'antigravity-acp'
const SIDEBAR_ROW_SELECTOR = '[class*="sessionRow"], [class*="projectRow"], [class*="searchResultRow"], [class*="searchResultWorkspace"], [class*="newSession"]'
const ACP_HEADERS = { 'content-type': 'application/json', 'x-dsh-acp': '1' }

async function acpInteractionHeaders(operation: 'start' | 'prompt', bodyJson: string): Promise<Record<string, string>> {
  const desktop = (globalThis as typeof globalThis & {
    dshDesktop?: { createAcpInteractionProof?: (operation: 'start' | 'prompt', bodyJson: string) => Promise<string | undefined> }
  }).dshDesktop
  try {
    const proof = await desktop?.createAcpInteractionProof?.(operation, bodyJson)
    if (proof) return { ...ACP_HEADERS, 'x-dsh-acp-interaction': proof }
  } catch {}
  return ACP_HEADERS
}

function newId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json() as { error?: string }
    if (typeof data?.error === 'string' && data.error.trim()) return data.error
  } catch {}
  return `${fallback} (HTTP ${response.status})`
}

function closeSession(sessionId: string) {
  return fetch('/api/dsh-acp/session/close', {
    method: 'POST', headers: ACP_HEADERS, body: JSON.stringify({ sessionId }),
  }).catch(() => {})
}

function endAssistantMessage(message: AcpChatMessage, error?: string): AcpChatMessage {
  return {
    ...message,
    streaming: false,
    pendingPermission: undefined,
    queuedPermissions: undefined,
    ...(error === undefined ? {} : { error }),
  }
}

function normalizeModels(
  sessionModels?: Array<{ id: string; name?: string }>,
  diagModels?: CliModel[],
): CliModel[] {
  const source = sessionModels && sessionModels.length > 0 ? sessionModels : (diagModels ?? [])
  return source.map(m => ({ id: m.id, name: m.name?.trim() || m.id }))
}

export class AntigravityAcpStore {
  private state: AcpStoreState = {
    active: false,
    agentId: 'antigravity',
    diagnostic: null,
    availableModels: [],
    configOptions: [],
    messages: [],
    busy: false,
    starting: false,
  }
  private listeners = new Set<() => void>()
  private activeTurn: AcpTurn | null = null
  private diagPromise: Promise<Diagnostic | null> | null = null
  private startPromise: Promise<string | undefined> | null = null
  private readonly engineSessions = new Map<string, Pick<AcpStoreState, 'dshSessionId' | 'messages' | 'selectedModelId'>>()
  private listenersBound = false
  private sessionSeq = 0
  private disconnected = false

  constructor(private readonly bindsWindowEvents = true) {}

  getSnapshot = (): AcpStoreState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.ensureWindowListeners()
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private invalidateSession(): number {
    this.startPromise = null
    return ++this.sessionSeq
  }

  private ownsSession(sequence: number): boolean {
    return !this.disconnected && sequence === this.sessionSeq
  }

  private emit(patch: Partial<AcpStoreState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
    if ('active' in patch || 'selectedModelId' in patch || 'configOptions' in patch || 'starting' in patch) {
      this.announceSelection()
    }
  }

  private announceSelection(): void {
    if (!this.bindsWindowEvents || typeof document === 'undefined') return
    const { active, agentId, conversationId, selectedModelId, starting, configOptions } = this.state
    document.dispatchEvent(new CustomEvent(ACP_SELECTION_EVENT, { detail: active && agentId === 'antigravity' ? {
      conversationId, modelId: selectedModelId, starting,
      thoughtOption: configOptions.find(option => option.id === 'thought_level'),
    } : null }))
  }

  private ensureWindowListeners(): void {
    if (!this.bindsWindowEvents || this.listenersBound || typeof window === 'undefined' || typeof document === 'undefined') return
    this.listenersBound = true
    window.addEventListener(STATUS_UPDATED_EVENT, () => {
      void this.refreshDiagnostic(true)
    })
    document.addEventListener(ACP_OPEN_EVENT, (event: Event) => {
      const detail = (event as CustomEvent<{ modelId?: string; cwd?: string; conversationId?: string }>).detail
      if (detail?.conversationId) void this.openWithModel(detail.modelId, detail.cwd, detail.conversationId)
    })
    document.addEventListener('dsh-antigravity-acp-selection-request', () => this.announceSelection())
    document.addEventListener('dsh-antigravity-acp-deactivate', (event: Event) => {
      if ((event as CustomEvent<string>).detail === this.state.conversationId) this.closeToNormalChat()
    })
    document.addEventListener('dsh-antigravity-acp-effort', (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string; value?: string }>).detail
      const option = this.state.configOptions.find(item => item.id === 'thought_level')
      if (this.state.active && !this.state.busy && !this.state.starting && option && detail
        && detail.conversationId === this.state.conversationId && detail.value
        && option.options?.some(item => item.value === detail.value)) void this.setConfigOption(option.id, detail.value)
    })
    document.addEventListener(PANEL_ACTIVATE_EVENT, (event: Event) => {
      const detail = (event as CustomEvent<string>).detail
      if (detail !== ACP_PANEL_NAME && this.state.active) {
        this.emit({ active: false })
      }
    })
    document.addEventListener('click', (event: MouseEvent) => {
      if (!this.state.active) return
      const target = event.target as HTMLElement | null
      if (target?.closest(SIDEBAR_ROW_SELECTOR)) {
        this.emit({ active: false })
      }
    }, true)
  }

  private announceActivePanel(): void {
    if (!this.bindsWindowEvents || typeof document === 'undefined') return
    document.documentElement.removeAttribute('data-dsh-taskboard-active')
    document.documentElement.removeAttribute('data-dsh-ssh-active')
    document.dispatchEvent(new CustomEvent(PANEL_ACTIVATE_EVENT, { detail: ACP_PANEL_NAME }))
  }

  async refreshDiagnostic(force = false): Promise<Diagnostic | null> {
    if (!force && this.diagPromise) return this.diagPromise
    let promise!: Promise<Diagnostic | null>
    promise = (async () => {
      try {
        const res = await fetch(statusPath, { headers: { 'x-dsh-antigravity': '1' } })
        if (!res.ok) return null
        const diag = await res.json() as Diagnostic
        if (this.diagPromise !== promise) return diag
        if (this.state.agentId !== 'antigravity') {
          this.emit({ diagnostic: diag })
          return diag
        }
        const availableModels = normalizeModels(
          this.state.acpSessionId ? this.state.availableModels : undefined,
          diag.models,
        )
        const selectedModelId = this.state.selectedModelId ?? availableModels[0]?.id
        this.emit({ diagnostic: diag, availableModels, selectedModelId })
        return diag
      } catch {
        return null
      } finally {
        if (this.diagPromise === promise) this.diagPromise = null
      }
    })()
    this.diagPromise = promise
    return promise
  }

  private async ensureStarted(targetModelId?: string, targetCwd?: string): Promise<string | undefined> {
    if (this.disconnected) return undefined
    const desiredCwd = targetCwd ?? this.state.cwd
    if (this.state.dshSessionId && this.state.acpSessionId && desiredCwd === this.state.cwd) {
      if (targetModelId && targetModelId !== this.state.selectedModelId) {
        await this.switchModel(targetModelId)
      }
      return this.state.dshSessionId
    }
    if (this.startPromise) {
      const sequence = this.sessionSeq
      await this.startPromise
      if (!this.ownsSession(sequence)) return undefined
      if (this.state.dshSessionId && this.state.acpSessionId && desiredCwd === this.state.cwd) {
        if (targetModelId && targetModelId !== this.state.selectedModelId) {
          await this.switchModel(targetModelId)
        }
        return this.state.dshSessionId
      }
    }

    const seq = ++this.sessionSeq
    const sessionKey = this.state.dshSessionId && desiredCwd === this.state.cwd
      ? this.state.dshSessionId
      : newId('antigravity-acp')
    const modelToUse = targetModelId ?? this.state.selectedModelId
    const { agentId, conversationId, diagnostic } = this.state
    const body = JSON.stringify({
      agentId,
      dshSessionId: sessionKey,
      cwd: desiredCwd,
      modelId: modelToUse,
      conversationId,
      commandOverride: agentId === 'antigravity' ? diagnostic?.path : undefined,
      ...(conversationId || agentId !== 'antigravity' ? { resume: true } : {}),
    })
    this.emit({
      starting: true,
      error: undefined,
      dshSessionId: sessionKey,
      cwd: desiredCwd,
    })
    if (!this.ownsSession(seq)) return undefined

    let promise!: Promise<string | undefined>
    promise = (async () => {
      try {
        const headers = await acpInteractionHeaders('start', body)
        if (!this.ownsSession(seq)) return undefined
        const res = await fetch('/api/dsh-acp/session/start', {
          method: 'POST',
          headers,
          body,
        })
        if (!res.ok) {
          throw new Error(await readApiError(res, '无法启动 Antigravity 交互会话'))
        }
        const data = await res.json() as {
          session: {
            sessionId: string
            acpSessionId: string
            cwd: string
            currentModelId?: string
            availableModels?: Array<{ id: string; name?: string }>
            configOptions?: AcpConfigOption[]
            transcript?: AcpChatMessage[]
          }
        }
        if (!this.ownsSession(seq)) {
          if (this.disconnected || data.session.sessionId !== this.state.dshSessionId) await closeSession(data.session.sessionId)
          return undefined
        }
        const models = normalizeModels(data.session.availableModels,
          this.state.agentId === 'antigravity' ? this.state.diagnostic?.models : undefined)
        this.emit({
          starting: false,
          dshSessionId: data.session.sessionId,
          acpSessionId: data.session.acpSessionId,
          cwd: data.session.cwd,
          availableModels: models,
          configOptions: data.session.configOptions ?? [],
          ...(!this.state.messages.length && Array.isArray(data.session.transcript) ? { messages: data.session.transcript } : {}),
          selectedModelId: data.session.currentModelId ?? modelToUse ?? models[0]?.id,
          error: undefined,
        })
        return data.session.sessionId
      } catch (err) {
        if (this.ownsSession(seq)) {
          this.emit({
            starting: false,
            acpSessionId: undefined,
            error: err instanceof Error ? err.message : String(err),
          })
        }
        return undefined
      } finally {
        if (this.startPromise === promise) this.startPromise = null
      }
    })()

    this.startPromise = promise
    return promise
  }

  async openWithModel(modelId?: string, cwd?: string, conversationId = this.state.conversationId): Promise<void> {
    return this.openEngine('antigravity', cwd, conversationId, modelId)
  }

  async openEngine(agentId: string, cwd?: string, conversationId = this.state.conversationId, modelId?: string): Promise<void> {
    if (this.disconnected) return
    this.ensureWindowListeners()
    const nextCwd = cwd ?? this.state.cwd
    const sameConversation = agentId === this.state.agentId
      && conversationId === this.state.conversationId && nextCwd === this.state.cwd
    if (this.activeTurn || this.state.starting) {
      if (sameConversation && !this.state.active) {
        this.announceActivePanel()
        this.emit({ active: true })
      }
      return
    }
    this.announceActivePanel()
    const sequence = sameConversation ? this.sessionSeq : this.invalidateSession()
    const targetKey = this.engineKey(agentId, conversationId)
    const saved = this.engineSessions.get(targetKey)
    const chosenModel = modelId ?? (sameConversation
      ? this.state.selectedModelId ?? this.state.availableModels[0]?.id
      : saved?.selectedModelId ?? (agentId === 'antigravity' ? this.state.diagnostic?.models[0]?.id : undefined))
    if (!sameConversation && this.state.dshSessionId) {
      const previousSessionId = this.state.dshSessionId
      this.engineSessions.set(this.engineKey(this.state.agentId, this.state.conversationId), {
        dshSessionId: previousSessionId, messages: this.state.messages, selectedModelId: this.state.selectedModelId,
      })
      this.emit({ active: true, starting: true, agentId, conversationId, messages: [], configOptions: [], selectedModelId: chosenModel, error: undefined })
      await closeSession(previousSessionId)
      if (!this.ownsSession(sequence)) return
      this.emit({ acpSessionId: undefined, dshSessionId: undefined, messages: [] })
    } else {
      this.emit({ active: true, agentId, conversationId, ...(this.state.acpSessionId ? {} : { selectedModelId: chosenModel }) })
    }
    if (!sameConversation && (conversationId || agentId !== 'antigravity')) {
      this.emit({ starting: true })
      const sessionKey = saved?.dshSessionId ?? await this.engineSessionId(agentId, conversationId)
      if (!this.ownsSession(sequence)) return
      this.emit({ dshSessionId: sessionKey, cwd: nextCwd, messages: saved?.messages ?? [], availableModels: [], configOptions: [] })
    }
    if (this.ownsSession(sequence)) await this.ensureStarted(chosenModel, nextCwd)
  }

  private engineKey(agentId: string, conversationId: string | undefined): string {
    return JSON.stringify([agentId, conversationId])
  }

  private async engineSessionId(agentId: string, conversationId: string | undefined): Promise<string> {
    if (!conversationId || !globalThis.crypto?.subtle) return newId('acp')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.engineKey(agentId, conversationId)))
    const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    return 'acp-' + id
  }

  async switchModel(modelId: string): Promise<void> {
    if (this.disconnected || this.state.starting) return
    if (!this.state.dshSessionId || !this.state.acpSessionId) {
      await this.ensureStarted(modelId, this.state.cwd)
      return
    }
    if (modelId === this.state.selectedModelId) return
    const sequence = this.sessionSeq
    const sessionId = this.state.dshSessionId
    this.emit({ starting: true, error: undefined })
    try {
      if (!this.ownsSession(sequence)) return
      const res = await fetch('/api/dsh-acp/session/model', {
        method: 'POST',
        headers: ACP_HEADERS,
        body: JSON.stringify({ sessionId, modelId }),
      })
      if (!res.ok) {
        throw new Error(await readApiError(res, 'ACP model selection failed'))
      }
      const data = await res.json() as { modelId?: string; configOptions?: AcpConfigOption[] }
      if (!this.ownsSession(sequence)) return
      this.emit({
        selectedModelId: data.modelId ?? modelId,
        ...(data.configOptions ? { configOptions: data.configOptions } : {}),
      })
    } catch (err) {
      if (this.ownsSession(sequence)) this.emit({
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      if (this.ownsSession(sequence)) this.emit({ starting: false })
    }
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    if (this.disconnected || this.state.starting || !this.state.dshSessionId || !this.state.acpSessionId) return
    const sequence = this.sessionSeq
    try {
      const res = await fetch('/api/dsh-acp/session/config', {
        method: 'POST',
        headers: ACP_HEADERS,
        body: JSON.stringify({ sessionId: this.state.dshSessionId, configId, value }),
      })
      if (!res.ok) throw new Error(await readApiError(res, 'ACP option selection failed'))
      const data = await res.json() as { configOptions?: AcpConfigOption[] }
      if (!this.ownsSession(sequence)) return
      this.applyConfigOptions(data.configOptions ?? this.state.configOptions.map(opt =>
        opt.id === configId ? { ...opt, currentValue: value } : opt))
    } catch (err) {
      if (this.ownsSession(sequence)) this.emit({ error: err instanceof Error ? err.message : String(err) })
    }
  }

  private updateAssistant(messageId: string, updater: (msg: AcpChatMessage) => AcpChatMessage): void {
    this.emit({
      messages: this.state.messages.map(msg => (msg.id === messageId ? updater(msg) : msg)),
    })
  }

  private finishTurn(turn: AcpTurn, error?: string): void {
    if (this.activeTurn !== turn) return
    this.activeTurn = null
    this.emit({
      busy: false,
      messages: this.state.messages.map(message => message.id === turn.assistantId ? endAssistantMessage(message, error) : message),
    })
  }

  private stopTurnForSessionClose(): void {
    const turn = this.activeTurn
    if (!turn) return
    turn.controller.abort()
    this.finishTurn(turn)
  }

  async sendPrompt(rawText: string): Promise<void> {
    if (this.disconnected) return
    const text = rawText.trim()
    if (!text || this.activeTurn || this.state.starting) return

    const userId = newId('user')
    const assistantId = newId('assistant')
    const currentModel = this.state.selectedModelId
    const turn: AcpTurn = { assistantId, controller: new AbortController() }
    const { signal } = turn.controller
    this.activeTurn = turn
    this.emit({
      busy: true,
      error: undefined,
      messages: [
        ...this.state.messages,
        { id: userId, role: 'user', text, modelId: currentModel },
        { id: assistantId, role: 'assistant', text: '', thoughts: '', toolCalls: [], streaming: true, modelId: currentModel },
      ],
    })

    try {
      signal.throwIfAborted()
      const starting = this.ensureStarted(currentModel, this.state.cwd)
      const candidateId = this.state.dshSessionId
      const candidateBody = candidateId ? JSON.stringify({ sessionId: candidateId, text }) : undefined
      const candidateHeaders = candidateBody ? acpInteractionHeaders('prompt', candidateBody) : undefined
      const sessionId = await starting
      signal.throwIfAborted()
      if (!sessionId) throw new Error(this.state.error ?? '会话未就绪，请检查本机 Antigravity CLI 登录状态。')

      const body = JSON.stringify({ sessionId, text })
      const headers = await (body === candidateBody && candidateHeaders ? candidateHeaders : acpInteractionHeaders('prompt', body))
      signal.throwIfAborted()
      turn.sessionId = sessionId
      const res = await fetch('/api/dsh-acp/session/prompt', {
        method: 'POST',
        headers,
        body,
        signal,
      })
      if (signal.aborted) {
        void res.body?.cancel().catch(() => {})
        return
      }
      if (!res.ok || !res.body) {
        throw new Error(await readApiError(res, '发送消息失败'))
      }

      await readEventStream(res.body, (payload) => {
        let event: unknown
        try {
          event = JSON.parse(payload)
        } catch {
          return
        }
        if (event !== null && typeof event === 'object' && !Array.isArray(event)) {
          this.applyStreamEvent(assistantId, event as Record<string, unknown>)
        }
      }, { signal })
      if (!signal.aborted) this.finishTurn(turn)
    } catch (err) {
      if (!signal.aborted) this.finishTurn(turn, (err as Error)?.name === 'AbortError'
        ? undefined : err instanceof Error ? err.message : String(err))
    }
  }

  reportComposerError(error: string | undefined): void {
    this.emit({ error })
  }

  private applyConfigOptions(options: AcpConfigOption[]): void {
    const model = options.find(option => option.category === 'model')
    this.emit({
      configOptions: options,
      ...(model?.currentValue ? { selectedModelId: model.currentValue } : {}),
      ...(model?.options ? { availableModels: normalizeModels(model.options.map(option => ({ id: option.value, name: option.name }))) } : {}),
    })
  }

  private applyStreamEvent(assistantId: string, event: Record<string, unknown>): void {
    const type = event.type
    if (type === 'thought_delta' && typeof event.text === 'string') {
      this.updateAssistant(assistantId, msg => ({ ...msg, thoughts: `${msg.thoughts ?? ''}${event.text}` }))
    } else if (type === 'message_delta' && typeof event.text === 'string') {
      this.updateAssistant(assistantId, msg => ({ ...msg, text: `${msg.text}${event.text}` }))
    } else if (type === 'plan_update' && Array.isArray(event.entries)) {
      this.updateAssistant(assistantId, msg => ({ ...msg, plan: event.entries as AcpPlanEntry[] }))
    } else if (type === 'config_option_update' && Array.isArray(event.configOptions)) {
      this.applyConfigOptions(event.configOptions as AcpConfigOption[])
    } else if (type === 'usage_update') {
      this.updateAssistant(assistantId, msg => ({
        ...msg,
        usage: {
          used: typeof event.used === 'number' ? event.used : undefined,
          size: typeof event.size === 'number' ? event.size : undefined,
        },
      }))
    } else if (type === 'tool_call') {
      const call: AcpToolCallItem = {
        toolCallId: String(event.toolCallId ?? ''),
        title: typeof event.title === 'string' ? event.title : undefined,
        kind: typeof event.kind === 'string' ? event.kind : undefined,
        status: typeof event.status === 'string' ? event.status : 'in_progress',
        ...(event.diff ? { diff: event.diff as AcpToolCallItem['diff'] } : {}),
      }
      this.updateAssistant(assistantId, msg => {
        const prev = msg.toolCalls ?? []
        const exists = prev.some(c => c.toolCallId === call.toolCallId)
        return {
          ...msg,
          toolCalls: exists ? prev.map(c => (c.toolCallId === call.toolCallId ? { ...c, ...call } : c)) : [...prev, call],
        }
      })
    } else if (type === 'tool_call_update') {
      const id = String(event.toolCallId ?? '')
      this.updateAssistant(assistantId, msg => ({
        ...msg,
        toolCalls: (msg.toolCalls ?? []).map(c => (c.toolCallId === id
          ? {
              ...c,
              ...(typeof event.status === 'string' ? { status: event.status } : {}),
              ...(event.diff ? { diff: event.diff as AcpToolCallItem['diff'] } : {}),
            }
          : c)),
      }))
    } else if (type === 'permission_request') {
      const permission = {
        permissionId: String(event.permissionId ?? ''),
        title: typeof event.title === 'string' ? event.title : undefined,
        kind: typeof event.kind === 'string' ? event.kind : undefined,
        rawInput: event.rawInput,
        options: Array.isArray(event.options) ? event.options as AcpPermissionPrompt['options'] : [],
      }
      this.updateAssistant(assistantId, msg => ({
        ...msg,
        ...(msg.pendingPermission
          ? { queuedPermissions: [...(msg.queuedPermissions ?? []), permission] }
          : { pendingPermission: permission }),
      }))
    } else if (type === 'turn_finished') {
      this.updateAssistant(assistantId, endAssistantMessage)
    } else if (type === 'error') {
      if (['PROCESS_EXITED', 'CLIENT_CLOSED', 'STDIN_CLOSED', 'SESSION_NOT_FOUND', 'REMOTE_SESSION_NOT_FOUND'].includes(String(event.code))) {
        this.emit({ acpSessionId: undefined })
      }
      this.updateAssistant(assistantId, msg => endAssistantMessage(msg, typeof event.message === 'string' ? event.message : '请求失败'))
    }
  }

  async resolvePermission(assistantMessageId: string, permissionId: string, optionId?: string, cancel = false): Promise<void> {
    const turn = this.activeTurn
    if (!turn || turn.assistantId !== assistantMessageId || turn.controller.signal.aborted
      || !this.state.messages.some(message => message.id === assistantMessageId && message.pendingPermission?.permissionId === permissionId)) return
    this.updateAssistant(assistantMessageId, msg => (msg.pendingPermission?.permissionId === permissionId
      ? { ...msg, pendingPermission: { ...msg.pendingPermission, resolving: true } }
      : msg))
    try {
      turn.controller.signal.throwIfAborted()
      const response = await fetch('/api/dsh-acp/session/permission', {
        method: 'POST',
        headers: ACP_HEADERS,
        body: JSON.stringify({ permissionId, optionId, cancel }),
      })
      if (!response.ok) throw new Error(String(response.status))
      if (turn.controller.signal.aborted) return
      this.updateAssistant(assistantMessageId, msg => {
        if (msg.pendingPermission?.permissionId !== permissionId) return msg
        const [next, ...queue] = msg.queuedPermissions ?? []
        return { ...msg, pendingPermission: next, queuedPermissions: queue }
      })
    } catch {
      if (turn.controller.signal.aborted) return
      this.updateAssistant(assistantMessageId, msg => msg.pendingPermission?.permissionId === permissionId
        ? { ...msg, pendingPermission: { ...msg.pendingPermission, resolving: false } }
        : msg)
    }
  }

  cancelTurn(): void {
    const turn = this.activeTurn
    if (!turn || turn.stopPending) return
    turn.stopPending = true
    turn.controller.abort()
    if (!turn.sessionId) {
      this.finishTurn(turn)
      return
    }
    this.updateAssistant(turn.assistantId, endAssistantMessage)
    if (this.activeTurn !== turn) return
    if (this.state.error !== undefined) this.emit({ error: undefined })
    if (this.activeTurn === turn) void this.requestStop(turn, turn.sessionId)
  }

  private async requestStop(turn: AcpTurn, sessionId: string): Promise<void> {
    try {
      // Stop is session-scoped on the Host. Wait for it before admitting another prompt.
      const response = await fetch('/api/dsh-acp/session/cancel', {
        method: 'POST', headers: ACP_HEADERS, body: JSON.stringify({ sessionId }),
      })
      if (!response.ok) throw new Error(await readApiError(response, '停止 ACP 回合失败，请重试'))
      this.finishTurn(turn)
    } catch (error) {
      if (this.activeTurn !== turn) return
      turn.stopPending = false
      this.emit({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  async newConversation(): Promise<void> {
    if (this.disconnected) return
    const previous = this.state.dshSessionId
    const sequence = this.invalidateSession()
    this.emit({ starting: true })
    this.stopTurnForSessionClose()
    if (previous) await closeSession(previous)
    if (!this.ownsSession(sequence)) return
    this.emit({
      dshSessionId: undefined,
      acpSessionId: undefined,
      messages: [],
      error: undefined,
    })
    await this.ensureStarted(this.state.selectedModelId, this.state.cwd)
  }

  closeToNormalChat(): void {
    this.emit({ active: false })
  }

  async disconnect(): Promise<void> {
    this.disconnected = true
    const sessionId = this.state.dshSessionId
    this.invalidateSession()
    this.stopTurnForSessionClose()
    if (sessionId) await closeSession(sessionId)
  }

  resetForTests(): void {
    this.activeTurn?.controller.abort()
    this.activeTurn = null
    this.diagPromise = null
    this.invalidateSession()
    this.disconnected = false
    this.engineSessions.clear()
    this.state = {
      active: false,
      agentId: 'antigravity',
      diagnostic: null,
      availableModels: [],
      configOptions: [],
      messages: [],
      busy: false,
      starting: false,
    }
    for (const listener of this.listeners) listener()
  }
}

export const acpStore = new AntigravityAcpStore()
acpStore.subscribe(() => {})()
