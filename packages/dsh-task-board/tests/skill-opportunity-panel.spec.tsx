// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskReviewSettings } from '../src/client/board/TaskReviewSettings.tsx'
import { TASK_REVIEW_OPPORTUNITIES_PATH } from '../src/core/task-review-stats.ts'
import { createTask } from '../src/core/tasks.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
})

it.each([true, false])('only opens the suggested revision when it is still current (%s)', async current => {
  document.documentElement.lang = 'en'
  const candidate = { taskId: 'task', name: 'check-totals', version: 1, latestVersion: current ? 1 : 2,
    digest: 'b'.repeat(64), body: 'Verify the subtotal first.', description: 'Check totals' }
  const fetch = vi.fn(async (path: string) => path === TASK_REVIEW_OPPORTUNITIES_PATH
    ? Response.json({ mode: 'active', revision: 1, accepted: 3, needsWork: 0, canSaveSkillCandidate: true,
      repeatedTasks: [{ taskId: 'task', accepted: 3, skillOpportunity: { accepted: 3, candidate } }] })
    : Response.json(candidate))
  vi.stubGlobal('fetch', fetch)
  const task = createTask({ title: 'Reconcile totals', description: '', prompt: 'Check the worksheet' }, 1, 'task')
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const click = async (label: string) => act(async () => {
    const button = Array.from(document.querySelectorAll('button')).find(item => item.textContent === label)
    expect(button).toBeDefined()
    button!.click()
  })
  await act(async () => { root!.render(<TaskReviewSettings tasks={[task]} onOpenTask={vi.fn()} />) })
  await click('Local task review')
  expect(fetch).toHaveBeenCalledTimes(1)
  await click('Create skill draft')
  document.querySelector<HTMLTextAreaElement>('textarea[name="instructions"]')!.value = 'Unsaved draft'
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    await click('Revise candidate check-totals v1')
    expect(fetch).toHaveBeenLastCalledWith('/api/dsh-task-board/v3/skill-candidates?name=check-totals&version=1',
      { signal: expect.any(AbortSignal), cache: 'no-store' })
    expect(document.querySelector<HTMLTextAreaElement>('textarea[name="instructions"]')?.value)
      .toBe(current ? candidate.body : 'Unsaved draft')
    expect(confirm).toHaveBeenCalledTimes(Number(current))
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(current ? undefined : 'Could not read the candidate version.')
  } finally { confirm.mockRestore() }
})
