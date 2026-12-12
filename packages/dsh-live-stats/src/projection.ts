import { z } from 'zod'
// Type-only: pulls the session-projection map table (merge-extensible) so the
// liveTokenUsage projection key registers against it (augmentation lives in
// @deepseek-ai/dsh-token-meter/projection).
import type {} from '@deepseek-ai/dsh-session-projection/types'
import { expandAssistantStream } from '@deepseek-ai/dsh-llm'
import type { AssistantStreamRecord, Message, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SurfaceEvent } from '@deepseek-ai/dsh-session'
import { isSurfaceEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { LiveTokenUsageProjection, TokenUsageProjection } from '@deepseek-ai/dsh-token-meter/client'
import {
  estimateContentTokens,
  estimateHeaderTokens,
  estimateMessageTokens,
  estimateSystemMessageTokens,
  estimateTextBlockTokens,
  estimateToolCallBlockTokens,
} from './estimator.ts'
import type { EstimatorSpec } from './estimator.ts'
import { estimateTokenCost, resolvePricingConfig } from './pricing.ts'
import type { PricingSpec } from './pricing.ts'

export type { LiveTokenUsageProjection } from '@deepseek-ai/dsh-token-meter/client'

const zeroBuckets = (): TokenUsageProjection => ({
  uncachedInputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
})

const bucketsFrom = (usage: TokenUsage): TokenUsageProjection => ({
  uncachedInputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  cacheReadTokens: usage.cacheReadTokens ?? 0,
  cacheWriteTokens: usage.cacheWriteTokens ?? 0,
})

const addReplacing = (
  totals: TokenUsageProjection,
  previous: TokenUsageProjection | undefined,
  next: TokenUsageProjection,
): TokenUsageProjection => ({
  uncachedInputTokens: totals.uncachedInputTokens - (previous?.uncachedInputTokens ?? 0) + next.uncachedInputTokens,
  outputTokens: totals.outputTokens - (previous?.outputTokens ?? 0) + next.outputTokens,
  cacheReadTokens: totals.cacheReadTokens - (previous?.cacheReadTokens ?? 0) + next.cacheReadTokens,
  cacheWriteTokens: totals.cacheWriteTokens - (previous?.cacheWriteTokens ?? 0) + next.cacheWriteTokens,
})

const projectionSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  estimated: z.boolean(),
  tokensPerSecond: z.number().nonnegative().optional(),
  peakTokensPerSecond: z.number().nonnegative().optional(),
  estimatedCost: z.number().nonnegative().optional(),
  costCurrency: z.literal('CNY').optional(),
  pricePeriod: z.enum(['peak', 'offpeak']).optional(),
}).strict() as unknown as z.ZodType<LiveTokenUsageProjection>

const tokenBucketsSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
}).strict()

type OutputBlock =
  | { kind: 'text'; characters: number }
  | { kind: 'reasoning'; characters: number }
  | { kind: 'tool-call'; nameCharacters: number; argumentCharacters: number }
  | { kind: 'fixed'; tokens: number }

interface OutputRateSample {
  time: number
  tokens: number
}

const ROLLING_OUTPUT_WINDOW_MS = 1_000
const ROLLING_OUTPUT_ALGORITHM_VERSION = 2

interface ActiveStep {
  turn: number
  step: number
  attemptEnded?: boolean
  buckets: TokenUsageProjection
  exact: boolean
  reasoningTokens?: number
  blocks: Record<string, OutputBlock>
  /** Running sum of the per-block estimates of every non-undefined block. */
  pricedTokens: number
  /** Count of non-undefined blocks (guards the role overhead and zero case). */
  pricedBlocks: number
  /** Positive estimated output increments paired with their event times. */
  outputSamples: OutputRateSample[]
  /** Last streamed output estimate used to calculate the next increment. */
  streamOutputTokens: number
  /** Most recent valid rolling one-second output rate. */
  rollingTokensPerSecond?: number
  /** Maximum rolling one-second output rate observed in this step. */
  peakTokensPerSecond?: number
  firstOutputTime?: number
  latestOutputTime?: number
}

interface SettledSample {
  turn: number
  step: number
  buckets: TokenUsageProjection
  estimated: boolean
  reasoningTokens?: number
  /** Last measured throughput; carried across rate-less steps. */
  tokensPerSecond?: number
  /** Maximum rolling one-second output rate observed in this step. */
  peakTokensPerSecond?: number
  /** Distinguishes the rolling metric from the legacy elapsed-average metric. */
  rateAlgorithmVersion?: number
}

