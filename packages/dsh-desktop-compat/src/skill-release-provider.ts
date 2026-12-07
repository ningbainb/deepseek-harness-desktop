import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, isAgentLoopRequest, type UserMessage } from '@deepseek-ai/dsh-llm'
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
  subscribe(listener: () => void): () => void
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
      if (instructions.length > 0 && admitted.some(message => inputIds.has(message.id)) && !admitted.some(isRemoteUser)) {
        step.outgoing = { inputIds, instructions }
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
    const agent = request.sessionId === undefined || !isAgentLoopRequest(request) ? undefined : ctx.agents.get(request.sessionId)
    const entry = agent && agents.get(agent)
    const step = entry?.step
    const outgoing = step?.outgoing
    if (!entry || !step || !outgoing || request.signal !== step.signal
      || !request.messages.some(message => message.id !== undefined && outgoing.inputIds.has(message.id))) {
      yield* next()
      return
    }
    entry.step = undefined
    const sessionId = String(request.sessionId)
    let resolved: { message: UserMessage; claim: TrialClaim; body: string }[] = []
    for (const instruction of outgoing.instructions) {
      step.signal.throwIfAborted()
      const loaded = await source.load(sessionId, instruction.claim.reference)
      step.signal.throwIfAborted()
      if (loaded) resolved.push({ ...instruction, body: loaded.body })
    }
    if (resolved.length > 0 && outgoing.instructions.length > 1) {
      // A later load may have observed revoked access or a version change.
      // Check all previously loaded references against the same current view.
      const current = await source.catalog(sessionId)
      step.signal.throwIfAborted()
      resolved = current === undefined ? [] : resolved.filter(({ claim: { reference } }) => current.some(skill =>
        skill.name === reference.name && skill.version === reference.version
        && skill.digest === reference.digest && skill.revision === reference.revision,
      ))
    }
    if (resolved.length === 0 || !active) {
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
    yield* this.stream({ ...request, messages: [...request.messages, ...instructions] })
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
