import { expect, it } from 'vitest'
import { skipUnmatchedFlatRows } from '../src/ningbaiuse-flat-rows.ts'

it('skips only flat native controls that cannot contain the required literal', () => {
  const lines = ['[7] button: Export Team 4', '[8] button: Export Team 37', '[9] group "Details"',
    '  [10] button: Export Team 4', '[37] button: Export Team 4', '[11] link: 组别']
  const source = lines.join('\n')
  const skip = skipUnmatchedFlatRows(source, '组别 37')
  let offset = 0
  const excluded = lines.map(line => {
    const start = offset
    offset += line.length + 1
    return skip?.(start, offset - 1)
  })
  expect(excluded).toEqual([true, false, false, false, false, true])
})

it('keeps normalized intent numbers and queries without a required literal on the general route', () => {
  expect(skipUnmatchedFlatRows('[3] button: Team ３７', '', '37')).toBeUndefined()
  expect(skipUnmatchedFlatRows('[3] button: Save', 'save')).toBeUndefined()
})
