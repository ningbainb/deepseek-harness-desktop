import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createUserMessage, LlmAdapter, LlmAttemptId, LlmRuntime, markAgentLoopRequest, ToolCallId,
  type GenerateOptions, type LlmFailure, type StreamChunk, type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type { ToolDispatchExecution, ToolExecution } from '@deepseek-ai/dsh-tools'
import { installSubagentRequestBudget, VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE, VALUE_MODE_SUBAGENT_REQUEST_LIMIT } from '../src/subagent-budget.ts'
import { openSubagentBudgetLedger } from '../src/subagent-budget-ledger.ts'

const stopped = { type: 'finish', reason: { kind: 'stop' } } as const
const providerFailure = { code: 'RATE_LIMITED', message: 'Retry later' }
const denied = [{ type: 'finish', reason: { kind: 'error', failure: { code: 'VALUE_MODE_SUBAGENT_REQUEST_LIMIT' } } }]
const cleanups: Array<() => Promise<void>> = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()))
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
})

function ledgerPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-value-mode-budget-'))
  directories.push(directory)
  return join(directory, 'subagent-budget.sqlite')
}

function message(source: object = { kind: 'user' }) {
  return createUserMessage({ source: source as UserMessage['source'], content: [{ type: 'text', text: 'Check the result' }] })
}

function relay(sender: Agent) {
  return message({ kind: 'agent-message', form: 'relay', senderSessionId: sender.id })
}

function fixture(limit = 1, path = ledgerPath()) {
  const ctx = new Context()
  const ledger = openSubagentBudgetLedger(path)
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    try { await ctx.fiber.dispose() } finally { ledger.close() }
  }
  cleanups.push(close)
  const runtime = new LlmRuntime(ctx)
  const agents = new Map<Agent['id'], Agent>()
  ctx.provide('agents', { get: (id: Agent['id']) => agents.get(id) } as Context['agents'])
  const reachedProvider: Array<GenerateOptions['sessionId']> = []
  let response: StreamChunk[] | AsyncIterable<StreamChunk> = [stopped]
  class FixtureAdapter extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'chosen', name: 'Fixture model' }] }
    async *stream(options: GenerateOptions) {
      options.signal?.throwIfAborted()
      reachedProvider.push(options.sessionId)
      yield* response
    }
  }
  const adapter = new FixtureAdapter()
  const prepare = vi.spyOn(adapter, 'prepareCall')
  runtime.registerAdapter(['fixture'], adapter)
  const limits = new Map<Agent, number>()
  let ledgerAvailable = true
  installSubagentRequestBudget(ctx, agent => limits.get(agent), () => ledgerAvailable ? ledger : undefined)

  function makeAgent(id: string, options: { parent?: Agent; subagent?: boolean; valueMode?: boolean } = {}) {
    const { parent, subagent, valueMode } = options
    const agent = { id, session: { id, header: { origin: subagent ? 'subagent' : undefined, parentSession: parent?.id } } } as unknown as Agent
    agents.set(agent.id, agent)
    if (valueMode) limits.set(agent, limit)
    return agent
  }

  async function step(agent: Agent, turn: number, messages: UserMessage[], signal = new AbortController().signal) {
    const payload = { agent, messages, turn, step: 1, signal, modelSelection: { provider: 'fixture', model: 'chosen' } }
    await ctx.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages }) as const)
    return signal
  }

  function insert(agent: Agent, input: UserMessage) {
    ctx.emit('agent/inbox/inserted', { agent, message: input })
  }

  function claim(agent: Agent, turn: number, input: UserMessage) {
    ctx.emit('agent/inbox/claimed', { agent, turn, message: input })
  }

  function end(agent: Agent, turn: number) {
    ctx.emit('session/event', agent.session, { type: 'turn/end', data: { turn } } as never)
  }

  async function startWorker(agent: Agent, turn: number, input: UserMessage, signal?: AbortSignal) {
    insert(agent, input)
    claim(agent, turn, input)
    return step(agent, turn, [input], signal)
  }

  async function stream(agent: Agent, signal: AbortSignal, options: { purpose?: string; mark?: boolean } = {}) {
    const request = { provider: 'fixture', model: 'chosen', sessionId: agent.id, messages: [], signal,
      ...(options.purpose === undefined ? {} : { purpose: options.purpose }) } as GenerateOptions
    if (options.mark !== false) markAgentLoopRequest(request)
    const chunks: StreamChunk[] = []
    for await (const chunk of runtime.stream(request)) chunks.push(chunk)
    return chunks
  }

  function requestError(agent: Agent, turn: number, signal: AbortSignal, failure: LlmFailure) {
    const payload = { agent, turn, step: 1, signal, attemptId: LlmAttemptId('fixture-1'), startTime: 1, endTime: 2,
      config: { provider: 'fixture', model: 'chosen' },
      reason: { kind: 'error' as const, failure }, retryPolicy: undefined }
    return ctx.waterfall('agent/request-finish', payload, async () => ({ kind: 'retry' }) as const)
  }

  function toolExecution(agent: Agent, name: string, signal: AbortSignal): ToolDispatchExecution {
    const callId = ToolCallId(name)
    return { agent, name, signal, arguments: {}, callId, rootCallId: callId, token: {} as ToolExecution['token'] }
  }

  function tool(agent: Agent, name: string, signal: AbortSignal) {
    return ctx.waterfall('tools/pre-execute', toolExecution(agent, name, signal), async () => ({ kind: 'allow' }) as const)
  }

  function runTool(agent: Agent, name: string, signal: AbortSignal, body: () => Promise<void>) {
    return ctx.waterfall('tools/execute', toolExecution(agent, name, signal), async () => {
      await body()
      return { isError: false, value: null, content: [] } as const
    })
  }

  return { ctx, makeAgent, step, insert, claim, end, startWorker, stream, requestError, tool, runTool, limits, reachedProvider,
    path, close, disconnectLedger: () => { ledgerAvailable = false },
    prepare, respondWith: (chunks: StreamChunk[] | AsyncIterable<StreamChunk>) => { response = chunks } }
}