interface SurfaceShadowPrice {
  start: number
  end: number
  tokens: number
}

function surfaceShadowPrice(event: SessionEvent): SurfaceShadowPrice | null {
  const candidate = event as unknown as {
    type?: unknown
    data?: { shadowedRange?: { start?: unknown; end?: unknown }; shadowedTokenCount?: unknown }
  }
  if (candidate.type !== 'compaction/summary' && candidate.type !== 'compaction/prune') return null
  const start = candidate.data?.shadowedRange?.start
  const end = candidate.data?.shadowedRange?.end
  const tokens = candidate.data?.shadowedTokenCount
  if (![start, end, tokens].every(Number.isSafeInteger)) return null
  if ((start as number) < 0 || (end as number) < (start as number) || (tokens as number) < 0) return null
  return { start: start as number, end: end as number, tokens: tokens as number }
}

/** Plain-JSON fold state persisted by the DSH 0.1.5 projection cache. */
export interface LiveTokenUsageState {
  settled: TokenUsageProjection
  settledEstimates: number
  last: SettledSample | null
  /** Surface message seq -> estimated tokens, kept in increasing seq order. */
  surface: Record<string, number>
  surfaceTokens: number
  /** Adjacent compaction price used when a historical replace range is absent. */
  surfaceClaim: SurfaceShadowPrice | null
  /** True after replay had to keep a historical surface replacement neutral. */
  surfaceEstimateDegraded: boolean
  headerTokens: number
  active: ActiveStep | null
}

type State = LiveTokenUsageState
type LiveTokenUsageProjectionDefinition = ProjectionDefinition<'liveTokenUsage', State> & {
  wire: NonNullable<ProjectionDefinition<'liveTokenUsage', State>['wire']>
}

const outputBlockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), characters: z.number().int().nonnegative() }).strict(),
  z.object({ kind: z.literal('reasoning'), characters: z.number().int().nonnegative() }).strict(),
  z.object({
    kind: z.literal('tool-call'),
    nameCharacters: z.number().int().nonnegative(),
    argumentCharacters: z.number().int().nonnegative(),
  }).strict(),
  z.object({ kind: z.literal('fixed'), tokens: z.number().int().nonnegative() }).strict(),
])

const sequenceKey = z.string().regex(/^(?:0|[1-9]\d*)$/u)
const sequenceTableSchema = z.record(sequenceKey, z.number().int().nonnegative())
const blockTableSchema = z.record(sequenceKey, outputBlockSchema)
const outputRateSampleSchema = z.object({
  time: z.number(),
  tokens: z.number().int().positive(),
}).strict()
const activeStepSchema = z.object({
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  attemptEnded: z.boolean().optional(),
  buckets: tokenBucketsSchema,
  exact: z.boolean(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  blocks: blockTableSchema,
  pricedTokens: z.number().int().nonnegative(),
  pricedBlocks: z.number().int().nonnegative(),
  outputSamples: z.array(outputRateSampleSchema).default([]),
  streamOutputTokens: z.number().int().nonnegative().default(0),
  rollingTokensPerSecond: z.number().nonnegative().optional(),
  peakTokensPerSecond: z.number().nonnegative().optional(),
  firstOutputTime: z.number().optional(),
  latestOutputTime: z.number().optional(),
}).strict()
const settledSampleSchema = z.object({
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  buckets: tokenBucketsSchema,
  estimated: z.boolean(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  tokensPerSecond: z.number().nonnegative().optional(),
  peakTokensPerSecond: z.number().nonnegative().optional(),
  rateAlgorithmVersion: z.number().int().positive().optional(),
}).strict()
const surfaceShadowPriceSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
}).strict()
const stateSchema = z.object({
  settled: tokenBucketsSchema,
  settledEstimates: z.number().int().nonnegative(),
  last: settledSampleSchema.nullable(),
  surface: sequenceTableSchema,
  surfaceTokens: z.number().int().nonnegative(),
  surfaceClaim: surfaceShadowPriceSchema.nullable(),
  surfaceEstimateDegraded: z.boolean(),
  headerTokens: z.number().int().nonnegative(),
  active: activeStepSchema.nullable(),
}).strict() as unknown as z.ZodType<LiveTokenUsageState>

