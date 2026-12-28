import { createHash, randomUUID, type UUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { AcpClient, AcpClientError } from './acp-client.ts'
import { AcpStateStore, SAFE_AGENT_ID } from './acp-state-store.ts'
import { AcpStartupProbes, probeError } from './acp-startup-probes.ts'
import { AcpTranscriptStore, scopedAcpSessionKey } from './acp-transcript.ts'
import { ANTIGRAVITY_ACP_AGENT, BUILTIN_ACP_PRESETS, getAcpAuthHint, getAcpPreset, isWindowsNetworkPath, resolveAcpLaunch } from './builtin-presets.ts'
import type {
  AcpAgentDefinition,
  AcpConfigOption,
  AcpInvocationSource,
  AcpMcpServerParam,
  AcpPermissionRequest,
  AcpPermissionResponse,
  AcpProbeResult,
  AcpSessionInfo,
  AcpStreamEvent,
} from './types.ts'

// Reserve the rest of the three-second probe window for child teardown on Windows.
const ACP_PROBE_BUDGET_MS = 2200
const ACP_QUICK_PROBE_BUDGET_MS = 150

interface WorkspaceCheckpointService {
  beginWorkspaceMutation(input: { sessionId: string; workspacePath: string; signal?: AbortSignal }): Promise<(() => Promise<void>) | undefined>
}

async function withinProbeBudget<T>(deadline: number, work: (signal: AbortSignal) => Promise<T>, lifetime: AbortSignal): Promise<T> {
  lifetime.throwIfAborted()
  const remaining = deadline - Date.now()
  const timeout = new AcpClientError('REQUEST_TIMEOUT', 'ACP executable discovery timed out')
  if (remaining <= 0) throw timeout
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, lifetime])
  const timer = setTimeout(() => controller.abort(timeout), remaining)
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
      work(signal),
    ])
  } finally {
    clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

function probeFailure(agentId: string, error: unknown): AcpProbeResult {
  if (error instanceof AcpClientError && (error.code === 'REQUEST_TIMEOUT' || error.code === 'PROBE_CANCELLED')) {
    return probeError(agentId, error.code)
  }
  throw error
}

export class AcpComplianceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AcpComplianceError'
  }
}

export { ANTIGRAVITY_ACP_AGENT, BUILTIN_ACP_PRESETS }

function requiresInteractiveAcp(agent: AcpAgentDefinition): boolean {
  // The CLI can reuse a saved account login. A declared billing mode does not
  // establish which credential the process will actually use.
  return agent.compliancePolicy === 'human-interactive'
    || agent.id === ANTIGRAVITY_ACP_AGENT.id
    || /(?:^|[\\/])agy(?:\.(?:exe|com|cmd|bat|ps1))?$/iu.test(agent.command)
    || agent.authMode === 'oauth-personal'
    || agent.authMode === 'oauth-business'
}

export function assertAcpUsageAllowed(agent: AcpAgentDefinition, invocationSource: AcpInvocationSource): void {
  if (requiresInteractiveAcp(agent) && invocationSource !== 'human-interactive') {
    throw new AcpComplianceError(
      `ACP agent "${agent.id}" under ${agent.authMode} is restricted to human-interactive sessions only (Google Antigravity Terms Section 6); blocked invocation source "${invocationSource}".`,
    )
  }
}

function resolveAcpHome(explicitHome?: string): string {
  if (explicitHome && explicitHome.trim().length > 0) return explicitHome
  const envHome = process.env.DSH_HOME
  if (envHome && envHome.trim().length > 0) return envHome.trim()
  return join(homedir(), '.dsh')
}

interface ApprovalServiceLike {
  request?(request: {
    toolName?: string
    title: string
    detail?: string
  }): Promise<{ outcome?: string } | string>
}

interface ActiveSessionRecord {
  client: AcpClient
  agent: AcpAgentDefinition
  info: AcpSessionInfo
  principalId: string
  prompting: boolean
  preparingPrompt?: AbortController
  allowSensitiveOptions: () => boolean
}

interface AcpUserScope {
  availabilityState(): string
  currentScope(): { source?: string; principalId?: string } | undefined
  localPrincipal(): { id: string }
}

export interface AcpAgentManagerDeps {
  dshHome?: string
  launch?: typeof spawn
  resolveLaunch?: typeof resolveAcpLaunch
}

