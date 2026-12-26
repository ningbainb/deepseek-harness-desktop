// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bindNativeFeatureSwitches } from '../src/client/native-feature-switches.ts'

afterEach(() => document.body.replaceChildren())

function fixture() {
  document.body.innerHTML = `<section data-plugin-panel>
    <div data-plugin-scroll-list><section data-mine-group="installed">
      <div data-plugin-package="desktop"><button aria-label="Desktop">Desktop</button></div>
      <div data-plugin-package="other"><button aria-label="Other">Other</button></div>
    </section></div>
  </section>`
  const row = { rowId: 'component', entryId: 'include:component', enabled: true }
  const packages = [
    { name: 'desktop', enabled: false, rows: [], meta: { description: 'Suite description' } },
    { name: 'other', enabled: false, rows: [] },
  ]
  let state = { packages, busy: [] as string[], status: 'ready' }
  let notify = () => {}
  const inventory = { has: (name: string) => name === 'desktop', subscribe: () => () => {}, getSnapshot: () => ({ desktop: row }) }
  const store = { getSnapshot: () => state, subscribe: (fn: () => void) => { notify = fn; return () => {} } }
  const face = { hooks: { pluginManager: store }, setEnabled: vi.fn(), setRowEnabled: vi.fn(), resolveText: (text: string) => text }
  const entry = { options: { key: 'plugins' }, locale: 'pluginManager', module: '@deepseek-ai/dsh-client-ui-plugin-manager', inject: () => face }
  const dispose = bindNativeFeatureSwitches({ entriesOfSlot: () => [entry], subscribe: () => () => {} }, inventory, { document })
  entry.inject()
  const toggle = (name: string) => document.querySelector<HTMLButtonElement>(`[data-plugin-package="${name}"] [role="switch"]`)!
  return { dispose, toggle, face, entry, setBusy() { state = { ...state, busy: ['row:include:component'] }; notify() } }
}

it('restores accessible switches on the 0.4 rail and routes each explicit change to its SDK owner', async () => {
  const { toggle, face, dispose, setBusy, entry } = fixture()
  try {
    await vi.waitFor(() => expect(toggle('desktop')?.getAttribute('aria-checked')).toBe('true'))
    const title = document.querySelector('[aria-label="Desktop"]')!
    expect(document.getElementById(title.getAttribute('aria-describedby')!)?.textContent).toBe('Suite description')
    expect(face.setEnabled).not.toHaveBeenCalled()
    expect(face.setRowEnabled).not.toHaveBeenCalled()
    toggle('desktop').click()
    expect(face.setRowEnabled).toHaveBeenCalledWith('include:component', false)
    toggle('other').click()
    expect(face.setEnabled).toHaveBeenCalledWith('other', true)
    setBusy()
    await vi.waitFor(() => expect(toggle('desktop').disabled).toBe(true))
    toggle('desktop').click()
    expect(face.setRowEnabled).toHaveBeenCalledTimes(1)
    entry.inject()
    await Promise.resolve()
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(2)
  } finally { dispose() }
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(document.querySelector('[aria-describedby]')).toBeNull()
})

it('leaves native switches intact and refuses to toggle an unknown replacement row', async () => {
  const { toggle, face, dispose } = fixture()
  try {
    const native = document.createElement('button')
    native.setAttribute('role', 'switch')
    document.querySelector('[data-plugin-package="other"]')!.append(native)
    await vi.waitFor(() => expect(toggle('desktop')).toBeTruthy())
    const button = toggle('desktop')
    button.parentElement!.dataset.pluginPackage = 'unknown'
    button.click()
    expect(face.setRowEnabled).not.toHaveBeenCalled()
    expect(face.setEnabled).not.toHaveBeenCalled()
    expect(toggle('other')).toBe(native)
  } finally { dispose() }
  expect(toggle('other')).toBeTruthy()
})

it('yields to a late SDK control and cleans up detached panels before they can be reused', async () => {
  const { toggle, face, dispose } = fixture()
  try {
    await vi.waitFor(() => expect(toggle('desktop')).toBeTruthy())
    const old = toggle('desktop')
    const native = document.createElement('button')
    native.setAttribute('role', 'switch')
    old.parentElement!.append(native)
    await vi.waitFor(() => expect(toggle('desktop')).toBe(native))
    expect(old.isConnected).toBe(false)
    const other = toggle('other')
    const panel = document.querySelector('[data-plugin-panel]')!
    panel.remove()
    await vi.waitFor(() => expect(panel.contains(other)).toBe(false))
    expect(panel.contains(native)).toBe(true)
    other.click()
    expect(face.setEnabled).not.toHaveBeenCalled()
  } finally { dispose() }
})
