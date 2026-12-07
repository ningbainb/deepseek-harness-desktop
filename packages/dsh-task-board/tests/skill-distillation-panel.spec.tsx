// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskReviewSettings } from '../src/client/board/TaskReviewSettings.tsx'
import { createTask } from '../src/core/tasks.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const opportunitiesPath = '/api/dsh-task-board/v3/review-stats?opportunities=1'
const distillationPath = '/api/dsh-task-board/v3/skill-distillation'
const candidatesPath = '/api/dsh-task-board/v3/skill-candidates'
const generateLabel = 'Draft from accepted records'
const opportunity = { accepted: 3 }
const candidate = { name: 'check-totals', version: 2, digest: 'b'.repeat(64) }
const draft = {
  name: 'reconcile-totals', description: 'Reconcile a worksheet', body: 'Verify the subtotal first.',
  baseVersion: 0, sourceProof: 'a'.repeat(64),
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

function reviewStats({ mode = 'active', canDistillSkill = true, canSaveSkillCandidate = true,
  skillOpportunity = opportunity }: {
  mode?: string
  canDistillSkill?: boolean
  canSaveSkillCandidate?: boolean
  skillOpportunity?: { accepted: number; candidate?: typeof candidate } | null
} = {}) {
  return { mode, canDistillSkill, canSaveSkillCandidate, canExportSkillDraft: true,
    revision: 3, accepted: 3, needsWork: 0, repeatedTasks: [{ taskId: 'task', accepted: 3, skillOpportunity }] }
}

async function openReview(fetch: (path: string, init?: RequestInit) => Promise<Response>, lang = 'en') {
  document.documentElement.lang = lang
  vi.stubGlobal('fetch', fetch)
  const task = createTask({ title: 'Reconcile totals', description: '', prompt: 'Check the worksheet' }, 1, 'task')
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<TaskReviewSettings tasks={[task]} onOpenTask={vi.fn()} />) })
  await click(lang === 'zh' ? '本机任务复盘' : 'Local task review')
}

function button(label: string, scope: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find(item => item.textContent === label)
}

async function click(label: string, scope: ParentNode = document) {
  await act(async () => {
    const target = button(label, scope)
    expect(target, label).toBeDefined()
    target!.click()
  })
}

function field(name: string) {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]')
}

function reply(overrides: Partial<typeof draft> = {}) {
  return Response.json({ draft: { ...draft, ...overrides }, sources: 2 })
}

it('loads a draft only on explicit approval and saves edited fields with the proof on confirmation', async () => {
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path === opportunitiesPath) return Response.json(reviewStats())
    if (path === distillationPath) return reply()
    return Response.json({ version: 1 })
  })
  await openReview(fetch)
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([opportunitiesPath])
  const opportunityRow = document.querySelector('[data-task-skill-opportunity]')!
  await click(generateLabel, opportunityRow)
  const [path, request] = fetch.mock.calls[1]!
  expect(path).toBe(distillationPath)
  expect(request?.method).toBe('POST')
  expect(request?.signal?.aborted).toBe(false)
  expect(JSON.parse(String(request?.body))).toEqual({ taskId: 'task', revision: 3, locale: 'en', approved: true })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(field('name')?.value).toBe(draft.name)
  expect(field('name')?.readOnly).toBe(false)
  expect(field('description')?.value).toBe(draft.description)
  expect(field('instructions')?.value).toBe(draft.body)
  field('name')!.value = 'reconcile-weekly'
  field('instructions')!.value = 'Verify each subtotal.'
  field('reason')!.value = 'Keep the review steps'
  await click('Save candidate version')
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls[2]?.[0]).toBe(candidatesPath)
  expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({
    taskId: 'task', revision: 3, name: 'reconcile-weekly', description: draft.description, body: 'Verify each subtotal.',
    reason: 'Keep the review steps', baseVersion: 0, sourceProof: draft.sourceProof,
  })
})

