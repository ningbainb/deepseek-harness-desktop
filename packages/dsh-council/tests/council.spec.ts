import { describe, expect, it } from 'vitest'
import { councilHistoryReader, recentCouncils } from '../src/client/council-history.ts'
import { conductCouncil, type CouncilModel, type CouncilRequest } from '../src/core/conduct.ts'
import { decodeCouncilResult, encodeCouncilResult, parseCouncilInput } from '../src/core/protocol.ts'

const routes = [
  { provider: 'http-one', model: 'fixture-one' },
  { provider: 'http-two', model: 'fixture-two' },
  { provider: 'acp-three', model: 'fixture-three' },
]
const verdict = JSON.stringify({ conclusion: 'Final recommendation', consensus: ['Shared view'], differences: ['A material risk'] })
const run = (mode: 'quick' | 'deep' | 'debate', model: CouncilModel, roster = routes, timeout?: number) =>
  conductCouncil({ mode, question: 'How should we evaluate the plan?' }, roster, model, new AbortController().signal, timeout)

describe('council history during live streams', () => {
  const start = { type: 'event', event: { type: 'command/run', data: { commandId: 'card', name: 'council' } } }
  const done = { type: 'event', event: { type: 'command/done', data: { commandId: 'card', kind: 'error', text: 'Cancelled' } } }
  const delta = { type: 'transient', event: { type: 'assistant/live-chunk' } }
  const durable = { type: 'event', event: { type: 'assistant/message' } }
  it('counts only durable events towards the bounded history, including on remount', () => {
    const live = Array.from({ length: 4096 }, () => delta)
    const prior = Array.from({ length: 1199 }, () => durable)
    expect(recentCouncils([start, ...prior, ...live])).toEqual([{ id: 'card', outcome: null }])
    expect(recentCouncils([start, ...prior, durable, ...live])).toEqual([])
  })

  it('keeps a stable result without expanding a live window again until a durable event or a revision gap', () => {
    let reads = 0
    type Entry = typeof start | typeof done | typeof delta
    let entries: Entry[] = [start]
    let revision = 0
    const frame = (kind: string, tail: Entry[]) => ({
      revision: ++revision, change: { kind, entries: tail }, get entries() { reads++; return entries },
    })
    let current = frame('replace', entries)
    const read = councilHistoryReader({ getSnapshot: () => current, subscribe: () => () => {} })
    const first = read()
    expect(first).toEqual([{ id: 'card', outcome: null }])
    for (let i = 0; i < 4096; i++) {
      current = frame('append', [delta])
      expect(read()).toBe(first)
    }
    expect(reads).toBe(1)
    entries = [start, done]
    current = frame('append', [done])
    expect(read()).toEqual([{ id: 'card', outcome: { kind: 'error', text: 'Cancelled' } }])
    expect(reads).toBe(2)
    entries = []
    revision++
    current = frame('append', [delta])
    expect(read()).toEqual([])
    entries = [start]
    current = frame('prepend', entries)
    expect(read()).toEqual(first)
    entries = []
    current = frame('replace', entries)
    expect(read()).toEqual([])
    expect(reads).toBe(5)
  })
})

