import { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createSkillEvaluationModel } from '../src/skill-evaluation-model.ts'
import { LlmAdapter, LlmRuntime, ToolCallId, type GenerateOptions, type StreamChunk } from './session-sdk-fixture.ts'

type PrepareCall = Context['llm']['prepareCall']
type CallConfig = Parameters<PrepareCall>[0]
type ModelStream = Awaited<ReturnType<PrepareCall>>['stream']

function fixture() {
  const events = new EventEmitter()
  const usage = { inputTokens: 3, outputTokens: 1, cacheReadTokens: 2, totalTokens: 6 }
  const stream = vi.fn<ModelStream>(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Verified.' } as const
    yield { type: 'usage', usage } as const
    yield { type: 'finish', reason: { kind: 'stop' } } as const
  })
  let resolvedLimit: number | undefined
  let providerAvailable = true
  let baseURL = 'https://original.example.test/v1'
  let catalog: { id: string; inputModalities?: string[] }[] = [
    { id: 'chosen', inputModalities: ['text'] }, { id: 'vision', inputModalities: ['image'] },
  ]
  const prepareCall = vi.fn(async (config: CallConfig) => ({ config: {
    ...config, maxTokens: resolvedLimit ?? config.maxTokens,
  }, stream }))
  const llm = {
    listProviders: () => providerAvailable ? [{ id: 'configured', name: 'Configured' }] : [],
    listConfigurableProviders: () => [{ provider: 'configured', settingsNs: 'llm-fixture', settingsPath: ['providers', 'configured'] }],
    listModels: async () => catalog,
    prepareCall,
  }
  const settings = { get: () => ({ providers: { configured: { baseURL } } }) }
  const model = createSkillEvaluationModel({ llm, get: () => settings, on: events.on.bind(events), effect: vi.fn() } as unknown as Context)
  return { model, stream, events, prepareCall, usage,
    setLimit: (value: number) => { resolvedLimit = value },
    setModels: (value: typeof catalog) => { catalog = value },
    setProviderAvailable: (value: boolean) => { providerAvailable = value },
    setBaseUrl: (value: string) => { baseURL = value },
  }
}

it('uses one prepared SDK request per text sample with common controls and without tool or session data', async () => {
  const { model, stream, prepareCall, usage } = fixture()
  const signal = new AbortController().signal
  expect(await model.models('configured')).toEqual(['chosen'])
  await expect(model.prepare('configured', 'vision', 384, signal)).rejects.toThrow()
  const evaluation = await model.prepare('configured', 'chosen', 384, signal)
  const baseline = await evaluation.complete({ prompt: 'Frozen input', signal })
  const candidate = await evaluation.complete({ prompt: 'Frozen input', skill: 'Exact saved body', signal })
  expect(baseline).toMatchObject({ outcome: 'stop', text: 'Verified.', usage,
    controlsDigest: '0b72e2fe381582fe6ae1c59816e320afa776a365e4c6727d013173757b202caa' })
  expect(candidate).toEqual(baseline)
  expect(prepareCall).toHaveBeenCalledTimes(2)
  const [withoutSkill, withSkill] = stream.mock.calls.map(([options]) => options)
  expect(withoutSkill).toMatchObject({ provider: 'configured', model: 'chosen', maxTokens: 384, tools: [],
    purpose: 'community-skill-evaluation', messages: [{ role: 'user', content: [{ type: 'text', text: 'Frozen input' }] }] })
  expect(withoutSkill).not.toHaveProperty('system')
  expect(withSkill).toEqual({ ...withoutSkill, system: 'Exact saved body', signal: expect.any(AbortSignal) })
  expect(withSkill).not.toHaveProperty('sessionId')
})

