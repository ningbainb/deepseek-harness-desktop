import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPersonalRoutineService } from '../src/host/personal-routines.ts'
import { HostDurableScheduler } from '../src/host/durable-scheduler.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'

const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function ledger() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-personal-routines-'))
  roots.push(root)
  const file = join(root, 'tasks-v3.json')
  return { file, store: new HostTaskStoreV3({ path: file }) }
}

describe('personal routine ledger', () => {
  it('persists a local daily routine and only admits the profile owner to its host-only execution', async () => {
    const initial = Date.parse('2026-12-02T00:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(initial)
    const { store, file } = await ledger()
    const service = createPersonalRoutineService(store)
    const args = { title: 'Daily briefing', prompt: 'Draft a daily planning checklist.', time: '09:00', timezone: 'Asia/Shanghai' }
    const { taskId, nextRunAt } = await service.create('local:owner', args, new AbortController().signal)
    expect(nextRunAt).toBe(initial + 3_600_000)
    await service.create('different:owner', args, new AbortController().signal)
    const reloaded = new HostTaskStoreV3({ path: file })
    expect((await reloaded.load()).tasks[0]).toMatchObject({
      id: taskId,
      personalRoutineOwner: 'local:owner',
      schedule: { enabled: true, cron: '0 9 * * *', timezone: 'Asia/Shanghai', nextRunAt },
    })
    const launched: string[] = []
    const scheduler = new HostDurableScheduler({
      store: reloaded,
      ownerId: 'test-scheduler',
      now: () => nextRunAt + 1,
      runner: {
        taskOwnership: { requiresProject: true, requiresPrompt: true, supportsPersonalRoutines: true, supportedIsolationModes: ['shared-workspace'] },
        canOwnTask: ({ task }) => task.personalRoutineOwner === 'local:owner',
        run: async ({ task }) => {
          launched.push(task.id)
          return { kind: 'settled', outcome: 'succeeded', sessionId: 'transcript' }
        },
      },
    })
    await scheduler.tick()
    await scheduler.drain()
    expect(launched).toEqual([taskId])
    expect((await reloaded.load()).tasks[0].executions).toMatchObject([{ result: 'succeeded', sessionId: 'transcript' }])
  })

  it('rejects invalid clock values and aborted approvals without publishing tasks', async () => {
    const { store } = await ledger()
    const service = createPersonalRoutineService(store)
    const args = { title: 'Briefing', prompt: 'Draft a checklist.', time: '24:00' }
    await expect(service.create('profile-owner', args, new AbortController().signal)).rejects.toThrow('HH:MM')
    await expect(service.create('profile-owner', { ...args, time: '09:00' }, AbortSignal.abort())).rejects.toThrow()
    expect((await store.load()).tasks).toEqual([])
  })
})
