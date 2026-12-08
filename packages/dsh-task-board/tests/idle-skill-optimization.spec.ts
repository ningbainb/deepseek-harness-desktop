import { describe, expect, it, vi } from 'vitest'
import type { SkillCandidate } from '../src/core/skill-candidates.ts'
import type { SkillEvaluationCommand, SkillEvaluationReport } from '../src/core/skill-evaluation.ts'
import type { SkillOptimizationCommand, SkillOptimizationPlan } from '../src/core/skill-optimization.ts'
import type { SkillEvaluationCall } from '../src/host/skill-evaluation-route.ts'
import { runSkillOptimizationWhenIdle } from '../src/host/skill-optimization-runtime.ts'

function fixture() {
  const baseline: SkillCandidate = {
    name: 'calendar-export', taskId: 'task', version: 1, latestVersion: 1,
    digest: 'a'.repeat(64), body: 'Preserve the requested title.', manifest: 'baseline',
    description: 'Export a calendar', reason: 'Initial draft', createdAt: 1, sourceCount: 2, sources: [],
  }
  const candidate: SkillCandidate = { ...baseline, version: 2, latestVersion: 2, digest: 'b'.repeat(64), body: 'Revised calendar export' }
  const plan: SkillOptimizationPlan = {
    id: 'approved-run', name: baseline.name, version: baseline.version, digest: baseline.digest,
    provider: 'configured', model: 'calendar', authorizationKey: 'original-route', approved: true,
    expectedReleaseRevision: 3, reviewRevision: 2, reflectionEvaluationId: 'verified-failures',
    cases: [{ input: 'First held-out event', expected: 'first' }, { input: 'Second held-out event', expected: 'second' }],
    caseDigests: [],
  }
  let report: SkillEvaluationReport
  const skillOptimization = vi.fn(async (_owner, command: SkillOptimizationCommand) => {
    if (command.kind === 'due') return { kind: 'due' }
    if (command.kind === 'claim') return { kind: 'claimed', plan }
    if (command.kind === 'check') return { kind: 'allowed' }
    if (command.kind === 'finish') return { kind: 'status', status: { state: command.state } }
    return { kind: 'status', status: null }
  })
  const skillCandidates = vi.fn(async (_owner, command: { kind: string; version?: number }) => command.kind === 'save'
    ? { status: 'saved', version: candidate.version }
    : { status: 'detail', candidate: command.version === baseline.version ? baseline : candidate })
  const skillEvaluations = vi.fn(async (_owner, command: SkillEvaluationCommand) => {
    switch (command.kind) {
      case 'list':
        return { kind: 'list', reflection: {
          evaluationId: plan.reflectionEvaluationId, kind: 'calendar-utc-offset', supportingCases: 2,
        } }
      case 'begin':
        report = { id: command.id, plan: command.plan, status: 'running', createdAt: 1, observations: [], unsettled: false }
        return { kind: 'created', report }
      case 'dispatch':
        return { kind: 'admitted' }
      case 'observe':
        report.observations.push(command.observation)
        if (command.observation.outcome === 'cancelled') report.status = 'interrupted'
        else if (report.observations.length === 8) report.status = 'completed'
        return { kind: 'report', report }
      case 'interrupt':
        return { kind: 'report', report: { ...report, status: 'interrupted' } }
      default:
        throw new Error('Unexpected evaluation command')
    }
  })
  const skillReleases = vi.fn(async (_owner, command: { kind: string }) => command.kind === 'state'
    ? { kind: 'state', state: { revision: plan.expectedReleaseRevision, current: { version: baseline.version, digest: baseline.digest } } }
    : { kind: 'transitioned' })
  const store = { skillOptimization, skillCandidates, skillEvaluations, skillReleases }
  const authorizationKey = vi.fn(() => plan.authorizationKey)
  const providerDispatch = vi.fn(async () => ({ outcome: 'stop' as const, text: 'response' }))
  const complete = vi.fn<SkillEvaluationCall>(async sample =>
    sample.canDispatch && !await sample.canDispatch() ? { outcome: 'cancelled' } : providerDispatch())
  const prepare = vi.fn(async () => ({ invalidated: new AbortController().signal, complete, authorizationKey: authorizationKey() }))
  const model = { providers: () => [plan.provider], models: async () => [plan.model], authorizationKey, prepare }
  const releaseChanged = vi.fn()
  const context = {
    reviewOwner: () => 'owner',
    resolveModel: () => model,
    resolveArtifacts: () => ({
      format: ({ body }: { body: string }) => ({ path: 'calendar-export/SKILL.md', bodyOffset: 0, text: body, description: baseline.description }),
      pack: () => new Uint8Array(),
    }),
    resolveCalendarPreview: () => () => '',
    release: { ready: () => true, changed: releaseChanged },
  }
  const allowsIdleWork = vi.fn(async () => true)
  const run = () => runSkillOptimizationWhenIdle(store as unknown as Parameters<typeof runSkillOptimizationWhenIdle>[0],
    context, allowsIdleWork, new AbortController().signal)
  return { plan, store, model, complete, providerDispatch, allowsIdleWork, releaseChanged, run }
}

