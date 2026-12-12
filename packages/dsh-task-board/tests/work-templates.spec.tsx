// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { Templates } from '../src/client/board/WorkTemplates.tsx'
import { createTask, type NewTaskInput } from '../src/core/tasks.ts'
import { portableDraft, readPortableDraft } from '../src/core/work-context.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { document.documentElement.lang = ''; vi.unstubAllGlobals() })

async function open(input?: NewTaskInput) {
  document.documentElement.lang = 'en'
  const host = document.createElement('div')
  const root = createRoot(host)
  const draft = vi.fn<(input: NewTaskInput) => void>()
  await act(async () => root.render(<Templates task={input && createTask(input, 1, 'task')} draft={draft} />))
  host.querySelector('details')!.open = true
  const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent === name)!
  const click = (name: string) => act(async () => { button(name).click() })
  const fill = (text: string) => act(async () => {
    const field = host.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const load = (text: string) => act(async () => {
    const file = host.querySelector('input[type=file]')!
    const bytes = new TextEncoder().encode(text)
    Object.defineProperty(file, 'files', { configurable: true, value: [{ size: bytes.length, arrayBuffer: async () => bytes.buffer }] })
    file.dispatchEvent(new Event('change', { bubbles: true }))
  })
  return { host, draft, button, click, fill, load, close: () => act(async () => root.unmount()) }
}

it('requires reviewing private content and round-trips the edited time suggestion without a live trigger', async () => {
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const cron = '15 9 * * 1-5'
  const { host, draft, button, click, fill, close } = await open({
    title: 'Brief', prompt: 'Private meeting decision', description: 'Private', pinnedWorkspace: 'private',
    suggestedCron: cron, hasJournalContext: true,
  })
  try {
    await click('Use current task')
    expect(host.textContent).toContain('Mon–Fri 09:15')
    expect(button('Save template file').disabled).toBe(true)
    await click('Copy template')
    expect(writeText).not.toHaveBeenCalled()
    await act(async () => { host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click() })
    expect(button('Copy template').disabled).toBe(false)
    await click('Edit content')
    await fill('Read C:\\Users\\test\\notes.txt')
    await click('Update template')
    expect(button('Copy template').disabled).toBe(true)
    await click('Edit content')
    await fill('Summarize the notes')
    await click('Update template')
    await click('Copy template')
    const text = writeText.mock.calls[0]![0]
    expect(JSON.parse(text)).toEqual({ format: 'ningbainb/workflow@1', title: 'Brief', prompt: 'Summarize the notes', cron })
    await click('Preview as new task')
    const task = createTask(draft.mock.calls[0]![0], 2, 'new')
    expect(task.schedule).toBeUndefined()
    expect(task.workflow).toBeUndefined()
    expect(readPortableDraft(portableDraft(task))).toEqual(readPortableDraft(text))
  } finally { await close() }
})

it('keeps edits on failed or cancelled import and replaces them only after confirmation', async () => {
  const { host, draft, click, fill, load, close } = await open()
  try {
    const original = { format: 'ningbainb/workflow@1', title: 'Mine', prompt: 'Local edit' }
    const other = JSON.stringify({ ...original, title: 'Imported', prompt: 'New instructions' })
    await fill(JSON.stringify(original))
    await load('broken')
    expect(host.querySelector('pre')).toBeNull()
    await click('Back to current content')
    expect(host.querySelector('pre')?.textContent).toBe('Local edit')
    await load(other)
    await click('Cancel')
    expect(host.querySelector('pre')?.textContent).toBe('Local edit')
    await load(other)
    await click('Replace current content')
    expect(host.querySelector('pre')?.textContent).toBe('New instructions')
    expect(draft).not.toHaveBeenCalled()
  } finally { await close() }
})
