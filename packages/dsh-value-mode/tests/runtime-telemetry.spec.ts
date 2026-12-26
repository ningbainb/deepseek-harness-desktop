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
    id: 'private-session', session: { header: { agentPreset: 'value-mode', origin } },
    model: { current: () => selection, select: (next: typeof selection) => { selection = next } },
  }
  const payload = { agent, turn: 1, step: 1, signal: new AbortController().signal }
  async function request() {
    ctx.emit('agent/inbox/claimed', { agent, turn: payload.turn } as never)
    return ctx.bail('agent/request', payload as never, async () => selection)
  }
  return { ctx, agent, payload, request }
}
describe('route settlement telemetry through official SDK events',()=>{
  beforeEach(()=>vi.mocked(emitValueModeRuntimeTelemetry).mockClear())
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
  it('removes an undispatched worker from the call totals and closes its route attempt', async () => {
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
