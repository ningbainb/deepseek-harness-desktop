import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccessScope, PrincipalId } from '@ningbainb/dsh-user-scope'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GrowthObservationSource } from '../src/core/growth-observations.ts'
import type { GrowthReportWindow } from '../src/core/growth-report.ts'
import { MemoryService } from '../src/core/service.ts'
import { MemoryStore } from '../src/store.ts'

const owner = 'growth-report-owner' as PrincipalId
const other = 'other-growth-report-owner' as PrincipalId
const desktop = { principalId: owner, source: 'desktop' } as const
const weekStart = Date.parse('2026-12-07T00:00:00Z')
const dayStart = Date.parse('2026-12-08T00:00:00Z')
const asOf = Date.parse('2026-12-08T08:00:00Z')
const day = { period: 'day', startAt: dayStart, asOf } as const
const week = { period: 'week', startAt: weekStart, asOf } as const
const sessionId = 'growth-report-session'

describe('private Memory growth report', () => {
  let root: string
  let store: MemoryStore
  let service: MemoryService
  let live: AccessScope | undefined
  let local: PrincipalId
  let now: number

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-memory-growth-report-'))
    store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
    live = desktop
    local = owner
    now = weekStart - 60_000
    service = new MemoryService({
      store, now: () => now, validateRetainedTurn: async () => true,
      userScope: {
        availabilityState: () => 'ready',
        localPrincipal: () => ({ id: local }),
        currentScope: () => live,
        snapshot: () => ({ sessions: [{ sessionId, createdByPrincipalId: owner }] }),
        canAccess: scope => ({ allowed: scope.principalId === owner }),
      },
    })
  })

  afterEach(async () => {
    await store.close()
    await rm(root, { recursive: true, force: true })
  })

  async function readReport(window: GrowthReportWindow) {
    return (await service.readGrowthReport(owner, window))?.report
  }

  async function observe(seq: number, time: number, kind: GrowthObservationSource['kind']) {
    const source = { sessionId, seq, time, inputSeq: seq - 1, inputTime: time - 1, kind }
    await expect(store.recordGrowthObservation(owner, source, 1, time)).resolves.toBe(true)
  }

  async function decide(seq: number, time: number, decision: 'confirmed' | 'dismissed') {
    now = time
    const context = service.contextForCurrentSession(sessionId)!
    const suggestion = await service.suggestFromTurn(context, `Use the private checklist ${seq}.`, { seq, time }, () => true)
    expect(suggestion).toBeDefined()
    if (decision === 'confirmed') await service.confirm(context, suggestion!.id)
    else await expect(service.cancelReviewableSuggestion(context, suggestion!.id)).resolves.toBe(true)
  }

  it('counts UTC decision days and timestamped observations in the supplied calendar window', async () => {
    await store.setReviewMode(owner, 'active', 0, now)
    await store.setGrowthObservationMode(owner, 'active', 0, now)
    await store.setTurnRetention(owner, true)
    await decide(1, weekStart - 1, 'confirmed')
    await decide(2, weekStart, 'dismissed')
    await decide(3, dayStart, 'confirmed')
    await decide(4, Date.parse('2026-12-09T00:00:00Z'), 'dismissed')
    await observe(2, weekStart - 1, 'memory-request')
    await observe(4, weekStart, 'correction')
    await observe(6, dayStart - 1, 'correction')
    await observe(8, dayStart, 'memory-request')
    await observe(10, asOf, 'correction')
    await observe(12, asOf + 1, 'memory-request')
    await expect(readReport(day)).resolves.toEqual({
      decisions: { confirmed: 1, dismissed: 0 }, dailyConfirmed: [{ day: '2026-12-08', count: 1 }], conversation: { corrections: 1, memoryRequests: 1 },
    })
    await expect(readReport(week)).resolves.toEqual({
      decisions: { confirmed: 1, dismissed: 1 }, dailyConfirmed: [{ day: '2026-12-08', count: 1 }], conversation: { corrections: 3, memoryRequests: 1 },
    })
  })

  it('projects each consent independently and preserves collected counts while paused', async () => {
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
    await expect(readdir(root)).resolves.toEqual([])

    await store.setReviewMode(owner, 'active', 0, now)
    await store.setTurnRetention(owner, true)
    await decide(1, dayStart, 'confirmed')
    await store.setReviewMode(owner, 'paused', 1, dayStart)
    await expect(readReport(day)).resolves.toEqual({ decisions: { confirmed: 1, dismissed: 0 }, dailyConfirmed: [{ day: '2026-12-08', count: 1 }] })

    await store.setGrowthObservationMode(owner, 'active', 0, dayStart)
    await expect(readReport(day)).resolves.toEqual({
      decisions: { confirmed: 1, dismissed: 0 }, dailyConfirmed: [{ day: '2026-12-08', count: 1 }], conversation: { corrections: 0, memoryRequests: 0 },
    })
    await observe(2, dayStart + 1, 'memory-request')
    await store.setGrowthObservationMode(owner, 'paused', 1, dayStart + 2)
    await store.setReviewMode(owner, 'off', 2, dayStart + 2)
    await expect(readReport(day)).resolves.toEqual({ conversation: { corrections: 0, memoryRequests: 1 } })

    await store.setGrowthObservationMode(owner, 'off', 2, dayStart + 3)
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
  })

  it('requires the live authenticated Desktop owner and a canonical UTC window before reading', async () => {
    await store.setReviewMode(owner, 'active', 0, now)
    const read = vi.spyOn(store, 'readGrowthReport')
    live = undefined
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
    live = { principalId: owner, source: 'remote' }
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
    live = desktop
    local = other
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
    local = owner
    await expect(service.readGrowthReport(other, day)).resolves.toBeUndefined()
    await expect(service.readGrowthReport(owner, { ...day, startAt: weekStart })).resolves.toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    await expect(readReport(day)).resolves.toEqual({ decisions: { confirmed: 0, dismissed: 0 } })
  })

  it('drops an in-flight projection when the request loses its Desktop scope', async () => {
    await store.setReviewMode(owner, 'active', 0, now)
    const snapshot = await service.readGrowthReport(owner, day)
    expect(snapshot?.isCurrent()).toBe(true)
    const read = store.readGrowthReport.bind(store)
    vi.spyOn(store, 'readGrowthReport').mockImplementation(async (principalId: PrincipalId, window: GrowthReportWindow) => {
      const result = await read(principalId, window)
      live = undefined
      return result
    })
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
    expect(snapshot?.isCurrent()).toBe(false)
  })

  it.each(['setReviewMode', 'setGrowthObservationMode'] as const)('invalidates the snapshot as soon as %s starts', async method => {
    const context = service.growthObservationSettingsContext()!
    await service[method](context, 'active', 0)
    const snapshot = await service.readGrowthReport(owner, day)
    expect(snapshot?.isCurrent()).toBe(true)

    const read = vi.spyOn(store, 'readGrowthReport')
    const revoke = service[method](context, 'off', 1)
    try {
      expect(snapshot?.isCurrent()).toBe(false)
      await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
      expect(read).not.toHaveBeenCalled()
    } finally {
      await revoke
    }
    expect(snapshot?.isCurrent()).toBe(false)
    await expect(service.readGrowthReport(owner, day)).resolves.toBeUndefined()
  })

  it('reports an unreadable database as unavailable without including its path', async () => {
    const directory = join(root, owner)
    await mkdir(directory)
    await writeFile(join(directory, 'memories.v1.sqlite'), 'Invalid memory database')
    await expect(service.readGrowthReport(owner, day)).rejects.toMatchObject({
      name: 'MemoryStoreError', code: 'io', message: 'growth report data is unavailable', filename: undefined,
    })
  })
})
