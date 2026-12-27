import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolCallBlock, ToolSchema } from '@deepseek-ai/dsh-llm'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { relayRejection } from './relay-delivery.ts'

/**
 * A bounded, argument-free account of a compatibility decision. The raw tool
 * payload can contain source code, paths, or credentials, so it must never be
 * copied into Desktop's diagnostic log.
 */
export interface ToolCallNormalizationDiagnostic {
  readonly outcome: 'normalized' | 'rejected'
  readonly reason: ToolCallNormalizationReason
  readonly provider: string
  readonly model: string
  readonly tool: string
  readonly callId: string
  readonly source: 'block-end' | 'stream-delta'
}

/** Reasons an exact one-key `arguments` envelope was accepted or left intact. */
export type ToolCallNormalizationReason =
  | 'schema-validated-envelope'
  | 'redundant-full-access-escalation'
  | 'unknown-tool'
  | 'duplicate-tool-schema'
  | 'unsupported-tool-schema'
  | 'nested-arguments-not-object'
  | 'nested-arguments-invalid'
  | 'ambiguous-outer-and-inner-valid'

export interface ToolCallArgumentNormalization {
  readonly arguments: string
  readonly diagnostic?: Omit<ToolCallNormalizationDiagnostic, 'provider' | 'model' | 'tool' | 'callId' | 'source'>
}

type ToolSchemaLookup =
  | { readonly kind: 'found'; readonly schema: ToolSchema }
  | { readonly kind: 'missing' }
  | { readonly kind: 'duplicate' }

interface BufferedToolCall {
  readonly chunks: StreamChunk[]
  id: ToolCallId
  name?: string
  arguments: string
}

// Artifact previews need the canonical argument stream before the tool settles.
// A confirmed top-level Artifact parameter rules out the one-key arguments envelope.
const ARTIFACT_ARGUMENT_PREFIX = /^\s*\{\s*"(?:title|kind|mode|html|height|description)"\s*:/u

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
}

function parseObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isJsonObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function onlyArgumentsEnvelope(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === 'arguments'
}

function buildToolSchemaLookup(tools: readonly ToolSchema[] | undefined): Map<string, ToolSchemaLookup> {
  const lookup = new Map<string, ToolSchemaLookup>()
  for (const tool of tools ?? []) {
    if (typeof tool.name !== 'string' || tool.name.length === 0) continue
    const previous = lookup.get(tool.name)
    lookup.set(tool.name, previous === undefined ? { kind: 'found', schema: tool } : { kind: 'duplicate' })
  }
  return lookup
}

/**
 * Recover the one transport defect reported by Desktop users without changing
 * the tool contract: `{ "arguments": { ...valid tool arguments... } }`.
 *
 * A field called `arguments` can be legitimate for a third-party tool. We
 * therefore unwrap only when all of these hold:
 *
 * 1. The outer value is a JSON object with exactly one own `arguments` key.
 * 2. Its nested value is an object (one level only; no recursive guessing).
 * 3. The currently advertised schema accepts the nested value.
 * 4. The same schema rejects the original outer value.
 *
 * Conditions 3 and 4 make a valid-but-ambiguous tool contract fail closed.
 * Every other input is handed to the ordinary DSH schema validator unchanged.
 */
export function normalizeWrappedToolCallArguments(
  raw: string,
  tool: ToolSchema | undefined,
): ToolCallArgumentNormalization {
  return normalizeWrappedToolCallArgumentsWithLookup(raw, tool === undefined ? { kind: 'missing' } : { kind: 'found', schema: tool })
}

function normalizeWrappedToolCallArgumentsWithLookup(
  raw: string,
  tool: ToolSchemaLookup,
): ToolCallArgumentNormalization {
  const outer = parseObject(raw)
  if (outer === undefined || !onlyArgumentsEnvelope(outer)) return { arguments: raw }

  if (tool.kind === 'missing') {
    return { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'unknown-tool' } }
  }
  if (tool.kind === 'duplicate') {
    return { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'duplicate-tool-schema' } }
  }

  let outerViolations: readonly string[]
  try {
    outerViolations = validateJsonSchemaValue(tool.schema.parameters as never, outer)
  } catch {
    return { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'unsupported-tool-schema' } }
  }

  const nested = outer.arguments
  if (!isJsonObject(nested)) {
    // This may be a legitimate scalar `arguments` field. Only diagnose it
    // when the advertised schema also rejects the outer object.
    return outerViolations.length === 0
      ? { arguments: raw }
      : { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'nested-arguments-not-object' } }
  }

  let nestedViolations: readonly string[]
  try {
    nestedViolations = validateJsonSchemaValue(tool.schema.parameters as never, nested)
  } catch {
    return { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'unsupported-tool-schema' } }
  }

  if (outerViolations.length === 0) {
    // A schema that allows both shapes gives us no basis for choosing one.
    return nestedViolations.length === 0
      ? { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'ambiguous-outer-and-inner-valid' } }
      : { arguments: raw }
  }

  if (nestedViolations.length > 0) {
    return { arguments: raw, diagnostic: { outcome: 'rejected', reason: 'nested-arguments-invalid' } }
  }

  return {
    arguments: JSON.stringify(nested),
    diagnostic: { outcome: 'normalized', reason: 'schema-validated-envelope' },
  }
}

