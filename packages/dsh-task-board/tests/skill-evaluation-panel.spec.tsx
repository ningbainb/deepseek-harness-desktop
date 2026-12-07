// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillCandidateEvaluation } from '../src/client/board/SkillCandidateEvaluation.tsx'
import { SkillCandidateHistory } from '../src/client/board/SkillCandidateHistory.tsx'
import type { SkillCandidate } from '../src/core/skill-candidates.ts'
import type { SkillEvaluationAutomaticRelease, SkillEvaluationInput, SkillEvaluationReport } from '../src/core/skill-evaluation.ts'
import type { SkillReleaseState } from '../src/core/skill-releases.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
})

it.each([
  ['zh', '评测请求剩余 1 / 48 次', '此评测需要 2 次请求，当前剩余 1 次。'],
  ['en', '1 of 48 evaluation requests available', 'This evaluation needs 2 requests. You have 1 available.'],
])('shows the owner allowance and budget denial in %s', async (language, available, denied) => {
  document.documentElement.lang = language
  const budget = { limit: 48, remaining: 1, windowMs: 86_400_000 }
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      return Response.json({ code: 'skill-evaluation-budget-exhausted', budget: { ...budget, requested: 2 } }, { status: 429 })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ providers: ['provider'] })
    if (url.endsWith('provider=provider')) return Response.json({ models: ['model'] })
    return Response.json({ reports: [], hasMore: false, budget })
  })
  const candidate: SkillCandidate = { taskId: 'task', name: 'check-totals', version: 1, latestVersion: 1, createdAt: 1,
    description: 'Check totals', reason: 'Use a known check', digest: 'a'.repeat(64), sourceCount: 0,
    manifest: 'Check the totals.', body: 'Check the totals.', sources: [] }
  const onEvaluated = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={candidate} onEvaluated={onEvaluated} />) })
  const select = async (position: number, value: string) => {
    const control = document.querySelectorAll('select')[position]!
    await act(async () => {
      control.value = value
      control.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await select(0, 'provider')
  await select(1, 'model')
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    for (const control of document.querySelectorAll('textarea')) {
      setValue.call(control, 'Check the expected total.')
      control.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
  expect(document.body.textContent).toContain(available)
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(denied)
  expect(onEvaluated).not.toHaveBeenCalled()
})

const comparisonCandidate: SkillCandidate = { taskId: 'task', name: 'check-totals', version: 3, latestVersion: 3, createdAt: 1,
  description: 'Check totals', reason: 'Use a known check', digest: 'a'.repeat(64), sourceCount: 0,
  manifest: 'Check the totals.', body: 'Check the totals.', sources: [] }

function action(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('button')).find(control => control.textContent === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  return button
}

async function fillCases(values: string[]): Promise<void> {
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    document.querySelectorAll('textarea').forEach((control, index) => {
      setValue.call(control, values[index])
      control.dispatchEvent(new Event('input', { bubbles: true }))
    })
  })
}

it('can freeze cases without a configured provider after the owner approves', async () => {
  document.documentElement.lang = 'en'
  const candidate = { ...comparisonCandidate, version: 1, digest: 'b'.repeat(64) }
  const holdout = { baselineVersion: candidate.version, baselineDigest: candidate.digest, frozenAfterVersion: 3, frozenAt: 100, caseCount: 1 }
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts.push(JSON.parse(String(options.body)))
      return Response.json({ holdout })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ code: 'skill-evaluation-unavailable' }, { status: 503 })
    return Response.json({ reports: [], hasMore: false, ...(posts.length === 1 ? { holdout } : {}) })
  })
  const onEvaluated = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={candidate} onEvaluated={onEvaluated} />) })
  await act(async () => { action('Freeze cases for a later version').click() })
  await fillCases(['Use row A', 'Private reference A'])
  expect(action('Freeze this suite').disabled).toBe(true)
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await act(async () => { action('Freeze this suite').click() })
  expect(posts).toEqual([{ kind: 'freeze-holdout', name: candidate.name, baselineVersion: candidate.version,
    baselineDigest: candidate.digest, cases: [{ input: 'Use row A', expected: 'Private reference A' }], approved: true }])
  expect(document.body.textContent).toContain('Eligible comparisons start after v3')
  expect(document.querySelector('textarea')).toBeNull()
  expect(onEvaluated).not.toHaveBeenCalled()
})

