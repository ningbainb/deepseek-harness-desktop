// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { DeliveryReview } from '../src/client/board/DeliveryReview.tsx'
import { DELIVERY_PATH } from '../src/core/delivery.ts'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
})

async function fill(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('keeps file checks local, checks JSON even without criteria and discards replaced or closed files', async () => {
  document.documentElement.lang = 'en'
  const evidence = { prompt: 'Summarize', answer: 'Original reply', proof: 'run', tools: 0, errors: 0 }
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ evidence, providers: [] }) }))
  vi.stubGlobal('fetch', fetch)
  const read = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
  const lastReader = () => read.mock.contexts.at(-1) as FileReader
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DeliveryReview taskId="task" executionId="run" sourceVersion="version" />))
    const toggle = (details: HTMLDetailsElement, open: boolean) => act(async () => {
      details.open = open
      details.dispatchEvent(new Event('toggle'))
    })
    await toggle(host.querySelector('details')!, true)
    const panel = host.querySelector<HTMLDetailsElement>('[data-dsh-delivery-file]')!
    await toggle(panel, true)
    const select = (file: File) => {
      const field = panel.querySelector<HTMLInputElement>('input[type=file]')!
      Object.defineProperty(field, 'files', { configurable: true, value: [file] })
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const upload = (file: File) => act(async () => {
      const before = read.mock.calls.length
      select(file)
      if (read.mock.calls.length !== before) await new Promise<void>(resolve => {
        lastReader().addEventListener('loadend', () => resolve(), { once: true })
      })
    })
    await upload(new File(['x'.repeat(256 * 1024 + 1)], 'large.txt'))
    expect(panel.textContent).toContain('exceeds 256 KiB')
    await upload(new File(['binary'], 'private.docx'))
    expect(read).not.toHaveBeenCalled()
    for (const bytes of [[65, 0, 66], [0xc3, 0x28]]) {
      await upload(new File([new Uint8Array(bytes)], 'invalid.csv'))
      expect(panel.textContent).toContain('Could not read')
    }
    await upload(new File(['x'.repeat(256 * 1024)], 'summary.md'))
    expect(panel.textContent).toContain('Add required text')
    expect(panel.querySelector('[data-passed]')).toBeNull()
    await upload(new File(['{bad}'], 'broken.JSON'))
    expect(panel.textContent).toContain('The file is not valid JSON')
    const local = new File(['\uFEFF{"id":42,"memo":"private content"}'], 'private.json')
    await upload(local)
    expect(panel.textContent).toContain('Valid JSON syntax')
    expect(panel.querySelector('[data-passed]')).toBeNull()
    await fill(host.querySelector('textarea')!, 'memo')
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    const keys = host.querySelector<HTMLTextAreaElement>('textarea[aria-label*="top-level"]')!
    await fill(keys, 'id\ntotal')
    expect(panel.textContent).toContain('Missing top-level fields · total')
    await fill(keys, 'id')
    expect(panel.querySelector('[data-passed=true]')).not.toBeNull()
    expect(host.textContent).toContain('The original reply is not valid JSON')
    expect(host.textContent).not.toContain('private content')
    await act(async () => { select(local); panel.querySelectorAll('button')[1]!.click() })
    expect(lastReader().readyState).toBe(FileReader.DONE)
    expect(panel.textContent).not.toContain('private.json')
    await upload(local)
    await toggle(panel, false)
    await toggle(panel, true)
    expect(panel.textContent).not.toContain('private.json')
    expect(panel.querySelector('[data-passed]')).toBeNull()
    expect(fetch).toHaveBeenCalledOnce()
  } finally { read.mockRestore(); await act(async () => root.unmount()) }
})

