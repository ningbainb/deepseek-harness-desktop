import { EventEmitter } from 'node:events'
import { cwd } from 'node:process'
import type { FSWatcher } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceWatchRegistry } from '../src/core/native-workspace-watcher.ts'

describe('shared native workspace watcher', () => {
  it.runIf(process.platform === 'linux')('lets consumers reconcile safely on Linux', () => {
    const registry = new WorkspaceWatchRegistry()
    expect(registry.subscribe(cwd(), vi.fn(), vi.fn())).toBeUndefined()
  })

  it('fans out one handle per root and closes it after the last consumer', () => {
    const handle = Object.assign(new EventEmitter(), { close: vi.fn() })
    let emit!: (event: string, filename: string | null) => void
    const spawn = vi.fn((_path, _options, listen) => {
      emit = listen
      return handle as unknown as FSWatcher
    })
    const registry = new WorkspaceWatchRegistry(spawn)
    const first = vi.fn()
    const second = vi.fn()
    const endFirst = registry.subscribe(cwd(), first, vi.fn())
    const endSecond = registry.subscribe(cwd(), second, vi.fn())
    expect(spawn).toHaveBeenCalledTimes(1)
    emit('change', 'notes.txt')
    expect(first).toHaveBeenCalledWith('change', 'notes.txt')
    expect(second).toHaveBeenCalledWith('change', 'notes.txt')
    endFirst?.()
    expect(handle.close).not.toHaveBeenCalled()
    emit('rename', null)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledWith('rename', null)
    endSecond?.()
    expect(handle.close).toHaveBeenCalledTimes(1)
  })

  it('invalidates all consumers when the native handle fails', () => {
    const handle = Object.assign(new EventEmitter(), { close: vi.fn() })
    const registry = new WorkspaceWatchRegistry(() => handle as unknown as FSWatcher)
    const failed = vi.fn()
    registry.subscribe(cwd(), vi.fn(), failed)
    registry.subscribe(cwd(), vi.fn(), failed)
    handle.emit('error', new Error('watch unavailable'))
    expect(failed).toHaveBeenCalledTimes(2)
    expect(handle.close).toHaveBeenCalledTimes(1)
  })
})