it('stops a prepared comparison when its configured provider or effective controls change', async () => {
  const { model, stream, events, setLimit } = fixture()
  const signal = new AbortController().signal
  const first = await model.prepare('configured', 'chosen', 384, signal)
  events.emit('llm/models-updated', 'unrelated')
  expect(first.invalidated.aborted).toBe(false)
  events.emit('llm/models-updated', 'configured')
  expect(first.invalidated.aborted).toBe(true)
  await expect(first.complete({ prompt: 'Frozen input', signal })).resolves.toEqual({ outcome: 'cancelled' })
  const next = await model.prepare('configured', 'chosen', 384, signal)
  await next.complete({ prompt: 'Frozen input', signal })
  setLimit(128)
  await expect(next.complete({ prompt: 'Frozen input', signal })).resolves.toEqual({ outcome: 'failed' })
  expect(next.invalidated.aborted).toBe(true)
  expect(stream).toHaveBeenCalledTimes(1)
})

it('checks dispatch permission after preparing the SDK call again', async () => {
  const { model, stream, prepareCall } = fixture()
  const signal = new AbortController().signal
  const evaluation = await model.prepare('configured', 'chosen', 384, signal)
  expect(await evaluation.complete({ prompt: 'Baseline', signal })).toMatchObject({ outcome: 'stop' })

  const preparing = Promise.withResolvers<void>()
  const finishPreparing = Promise.withResolvers<void>()
  const prepare = prepareCall.getMockImplementation()!
  prepareCall.mockImplementationOnce(async config => {
    preparing.resolve()
    await finishPreparing.promise
    return prepare(config)
  })
  let allowed = true
  const candidate = { prompt: 'Candidate', signal, canDispatch: () => allowed }
  const result = evaluation.complete(candidate)
  await preparing.promise
  allowed = false
  finishPreparing.resolve()

  await expect(result).resolves.toEqual({ outcome: 'cancelled' })
  expect(stream).toHaveBeenCalledTimes(1)
})

it('binds deferred authorization to the exact model and live SDK generation', async () => {
  const { model, stream, events, setModels } = fixture()
  const signal = new AbortController().signal
  await model.models('configured')
  const key = model.authorizationKey('configured', 'chosen')
  expect(key).toMatch(/^[a-f0-9]{64}$/u)
  expect(model.authorizationKey('configured', 'vision')).toBeUndefined()
  expect(model.authorizationKey('other', 'chosen')).toBeUndefined()

  const prepared = await model.prepare('configured', 'chosen', 384, signal)
  expect(prepared.authorizationKey).toBe(key)
  events.emit('llm/models-updated', 'other')
  expect(model.authorizationKey('configured', 'chosen')).toBe(key)
  events.emit('llm/models-updated', 'configured')
  expect(prepared.invalidated.aborted).toBe(true)
  expect(model.authorizationKey('configured', 'chosen')).toBeUndefined()
  setModels([{ id: 'chosen' }, { id: 'other' }])
  await model.models('configured')
  const replacement = model.authorizationKey('configured', 'chosen')
  expect(replacement).toMatch(/^[a-f0-9]{64}$/u)
  expect(replacement).not.toBe(key)
  expect(model.authorizationKey('configured', 'other')).not.toBe(replacement)

  events.emit('llm/adapters-updated')
  expect(model.authorizationKey('configured', 'chosen')).toBeUndefined()
  await model.models('configured')
  expect(model.authorizationKey('configured', 'chosen')).not.toBe(replacement)
  const reopened = fixture().model
  await reopened.models('configured')
  expect(reopened.authorizationKey('configured', 'chosen')).not.toBe(model.authorizationKey('configured', 'chosen'))
  expect(stream).not.toHaveBeenCalled()
})

it('invalidates stale authorization if a missing SDK event is observed in live provider settings or catalog', async () => {
  const { model, stream, setProviderAvailable, setModels, setBaseUrl } = fixture()
  const signal = new AbortController().signal
  const first = await model.prepare('configured', 'chosen', 384, signal)
  setBaseUrl('https://replacement.example.test/v1')
  expect(model.authorizationKey('configured', 'chosen')).toBeUndefined()
  expect(first.invalidated.aborted).toBe(true)
  await expect(first.complete({ prompt: 'Frozen input', signal })).resolves.toEqual({ outcome: 'cancelled' })

  const second = await model.prepare('configured', 'chosen', 384, signal)
  expect(second.authorizationKey).not.toBe(first.authorizationKey)
  setModels([{ id: 'other' }])
  await model.models('configured')
  expect(model.authorizationKey('configured', 'chosen')).toBeUndefined()
  expect(second.invalidated.aborted).toBe(true)
  setModels([{ id: 'chosen' }])
  const third = await model.prepare('configured', 'chosen', 384, signal)
  expect(third.authorizationKey).not.toBe(second.authorizationKey)
  setProviderAvailable(false)
  expect(model.authorizationKey('configured', 'chosen')).toBeUndefined()
  expect(third.invalidated.aborted).toBe(true)
  setProviderAvailable(true)
  await model.models('configured')
  expect(model.authorizationKey('configured', 'chosen')).not.toBe(third.authorizationKey)
  expect(stream).not.toHaveBeenCalled()
})

