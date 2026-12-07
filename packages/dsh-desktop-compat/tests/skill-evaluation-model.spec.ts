import type { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createSkillEvaluationModel } from '../src/skill-evaluation-model.ts'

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
  const prepareCall = vi.fn(async (config: CallConfig) => ({ config: {
    ...config, maxTokens: resolvedLimit ?? config.maxTokens,
  }, stream }))
  const llm = {
    listProviders: () => [{ id: 'configured' }],
    listModels: async () => [{ id: 'chosen', inputModalities: ['text'] }, { id: 'vision', inputModalities: ['image'] }],
    prepareCall,
  }
  const model = createSkillEvaluationModel({ llm, on: events.on.bind(events), effect: vi.fn() } as unknown as Context)
  return { model, stream, events, prepareCall, usage, setLimit: (value: number) => { resolvedLimit = value } }
}

it('uses one prepared SDK request per text sample with common controls and without tool or session data', async () => {
  const { model, stream, prepareCall, usage } = fixture()
  const signal = new AbortController().signal
  expect(await model.models('configured')).toEqual(['chosen'])
  await expect(model.prepare('configured', 'vision', 384, signal)).rejects.toThrow()
  const evaluation = await model.prepare('configured', 'chosen', 384, signal)
  const baseline = await evaluation.complete({ prompt: 'Frozen input', signal })
  const candidate = await evaluation.complete({ prompt: 'Frozen input', skill: 'Exact saved body', signal })
  expect(baseline).toMatchObject({ outcome: 'stop', text: 'Verified.', usage, controlsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) })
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
