import { useEffect, useState } from 'react'
import type { WorkbenchSnapshot } from './types.ts'

export type ReadActivity = (cursor: string | undefined, signal: AbortSignal) => Promise<WorkbenchSnapshot | null>

/** One scoped subscription per mounted view. Resume with a full read after transport loss. */
export function useActivity(read: ReadActivity) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let cursor: string | undefined
    let delay = 1000
    const follow = async () => {
      try {
        const next = await read(cursor, controller.signal)
        if (controller.signal.aborted) return
        if (next) { setSnapshot(next); cursor = next.cursor }
        setFailed(false)
        delay = 1000
        timer = setTimeout(() => void follow(), 100)
      } catch {
        if (controller.signal.aborted) return
        cursor = undefined
        setSnapshot(undefined)
        setFailed(true)
        timer = setTimeout(() => void follow(), delay)
        delay = Math.min(delay * 2, 15000)
      }
    }
    void follow()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [read])
  return { snapshot, failed }
}