it('dispatches a direct prepared sample once under an agent always-retry policy', async () => {
  let dispatchCount = 0
  class FailingAdapter extends LlmAdapter {
    providerRetryPolicy() {
      return { mode: 'always', initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } as const
    }
    async listModels(provider: string) { return [{ provider, id: 'chosen', name: 'Fixture model' }] }
    async *stream(): AsyncIterable<StreamChunk> {
      dispatchCount++
      throw new Error('A direct provider failure')
    }
  }
  const ctx = new Context()
  const signal = new AbortController().signal
  try {
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['configured'], new FailingAdapter())
    expect(ctx.llm.providerRetryPolicy('configured').mode).toBe('always')
    const model = createSkillEvaluationModel(ctx)
    const prepared = await model.prepare('configured', 'chosen', 384, signal)
    await expect(prepared.complete({ prompt: 'Frozen input', signal })).resolves.toMatchObject({ outcome: 'failed' })
    expect(dispatchCount).toBe(1)
  } finally {
    await ctx.fiber.dispose()
  }
})

const calendarEvent = {
  summary: 'Release review', start: '2026-12-09', end: '2026-12-10', description: 'Review the release notes.', location: 'Meeting room',
}
const calendarInput = { operation: 'ics', events: [calendarEvent], filename: 'release-review.ics' }
const calendarArguments = JSON.stringify(calendarInput)
const savedCalendarSkill = `---
name: release-calendar
description: Export a verified calendar attachment.
---

# Release calendar

Prepare the requested events. Use YYYY-MM-DD and an exclusive end date for all-day events.
Call \`utility_kit\` with \`operation\` set to \`ics\` and the prepared \`events\` array.
Include any requested description and location. Expect one .ics attachment and verify its events.`
const calendarUsage = { inputTokens: 10, outputTokens: 20, cacheReadTokens: 7, totalTokens: 37 }
const callId = ToolCallId('calendar-call')
const toolStart = { type: 'block-start', index: 1, blockType: 'tool-call' } as const
const toolFinish = { type: 'finish', reason: { kind: 'tool-calls' } } as const

function toolEnd(raw: string, index = 1): StreamChunk {
  return { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: 'utility_kit', arguments: raw } }
}

async function toolFixture(chunks: readonly StreamChunk[],
  sample: { prompt: string; grader: 'calendar-ics' | 'book-epub' }, skill?: string) {
  const requests: GenerateOptions[] = []
  class FixtureAdapter extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'chosen', name: 'Fixture model' }] }
    async *stream(options: GenerateOptions) {
      requests.push(options)
      yield* chunks
    }
  }
  const ctx = new Context()
  const signal = new AbortController().signal
  try {
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['configured'], new FixtureAdapter())
    const model = createSkillEvaluationModel(ctx)
    const evaluation = await model.prepare('configured', 'chosen', 384, signal)
    const baseline = await evaluation.complete({ ...sample, signal })
    const candidate = skill === undefined ? undefined : await evaluation.complete({ ...sample, signal, skill })
    return { requests, baseline, candidate }
  } finally {
    await ctx.fiber.dispose()
  }
}

function calendarFixture(chunks: readonly StreamChunk[], compare = false) {
  return toolFixture(chunks, { prompt: 'Plan release review', grader: 'calendar-ics' }, compare ? savedCalendarSkill : undefined)
}

