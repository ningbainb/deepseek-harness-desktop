import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { boardFailure, boardLink } from '../src/client/whale-island/board-link.ts'

const context = (get: (key: string) => unknown) => ({ get }) as unknown as Context

it('does not attempt to read the task ledger when an optional client service is missing', () => {
  expect(boardLink(context(() => undefined))).toBeUndefined()
  expect(boardLink(context(() => { throw Error('not installed') }))).toBeUndefined()
  expect(boardLink(context(() => () => ({ workspaceId: 'w', list() {} })))).toBeUndefined()
  const methods = { list: vi.fn(), current: vi.fn(), append: vi.fn(), next: vi.fn(), create: vi.fn(), open: vi.fn(), subscribe: vi.fn() }
  const handle = { ...methods, workspaceId: 'w' }
  const get = vi.fn((key: string) => key === 'workspaceTaskNotes' ? () => handle : undefined)
  expect(boardLink(context(get))).toBe(handle)
  for (const method of Object.values(methods)) expect(method).not.toHaveBeenCalled()
})

it('retains only narrow error codes and distinguishes an unconfirmed write', () => {
  for (const code of ['busy', 'pending', 'changed', 'full', 'invalid']) {
    expect(boardFailure(Object.assign(new Error('private task'), { code }))).toBe(code)
  }
  expect(boardFailure({ code: 'arbitrary' })).toBe('unavailable')
  expect(boardFailure(undefined)).toBe('unavailable')
})
