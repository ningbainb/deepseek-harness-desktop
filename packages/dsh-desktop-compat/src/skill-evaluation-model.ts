import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { FinishReason, LlmCallConfig, ModelModality, PreparedLlmCall, StreamChunk, TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'community-skill-evaluation': true
  }
}

const artifactGraders = Object.freeze(['calendar-ics', 'book-epub'] as const)
type ArtifactGrader = typeof artifactGraders[number]

interface EvaluationSample {
  prompt: string
  skill?: string
  grader?: ArtifactGrader
  signal: AbortSignal
  canDispatch?: () => boolean | Promise<boolean>
}

interface EvaluationCompletion {
  outcome: 'stop' | 'truncated' | 'failed' | 'cancelled'
  text?: string
  calendarArguments?: string
  epubArguments?: string
  usage?: TokenUsage
  controlsDigest?: string
}

const TOOL_PREVIEW_MAX_BYTES = 16 * 1024
const CALENDAR_PREVIEW_MAX_EVENTS = 4
const EPUB_PREVIEW_MAX_CHAPTERS = 4
const TOOL_PREVIEW_MAX_FILENAME = 240
type BoundedStringFields = Record<string, { type: 'string'; maxLength: number }>
const calendarEventFields: BoundedStringFields = {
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
      filename: { type: 'string', maxLength: TOOL_PREVIEW_MAX_FILENAME, description: 'A single filename ending in .ics.' },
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

const epubBookFields: BoundedStringFields = {
  title: { type: 'string', maxLength: 512 },
  author: { type: 'string', maxLength: 512 },
  language: { type: 'string', maxLength: 48 },
}
const epubChapterFields: BoundedStringFields = {
  title: { type: 'string', maxLength: 512 },
  body: { type: 'string', maxLength: 4096 },
}
const epubPreview: ToolSchema = {
  name: 'utility_kit',
  description: 'Create an EPUB 3 book preview in one call. The local evaluation captures the generated book and ends with that call. Supply the chapter titles and their complete plain text in reading order. Use a BCP 47 language tag when specified.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['operation', 'book'],
    properties: {
      operation: { type: 'string', enum: ['epub'] },
      filename: { type: 'string', maxLength: TOOL_PREVIEW_MAX_FILENAME, description: 'A single filename ending in .epub.' },
      book: { type: 'object', additionalProperties: false, required: ['title', 'chapters'], properties: {
        ...epubBookFields,
        chapters: { type: 'array', minItems: 1, maxItems: EPUB_PREVIEW_MAX_CHAPTERS,
          items: { type: 'object', additionalProperties: false, required: ['title', 'body'], properties: epubChapterFields },
        },
      } },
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

function hasBoundedStringFields(value: unknown, fields: BoundedStringFields, required: readonly string[]): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && required.every(key => Object.hasOwn(value, key))
    && Object.entries(value).every(([key, field]) => Object.hasOwn(fields, key)
      && typeof field === 'string' && field.length <= fields[key]!.maxLength)
}

function hasPreviewFilename(value: object): boolean {
  return !('filename' in value) || (typeof value.filename === 'string' && Buffer.byteLength(value.filename) <= TOOL_PREVIEW_MAX_FILENAME)
}

function hasCalendarCallShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('operation' in value) || value.operation !== 'ics' || !('events' in value)
    || Object.keys(value).some(key => key !== 'operation' && key !== 'events' && key !== 'filename')) return false
  if (!hasPreviewFilename(value)) return false
  const { events } = value
  return Array.isArray(events) && events.length >= 1 && events.length <= CALENDAR_PREVIEW_MAX_EVENTS
    && events.every((event: unknown) => hasBoundedStringFields(event, calendarEventFields, ['summary', 'start']))
}

function hasEpubCallShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('operation' in value) || value.operation !== 'epub' || !('book' in value)
    || Object.keys(value).some(key => key !== 'operation' && key !== 'book' && key !== 'filename') || !hasPreviewFilename(value)) return false
  const { book } = value
  if (typeof book !== 'object' || book === null || !('chapters' in book)) return false
  const { chapters, ...metadata } = book
  return hasBoundedStringFields(metadata, epubBookFields, ['title'])
    && Array.isArray(chapters) && chapters.length >= 1 && chapters.length <= EPUB_PREVIEW_MAX_CHAPTERS
    && chapters.every((chapter: unknown) => hasBoundedStringFields(chapter, epubChapterFields, ['title', 'body']))
}

interface ToolPreview {
  schema: ToolSchema
  argumentsField: 'calendarArguments' | 'epubArguments'
  hasCallShape(value: unknown): boolean
}

