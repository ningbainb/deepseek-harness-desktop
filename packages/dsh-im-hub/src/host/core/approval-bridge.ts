import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ApprovalOutcome, ApprovalRequestLike } from '../../core/host-types.ts'
import type { ChannelAccessPolicy } from '../../core/settings.ts'
import type { WorkbenchService } from '../../core/workbench-contract.ts'
import { getHostService } from '../../core/get-host-service.ts'
import { isApprovalAuthorized } from './access-policy.ts'
import { inspectApproval } from './approval-review.ts'

export interface BoundConversationRef {
  conversationKey: string
  reviewerId?: string
  sendPrompt: (text: string) => Promise<void>
}

interface PendingApprovalEntry {
  id: string
  conversationKey: string
  toolName: string
  commandPreview?: string
  reviewerId?: string
  auditId?: string
  request: ApprovalRequestLike
  delivered: boolean
  submission?: 'submitted' | 'unconfirmed'
  arbiter?: ApprovalArbiter
  unobserve?: () => void
  openNative: () => void
  createdAt: number
  resolve: (outcome: ApprovalOutcome) => void
  onAbort?: () => void
  signal?: AbortSignal
}

type HostApprovals = NonNullable<WorkbenchService['approvals']>
// Standalone installs and older Host adapters may lack review and receipt capabilities.
type ApprovalArbiter = Pick<HostApprovals, 'claim' | 'observe'> & Partial<Pick<HostApprovals, 'canReview' | 'confirm'>>
type Decision = Parameters<HostApprovals['claim']>[1]
type ClaimStatus = 'submitted' | 'unconfirmed' | 'unavailable'
type SubmissionStatus = ClaimStatus | 'confirmed'
const fullReview = '请在原会话查看完整审批。Open the original session to review this request.'
export const checkApprovalOutcome = '请在原会话查看最终结果。Check the original session for the final decision.'

export function summarizeToolRequest(request: ApprovalRequestLike): string | undefined {
  return inspectApproval(request).preview
}

export class ApprovalBridge {
  private readonly pending = new Map<string, PendingApprovalEntry>()
  private dualApproval = true
  private getArbiter?: () => ApprovalArbiter | undefined
  private readonly lookupBinding: (agentId: string) => BoundConversationRef | undefined
  private readonly onLog?: (level: 'info' | 'warn' | 'error', message: string) => void

  constructor(options: {
    lookupBinding: (agentId: string) => BoundConversationRef | undefined
    dualApproval?: boolean
    onLog?: (level: 'info' | 'warn' | 'error', message: string) => void
  }) {
    this.lookupBinding = options.lookupBinding
    this.dualApproval = options.dualApproval ?? true
    this.onLog = options.onLog
  }

  setDualApproval(enabled: boolean): void {
    this.dualApproval = enabled
  }

  pendingCount(): number {
    return this.pending.size
  }

  pendingForConversation(conversationKey: string): ReadonlyArray<{
    id: string
    toolName: string
    commandPreview?: string
    createdAt: number
  }> {
    const items: Array<{ id: string; toolName: string; commandPreview?: string; createdAt: number }> = []
    for (const entry of this.pending.values()) {
      if (entry.conversationKey !== conversationKey) continue
      items.push({
        id: entry.id,
        toolName: entry.toolName,
        commandPreview: entry.commandPreview,
        createdAt: entry.createdAt,
      })
    }
    return items.sort((a, b) => b.createdAt - a.createdAt)
  }