it('captures the saved calendar skill’s Utility Kit call through the SDK with identical tools and provider controls', async () => {
  const { baseline, candidate, requests } = await calendarFixture([
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'Private reasoning' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Private reasoning' } },
    toolStart,
    { type: 'tool-call-delta', index: 1, id: callId, name: 'utility_kit', argumentsDelta: ` ${calendarArguments.slice(0, 30)}` },
    { type: 'tool-call-delta', index: 1, id: callId, argumentsDelta: calendarArguments.slice(30) },
    toolEnd(calendarArguments),
    { type: 'usage', usage: calendarUsage },
    toolFinish,
  ], true)
  expect(baseline).toEqual({ outcome: 'stop', calendarArguments: ` ${calendarArguments}`, usage: calendarUsage,
    controlsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) })
  expect(candidate).toEqual(baseline)
  expect(requests).toHaveLength(2)
  const [withoutSkill, withSkill] = requests
  expect(withoutSkill).toMatchObject({ provider: 'configured', model: 'chosen', maxTokens: 384,
    purpose: 'community-skill-evaluation', messages: [{ role: 'user', content: [{ type: 'text', text: 'Plan release review' }] }],
    tools: [{ name: 'utility_kit', description: expect.stringMatching(/YYYY-MM-DD.*exclusive.*timezone-aware/u), parameters: {
      type: 'object', required: ['operation', 'events'], additionalProperties: false,
      properties: {
        operation: { type: 'string', enum: ['ics'] }, filename: { type: 'string', maxLength: 240 },
        events: { type: 'array', minItems: 1, maxItems: 4, items: {
          type: 'object', required: ['summary', 'start'], additionalProperties: false,
          properties: {
            summary: { type: 'string', maxLength: 512 }, start: { type: 'string' }, end: { type: 'string' },
            description: { type: 'string', maxLength: 4096 }, location: { type: 'string', maxLength: 512 },
          },
        } },
      },
    } }],
  })
  expect(withoutSkill).not.toHaveProperty('system')
  expect(withoutSkill).not.toHaveProperty('sessionId')
  expect(withoutSkill).not.toHaveProperty('toolHistory')
  expect(withSkill).toEqual({ ...withoutSkill, system: savedCalendarSkill, signal: expect.any(AbortSignal) })
})

