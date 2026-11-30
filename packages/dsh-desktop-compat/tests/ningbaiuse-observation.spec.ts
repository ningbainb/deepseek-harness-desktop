import { expect, it } from 'vitest'
import { projectObservation } from '../src/ningbaiuse-observation.ts'

it('reports one explicit no-selection result when there is no unique actionable row', () => {
  const tree = 'URL: https://fixture.invalid/\n[0] button: Next {#a}\n[3] button: Next {#b}'
  for (const goal of ['Click "Previous"', 'Click "Next"']) {
    let allowed: string[] | undefined
    const result = projectObservation(tree, {}, selection => { allowed = selection.refs }, goal)
    expect(result).toMatch(/Stop.*\nRow number: -1$/)
    expect(result).not.toMatch(/\[\d+\]|#[ab]\b/)
    expect(allowed).toEqual([])
  }
})

it('retains the exact locator and distinguishes the native index from numbers in a small toolbar', () => {
  const row = '[2] button: Find members Team 9 {#team-9-a1}'
  const tree = 'URL: https://fixture.invalid/\nTitle: Directory\n[1] button: Open Team 9 {#team-9-a0}\n' + row
  expect(projectObservation(tree, {}, undefined, 'Click Find members for Team 9')).toBe(row + '\nRow number: 2')
  expect(projectObservation(tree)).toBe(tree)
})

it('requires the complete requested label and a compatible action even when a noun matches', () => {
  const browser = '### Snapshot\n- button "Save and publish" [ref=e1]\n- button "Open project" [ref=e2]\n- button "打开项目" [ref=e3]'
  for (const goal of ['Click the button labeled "Save draft"', 'Click "Delete project"', 'Click Delete project',
    '点击“删除项目”按钮', '点击删除项目按钮', 'Do not click the Open project button']) {
    let allowed: string[] | undefined
    const view = projectObservation(browser, {}, selection => { allowed = selection.refs }, goal)
    expect(allowed, goal).toEqual([])
    expect(view, goal).not.toMatch(/ref=e/)
  }
  const exact = projectObservation(browser, {}, undefined, 'Click the button labeled "Save and publish"')
  expect(exact).toContain('[ref=e1]')
  const sameGroupName = '### Snapshot\n- region "Save draft":\n  - button "Save final" [ref=e4]'
  expect(projectObservation(sameGroupName, {}, undefined, 'Click the button labeled "Save draft"')).not.toContain('ref=e4')
})

it('abstains on a shared object noun when the requested UI operation is absent', () => {
  const tree = '### Snapshot\n- button "Open picture" [ref=e1]\n- button "Previous" [ref=e2]'
  const goal = 'Which control rotates the picture?'
  expect(projectObservation(tree, {}, undefined, goal)).not.toContain('ref=e')
  expect(projectObservation(tree + '\n- button "Rotate picture" [ref=e7]', {}, undefined, goal)).toContain('[ref=e7]')
  const request = 'Click "Open picture" and verify "Changes saved" appears.'
  expect(projectObservation(tree, {}, undefined, request)).toContain('[ref=e1]')
})

it('matches a native Windows group and control together and can read status without inventing a target', () => {
  const tree = 'window_id=42 pid=21 elements=3\n- Window "Editor"\n  - Group "Personal"\n    - [0] Button "Save"\n  - Group "Project"\n    - [1] Button "Save"\n  - Text "Changes applied"'
  expect(projectObservation(tree, { query: 'project save' })).toContain('[1] Button "Save"')
  expect(projectObservation(tree, { query: 'project save' })).not.toContain('[0]')
  expect(projectObservation(tree, { query: 'Changes applied' })).toContain('Text "Changes applied"')
  expect(projectObservation(tree, { query: 'Changes applied' })).not.toMatch(/\[\d+\]/u)
})

it('keeps real references, stable paging, document identity and the source truncation notice', () => {
  const tree = 'URL: https://example.test/\nTitle: Files\n' + Array.from({ length: 81 },
    (_, i) => `[${i}] button: 保存 ${i} {#file${i}}`).join('\n') + '\n(snapshot truncated)'
  const first = projectObservation(tree, { query: '保存', limit: 10 })
  expect(first).toContain('next offset=10')
  expect(first).toContain('URL: https://example.test/')
  expect(first).toContain('(snapshot truncated)')
  const second = projectObservation(tree, { query: '保存', offset: 10, limit: 10 })
  expect(second).toContain('[10] button: 保存 10 {#file10}')
  expect(second).not.toContain('[9]')
  expect(projectObservation(tree, { query: '不存在' })).toContain('0/0 matching rows')
})

it('returns unrecognized responses, short default views and human verification notices unchanged', () => {
  for (const text of ['Unknown driver output', 'URL: https://example.test/\n[2] button: Save']) {
    expect(projectObservation(text)).toBe(text)
  }
  const challenge = 'URL: https://example.test/\n[7] input: Other\nCHALLENGE: human-verification'
  expect(projectObservation(challenge, { query: 'Other' })).toBe(challenge)
  const chrome = 'uid=1_0 RootWebArea "Editor"\n  uid=1_3 button "Done"\n  uid=1_8 button "Cancel"'
  expect(projectObservation(chrome, { query: 'Done' })).toContain('uid=1_3 button "Done"')
  expect(projectObservation(chrome, { query: 'Done' })).not.toContain('uid=1_8')
})

it('continues after the last complete row when long labels exhaust the text budget', () => {
  const items = Array.from({ length: 10 }, (_, i) => `[${i}] button: ${'字'.repeat(4000)}`)
  const tree = ['URL: https://example.test/', ...items].join('\n')
  const first = projectObservation(tree, { limit: 10 })
  expect(first).toContain('next offset=4')
  expect(first).toContain(items[3])
  expect(first).not.toContain(items[4])
  expect(projectObservation(tree, { offset: 4 })).toContain(items[4])
})

const teams = ['URL: https://fixture.invalid/teams', 'Title: Teams',
  ...Array.from({ length: 40 }, (_, i) => ['Open', '查看成员', 'Billing', '导出报告'].map((label, j) =>
    `[${i * 4 + j + 1}] button: ${label} Team ${i + 1} {#team-${i + 1} button[data-action="a${j}"]}`)).flat(),
].join('\n')
const numberedRefs = (text: string) => [...text.matchAll(/^\[(\d+)\]/gm)].map(match => Number(match[1]))

it('finds only the visible numbered team across overlapping identifiers in the native browser renderer', () => {
  expect(numberedRefs(projectObservation(teams, { query: 'Team 12' }))).toEqual([45, 46, 47, 48])
  expect(numberedRefs(projectObservation(teams, { query: 'Team 1' }))).toEqual([1, 2, 3, 4])
  expect(numberedRefs(projectObservation(teams, { query: 'Team 37' }))).toEqual([145, 146, 147, 148])
  expect(numberedRefs(projectObservation(teams, { query: '成员 Team 12' }))).toEqual([46])
  const page = projectObservation(teams, { query: 'Team 12', offset: 2, limit: 1 })
  expect(page).toContain('1/4 matching rows; next offset=3')
  expect(page).toContain('[47] button: Billing Team 12 {#team-12 button[data-action="a2"]}')
})

it('accepts explicit native locators while ignoring automation metadata in plain searches', () => {
  expect(numberedRefs(projectObservation(teams, { query: '#team-12 button[data-action="a1"]' }))).toEqual([46])
  expect(numberedRefs(projectObservation(teams, { query: '[12]' }))).toEqual([12])
  expect(numberedRefs(projectObservation(teams, { query: 'data-action' }))).toEqual([])
  const windows = 'window_id=1 pid=2 elements=2\n- Group "Team 1"\n  - [12] Button "Save" [id=3812 actions=[invoke]]\n- Group "Team 12"\n  - [42] Button "Save" [id=55 actions=[invoke]]'
  const match = projectObservation(windows, { query: 'group Team 12 save' })
  expect(match).toContain('[42] Button "Save" [id=55 actions=[invoke]]')
  expect(match).not.toContain('[12] Button')
  expect(projectObservation(windows, { query: '3812' })).toContain('0/0 matching rows')
  expect(projectObservation(windows, { query: 'id=3812' })).toContain('[12] Button')
})

it('isolates Playwright and DevTools locator fields from visible labels and resolves exact explicit references', () => {
  const playwright = '### Snapshot\n- region "Team 12" [ref=e5]:\n  - button "Save" [ref=e30]\n- region "Team 1" [ref=e12]:\n  - button "Save" [ref=e120]'
  const group = projectObservation(playwright, { query: 'Team 12 Save' })
  expect(group).toContain('button "Save" [ref=e30]')
  expect(group).not.toContain('[ref=e120]')
  expect(projectObservation(playwright, { query: 'e30' })).toContain('0/0 matching rows')
  expect(projectObservation(playwright, { query: 'ref=e12' })).not.toContain('[ref=e120]')
  const chrome = 'uid=9_0 RootWebArea "Editor"\n  uid=9_12 button "Save 1"\n  uid=9_120 button "Save 2"'
  expect(projectObservation(chrome, { query: 'Save 12' })).toContain('0/0 matching rows')
  const explicit = projectObservation(chrome, { query: 'uid=9_12' })
  expect(explicit).toContain('uid=9_12 button "Save 1"')
  expect(explicit).not.toContain('uid=9_120 ')
})

it('tells the caller to search again when there is no matching target', () => {
  const empty = projectObservation(teams, { query: 'Archive' })
  expect(empty).toContain('0/0 matching rows')
  expect(empty).toMatch(/no (?:matching |actionable )?(?:target|control)/i)
  expect(empty).toMatch(/shorter|refresh/i)
  expect(numberedRefs(empty)).toEqual([])
})

it('keeps provider-only cursor, URL and action metadata out of visible-label searches', () => {
  const playwright = '### Snapshot\n- button "Save" [ref=e3] [cursor=pointer]\n- button "Cancel" [ref=e4]'
  const chrome = 'uid=9_0 RootWebArea "Editor"\n  uid=9_12 link "Help" url="https://fixture.invalid/manual-736"'
  const windows = 'window_id=1 pid=2 elements=1\n- [19] TitleBar [value="Preferences" actions=[set_value]]'
  expect(projectObservation(playwright, { query: 'pointer' })).toContain('0/0 matching rows')
  expect(projectObservation(chrome, { query: '736' })).toContain('0/0 matching rows')
  expect(projectObservation(windows, { query: 'set_value' })).toContain('0/0 matching rows')
})

it('handles native a11y coordinates before states and selector fields', () => {
  const row = '[4] button "Team 12" (2,30) states=[selected] {#item-4}'
  const tree = 'URL: https://fixture.invalid/\n[3] button "Team 1" (12,30) states=[selected] {#item-3}\n' + row
  expect(numberedRefs(projectObservation(tree, { query: 'Team 12' }))).toEqual([4])
  expect(projectObservation(tree, { query: '#item-4' })).toContain(row)
})

it('separates an inline Playwright text value and quoted ref lookalikes from its real reference', () => {
  const row = 'paragraph [ref=e5]: Personal changes pending'
  const tree = '### Snapshot\n- ' + row + '\n- button "Example [ref=e55]" [ref=e30]'
  expect(projectObservation(tree, { query: '5' })).toContain('0/0 matching rows')
  expect(projectObservation(tree, { query: 'ref=e5' })).toContain(row)
  expect(projectObservation(tree, { query: 'pending' })).toContain(row)
  expect(projectObservation(tree, { query: '[ref=e55]' })).toContain('0/0 matching rows')
})

it('uses native indexed accessibility groups to disambiguate equal button names', () => {
  const tree = ['URL: https://fixture.invalid/', '[6] group "Personal"', '  [1] button "Save" {#personal-save}',
    '[7] group "Project"', '  [2] button "Save" {#project-save}'].join('\n')
  const view = projectObservation(tree, { query: 'Project Save' })
  expect(view).toContain('[7] group "Project"\n[2] button "Save" {#project-save}')
  expect(view).not.toContain('#personal-save')
})

it('searches quoted keys exactly as Playwright emits them, including YAML apostrophe escapes', () => {
  const group = `'region "Team: 12" [ref=e2]':`
  const save = `'button "Save: now" [ref=e55]'`
  const accounts = `'button "O''Brien: accounts" [ref=e7]'`
  const tree = ['### Snapshot', '- ' + group, '  - ' + save, '  - ' + accounts].join('\n')
  expect(projectObservation(tree, { query: 'Team 12 Save' })).toContain(group + '\n' + save)
  expect(projectObservation(tree, { query: '55' })).toContain('0/0 matching rows')
  expect(projectObservation(tree, { query: 'ref=e55' })).toContain(save)
  expect(projectObservation(tree, { query: "Team O'Brien" })).toContain(accounts)
  const malformed = tree + `\n- 'button "broken" [ref=e30]`
  expect(projectObservation(malformed, { query: 'Save' })).toBe(malformed)
})
