import type { ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { writeJson } from '../host/private-json-response.ts'

it('writes the status and privacy headers before serializing and ending the response', () => {
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = { writeHead, end } as unknown as ServerResponse
  const value = {
    toJSON() {
      expect(writeHead.mock.calls).toEqual([[202, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      }]])
      expect(end).not.toHaveBeenCalled()
      return { accepted: true }
    },
  }
  writeJson(response, 202, value)
  expect(end.mock.calls).toEqual([['{"accepted":true}']])
})

it('propagates a serialization failure after headers and leaves the response open', () => {
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = { writeHead, end } as unknown as ServerResponse
  const error = new Error('serialization failed')
  expect(() => writeJson(response, 409, { toJSON() { throw error } })).toThrow(error)
  expect(writeHead).toHaveBeenCalledOnce()
  expect(end).not.toHaveBeenCalled()
})
