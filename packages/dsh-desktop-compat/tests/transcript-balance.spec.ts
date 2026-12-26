import { describe, expect, it, vi } from 'vitest'
import {
  Context, LlmAdapter, LlmRuntime, Session, SessionId, ToolCallId, createUserMessage,
  isAgentLoopRequest, markAgentLoopRequest, type GenerateOptions, type StreamChunk,
} from './session-sdk-fixture.ts'
import { installCacheOptimizer } from '../src/cache-optimizer.ts'
import { installRoutineModelBudgetGate } from '../src/routine-model-budget.ts'

import {
  balanceTranscriptMessages,
  extractToolCallsFromAssistantMessage,
  installTranscriptBalanceGuard,
} from '../src/transcript-balance.ts'

describe('transcript balance guard', () => {
  it('repairs a frozen SDK transcript without touching the session or charging a second request', async () => {
    const ctx = new Context()
    try {
      const runtime = new LlmRuntime(ctx)
      const session = Session.create(SessionId('interrupted-tools'))
      const route = { provider: 'fixture', model: 'model', maxTokens: 120 }
      const signal = new AbortController().signal
      const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Check the result' }] })
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      session.append('user/message', input, { surfaceOp: 'append' })
      session.append('assistant/message', {
        turn: 1, step: 1, stream: [],
        message: {
          id: 'tool-step' as typeof input.id, role: 'assistant',
          source: { kind: 'model', provider: route.provider, model: route.model },
          content: [{ type: 'tool-call', name: 'read', id: ToolCallId('unfinished'), arguments: '{}' }],
        },
      }, { surfaceOp: 'append' })
      const original = session.snapshotEvents()
      const messages = session.deriveMessages()
      expect(messages).toHaveLength(2)
      Object.freeze(messages)
      const incoming = markAgentLoopRequest(Object.freeze({ ...route, signal, sessionId: session.id, messages }))
      const usage = { inputTokens: 9, outputTokens: 4, totalTokens: 13 }
      const sent: GenerateOptions[] = []
      class FixtureAdapter extends LlmAdapter {
        async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
          sent.push(options)
          yield { type: 'usage', usage }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      runtime.registerAdapter([route.provider], new FixtureAdapter())
      const admit = vi.fn(async () => 'admitted' as const)
      const settle = vi.fn(async () => {})
      const track = installRoutineModelBudgetGate(ctx, () => ({ admit, settle }))
      track('desktop-owner', session.id, 'job')
      installCacheOptimizer(ctx)
      const observed: GenerateOptions[] = []
      ctx.on('llm/stream', (options, next) => { observed.push(options); return next() }, { global: true })
      installTranscriptBalanceGuard(ctx)

      const prepared = await runtime.prepareCall(route, signal)
      const chunks = []
      for await (const chunk of prepared.stream(incoming)) chunks.push(chunk)
      expect(chunks).toEqual([{ type: 'usage', usage }, { type: 'finish', reason: { kind: 'stop' } }])
      expect(sent).toHaveLength(1)
      expect(observed).toHaveLength(1)
      expect(sent[0]).toMatchObject({ ...route, sessionId: session.id, messages: [input] })
      expect(sent[0]!.signal).toBe(signal)
      expect(isAgentLoopRequest(observed[0]!)).toBe(true)
      expect(Object.isFrozen(observed[0])).toBe(true)
      expect(Object.isFrozen(observed[0]!.messages)).toBe(true)
      expect(admit).toHaveBeenCalledOnce()
      expect(settle).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), outcome: 'completed', usage })
      expect(ctx.cacheOptimizer?.snapshot()).toMatchObject({ totalRequests: 1, totalInputTokens: 9 })
      expect(session.snapshotEvents()).toEqual(original)
      expect(session.deriveMessages()).toEqual(messages)
      expect(incoming.messages).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps ordinary requests on their existing path and never promotes an auxiliary call to a loop call', async () => {
    const ctx = new Context()
    try {
      const runtime = new LlmRuntime(ctx)
      const observed: GenerateOptions[] = []
      ctx.on('llm/stream', async function* (request) {
        observed.push(request)
        yield { type: 'finish', reason: { kind: 'stop' } }
      })
      installTranscriptBalanceGuard(ctx)
      const route = { provider: 'fixture', model: 'model' }
      const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Check' }] })
      const orphan = {
        id: 'orphan' as typeof user.id, role: 'assistant' as const, source: { kind: 'model' as const, ...route },
        content: [{ type: 'tool-call' as const, name: 'read', arguments: '{}', id: ToolCallId('pending') }],
      }
      const clean = Object.freeze({ ...route, messages: [user] })
      const mutable = { ...route, messages: [user, orphan] }
      const frozen = Object.freeze({ ...route, messages: [user, orphan] })
      for (const request of [clean, mutable, frozen]) {
        const chunks = []
        for await (const chunk of runtime.stream(request)) chunks.push(chunk)
        expect(chunks).toEqual([{ type: 'finish', reason: { kind: 'stop' } }])
      }
      expect(observed).toHaveLength(3)
      expect(observed[0]).toBe(clean)
      expect(observed[1]).toBe(mutable)
      expect(observed[2]).not.toBe(frozen)
      expect(frozen.messages).toHaveLength(2)
      for (const request of observed) {
        expect(request.messages).toEqual([user])
        expect(isAgentLoopRequest(request)).toBe(false)
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('removes consecutive incomplete assistant messages in a single pass', () => {
    const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue' }] })
    const incomplete = (id: string) => ({
      id: id as typeof user.id, role: 'assistant' as const,
      source: { kind: 'model' as const, provider: 'fixture', model: 'model' },
      content: [{ type: 'tool-call' as const, name: 'read', arguments: '{}', id: ToolCallId(id) }],
    })
    const messages = [user, incomplete('first'), incomplete('second')]
    const { messages: balanced, diagnostic } = balanceTranscriptMessages(messages)
    expect(balanced).toEqual([user])
    expect(diagnostic).toEqual({
      outcome: 'stripped-trailing-assistant', droppedCallIds: ['first', 'second'], droppedMessagesCount: 2,
    })
    expect(balanceTranscriptMessages(balanced).messages).toBe(balanced)
    expect(messages).toHaveLength(3)
  })

  it('identifies tool calls from assistant message content blocks and tool_calls field', () => {
    const dshBlockMsg = {
      role: 'assistant' as const,
      content: [
        { type: 'text', text: 'Thinking...' },
        { type: 'tool-call', id: 'call_123', name: 'read_file', arguments: '{}' },
      ],
    }
    expect(extractToolCallsFromAssistantMessage(dshBlockMsg as any)).toEqual([
      { id: 'call_123', name: 'read_file' },
    ])

    const openAiMsg = {
      role: 'assistant' as const,
      content: '',
      tool_calls: [
        { id: 'call_456', type: 'function', function: { name: 'run_cmd', arguments: '{}' } },
      ],
    }
    expect(extractToolCallsFromAssistantMessage(openAiMsg as any)).toEqual([
      { id: 'call_456', name: 'run_cmd' },
    ])
  })

  it('strips trailing assistant message if it contains unresponded tool calls', () => {
    const messages = [
      { role: 'user' as const, content: 'Hello' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'tool-call', id: 'call_pending', name: 'search', arguments: '{}' },
        ],
      },
    ]

    const result = balanceTranscriptMessages(messages as any)
    expect(result.messages.length).toBe(1)
    expect(result.messages[0]).toEqual({ role: 'user', content: 'Hello' })
    expect(result.diagnostic).toEqual({
      outcome: 'stripped-trailing-assistant',
      droppedCallIds: ['call_pending'],
      droppedMessagesCount: 1,
    })
  })

  it('leaves complete conversation histories with paired tool results intact', () => {
    const messages = [
      { role: 'user' as const, content: 'Hello' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'tool-call', id: 'call_done', name: 'search', arguments: '{}' },
        ],
      },
      { role: 'tool' as const, tool_call_id: 'call_done', content: 'results' },
      { role: 'assistant' as const, content: 'Here are the results' },
    ]

    const result = balanceTranscriptMessages(messages as any)
    expect(result.messages.length).toBe(4)
    expect(result.diagnostic).toBeUndefined()
  })

  it('handles empty or non-array messages safely', () => {
    expect(balanceTranscriptMessages(undefined).messages).toEqual([])
    expect(balanceTranscriptMessages([]).messages).toEqual([])
  })
})