export class AcpAgentManager {
  private readonly acpDir: string
  private readonly state: AcpStateStore
  private readonly launch?: typeof spawn
  private readonly launchResolver: typeof resolveAcpLaunch
  private readonly transcripts: AcpTranscriptStore
  private readonly probes = new AcpStartupProbes()
  private readonly probeLifetime = new AbortController()
  private readonly probeSnapshots = new Set<Set<string>>()
  private readonly probeRequests = new Map<string, { agentId: string; result: Promise<AcpProbeResult> }>()
  private activeSessions = new Map<string, ActiveSessionRecord>()
  private readonly startingSessions = new Set<string>()

  constructor(private readonly ctx: Context, deps: AcpAgentManagerDeps = {}) {
    this.acpDir = join(resolveAcpHome(deps.dshHome), 'acp')
    this.state = new AcpStateStore(this.acpDir)
    this.transcripts = new AcpTranscriptStore(join(this.acpDir, 'transcripts'))
    this.launch = deps.launch
    this.launchResolver = deps.resolveLaunch ?? resolveAcpLaunch
  }

  private childPrivacyPolicy() {
    return (this.ctx as { get?: (key: string) => unknown }).get?.('desktopPrivacyShield') as
      { childEnvironment: (explicit?: Record<string, string>) => NodeJS.ProcessEnv } | undefined
  }

  private principalId(): string {
    const scopes = (this.ctx as { get?: (key: string) => unknown }).get?.('userScope') as AcpUserScope | undefined
    if (!scopes) return 'desktop-profile'
    const current = scopes.currentScope()
    if (scopes.availabilityState() !== 'ready' || (current && current.source !== 'desktop')) {
      throw new AcpClientError('SCOPE_UNAVAILABLE', 'ACP is available to the current desktop profile only')
    }
    const owner = scopes.localPrincipal().id
    if (current && current.principalId !== owner) throw new AcpClientError('SCOPE_UNAVAILABLE', 'ACP profile scope does not match')
    return owner
  }

  sessionKey(sessionId: string): string {
    return scopedAcpSessionKey(this.principalId(), sessionId)
  }

  async listAgents(): Promise<AcpAgentDefinition[]> {
    return [...BUILTIN_ACP_PRESETS, ...await this.state.listAgents()]
  }

  async getAgent(agentId: string): Promise<AcpAgentDefinition> {
    const preset = getAcpPreset(agentId)
    if (preset) return preset
    const custom = (await this.state.listAgents()).find(agent => agent.id === agentId)
    if (!custom) throw new AcpClientError('UNKNOWN_AGENT', `unknown ACP agent: ${agentId}`)
    return custom
  }

  async upsertCustomAgent(agent: Omit<AcpAgentDefinition, 'custom'>): Promise<AcpAgentDefinition> {
    if (!SAFE_AGENT_ID.test(agent.id) || getAcpPreset(agent.id)) {
      throw new AcpClientError('INVALID_AGENT_ID', 'invalid or reserved ACP agent id')
    }
    if (!agent.command?.trim()) {
      throw new AcpClientError('INVALID_AGENT_COMMAND', 'ACP agent command is required')
    }
    const normalized: AcpAgentDefinition = {
      id: agent.id,
      name: agent.name?.trim() || agent.id,
      command: agent.command.trim(),
      args: Array.isArray(agent.args) ? agent.args.map(String) : [],
      authMode: agent.authMode ?? 'custom',
      custom: true,
      ...(agent.timeoutMs ? { timeoutMs: agent.timeoutMs } : {}),
    }
    await this.state.setAgent(normalized)
    this.invalidateProbe(normalized.id)
    return normalized
  }

  async removeCustomAgent(agentId: string): Promise<boolean> {
    if (!await this.state.removeAgent(agentId)) return false
    this.invalidateProbe(agentId)
    return true
  }

  listActiveSessions(): AcpSessionInfo[] {
    const principal = this.principalId()
    return [...this.activeSessions.values()].filter(rec => rec.principalId === principal).map(rec => rec.info)
  }

  getSessionInfo(sessionId: string): AcpSessionInfo | undefined {
    return this.activeSessions.get(this.sessionKey(sessionId))?.info
  }

  private resolveLaunch(agent: AcpAgentDefinition, cwd?: string, commandOverride?: string, signal?: AbortSignal) {
    return this.launchResolver(agent, { cwd, commandOverride, signal, managedPrefix: join(this.acpDir, 'packages') })
  }

