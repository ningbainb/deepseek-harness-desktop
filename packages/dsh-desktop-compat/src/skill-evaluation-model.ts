import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { FinishReason, LlmCallConfig, ModelModality, PreparedLlmCall, StreamChunk, TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'community-skill-evaluation': true
  }
}

interface EvaluationSample {
  prompt: string
  skill?: string
  grader?: 'calendar-ics'
  signal: AbortSignal
}

interface EvaluationCompletion {
  outcome: 'stop' | 'truncated' | 'failed' | 'cancelled'
  text?: string
  calendarArguments?: string
  usage?: TokenUsage
  controlsDigest?: string
}

const CALENDAR_PREVIEW_MAX_BYTES = 16 * 1024
const CALENDAR_PREVIEW_MAX_EVENTS = 4
const CALENDAR_PREVIEW_MAX_FILENAME = 240
const calendarEventFields: Record<string, { type: 'string'; maxLength: number }> = {
  summary: { type: 'string', maxLength: 512 },
  start: { type: 'string', maxLength: 32 },
  end: { type: 'string', maxLength: 32 },
  description: { type: 'string', maxLength: 4096 },
  location: { type: 'string', maxLength: 512 },
}
const calendarPreview: ToolSchema = {
  name: 'utility_kit',
  description: 'Create an ICS calendar preview in one call. The local evaluation captures the ICS content and ends with that call. Use YYYY-MM-DD for all-day dates (end is exclusive) or a timezone-aware ISO date-time with Z or an explicit UTC offset.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['operation', 'events'],
    properties: {
      operation: { type: 'string', enum: ['ics'] },
      filename: { type: 'string', maxLength: CALENDAR_PREVIEW_MAX_FILENAME, description: 'A single filename ending in .ics.' },
      events: {
        type: 'array', minItems: 1, maxItems: CALENDAR_PREVIEW_MAX_EVENTS,
        items: {
          type: 'object', additionalProperties: false, required: ['summary', 'start'],
          properties: calendarEventFields,
        },
      },
    },
  },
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

function evaluationStream(prepared: PreparedLlmCall, sample: EvaluationSample, signal: AbortSignal, tools: ToolSchema[]) {
  return prepared.stream({
    ...prepared.config,
    ...(sample.skill === undefined ? {} : { system: sample.skill }),
    messages: [{ role: 'user', content: [{ type: 'text', text: sample.prompt }] }],
    tools, signal, purpose: 'community-skill-evaluation',
  })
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
    for await (const chunk of evaluationStream(prepared, sample, signal, [])) {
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

function hasCalendarCallShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('operation' in value) || value.operation !== 'ics' || !('events' in value)
    || Object.keys(value).some(key => key !== 'operation' && key !== 'events' && key !== 'filename')) return false
  if ('filename' in value && (typeof value.filename !== 'string' || Buffer.byteLength(value.filename) > CALENDAR_PREVIEW_MAX_FILENAME)) return false
  const { events } = value
  return Array.isArray(events) && events.length >= 1 && events.length <= CALENDAR_PREVIEW_MAX_EVENTS
    && events.every((event: unknown) => typeof event === 'object' && event !== null
      && Object.hasOwn(event, 'summary') && Object.hasOwn(event, 'start')
      && Object.entries(event).every(([key, field]) => Object.hasOwn(calendarEventFields, key)
        && typeof field === 'string' && field.length <= calendarEventFields[key]!.maxLength))
}

function calendarCallArguments(completed: string, deltas: string): string | undefined {
  if (Buffer.byteLength(completed) > CALENDAR_PREVIEW_MAX_BYTES) return undefined
  try {
    const value: unknown = JSON.parse(completed)
    if (!hasCalendarCallShape(value)) return undefined
    if (deltas === '') return completed
    // Some SDK adapters re-serialize arguments at block end. Preserve the original
    // JSON for grading only when it agrees with the completed block.
    return isDeepStrictEqual(JSON.parse(deltas), value) ? deltas : undefined
  } catch { return undefined }
}

function evaluationBlockType(chunk: Exclude<StreamChunk, { type: 'usage' | 'finish' }>) {
  switch (chunk.type) {
    case 'block-start': return chunk.blockType
    case 'block-end': return chunk.block.type
    case 'tool-call-delta': return 'tool-call'
    case 'text-delta': return 'text'
    case 'reasoning-delta': return 'reasoning'
  }
}