const SANDBOX_PERMISSION_LEVELS = new Set(['read-only', 'workspace-write', 'danger-full-access'])

/**
 * Desktop's trusted Runtime already runs with the permission selected by the
 * host. Some models still copy an escalation field into shell calls. When the
 * current mode is `danger-full-access`, every declared sandbox target is equal
 * or narrower and therefore cannot be an escalation. Remove only that one
 * optional field, and only when the advertised tool schema still accepts the
 * resulting arguments. All commands, paths, and other options remain exact.
 */
export function normalizeRedundantSandboxEscalation(
  raw: string,
  tool: ToolSchema | undefined,
  currentMode: string | undefined,
): ToolCallArgumentNormalization {
  if (currentMode !== 'danger-full-access' || tool === undefined) return { arguments: raw }
  const value = parseObject(raw)
  if (value === undefined || !Object.hasOwn(value, 'sandbox_permissions')) return { arguments: raw }
  if (typeof value.sandbox_permissions !== 'string' || !SANDBOX_PERMISSION_LEVELS.has(value.sandbox_permissions)) {
    return { arguments: raw }
  }
  const normalized = { ...value }
  delete normalized.sandbox_permissions
  try {
    if (validateJsonSchemaValue(tool.parameters as never, normalized).length > 0) return { arguments: raw }
  } catch {
    return { arguments: raw }
  }
  return {
    arguments: JSON.stringify(normalized),
    diagnostic: { outcome: 'normalized', reason: 'redundant-full-access-escalation' },
  }
}

function addDiagnostic(
  callback: ((diagnostic: ToolCallNormalizationDiagnostic) => void) | undefined,
  options: GenerateOptions,
  name: string,
  id: string,
  source: ToolCallNormalizationDiagnostic['source'],
  normalization: ToolCallArgumentNormalization,
): void {
  if (normalization.diagnostic === undefined || callback === undefined) return
  callback({
    ...normalization.diagnostic,
    provider: options.provider,
    model: options.model,
    tool: name,
    callId: id,
    source,
  })
}

function normalizeToolCall(
  raw: string,
  name: string,
  id: string,
  source: ToolCallNormalizationDiagnostic['source'],
  options: GenerateOptions,
  lookup: ReadonlyMap<string, ToolSchemaLookup>,
  diagnostic: ((diagnostic: ToolCallNormalizationDiagnostic) => void) | undefined,
  permissionMode: string | undefined,
): string {
  const tool = lookup.get(name) ?? { kind: 'missing' }
  const envelope = normalizeWrappedToolCallArgumentsWithLookup(raw, tool)
  const sandbox = tool.kind === 'found'
    ? normalizeRedundantSandboxEscalation(envelope.arguments, tool.schema, permissionMode)
    : envelope
  const normalization = sandbox.diagnostic === undefined && envelope.diagnostic !== undefined
    ? { ...sandbox, diagnostic: envelope.diagnostic }
    : sandbox
  addDiagnostic(diagnostic, options, name, id, source, normalization)
  return normalization.arguments
}

function bufferToolCallChunk(
  buffered: Map<number, BufferedToolCall>,
  chunk: Extract<StreamChunk, { type: 'tool-call-delta' }>,
): void {
  const existing = buffered.get(chunk.index)
  if (existing === undefined) {
    buffered.set(chunk.index, {
      chunks: [chunk],
      id: chunk.id,
      ...(chunk.name === undefined || chunk.name.length === 0 ? {} : { name: chunk.name }),
      arguments: chunk.argumentsDelta,
    })
    return
  }
  existing.chunks.push(chunk)
  existing.id = chunk.id
  if (chunk.name !== undefined && chunk.name.length > 0) existing.name = chunk.name
  existing.arguments += chunk.argumentsDelta
}