  install(ctx: Context): () => void {
    this.getArbiter = () => getHostService<{ approvals?: ApprovalArbiter }>(ctx, 'agentWorkbench')?.approvals
    const registrar = ctx as unknown as {
      on: (
        event: string,
        listener: (request: ApprovalRequestLike, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome> | ApprovalOutcome,
        options?: { global?: boolean; prepend?: boolean },
      ) => () => void
    }
    const dispose = registrar.on(
      'approval/request',
      (request, next) => this.handleRequest(request, next),
      { global: true, prepend: true },
    )
    const journal = ctx as unknown as { on(event: 'session/event', fn: (session: unknown, event: {
      type: string; data?: { id?: string; outcome?: ApprovalOutcome }
    }) => void): () => void }
    const stopJournal = journal.on('session/event', (session, event) => {
      if (event.type !== 'approval/decided' || !event.data?.id || !event.data.outcome) return
      for (const entry of this.pending.values()) {
        if (entry.request.agent.session === session && event.data.id === entry.auditId) this.finishEntry(entry.id, event.data.outcome)
      }
    })
    return () => {
      stopJournal()
      dispose()
      this.disposeAll()
      this.getArbiter = undefined
    }
  }

  async handleRequest(
    request: ApprovalRequestLike,
    next: () => Promise<ApprovalOutcome>,
  ): Promise<ApprovalOutcome> {
    const binding = this.lookupBinding(request.agent.id)
    if (!binding) return next()
    if (request.signal?.aborted) return 'cancelled'

    const id = randomUUID()
    const { auditId, preview } = inspectApproval(request)
    const arbiter = this.getArbiter?.()
    const commandPreview = binding.reviewerId && arbiter?.canReview?.(request) !== false ? preview : undefined

    let settle!: (outcome: ApprovalOutcome) => void
    const imDecision = new Promise<ApprovalOutcome>((resolve) => {
      settle = resolve
    })
    let delegate: (() => void) | undefined
    const nativeDecision = new Promise<ApprovalOutcome>((resolve, reject) => {
      delegate = () => {
        delegate = undefined
        try { resolve(next()) } catch (error) { reject(error) }
      }
    })

    const entry: PendingApprovalEntry = {
      id,
      conversationKey: binding.conversationKey,
      toolName: commandPreview ? request.toolName : 'Tool',
      commandPreview,
      reviewerId: binding.reviewerId, auditId, request, delivered: false,
      arbiter,
      openNative: () => delegate?.(),
      createdAt: Date.now(),
      resolve: settle,
      signal: request.signal,
    }

    if (request.signal) {
      const onAbort = () => this.finishEntry(id, 'cancelled')
      entry.onAbort = onAbort
      request.signal.addEventListener('abort', onAbort, { once: true })
    }

    this.pending.set(id, entry)
    entry.unobserve = entry.arbiter?.observe(request, outcome => this.finishEntry(id, outcome))
    if (!this.pending.has(id)) { entry.unobserve?.(); return imDecision }

    const lines = [
      `工具审批请求 [${id}]`,
      ...(commandPreview ? [`工具 / Tool: ${request.toolName}`, `参数 / Arguments: \`${commandPreview}\``,
        `/approve ${id} （允许 / Allow）`] : [fullReview]),
      `/reject ${id} （拒绝 / Reject）`,
    ]

    const native = this.dualApproval || !commandPreview
    if (native) entry.openNative()
    const delivery = (async () => { await binding.sendPrompt(lines.join('\n')) })().then(() => {
      entry.delivered = true
      return imDecision
    }, () => {
      this.onLog?.('warn', `failed to deliver IM approval [${id}]`)
      return native ? imDecision : 'unavailable' as const
    })
    try {
      return await Promise.race([imDecision, delivery, nativeDecision])
    } finally {
      this.cleanupEntry(id)
    }
  }

  resolveFromIm(
    conversationKey: string,
    approvalId: string | undefined,
    decision: 'allowed-once' | 'rejected',
    senderId: string,
    policy: ChannelAccessPolicy,
  ): { ok: boolean; id?: string; toolName?: string; message: string; confirmation?: Promise<boolean> } {
    if (!isApprovalAuthorized(senderId, policy)) {
      this.onLog?.('warn', `unauthorized approval attempt from ${senderId} on ${conversationKey}`)
      return { ok: false, message: '当前发送者不在白名单中，无权执行审批操作。' }
    }

    const candidates = this.pendingForConversation(conversationKey)
    if (candidates.length === 0) {
      return { ok: false, message: '当前会话没有等待确认的审批请求。' }
    }

    const normalizedId = approvalId?.trim().toLowerCase()
    if (decision === 'allowed-once' && !normalizedId && candidates.length !== 1) return { ok: false, message: fullReview }
    const target = normalizedId
      ? candidates.find((item) => item.id === normalizedId)
      : candidates[0]

    if (!target) {
      return { ok: false, message: '没有找到这个待审批请求。No matching pending request.' }
    }

    const entry = this.pending.get(target.id)
    if (entry && decision === 'allowed-once' && !this.canApprove(entry)) {
      entry.openNative()
      return { ok: false, message: fullReview }
    }
    if (decision === 'allowed-once' && (!entry || policy.mode !== 'allowlist' || policy.allowUsers.includes('*')
      || !policy.allowUsers.includes(senderId) || senderId !== entry.reviewerId)) {
      return { ok: false, message: fullReview }
    }
    const status = entry && this.decide(entry, decision)
    if (status === 'unconfirmed') return { ok: false, message: checkApprovalOutcome }
    if (!entry || status !== 'submitted') {
      return { ok: false, message: `审批 [${target.id}] 已被桌面端或其他方式处理。` }
    }

    const confirmation = this.confirmation(entry, decision)
    return {
      ok: true,
      id: target.id,
      toolName: target.toolName,
      confirmation,
      message: !confirmation ? `已提交 [${target.id}]，请在原会话查看最终结果。Decision submitted to the Host.` : decision === 'allowed-once'
        ? `已允许 [${target.id}] (\`${target.toolName}\`)`
        : `已拒绝 [${target.id}] (\`${target.toolName}\`)`,
    }
  }

  resolveById(
    approvalId: string,
    decision: 'allowed-once' | 'rejected',
  ): boolean {
    const entry = this.reviewedEntry(approvalId, decision)
    return !!entry && this.decide(entry, decision) === 'submitted'
  }

  private reviewedEntry(approvalId: string, decision: Decision): PendingApprovalEntry | undefined {
    const entry = this.pending.get(approvalId.trim().toLowerCase())
    if (entry && decision === 'allowed-once' && !this.canApprove(entry)) { entry.openNative(); return undefined }
    return entry
  }

  async resolveByIdConfirmed(id: string, decision: Decision): Promise<boolean> {
    return await this.submitById(id, decision) === 'confirmed'
  }

  async submitById(id: string, decision: Decision): Promise<SubmissionStatus> {
    const entry = this.reviewedEntry(id, decision)
    if (!entry) return 'unavailable'
    const claim = this.decide(entry, decision)
    if (claim !== 'submitted') return claim
    return await this.confirmation(entry, decision) ? 'confirmed' : 'submitted'
  }

  private confirmation(entry: PendingApprovalEntry, decision: Decision): Promise<boolean> | undefined {
    if (!entry.arbiter?.confirm) return undefined
    try { return entry.arbiter.confirm(entry.request, decision).then(matches => matches === true, () => false) }
    catch { return Promise.resolve(false) }
  }

  cancelConversation(conversationKey: string): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.conversationKey === conversationKey) {
        this.finishEntry(entry.id, 'cancelled')
      }
    }
  }

  disposeAll(): void {
    for (const entry of [...this.pending.values()]) {
      this.finishEntry(entry.id, 'unavailable')
    }
  }

  private canApprove(entry: PendingApprovalEntry): boolean {
    if (!entry.delivered || !entry.commandPreview || !entry.reviewerId || entry.request.signal?.aborted) return false
    if (entry.arbiter?.canReview?.(entry.request) === false) return false
    const binding = this.lookupBinding(entry.request.agent.id)
    if (binding?.conversationKey !== entry.conversationKey || binding.reviewerId !== entry.reviewerId) return false
    const current = inspectApproval(entry.request)
    return current.auditId === entry.auditId && current.preview === entry.commandPreview
  }

  private decide(entry: PendingApprovalEntry, decision: Decision): ClaimStatus {
    if (entry.submission === 'unconfirmed') return 'unconfirmed'
    if (entry.submission === 'submitted') return 'unavailable'
    // Lock before calling the Host: a synchronous exception can follow a consumed claim.
    entry.submission = 'unconfirmed'
    try {
      const accepted = entry.arbiter ? entry.arbiter.claim(entry.request, decision) : this.finishEntry(entry.id, decision)
      if (accepted) {
        entry.submission = 'submitted'
        return 'submitted'
      }
      delete entry.submission
      return 'unavailable'
    } catch { return 'unconfirmed' }
  }

  private finishEntry(id: string, outcome: ApprovalOutcome): boolean {
    const entry = this.pending.get(id)
    if (!entry) return false
    this.cleanupEntry(id)
    entry.resolve(outcome)
    return true
  }

  private cleanupEntry(id: string): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    entry.unobserve?.()
    if (entry.onAbort && entry.signal) {
      entry.signal.removeEventListener('abort', entry.onAbort)
    }
  }
}
