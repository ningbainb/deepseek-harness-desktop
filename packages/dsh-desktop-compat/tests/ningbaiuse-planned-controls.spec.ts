import { expect, it } from 'vitest'
import { projectPlannedObservation, type TargetView } from '../src/ningbaiuse-observation.ts'
import { allowsPlannedAction } from '../src/ningbaiuse-planned-controls.ts'
import { planGoal } from '../src/ningbaiuse-sequence.ts'

it('admits explicit background delivery only for indexed CUA click and text input', () => {
  const goal = 'In the selected profile enter Amber Vale and save.'
  const target = { pid: 42, window_id: 51, element_index: 2, snapshot_id: 's00000002' }
  for (const provider of ['cua_driver_native__', 'mcp__cua-driver-mcp__']) {
    for (const mode of ['background', 'foreground', 'auto']) {
      const args = { ...target, delivery_mode: mode }
      expect(allowsPlannedAction(goal, 'click', args, provider)).toBe(mode === 'background')
      expect(allowsPlannedAction(goal, 'type_text', { ...args, text: 'Amber Vale' }, provider)).toBe(mode === 'background')
      expect(allowsPlannedAction(goal, 'set_value', { ...args, value: 'Amber Vale' }, provider)).toBe(false)
    }
  }
  for (const provider of ['mcp__playwright-mcp__', 'mcp__chrome-devtools-mcp__', 'mcp__windows__', 'dsh_browser_']) {
    const args = { target: 'e2', delivery_mode: 'background' }
    expect(allowsPlannedAction(goal, 'click', args, provider)).toBe(false)
    expect(allowsPlannedAction(goal, 'browser_type', { ...args, text: 'Amber Vale' }, provider)).toBe(false)
  }
})

const tree = ['### Snapshot', '- group "Original" [ref=e1]:', '  - button "Edit" [ref=e2]',
  '- group "Draft" [ref=e3]:', '  - button "Edit" [ref=e4]', '  - textbox "Subject" [ref=e5]',
  '- status: Changes pending', '- button "Next page" [ref=e6]'].join('\n')
function read(native: string, goal: string, options = {}) {
  let target: TargetView | undefined
  const text = projectPlannedObservation(native, options, value => { target = value }, goal)
  return { text, target }
}
it('follows a Chinese request with unspaced English field values and a protected group', () => {
  const goal = '把Draft的主题改成Blue Moon，别碰Original，保存后核对。'
  expect(planGoal(goal)?.kind).toBe('planned')
  const { target } = read(tree, goal)
  expect(target?.refs).toContain('e4')
  expect(target?.refs).not.toContain('e2')
  expect(allowsPlannedAction(goal, 'browser_type', { target: 'e5', text: 'Blue Moon' })).toBe(true)
  expect(allowsPlannedAction(goal, 'browser_type', { target: 'e5', text: 'lue Moon' })).toBe(false)
})
it('shows live group and status while withholding locator authority for protected controls', () => {
  const goal = 'Edit the Draft. Set the subject to Blue Moon. Leave Original untouched.'
  const { target, text } = read(tree, goal)
  expect(target?.refs).toEqual(['e4', 'e5', 'e6'])
  expect(text).toContain('Changes pending')
  expect(text).not.toContain('[ref=e2]')
  expect(read(tree, goal, { query: 'ref=e2' }).target?.refs).toEqual([])
})
it('checks uniqueness across groups, pagination and explicit reference searches before offering input', () => {
  const native = '### Snapshot\n- region "North":\n  - button "Submit" [ref=e42]\n- region "West":\n  - button "Submit" [ref=e43]'
  const goal = 'Submit only if there is exactly one eligible Submit control.'
  for (const options of [{}, { limit: 1 }, { offset: 1 }, { query: 'ref=e42' }]) {
    expect(read(native, goal, options).target?.refs).toEqual([])
  }
  expect(read(native.replace('button "Submit" [ref=e43]', 'button "Undo" [ref=e43]'), goal).target?.refs).toContain('e42')
})
it('counts available actions across groups and preserves a queue the user asked to leave as it was', () => {
  const native = '### Snapshot\n- group "Draft queue":\n  - button "Edit invoice" [ref=e1]\n- group "Accounts":\n  - button "Edit invoice" [ref=e2]\n  - button "Send" [ref=e3]\n- group "Billing":\n  - button "Send" [ref=e4]'
  const goal = 'Update the invoice. Leave the draft queue as it was. Send only if there is exactly one available Send control.'
  expect(read(native, goal).target?.refs).toEqual(['e2'])
})
it('rejects a similar destructive label, forbidden action, guessed value or modifier', () => {
  const goal = 'Set the subject to Blue Moon, save and look for Archive. Never Delete.'
  const native = '### Snapshot\n- button "Archive copy" [ref=e1]\n- button "Delete" [ref=e2]\n- button "Archive" [ref=e3]'
  expect(read(native, goal).target?.refs).toEqual(['e3'])
  expect(allowsPlannedAction(goal, 'browser_type', { target: 'e5', text: 'Blue Moon' })).toBe(true)
  expect(allowsPlannedAction(goal, 'browser_type', { target: 'e5', text: 'Moonlight' })).toBe(false)
  expect(allowsPlannedAction(goal, 'browser_type', { target: 'e5', text: 'Blue Moon', submit: true })).toBe(false)
  expect(allowsPlannedAction(goal, 'browser_click', { target: 'e3', modifiers: ['Alt'] })).toBe(false)
})

it('does not grant an aliased native selector, an unrelated system control, or uniqueness in a truncated view', () => {
  const web = 'URL: https://fixture.invalid/\n[1] button: First {#same}\n[2] button: Second {#same}\n[3] button: Continue {#go}\n(snapshot truncated)'
  expect(read(web, 'Apply only if there is exactly one eligible Continue control.').target?.selectors).toEqual([])
  const window = 'window_id=2 pid=8 elements=2\n- Group "Document"\n  - [1] Button "Save"\n- [2] TitleBar\n  - MenuBar "System"\n    - [3] MenuItem "System"'
  expect(read(window, 'Save the current document and verify its title.').target?.refs).toEqual(['1'])
})
