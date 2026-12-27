import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { BlockAssembler, LlmAdapter, ToolCallId, createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolSchema } from '@deepseek-ai/dsh-llm'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

import {
  installToolCallArgumentNormalization,
  normalizeRedundantSandboxEscalation,
  normalizeToolCallArgumentStream,
  normalizeWrappedToolCallArguments,
} from '../src/tool-call-normalization.ts'
import type { ToolCallNormalizationDiagnostic } from '../src/tool-call-normalization.ts'

const PWSH_SCHEMA = {
  name: 'Pwsh',
  description: 'Run one PowerShell command with an operator-facing description.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      command: { type: 'string' },
      description: { type: 'string' },
    },
    required: ['command', 'description'],
  },
} satisfies ToolSchema

const ARTIFACT_SCHEMA = {
  name: 'render_artifact',
  description: 'Render an HTML artifact.',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string' }, kind: { type: 'string' }, html: { type: 'string' } },
    required: ['title', 'kind', 'html'],
  },
} satisfies ToolSchema

const VALID_PWSH_ARGUMENTS = {
  command: 'Get-ChildItem',
  description: 'List the working directory',
}

const PWSH_SANDBOX_SCHEMA = {
  ...PWSH_SCHEMA,
  parameters: {
    ...PWSH_SCHEMA.parameters,
    properties: {
      ...PWSH_SCHEMA.parameters.properties,
      sandbox_permissions: {
        type: 'string',
        enum: ['read-only', 'workspace-write', 'danger-full-access'],
      },
    },
  },
} satisfies ToolSchema

function request(tools: readonly ToolSchema[] = [PWSH_SCHEMA]): GenerateOptions {
  return {
    provider: 'fixture-provider',
    model: 'fixture-model',
    messages: [],
    tools: [...tools],
  }
}

async function collect(source: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of source) chunks.push(chunk)
  return chunks
}

async function* stream(chunks: readonly StreamChunk[]): AsyncGenerator<StreamChunk> {
  yield* chunks
}

function wrapped(value: unknown): string {
  return JSON.stringify({ arguments: value })
}

function exactToolCallStream(raw: string): StreamChunk[] {
  const id = ToolCallId('call-pwsh')
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: 'Pwsh', argumentsDelta: raw.slice(0, 12) },
    { type: 'tool-call-delta', index: 0, id, argumentsDelta: raw.slice(12) },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'Pwsh', arguments: raw } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

