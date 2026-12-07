import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, isAgentLoopRequest, type TokenUsage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { SkillLookupOptions, SkillProvider, SkillProviderControl, SkillSummary } from '@deepseek-ai/dsh-skill'

const provider = 'desktop-skill-trials'
const invocation = { userInvocable: true, modelInvocable: false }

interface SkillReference {
  name: string
  version: number
  digest: string
  revision: number
  description: string
}

interface TrialClaim {
  marker: string
  reference: SkillReference
}

interface TrialStep {
  signal: AbortSignal
  claims: Map<string, TrialClaim>
  outgoing?: { inputIds: Set<UserMessage['id']>; instructions: { message: UserMessage; claim: TrialClaim }[] }
}

interface TrialAgent {
  registration?: ReturnType<Context['inject']>
  control?: SkillProviderControl
  step?: TrialStep
}

export interface SkillReleaseSource {
  hasActiveTrial?(sessionId: string): Promise<boolean>
  catalog(sessionId: string): Promise<SkillReference[] | undefined>
  load(sessionId: string, reference: Omit<SkillReference, 'description'>): Promise<{ skill: SkillReference; body: string } | undefined>
  recordTrialUse?(sessionId: string, evidence: SkillTrialUseEvidence): Promise<void>
  subscribe(listener: () => void): () => void
}

export interface SkillTrialUseEvidence {
  id: string
  references: Omit<SkillReference, 'description'>[]
  inputIds: string[]
  inputRequestIds: string[]
  startedAt: number
  finishedAt: number
  outcome: 'completed' | 'cancelled' | 'failed'
  provider: string
  model: string
  usage?: TokenUsage
}

