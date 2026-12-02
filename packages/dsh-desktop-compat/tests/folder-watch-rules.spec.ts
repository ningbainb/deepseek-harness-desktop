import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolderWatchRules } from '../src/folder-watch-rules.ts'
import { registerFolderWatcher } from '../src/folder-watch-tool.ts'

const roots: string[] = []
const watchers: FolderWatchRules[] = []
const disposers: Array<() => void> = []

afterEach(async () => {
  for (const watcher of watchers.splice(0)) watcher.stop()
  for (const dispose of disposers.splice(0)) dispose()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dsh-folder-watch-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const inbox = join(workspace, 'inbox')
  const archive = join(workspace, 'archive')
  const file = join(root, 'state', 'folder-watch.json')
  await mkdir(inbox, { recursive: true })
  await mkdir(archive, { recursive: true })
  const resolveWorkspace = async (owner: string, workspaceId: string) =>
    owner === 'alice' && workspaceId === 'registered' ? workspace : undefined
  return { root, inbox, archive, file, resolveWorkspace }
}

describe('folder watcher', () => {
  it('registers the existing tool through the locked SDK', async () => {
    const { root } = await fixture()
    vi.stubEnv('DSH_HOME', root)
    vi.stubEnv('DSH_PROFILE', 'test-wave4')
    const scope = { principalId: 'alice', source: 'desktop' }
    const authority = {
      availabilityState: () => 'ready', localPrincipal: () => ({ id: 'alice' }), currentScope: () => scope,
      desktopScope: () => scope, canAccess: () => ({ allowed: true }),
    }
    let tool!: ToolDefinition
    const ctx = {
      get: (name: string) => name === 'userScope' ? authority : undefined,
      on: () => () => {},
      tools: { register: (definition: ToolDefinition) => { tool = definition; return () => {} } },
    } as unknown as Context
    disposers.push(registerFolderWatcher(ctx))
    expect(tool.name).toBe('watcher_folder_rule')
    const exec = { agent: { session: { id: 'session' } }, signal: new AbortController().signal } as unknown as ToolRunContext
    await expect(tool.execute({ action: 'list' }, exec)).resolves.toEqual({ rules: [] })
  })

  it('debounces matching native paths, checks file stability, and stays idle without polling', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const resolve = vi.fn(resolveWorkspace)
    const close = vi.fn()
    let changed!: (event: string, name: string | null) => void
    const subscribe = vi.fn((_root, change: typeof changed) => {
      changed = change
      return close
    })
    const rules = new FolderWatchRules(file, resolve, { subscribe })
    watchers.push(rules)
    const rule = await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    rules.start()
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(1)
    resolve.mockClear()

    for (const name of ['elsewhere/a.txt', 'inbox-old/a.txt', 'inbox/child/a.txt', 'inbox/../a.txt', '/inbox/a.txt', 'inbox/.secret', 'inbox/a.crdownload']) {
      changed('change', name)
    }
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resolve).not.toHaveBeenCalled()

    await writeFile(join(inbox, 'a.txt'), 'draft')
    changed('rename', 'inbox\\a.txt')
    await vi.advanceTimersByTimeAsync(800)
    changed('change', 'inbox/a.txt')
    await vi.advanceTimersByTimeAsync(999)
    expect(resolve).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await rules.list('alice')
    expect(resolve).toHaveBeenCalledTimes(1)
    await expect(readFile(join(archive, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

    await writeFile(join(inbox, 'a.txt'), 'final contents')
    changed('change', 'inbox/a.txt')
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    await expect(readFile(join(archive, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await vi.advanceTimersByTimeAsync(14_999)
    await expect(readFile(join(archive, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await vi.advanceTimersByTimeAsync(1)
    await rules.list('alice')
    expect(await readFile(join(archive, 'a.txt'), 'utf8')).toBe('final contents')
    resolve.mockClear()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resolve).not.toHaveBeenCalled()

    expect(await rules.remove('alice', rule.id)).toBe(true)
    expect(close).toHaveBeenCalledOnce()
    changed('change', 'inbox/a.txt')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('archives a stable file while another file keeps generating native events', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let changed!: (event: string, name: string | null) => void
    const rules = new FolderWatchRules(file, resolveWorkspace, { subscribe: (_root, onChange) => {
      changed = onChange
      return () => {}
    } })
    watchers.push(rules)
    await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    rules.start()
    await rules.list('alice')

    await writeFile(join(inbox, 'finished.txt'), 'complete')
    changed('rename', 'inbox/finished.txt')
    for (let i = 1; i <= 70; i++) {
      await writeFile(join(inbox, 'busy.txt'), 'x'.repeat(i))
      changed('change', 'inbox/busy.txt')
      await vi.advanceTimersByTimeAsync(500)
      await rules.list('alice')
    }
    expect(await readFile(join(archive, 'finished.txt'), 'utf8')).toBe('complete')
    expect(await readFile(join(inbox, 'busy.txt'), 'utf8')).toBe('x'.repeat(70))
    await expect(readFile(join(archive, 'busy.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('polls in recovery and returns to native events after the handle recovers', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let available = false
    let fault!: () => void
    const close = vi.fn()
    const subscribe = vi.fn((_root, _change, onFault: typeof fault) => {
      if (!available) return undefined
      fault = onFault
      return close
    })
    const rules = new FolderWatchRules(file, resolveWorkspace, { subscribe })
    watchers.push(rules)
    await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    await writeFile(join(inbox, 'incoming.txt'), 'while offline')
    rules.start()
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(14_999)
    expect(subscribe).toHaveBeenCalledTimes(1)
    available = true
    await vi.advanceTimersByTimeAsync(1)
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(await readFile(join(archive, 'incoming.txt'), 'utf8')).toBe('while offline')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(subscribe).toHaveBeenCalledTimes(2)

    available = false
    fault()
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(3)
    available = true
    await vi.advanceTimersByTimeAsync(15_000)
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(4)
    rules.stop()
    expect(close).toHaveBeenCalledOnce()
  })

  it('persists an owner-scoped rule and moves only stable new files without overwriting', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    await writeFile(join(inbox, 'old.txt'), 'existing')
    const rules = new FolderWatchRules(file, resolveWorkspace)
    const rule = await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    expect(await rules.list('bob')).toEqual([])
    expect(await rules.remove('bob', rule.id)).toBe(false)

    const restarted = new FolderWatchRules(file, resolveWorkspace)
    await writeFile(join(inbox, 'new.txt'), 'v1')
    await writeFile(join(inbox, 'conflict.txt'), 'source')
    await writeFile(join(archive, 'conflict.txt'), 'target')
    await restarted.scan()
    await writeFile(join(inbox, 'new.txt'), 'v2 is a larger file')
    await restarted.scan()
    await expect(readFile(join(archive, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await restarted.scan()
    expect(await readFile(join(archive, 'new.txt'), 'utf8')).toBe('v2 is a larger file')
    await expect(readFile(join(inbox, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(inbox, 'old.txt'), 'utf8')).toBe('existing')
    expect(await readFile(join(inbox, 'conflict.txt'), 'utf8')).toBe('source')
    expect(await readFile(join(archive, 'conflict.txt'), 'utf8')).toBe('target')
    expect(await restarted.remove('alice', rule.id)).toBe(true)
  })

  it('requires review again if an approved folder is replaced while confirmation is open', async () => {
    const { archive, file, resolveWorkspace } = await fixture()
    const rules = new FolderWatchRules(file, resolveWorkspace)
    const signal = new AbortController().signal
    await expect(rules.create('alice', 'registered', 'inbox', 'archive', signal, async folders => {
      expect(folders.archive).toBe(archive)
      await rename(archive, archive + '-original')
      await mkdir(archive)
      return true
    })).rejects.toThrow('selection changed')
    expect(await rules.list('alice')).toEqual([])
  })

  it('rejects traversal and symlinked archive directories', async () => {
    const { root, archive, file, resolveWorkspace } = await fixture()
    const rules = new FolderWatchRules(file, resolveWorkspace)
    const signal = new AbortController().signal
    await expect(rules.create('alice', 'registered', '../private', 'archive', signal)).rejects.toThrow('workspace subdirectories')
    await rmdir(archive)
    await symlink(root, archive, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(rules.create('alice', 'registered', 'inbox', 'archive', signal)).rejects.toThrow('links')
  })
})
