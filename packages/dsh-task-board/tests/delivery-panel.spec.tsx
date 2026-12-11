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

it('opens a local preview on demand, confirms the selected model and lets the user copy only the verified revision', async () => {
  document.documentElement.lang = 'en'
  const evidence = { prompt: 'Return JSON only', answer: 'invalid', tools: 3, errors: 1, proof: 'version-A' }
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const value = init?.method === 'POST'
      ? { status: 'revised', revision: '{"id":123}', findings: [], calls: 4, metered: 3, input: 42, output: 24 }
      : url.startsWith(DELIVERY_PATH) ? { evidence, providers: ['personal'] } : { models: ['chosen-model'] }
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
    const submit = host.querySelector('button')!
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
