import { describe, expect, it, vi } from 'vitest'
import type { DocumentResult, ParseRequest } from '../src/core/types.ts'
import { ParseWorkerPool } from '../src/host/worker.ts'

const fixture = new URL('./worker-fixture.mjs', import.meta.url)
const document = { kind: 'web', url: 'https://example.invalid', html: '<p>Test</p>' } as const satisfies ParseRequest

describe('document parser pool', () => {
  it('reuses a warm parser and retires it after idling', async () => {
    const pool = new ParseWorkerPool(fixture, 35)
    try {
      const first = await pool.run(document) as DocumentResult
      const second = await pool.run(document) as DocumentResult
      expect(second.markdown).toBe(first.markdown)
      await new Promise(resolve => setTimeout(resolve, 90))
      expect((await pool.run(document) as DocumentResult).markdown).not.toBe(first.markdown)
    } finally { await pool.close() }
  })

  it('rejects a queued reply consumed after the deadline even if the timer has not run', async () => {
    const pool = new ParseWorkerPool(fixture, 1000)
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const first = await pool.run(document) as DocumentResult
      const pending = pool.run(document, { timeoutMs: 10_000 })
      now += 10_001
      await expect(pending).rejects.toThrow(/time limit/i)
      expect((await pool.run(document) as DocumentResult).markdown).not.toBe(first.markdown)
    } finally { clock.mockRestore(); await pool.close() }
  })

  it('does not reuse a worker whose task was cancelled', async () => {
    const pool = new ParseWorkerPool(fixture, 1000)
    try {
      const first = await pool.run(document) as DocumentResult
      const controller = new AbortController()
      const pending = pool.run({ ...document, html: 'wait' }, { signal: controller.signal })
      controller.abort(new Error('cancelled fixture'))
      await expect(pending).rejects.toThrow('cancelled fixture')
      expect((await pool.run(document) as DocumentResult).markdown).not.toBe(first.markdown)
    } finally { await pool.close() }
  })
})
