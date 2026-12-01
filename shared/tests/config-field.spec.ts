import { expect, it } from 'vitest'
import { fieldValue } from '../host/config-field.ts'

it('uses the fallback for an absent field and preserves direct values', () => {
  expect(fieldValue(undefined, 4)).toBe(4)
  expect(fieldValue(0, 4)).toBe(0)
  expect(fieldValue(false, true)).toBe(false)
  expect(fieldValue('', 'default')).toBe('')
  expect(fieldValue<number | null>(null, 4)).toBeNull()
})

it('reads the current getter value with its receiver and falls back for nullish results', () => {
  const field = {
    value: undefined as number | null | undefined,
    get() { return this.value },
  }
  expect(fieldValue(field, 4)).toBe(4)
  field.value = 0
  expect(fieldValue(field, 4)).toBe(0)
  field.value = null
  expect(fieldValue(field, 4)).toBe(4)
})

it('propagates getter failures', () => {
  const failure = new Error('configuration read failed')
  const field = { get() { throw failure } }
  expect(() => fieldValue(field, true)).toThrow(failure)
})
