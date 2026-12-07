// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskReviewSettings } from '../src/client/board/TaskReviewSettings.tsx'
import { createTask } from '../src/core/tasks.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const reviewPath = '/api/dsh-task-board/v3/review-stats?opportunities=1'
const automationPath = '/api/dsh-task-board/v3/skill-automation'
const candidatesPath = '/api/dsh-task-board/v3/skill-candidates'
const previewLabel = 'Preview suggestion'
const refreshLabel = 'Refresh suggestions'
const summary = { taskId: 'task', name: 'check-totals', baseVersion: 0, sourceProof: 'a'.repeat(64), createdAt: 1 }
const previewPath = `${automationPath}?taskId=task&sourceProof=${summary.sourceProof}`
const draft = { name: summary.name, baseVersion: 0, sourceProof: summary.sourceProof,
  description: 'Check the totals', body: 'Verify the subtotal first.' }
const state = { available: true, enabled: false, revision: 4, locale: 'en', drafts: [] as (typeof summary)[] }
const reviewStats = { mode: 'active', revision: 3, accepted: 3, needsWork: 0, supportsSkillAutomation: true,
  canDistillSkill: true, canSaveSkillCandidate: true, hasSkillCandidates: true, canExportSkillDraft: true,
  repeatedTasks: [{ taskId: 'task', accepted: 3, skillOpportunity: { accepted: 3 } }] }

let root: Root | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function automationState(overrides: Partial<typeof state> = {}): Response {
  return Response.json({ ...state, ...overrides })
}

function preview(overrides: Partial<typeof draft> = {}): Response {
  return Response.json({ draft: { ...draft, ...overrides }, sources: 2 })
}

async function openReview(fetch: (path: string, init?: RequestInit) => Promise<Response>, lang = 'en'): Promise<void> {
  document.documentElement.lang = lang
  vi.stubGlobal('fetch', fetch)
  const task = createTask({ title: 'Reconcile totals', description: '', prompt: 'Check the worksheet' }, 1, 'task')
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(<TaskReviewSettings tasks={[task]} onOpenTask={vi.fn()} />) })
  await click(lang === 'zh' ? '本机任务复盘' : 'Local task review')
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find(item => item.textContent === label)
}

async function click(label: string): Promise<void> {
  await act(async () => {
    const target = button(label)
    expect(target, label).toBeDefined()
    target!.click()
  })
}

function permission(): HTMLInputElement | null {
  return document.querySelector('input[type="checkbox"]')
}

function field(name: string): HTMLInputElement | HTMLTextAreaElement | null {
  return document.querySelector(`[name="${name}"]`)
}

it('opens legacy task review without requesting automatic skill drafts', async () => {
  const { supportsSkillAutomation: _capability, ...legacy } = reviewStats
  const fetch = vi.fn(async () => Response.json(legacy))
  await openReview(fetch)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(reviewPath, { signal: expect.any(AbortSignal), cache: 'no-store' })
  expect(permission()).toBeNull()
  expect(button('Create skill draft')).toBeDefined()
})

it('enables the default-off permission only through an explicit, revisioned change', async () => {
  const fetch = vi.fn(async (path: string, request?: RequestInit) => path === reviewPath
    ? Response.json(reviewStats)
    : automationState(request?.method === 'POST' ? { enabled: true, revision: 5, locale: 'zh' } : {}))
  await openReview(fetch, 'zh')
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([reviewPath, automationPath])
  expect(permission()?.checked).toBe(false)
  expect(permission()?.labels?.[0]?.textContent).toMatch(/自动.*技能草案/)
  await act(async () => { permission()!.click() })
  expect(fetch.mock.calls[2]?.[0]).toBe(automationPath)
  expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({ kind: 'settings', enabled: true, revision: 4, locale: 'zh' })
  expect(permission()?.checked).toBe(true)
  expect(document.querySelector('select')?.value).toBe('active')
})

it('uses the current permission from a conflict without resubmitting', async () => {
  const fetch = vi.fn(async (path: string, request?: RequestInit) => {
    if (path === reviewPath) return Response.json(reviewStats)
    if (request?.method === 'POST') return Response.json({ current: { ...state, enabled: true, revision: 5 } }, { status: 409 })
    return automationState()
  })
  await openReview(fetch)
  expect(permission()?.checked).toBe(false)
  await act(async () => { permission()!.click() })
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(permission()?.checked).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/updated in another window/i)
})

