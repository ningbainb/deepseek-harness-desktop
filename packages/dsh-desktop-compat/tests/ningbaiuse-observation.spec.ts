import { expect, it } from 'vitest'
import { projectObservation } from '../src/ningbaiuse-observation.ts'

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