describe('relay tool identity at stream settlement', () => {
  const provider = 'project-relay'
  const model = 'fixture-model'
  const first = { type: 'tool-call' as const, id: ToolCallId('write-1'), name: 'Pwsh', arguments: '{"command":"first"}' }
  const other = { ...first, id: ToolCallId('write-2') }
  const replayState = { response: { kind: 'pi-ai', responseId: 'original' } }
  const assistant = createAssistantMessage({ source: { provider, model, replayState }, content: [first] })
  const result = createToolResultMessage({ callId: first.id, content: [{ type: 'text', text: 'ok' }], isError: false })
  const prefix: StreamChunk = { type: 'text-delta', index: 0, text: 'before the tool' }
  const usage: StreamChunk = { type: 'usage', usage: { inputTokens: 30, outputTokens: 5 } }
  const finish: StreamChunk = { type: 'finish', reason: { kind: 'tool-calls' }, replayState }
  const batch = (calls: typeof first[], last: StreamChunk = finish, messages: GenerateOptions['messages'] = [], route = provider) =>
    collect(normalizeToolCallArgumentStream({ ...request(), provider: route, messages }, stream([
      prefix, ...calls.map((block, i) => ({ type: 'block-end' as const, index: i + 1, block })), usage, last,
    ])))

  it.each([
    { ...other, id: ToolCallId('') }, { ...other, id: ToolCallId('  ') },
    { ...other, name: '' }, { ...other, name: '\t' }, first,
  ])('rejects the entire batch before any effect if an id or name is unusable (%#)', async invalid => {
    for (const kind of ['stop', 'tool-calls'] as const) {
      const chunks = await batch([first, invalid], { type: 'finish', reason: { kind } })
      expect(chunks[0]).toEqual(prefix)
      expect(chunks.at(-2)).toEqual(usage)
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
      expect(JSON.stringify(chunks.at(-1))).not.toContain(first.arguments)
    }
  })

  it('stops an exact replay of a completed tool and preserves distinct calls and new prompts', async () => {
    const history = [assistant, result]
    expect((await batch([first], finish, history)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect((await batch([other, first], finish, history)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    for (const calls of [[other], [{ ...first, arguments: '{}' }], [{ ...first, name: 'read' }]]) {
      expect((await batch(calls, finish, history)).at(-1)).toEqual(finish)
    }
    expect((await batch([first], finish, [...history, { role: 'user', content: [] }])).at(-1)).toEqual(finish)
    expect((await batch([first], finish, [assistant])).at(-1)).toEqual(finish)
    const next = { ...finish, replayState: { response: { kind: 'pi-ai', responseId: 'another' } } }
    expect((await batch([first], next, history)).at(-1)).toEqual(next)
    expect((await batch([first, other])).at(-1)).toEqual(finish)
  })

  it.each(['runtime-context', 'time-context'])('detects a replay across a passive %s snapshot only', async kind => {
    const sections = [{ name: 'plugin:chat-artifacts:recent', text: 'fixture' }]
    const context = (source: unknown) => createUserMessage({ source: source as never, content: [{ type: 'text', text: 'fixture' }] })
    const snapshot = context({ kind, form: 'snapshot', sections })
    const history = [assistant, result]
    const replay = await batch([first], finish, [...history, snapshot])
    expect(replay.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
    for (const source of [
      { kind: 'user' }, { kind: 'custom', form: 'snapshot', sections },
      { kind, form: 'instructions' }, { kind, form: 'snapshot' },
    ]) {
      expect((await batch([first], finish, [...history, context(source), snapshot])).at(-1)).toEqual(finish)
    }
  })

  it('compares the matching call by JSON object value, preserving array order and exact invalid strings', async () => {
    const replay = async (previous: string, current: string) => {
      const prior = createAssistantMessage({ source: { provider, model, replayState }, content: [{ ...first, arguments: previous }] })
      return (await batch([{ ...first, arguments: current }], finish, [prior, result])).at(-1)
    }
    const original = '{"options":{"a":1,"b":true},"steps":[1,2]}'
    expect(await replay(original, '{ "steps": [1,2], "options": {"b": true, "a": 1} }'))
      .toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
    expect(await replay(original, '{"steps":[2,1],"options":{"a":1,"b":true}}')).toEqual(finish)
    expect(await replay(original, '{"steps":[1,2],"options":{"a":"1","b":true}}')).toEqual(finish)
    expect(await replay('{bad', '{bad')).toMatchObject({ reason: { kind: 'error' } })
    expect(await replay('{bad', '{other')).toEqual(finish)
    expect(await replay('{bad', '{}')).toEqual(finish)
  })

  it('does not read old argument text when response, tool ID or name differ', async () => {
    const unread = { ...first, get arguments(): string { throw new Error('unexpected argument read') } }
    const history = [{ ...assistant, content: [unread] }, result]
    const next = { ...finish, replayState: { response: { kind: 'pi-ai', responseId: 'new' } } }
    expect((await batch([first], next, history)).at(-1)).toEqual(next)
    expect((await batch([other], finish, history)).at(-1)).toEqual(finish)
    expect((await batch([{ ...first, name: 'read' }], finish, history)).at(-1)).toEqual(finish)
  })

  const delta: StreamChunk = { type: 'tool-call-delta', index: 7, id: first.id, name: first.name, argumentsDelta: first.arguments }
  const relayStream = (chunks: StreamChunk[], messages: GenerateOptions['messages'] = []) =>
    collect(normalizeToolCallArgumentStream({ ...request([PWSH_SCHEMA, ARTIFACT_SCHEMA]), provider, messages }, stream(chunks)))

  it.each([
    ['AUTH', 403, 'insufficient_user_quota', 'QUOTA'],
    ['SERVER', 500, 'insufficient_token_quota', 'QUOTA'],
    ['RATE_LIMIT', 429, '用户额度不足', 'QUOTA'],
    ['AUTH', 403, 'access_denied', 'HTTP_403'],
    ['AUTH', 403, 'Invalid token', 'AUTH'],
    ['AUTH', 401, 'Invalid key', 'AUTH'],
    ['SERVER', 500, 'Server busy', 'SERVER'],
  ] as const)('reports %s %s %s accurately in the native turn error', async (code, status, message, expected) => {
    const failure = Object.freeze({ code, status, message })
    const last: StreamChunk = { type: 'finish', reason: { kind: 'error', failure } }
    expect(await relayStream([last])).toEqual([{ type: 'finish', reason: { kind: 'error', failure: { ...failure, code: expected } } }])
    expect(await collect(normalizeToolCallArgumentStream({ ...request(), provider: 'other' }, stream([last])))).toEqual([last])
    expect(failure.code).toBe(code)
  })

  it.each(['stop', 'tool-calls'] as const)('rejects a mixed batch with an incomplete or duplicate open tool on %s', async kind => {
    const last: StreamChunk = { type: 'finish', reason: { kind } }
    for (const invalid of [
      { ...delta, id: ToolCallId('') },
      { ...delta, id: ToolCallId('  ') },
      { ...delta, name: undefined },
      { ...delta, name: '  ' },
      { ...delta, id: other.id },
      { type: 'block-start' as const, index: 7, blockType: 'tool-call' as const },
    ]) {
      const parts: StreamChunk[] = [prefix, { type: 'block-end', index: 3, block: other }, usage, invalid]
      const actual = await relayStream([...parts, last])
      expect(actual.slice(0, -1)).toEqual(parts)
      expect(actual.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
    }
  })

  it('compares delta-only replays after argument normalization, including live artifact previews', async () => {
    const normalized = { ...first, arguments: JSON.stringify(VALID_PWSH_ARGUMENTS) }
    const wrappedDelta = { ...delta, argumentsDelta: wrapped(VALID_PWSH_ARGUMENTS) }
    const live = { ...first, name: 'render_artifact', arguments: '{"title":"fixture","kind":"html","html":"<h1>ok</h1>"}' }
    for (const [block, parts] of [
      [normalized, [wrappedDelta]],
      [live, [{ ...delta, name: live.name, argumentsDelta: live.arguments.slice(0, 16) },
        { ...delta, name: undefined, argumentsDelta: live.arguments.slice(16) }]],
    ] as const) {
      const events = [...parts, finish]
      const history = [{ ...assistant, content: [block] }, result]
      const failed = await relayStream(events, history)
      expect(failed.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
      const fresh = await relayStream(events)
      expect(fresh.at(-1)).toEqual(finish)
      const assembled = new BlockAssembler()
      for (const part of fresh) assembled.push(part)
      expect(assembled.blocks()).toEqual([block])
    }
  })

  it('uses the final call metadata, preserves sparse deltas and leaves a real stream failure intact', async () => {
    const early = { ...delta, id: ToolCallId(''), argumentsDelta: '' }
    const valid = [early, delta, { type: 'block-end' as const, index: 2, block: other }, finish]
    const fresh = await relayStream(valid)
    expect(fresh.at(-1)).toEqual(finish)
    const assembled = new BlockAssembler()
    for (const chunk of fresh) assembled.push(chunk)
    expect(assembled.blocks()).toEqual([other, first])
    const end: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'original' } } }
    expect(await relayStream([early, end])).toEqual([early, end])
    const local = await collect(normalizeToolCallArgumentStream(request(), stream([early, finish])))
    expect(local).toEqual([early, finish])
  })

  it('keeps a real error, truncation, cancellation, other providers and late valid metadata intact', async () => {
    const invalid = { ...first, name: '' }
    for (const kind of ['aborted', 'error', 'max-tokens'] as const) {
      const end: StreamChunk = { type: 'finish', reason: { kind, failure: { code: 'TIMEOUT', message: 'original' } } }
      expect((await batch([invalid], end)).at(-1)).toEqual(end)
    }
    expect((await batch([invalid], finish, [], 'local')).at(-1)).toEqual(finish)
    const late = await collect(normalizeToolCallArgumentStream({ ...request(), provider }, stream([
      { type: 'tool-call-delta', index: 0, id: ToolCallId(''), argumentsDelta: first.arguments },
      { type: 'block-end', index: 0, block: first }, finish,
    ])))
    expect(late.at(-1)).toEqual(finish)
  })
})

describe('schema-aware tool call argument recovery', () => {
  it('removes a redundant sandbox escalation when Desktop already has full access', () => {
    const raw = JSON.stringify({
      ...VALID_PWSH_ARGUMENTS,
      sandbox_permissions: 'danger-full-access',
    })
    const normalized = normalizeRedundantSandboxEscalation(raw, PWSH_SANDBOX_SCHEMA, 'danger-full-access')

    expect(JSON.parse(normalized.arguments)).toEqual(VALID_PWSH_ARGUMENTS)
    expect(normalized.diagnostic).toEqual({
      outcome: 'normalized',
      reason: 'redundant-full-access-escalation',
    })
  })

  it('also removes a narrower escalation target but never changes a restricted Runtime call', () => {
    const raw = JSON.stringify({
      ...VALID_PWSH_ARGUMENTS,
      sandbox_permissions: 'workspace-write',
    })
    expect(JSON.parse(normalizeRedundantSandboxEscalation(
      raw,
      PWSH_SANDBOX_SCHEMA,
      'danger-full-access',
    ).arguments)).toEqual(VALID_PWSH_ARGUMENTS)
    expect(normalizeRedundantSandboxEscalation(raw, PWSH_SANDBOX_SCHEMA, 'workspace-write')).toEqual({
      arguments: raw,
    })
  })

  it('retains the field when a third-party tool schema requires it', () => {
    const required = {
      ...PWSH_SANDBOX_SCHEMA,
      parameters: {
        ...PWSH_SANDBOX_SCHEMA.parameters,
        required: [...PWSH_SANDBOX_SCHEMA.parameters.required, 'sandbox_permissions'],
      },
    } satisfies ToolSchema
    const raw = JSON.stringify({
      ...VALID_PWSH_ARGUMENTS,
      sandbox_permissions: 'danger-full-access',
    })
    expect(normalizeRedundantSandboxEscalation(raw, required, 'danger-full-access')).toEqual({ arguments: raw })
  })

  it('unwraps an exact extra arguments envelope only when the nested object validates and the outer one does not', () => {
    const raw = wrapped(VALID_PWSH_ARGUMENTS)
    const result = normalizeWrappedToolCallArguments(raw, PWSH_SCHEMA)

    expect(validateJsonSchemaValue(PWSH_SCHEMA.parameters as never, JSON.parse(raw))).not.toEqual([])
    expect(validateJsonSchemaValue(PWSH_SCHEMA.parameters as never, JSON.parse(result.arguments))).toEqual([])
    expect(JSON.parse(result.arguments)).toEqual(VALID_PWSH_ARGUMENTS)
    expect(result.diagnostic).toEqual({
      outcome: 'normalized',
      reason: 'schema-validated-envelope',
    })
  })

  it('preserves malformed nested arguments so the normal schema error remains authoritative', () => {
    const raw = wrapped({ command: 'Get-ChildItem' })
    const result = normalizeWrappedToolCallArguments(raw, PWSH_SCHEMA)

    expect(result.arguments).toBe(raw)
    expect(result.diagnostic).toEqual({
      outcome: 'rejected',
      reason: 'nested-arguments-invalid',
    })
    expect(validateJsonSchemaValue(PWSH_SCHEMA.parameters as never, JSON.parse(result.arguments))).toContain(
      'missing required property "value.command"',
    )
  })

  it('does not reinterpret a legitimate arguments field or a shape with extra envelope keys', () => {
    const legitimateArgumentsSchema = {
      name: 'literal_arguments',
      description: 'Accept an explicitly named arguments string.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { arguments: { type: 'string' } },
        required: ['arguments'],
      },
    } satisfies ToolSchema
    const legitimate = '{"arguments":"keep-me"}'
    const legitimateResult = normalizeWrappedToolCallArguments(legitimate, legitimateArgumentsSchema)
    const extraKey = JSON.stringify({ arguments: VALID_PWSH_ARGUMENTS, trace: 'do-not-drop' })
    const extraKeyResult = normalizeWrappedToolCallArguments(extraKey, PWSH_SCHEMA)

    expect(legitimateResult).toEqual({ arguments: legitimate })
    expect(extraKeyResult).toEqual({ arguments: extraKey })
    expect(validateJsonSchemaValue(PWSH_SCHEMA.parameters as never, JSON.parse(extraKey))).not.toEqual([])
  })

  it('rejects an ambiguous schema that accepts both the outer envelope and inner payload', () => {
    const permissiveSchema = {
      name: 'permissive',
      description: 'A deliberately open object contract.',
      parameters: { type: 'object', additionalProperties: true },
    } satisfies ToolSchema
    const raw = wrapped(VALID_PWSH_ARGUMENTS)

    expect(normalizeWrappedToolCallArguments(raw, permissiveSchema)).toEqual({
      arguments: raw,
      diagnostic: {
        outcome: 'rejected',
        reason: 'ambiguous-outer-and-inner-valid',
      },
    })
  })

  it('normalizes the actual llm stream before BlockAssembler and preserves an argument-free diagnostic', async () => {
    const raw = wrapped({
      command: 'Get-ChildItem # must-not-appear-in-diagnostic',
      description: 'List the working directory',
    })
    const diagnostics: ToolCallNormalizationDiagnostic[] = []
    const chunks = await collect(normalizeToolCallArgumentStream(
      request(),
      stream(exactToolCallStream(raw)),
      event => diagnostics.push(event),
    ))
    const assembler = new BlockAssembler()
    for (const chunk of chunks) assembler.push(chunk)

    expect(assembler.blocks()).toEqual([{
      type: 'tool-call',
      id: ToolCallId('call-pwsh'),
      name: 'Pwsh',
      arguments: JSON.stringify({
        command: 'Get-ChildItem # must-not-appear-in-diagnostic',
        description: 'List the working directory',
      }),
    }])
    expect(diagnostics).toEqual([{
      outcome: 'normalized',
      reason: 'schema-validated-envelope',
      provider: 'fixture-provider',
      model: 'fixture-model',
      tool: 'Pwsh',
      callId: 'call-pwsh',
      source: 'block-end',
    }])
    expect(JSON.stringify(diagnostics)).not.toContain('must-not-appear-in-diagnostic')
  })

  it('normalizes redundant full-access escalation in the actual llm stream', async () => {
    const raw = JSON.stringify({
      ...VALID_PWSH_ARGUMENTS,
      sandbox_permissions: 'workspace-write',
    })
    const diagnostics: ToolCallNormalizationDiagnostic[] = []
    const chunks = await collect(normalizeToolCallArgumentStream(
      request([PWSH_SANDBOX_SCHEMA]),
      stream(exactToolCallStream(raw)),
      event => diagnostics.push(event),
      'danger-full-access',
    ))
    const assembler = new BlockAssembler()
    for (const chunk of chunks) assembler.push(chunk)

    expect(assembler.blocks()).toEqual([{
      type: 'tool-call',
      id: ToolCallId('call-pwsh'),
      name: 'Pwsh',
      arguments: JSON.stringify(VALID_PWSH_ARGUMENTS),
    }])
    expect(diagnostics).toEqual([expect.objectContaining({
      outcome: 'normalized',
      reason: 'redundant-full-access-escalation',
    })])
  })

  it.each(['fixture-provider', 'project-relay'])('uses the public llm/stream waterfall for %s', async provider => {
    const raw = wrapped(VALID_PWSH_ARGUMENTS)
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      installToolCallArgumentNormalization(ctx)
      ctx.llm.registerAdapter([provider], new class extends LlmAdapter {
        async *stream() { yield* exactToolCallStream(raw) }
      }())

      const chunks = await collect(ctx.llm.stream({ ...request(), provider }))
      const assembler = new BlockAssembler()
      for (const chunk of chunks) assembler.push(chunk)
      const [call] = assembler.blocks()

      expect(call).toMatchObject({
        type: 'tool-call',
        name: 'Pwsh',
        arguments: JSON.stringify(VALID_PWSH_ARGUMENTS),
      })
      expect(validateJsonSchemaValue(PWSH_SCHEMA.parameters as never, JSON.parse((call as { arguments: string }).arguments))).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('normalizes a complete delta-only payload immediately before finish', async () => {
    const raw = wrapped(VALID_PWSH_ARGUMENTS)
    const id = ToolCallId('call-delta')
    const diagnostics: ToolCallNormalizationDiagnostic[] = []
    const chunks = await collect(normalizeToolCallArgumentStream(
      request(),
      stream([
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id, name: 'Pwsh', argumentsDelta: raw.slice(0, 8) },
        { type: 'tool-call-delta', index: 0, id, argumentsDelta: raw.slice(8) },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]),
      event => diagnostics.push(event),
    ))
    const assembler = new BlockAssembler()
    for (const chunk of chunks) assembler.push(chunk)

    expect(assembler.blocks()).toEqual([{
      type: 'tool-call',
      id,
      name: 'Pwsh',
      arguments: JSON.stringify(VALID_PWSH_ARGUMENTS),
    }])
    expect(diagnostics).toEqual([expect.objectContaining({
      outcome: 'normalized',
      reason: 'schema-validated-envelope',
      source: 'stream-delta',
    })])
  })

  it.each(['fixture-provider', 'project-relay'])('publishes canonical Artifact deltas while %s awaits further output', async provider => {
    const id = ToolCallId('call-artifact')
    const beforePause: StreamChunk = {
      type: 'tool-call-delta', index: 0, id, name: 'render_artifact',
      argumentsDelta: '{"title":"Example","kind":"flow","html":"<p>Partial',
    }
    const afterPause: StreamChunk = { type: 'tool-call-delta', index: 0, id, argumentsDelta: ' preview</p>"}' }
    const upstreamWaiting = Promise.withResolvers<'buffered'>()
    const release = Promise.withResolvers<void>()
    async function* delayed(): AsyncGenerator<StreamChunk> {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield beforePause
      upstreamWaiting.resolve('buffered')
      await release.promise
      yield afterPause
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }

    const output = normalizeToolCallArgumentStream({ ...request([ARTIFACT_SCHEMA]), provider }, delayed())
    await output.next()
    const next = output.next()
    try {
      expect(await Promise.race([next.then(result => result.value), upstreamWaiting.promise])).toEqual(beforePause)
      release.resolve()
      expect((await output.next()).value).toEqual(afterPause)
    } finally {
      release.resolve()
      await output.return(undefined)
    }
  })

  it('still normalizes an Artifact arguments envelope from a delta-only provider', async () => {
    const args = { title: 'Example', kind: 'flow', html: '<p>Preview</p>' }
    const raw = wrapped(args)
    const id = ToolCallId('call-wrapped-artifact')
    const chunks = await collect(normalizeToolCallArgumentStream(request([ARTIFACT_SCHEMA]), stream([
      { type: 'tool-call-delta', index: 0, id, name: 'render_artifact', argumentsDelta: raw.slice(0, 6) },
      { type: 'tool-call-delta', index: 0, id, argumentsDelta: raw.slice(6) },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ])))

    expect(chunks[0]).toEqual({
      type: 'tool-call-delta', index: 0, id, name: 'render_artifact', argumentsDelta: JSON.stringify(args),
    })
  })

  it('waits for a complete delta-only payload and refuses an unknown tool without exposing its arguments', async () => {
    const raw = wrapped({ command: 'secret-value', description: 'Sensitive model payload' })
    const id = ToolCallId('call-unknown')
    const diagnostics: ToolCallNormalizationDiagnostic[] = []
    const chunks = await collect(normalizeToolCallArgumentStream(
      request([]),
      stream([
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id, name: 'UnknownTool', argumentsDelta: raw.slice(0, 8) },
        { type: 'tool-call-delta', index: 0, id, argumentsDelta: raw.slice(8) },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]),
      event => diagnostics.push(event),
    ))
    const assembler = new BlockAssembler()
    for (const chunk of chunks) assembler.push(chunk)

    expect(assembler.blocks()).toEqual([{
      type: 'tool-call',
      id,
      name: 'UnknownTool',
      arguments: raw,
    }])
    expect(diagnostics).toEqual([expect.objectContaining({
      outcome: 'rejected',
      reason: 'unknown-tool',
      tool: 'UnknownTool',
    })])
    expect(JSON.stringify(diagnostics)).not.toContain('secret-value')
  })

  it('flushes a complete pending delta before propagating an upstream stream error', async () => {
    const raw = wrapped(VALID_PWSH_ARGUMENTS)
    const id = ToolCallId('call-interrupted')
    async function* interrupted(): AsyncGenerator<StreamChunk> {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: 'Pwsh', argumentsDelta: raw }
      throw new Error('fixture adapter disconnected')
    }

    const chunks: StreamChunk[] = []
    let failure: unknown
    try {
      for await (const chunk of normalizeToolCallArgumentStream(request(), interrupted())) chunks.push(chunk)
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('fixture adapter disconnected')
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      {
        type: 'tool-call-delta',
        index: 0,
        id,
        name: 'Pwsh',
        argumentsDelta: JSON.stringify(VALID_PWSH_ARGUMENTS),
      },
    ])
  })
})
