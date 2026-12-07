// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskReviewSettings } from '../src/client/board/TaskReviewSettings.tsx'
import { TASK_SKILL_CANDIDATES_PATH, type SkillCandidate } from '../src/core/skill-candidates.ts'
import { TASK_SKILL_EVALUATIONS_PATH } from '../src/core/skill-evaluation.ts'
import { TASK_SKILL_RELEASES_PATH } from '../src/core/skill-releases.ts'
import { TASK_REVIEW_OPPORTUNITIES_PATH, TASK_SKILL_DRAFT_PATH } from '../src/core/task-review-stats.ts'
import { createTask } from '../src/core/tasks.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const candidate: SkillCandidate = {
  name: 'export-calendar', taskId: 'calendar-task', version: 3, latestVersion: 3, createdAt: 1,
  description: 'Export a calendar file', reason: 'Keep the calendar workflow', digest: 'a'.repeat(64), sourceCount: 2,
  body: 'Write the calendar to the requested path.', manifest: 'Write the calendar to the requested path.',
  sources: [
    { executionId: 'run-a', sourceVersion: 'run-a:1', reviewRevision: 1 },
    { executionId: 'run-b', sourceVersion: 'run-b:1', reviewRevision: 2 },
  ],
}
const evaluationId = 'd387f978-7816-49d8-88b6-6761a42e3574'
const labels = {
  en: { review: 'Local task review', history: 'Skill candidate versions', evaluation: 'Candidate evaluation',
    suggest: 'Revise with evaluation suggestion', revise: 'Revise this version', save: 'Save candidate version' },
  zh: { review: '本机任务复盘', history: '技能候选版本', evaluation: '候选评测',
    suggest: '按评测建议修订', revise: '修订此版本', save: '保存候选版本' },
}
let root: Root | undefined

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function buttons(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll('button')].filter(button => button.textContent === label)
}

async function click(label: string) {
  const matching = buttons(label)
  expect(matching, label).toHaveLength(1)
  await act(async () => { matching[0]!.click() })
}

function field(name: string) {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!
}

async function openEvaluation({ language = 'en', kind, conflict }: {
  language?: keyof typeof labels
  kind?: 'calendar-utc-offset' | 'calendar-exclusive-end'
  conflict?: 'skill-candidate-conflict' | 'task-review-changed'
}) {
  document.documentElement.lang = language
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (url === TASK_SKILL_CANDIDATES_PATH) {
        return conflict ? Response.json({ code: conflict }, { status: 409 }) : Response.json({ version: 4 })
      }
      if (url === TASK_SKILL_DRAFT_PATH) return new Response(null, { status: 503 })
      throw new Error(`Unexpected POST ${url}`)
    }
    if (url === TASK_REVIEW_OPPORTUNITIES_PATH) return Response.json({ mode: 'active', revision: 2, accepted: 2, needsWork: 0,
      hasSkillCandidates: true, canSaveSkillCandidate: true, canExportSkillDraft: true,
      repeatedTasks: [{ taskId: candidate.taskId, accepted: 2 }],
    })
    const path = new URL(url, 'http://localhost')
    if (path.pathname === TASK_SKILL_CANDIDATES_PATH) return Response.json(path.searchParams.has('version') ? candidate
      : { versions: [candidate], hasMore: false })
    if (path.pathname === TASK_SKILL_RELEASES_PATH) return Response.json({ state: {
      revision: 0, current: null, eligibleEvaluationId: null, history: [], activatedBefore: false,
    } })
    if (path.pathname === TASK_SKILL_EVALUATIONS_PATH) {
      if (path.searchParams.get('catalog') === 'providers') return Response.json({ providers: [] })
      return Response.json({ reports: [], hasMore: false, ...(kind && { reflection: { evaluationId, kind, supportingCases: 2 } }) })
    }
    throw new Error(`Unexpected GET ${url}`)
  })
  vi.stubGlobal('fetch', requests)
  const task = createTask({ title: 'Export calendar', description: '', prompt: candidate.body }, 1, candidate.taskId)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<TaskReviewSettings tasks={[task]} onOpenTask={() => {}} />) })
  await click(labels[language].review)
  await click(labels[language].history)
  await click(`${candidate.name} v${candidate.version}`)
  await click(labels[language].evaluation)
  return requests
}