it.each<[string, readonly StreamChunk[]]>([
  ['assistant text in place of a tool call', [{ type: 'text-delta', index: 0, text: calendarArguments }, { type: 'finish', reason: { kind: 'stop' } }]],
  ['an extra tool call', [toolEnd(calendarArguments), toolEnd(calendarArguments, 2), toolFinish]],
  ['an undeclared tool name in a delta', [{ type: 'tool-call-delta', index: 1, id: callId, name: 'other_tool', argumentsDelta: '' }, toolEnd(calendarArguments), toolFinish]],
  ['an undeclared completed tool', [{ type: 'block-end', index: 1, block: { type: 'tool-call', id: callId, name: 'other_tool', arguments: calendarArguments } }, toolFinish]],
  ['a changed call identity', [{ type: 'tool-call-delta', index: 1, id: ToolCallId('other-call'), argumentsDelta: '' }, toolEnd(calendarArguments), toolFinish]],
  ['a reused reasoning index', [{ type: 'reasoning-delta', index: 1, text: 'Private reasoning' }, toolEnd(calendarArguments), toolFinish]],
  ['finished deltas without a completed block', [toolStart, { type: 'tool-call-delta', index: 1, id: callId, name: 'utility_kit', argumentsDelta: calendarArguments }, toolFinish]],
  ['a completed block without a terminal finish', [toolEnd(calendarArguments)]],
  ['a completed block with an ordinary stop', [toolEnd(calendarArguments), { type: 'finish', reason: { kind: 'stop' } }]],
  ['a tool block after finish', [toolEnd(calendarArguments), toolFinish, toolEnd(calendarArguments, 2)]],
  ['a completed block with malformed JSON', [toolEnd('{"operation":"ics","events":[{"summary":"Private event"'), toolFinish]],
  ['an undeclared Utility Kit operation', [toolEnd(JSON.stringify({ ...calendarInput, operation: 'zip' })), toolFinish]],
  ['a missing operation', [toolEnd(JSON.stringify({ events: [calendarEvent] })), toolFinish]],
  ['workspace arguments in an ICS call', [toolEnd(JSON.stringify({ ...calendarInput, destination: 'workspace-dir' })), toolFinish]],
  ['a non-string filename', [toolEnd(JSON.stringify({ ...calendarInput, filename: 123 })), toolFinish]],
  ['an overlong filename', [toolEnd(JSON.stringify({ ...calendarInput, filename: `${'a'.repeat(237)}.ics` })), toolFinish]],
  ['malformed events in a tool payload', [toolEnd(JSON.stringify({ ...calendarInput, events: [{ ...calendarEvent, start: 1 }] })), toolFinish]],
  ['a non-string location', [toolEnd(JSON.stringify({ ...calendarInput, events: [{ ...calendarEvent, location: ['private'] }] })), toolFinish]],
  ['too many events in a tool payload', [toolEnd(JSON.stringify({ ...calendarInput, events: Array(5).fill(calendarEvent) })), toolFinish]],
  ['an overlong summary', [toolEnd(JSON.stringify({ ...calendarInput, events: [{ ...calendarEvent, summary: 's'.repeat(513) }] })), toolFinish]],
  ['an overlong description', [toolEnd(JSON.stringify({ ...calendarInput, events: [{ ...calendarEvent, description: 'd'.repeat(4097) }] })), toolFinish]],
  ['an oversized completed block', [toolEnd(calendarArguments.padEnd(16_385)), toolFinish]],
  ['oversized deltas', [{ type: 'tool-call-delta', index: 1, id: callId, name: 'utility_kit', argumentsDelta: calendarArguments.padEnd(16_385) }, toolEnd(calendarArguments), toolFinish]],
  ['different streamed and completed payloads', [{ type: 'tool-call-delta', index: 1, id: callId, name: 'utility_kit', argumentsDelta: calendarArguments.replace('Release review', 'Private event') }, toolEnd(calendarArguments), toolFinish]],
])('rejects %s without returning calendar arguments or assistant text', async (_label, chunks) => {
  const { baseline, requests } = await calendarFixture([{ type: 'usage', usage: calendarUsage }, ...chunks])
  expect(baseline).toEqual({ outcome: 'failed', usage: calendarUsage, controlsDigest: expect.any(String) })
  expect(requests).toHaveLength(1)
})

it('accepts Utility Kit calendar arguments with only the required fields', async () => {
  const minimal = '{"operation":"ics","events":[{"summary":"Review","start":"2026-12-09"}]}'
  const { baseline } = await calendarFixture([toolEnd(minimal), toolFinish])
  expect(baseline).toMatchObject({ outcome: 'stop', calendarArguments: minimal })
})

it('preserves the truncated outcome and usage without returning a completed block', async () => {
  const { baseline } = await calendarFixture([toolEnd(calendarArguments), { type: 'usage', usage: calendarUsage },
    { type: 'finish', reason: { kind: 'max-tokens' } }])
  expect(baseline).toEqual({ outcome: 'truncated', usage: calendarUsage, controlsDigest: expect.any(String) })
})

const epubBook = {
  title: 'Pocket field guide', author: 'Ada', language: 'en-US',
  chapters: [{ title: 'Essentials', body: 'Pack a map.\n\nWrite down the route.' }],
}
const epubInput = { operation: 'epub', book: epubBook, filename: 'field-guide.epub' }
const epubArguments = JSON.stringify(epubInput)
const epubSample = { prompt: 'Make a pocket field guide', grader: 'book-epub' } as const

