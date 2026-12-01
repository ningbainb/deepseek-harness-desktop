import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { isPlainRecord } from '../src/plain-record.mjs'

it('accepts normal and null-prototype records and rejects other prototypes', () => {
  expect(isPlainRecord({})).toBe(true)
  expect(isPlainRecord(Object.create(null))).toBe(true)
  for (const value of [null, undefined, 0, [], new Date(), Object.create({}), runInNewContext('({})')]) {
    expect(isPlainRecord(value)).toBe(false)
  }
})
