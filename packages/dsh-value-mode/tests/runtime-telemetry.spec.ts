import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/index.ts'
import { emitValueModeRuntimeTelemetry, routeErrorType } from '../src/core/runtime-telemetry.ts'
import { valueModeState } from '../src/core/state.ts'
import { VALUE_MODE_SUBAGENT_REQUEST_LIMIT } from '../src/subagent-budget.ts'
vi.mock('../src/core/runtime-telemetry.ts', async (original) => ({ ...await original<typeof import('../src/core/runtime-telemetry.ts')>(), emitValueModeRuntimeTelemetry: vi.fn() }))

function fixture(origin?: string) {
  const ctx = new Context()
  ctx.tools = { register: vi.fn() } as never
  ctx.systemPrompt = { section: vi.fn() } as never
  ctx.settings = { installSection: vi.fn((_ctx, _namespace, _schema, config, options) => options.setSource(() => config)) } as never
  ctx.llm = { listProviders: () => [{id:'deepseek'}], listModels: async () => [] } as never
  apply(ctx, {enabled:true,strategy:'saver',expert:{provider:'deepseek',model:'deepseek-reasoner'},executor:{provider:'deepseek',model:'deepseek-chat'}})
  let selection = { provider: 'ordinary', model: 'ordinary' }
  const agent = {
    id: 'private-session', session: { id: 'private-session', header: { agentPreset: 'value-mode', origin } },
    model: { current: () => selection, select: (next: typeof selection) => { selection = next } },
  }
  const payload = { agent, turn: 1, step: 1, signal: new AbortController().signal }
  async function request() {
    ctx.emit('agent/inbox/claimed', { agent, turn: payload.turn } as never)
    return ctx.bail('agent/request', payload as never, async () => selection)
  }
  function endStep(session = agent.session, turn = payload.turn, step = payload.step) {
    ctx.emit('session/event', session as never, { type: 'step/end', data: { turn, step } } as never)
  }
  return { ctx, agent, payload, request, endStep }
}
describe('route settlement telemetry through official SDK events',()=>{
  beforeEach(()=>vi.mocked(emitValueModeRuntimeTelemetry).mockClear())
  it.each([['main', 'expertCalls'], ['subagent', 'executorCalls']] as const)(
    'rolls back an undispatched %s call only at the matching step end', async (role, field) => {
      const { agent, request, endStep } = fixture(role)
      const before = valueModeState.getSessionMetrics(agent.id)
      const global = valueModeState.getGlobalMetrics()
      await request()
      endStep({ ...agent.session })
      endStep(agent.session, 2, 1)
      endStep(agent.session, 1, 2)
      expect(valueModeState.getSessionMetrics(agent.id)[field]).toBe(before[field] + 1)
      expect(valueModeState.getGlobalMetrics()[field]).toBe(global[field] + 1)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledOnce()
      endStep()
      endStep()
      expect(valueModeState.getSessionMetrics(agent.id)).toEqual(before)
      expect(valueModeState.getGlobalMetrics()).toEqual(global)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
        params: expect.objectContaining({ role, result: 'cancelled', error_type: 'cancelled' }),
      }))
    })

  it('counts the dispatched failure but rolls back a retry cancelled during preparation', async () => {
    const { ctx, agent, payload, request, endStep } = fixture()
    const before = valueModeState.getSessionMetrics(agent.id)
    const config = await request()
    const usage = { inputTokens: 7, outputTokens: 2 }
    const failure = { ...payload, config, attemptId: 'first', usage, reason: { kind: 'error', failure: { code: 'TIMEOUT' } } }
    await ctx.waterfall('agent/request-finish', failure as never, async () => ({ kind: 'retry' }) as const)
    await request()
    // A duplicate can arrive before the new attempt has a stream id.
    await ctx.waterfall('agent/request-finish', failure as never, async () => undefined)
    endStep()
    await ctx.waterfall('agent/request-finish', failure as never, async () => undefined)
    endStep()
    const after = valueModeState.getSessionMetrics(agent.id)
    expect(after.expertCalls).toBe(before.expertCalls + 1)
    expect(after.expertTokens).toEqual({
      inputTokens: before.expertTokens.inputTokens + usage.inputTokens,
      outputTokens: before.expertTokens.outputTokens + usage.outputTokens,
    })
    expect(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls.map(([event]) => event.event === 'cost_mode_route' && event.params.result))
      .toEqual(['started', 'failure', 'started', 'cancelled'])
  })

  it('keeps new same-id admissions separate from old step, stream and finish notifications', async () => {
    const { ctx, agent, payload, request, endStep } = fixture()
    const old = { ...agent }
    const config = await request()
    ctx.emit('session/disposed', old.session as never)
    agent.session = { ...old.session }
    await request()
    endStep(old.session)
    ctx.emit('agent/assistant-stream', { agent: old, frame: { type: 'start', attemptId: 'old', turn: 1, step: 1 } } as never)
    await ctx.waterfall('agent/request-finish', { ...payload, agent: old, config, attemptId: 'old',
      reason: { kind: 'error', failure: { code: 'TIMEOUT' } } } as never, async () => undefined)
    expect(valueModeState.getSessionMetrics(agent.id).expertCalls).toBe(1)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
    endStep()
    expect(valueModeState.getSessionMetrics(agent.id).expertCalls).toBe(0)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(3)
  })

  it('does not roll back started streams or finished attempts without stream frames', async () => {
    const { ctx, agent, payload, request, endStep } = fixture('subagent')
    const before = valueModeState.getSessionMetrics(agent.id).executorCalls
    const config = await request()
    await ctx.waterfall('agent/request-finish', { ...payload, config, attemptId: 'complete', reason: { kind: 'stop' } } as never,
      async () => undefined)
    endStep()
    payload.step++
    await request()
    ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'active', turn: 1, step: 2 } } as never)
    endStep()
    expect(valueModeState.getSessionMetrics(agent.id).executorCalls).toBe(before + 2)
    ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', attemptId: 'active',
      outcome: { kind: 'committed', eventType: 'assistant/message' } } } as never)
    expect(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls.map(([event]) => event.event === 'cost_mode_route' && event.params.result))
      .toEqual(['started', 'success', 'started', 'success'])
  })
  it('counts starts, genuine successful settlements and duplicate end frames correctly',async()=>{
    const {ctx,agent,request}=fixture()
    expect((await request()).model).toBe('deepseek-reasoner')
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(1)
    ctx.emit('agent/assistant-stream',{agent,frame:{type:'start',attemptId:'attempt-1',turn:1,step:1,revision:1}} as never)
    const end={agent,frame:{type:'end',attemptId:'attempt-1',revision:1,index:0,outcome:{kind:'committed',eventType:'assistant/message',seq:1}}}
    ctx.emit('agent/assistant-stream',end as never); ctx.emit('agent/assistant-stream',end as never)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
    expect(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls[1][0]).toMatchObject({event:'cost_mode_route',params:{role:'main',strategy:'saving',result:'success',model:'deepseek-reasoner',error_type:'none'}})
    expect(JSON.stringify(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls)).not.toContain('private-session')
  })
  it('preserves retry decisions, failure information and the next attempt result',async()=>{
    const {ctx,agent,payload,request}=fixture('subagent')
    await request()
    const failure={...payload,config:{provider:'deepseek',model:'deepseek-chat'},reason:{kind:'error',failure:{code:'rate-limit',status:429,message:'secret response body'}}}
    expect(await ctx.waterfall('agent/request-finish', failure as never, async () => ({ kind: 'retry' }) as const)).toEqual({ kind: 'retry' })
    await request()
    ctx.emit('agent/assistant-stream',{agent,frame:{type:'start',attemptId:'retry',turn:1,step:1,revision:2}} as never)
    ctx.emit('agent/assistant-stream',{agent,frame:{type:'end',attemptId:'retry',revision:2,index:0,outcome:{kind:'committed',eventType:'assistant/message',seq:2}}} as never)
    const calls=vi.mocked(emitValueModeRuntimeTelemetry).mock.calls.map(c=>c[0])
    expect(calls).toHaveLength(4)
    expect(calls[1]).toMatchObject({params:{role:'subagent',result:'failure',error_type:'rate_limit',model:'deepseek-chat'}})
    expect(calls[3]).toMatchObject({params:{result:'success'}})
    expect(JSON.stringify(calls)).not.toContain('secret response body')
  })
  it('counts provider usage from a failed attempt and its retry once each in SDK order', async () => {
    const { ctx, agent, payload, request } = fixture('subagent')
    const before = valueModeState.getSessionMetrics(agent.id)
    const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
    const usage = { inputTokens: 17, outputTokens: 4 }
    await request()
    const attemptId = 'interrupted-stream'
    emit({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
    emit({ type: 'chunk', attemptId, revision: 2, index: 0, chunk: { type: 'usage', usage } })
    emit({ type: 'end', attemptId, revision: 3, index: 1,
      outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 1 } })
    const failure = { ...payload, attemptId, usage, config: { provider: 'deepseek', model: 'deepseek-chat' },
      reason: { kind: 'error', failure: { code: 'ETIMEDOUT', message: 'Interrupted stream' } } }
    expect(await ctx.waterfall('agent/request-finish', failure as never, async () => ({ kind: 'retry' }) as const))
      .toEqual({ kind: 'retry' })
    await request()
    emit({ type: 'start', attemptId: 'retry', revision: 4, turn: 1, step: 1 })
    await ctx.waterfall('agent/request-finish', failure as never, async () => undefined)
    emit({ type: 'chunk', attemptId: 'retry', revision: 5, index: 0,
      chunk: { type: 'usage', usage: { inputTokens: 13, outputTokens: 6 } } })
    emit({ type: 'end', attemptId: 'retry', revision: 6, index: 1,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: 2 } })
    const after = valueModeState.getSessionMetrics(agent.id)
    expect(after.executorCalls).toBe(before.executorCalls + 2)
    expect(after.executorTokens).toEqual({
      inputTokens: before.executorTokens.inputTokens + 30, outputTokens: before.executorTokens.outputTokens + 10,
    })
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(4)
  })
  it('settles measured usage if the stream throws before finish and the SDK skips request-finish', async () => {
    const { ctx, agent, payload, request, endStep } = fixture()
    const before = valueModeState.getSessionMetrics(agent.id)
    const config = await request()
    const attemptId = 'middleware-threw'
    const usage = { inputTokens: 23, outputTokens: 8 }
    const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
    emit({ type: 'start', attemptId, turn: 1, step: 1 })
    emit({ type: 'chunk', attemptId, chunk: { type: 'usage', usage } })
    emit({ type: 'end', attemptId, outcome: { kind: 'committed', eventType: 'assistant/attempt' } })
    endStep({ ...agent.session })
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledOnce()
    endStep()
    endStep()
    const after = valueModeState.getSessionMetrics(agent.id)
    expect(after.expertTokens).toEqual({
      inputTokens: before.expertTokens.inputTokens + usage.inputTokens,
      outputTokens: before.expertTokens.outputTokens + usage.outputTokens,
    })
    expect(after.expertCalls).toBe(before.expertCalls + 1)
    await ctx.waterfall('agent/request-finish', { ...payload, config, attemptId, usage,
      reason: { kind: 'error', failure: { code: 'TIMEOUT' } } } as never, async () => undefined)
    expect(valueModeState.getSessionMetrics(agent.id)).toEqual(after)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      params: expect.objectContaining({ result: 'failure', error_type: 'unknown' }),
    }))
  })
  it('keeps a long stream with recent deltas when another session triggers stale request cleanup', async () => {
    const { ctx, agent, payload, request } = fixture()
    const before = valueModeState.getSessionMetrics(agent.id)
    const attemptId = 'long-stream'
    const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    try {
      await request()
      emit({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
      now.mockReturnValue(start + 7 * 60_000)
      emit({ type: 'chunk', attemptId, revision: 2, index: 0, time: Date.now(),
        chunk: { type: 'text-delta', index: 0, text: 'Still generating' } })
      now.mockReturnValue(start + 11 * 60_000)
      const other = { ...agent, id: 'other-session', session: { ...agent.session } }
      await ctx.bail('agent/request', { ...payload, agent: other } as never, async () => other.model.current())
      emit({ type: 'chunk', attemptId, revision: 3, index: 1, time: Date.now(),
        chunk: { type: 'usage', usage: { inputTokens: 91, outputTokens: 38 } } })
      emit({ type: 'end', attemptId, revision: 4, index: 2,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 } })
      expect(valueModeState.getSessionMetrics(agent.id).expertTokens).toEqual({
        inputTokens: before.expertTokens.inputTokens + 91, outputTokens: before.expertTokens.outputTokens + 38,
      })
    } finally {
      now.mockRestore()
    }
  })
  it.each([
    ['error', 'failure', 'timeout'],
    ['aborted', 'cancelled', 'cancelled'],
  ] as const)('settles the %s stream even when an earlier retry policy owns request-finish', async (kind, result, errorType) => {
    const { ctx, agent, payload, request } = fixture()
    const before = valueModeState.getSessionMetrics(agent.id)
    const skip = vi.fn(async () => undefined)
    ctx.on('agent/request-finish', skip, { prepend: true })
    const config = await request()
    const attemptId = 'short-circuited'
    const usage = { inputTokens: 170, outputTokens: 35 }
    const empty = { inputTokens: 0, outputTokens: 0 }
    const reason = { kind, failure: { code: 'TIMEOUT', message: 'Private upstream error' } }
    const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
    emit({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
    const chunks = [
      { type: 'text-delta', text: 'Partial response', index: 0 },
      { type: 'usage', usage }, { type: 'usage', usage: empty }, { type: 'finish', reason },
    ]
    chunks.forEach((chunk, index) => emit({ type: 'chunk', attemptId, revision: index + 2, index, chunk }))
    const end = { type: 'end', attemptId, revision: 6, index: chunks.length,
      outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 1 } }
    emit(end)
    emit(end)
    const retry = vi.fn(async () => ({ kind: 'retry' }) as const)
    await ctx.waterfall('agent/request-finish', { ...payload, config, attemptId, usage: empty, reason } as never, retry)
    expect(skip).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
    expect(valueModeState.getSessionMetrics(agent.id).expertTokens).toEqual({
      inputTokens: before.expertTokens.inputTokens + 170, outputTokens: before.expertTokens.outputTokens + 35,
    })
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      params: expect.objectContaining({ result, error_type: errorType }),
    }))
    expect(JSON.stringify(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls)).not.toContain('Private upstream error')
  })
  it.each(['assistant/message', 'assistant/attempt'])(
    'closes an interrupted %s without a request-finish event and keeps the last measured usage',
    async eventType => {
      const { ctx, agent, request, payload } = fixture()
      const controller = new AbortController()
      payload.signal = controller.signal
      const before = valueModeState.getSessionMetrics(agent.id)
      await request()
      const attemptId = 'user-aborted'
      const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
      emit({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
      emit({ type: 'chunk', attemptId, revision: 2, index: 0,
        chunk: { type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } } })
      emit({ type: 'chunk', attemptId, revision: 3, index: 1,
        chunk: { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } } })
      controller.abort()
      const end = { type: 'end', attemptId, revision: 4, index: 2,
        outcome: { kind: 'committed', eventType, seq: 1 } }
      emit(end)
      emit(end)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
        params: expect.objectContaining({ result: 'cancelled', error_type: 'cancelled' }),
      }))
      expect(valueModeState.getSessionMetrics(agent.id).expertTokens).toEqual({
        inputTokens: before.expertTokens.inputTokens + 12, outputTokens: before.expertTokens.outputTokens + 3,
      })
    },
  )
  it('rolls back a budget denial even when cancellation skips request-finish', async () => {
    const { ctx, agent, payload, request, endStep } = fixture('subagent')
    const controller = new AbortController()
    payload.signal = controller.signal
    const before = valueModeState.getSessionMetrics(agent.id)
    await request()
    const attemptId = 'denied-before-abort'
    const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
    emit({ type: 'start', attemptId, turn: 1, step: 1 })
    emit({ type: 'chunk', attemptId, chunk: { type: 'finish',
      reason: { kind: 'error', failure: { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT } } } })
    controller.abort()
    emit({ type: 'end', attemptId, outcome: { kind: 'committed', eventType: 'assistant/attempt' } })
    endStep()
    expect(valueModeState.getSessionMetrics(agent.id)).toEqual(before)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
    expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      params: expect.objectContaining({ result: 'cancelled', error_type: 'cancelled' }),
    }))
  })
  it.each([false, true])('removes an undispatched worker and closes its attempt (stream frames: %s)', async withFrames => {
    const { ctx, agent, payload, request } = fixture('subagent')
    const stopAgents = ctx.provide('agents', { get: () => agent } as never)
    const stopSessions = ctx.provide('sessions', { flush: async () => {} } as never)
    try {
      const before = valueModeState.getSessionMetrics(agent.id).executorCalls
      const beforeGlobal = valueModeState.getGlobalMetrics().executorCalls
      await request()
      expect(valueModeState.getSessionMetrics(agent.id).executorCalls).toBe(before + 1)
      const failure = { ...payload, config: { provider: 'deepseek', model: 'deepseek-chat' },
        reason: { kind: 'error', failure: { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT, message: 'Shared request limit reached.' } } }
      if (withFrames) {
        const attemptId = 'undispatched'
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId, turn: 1, step: 1, revision: 1 } } as never)
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId, revision: 2, index: 0,
          chunk: { type: 'finish', reason: failure.reason } } } as never)
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', attemptId, revision: 3, index: 1,
          outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 1 } } } as never)
      }
      const retry = vi.fn(async () => ({ kind: 'retry' }) as const)
      expect(await ctx.waterfall('agent/request-finish', failure as never, retry)).toBeUndefined()
      expect(await ctx.waterfall('agent/request-finish', failure as never, retry)).toBeUndefined()
      expect(retry).not.toHaveBeenCalled()
      expect(valueModeState.getSessionMetrics(agent.id).executorCalls).toBe(before)
      expect(valueModeState.getGlobalMetrics().executorCalls).toBe(beforeGlobal)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenCalledTimes(2)
      expect(emitValueModeRuntimeTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
        params: expect.objectContaining({ role: 'subagent', result: 'cancelled' }),
      }))
    } finally {
      await stopSessions()
      await stopAgents()
    }
  })
  it.each([['main', 'expertTokens'], ['subagent', 'executorTokens']] as const)(
    'records final usage for a settled %s attempt without counting a call twice',
    async (role, tokenField) => {
      const { ctx, agent, request } = fixture(role === 'subagent' ? role : undefined)
      const before = valueModeState.getSessionMetrics(agent.id)
      await request()
      const attemptId = 'measured-attempt'
      const emit = (frame: unknown) => ctx.emit('agent/assistant-stream', { agent, frame } as never)
      emit({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
      emit({ type: 'chunk', attemptId, revision: 1, index: 0, chunk: { type: 'usage', usage: { inputTokens: 11, outputTokens: 2 } } })
      emit({ type: 'chunk', attemptId, revision: 1, index: 1, chunk: { type: 'usage', usage: { inputTokens: 11, outputTokens: 7 } } })
      const end = { type: 'end', attemptId, revision: 1, index: 2,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 } }
      emit(end)
      emit(end)
      const after = valueModeState.getSessionMetrics(agent.id)
      expect(after[tokenField]).toEqual({
        inputTokens: before[tokenField].inputTokens + 11,
        outputTokens: before[tokenField].outputTokens + 7,
      })
      const callField = role === 'subagent' ? 'executorCalls' : 'expertCalls'
      expect(after[callField]).toBe(before[callField] + 1)
    },
  )
  it('treats abandoned streams as cancellation rather than success',async()=>{
    const {ctx,agent,request}=fixture()
    await request()
    ctx.emit('agent/assistant-stream',{agent,frame:{type:'start',attemptId:'a',turn:1,step:1,revision:1}} as never)
    ctx.emit('agent/assistant-stream',{agent,frame:{type:'end',attemptId:'a',revision:1,index:0,outcome:{kind:'abandoned'}}} as never)
    expect(vi.mocked(emitValueModeRuntimeTelemetry).mock.calls[1][0]).toMatchObject({params:{result:'cancelled',error_type:'cancelled'}})
    expect(routeErrorType({status:401})).toBe('auth')
    expect(routeErrorType({code:'ETIMEDOUT'})).toBe('timeout')
  })
  it('releases per-session counters when the public session lifecycle ends', async () => {
    const { ctx, agent, request } = fixture()
    const sessionId = agent.id + '-disposed'
    agent.id = sessionId
    const before = valueModeState.getGlobalMetrics()
    await request()
    expect(valueModeState.getGlobalMetrics().activeSessions).toBe(before.activeSessions + 1)
    ctx.emit('session/disposed', { id: sessionId } as never)
    const after = valueModeState.getGlobalMetrics()
    expect(after.activeSessions).toBe(before.activeSessions)
    expect(after.expertCalls).toBe(before.expertCalls + 1)
  })
})