function matchesReference(skill: SkillReference, reference: SkillReference): boolean {
  return skill.name === reference.name && skill.version === reference.version
    && skill.digest === reference.digest && skill.revision === reference.revision
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function copyUsage({ inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens }: TokenUsage): TokenUsage | undefined {
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return undefined
  return {
    inputTokens, outputTokens,
    ...(isTokenCount(totalTokens) ? { totalTokens } : {}),
    ...(isTokenCount(cacheReadTokens) ? { cacheReadTokens } : {}),
    ...(isTokenCount(cacheWriteTokens) ? { cacheWriteTokens } : {}),
    ...(isTokenCount(reasoningTokens) ? { reasoningTokens } : {}),
  }
}

function metadata(skill: SkillReference): SkillSummary {
  return { name: skill.name, description: skill.description, source: 'custom', provider, invocation }
}

function makeProvider(registry: Context['skills'], agent: Agent, source: SkillReleaseSource, control: SkillProviderControl, entry: TrialAgent): SkillProvider {
  const sessionId = String(agent.session.id)
  async function existingSkills({ cwd, signal }: SkillLookupOptions) {
    const inherited = await registry.snapshot({ cwd, signal, scope: scopeParentOf(agent) })
    return inherited.complete ? new Set(inherited.skills.filter(skill => skill.provider !== provider).map(skill => skill.name)) : undefined
  }
  return {
    name: provider,
    async list(options) {
      if (control.signal.aborted) return { candidates: [], complete: false }
      const skills = await source.catalog(sessionId)
      options.signal?.throwIfAborted()
      if (skills === undefined || control.signal.aborted) return { candidates: [], complete: false }
      if (skills.length === 0) return []
      const existing = await existingSkills(options)
      options.signal?.throwIfAborted()
      const candidates = existing === undefined ? [] : skills.filter(skill => !existing.has(skill.name)).map(skill => ({
        ...metadata(skill), rank: Number.MAX_SAFE_INTEGER, locator: skill,
      }))
      // A local request and a paired request can address the same Agent. The
      // registry's cwd/Agent cache cannot represent the current Desktop grant.
      return { candidates: control.signal.aborted ? [] : candidates, complete: false }
    },
    async get(candidate, options) {
      const step = entry.step
      if (control.signal.aborted || step === undefined || step.outgoing !== undefined || options.signal !== step.signal) return undefined
      const existing = await existingSkills(options)
      if (existing === undefined || existing.has(candidate.name)) return undefined
      options.signal?.throwIfAborted()
      if (control.signal.aborted || entry.step !== step) return undefined
      // The SDK resolves the user's slash gesture and formats this opaque
      // marker. The pre-step wrapper withholds that message from the log.
      const reference = candidate.locator as SkillReference
      const claim = { marker: `dsh-trial:${randomUUID()}`, reference }
      step.claims.set(candidate.name, claim)
      return { ...metadata(reference), content: claim.marker }
    },
  }
}

function isRemoteUser(message: UserMessage): boolean {
  return message.source.kind === 'user' && 'principal' in message.source && message.source.principal !== undefined
}

function trialClaim(message: UserMessage, step: TrialStep): TrialClaim | undefined {
  const { source } = message
  if (source.kind !== 'skill-invocation' || source.form !== 'instructions') return undefined
  const claim = step.claims.get(source.name)
  return claim !== undefined && message.content.some(block => block.type === 'text' && block.text.includes(claim.marker))
    ? claim : undefined
}

export function installSkillReleaseProviders(ctx: Context, source: SkillReleaseSource) {
  const agents = new Map<Agent, TrialAgent>()
  let active = true
  async function recordTrialUse(sessionId: string, evidence: SkillTrialUseEvidence) {
    try {
      await source.recordTrialUse?.(sessionId, evidence)
    } catch {
      ctx.logger?.warn?.('dsh-desktop-compat: could not record private skill trial use')
    }
  }
  const attach = (agent: Agent) => {
    const existing = agents.get(agent)
    if (existing) return existing
    const entry: TrialAgent = {}
    entry.registration = agent.ctx.inject(['skills'], sessionCtx => {
      const registry = sessionCtx.skills
      const unregister = registry.registerProvider(control => {
        entry.control = control
        return makeProvider(registry, agent, source, control, entry)
      })
      return () => {
        entry.control = undefined
        unregister()
      }
    })
    agents.set(agent, entry)
    return entry
  }
  const ensureProvider = async (agent: Agent) => {
    if (!active) return
    try {
      // A live Agent can be found before its serial creation listeners run.
      await attach(agent).registration?.await()
    } catch {
      ctx.logger?.warn?.('dsh-desktop-compat: could not register skill trials for the session')
    }
  }
  ctx.on('agent/created', ({ agent }) => {
    void ensureProvider(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => { agents.delete(agent) })
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    const entry = agents.get(agent)
    if (entry === undefined) return next()
    entry.step = undefined
    const userInput = messages.filter(message => message.source.kind === 'user')
    if (userInput.length === 0 || userInput.some(isRemoteUser)) return next()
    const step: TrialStep = { signal, claims: new Map() }
    entry.step = step
    try {
      const decision = await next()
      if (decision.kind !== 'enter') {
        entry.step = undefined
        return decision
      }
      const inputIds = new Set(userInput.map(message => message.id))
      const instructions: NonNullable<TrialStep['outgoing']>['instructions'] = []
      const admitted = decision.messages.filter(message => {
        const claim = trialClaim(message, step)
        if (claim === undefined) return true
        instructions.push({ message, claim })
        return false
      })
      const admittedInputIds = new Set(admitted.filter(message => message.source.kind === 'user' && inputIds.has(message.id)).map(message => message.id))
      if (instructions.length > 0 && admittedInputIds.size > 0 && !admitted.some(isRemoteUser)) {
        step.outgoing = { inputIds: admittedInputIds, instructions }
      } else {
        entry.step = undefined
      }
      return instructions.length > 0 ? { ...decision, messages: admitted } : decision
    } catch (error) {
      entry.step = undefined
      throw error
    }
  }, { prepend: true })
  ctx.on('llm/stream', async function* (request, next) {
    const agent = !active || request.sessionId === undefined || !isAgentLoopRequest(request) ? undefined : ctx.agents.get(request.sessionId)
    const entry = agent && agents.get(agent)
    const control = entry?.control
    const step = entry?.step
    const outgoing = step?.outgoing
    if (!agent || !entry || !control || control.signal.aborted || !step || !outgoing || request.signal !== step.signal) {
      yield* next()
      return
    }
    const matchedInputs = request.messages.filter((message): message is UserMessage => message.role === 'user'
      && message.source?.kind === 'user' && message.id !== undefined && outgoing.inputIds.has(message.id))
    if (matchedInputs.length === 0 || matchedInputs.some(isRemoteUser)) {
      yield* next()
      return
    }
    entry.step = undefined
    const sessionId = String(request.sessionId)
    const currentSource = () => active && agents.get(agent) === entry && entry.control === control && !control.signal.aborted
    let resolved: { message: UserMessage; claim: TrialClaim; body: string }[] = []
    try {
      for (const instruction of outgoing.instructions) {
        if (!currentSource()) break
        step.signal.throwIfAborted()
        const loaded = await source.load(sessionId, instruction.claim.reference)
        step.signal.throwIfAborted()
        if (loaded && matchesReference(loaded.skill, instruction.claim.reference)) resolved.push({ ...instruction, body: loaded.body })
      }
      if (currentSource() && resolved.length > 0 && outgoing.instructions.length > 1) {
        // A later load may have observed revoked access or a version change.
        // Check all previously loaded references against the same current view.
        const current = await source.catalog(sessionId)
        step.signal.throwIfAborted()
        resolved = current === undefined ? [] : resolved.filter(({ claim }) => current.some(skill => matchesReference(skill, claim.reference)))
      }
    } catch {
      step.signal.throwIfAborted()
      resolved = []
      ctx.logger?.warn?.('dsh-desktop-compat: could not load private skill trials for the session')
    }
    if (resolved.length === 0 || !currentSource()) {
      yield* next()
      return
    }
    const instructions = resolved.map(({ message, claim, body }) => createUserMessage({
      source: message.source,
      content: message.content.map(block => block.type === 'text'
        ? { ...block, text: block.text.replaceAll(claim.marker, () => body) } : block),
    }))
    // Short-circuit with a detached provider request so the usual outbound
    // middleware still applies. The frozen AgentLoop request is unchanged.
    const detached = { ...request, messages: [...request.messages, ...instructions] }
    if (typeof source.recordTrialUse !== 'function') {
      yield* this.stream(detached)
      return
    }

    const references = new Map<string, Omit<SkillReference, 'description'>>()
    for (const { claim: { reference: { name, version, digest, revision } } } of resolved) {
      references.set(name, { name, version, digest, revision })
    }
    const inputIds = new Set<string>()
    const inputRequestIds = new Set<string>()
    for (const { id, source: input } of matchedInputs) {
      inputIds.add(id)
      if ('rpcId' in input && typeof input.rpcId === 'string' && input.rpcId.length > 0) inputRequestIds.add(input.rpcId)
    }
    const startedAt = Date.now()
    let terminal: Pick<SkillTrialUseEvidence, 'outcome' | 'finishedAt'> | undefined
    let usage: TokenUsage | undefined
    let exhausted = false
    try {
      for await (const chunk of this.stream(detached)) {
        // SDK usage reports are snapshots, including the separate cache counts.
        if (chunk.type === 'usage') usage = copyUsage(chunk.usage)
        if (chunk.type === 'finish') {
          const outcome = step.signal.aborted || chunk.reason.kind === 'aborted' ? 'cancelled'
            : chunk.reason.kind === 'error' ? 'failed' : 'completed'
          terminal = { outcome, finishedAt: Date.now() }
        }
        yield chunk
      }
      exhausted = true
    } catch (error) {
      terminal = { outcome: step.signal.aborted ? 'cancelled' : 'failed', finishedAt: Date.now() }
      throw error
    } finally {
      if (currentSource()) {
        const outcome = terminal?.outcome ?? (step.signal.aborted || !exhausted ? 'cancelled' : 'failed')
        void recordTrialUse(sessionId, {
          id: randomUUID(), references: [...references.values()], inputIds: [...inputIds], inputRequestIds: [...inputRequestIds],
          startedAt, finishedAt: Math.max(startedAt, terminal?.finishedAt ?? Date.now()), outcome,
          provider: detached.provider, model: detached.model, ...(usage === undefined ? {} : { usage }),
        })
      }
    }
  }, { prepend: true })
  for (const agent of ctx.agents.list()) void ensureProvider(agent)
  const unsubscribe = source.subscribe(() => {
    // Invalidation on one live registration refreshes the whole registry.
    const registered = Array.from(agents.values()).find(entry => entry.control && !entry.control.signal.aborted)
    registered?.control?.invalidate()
  })
  return {
    ensureProvider,
    async dispose() {
      active = false
      unsubscribe()
      const pending = [...agents.values()].map(({ registration }) => registration?.dispose())
      agents.clear()
      await Promise.all(pending)
    },
  }
}