it.each([
  { mode: 'off' },
  { mode: 'paused' },
  { canDistillSkill: false },
  { canSaveSkillCandidate: false },
  { skillOpportunity: null },
])('keeps generation hidden when review access is missing (%j)', async options => {
  const fetch = vi.fn(async () => Response.json(reviewStats(options)))
  await openReview(fetch)
  expect(button(generateLabel)).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('locks the name when generating a revision in Chinese', async () => {
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => path === opportunitiesPath
    ? Response.json(reviewStats({ skillOpportunity: { ...opportunity, candidate } }))
    : reply({ name: candidate.name, baseVersion: candidate.version }))
  await openReview(fetch, 'zh')
  await click('从已验收记录生成草案')
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({ locale: 'zh' })
  expect(field('name')?.value).toBe(candidate.name)
  expect(field('name')?.readOnly).toBe(true)
})

it.each([
  [422, /repeatable evidence/i],
  [409, /accepted records changed/i],
  [403, /unavailable/i],
  [503, /unavailable/i],
] as const)('explains a generation failure (%s) and preserves existing edits', async (status, explanation) => {
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => path === opportunitiesPath
    ? Response.json(reviewStats())
    : new Response(null, { status }))
  await openReview(fetch)
  await click('Create skill draft')
  field('instructions')!.value = 'Unsaved instructions'
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await click(generateLabel)
  expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(false)
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(explanation)
  expect(field('instructions')?.value).toBe('Unsaved instructions')
  expect(confirm).not.toHaveBeenCalled()
})

it.each([
  { name: 'different-name', baseVersion: 2 },
  { name: candidate.name, baseVersion: 1 },
  { name: candidate.name, baseVersion: 2, sourceProof: 'A'.repeat(64) },
])('rejects an invalid generation reply (%j)', async change => {
  await openReview(async path => path === opportunitiesPath
    ? Response.json(reviewStats({ skillOpportunity: { ...opportunity, candidate } }))
    : reply(change))
  await click(generateLabel)
  expect(field('instructions')).toBeNull()
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
})

it('keeps the current edits when replacing them is declined', async () => {
  await openReview(async path => path === opportunitiesPath ? Response.json(reviewStats()) : reply())
  await click('Create skill draft')
  field('instructions')!.value = 'Unsaved instructions'
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await click(generateLabel)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(field('instructions')?.value).toBe('Unsaved instructions')
})

it.each(['another selection', 'close', 'consent change'])('aborts pending generation on %s', async action => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const fetch = vi.fn(async (path: string, init?: RequestInit) => path === distillationPath ? pending
    : Response.json(reviewStats(init?.method === 'POST' ? { mode: 'paused' } : {})))
  await openReview(fetch)
  await act(async () => {
    const generate = button(generateLabel)
    expect(generate).toBeDefined()
    generate!.click()
    generate!.click()
  })
  expect(fetch.mock.calls.filter(([path]) => path === distillationPath)).toHaveLength(1)
  expect(button(generateLabel)?.disabled).toBe(true)
  expect(Array.from(document.querySelectorAll('[role="status"]')).some(item => /generating draft/i.test(item.textContent ?? ''))).toBe(true)
  const signal = fetch.mock.calls[1]?.[1]?.signal
  if (action === 'another selection') await click('Create skill draft')
  if (action === 'close') await click('Close')
  if (action === 'consent change') await act(async () => {
    const select = document.querySelector('select')!
    select.value = 'paused'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(signal?.aborted).toBe(true)
  await act(async () => { finish(reply()) })
  expect(field('instructions')?.value).toBe(action === 'another selection' ? '' : undefined)
})

it('saves a manual draft with the existing payload and no proof', async () => {
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => path === opportunitiesPath
    ? Response.json(reviewStats())
    : Response.json({ version: 1 }))
  await openReview(fetch)
  await click('Create skill draft')
  field('name')!.value = draft.name
  field('description')!.value = draft.description
  field('instructions')!.value = draft.body
  field('reason')!.value = 'Save privately'
  await click('Save candidate version')
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
    taskId: 'task', revision: 3, name: draft.name, description: draft.description, body: draft.body,
    reason: 'Save privately', baseVersion: 0,
  })
})

it('preserves generated edits when saving reports changed evidence', async () => {
  await openReview(async path => {
    if (path === opportunitiesPath) return Response.json(reviewStats())
    if (path === distillationPath) return reply()
    return Response.json({ code: 'task-review-changed' }, { status: 409 })
  })
  await click(generateLabel)
  field('instructions')!.value = 'My reviewed edit'
  field('reason')!.value = 'Save privately'
  await click('Save candidate version')
  expect(field('instructions')?.value).toBe('My reviewed edit')
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/accepted records changed/i)
})