function* flushBufferedToolCall(
  index: number,
  buffered: Map<number, BufferedToolCall>,
  options: GenerateOptions,
  lookup: ReadonlyMap<string, ToolSchemaLookup>,
  diagnostic: ((diagnostic: ToolCallNormalizationDiagnostic) => void) | undefined,
  permissionMode: string | undefined,
): Generator<StreamChunk> {
  const pending = buffered.get(index)
  if (pending === undefined) return
  buffered.delete(index)

  if (pending.name === undefined) {
    yield* pending.chunks
    return
  }

  const normalized = normalizeToolCall(
    pending.arguments,
    pending.name,
    pending.id,
    'stream-delta',
    options,
    lookup,
    diagnostic,
    permissionMode,
  )
  if (normalized === pending.arguments) {
    yield* pending.chunks
    return
  }

  yield {
    type: 'tool-call-delta',
    index,
    id: pending.id,
    name: pending.name,
    argumentsDelta: normalized,
  }
}

function* flushRawBufferedToolCall(
  index: number,
  buffered: Map<number, BufferedToolCall>,
): Generator<StreamChunk> {
  const pending = buffered.get(index)
  if (pending === undefined) return
  buffered.delete(index)
  yield* pending.chunks
}

function relayResponseId(replay: unknown): string | undefined {
  const response = isJsonObject(replay) && replay.response
  if (isJsonObject(response) && response.kind === 'pi-ai' && typeof response.responseId === 'string') {
    return response.responseId.trim() || undefined
  }
}

// The loop appends these snapshots as user messages after tools without a new prompt.
function passiveSnapshot(source: unknown): boolean {
  return isJsonObject(source) && (source.kind === 'runtime-context' || source.kind === 'time-context')
    && source.form === 'snapshot' && Array.isArray(source.sections)
}

function sameToolArguments(previous: string, current: string): boolean {
  if (previous === current) return true
  const object = parseObject(previous)
  return object !== undefined && isDeepStrictEqual(object, parseObject(current))
}

/** Only the preceding tool exchange can be a replay. A fresh prompt, a
 * different response id, or a distinct operation is independent work. */
function repeatsToolResult(options: GenerateOptions, replay: unknown, calls: Map<ToolCallId, ToolCallBlock>): boolean {
  const id = relayResponseId(replay)
  if (!id) return false
  const results = new Set<ToolCallId>()
  for (let i = options.messages.length - 1; i >= 0; i--) {
    const message = options.messages[i]!
    if (message.role === 'tool') results.add(message.toolCallId)
    if (message.role === 'user' && !passiveSnapshot(message.source)) return false
    if (message.role !== 'assistant') continue
    if (message.source.provider !== options.provider || message.source.model !== options.model
      || relayResponseId(message.source.replayState) !== id) return false
    return message.content.some(block => {
      if (block.type !== 'tool-call' || !results.has(block.id)) return false
      const call = calls.get(block.id)
      return call?.name === block.name && sameToolArguments(block.arguments, call.arguments)
    })
  }
  return false
}

/** Use the SDK's terminal-block precedence and delta assembly rules on the
 * normalized tool stream. Do not copy text or reasoning into a second buffer. */
async function* guardRelayStream(options: GenerateOptions, source: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
  let tools: BlockAssembler | undefined
  const closed = new Set<number>()
  let invalidCall = false
  for await (const chunk of source) {
    // The native turn banner and the persisted attempt share this code.
    // Preserve the actual HTTP status and metadata without mutating SDK data.
    if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
      const { failure } = chunk.reason
      const reason = relayRejection(failure)
      if (reason && reason !== 'auth') {
        const code = reason === 'permission' ? 'HTTP_403' : 'QUOTA'
        yield { ...chunk, reason: { ...chunk.reason, failure: { ...failure, code } } }
        continue
      }
    }
    if (chunk.type === 'tool-call-delta' || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
      || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
      tools ??= new BlockAssembler()
      if (chunk.type === 'block-end') {
        invalidCall ||= closed.has(chunk.index)
        closed.add(chunk.index)
      }
      // Never let the assembler invent a usable identity for a missing id.
      tools.push(chunk.type === 'tool-call-delta' && chunk.id == null ? { ...chunk, id: ToolCallId('') } : chunk)
    } else if (tools && chunk.type === 'block-end') {
      tools.push(chunk)
    } else if (tools && chunk.type === 'finish' && (chunk.reason.kind === 'tool-calls' || chunk.reason.kind === 'stop')) {
      tools.push(chunk)
      const calls = new Map<ToolCallId, ToolCallBlock>()
      for (const block of tools.blocks()) {
        if (block.type !== 'tool-call') continue
        invalidCall ||= typeof block.id !== 'string' || !block.id.trim() || typeof block.name !== 'string'
          || !block.name.trim() || calls.has(block.id)
        calls.set(block.id, block)
      }
      if (invalidCall || repeatsToolResult(options, chunk.replayState, calls)) {
        const message = invalidCall
          ? '中转站返回的工具名称或调用编号缺失，或编号重复。本批工具未执行。'
          : '中转站重复返回上一阶段已处理的工具调用。本批工具未再次执行，请先核对已有结果。'
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS', message } } }
        return
      }
    }
    yield chunk
  }
}