const toolPreviews: Record<ArtifactGrader, ToolPreview> = {
  'calendar-ics': { schema: calendarPreview, argumentsField: 'calendarArguments', hasCallShape: hasCalendarCallShape },
  'book-epub': { schema: epubPreview, argumentsField: 'epubArguments', hasCallShape: hasEpubCallShape },
}

function toolCallArguments(completed: string, deltas: string, hasCallShape: ToolPreview['hasCallShape']): string | undefined {
  if (Buffer.byteLength(completed) > TOOL_PREVIEW_MAX_BYTES) return undefined
  try {
    const value: unknown = JSON.parse(completed)
    if (!hasCallShape(value)) return undefined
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

async function collectToolEvaluation(
  prepared: PreparedLlmCall, sample: EvaluationSample, signal: AbortSignal, controlsDigest: string, preview: ToolPreview,
): Promise<EvaluationCompletion> {
  let usage: TokenUsage | undefined
  let finish: FinishReason['kind'] | undefined
  let invalidOutput = false
  let call: { index: number; id?: string; deltas: string; completed?: string } | undefined
  const otherIndexes = new Set<number>()
  try {
    signal.throwIfAborted()
    for await (const chunk of evaluationStream(prepared, sample, signal, [structuredClone(preview.schema)])) {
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
        if ((chunk.name !== undefined && chunk.name !== preview.schema.name)
          || (call.id !== undefined && chunk.id !== '' && call.id !== chunk.id)
          || call.deltas.length + chunk.argumentsDelta.length > TOOL_PREVIEW_MAX_BYTES) {
          invalidOutput = true
          continue
        }
        if (chunk.id !== '') call.id = chunk.id
        call.deltas += chunk.argumentsDelta
        if (Buffer.byteLength(call.deltas) > TOOL_PREVIEW_MAX_BYTES) invalidOutput = true
      } else if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        const { block } = chunk
        if (block.name !== preview.schema.name || !block.id || (call.id !== undefined && call.id !== block.id)) invalidOutput = true
        else call.completed = toolCallArguments(block.arguments, call.deltas, preview.hasCallShape)
        if (call.completed === undefined) invalidOutput = true
      }
    }
    signal.throwIfAborted()
  } catch { return { outcome: signal.aborted ? 'cancelled' : 'failed', usage, controlsDigest } }
  if (finish === 'aborted') return { outcome: 'cancelled', usage, controlsDigest }
  if (finish === 'max-tokens') return { outcome: 'truncated', usage, controlsDigest }
  if (invalidOutput || finish !== 'tool-calls' || call?.completed === undefined) return { outcome: 'failed', usage, controlsDigest }
  return { outcome: 'stop', [preview.argumentsField]: call.completed, usage, controlsDigest }
}

interface EvaluationProviderGeneration {
  nonce: string
  configuration: string | undefined
  invalidation: AbortController
  models?: ReadonlySet<string>
}