async function collectCalendarEvaluation(
  prepared: PreparedLlmCall, sample: EvaluationSample, signal: AbortSignal, controlsDigest: string,
): Promise<EvaluationCompletion> {
  let usage: TokenUsage | undefined
  let finish: FinishReason['kind'] | undefined
  let invalidOutput = false
  let call: { index: number; id?: string; deltas: string; completed?: string } | undefined
  const otherIndexes = new Set<number>()
  try {
    signal.throwIfAborted()
    for await (const chunk of evaluationStream(prepared, sample, signal, [structuredClone(calendarPreview)])) {
      if (chunk.type === 'usage') usage = chunk.usage
      signal.throwIfAborted()
      if (finish !== undefined) {
        invalidOutput = true
        continue
      }
      if (chunk.type === 'finish') {
        finish = chunk.reason.kind
        continue
      }
      if (chunk.type === 'usage' || invalidOutput) continue
      const { index } = chunk
      const blockType = evaluationBlockType(chunk)
      if (!Number.isSafeInteger(index) || index < 0 || blockType === undefined) {
        invalidOutput = true
        continue
      }
      if (blockType !== 'tool-call') {
        if (call?.index === index || (blockType !== 'text' && blockType !== 'reasoning')) invalidOutput = true
        else otherIndexes.add(index)
        continue
      }
      if (otherIndexes.has(index) || (call !== undefined && (call.index !== index || call.completed !== undefined || chunk.type === 'block-start'))) {
        invalidOutput = true
        continue
      }
      call ??= { index, deltas: '' }
      if (chunk.type === 'tool-call-delta') {
        if ((chunk.name !== undefined && chunk.name !== calendarPreview.name)
          || (call.id !== undefined && chunk.id !== '' && call.id !== chunk.id)
          || call.deltas.length + chunk.argumentsDelta.length > CALENDAR_PREVIEW_MAX_BYTES) {
          invalidOutput = true
          continue
        }
        if (chunk.id !== '') call.id = chunk.id
        call.deltas += chunk.argumentsDelta
        if (Buffer.byteLength(call.deltas) > CALENDAR_PREVIEW_MAX_BYTES) invalidOutput = true
      } else if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        const { block } = chunk
        if (block.name !== calendarPreview.name || !block.id || (call.id !== undefined && call.id !== block.id)) invalidOutput = true
        else call.completed = calendarCallArguments(block.arguments, call.deltas)
        if (call.completed === undefined) invalidOutput = true
      }
    }
    signal.throwIfAborted()
  } catch { return { outcome: signal.aborted ? 'cancelled' : 'failed', usage, controlsDigest } }
  if (finish === 'aborted') return { outcome: 'cancelled', usage, controlsDigest }
  if (finish === 'max-tokens') return { outcome: 'truncated', usage, controlsDigest }
  if (invalidOutput || finish !== 'tool-calls' || call?.completed === undefined) return { outcome: 'failed', usage, controlsDigest }
  return { outcome: 'stop', calendarArguments: call.completed, usage, controlsDigest }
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
    let calendarMode: boolean | undefined
    return { invalidated, async complete(sample: EvaluationSample): Promise<EvaluationCompletion> {
      const active = AbortSignal.any([sample.signal, invalidated])
      try {
        active.throwIfAborted()
        const calendar = sample.grader === 'calendar-ics'
        if (calendarMode !== undefined && calendar !== calendarMode) {
          changed.abort()
          return { outcome: 'failed' }
        }
        calendarMode = calendar
        const prepared = first ?? await llm.prepareCall(config, active)
        first = undefined
        active.throwIfAborted()
        if (!supportsText(prepared.inputModalities) || controlDigest(prepared.config) !== frozenControls) {
          changed.abort()
          return { outcome: 'failed' }
        }
        if (calendar) {
          const calendarControls = createHash('sha256').update(JSON.stringify([frozenControls, calendarPreview])).digest('hex')
          return await collectCalendarEvaluation(prepared, sample, active, calendarControls)
        }
        return await collectEvaluation(prepared, sample, active, frozenControls)
      } catch { return { outcome: active.aborted ? 'cancelled' : 'failed' } }
    } }
  }
  return { providers, models, prepare }
}