it('lets a later candidate select an older frozen baseline and requires the original case count', async () => {
  document.documentElement.lang = 'en'
  const eligibleHoldouts = [{ baselineVersion: 1, baselineDigest: 'b'.repeat(64), frozenAfterVersion: 2, frozenAt: 100, caseCount: 2 }]
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      posts.push(JSON.parse(String(options.body)))
      return Response.json({ code: 'skill-evaluation-holdout-conflict' }, { status: 409 })
    }
    if (url.endsWith('catalog=providers')) return Response.json({ providers: ['provider'] })
    if (url.endsWith('provider=provider')) return Response.json({ models: ['model'] })
    return Response.json({ reports: [], hasMore: false, eligibleHoldouts })
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} onEvaluated={() => {}} />) })
  const choose = async (index: number, value: string) => {
    await act(async () => {
      const select = document.querySelectorAll('select')[index]!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await choose(0, 'provider')
  await choose(1, 'model')
  expect(Array.from(document.querySelectorAll('select')[2]!.options, option => option.value)).toContain('1')
  await choose(2, '1')
  await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  await fillCases(['Use row A', 'Private reference A'])
  expect(action('Start paired evaluation').disabled).toBe(true)
  await act(async () => { action('Add case').click() })
  await fillCases(['Use row A', 'Private reference A', 'Use row B', 'Private reference B'])
  await act(async () => { document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click() })
  await act(async () => { action('Start paired evaluation').click() })
  expect(posts).toEqual([expect.objectContaining({ holdout: true, baselineVersion: 1, version: 3, approved: true,
    cases: [{ input: 'Use row A', expected: 'Private reference A' }, { input: 'Use row B', expected: 'Private reference B' }],
  })])
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('the original cases')
})

const automaticHoldout = { baselineVersion: 1, baselineDigest: 'b'.repeat(64), frozenAfterVersion: 2, frozenAt: 100, caseCount: 2 }
const release: SkillReleaseState = {
  revision: 7, current: { name: comparisonCandidate.name, version: 1, digest: 'b'.repeat(64), revision: 7, description: 'Check totals' },
  activatedBefore: false, eligibleEvaluationId: null, history: [], automaticTrialSupported: true,
}

function checkbox(label: string): HTMLInputElement | undefined {
  return Array.from(document.querySelectorAll('label')).find(control => control.textContent?.trim() === label)
    ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? undefined
}

async function selectControl(index: number, value: string): Promise<void> {
  await act(async () => {
    const select = document.querySelectorAll('select')[index]!
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function mockEvaluation(automaticOutcome: SkillEvaluationAutomaticRelease['kind'] = 'transitioned', holdout = automaticHoldout, disconnect = false): SkillEvaluationInput[] {
  const posts: SkillEvaluationInput[] = []
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    const path = new URL(url, 'http://localhost')
    if (path.pathname.endsWith('/skill-candidates')) {
      return Response.json(path.searchParams.has('version') ? comparisonCandidate : { versions: [comparisonCandidate], hasMore: false })
    }
    if (path.pathname.endsWith('/skill-releases')) return Response.json({ state: release })
    if (options?.method === 'POST') {
      const input = JSON.parse(String(options.body)) as SkillEvaluationInput
      posts.push(input)
      if (disconnect && posts.length < 3) throw new TypeError('Connection closed')
      const report: SkillEvaluationReport = { id: input.id, status: 'completed', createdAt: 100, unsettled: false, observations: [],
        plan: { name: input.name, version: input.version, candidateDigest: input.digest, baselineVersion: input.baselineVersion,
          baselineDigest: holdout.baselineDigest, provider: input.provider, model: input.model, repetitions: input.repetitions,
          maxOutputTokens: 384, caseDigests: input.cases.map(() => ({ input: 'c'.repeat(64), expected: 'd'.repeat(64) })), holdout } }
      return Response.json({ report, ...(input.automaticTrial && { automaticRelease: { kind: automaticOutcome } }) })
    }
    if (path.searchParams.has('catalog')) return Response.json({ providers: ['provider'] })
    if (path.searchParams.has('provider')) return Response.json({ models: ['model', 'other-model'] })
    return Response.json({ reports: [], hasMore: false, budget: { limit: 48, remaining: 48, windowMs: 86_400_000 }, eligibleHoldouts: [holdout] })
  })
  return posts
}

const english = {
  panel: 'Candidate evaluation',
  holdout: 'Use the frozen suite for this baseline',
  addCase: 'Add case',
  automatic: 'Allow automatic trial for v3',
  paid: 'Approve these requests to the selected model',
  start: 'Start paired evaluation',
}
const chinese = {
  panel: '候选评测',
  holdout: '使用该基线的冻结用例',
  addCase: '添加用例',
  automatic: '允许自动试用 v3',
  paid: '同意向所选模型发起以上请求',
  start: '开始配对评测',
}

async function prepareFrozenEvaluation(labels = english): Promise<void> {
  await selectControl(0, 'provider')
  await selectControl(1, 'model')
  await selectControl(2, '1')
  await act(async () => { checkbox(labels.holdout)!.click() })
  await act(async () => { action(labels.addCase).click() })
  await fillCases(['Use row A', 'Private reference A', 'Use row B', 'Private reference B'])
}

it.each([
  ['en', english, 'Automatically enabled v3 for trial.'],
  ['zh', chinese, '已自动启用 v3 试用。'],
] as const)('keeps paid approval and exact-version automatic trial consent independent in %s', async (language, labels, enabled) => {
  document.documentElement.lang = language
  const posts = mockEvaluation()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateHistory canArchive={false} canRevise={() => false} onRevise={() => {}} />) })
  await act(async () => { action('check-totals v3').click() })
  await act(async () => { action(labels.panel).click() })
  await prepareFrozenEvaluation(labels)
  expect(checkbox(labels.automatic)?.disabled).toBe(true)
  await selectControl(3, '2')
  expect(checkbox(labels.automatic)?.checked).toBe(false)
  await act(async () => { checkbox(labels.automatic)!.click() })
  expect(action(labels.start).disabled).toBe(true)
  await act(async () => { checkbox(labels.automatic)!.click() })
  await act(async () => { checkbox(labels.paid)!.click() })
  await act(async () => { action(labels.start).click() })
  expect(posts).toHaveLength(1)
  expect(posts[0]).not.toHaveProperty('automaticTrial')
  await act(async () => { checkbox(labels.automatic)!.click() })
  await act(async () => { checkbox(labels.paid)!.click() })
  await act(async () => { action(labels.start).click() })
  expect(posts[1]).toMatchObject({ version: 3, baselineVersion: 1, holdout: true, automaticTrial: { expectedRevision: 7 } })
  expect(document.body.textContent).toContain(enabled)
  expect(checkbox(labels.automatic)?.checked).toBe(false)
})