it('captures the original arguments of one EPUB-only call under the same controls for both paired requests', async () => {
  const skill = 'Use utility_kit with operation epub and one chapter per topic.'
  const { baseline, candidate, requests } = await toolFixture([
    { type: 'text-delta', index: 0, text: 'I can prepare this book.' },
    toolStart,
    { type: 'tool-call-delta', index: 1, id: callId, name: 'utility_kit', argumentsDelta: ` ${epubArguments.slice(0, 31)}` },
    { type: 'tool-call-delta', index: 1, id: callId, argumentsDelta: epubArguments.slice(31) },
    toolEnd(epubArguments),
    { type: 'usage', usage: calendarUsage },
    toolFinish,
  ], epubSample, skill)
  expect(baseline).toStrictEqual({ outcome: 'stop', epubArguments: ` ${epubArguments}`, usage: calendarUsage,
    controlsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) })
  expect(candidate).toStrictEqual(baseline)
  expect(requests).toHaveLength(2)
  const [withoutSkill, withSkill] = requests
  expect(withoutSkill).toMatchObject({ provider: 'configured', model: 'chosen', maxTokens: 384,
    purpose: 'community-skill-evaluation', messages: [{ role: 'user', content: [{ type: 'text', text: epubSample.prompt }] }],
    tools: [{ name: 'utility_kit', parameters: {
      type: 'object', required: ['operation', 'book'], additionalProperties: false,
      properties: {
        operation: { type: 'string', enum: ['epub'] }, filename: { type: 'string', maxLength: 240 },
        book: { type: 'object', required: ['title', 'chapters'], additionalProperties: false, properties: {
          title: { type: 'string', maxLength: 512 }, author: { type: 'string', maxLength: 512 },
          language: { type: 'string', maxLength: 48 },
          chapters: { type: 'array', minItems: 1, maxItems: 4, items: {
            type: 'object', required: ['title', 'body'], additionalProperties: false,
            properties: { title: { type: 'string', maxLength: 512 }, body: { type: 'string', maxLength: 4096 } },
          } },
        } },
      },
    } }],
  })
  expect(withoutSkill).not.toHaveProperty('system')
  expect(withoutSkill).not.toHaveProperty('sessionId')
  expect(withSkill).toEqual({ ...withoutSkill, system: skill, signal: expect.any(AbortSignal) })
})

it.each([
  ['a different operation', calendarArguments],
  ['a workspace destination', JSON.stringify({ ...epubInput, destination: 'output' })],
  ['an oversized filename', JSON.stringify({ ...epubInput, filename: `${'书'.repeat(80)}.epub` })],
  ['a nested extra field', JSON.stringify({ ...epubInput, book: { ...epubBook, cover: 'workspace.png' } })],
  ['a missing chapter body', JSON.stringify({ ...epubInput, book: { ...epubBook, chapters: [{ title: 'Essentials' }] } })],
  ['too many chapters', JSON.stringify({ ...epubInput, book: { ...epubBook, chapters: Array(5).fill(epubBook.chapters[0]) } })],
  ['an oversized chapter body', JSON.stringify({ ...epubInput, book: { ...epubBook, chapters: [{ title: 'Essentials', body: 'x'.repeat(4097) }] } })],
  ['an oversized raw payload', epubArguments.padEnd(16_385)],
])('rejects EPUB output with %s', async (_label, raw) => {
  const { baseline, requests } = await toolFixture([toolEnd(raw), toolFinish], epubSample)
  expect(baseline).toStrictEqual({ outcome: 'failed', usage: undefined, controlsDigest: expect.any(String) })
  expect(requests).toHaveLength(1)
})

it('invalidates paired controls when an EPUB comparison switches to the calendar grader', async () => {
  const { model, stream } = fixture()
  stream.mockImplementation(async function* () { yield toolEnd(epubArguments); yield toolFinish })
  expect(model.artifactGraders).toEqual(['calendar-ics', 'book-epub'])
  const signal = new AbortController().signal
  const evaluation = await model.prepare('configured', 'chosen', 384, signal)
  await expect(evaluation.complete({ ...epubSample, signal })).resolves.toMatchObject({ outcome: 'stop', epubArguments })
  await expect(evaluation.complete({ ...epubSample, grader: 'calendar-ics', signal })).resolves.toEqual({ outcome: 'failed' })
  expect(evaluation.invalidated.aborted).toBe(true)
  expect(stream).toHaveBeenCalledTimes(1)
})