function surfaceMessage(event: SurfaceEvent): Message {
  switch (event.type) {
    case 'system/message':
      return event.data.message
    case 'user/message':
      return event.data
    case 'assistant/message':
    case 'tool/result':
    case 'developer/message':
      return event.data.message
  }
}

function applySurface(
  state: State,
  event: SurfaceEvent,
  spec: EstimatorSpec,
): Pick<State, 'surface' | 'surfaceTokens' | 'surfaceClaim' | 'surfaceEstimateDegraded'> {
  const message = surfaceMessage(event)
  const tokens = event.type === 'system/message'
    ? estimateSystemMessageTokens(message, spec)
    : estimateMessageTokens(message, spec)
  if (event.surfaceOp === 'append') {
    state.surface[event.seq] = tokens
    return {
      surface: state.surface,
      surfaceTokens: state.surfaceTokens + tokens,
      surfaceClaim: null,
      surfaceEstimateDegraded: state.surfaceEstimateDegraded,
    }
  }
  const operation = event.surfaceOp
  const rangePresent = Object.hasOwn(state.surface, operation.startSeq)
    && Object.hasOwn(state.surface, operation.endSeq)
    && operation.startSeq <= operation.endSeq
  if (!rangePresent) {
    // Old sessions can name endpoints this optional estimator did not retain.
    // Consume an adjacent compaction price when available; otherwise keep the
    // scalar total neutral. In both cases history remains readable.
    const claim = state.surfaceClaim
    const priced = claim !== null
      && claim.start === operation.startSeq
      && claim.end === operation.endSeq
    for (const sequence of Object.keys(state.surface)) {
      const seq = Number(sequence)
      if (seq >= operation.startSeq && seq <= operation.endSeq) delete state.surface[sequence]
    }
    state.surface[event.seq] = tokens
    return {
      surface: state.surface,
      surfaceTokens: priced
        ? Math.max(0, state.surfaceTokens - claim.tokens + tokens)
        : state.surfaceTokens,
      surfaceClaim: null,
      surfaceEstimateDegraded: true,
    }
  }
  // Integer object keys enumerate in increasing order. This keeps the state
  // plain JSON for DSH 0.1.5 checkpoint persistence without losing the early exit.
  let removed = 0
  for (const sequence of Object.keys(state.surface)) {
    const seq = Number(sequence)
    if (seq < operation.startSeq) continue
    if (seq > operation.endSeq) break
    removed += state.surface[sequence] ?? 0
    delete state.surface[sequence]
  }
  state.surface[event.seq] = tokens
  return {
    surface: state.surface,
    surfaceTokens: state.surfaceTokens - removed + tokens,
    surfaceClaim: null,
    surfaceEstimateDegraded: state.surfaceEstimateDegraded,
  }
}

/** Per-block token contribution used by the incremental output pricing. */
function blockEstimate(block: OutputBlock, spec: EstimatorSpec): number {
  switch (block.kind) {
    case 'text':
    case 'reasoning':
      return estimateTextBlockTokens(block.characters, spec)
    case 'tool-call':
      return estimateToolCallBlockTokens(block.nameCharacters, block.argumentCharacters, spec)
    case 'fixed':
      return block.tokens
  }
}

/** Rewrite one block slot and fold the estimate delta into the active sums. */
function writeBlock(
  active: ActiveStep,
  index: number,
  previous: OutputBlock | undefined,
  next: OutputBlock,
  spec: EstimatorSpec,
): void {
  active.pricedTokens += blockEstimate(next, spec) - (previous === undefined ? 0 : blockEstimate(previous, spec))
  if (previous === undefined) active.pricedBlocks += 1
  active.blocks[index] = next
}

/** Mutate the active step in place for one stream chunk.
 * @param active - the active step whose blocks slot and priced sums are updated.
 * @param chunk - the stream delta to apply.
 * @param spec - resolved estimator settings.
 * @returns true when the chunk changed a block (no-ops return false untouched).
 */