describe('Value Mode delegated model request budget', () => {
  it('restores exact pending relay attribution and provider usage after a Host restart and a newer user turn', async () => {
    const before = fixture()
    const root = before.makeAgent('root', { valueMode: true })
    const worker = before.makeAgent('worker', { parent: root, subagent: true })
    const waiting = before.makeAgent('waiting', { parent: root, subagent: true })
    const firstInput = message()
    await before.step(root, 1, [firstInput])
    const signal = await before.startWorker(worker, 1, relay(root))
    const usage = { inputTokens: 11, outputTokens: 6, totalTokens: 17 }
    before.respondWith([{ type: 'usage', usage }, stopped])
    expect(await before.stream(worker, signal)).toEqual([{ type: 'usage', usage }, stopped])
    const pending = relay(root)
    before.insert(waiting, pending)
    before.end(root, 1)
    await before.close()

    const after = fixture(4, before.path)
    const parent = after.makeAgent('root', { valueMode: true })
    const restored = after.makeAgent('waiting', { parent, subagent: true })
    const notice = message({ kind: 'subagent-settled', form: 'notice', senderSessionId: worker.id, summary: 'Work finished' })
    const resumedSignal = await after.step(parent, 2, [notice])
    expect(await after.tool(parent, 'subagent', resumedSignal)).toMatchObject({ kind: 'deny', info: { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT } })
    after.end(parent, 2)
    await after.step(parent, 3, [message()])
    after.claim(restored, 1, { ...pending })
    const childSignal = await after.step(restored, 1, [pending])
    expect(await after.stream(restored, childSignal)).toMatchObject(denied)
    expect(after.reachedProvider).toEqual([])

    after.end(restored, 1)
    expect(await after.stream(restored, await after.startWorker(restored, 2, message()))).toEqual([stopped])
    after.end(restored, 2)
    expect(await after.stream(restored, await after.startWorker(restored, 3, relay(parent)))).toEqual([stopped])
    const sqlite = new DatabaseSync(before.path, { readOnly: true })
    try {
      const saved = sqlite.prepare(`SELECT outcome, input_tokens, output_tokens, total_tokens
        FROM subagent_budget_requests WHERE controller_id = ? AND task_id = ?`).all(root.id, firstInput.id)
      expect(saved).toEqual([{ outcome: 'completed', input_tokens: 11, output_tokens: 6, total_tokens: 17 }])
    } finally { sqlite.close() }
  })

  it('rejects an exact restored relay that has no confirmed binding to an existing allowance', async () => {
    const f = fixture()
    const root = f.makeAgent('root', { valueMode: true })
    const child = f.makeAgent('child', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const unbound = relay(root)
    f.claim(child, 1, unbound)
    const signal = await f.step(child, 1, [unbound])
    expect(await f.stream(child, signal)).toMatchObject([
      { type: 'finish', reason: { kind: 'error', failure: { code: VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE } } },
    ])
    expect(f.reachedProvider).toEqual([])
  })

  it('stops delegated work when the allowance ledger is unavailable and preserves direct controller work', async () => {
    const f = fixture()
    f.disconnectLedger()
    const root = f.makeAgent('root', { valueMode: true })
    const child = f.makeAgent('child', { parent: root, subagent: true })
    const signal = await f.step(root, 1, [message()])
    expect(await f.tool(root, 'subagent', signal)).toMatchObject({ kind: 'deny', info: { code: VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE } })
    expect(await f.stream(child, await f.startWorker(child, 1, relay(root)))).toMatchObject([
      { type: 'finish', reason: { kind: 'error', failure: { code: VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE } } },
    ])
    expect(await f.stream(root, signal)).toEqual([stopped])
    expect(f.reachedProvider).toEqual([root.id])
  })

  it('shares one allowance across concurrent siblings and descendant work', async () => {
    const f = fixture(2)
    const root = f.makeAgent('root', { valueMode: true })
    await f.step(root, 1, [message()])
    const left = f.makeAgent('left', { parent: root, subagent: true })
    const right = f.makeAgent('right', { parent: root, subagent: true })
    const grandchild = f.makeAgent('grandchild', { parent: left, subagent: true })
    const leftSignal = await f.startWorker(left, 1, relay(root))
    const rightSignal = await f.startWorker(right, 1, relay(root))
    const grandchildSignal = await f.startWorker(grandchild, 1, relay(left))

    expect(await Promise.all([f.stream(left, leftSignal), f.stream(grandchild, grandchildSignal), f.stream(right, rightSignal)]))
      .toMatchObject([[stopped], [stopped], denied])
    expect(f.reachedProvider).toEqual([left.id, grandchild.id])
  })

  it('carries the original allowance through delayed claims and later steering', async () => {
    const f = fixture()
    const root = f.makeAgent('root', { valueMode: true })
    const first = f.makeAgent('first', { parent: root, subagent: true })
    const delayed = f.makeAgent('delayed', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const firstSignal = await f.startWorker(first, 1, relay(root))
    expect(await f.stream(first, firstSignal)).toEqual([stopped])
    const oldInput = relay(root)
    f.insert(delayed, oldInput)
    f.end(root, 1)
    await f.step(root, 2, [message()])
    f.end(root, 1)
    f.claim(delayed, 1, { ...oldInput })
    const delayedSignal = await f.step(delayed, 1, [oldInput])
    const newSteering = relay(root)
    f.insert(delayed, newSteering)
    f.claim(delayed, 1, newSteering)
    await f.step(delayed, 1, [newSteering, message()], delayedSignal)

    expect(await f.stream(delayed, delayedSignal)).toMatchObject(denied)
    f.end(delayed, 1)
    const newSignal = await f.startWorker(delayed, 2, relay(root))
    expect(await f.stream(delayed, newSignal)).toEqual([stopped])
    expect(f.reachedProvider).toEqual([first.id, delayed.id])
  })

  it('keeps an exhausted allowance when an automatic settlement wakes the controller', async () => {
    const f = fixture()
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const childSignal = await f.startWorker(worker, 1, relay(root))
    expect(await f.stream(worker, childSignal)).toEqual([stopped])
    f.end(root, 1)
    f.end(worker, 1)
    f.limits.set(root, 3)
    const notice = message({ kind: 'subagent-settled', form: 'notice', summary: 'Worker settled', senderSessionId: worker.id })
    await f.step(root, 2, [notice])

    expect(await f.stream(worker, await f.startWorker(worker, 2, relay(root)))).toMatchObject(denied)
    expect(f.reachedProvider).toEqual([worker.id])
  })

  it('binds a delayed workflow delivery to the tool caller’s original turn', async () => {
    const f = fixture(0)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('background-worker', { parent: root, subagent: true })
    const rootSignal = await f.step(root, 1, [message()])
    const deliver = Promise.withResolvers<void>()
    let workerSignal: Promise<AbortSignal> | undefined
    await f.runTool(root, 'workflow', rootSignal, async () => {
      workerSignal = deliver.promise.then(() => f.startWorker(worker, 1, relay(root)))
    })
    f.end(root, 1)
    f.limits.set(root, 1)
    await f.step(root, 2, [message()])
    deliver.resolve()

    expect(await f.stream(worker, (await workerSignal)!)).toMatchObject(denied)
    expect(f.reachedProvider).toEqual([])
  })

  it('cleans queued attribution when the exact item is discarded or its session is disposed', async () => {
    const f = fixture(0)
    const root = f.makeAgent('root', { valueMode: true })
    const discarded = f.makeAgent('discarded', { parent: root, subagent: true })
    const disposed = f.makeAgent('disposed', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const discardedInput = relay(root)
    const disposedInput = relay(root)
    f.insert(discarded, discardedInput)
    f.insert(disposed, disposedInput)
    f.ctx.emit('agent/inbox/discarded', { agent: discarded, message: discardedInput })
    f.ctx.emit('session/disposed', disposed.session)
    f.end(root, 1)

    expect(await f.stream(discarded, await f.startWorker(discarded, 1, discardedInput))).toEqual([stopped])
    expect(await f.stream(disposed, await f.startWorker(disposed, 1, disposedInput))).toEqual([stopped])
    expect(f.reachedProvider).toEqual([discarded.id, disposed.id])
  })

  it('leaves direct human follow-ups, controller requests, generic forks and unrelated relays independent', async () => {
    const f = fixture(0)
    const root = f.makeAgent('root', { valueMode: true })
    const ordinary = f.makeAgent('ordinary')
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    const fork = f.makeAgent('fork', { parent: root })
    const rootSignal = await f.step(root, 1, [message()])
    expect(await f.stream(worker, await f.startWorker(worker, 1, relay(root)))).toMatchObject(denied)
    f.end(worker, 1)

    expect(await f.stream(worker, await f.startWorker(worker, 2, message()))).toEqual([stopped])
    f.end(worker, 2)
    expect(await f.stream(worker, await f.startWorker(worker, 3, relay(ordinary)))).toEqual([stopped])
    expect(await f.stream(fork, await f.startWorker(fork, 1, relay(root)))).toEqual([stopped])
    expect(await f.stream(root, rootSignal)).toEqual([stopped])
    expect(await f.stream(ordinary, await f.step(ordinary, 1, [message()]))).toEqual([stopped])
    expect(f.reachedProvider).toEqual([worker.id, worker.id, fork.id, root.id, ordinary.id])
  })

  it('counts an errored partial attempt and its retry while skipping aborted and auxiliary streams', async () => {
    const f = fixture(2)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    const abandoned = f.makeAgent('abandoned', { parent: root, subagent: true })
    const abort = new AbortController()
    await f.step(root, 1, [message()])
    const signal = await f.startWorker(worker, 1, relay(root))
    await f.startWorker(abandoned, 1, relay(root), abort.signal)
    abort.abort()
    expect(await f.stream(abandoned, abort.signal)).toMatchObject([{ type: 'finish', reason: { kind: 'aborted' } }])
    expect(await f.stream(worker, signal, { purpose: 'fixture-auxiliary' })).toEqual([stopped])

    const partial = { type: 'text-delta', index: 0, text: 'Partial attempt' } as const
    f.respondWith([partial, { type: 'finish', reason: { kind: 'error', failure: providerFailure } }])
    const retry = vi.fn(async () => ({ kind: 'retry' }) as const)
    f.ctx.on('agent/request-finish', retry)
    expect(await f.stream(worker, signal)).toMatchObject([partial, { type: 'finish', reason: { kind: 'error', failure: providerFailure } }])
    expect(await f.requestError(worker, 1, signal, providerFailure)).toEqual({ kind: 'retry' })
    expect(await f.stream(worker, signal, { mark: false })).toHaveLength(2)
    const denial = await f.stream(worker, signal)
    expect(denial).toMatchObject(denied)
    const finish = denial[0]
    if (finish?.type !== 'finish' || finish.reason.kind !== 'error') throw new Error('expected a model budget failure')
    expect(await f.requestError(worker, 1, signal, finish.reason.failure)).toBeUndefined()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(f.reachedProvider).toEqual([worker.id, worker.id, worker.id])
  })

  it('blocks a cancelled worker before provider preparation without spending the shared allowance', async () => {
    const f = fixture(1)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const controller = new AbortController()
    const signal = await f.startWorker(worker, 1, relay(root), controller.signal)
    controller.abort()
    expect(await f.stream(worker, signal)).toMatchObject([{ type: 'finish', reason: { kind: 'aborted' } }])
    expect(f.prepare).not.toHaveBeenCalled()
    f.end(worker, 1)
    expect(await f.stream(worker, await f.startWorker(worker, 2, relay(root)))).toEqual([stopped])
    expect(f.reachedProvider).toEqual([worker.id])
  })

  it.each(['before', 'after'])('persists usage reported %s cancellation without waiting for the adapter to close',
    async timing => {
      const f = fixture(1)
      const root = f.makeAgent('root', { valueMode: true })
      const worker = f.makeAgent('worker', { parent: root, subagent: true })
      await f.step(root, 1, [message()])
      const controller = new AbortController()
      const signal = await f.startWorker(worker, 1, relay(root), controller.signal)
      const waiting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const closed = Promise.withResolvers<void>()
      const resumed = vi.fn()
      const receipt = { type: 'usage', usage: { inputTokens: 9, outputTokens: 7, totalTokens: 16 } } as const
      async function* stalled() {
        try {
          if (timing === 'before') yield receipt
          waiting.resolve()
          await release.promise
          if (timing === 'after') yield receipt
          else yield { type: 'text-delta', index: 0, text: 'Late response' } as const
          resumed()
          yield stopped
        } finally { closed.resolve() }
      }
      f.respondWith(stalled())
      const completed = vi.fn()
      const pending = f.stream(worker, signal).then(completed)
      using db = new DatabaseSync(f.path, { readOnly: true })
      const rows = db.prepare('SELECT outcome, input_tokens, output_tokens FROM subagent_budget_requests')
      const expected = { outcome: 'cancelled', input_tokens: 9, output_tokens: 7 }
      try {
        await waiting.promise
        controller.abort()
        expect(rows.all()).toEqual([timing === 'before' ? expected
          : { outcome: 'cancelled', input_tokens: null, output_tokens: null }])
        // The provider's outstanding read and its queued return are still blocked.
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(completed).toHaveBeenCalledOnce()
        expect(completed.mock.calls[0][0]).toMatchObject([
          ...(timing === 'before' ? [receipt] : []),
          { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } },
        ])
      } finally {
        release.resolve()
        await pending
        await closed.promise
      }
      expect(resumed).not.toHaveBeenCalled()
      expect(rows.all()).toEqual([expected])
      f.end(worker, 1)
      expect(await f.stream(worker, await f.startWorker(worker, 2, relay(root)))).toMatchObject(denied)
      expect(f.reachedProvider).toEqual([worker.id])
    })

  it('holds just one cancellation subscription across long streams and removes it on completion', async () => {
    const f = fixture(1)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const signal = await f.startWorker(worker, 1, relay(root))
    const add = vi.spyOn(signal, 'addEventListener')
    const remove = vi.spyOn(signal, 'removeEventListener')
    const delta = { type: 'text-delta', index: 0, text: 'x' } as const
    f.respondWith([...Array.from({ length: 4096 }, () => delta), stopped])
    const chunks = await f.stream(worker, signal)
    expect(chunks).toHaveLength(4097)
    expect(chunks.at(-1)).toEqual(stopped)
    expect(add).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1])
    expect(f.reachedProvider).toEqual([worker.id])
  })

  it('does not append another finish when an adapter stalls after a terminal chunk', async () => {
    const f = fixture(1)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const controller = new AbortController()
    const signal = await f.startWorker(worker, 1, relay(root), controller.signal)
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    async function* stalled() {
      try {
        yield stopped
        waiting.resolve()
        await release.promise
      } finally { closed.resolve() }
    }
    f.respondWith(stalled())
    const done = vi.fn()
    const pending = f.stream(worker, signal).then(done)
    try {
      await waiting.promise
      controller.abort()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(done).toHaveBeenCalledWith([stopped])
      using db = new DatabaseSync(f.path, { readOnly: true })
      expect(db.prepare('SELECT outcome FROM subagent_budget_requests').all()).toEqual([{ outcome: 'completed' }])
    } finally {
      release.resolve()
      await pending
      await closed.promise
    }
  })

  it('releases the consumer on abort while the provider is blocked in return()', async () => {
    const f = fixture(1)
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    await f.step(root, 1, [message()])
    const controller = new AbortController()
    const signal = await f.startWorker(worker, 1, relay(root), controller.signal)
    const closing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const closed = vi.fn()
    async function* slowClose() {
      try { yield { type: 'text-delta', index: 0, text: 'Started' } as const }
      finally {
        closing.resolve()
        await release.promise
        closed()
      }
    }
    f.respondWith(slowClose())
    const stream = f.ctx.llm.stream(markAgentLoopRequest({
      provider: 'fixture', model: 'chosen', sessionId: worker.id, signal, messages: [],
    }))
    const consume = async () => { for await (const chunk of stream) return chunk }
    const done = vi.fn()
    const pending = consume().then(done)
    try {
      await closing.promise
      controller.abort()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(done).toHaveBeenCalledWith({ type: 'text-delta', index: 0, text: 'Started' })
      expect(closed).not.toHaveBeenCalled()
    } finally {
      release.resolve()
      await pending
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    expect(closed).toHaveBeenCalledOnce()
  })

  it('denies only new worker spawns once the active controller allowance is exhausted', async () => {
    const f = fixture()
    const root = f.makeAgent('root', { valueMode: true })
    const worker = f.makeAgent('worker', { parent: root, subagent: true })
    const signal = await f.step(root, 1, [message()])
    expect(await f.tool(root, 'subagent', signal)).toEqual({ kind: 'allow' })
    await f.stream(worker, await f.startWorker(worker, 1, relay(root)))
    for (const name of ['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_teammate_role']) {
      expect(await f.tool(root, name, signal)).toMatchObject({ kind: 'deny',
        reason: expect.stringContaining('VALUE_MODE_SUBAGENT_REQUEST_LIMIT'), info: { code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT } })
    }
    expect(await f.tool(root, 'send_message', signal)).toEqual({ kind: 'allow' })
    f.end(root, 1)
    expect(await f.tool(root, 'subagent', signal)).toEqual({ kind: 'allow' })
  })
})