describe('council orchestration', () => {
  it('hides sentence-final identities from peers and chair while preserving longer identifiers', async () => {
    const inputs: string[] = []
    const result = await run('deep', async request => {
      if (request.phase === 'answer') return 'I am fixture-one. See fixture-one.md and fixture-one-v2.'
      inputs.push(request.input)
      if (request.phase === 'review') return JSON.stringify({ critique: 'Reviewed by http-two.' })
      return verdict
    })
    expect(inputs).toHaveLength(4)
    for (const input of inputs) {
      expect(input).toContain('I am [anonymous]. See fixture-one.md and fixture-one-v2.')
    }
    expect(inputs[3]).toContain('Reviewed by [anonymous].')
    expect(result?.proposals[0]?.text).toContain('I am fixture-one.')
  })

  it('issues concurrent blind proposals and then a single chair request in quick mode', async () => {
    const calls: CouncilRequest[] = []
    const pending: (() => void)[] = []
    const result = await run('quick', async request => {
      calls.push(request)
      if (request.phase === 'verdict') return verdict
      await new Promise<void>(resolve => {
        pending.push(resolve)
        if (pending.length === 3) pending.forEach(release => release())
      })
      expect(Object.keys(JSON.parse(request.input))).toEqual(['question'])
      return 'Independent approach'
    }, routes, 100)
    expect(calls.map(call => call.phase)).toEqual(['answer', 'answer', 'answer', 'verdict'])
    expect(result?.conclusion).toBe('Final recommendation')
    expect(result?.consensus).toEqual(['Shared view'])
    expect(result?.differences).toEqual(['A material risk'])
    expect(result && decodeCouncilResult(encodeCouncilResult(result))).toEqual(result)
  })

  it('withholds route labels and the reviewers own proposal in anonymous ranking', async () => {
    const result = await run('deep', async request => {
      if (request.phase === 'answer') return 'Proposal authored by ' + request.route.model + ' on ' + request.route.provider
      if (request.phase === 'verdict') {
        expect(JSON.parse(request.input).reviews).toHaveLength(3)
        return verdict
      }
      const data = JSON.parse(request.input)
      const own = ['A', 'B', 'C'][routes.indexOf(request.route)]
      expect(data.proposals).toHaveLength(2)
      expect(data.proposals.map((proposal: { id: string }) => proposal.id)).not.toContain(own)
      for (const model of routes) {
        expect(request.input).not.toContain(model.provider)
        expect(request.input).not.toContain(model.model)
      }
      return JSON.stringify({ ranking: [own, data.proposals[0].id, data.proposals[0].id], critique: 'Check requirements' })
    })
    expect(result?.reviews.map(review => review.ranking)).toEqual([['B'], ['A'], ['A']])
    expect(result?.proposals.every(proposal => proposal.text.includes('Proposal authored by'))).toBe(true)
  })

  it('gives one model two distinct independent roles and one rebuttal per side', async () => {
    const result = await run('debate', async request => {
      if (request.phase === 'answer') return request.role === 'red' ? 'In favor' : 'The strongest concern'
      if (request.phase === 'review') {
        const input = JSON.parse(request.input)
        expect(input.proposals[0].role).not.toBe(input.own.role)
        expect(request.system).toContain('Rebut')
        return 'My response to the objection'
      }
      return verdict
    }, [routes[2]!])
    expect(result?.singleModel).toBe(true)
    expect(result?.proposals.map(proposal => proposal.role)).toEqual(['red', 'blue'])
    expect(result?.reviews).toHaveLength(2)
  })

  it('routes around a timed-out model and keeps the round alive', async () => {
    const calls: CouncilRequest[] = []
    const result = await run('deep', request => {
      calls.push(request)
      if (request.route === routes[0]) return new Promise(() => {})
      return Promise.resolve(request.phase === 'verdict' ? verdict : 'Retain the available response')
    }, routes, 12)
    expect(result?.unavailable).toBe(1)
    expect(result?.proposals.map(proposal => proposal.id)).toEqual(['B', 'C'])
    expect(calls.filter(call => call.route === routes[0])).toHaveLength(1)
    expect(calls.at(-1)?.route).toBe(routes[1])
  })

  it('does not dispatch queued members once a concurrent cancellation has won', async () => {
    const controller = new AbortController()
    const calls: CouncilRequest[] = []
    const pending = conductCouncil({ mode: 'deep', question: 'Compare' }, routes, async request => {
      calls.push(request)
      controller.abort()
      return 'Too late'
    }, controller.signal)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.map(request => request.route)).toEqual([routes[0]])
  })

  it('falls back to an available response if the chair fails and propagates cancellation', async () => {
    const result = await run('quick', async request => {
      if (request.phase === 'verdict') throw new Error('provider down')
      return 'Usable draft'
    }, [routes[0]!])
    expect(result).toMatchObject({ synthesized: false, unavailable: 1, conclusion: 'Usable draft' })
    const controller = new AbortController()
    const pending = conductCouncil({ mode: 'quick', question: 'Test' }, routes, () => new Promise(() => {}), controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('parses explicit existing routes and rejects ambiguous payloads', () => {
    expect(parseCouncilInput(' deep --models http-one/vendor/model,acp-three/default -- compare the results')).toEqual({
      mode: 'deep', question: 'compare the results', routes: [
        { provider: 'http-one', model: 'vendor/model' }, { provider: 'acp-three', model: 'default' },
      ],
    })
    expect(parseCouncilInput(' -- deep learning')).toEqual({ mode: 'quick', question: 'deep learning' })
    expect(parseCouncilInput('quick --models http-one/model,http-one/model -- duplicate')).toBeUndefined()
    expect(parseCouncilInput('deep --models bad-route missing-separator')).toBeUndefined()
    expect(decodeCouncilResult('dsh-council:v1\n{"proposals":[null]}')).toBeUndefined()
  })
})