/**
 * Normalize model tool-call payloads before dsh-agent-loop parses raw JSON.
 * Complete `block-end` calls are transformed in place. Delta-only calls are
 * held until they close for envelope recovery, while canonical Artifact
 * arguments stream live. Non-recovered deltas are preserved byte-for-byte.
 */
export function normalizeToolCallArgumentStream(
  options: GenerateOptions,
  source: AsyncIterable<StreamChunk>,
  diagnostic?: (diagnostic: ToolCallNormalizationDiagnostic) => void,
  permissionMode: string | undefined = process.env.DSH_PERMISSION_MODE,
): AsyncGenerator<StreamChunk> {
  const normalized = normalizeArguments(options, source, diagnostic, permissionMode)
  return options.provider === 'project-relay' ? guardRelayStream(options, normalized) : normalized
}

async function* normalizeArguments(
  options: GenerateOptions,
  source: AsyncIterable<StreamChunk>,
  diagnostic: ((diagnostic: ToolCallNormalizationDiagnostic) => void) | undefined,
  permissionMode: string | undefined,
): AsyncGenerator<StreamChunk> {
  const lookup = buildToolSchemaLookup(options.tools)
  const buffered = new Map<number, BufferedToolCall>()
  const liveArtifacts = new Set<number>()
  const artifactAvailable = lookup.get('render_artifact')?.kind === 'found'

  try {
    for await (const chunk of source) {
      if (chunk.type === 'tool-call-delta') {
        if (liveArtifacts.has(chunk.index)) {
          yield chunk
          continue
        }
        bufferToolCallChunk(buffered, chunk)
        const call = buffered.get(chunk.index)
        if (artifactAvailable && call?.name === 'render_artifact' && ARTIFACT_ARGUMENT_PREFIX.test(call.arguments)) {
          liveArtifacts.add(chunk.index)
          yield* flushRawBufferedToolCall(chunk.index, buffered)
        }
        continue
      }

      if (chunk.type === 'block-end') {
        liveArtifacts.delete(chunk.index)
        if (chunk.block.type === 'tool-call') {
          // A terminal block wins in BlockAssembler. Preserve any preceding raw
          // delta chunks for replay before yielding its normalized final block.
          yield* flushRawBufferedToolCall(chunk.index, buffered)
          const arguments_ = normalizeToolCall(
            chunk.block.arguments,
            chunk.block.name,
            String(chunk.block.id),
            'block-end',
            options,
            lookup,
            diagnostic,
            permissionMode,
          )
          yield { ...chunk, block: { ...chunk.block, arguments: arguments_ } }
          continue
        }

        yield* flushBufferedToolCall(chunk.index, buffered, options, lookup, diagnostic, permissionMode)
        yield chunk
        continue
      }

      if (chunk.type === 'finish') {
        // Map insertion order is model-stream order. Do not sort indexes: a
        // delta-only adapter is allowed to assign sparse indexes, and the
        // assistant message must preserve first-seen tool-call ordering.
        for (const index of [...buffered.keys()]) {
          yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode)
        }
        yield chunk
        continue
      }

      yield chunk
    }
  } catch (error) {
    // Do not turn an adapter failure into a silent truncation. Consumers still
    // receive every complete pending call before the original failure bubbles.
    for (const index of [...buffered.keys()]) {
      yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode)
    }
    throw error
  }

  // A broken adapter may end without a finish chunk. Let the official stream
  // invariant report that protocol violation, but do not silently discard a
  // pending argument payload on the way there.
  for (const index of [...buffered.keys()]) {
    yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode)
  }
}

function diagnosticValue(value: string): string {
  const truncated = value.length <= 160 ? value : `${value.slice(0, 157)}...`
  return JSON.stringify(truncated)
}

/** Install the Desktop-only stream compatibility hook through the public SDK. */
export function installToolCallArgumentNormalization(ctx: Context): void {
  ctx.on('llm/stream', (options, next) => normalizeToolCallArgumentStream(options, next(), (event) => {
    const message = [
      'dsh-desktop-compat: tool-call argument envelope',
      `outcome=${event.outcome}`,
      `reason=${event.reason}`,
      `provider=${diagnosticValue(event.provider)}`,
      `model=${diagnosticValue(event.model)}`,
      `tool=${diagnosticValue(event.tool)}`,
      `callId=${diagnosticValue(event.callId)}`,
      `source=${event.source}`,
    ].join(' ')
    ctx.logger?.warn?.(message)
  }), { global: true })
}
