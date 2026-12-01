import { randomUUID } from 'node:crypto'
import { defaultTimeZone, isValidTimeZone, nextRunAtMsInTimeZone } from '../core/schedule.ts'
import { createTask, withSchedule } from '../core/tasks.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

export interface PersonalRoutineService {
  create(owner: string, args: { title: string; prompt: string; time: string; timezone?: string }, signal: AbortSignal): Promise<{
    taskId: string
    nextRunAt: number
    timezone: string
  }>
}

export function createPersonalRoutineService(store: HostTaskStoreV3): PersonalRoutineService {
  return {
    async create(owner, args, signal) {
      const title = args.title.trim()
      const prompt = args.prompt.trim()
      const time = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(args.time)
      const timezone = args.timezone ?? defaultTimeZone()
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(owner)) throw new Error('Personal routine owner is invalid.')
      if (title.length === 0 || title.length > 128 || /[\u0000-\u001F\u007F]/u.test(title)) throw new Error('Personal routine title is invalid.')
      if (prompt.length === 0 || prompt.length > 4000 || prompt.includes('\u0000')) throw new Error('Personal routine prompt is invalid.')
      if (!time || !isValidTimeZone(timezone)) throw new Error('Choose a local time in HH:MM format and a valid IANA time zone.')

      const cron = Number(time[2]) + ' ' + Number(time[1]) + ' * * *'
      return store.mutate(document => {
        signal.throwIfAborted()
        if (document.tasks.filter(task => task.personalRoutineOwner === owner).length >= 20) throw new Error('This profile already has 20 personal routines.')
        const now = Date.now()
        const nextRunAt = nextRunAtMsInTimeZone(cron, now, timezone)
        if (nextRunAt === undefined) throw new Error('Could not compute the next personal routine time.')
        const task = createTask({ title, prompt, description: '', isolationMode: 'shared-workspace' }, now, randomUUID())
        document.tasks.push(withSchedule({ ...task, personalRoutineOwner: owner }, {
          cron,
          enabled: true,
          nextRunAt,
          timezone,
          runningPolicy: 'skip',
          misfirePolicy: 'skip',
        }, now))
        return { result: { taskId: task.id, nextRunAt, timezone }, changed: true }
      })
    },
  }
}