it('refreshes checks on reopen, keeps unsaved edits and can forget without a readable answer', async () => {
  document.documentElement.lang = 'en'
  const evidence = { prompt: 'Return JSON only', answer: '{}', proof: 'run', tools: 0, errors: 0 }
  let revision = 1
  const token = 'a'.repeat(64)
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      return { ok: true, json: async () => ({ forgotten: true }) }
    }
    if (url.includes('forget=1')) return { ok: true, json: async () => ({ forget: token }) }
    const rules = revision === 2 ? null : { terms: '', json: true, fields: 'private' }
    return { ok: revision < 4, json: async () => ({ evidence, providers: [], checklist: { revision, rules } }) }
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DeliveryReview taskId="task" executionId="run" sourceVersion="version" />))
    const details = host.querySelector('details')!
    const toggle = (open: boolean) => act(async () => { details.open = open; details.dispatchEvent(new Event('toggle')) })
    const fields = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label*="top-level"]')!
    await toggle(true)
    expect(fields().value).toBe('private')
    await toggle(false)
    revision = 2
    await toggle(true)
    expect(fields().value).toBe('')
    await fill(fields(), 'draft')
    await toggle(false)
    revision = 3
    await toggle(true)
    expect(fields().value).toBe('draft')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Saved checks changed')
    expect(host.querySelector('[data-dsh-delivery-checklist]')).toBeNull()
    await toggle(false)
    revision = 4
    await toggle(true)
    expect(fields()).toBeNull()
    const forget = [...host.querySelectorAll('button')].find(button => button.textContent === 'Forget checks')!
    await act(async () => forget.click())
    expect(posts).toEqual([{ forget: token }])
    expect(host.textContent).toContain('Saved checks removed')
  } finally { await act(async () => root.unmount()) }
})

it('recovers a local preview without spending calls and requires new consent after a partial review', async () => {
  document.documentElement.lang = 'en'
  const evidence = { prompt: 'Return JSON only', answer: '{"id":5}', tools: 1, errors: 1, proof: 'run-1' }
  let missing = true
  const approvals: Array<{ id: string; approved: boolean }> = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      approvals.push(JSON.parse(String(init.body)))
      return { ok: true, json: async () => ({
        status: 'incomplete', calls: 2, metered: 0,
        findings: [{ role: 'coverage', verdict: 'pass', quote: 'id', note: 'Present' }],
      }) }
    }
    if (missing) { missing = false; return { ok: false } }
    return { ok: true, json: async () => url.startsWith(DELIVERY_PATH)
      ? { evidence, providers: ['personal'] } : { models: ['chosen-model'] } }
  })
  vi.stubGlobal('fetch', fetch)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DeliveryReview taskId="task" executionId="first" sourceVersion="version" />))
    const details = host.querySelector('details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    const reload = host.querySelector('button')!
    expect(reload.textContent).toContain('Reload local reply')
    await act(async () => { reload.click() })
    expect(approvals).toHaveLength(0)
    expect(host.textContent).toContain(evidence.answer)
    const selects = host.querySelectorAll('select')
    for (const field of selects) await act(async () => {
      field.selectedIndex = 1
      field.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const submit = host.querySelector('button')!
    await act(async () => { submit.click() })
    expect(approvals).toHaveLength(1)
    expect(host.textContent).toContain('Missing reviews')
    expect(submit.textContent).toContain('Authorize a new review')
    await act(async () => { submit.click() })
    expect(approvals).toHaveLength(2)
    expect(approvals.every(item => item.approved)).toBe(true)
    expect(approvals[0]!.id).not.toBe(approvals[1]!.id)
    await act(async () => root.render(<DeliveryReview taskId="other" executionId="next" sourceVersion="next-version" />))
    expect(host.textContent).not.toContain(evidence.answer)
    expect(host.querySelector('details')!.open).toBe(false)
  } finally { await act(async () => root.unmount()) }
})

