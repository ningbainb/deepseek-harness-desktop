// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SkillCandidateRelease } from '../src/client/board/SkillCandidateRelease.tsx'
import type { SkillCandidate } from '../src/core/skill-candidates.ts'
import type { SkillReleaseEvent, SkillReleaseReference, SkillReleaseState } from '../src/core/skill-releases.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
})

const candidate: SkillCandidate = { taskId: 'task', name: 'check-totals', version: 3, latestVersion: 3, createdAt: 1,
  description: 'Check totals', reason: 'Use a known check', digest: 'a'.repeat(64), sourceCount: 0,
  manifest: 'Check the totals.', body: 'Check the totals.', sources: [] }
const activation: SkillReleaseEvent = { id: 'auto', action: 'enable', revision: 7, version: 3, fromVersion: 1, toVersion: 3,
  evaluationId: 'paired', createdAt: 100, automatic: 'trial' }
const active: SkillReleaseReference = { name: candidate.name, version: 3, digest: candidate.digest, revision: 7, description: candidate.description }

async function showRelease(state: SkillReleaseState): Promise<void> {
  vi.stubGlobal('fetch', async () => Response.json({ state }))
  function ReleasePanel() {
    const [loaded, setLoaded] = useState<SkillReleaseState>()
    return <SkillCandidateRelease candidate={candidate} state={loaded} onState={setLoaded} reload={0} onReload={() => {}} />
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<ReleasePanel />) })
}

it.each([
  ['en', 'Stable v3 is enabled', 'Marked stable after at least two verified accepts and zero needs-work reviews.'],
  ['zh', '已启用稳定版 v3', '至少两次已核验验收通过且没有待修改记录，已标记为稳定版。'],
])('shows the active stable version and its verified review threshold in %s', async (language, status, reason) => {
  document.documentElement.lang = language
  await showRelease({ revision: 7, current: active, activatedBefore: true, eligibleEvaluationId: null, history: [activation],
    automaticTrialSupported: true, automatic: { status: 'stable', accepted: 2, needsWork: 0 } })
  expect(document.querySelector('[role="status"]')?.textContent).toBe(status)
  expect(Array.from(document.querySelectorAll('p'), paragraph => paragraph.textContent)).toContain(reason)
})

it.each([
  ['en', 'rollback', 'Restored v1 automatically after v3 reached the needs-work threshold.'],
  ['zh', 'pause', 'v3 达到待修改回滚阈值，因上一版本不可用，已自动暂停。'],
] as const)('makes the reason for automatic %s / %s visible before expanding history', async (language, action, reason) => {
  document.documentElement.lang = language
  const current = action === 'rollback' ? { ...active, version: 1, digest: 'b'.repeat(64), revision: 8 } : null
  const event: SkillReleaseEvent = { id: 'auto-reversal', action: current ? 'restore' : 'disable', revision: 8, version: current?.version ?? 3,
    fromVersion: 3, toVersion: current?.version ?? null, evaluationId: null, createdAt: 200, automatic: action }
  await showRelease({ revision: 8, current, activatedBefore: true, eligibleEvaluationId: null, history: [event, activation], automaticTrialSupported: true })
  expect(document.querySelector('details')?.open).toBe(false)
  expect(Array.from(document.querySelectorAll('p'), paragraph => paragraph.textContent)).toContain(reason)
  expect(document.querySelector('details')?.textContent).toContain(reason)
})
