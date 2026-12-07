import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { LlmCallConfig, ModelModality, PreparedLlmCall, TokenUsage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'community-skill-evaluation': true
  }
}

interface EvaluationSample {
  prompt: string
  skill?: string
  signal: AbortSignal
}

interface EvaluationCompletion {
  outcome: 'stop' | 'truncated' | 'failed' | 'cancelled'
  text?: string
  usage?: TokenUsage
  controlsDigest?: string
}

function supportsText(inputModalities?: readonly ModelModality[]): boolean {
  return inputModalities === undefined || inputModalities.includes('text')
}

function controlDigest({ provider, model, maxTokens, temperature, reasoningEffort, stop }: LlmCallConfig): string {
  return createHash('sha256').update(JSON.stringify([provider, model, maxTokens, temperature, reasoningEffort, stop])).digest('hex')
}

async function waitForCatalog<T>(listing: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([listing, new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

async function collectEvaluation(
  prepared: PreparedLlmCall, sample: EvaluationSample, signal: AbortSignal, controlsDigest: string,
): Promise<EvaluationCompletion> {
  let text = ''
  let usage: TokenUsage | undefined
  let invalidOutput = false
  let outcome: EvaluationCompletion['outcome'] = 'failed'
  try {
    signal.throwIfAborted()
    for await (const chunk of prepared.stream({
      ...prepared.config,
      ...(sample.skill === undefined ? {} : { system: sample.skill }),
      messages: [{ role: 'user', content: [{ type: 'text', text: sample.prompt }] }],
      tools: [], signal, purpose: 'community-skill-evaluation',
    })) {
      if (chunk.type === 'usage') usage = chunk.usage
      signal.throwIfAborted()
      if (chunk.type === 'text-delta' && !invalidOutput) {
        if (text.length + chunk.text.length > 12_000) invalidOutput = true
        else text += chunk.text
      }
      if (chunk.type === 'tool-call-delta' || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')) invalidOutput = true
      if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'aborted') outcome = 'cancelled'
        else if (!invalidOutput && chunk.reason.kind === 'stop') outcome = 'stop'
        else if (!invalidOutput && chunk.reason.kind === 'max-tokens') outcome = 'truncated'
      }
    }
  } catch { outcome = signal.aborted ? 'cancelled' : 'failed' }
  return { outcome, text: invalidOutput ? undefined : text, usage, controlsDigest }
}

export function createSkillEvaluationModel(ctx: Context) {
  const { llm } = ctx
  const lifetime = new AbortController()
  let registration = new AbortController()
  const modelGenerations = new Map<string, AbortController>()
  ctx.effect(() => () => lifetime.abort(), 'dsh-desktop-compat: cancel skill evaluations on unload')
  ctx.on('llm/adapters-updated', () => {
    const previous = registration
    registration = new AbortController()
    modelGenerations.clear()
    previous.abort()
  })
  ctx.on('llm/models-updated', provider => {
    const previous = modelGenerations.get(provider)
    modelGenerations.delete(provider)
    previous?.abort()
  })

  const providers = () => llm.listProviders().map(provider => provider.id)
  async function models(provider: string, signal = AbortSignal.timeout(12_000)): Promise<string[]> {
    signal.throwIfAborted()
    if (!providers().includes(provider)) return []
    const listing = await waitForCatalog(llm.listModels(provider), signal)
    return listing.filter(model => supportsText(model.inputModalities)).map(model => model.id)
  }

  async function prepare(provider: string, model: string, maxTokens: number, signal: AbortSignal) {
    const generation = modelGenerations.get(provider) ?? new AbortController()
    if (providers().includes(provider)) modelGenerations.set(provider, generation)
    const changed = new AbortController()
    const invalidated = AbortSignal.any([lifetime.signal, registration.signal, generation.signal, changed.signal])
    const preparing = AbortSignal.any([signal, invalidated])
    if (!(await models(provider, preparing)).includes(model)) throw new Error('skill-evaluation-model-unavailable')
    const config = { provider, model, maxTokens }
    let first: PreparedLlmCall | undefined = await llm.prepareCall(config, preparing)
    preparing.throwIfAborted()
    if (!supportsText(first.inputModalities) || first.config.maxTokens === undefined || first.config.maxTokens > maxTokens) {
      throw new Error('skill-evaluation-model-unavailable')
    }
    const frozenControls = controlDigest(first.config)
    return { invalidated, async complete(sample: EvaluationSample): Promise<EvaluationCompletion> {
      const active = AbortSignal.any([sample.signal, invalidated])
      try {
        active.throwIfAborted()
        const prepared = first ?? await llm.prepareCall(config, active)
        first = undefined
        active.throwIfAborted()
        if (!supportsText(prepared.inputModalities) || controlDigest(prepared.config) !== frozenControls) {
          changed.abort()
          return { outcome: 'failed' }
        }
        return await collectEvaluation(prepared, sample, active, frozenControls)
      } catch { return { outcome: active.aborted ? 'cancelled' : 'failed' } }
    } }
  }
  return { providers, models, prepare }
}