it.each([
  ['changed model', async () => { await selectControl(1, 'other-model') }],
  ['edited case', async () => { await fillCases(['Use row C', 'Private reference A', 'Use row B', 'Private reference B']) }],
  ['reselected holdout', async () => {
    await act(async () => { checkbox(english.holdout)!.click() })
    await act(async () => { checkbox(english.holdout)!.click() })
  }],
] as const)('clears automatic authorization after %s', async (_change, revise) => {
  document.documentElement.lang = 'en'
  const posts = mockEvaluation()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} release={release} onEvaluated={() => {}} />) })
  await prepareFrozenEvaluation()
  await selectControl(3, '2')
  expect(checkbox(english.automatic)?.disabled).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  await revise()
  expect(checkbox(english.automatic)?.checked).toBe(false)
  await act(async () => { checkbox(english.paid)!.click() })
  await act(async () => { action(english.start).click() })
  expect(posts).toHaveLength(1)
  expect(posts[0]).not.toHaveProperty('automaticTrial')
})

it('requires fresh automatic consent after the exact active revision or capability changes', async () => {
  document.documentElement.lang = 'en'
  mockEvaluation()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const show = async (state: SkillReleaseState, candidate = comparisonCandidate) => {
    await act(async () => { root!.render(<SkillCandidateEvaluation candidate={candidate} release={state} onEvaluated={() => {}} />) })
  }
  await show(release)
  await prepareFrozenEvaluation()
  await selectControl(3, '2')
  expect(checkbox(english.automatic)?.disabled).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  const updated = { ...release, revision: 8, current: { ...release.current!, revision: 8 } }
  await show(updated)
  expect(checkbox(english.automatic)?.checked).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  await show({ ...updated, current: { ...updated.current, digest: 'c'.repeat(64) } })
  expect(checkbox(english.automatic)).toBeUndefined()
  await show(updated)
  expect(checkbox(english.automatic)?.checked).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  await show({ ...updated, automaticTrialSupported: undefined })
  expect(checkbox(english.automatic)).toBeUndefined()
  await show(updated)
  expect(checkbox(english.automatic)?.checked).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  await show(updated, { ...comparisonCandidate, version: 4, latestVersion: 4 })
  expect(checkbox('Allow automatic trial for v4')?.checked).toBe(false)
})