function applyOutputChunk(active: ActiveStep, chunk: StreamChunk, spec: EstimatorSpec): boolean {
  switch (chunk.type) {
    case 'text-delta': {
      if (chunk.text === '') return false
      const previous = active.blocks[chunk.index]
      writeBlock(active, chunk.index, previous, {
        kind: 'text',
        characters: (previous?.kind === 'text' ? previous.characters : 0) + chunk.text.length,
      }, spec)
      return true
    }
    case 'reasoning-delta': {
      if (chunk.text === '') return false
      const previous = active.blocks[chunk.index]
      writeBlock(active, chunk.index, previous, {
        kind: 'reasoning',
        characters: (previous?.kind === 'reasoning' ? previous.characters : 0) + chunk.text.length,
      }, spec)
      return true
    }
    case 'tool-call-delta': {
      if (chunk.name === undefined && chunk.argumentsDelta === '') return false
      const previous = active.blocks[chunk.index]
      writeBlock(active, chunk.index, previous, {
        kind: 'tool-call',
        nameCharacters: chunk.name?.length ?? (previous?.kind === 'tool-call' ? previous.nameCharacters : 0),
        argumentCharacters: (previous?.kind === 'tool-call' ? previous.argumentCharacters : 0)
          + chunk.argumentsDelta.length,
      }, spec)
      return true
    }
    case 'block-end': {
      const previous = active.blocks[chunk.index]
      writeBlock(active, chunk.index, previous, { kind: 'fixed', tokens: estimateContentTokens([chunk.block], spec) }, spec)
      return true
    }
    default:
      return false
  }
}

/** Add one positive streamed-output delta and recompute the rolling one-second rate. */
function addRollingOutputSample(step: ActiveStep, time: number, tokens: number): void {
  if (!Number.isFinite(time) || !Number.isSafeInteger(tokens) || tokens <= 0) return

  // Session event timestamps are millisecond timestamps. Normalizing here also
  // coalesces sub-millisecond timestamps emitted by synthetic/test sources.
  const sampleTime = Math.floor(time)
  const last = step.outputSamples[step.outputSamples.length - 1]
  if (last !== undefined && sampleTime < last.time) return

  if (last !== undefined && sampleTime === last.time) {
    const mergedTokens = last.tokens + tokens
    if (!Number.isSafeInteger(mergedTokens)) return
    last.tokens = mergedTokens
  } else {
    step.outputSamples.push({ time: sampleTime, tokens })
  }

  const cutoff = sampleTime - ROLLING_OUTPUT_WINDOW_MS
  while (step.outputSamples.length > 0 && step.outputSamples[0].time < cutoff) {
    step.outputSamples.shift()
  }

  let rollingTokens = 0
  for (const sample of step.outputSamples) {
    rollingTokens += sample.tokens
  }
  if (!Number.isSafeInteger(rollingTokens) || rollingTokens <= 0) return

  step.rollingTokensPerSecond = rollingTokens
  step.peakTokensPerSecond = Math.max(step.peakTokensPerSecond ?? 0, rollingTokens)
}

function beginRequest(turn: number, step: number, input: number): ActiveStep {
  return {
    turn, step, buckets: { ...zeroBuckets(), uncachedInputTokens: input },
    exact: false, blocks: {}, pricedTokens: 0, pricedBlocks: 0, outputSamples: [], streamOutputTokens: 0,
  }
}

/** Ignore empty adapter placeholders consistently in both the live view and the ledger. */
export function hasReportedTokens(usage: TokenUsage | undefined): usage is TokenUsage {
  if (!usage) return false
  const counts = [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0]
  return counts.every(count => Number.isSafeInteger(count) && count >= 0) && counts.some(count => count > 0)
}

function exactStep(step: ActiveStep, usage: TokenUsage): ActiveStep {
  if (!hasReportedTokens(usage)) return step
  const buckets = bucketsFrom(usage)
  const reasoning = usage.reasoningTokens
  return {
    ...step,
    buckets,
    exact: true,
    reasoningTokens: typeof reasoning === 'number' && Number.isSafeInteger(reasoning)
      && reasoning >= 0 && reasoning <= usage.outputTokens ? reasoning : undefined,
    // The exact usage supersedes every block priced from streamed deltas;
    // retain only the exact buckets so later deltas cannot re-estimate.
    blocks: {},
    pricedTokens: 0,
    pricedBlocks: 0,
    outputSamples: step.outputSamples ?? [],
    streamOutputTokens: step.streamOutputTokens ?? step.buckets.outputTokens,
  }
}