  private invalidateProbe(agentId: string): void {
    for (const snapshot of this.probeSnapshots) snapshot.add(agentId)
    for (const [key, request] of this.probeRequests) if (request.agentId === agentId) this.probeRequests.delete(key)
    this.probes.invalidateAgent(agentId)
  }

  private async withProbeSnapshot<T>(read: (changed: Set<string>) => Promise<T>): Promise<T> {
    const changed = new Set<string>()
    this.probeSnapshots.add(changed)
    try { return await read(changed) } finally { this.probeSnapshots.delete(changed) }
  }

  async probeAllAgents(opts: { deep?: boolean; cwd?: string } = {}): Promise<AcpProbeResult[]> {
    const principal = opts.deep ? this.principalId() : undefined
    const deadline = Date.now() + (opts.deep ? ACP_PROBE_BUDGET_MS : ACP_QUICK_PROBE_BUDGET_MS)
    const lifetime = this.probeLifetime.signal
    return this.withProbeSnapshot(async changed => {
      let agents: AcpAgentDefinition[]
      try {
        agents = await withinProbeBudget(deadline, () => this.listAgents(), lifetime)
      } catch (error) {
        return BUILTIN_ACP_PRESETS.map(agent => probeFailure(agent.id, error))
      }
      const results = await Promise.allSettled(agents.map(async (agent): Promise<AcpProbeResult> => {
        try {
          if (principal !== undefined) return await this.probeResolvedAgent(principal, agent, deadline, changed, { cwd: opts.cwd })
          const [launch, authHint] = await withinProbeBudget(deadline, signal => Promise.all([
            this.resolveLaunch(agent, opts.cwd, undefined, signal), getAcpAuthHint(agent.id),
          ]), lifetime)
          return { agentId: agent.id, state: launch ? 'installed' : 'not-installed', ...(authHint ? { authHint } : {}) }
        } catch (error) {
          return probeFailure(agent.id, error)
        }
      }))
      return results.map(result => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
    })
  }

  async probeAgent(agentId: string, opts: { cwd?: string; commandOverride?: string; force?: boolean } = {}): Promise<AcpProbeResult> {
    const deadline = Date.now() + ACP_PROBE_BUDGET_MS
    const principal = this.principalId()
    // A slow lookup could otherwise finish after a sibling's subprocess exited and force a second launch.
    const { cwd, commandOverride, force = false } = opts
    const key = JSON.stringify([principal, agentId, cwd, commandOverride?.trim(), force])
    const pending = this.probeRequests.get(key)
    if (pending) return pending.result
    const result = this.withProbeSnapshot(async changed => {
      try {
        const base = await withinProbeBudget(deadline, () => this.getAgent(agentId), this.probeLifetime.signal)
        return await this.probeResolvedAgent(principal, base, deadline, changed, { cwd, commandOverride, force })
      } catch (error) {
        return probeFailure(agentId, error)
      }
    })
    this.probeRequests.set(key, { agentId, result })
    try { return await result } finally {
      if (this.probeRequests.get(key)?.result === result) this.probeRequests.delete(key)
    }
  }

  private async probeResolvedAgent(
    principal: string,
    base: AcpAgentDefinition,
    deadline: number,
    changed: Set<string>,
    opts: { cwd?: string; commandOverride?: string; force?: boolean },
  ): Promise<AcpProbeResult> {
    const agentId = base.id
    const lifetime = this.probeLifetime.signal
    if (changed.has(agentId) || lifetime.aborted) return probeError(agentId, 'PROBE_CANCELLED')
    if (opts.cwd && isWindowsNetworkPath(opts.cwd)) return { agentId, state: 'error', error: 'NETWORK_PATH_UNSUPPORTED' }
    const launch = await withinProbeBudget(deadline, signal => this.resolveLaunch(base, opts.cwd, opts.commandOverride, signal), lifetime)
    const requested = opts.commandOverride?.trim() || base.command
    const resolved = launch?.command ?? requested
    if (changed.has(agentId) || lifetime.aborted) return probeError(agentId, 'PROBE_CANCELLED')
    if (requiresInteractiveAcp({ ...base, command: requested }) || requiresInteractiveAcp({ ...base, command: resolved })) {
      return { agentId, state: launch ? 'installed' : 'not-installed' }
    }
    if (!launch && !this.launch) return { agentId, state: 'not-installed' }
    const args = launch?.args ?? base.args
    const key = createHash('sha256').update(JSON.stringify([principal, agentId, launch?.fingerprint ?? resolved, args, base.env, opts.cwd])).digest('hex')
    return this.probes.request({ agentId, key, deadline, force: opts.force,
      negotiate: signal => this.runProbe({ ...base, command: resolved, args }, opts.cwd, deadline, signal),
    })
  }

  private async runProbe(base: AcpAgentDefinition, cwd: string | undefined, deadline: number, signal: AbortSignal): Promise<AcpProbeResult> {
    const client = new AcpClient({
      command: base.command,
      args: base.args,
      cwd: cwd || this.acpDir,
      env: base.env,
      prepareEnvironment: this.childPrivacyPolicy()?.childEnvironment,
      launch: this.launch,
    })
    const abort = () => { void client.close() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      if (isWindowsNetworkPath(cwd || this.acpDir)) throw new AcpClientError('NETWORK_PATH_UNSUPPORTED', 'ACP probe workspace must be local')
      if (!cwd) await withinProbeBudget(deadline, () => mkdir(this.acpDir, { recursive: true }), signal)
      const remaining = () => {
        signal.throwIfAborted()
        const available = deadline - Date.now()
        if (available <= 0) throw new AcpClientError('REQUEST_TIMEOUT', 'ACP negotiation timed out')
        return available
      }
      const capabilities = await client.initialize(undefined, { fs: {}, terminal: false }, remaining())
      const { configOptions, availableModels } = await client.newSession({ cwd: cwd || this.acpDir, timeoutMs: remaining() })
      return { agentId: base.id, state: 'ready', capabilities, configOptions, availableModels }
    } catch (error) {
      const state = error instanceof AcpClientError && error.code === 'SPAWN_FAILED'
        ? 'not-installed'
        : error instanceof AcpClientError && error.code === 'AUTH_REQUIRED'
          ? 'not-authenticated'
          : 'error'
      return { agentId: base.id, state, ...(error instanceof AcpClientError ? { error: error.code } : {}) }
    } finally {
      signal.removeEventListener('abort', abort)
      await client.close()
    }
  }

  private async bridgePermission(
    req: AcpPermissionRequest,
    customHandler?: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>,
  ): Promise<AcpPermissionResponse> {
    if (customHandler) return customHandler(req)
    const approval = (this.ctx as { get?: (key: string) => unknown }).get?.('approval') as ApprovalServiceLike | undefined
    if (!approval?.request) return { outcome: { outcome: 'cancelled' } }
    const allowOnce = req.options.find(opt => opt.kind === 'allow_once')
    const allowAlways = req.options.find(opt => opt.kind === 'allow_always')
    if (!allowOnce && !allowAlways) return { outcome: { outcome: 'cancelled' } }
    try {
      const outcome = await approval.request({
        toolName: req.toolCall?.kind ?? 'acp_tool',
        title: req.toolCall?.title ?? 'External ACP Agent action requires confirmation',
      })
      const value = typeof outcome === 'string' ? outcome : outcome?.outcome
      const allowOpt = value === 'allowed-always' ? allowAlways ?? allowOnce : allowOnce
      if (allowOpt && (value === 'allowed-once' || value === 'allowed-always' || value === 'allow')) {
        return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
      }
      return { outcome: { outcome: 'cancelled' } }
    } catch {
      return { outcome: { outcome: 'cancelled' } }
    }
  }

  async startSession({
    agentId,
    cwd,
    dshSessionId,
    resume = false,
    invocationSource,
    mcpServers = [],
    commandOverride,
    authModeOverride,
    onPermissionRequest,
    onFsWriteApprove,
    allowSensitiveOptions = () => false,
  }: {
    agentId: string
    cwd: string
    dshSessionId?: string
    resume?: boolean
    invocationSource: AcpInvocationSource
    mcpServers?: AcpMcpServerParam[]
    commandOverride?: string
    authModeOverride?: AcpAgentDefinition['authMode']
    onPermissionRequest?: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>
    onFsWriteApprove?: (path: string, content: string) => Promise<boolean>
    allowSensitiveOptions?: () => boolean
  }): Promise<AcpSessionInfo> {
    const principalId = this.principalId()
    const base = await this.getAgent(agentId)
    const requestedAgent: AcpAgentDefinition = {
      ...base,
      command: commandOverride?.trim() || base.command,
      ...(authModeOverride ? { authMode: authModeOverride } : {}),
    }
    assertAcpUsageAllowed(requestedAgent, invocationSource)
    const launch = await this.resolveLaunch(base, cwd, commandOverride)
    if (!launch && !this.launch) throw new AcpClientError('SPAWN_FAILED', 'ACP executable is unavailable')
    const agent: AcpAgentDefinition = {
      ...requestedAgent,
      command: launch?.command ?? requestedAgent.command,
      args: launch?.args ?? requestedAgent.args,
    }
    assertAcpUsageAllowed(agent, invocationSource)

    const sessionId = dshSessionId || (randomUUID() as UUID)
    const key = scopedAcpSessionKey(principalId, sessionId)
    if (this.startingSessions.has(key)) throw new AcpClientError('SESSION_BUSY', 'ACP session setup is already in progress')
    if (this.activeSessions.get(key)?.prompting) throw new AcpClientError('SESSION_BUSY', 'ACP session has an active prompt')
    this.startingSessions.add(key)

    const client = new AcpClient({
      command: agent.command,
      args: agent.args,
      cwd,
      env: agent.env,
      prepareEnvironment: this.childPrivacyPolicy()?.childEnvironment,
      timeoutMs: agent.timeoutMs,
      launch: this.launch,
      handlers: {
        onPermissionRequest: req => this.bridgePermission(req, onPermissionRequest),
        onFsWriteApprove: onFsWriteApprove ?? (async () => false),
      },
    })

    try {
      if (this.activeSessions.has(key)) await this.closeSession(sessionId)
      const caps = await client.initialize()
      const saved = resume ? await this.state.resumeRecord(key, sessionId) : undefined
      const matchingSession = saved?.agentId === agent.id && saved.cwd === cwd
      const payload = matchingSession && caps.loadSession
        ? await client.loadSession({ sessionId: saved.acpSessionId, cwd, mcpServers }).catch((error: unknown) => {
          if (error instanceof AcpClientError && error.code === 'REMOTE_SESSION_NOT_FOUND') return client.newSession({ cwd, mcpServers })
          throw error
        })
        : await client.newSession({ cwd, mcpServers })
      const transcript = matchingSession ? await this.transcripts.read(principalId, sessionId) : undefined
      const info: AcpSessionInfo = {
        sessionId,
        acpSessionId: payload.acpSessionId,
        agentId: agent.id,
        cwd,
        currentModelId: payload.currentModelId,
        availableModels: payload.availableModels,
        configOptions: payload.configOptions,
        ...(transcript?.length ? { transcript } : {}),
      }
      await this.state.saveResumeRecord(key, {
        acpSessionId: payload.acpSessionId,
        agentId: agent.id,
        cwd,
        updatedAt: new Date().toISOString(),
      })
      this.activeSessions.set(key, { client, agent, info, principalId, prompting: false, allowSensitiveOptions })
      return info
    } catch (error) {
      await client.close()
      throw error
    } finally {
      this.startingSessions.delete(key)
    }
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    const rec = this.activeSessions.get(this.sessionKey(sessionId))
    if (!rec) throw new AcpClientError('SESSION_NOT_FOUND', `no active ACP session: ${sessionId}`)
    const model = rec.info.configOptions.find(option => option.category === 'model')
    if (model) {
      await this.setConfigOption(sessionId, model.id, modelId)
    } else {
      await rec.client.setModel(rec.info.acpSessionId, modelId)
      rec.info = { ...rec.info, currentModelId: modelId }
    }
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    const rec = this.activeSessions.get(this.sessionKey(sessionId))
    if (!rec) throw new AcpClientError('SESSION_NOT_FOUND', `no active ACP session: ${sessionId}`)
    const declared = rec.info.configOptions.find(option => option.id === configId)
    if (!declared?.options?.some(option => option.value === value)) {
      throw new AcpClientError('INVALID_CONFIG_OPTION', 'ACP option value is not advertised by the active session')
    }
    if (declared.currentValue === value) return
    const securityOption = /danger|approv|permission|sandbox|bypass|trust|(?:^|[_-])mode(?:$|[_-])/iu.test(configId)
    const safeCategory = ['model', 'thought_level', 'speed'].includes(declared.category ?? configId)
    const restrictedMode = (declared.category === 'mode' || configId === 'mode')
      && ['read-only', 'readonly', 'plan', 'ask'].includes(value.toLowerCase())
    if (!(safeCategory && !securityOption) && !restrictedMode && !rec.allowSensitiveOptions()) {
      throw new AcpClientError('CONFIG_POLICY_DENIED', 'The current desktop session does not permit changing this ACP option')
    }
    const options = await rec.client.updateConfigOption(rec.info.acpSessionId, configId, value)
    this.applyConfigOptions(rec, options ?? rec.info.configOptions.map(option => option.id === configId
      ? { ...option, currentValue: value }
      : option))
  }

  private applyConfigOptions(rec: ActiveSessionRecord, configOptions: AcpConfigOption[]): void {
    const model = configOptions.find(option => option.category === 'model')
    rec.info = {
      ...rec.info,
      configOptions,
      currentModelId: model?.currentValue ?? rec.info.currentModelId,
      availableModels: model?.options?.map(option => ({ id: option.value, name: option.name })) ?? rec.info.availableModels,
    }
  }

  assertPromptAllowed(sessionId: string, source: AcpInvocationSource): void {
    const record = this.activeSessions.get(this.sessionKey(sessionId))
    if (record) assertAcpUsageAllowed(record.agent, source)
  }

  async sendPrompt({
    sessionId,
    text,
    invocationSource,
    signal,
    onEvent,
  }: {
    sessionId: string
    text: string
    invocationSource: AcpInvocationSource
    signal?: AbortSignal
    onEvent?: (event: AcpStreamEvent) => void
  }): Promise<{ stopReason: string }> {
    const rec = this.activeSessions.get(this.sessionKey(sessionId))
    if (!rec) throw new AcpClientError('SESSION_NOT_FOUND', `no active ACP session: ${sessionId}`)
    assertAcpUsageAllowed(rec.agent, invocationSource)
    if (rec.prompting) throw new AcpClientError('SESSION_BUSY', 'ACP session has an active prompt')
    rec.prompting = true
    let replyText = ''
    let finishCheckpoint: (() => Promise<void>) | undefined
    try {
      const checkpoints = this.ctx.get?.('workspaceCheckpoints' as never, false) as WorkspaceCheckpointService | undefined
      if (checkpoints?.beginWorkspaceMutation) {
        const preparation = new AbortController()
        const preparationSignal = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal
        rec.preparingPrompt = preparation
        try {
          finishCheckpoint = await checkpoints.beginWorkspaceMutation({ sessionId, workspacePath: rec.info.cwd, signal: preparationSignal })
        } catch (error) {
          if (!preparationSignal.aborted) {
            if (error instanceof Error && 'code' in error && error.code === 'busy') {
              throw new AcpClientError('SESSION_BUSY', 'Workspace restoration is running')
            }
            throw error
          }
        } finally { rec.preparingPrompt = undefined }
        if (preparationSignal.aborted) {
          onEvent?.({ type: 'turn_finished', stopReason: 'cancelled' })
          return { stopReason: 'cancelled' }
        }
      }
      const result = await rec.client.prompt({
        sessionId: rec.info.acpSessionId,
        text,
        signal,
        onEvent: event => {
          if (event.type === 'config_option_update') this.applyConfigOptions(rec, event.configOptions)
          if (event.type === 'message_delta') replyText = (replyText + event.text).slice(0, 16_384)
          onEvent?.(event)
        },
      })
      await this.transcripts.append(rec.principalId, sessionId, text, replyText).catch(() => {
        this.ctx.logger?.warn?.('dsh-desktop-compat: ACP transcript could not be saved')
      })
      return result
    } finally {
      await finishCheckpoint?.().catch(() => this.ctx.logger?.warn?.('dsh-desktop-compat: workspace checkpoint unavailable'))
      rec.prompting = false
    }
  }

  cancelSession(sessionId: string): boolean {
    const rec = this.activeSessions.get(this.sessionKey(sessionId))
    if (!rec) return false
    if (rec.preparingPrompt) rec.preparingPrompt.abort()
    else rec.client.cancel(rec.info.acpSessionId)
    return true
  }

  async closeSession(sessionId: string): Promise<boolean> {
    const key = this.sessionKey(sessionId)
    const rec = this.activeSessions.get(key)
    if (!rec) return false
    this.activeSessions.delete(key)
    rec.preparingPrompt?.abort()
    await rec.client.close()
    return true
  }

  async dispose(): Promise<void> {
    this.probeLifetime.abort(new AcpClientError('PROBE_CANCELLED', 'ACP agent manager has closed'))
    const closingProbes = this.probes.close()
    const closing = [...this.activeSessions.values()].map(record => {
      record.preparingPrompt?.abort()
      return record.client.close()
    })
    this.activeSessions.clear()
    await Promise.allSettled([closingProbes, ...closing])
  }
}
