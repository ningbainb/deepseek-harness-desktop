import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { escapeBundlePictographs, escapeTemplateLineEnds } from '../bundle-pictographs.ts'

it('preserves JavaScript strings, embedded data tables and literal regular expressions', () => {
  const bmp = String.fromCodePoint(0x3030)
  const astral = String.fromCodePoint(0x1f517)
  const data = bmp + astral
  const code = `["${data}", \`idx:${data}\`.slice(4), /${data}/u.test("${data}"), /${data}/.test("${data}")]`
  const escaped = escapeBundlePictographs(code, 'fixture.js')
  expect(escaped).not.toContain(bmp)
  expect(escaped).not.toContain(astral)
  expect(Array.from(runInNewContext(escaped))).toEqual([data, data, true, true])
  expect(escapeBundlePictographs(escaped, 'fixture.js')).toBe(escaped)
})

it('encodes trailing whitespace only in ordinary bundled templates without changing strings', () => {
  const code = '[`shader \t\n#end`, `a \n${2}\t\n${3} \nb`]'
  const escaped = escapeTemplateLineEnds(code, 'scene.js')
  expect(escaped).not.toMatch(/[ \t]+\n/u)
  expect(Array.from(runInNewContext(escaped))).toEqual(Array.from(runInNewContext(code)))
  const raw = 'String.raw`a \n${2}\t\n` // leave this \n'
  expect(escapeTemplateLineEnds(raw, 'raw.js')).toBe(raw)
})

it('keeps unrelated Unicode and refuses to change raw template or comment text', () => {
  expect(escapeBundlePictographs('const title = "测试";', 'fixture.js')).toBe('const title = "测试";')
  const mark = String.fromCodePoint(0xa9)
  for (const code of ['String.raw`' + mark + '`', '/*' + mark + '*/ 42', '"\\' + mark + '"']) {
    expect(() => escapeBundlePictographs(code, 'fixture.js')).toThrow(/Cannot safely escape U\+a9/)
  }
})