it('previews a known task locally and refreshes its suggestion after the user saves edits', async () => {
  let saved = false
  const fetch = vi.fn(async (path: string, _request?: RequestInit) => {
    if (path === reviewPath) return Response.json(reviewStats)
    if (path === previewPath) return preview()
    if (path === candidatesPath) { saved = true; return Response.json({ version: 1 }) }
    if (path === `${candidatesPath}?offset=0`) return Response.json({ versions: [], hasMore: false })
    return automationState({ available: false, drafts: saved ? [] : [summary, { ...summary, taskId: 'unknown', name: 'hidden-suggestion' }] })
  })
  await openReview(fetch)
  expect(permission()?.disabled).toBe(true)
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Reconcile totals')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('hidden-suggestion')
  expect(field('instructions')).toBeNull()
  await click(previewLabel)
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([reviewPath, automationPath, previewPath])
  expect(field('instructions')?.value).toBe('Verify the subtotal first.')
  expect(field('name')?.value).toBe('check-totals')
  field('instructions')!.value = 'Verify every subtotal.'
  field('reason')!.value = 'Keep the accepted steps'
  await click('Save candidate version')
  expect(fetch.mock.calls[3]?.[0]).toBe(candidatesPath)
  expect(JSON.parse(String(fetch.mock.calls[3]?.[1]?.body))).toEqual({
    taskId: 'task', revision: 3, name: 'check-totals', description: 'Check the totals', body: 'Verify every subtotal.',
    reason: 'Keep the accepted steps', baseVersion: 0, sourceProof: 'a'.repeat(64),
  })
  expect(fetch.mock.calls[4]?.[0]).toBe(automationPath)
  expect(button(previewLabel)).toBeUndefined()
  expect(field('instructions')).toBeNull()
})

it.each([{ name: 'different-name' }, { baseVersion: 1 }, { sourceProof: 'b'.repeat(64) }])(
  'rejects a preview when a pending draft identity has changed (%j)', async change => {
    await openReview(async path => path === reviewPath ? Response.json(reviewStats)
      : path === previewPath ? preview(change) : automationState({ drafts: [summary] }))
    await click(previewLabel)
    expect(field('instructions')).toBeNull()
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/suggestion changed/i)
  },
)

it('dismisses only the selected evidence and can show a suggestion from new evidence', async () => {
  const updated = { ...summary, sourceProof: 'b'.repeat(64) }
  let dismissed = false
  const fetch = vi.fn(async (path: string, request?: RequestInit) => {
    if (path === reviewPath) return Response.json(reviewStats)
    if (request?.method === 'POST') { dismissed = true; return automationState() }
    return automationState({ drafts: [dismissed ? updated : summary] })
  })
  await openReview(fetch)
  await click('Dismiss suggestion')
  expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({ kind: 'dismiss', taskId: 'task', sourceProof: 'a'.repeat(64) })
  expect(button(previewLabel)).toBeUndefined()
  await click(refreshLabel)
  expect(button(previewLabel)).toBeDefined()
})

it.each(['another selection', 'modal close', 'review mode change', 'permission revoked'])('ignores a delayed preview after %s', async action => {
  let finish!: (response: Response) => void
  const delayed = new Promise<Response>(resolve => { finish = resolve })
  const fetch = vi.fn(async (path: string, request?: RequestInit) => {
    if (path === previewPath) return delayed
    if (path === reviewPath) return Response.json({ ...reviewStats, mode: request?.method === 'POST' ? 'paused' : 'active' })
    return automationState({ enabled: request?.method !== 'POST', drafts: [summary] })
  })
  await openReview(fetch)
  await click(previewLabel)
  const signal = fetch.mock.calls.find(([path]) => path === previewPath)?.[1]?.signal
  if (action === 'another selection') await click('Create skill draft')
  if (action === 'modal close') await click('Close')
  if (action === 'review mode change') await act(async () => {
    const select = document.querySelector('select')!
    select.value = 'paused'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  if (action === 'permission revoked') await act(async () => { permission()!.click() })
  expect(signal?.aborted).toBe(true)
  await act(async () => { finish(preview()) })
  expect(field('instructions')?.value).toBe(action === 'another selection' ? '' : undefined)
})

it('keeps an open draft editable after disabling future suggestions', async () => {
  await openReview(async (path, request) => {
    if (path === reviewPath) return Response.json(reviewStats)
    if (path === previewPath) return preview()
    return automationState({ enabled: request?.method !== 'POST', drafts: [summary] })
  })
  await click(previewLabel)
  field('instructions')!.value = 'My edited draft'
  await act(async () => { permission()!.click() })
  expect(permission()?.checked).toBe(false)
  expect(field('instructions')?.value).toBe('My edited draft')
  expect(button('Save candidate version')?.disabled).toBe(false)
})

it('refreshes invalidated suggestions when local review mode changes', async () => {
  let mode = 'active'
  let revision = 3
  await openReview(async (path, request) => {
    if (path === reviewPath) {
      if (request?.method === 'POST') {
        mode = JSON.parse(String(request.body)).mode
        revision++
      }
      return Response.json({ ...reviewStats, mode, revision })
    }
    return automationState({ enabled: true, drafts: revision === 3 ? [summary] : [] })
  })
  expect(button(previewLabel)).toBeDefined()
  for (const value of ['paused', 'active']) {
    await act(async () => {
      const select = document.querySelector('select')!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button(previewLabel)).toBeUndefined()
    expect(permission()?.checked).toBe(true)
  }
})