describe('idle skill optimization runtime', () => {
  it('checks for an authorized job before sampling resources', async () => {
    const test = fixture()
    test.store.skillOptimization.mockResolvedValueOnce({ kind: 'not-ready' })
    await expect(test.run()).resolves.toBe(false)
    expect(test.allowsIdleWork).not.toHaveBeenCalled()
    expect(test.model.prepare).not.toHaveBeenCalled()
  })

  it('keeps the authorization pending when the device cannot run idle work', async () => {
    const test = fixture()
    test.allowsIdleWork.mockResolvedValueOnce(false)
    await expect(test.run()).resolves.toBe(false)
    expect(test.store.skillOptimization.mock.calls.map(([, command]) => command.kind)).toEqual(['due'])
    expect(test.store.skillCandidates).not.toHaveBeenCalled()
    expect(test.model.prepare).not.toHaveBeenCalled()
  })

  it('uses the original grant for the candidate save, eight admissions and release gate', async () => {
    const test = fixture()
    await expect(test.run()).resolves.toBe(true)
    expect(test.store.skillCandidates).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      kind: 'save', baseVersion: 1, optimizationId: test.plan.id, reflectionEvaluationId: test.plan.reflectionEvaluationId,
      manifest: expect.stringContaining('Convert each endpoint to UTC'),
    }))
    const commands = test.store.skillEvaluations.mock.calls.map(([, command]) => command)
    expect(commands.find(command => command.kind === 'begin')).toMatchObject({ id: test.plan.id, holdout: true, optimizationId: test.plan.id })
    expect(commands.filter(command => command.kind === 'dispatch')).toEqual(Array.from({ length: 8 }, (_, ordinal) => ({
      kind: 'dispatch', id: test.plan.id, ordinal, optimizationId: test.plan.id,
    })))
    expect(test.complete).toHaveBeenCalledTimes(8)
    expect(test.store.skillReleases).toHaveBeenCalledWith(expect.any(Function), {
      kind: 'auto-start', evaluationId: test.plan.id, optimizationId: test.plan.id,
    })
    expect(test.releaseChanged).toHaveBeenCalledOnce()
    expect(test.store.skillOptimization).toHaveBeenLastCalledWith(expect.any(Function), {
      kind: 'finish', id: test.plan.id, state: 'completed', candidateVersion: 2, release: 'transitioned',
    })
  })

  it('preserves the first receipt and stops admitting work when the foreground becomes busy', async () => {
    const test = fixture()
    test.complete.mockImplementationOnce(async () => {
      test.allowsIdleWork.mockResolvedValue(false)
      return { outcome: 'stop', text: 'first response' }
    })
    await expect(test.run()).resolves.toBe(false)
    expect(test.complete).toHaveBeenCalledTimes(1)
    const commands = test.store.skillEvaluations.mock.calls.map(([, command]) => command)
    expect(commands.filter(command => command.kind === 'dispatch')).toHaveLength(1)
    expect(commands.filter(command => command.kind === 'observe')).toHaveLength(1)
    expect(commands.at(-1)).toEqual({ kind: 'interrupt', id: test.plan.id })
    expect(test.releaseChanged).not.toHaveBeenCalled()
    expect(test.store.skillOptimization).toHaveBeenLastCalledWith(expect.any(Function), {
      kind: 'finish', id: test.plan.id, state: 'interrupted', candidateVersion: 2,
    })
  })

  it('stops before the provider when the foreground becomes busy during admission', async () => {
    const test = fixture()
    let enteredDispatch!: () => void
    const admitting = new Promise<void>(resolve => { enteredDispatch = resolve })
    let finishDispatch!: () => void
    const admitted = new Promise<void>(resolve => { finishDispatch = resolve })
    const evaluate = test.store.skillEvaluations.getMockImplementation()!
    test.store.skillEvaluations.mockImplementation(async (owner, command) => {
      const result = await evaluate(owner, command)
      if (command.kind === 'dispatch') {
        enteredDispatch()
        await admitted
      }
      return result
    })

    const run = test.run()
    await admitting
    test.allowsIdleWork.mockResolvedValue(false)
    finishDispatch()

    await expect(run).resolves.toBe(false)
    expect(test.providerDispatch).not.toHaveBeenCalled()
    expect(test.store.skillEvaluations).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      kind: 'observe', observation: expect.objectContaining({ outcome: 'cancelled' }),
    }))
    expect(test.releaseChanged).not.toHaveBeenCalled()
  })

  it('interrupts a grant from an earlier model generation before saving or sending', async () => {
    const test = fixture()
    test.model.authorizationKey.mockReturnValue('reconfigured')
    await expect(test.run()).resolves.toBe(false)
    expect(test.store.skillCandidates).not.toHaveBeenCalled()
    expect(test.model.prepare).not.toHaveBeenCalled()
    expect(test.complete).not.toHaveBeenCalled()
    expect(test.store.skillOptimization).toHaveBeenLastCalledWith(expect.any(Function), {
      kind: 'finish', id: test.plan.id, state: 'interrupted',
    })
  })
})