export function createSkillEvaluationModel(ctx: Context) {
  const { llm } = ctx
  const lifetime = new AbortController()
  const fingerprintKey = randomBytes(32)
  const modelGenerations = new Map<string, EvaluationProviderGeneration>()

  function revoke(provider: string) {
    const previous = modelGenerations.get(provider)
    modelGenerations.delete(provider)
    previous?.invalidation.abort()
  }

  ctx.effect(() => () => lifetime.abort(), 'dsh-desktop-compat: cancel skill evaluations on unload')
  ctx.on('llm/adapters-updated', () => {
    for (const provider of [...modelGenerations.keys()]) revoke(provider)
  })
  ctx.on('llm/models-updated', revoke)

  function configurationFingerprint(provider: string): string | undefined {
    try {
      const declaration = llm.listConfigurableProviders().find(entry => entry.provider === provider)
      if (!declaration) return 'registered'
      const settings = ctx.get('settings' as never, false) as { get(namespace: string): unknown } | undefined
      if (!settings) return undefined
      let profile = settings.get(declaration.settingsNs)
      for (const key of declaration.settingsPath) {
        profile = profile && typeof profile === 'object' && Object.hasOwn(profile, key)
          ? (profile as Record<string, unknown>)[key] : undefined
      }
      const configuredKey = profile && typeof profile === 'object' ? (profile as Record<string, unknown>).apiKeyEnv : undefined
      const environmentNames = new Set([...(declaration.baseURLEnv ?? []), ...(declaration.nativeAuth?.env ?? []),
        ...(typeof configuredKey === 'string' ? [configuredKey] : [])])
      const environment = [...environmentNames].sort().map(name => [name, process.env[name]])
      // The profile may contain credentials. Its process-local fingerprint is
      // separate from the opaque generation identity written to a receipt.
      return createHmac('sha256', fingerprintKey).update(JSON.stringify([declaration, profile, environment])).digest('hex')
    } catch { return undefined }
  }

  function currentGeneration(provider: string): EvaluationProviderGeneration | undefined {
    if (lifetime.signal.aborted || !providers().includes(provider)) {
      revoke(provider)
      return undefined
    }
    const configuration = configurationFingerprint(provider)
    const active = modelGenerations.get(provider)
    if (active && active.configuration === configuration) return active
    revoke(provider)
    const next = { nonce: randomUUID(), configuration, invalidation: new AbortController() }
    modelGenerations.set(provider, next)
    return next
  }

  const providers = () => llm.listProviders().map(provider => provider.id)

  function authorizationKey(provider: string, model: string): string | undefined {
    const generation = currentGeneration(provider)
    if (generation?.configuration === undefined || !generation.models?.has(model)) return undefined
    return createHash('sha256').update(JSON.stringify([generation.nonce, provider, model])).digest('hex')
  }

  async function models(provider: string, signal = AbortSignal.timeout(12_000)): Promise<string[]> {
    signal.throwIfAborted()
    const generation = currentGeneration(provider)
    if (!generation) return []
    const active = AbortSignal.any([signal, generation.invalidation.signal, lifetime.signal])
    const listing = await waitForCatalog(llm.listModels(provider), active)
    if (currentGeneration(provider) !== generation) return []
    const supported = listing.filter(model => supportsText(model.inputModalities)).map(model => model.id)
    const catalog = new Set(supported)
    if (generation.models && !isDeepStrictEqual(generation.models, catalog)) {
      revoke(provider)
      modelGenerations.set(provider, { nonce: randomUUID(), configuration: generation.configuration,
        invalidation: new AbortController(), models: catalog })
    } else generation.models = catalog
    return supported
  }

  async function prepare(provider: string, model: string, maxTokens: number, signal: AbortSignal) {
    if (!(await models(provider, signal)).includes(model)) throw new Error('skill-evaluation-model-unavailable')
    const generation = currentGeneration(provider)
    if (!generation?.models?.has(model)) throw new Error('skill-evaluation-model-unavailable')
    const changed = new AbortController()
    const invalidated = AbortSignal.any([lifetime.signal, generation.invalidation.signal, changed.signal])
    const preparing = AbortSignal.any([signal, invalidated])
    preparing.throwIfAborted()
    const config = { provider, model, maxTokens }
    let first: PreparedLlmCall | undefined = await llm.prepareCall(config, preparing)
    if (currentGeneration(provider) !== generation) throw new Error('skill-evaluation-model-unavailable')
    preparing.throwIfAborted()
    if (!supportsText(first.inputModalities) || first.config.maxTokens === undefined || first.config.maxTokens > maxTokens) {
      throw new Error('skill-evaluation-model-unavailable')
    }
    const preparedAuthorization = authorizationKey(provider, model)
    preparing.throwIfAborted()
    const frozenControls = controlDigest(first.config)
    let comparisonMode: ArtifactGrader | 'text' | undefined
    return { invalidated, authorizationKey: preparedAuthorization, async complete(sample: EvaluationSample): Promise<EvaluationCompletion> {
      const active = AbortSignal.any([sample.signal, invalidated])
      try {
        if (currentGeneration(provider) !== generation) changed.abort()
        active.throwIfAborted()
        const mode = sample.grader ?? 'text'
        if (comparisonMode !== undefined && mode !== comparisonMode) {
          changed.abort()
          return { outcome: 'failed' }
        }
        comparisonMode = mode
        const prepared = first ?? await llm.prepareCall(config, active)
        first = undefined
        if (currentGeneration(provider) !== generation) changed.abort()
        active.throwIfAborted()
        if (!supportsText(prepared.inputModalities) || controlDigest(prepared.config) !== frozenControls) {
          changed.abort()
          return { outcome: 'failed' }
        }
        // Admission and SDK preparation can both wait while the device state changes.
        if (sample.canDispatch !== undefined) {
          if (!await sample.canDispatch()) return { outcome: 'cancelled' }
          if (currentGeneration(provider) !== generation) changed.abort()
          active.throwIfAborted()
        }
        if (mode !== 'text') {
          const preview = toolPreviews[mode]
          const toolControls = createHash('sha256').update(JSON.stringify([frozenControls, preview.schema])).digest('hex')
          return await collectToolEvaluation(prepared, sample, active, toolControls, preview)
        }
        return await collectEvaluation(prepared, sample, active, frozenControls)
      } catch { return { outcome: active.aborted ? 'cancelled' : 'failed' } }
    } }
  }

  return { artifactGraders, providers, models, authorizationKey, prepare }
}