interface LegacyAssistantChunkEvent {
  type: 'assistant/chunk'
  time: number
  data: {
    turn: number
    step: number
    chunk: StreamChunk
  }
}

function legacyAssistantChunk(event: SessionEvent): LegacyAssistantChunkEvent | undefined {
  return (event as { type: string }).type === 'assistant/chunk'
    ? event as unknown as LegacyAssistantChunkEvent
    : undefined
}

/** Fold one compact durable model stream with its original chunk timestamps. */
function applyAssistantStream(
  initial: ActiveStep,
  stream: readonly AssistantStreamRecord[],
  spec: EstimatorSpec,
): { active: ActiveStep; changed: boolean } {
  let active = initial
  let changed = false
  for (const { time, chunk } of expandAssistantStream(stream)) {
    if (chunk.type === 'usage') {
      active = exactStep(active, chunk.usage)
      changed = true
      continue
    }
    if (active.exact || !applyOutputChunk(active, chunk, spec)) continue
    changed = true
    const previousStreamTokens = active.streamOutputTokens ?? active.buckets.outputTokens
    const tokens = active.pricedBlocks === 0 ? 0 : active.pricedTokens + spec.roleOverhead
    active.buckets = { ...active.buckets, outputTokens: tokens }
    active.streamOutputTokens = tokens
    const increment = tokens - previousStreamTokens
    if (increment > 0) addRollingOutputSample(active, time, increment)
    if (tokens > 0) {
      if (active.firstOutputTime === undefined) active.firstOutputTime = time
      active.latestOutputTime = time
    }
  }
  return { active, changed }
}

function residentRate(last: SettledSample | null): number | undefined {
  // Old state can contain the elapsed-average rate but has no rolling metric
  // version. Do not let that stale value re-enter the UI or ledger.
  if (last?.rateAlgorithmVersion !== ROLLING_OUTPUT_ALGORITHM_VERSION) return
  return last.tokensPerSecond
}

function residentPeak(last: SettledSample | null): number | undefined {
  if (last?.rateAlgorithmVersion !== ROLLING_OUTPUT_ALGORITHM_VERSION) return
  return last.peakTokensPerSecond
}

function view(state: State, pricing: PricingSpec, showCost: boolean): LiveTokenUsageProjection {
  const active = state.active
  const previous = active !== null
    && state.last?.turn === active.turn
    && state.last.step === active.step
    ? state.last
    : undefined
  const buckets = active === null
    ? state.settled
    : addReplacing(state.settled, previous?.buckets, active.buckets)
  const estimates = state.settledEstimates
    - (previous?.estimated === true ? 1 : 0)
    + (active !== null && !active.exact ? 1 : 0)
  // Resident throughput: once any step measured a rate, keep reporting it.
  // Without the fallback the row drops out between output bursts (an active
  // step before its first chunk) and after a rate-less step settles — the
  // stats band must not flicker while the other groups stay put.
  const rate = active === null
    ? residentRate(state.last)
    : active.rollingTokensPerSecond ?? residentRate(state.last)
  const peak = active === null
    ? residentPeak(state.last)
    : active.peakTokensPerSecond ?? residentPeak(state.last)
  const cost = showCost ? estimateTokenCost(buckets, pricing) : undefined
  return {
    ...buckets,
    estimated: estimates > 0 || state.surfaceEstimateDegraded,
    ...(rate === undefined ? {} : { tokensPerSecond: rate }),
    ...(peak === undefined ? {} : { peakTokensPerSecond: peak }),
    ...(cost === undefined ? {} : {
      estimatedCost: cost.amount,
      costCurrency: 'CNY',
      pricePeriod: cost.period,
    }),
  }
}

/** Create the replayable live usage projection consumed by DSH Web and the TPS row.
 * @param spec - resolved estimator settings for the fold.
 * @returns the replayable `liveTokenUsage` projection definition.
 */