it('opens a local preview on demand, confirms the selected model and lets the user copy only the verified revision', async () => {
  document.documentElement.lang = 'en'
  const evidence = { prompt: 'Return JSON only', answer: 'invalid', tools: 3, errors: 1, proof: 'version-A' }
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const saving = init?.method === 'POST' && JSON.parse(String(init.body)).checklist
    if (saving) return { ok: true, json: async () => ({ checklist: { revision: 1, rules: saving.rules } }) }
    const value = init?.method === 'POST'
      ? { status: 'revised', revision: '{"id":123}', findings: [], calls: 4, metered: 3, input: 42, output: 24 }
      : url.startsWith(DELIVERY_PATH) ? { evidence, providers: ['personal'], checklist: { revision: 0, rules: null } } : { models: ['chosen-model'] }
    return { ok: true, json: async () => value }
  })
  vi.stubGlobal('fetch', fetch)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DeliveryReview taskId="task" executionId="run" sourceVersion="version" />))
    expect(fetch).not.toHaveBeenCalled()
    const details = host.querySelector('details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    expect(host.textContent).toContain('not valid JSON')
    expect(host.textContent).toContain('Of 3 tool responses, 1 reported errors')
    const select = (index: number, value: string) => act(async () => {
      const field = host.querySelectorAll('select')[index]!
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const submit = host.querySelector<HTMLButtonElement>('[data-dsh-delivery-authorize]')!
    expect(submit.disabled).toBe(true)
    const fields = host.querySelector<HTMLTextAreaElement>('textarea[aria-label*="top-level"]')!
    await fill(fields, 'id\nprivateField')
    await select(0, 'personal')
    await select(1, 'chosen-model')
    await act(async () => { host.querySelectorAll('input')[1]!.click() })
    expect(host.textContent).toContain('Up to 4 calls')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(submit.disabled).toBe(false)
    await act(async () => { submit.click(); submit.click() })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(JSON.parse(String(fetch.mock.calls[2]![1]!.body))).toMatchObject({
      provider: 'personal', model: 'chosen-model', repair: true, proof: 'version-A', approved: true, json: true,
    })
    expect(fetch.mock.calls[2]![1]!.body).not.toContain('privateField')
    expect(host.textContent).toContain('Missing top-level fields · privateField')
    expect(host.textContent).toContain('Some local checks still fail')
    expect(host.querySelector('[data-kind="removed"]')?.textContent).toContain('invalid')
    expect(host.querySelector('[data-kind="added"]')?.textContent).toContain('{"id":123}')
    await fill(fields, 'id')
    expect(host.textContent).not.toContain('Some local checks still fail')
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(host.textContent).toContain('42 input / 24 output')
    expect(host.textContent).toContain('unconfirmed')
    expect(host.textContent).toContain('invalid')
    expect(writeText).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-dsh-delivery-checklist] button')!.click())
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(JSON.parse(String(fetch.mock.calls[3]![1]!.body))).toEqual({
      proof: 'version-A', checklist: { revision: 0, rules: { json: true, fields: 'id', terms: '' } },
    })
    expect(host.textContent).toContain('42 input / 24 output')
    expect(submit.disabled).toBe(true)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-delivery-status] button')!.click() })
    expect(writeText).toHaveBeenCalledExactlyOnceWith('{"id":123}')
  } finally { await act(async () => root.unmount()) }
})

it('unfences losslessly and lets the owner repair a private copy without a model or ledger write', async () => {
  const payload = '{"id":900719925474099312345}'
  const answer = '\x60\x60\x60json\n' + payload + '\n\x60\x60\x60'
  const evidence = { prompt: '输出纯 JSON', answer, tools: 0, errors: 0, proof: 'local' }
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ evidence, providers: [] }) }))
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.stubGlobal('fetch', fetch)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<DeliveryReview taskId="task" executionId="run" sourceVersion="version" />))
    const details = host.querySelector('details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    const local = host.querySelector<HTMLElement>('[data-delivery-revision="local"]')!
    expect(local.querySelectorAll('[data-kind="removed"]')).toHaveLength(2)
    expect(local.querySelectorAll('[data-kind="added"]')).toHaveLength(0)
    await act(async () => { local.querySelector('button')!.click() })
    expect(writeText).toHaveBeenCalledWith(payload)
    await fill(host.querySelector<HTMLTextAreaElement>('textarea[aria-label*="顶层"]')!, 'id\nname')
    expect(local.textContent).toContain('缺少顶层字段 · name')
    await act(async () => { local.querySelectorAll('button')[1]!.click() })
    const manual = host.querySelector<HTMLElement>('[data-delivery-revision="manual"]')!
    const updated = '{"id":900719925474099312345,"name":"River"}'
    await fill(manual.querySelector('textarea')!, updated)
    expect(manual.textContent).toContain('所选本机检查已通过')
    expect(manual.querySelector('[data-kind="added"]')?.textContent).toContain('River')
    await act(async () => { manual.querySelector('button')!.click() })
    expect(writeText).toHaveBeenLastCalledWith(updated)
    expect(evidence.answer).toBe(answer)
    expect(host.textContent).toContain(answer)
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { await act(async () => root.unmount()) }
})