it('permits an ordinary evaluation with a single-case frozen suite', async () => {
  document.documentElement.lang = 'en'
  const posts = mockEvaluation('transitioned', { ...automaticHoldout, caseCount: 1 })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} release={release} onEvaluated={() => {}} />) })
  await selectControl(0, 'provider')
  await selectControl(1, 'model')
  await selectControl(2, '1')
  await selectControl(3, '2')
  await act(async () => { checkbox(english.holdout)!.click() })
  await fillCases(['Use row A', 'Private reference A'])
  expect(checkbox(english.automatic)?.disabled).toBe(true)
  await act(async () => { checkbox(english.paid)!.click() })
  await act(async () => { action(english.start).click() })
  expect(posts).toHaveLength(1)
  expect(posts[0]).not.toHaveProperty('automaticTrial')
})

it.each([
  ['conflict', 'The active release or candidate version changed, so automatic activation was skipped.'],
  ['evidence-required', 'Automatic activation was skipped because the results fell short of the trial requirements.'],
  ['unavailable', 'Automatic activation was unavailable. Refresh the trial status to check the active version.'],
  ['replayed', 'An automatic trial activation for v3 was already recorded.'],
] as const)('reports a completed evaluation with a separate %s activation outcome', async (kind, outcome) => {
  document.documentElement.lang = 'en'
  mockEvaluation(kind)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} release={release} onEvaluated={() => {}} />) })
  await prepareFrozenEvaluation()
  await selectControl(3, '2')
  expect(checkbox(english.automatic)?.disabled).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  await act(async () => { checkbox(english.paid)!.click() })
  await act(async () => { action(english.start).click() })
  expect(document.body.textContent).toContain('Evaluation completed')
  expect(document.body.textContent).toContain(outcome)
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('retries an unchanged request under its original ID and releases that ID after opting out', async () => {
  document.documentElement.lang = 'en'
  const posts = mockEvaluation('transitioned', automaticHoldout, true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<SkillCandidateEvaluation candidate={comparisonCandidate} release={release} onEvaluated={() => {}} />) })
  await prepareFrozenEvaluation()
  await selectControl(3, '2')
  expect(checkbox(english.automatic)?.disabled).toBe(false)
  await act(async () => { checkbox(english.automatic)!.click() })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await act(async () => { checkbox(english.paid)!.click() })
    await act(async () => { action(english.start).click() })
  }
  expect(posts).toHaveLength(2)
  expect(posts[1]).toEqual(posts[0])
  await act(async () => { checkbox(english.automatic)!.click() })
  await act(async () => { checkbox(english.paid)!.click() })
  await act(async () => { action(english.start).click() })
  expect(posts).toHaveLength(3)
  expect(posts[2]?.id).not.toBe(posts[0]!.id)
  expect(posts[2]).not.toHaveProperty('automaticTrial')
})