export function createLiveTokenUsageProjectionDefinition(
  spec: EstimatorSpec,
  pricing: PricingSpec = resolvePricingConfig(),
  showCost = true,
): LiveTokenUsageProjectionDefinition {
  return {
    key: 'liveTokenUsage',
    stateSchema,
    init: () => ({
      settled: zeroBuckets(),
      settledEstimates: 0,
      last: null,
      surface: {},
      surfaceTokens: 0,
      surfaceClaim: null,
      surfaceEstimateDegraded: false,
      headerTokens: 0,
      active: null,
    }),
    apply: (state, event: SessionEvent) => {
      let next = state
      const shadowPrice = surfaceShadowPrice(event)
      if (shadowPrice !== null) {
        next = {
          ...next,
          surfaceClaim: shadowPrice,
        }
      } else if (!isSurfaceEvent(event) && next.surfaceClaim !== null) {
        next = { ...next, surfaceClaim: null }
      }
      const legacyChunk = legacyAssistantChunk(event)
      if (next.active?.attemptEnded && (event.type === 'assistant/attempt' || event.type === 'assistant/message'
        || legacyChunk !== undefined)) {
        // A failed call can have real provider usage. Retain it once and start
        // the retry with fresh counters, including when the route changes.
        const prior = next.active
        next = {
          ...next,
          settled: prior.exact ? addReplacing(next.settled, undefined, prior.buckets) : next.settled,
          active: {
            ...beginRequest(prior.turn, prior.step, next.headerTokens + next.surfaceTokens),
            ...(prior.peakTokensPerSecond === undefined ? {} : { peakTokensPerSecond: prior.peakTokensPerSecond }),
          },
        }
      }
      if (event.type === 'step/start') {
        next = {
          ...next,
          active: beginRequest(event.data.turn, event.data.step, state.headerTokens + state.surfaceTokens),
        }
      } else if (event.type === 'request/header') {
        const headerTokens = estimateHeaderTokens(event.data.header, spec)
        next = {
          ...next,
          headerTokens,
          ...(next.active === null || next.active.attemptEnded ? {} : {
            active: {
              ...next.active,
              buckets: {
                ...next.active.buckets,
                uncachedInputTokens: headerTokens + state.surfaceTokens,
              },
            },
          }),
        }
      } else if (legacyChunk !== undefined && next.active !== null) {
        const folded = applyAssistantStream(next.active, [{
          type: 'chunk',
          time: legacyChunk.time,
          chunk: legacyChunk.data.chunk,
        }], spec)
        if (folded.changed) next = { ...next, active: folded.active }
      } else if ((event.type === 'assistant/message' || event.type === 'assistant/attempt')
      && next.active !== null) {
        const folded = applyAssistantStream(next.active, event.data.stream, spec)
        next = {
          ...next,
          active: event.type === 'assistant/attempt'
            ? { ...folded.active, attemptEnded: true }
            : event.data.usage === undefined ? folded.active : exactStep(folded.active, event.data.usage),
        }
      } else if (event.type === 'step/end' && next.active !== null) {
        const active = next.active
        const rate = active.rollingTokensPerSecond
        const previousRate = residentRate(next.last)
        const resident = rate ?? previousRate
        const previous = next.last?.turn === active.turn && next.last.step === active.step
          ? next.last
          : undefined
        next = {
          ...next,
          settled: addReplacing(next.settled, previous?.buckets, active.buckets),
          settledEstimates: next.settledEstimates
          - (previous?.estimated === true ? 1 : 0)
          + (!active.exact ? 1 : 0),
          last: {
            turn: active.turn,
            step: active.step,
            buckets: active.buckets,
            estimated: !active.exact,
            ...(active.reasoningTokens === undefined ? {} : { reasoningTokens: active.reasoningTokens }),
            // Carry the last measured rate across a rate-less step instead of
            // clobbering it: the row stays resident (see view()).
            ...(resident === undefined ? {} : { tokensPerSecond: resident }),
            ...(active.peakTokensPerSecond === undefined ? {} : {
              peakTokensPerSecond: active.peakTokensPerSecond,
            }),
            rateAlgorithmVersion: ROLLING_OUTPUT_ALGORITHM_VERSION,
          },
          active: null,
        }
      } else if (event.type === 'turn/end'
      && event.data.reason.kind !== 'completed'
      && next.last?.turn === event.data.turn
      && next.last.estimated) {
        next = {
          ...next,
          settled: addReplacing(next.settled, next.last.buckets, zeroBuckets()),
          settledEstimates: next.settledEstimates - 1,
          last: null,
        }
      }

      if (isSurfaceEvent(event)) next = { ...next, ...applySurface(next, event, spec) }
      return next
    },
    wire: {
      viewSchema: projectionSchema,
      view: state => view(state, pricing, showCost),
    },
    stateVersion: 6,
  }
}