it.each([
  ['en', 'calendar-utc-offset', '2 training cases', 'Convert each endpoint to UTC using the offset in effect at that time'],
  ['zh', 'calendar-exclusive-end', '2 个训练用例', '将最后一个包含日期的次日作为排他的结束日'],
] as const)('previews one evaluation suggestion and saves only after confirmation in %s', async (language, kind, summary, addition) => {
  const requests = await openEvaluation({ language, kind })
  const panel = document.querySelector(`[aria-label="${labels[language].evaluation}"]`)!
  expect(panel.textContent).toContain(summary)
  expect(buttons(labels[language].suggest, panel)).toHaveLength(1)
  expect(buttons(labels[language].revise)).toHaveLength(1)
  expect(document.querySelector('[name="instructions"]')).toBeNull()
  const before = requests.mock.calls.length
  await click(labels[language].suggest)
  expect(requests).toHaveBeenCalledTimes(before)
  expect(field('name').readOnly).toBe(true)
  expect(field('instructions').value.startsWith(candidate.body)).toBe(true)
  expect(field('instructions').value).toContain(addition)
  expect(field('reason').value).toBe('')
  field('instructions').value += '\nCheck the result before writing.'
  field('reason').value = 'Address the repeated calendar issue'
  const editedBody = field('instructions').value
  await click(labels[language].save)
  const posts = requests.mock.calls.filter(([, request]) => request?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(posts[0]?.[0]).toBe(TASK_SKILL_CANDIDATES_PATH)
  expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({ taskId: candidate.taskId, revision: 2, name: candidate.name,
    description: candidate.description, body: editedBody, reason: 'Address the repeated calendar issue', baseVersion: 3, reflectionEvaluationId: evaluationId,
  })
  expect(document.querySelector('[name="instructions"]')).toBeNull()
})

it('keeps ordinary candidate revisions available without a Host recommendation', async () => {
  const requests = await openEvaluation({})
  expect(buttons(labels.en.suggest)).toHaveLength(0)
  await click(labels.en.revise)
  expect(field('instructions').value).toBe(candidate.body)
  field('reason').value = 'Owner revision'
  await click(labels.en.save)
  const saved = requests.mock.calls.find(([url, init]) => url === TASK_SKILL_CANDIDATES_PATH && init?.method === 'POST')
  expect(JSON.parse(String(saved?.[1]?.body))).toEqual({ taskId: candidate.taskId, revision: 2, name: candidate.name,
    description: candidate.description, body: candidate.body, reason: 'Owner revision', baseVersion: 3,
  })
})

it('guards edits and drops evaluation provenance when the owner switches to an ordinary revision', async () => {
  const requests = await openEvaluation({ kind: 'calendar-utc-offset' })
  await click(labels.en.suggest)
  field('instructions').value += '\nKeep these edits.'
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  await click(labels.en.revise)
  expect(field('instructions').value).toContain('Keep these edits.')
  await click(labels.en.revise)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(field('instructions').value).toBe(candidate.body)
  field('reason').value = 'Manual edit'
  await click(labels.en.save)
  const saved = requests.mock.calls.find(([url, init]) => url === TASK_SKILL_CANDIDATES_PATH && init?.method === 'POST')
  expect(JSON.parse(String(saved?.[1]?.body))).not.toHaveProperty('reflectionEvaluationId')
})

it('leaves evaluation provenance out of a draft export', async () => {
  const requests = await openEvaluation({ kind: 'calendar-utc-offset' })
  await click(labels.en.suggest)
  const body = field('instructions').value
  const editor = document.querySelector('section[aria-label="Create skill draft"]')!
  await act(async () => { buttons('Export draft ZIP', editor)[0]!.click() })
  const exported = requests.mock.calls.find(([url, init]) => url === TASK_SKILL_DRAFT_PATH && init?.method === 'POST')
  expect(JSON.parse(String(exported?.[1]?.body))).toEqual({ taskId: candidate.taskId, revision: 2,
    name: candidate.name, description: candidate.description, body,
  })
})

it.each([
  ['skill-candidate-conflict', 'Review the latest version'],
  ['task-review-changed', 'Could not save the candidate'],
] as const)('keeps the reviewed edits when the Host rejects the save with %s', async (conflict, message) => {
  await openEvaluation({ kind: 'calendar-utc-offset', conflict })
  await click(labels.en.suggest)
  field('instructions').value += '\nKeep these edits.'
  field('reason').value = 'Owner reviewed the changes'
  await click(labels.en.save)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(message)
  expect(field('instructions').value).toContain('Keep these edits.')
  expect(field('reason').value).toBe('Owner reviewed the changes')
})
