import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

function stateNotifications() {
  type Change = (event: string, name: string | null) => void
  const active = new Map<string, { change: Change; fault: () => void }>()
  const subscribe = vi.fn((path: string, change: Change, fault: () => void) => {
    if (!existsSync(path)) return undefined
    active.set(path, { change, fault })
    return () => { active.delete(path) }
  })
  return { active, subscribe }
}

describe('folder watcher', () => {
  it('keeps both approved rules when two instances write the same profile', async () => {
    const { root, file, resolveWorkspace } = await fixture()
    await mkdir(join(root, 'workspace', 'other-inbox'))
    const first = new FolderWatchRules(file, resolveWorkspace)
    const second = new FolderWatchRules(file, resolveWorkspace)
    watchers.push(first, second)
    await Promise.all([first.list('alice'), second.list('alice')])
    const signal = new AbortController().signal

    const [primary, other] = await Promise.all([
      first.create('alice', 'registered', 'inbox', 'archive', signal),
      second.create('alice', 'registered', 'other-inbox', 'archive', signal),
    ])

    const rules = JSON.parse(await readFile(file, 'utf8')) as Array<{ id: string }>
    expect(rules.map(rule => rule.id).sort()).toEqual([primary.id, other.id].sort())
    await expect(second.remove('alice', primary.id, signal)).resolves.toBe(true)
    await expect(first.list('alice')).resolves.toEqual([other])
  })

  it('leaves a stable file in place when another instance removes its rule before the move', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    const resolve = vi.fn(resolveWorkspace)
    const scanning = new FolderWatchRules(file, resolve)
    const editor = new FolderWatchRules(file, resolveWorkspace)
    watchers.push(scanning, editor)
    const signal = new AbortController().signal
    const rule = await scanning.create('alice', 'registered', 'inbox', 'archive', signal)
    await writeFile(join(inbox, 'pending.txt'), 'keep this file')
    await scanning.scan()

    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    resolve.mockImplementationOnce(async (owner, workspaceId) => {
      started.resolve()
      await release.promise
      return resolveWorkspace(owner, workspaceId)
    })
    const pending = scanning.scan()
    await started.promise
    try {
      await expect(editor.remove('alice', rule.id, signal)).resolves.toBe(true)
    } finally {
      release.resolve()
      await pending
    }

    await expect(readFile(join(inbox, 'pending.txt'), 'utf8')).resolves.toBe('keep this file')
    await expect(readFile(join(archive, 'pending.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves rules when the watcher stops before a queued removal can publish', async () => {
    const { file, resolveWorkspace } = await fixture()
    const rules = new FolderWatchRules(file, resolveWorkspace)
    watchers.push(rules)
    const signal = new AbortController().signal
    const rule = await rules.create('alice', 'registered', 'inbox', 'archive', signal)
    const pending = rules.remove('alice', rule.id, signal)
    rules.stop()
    await expect(pending).rejects.toThrow('Folder watcher is stopping')
    expect(JSON.parse(await readFile(file, 'utf8'))[0].id).toBe(rule.id)
  })

  it('leaves a file in place when restored rules exclude it during directory validation', async () => {
    const { inbox, archive, file, resolveWorkspace } = await fixture()
    const resolve = vi.fn(resolveWorkspace)
    const scanning = new FolderWatchRules(file, resolve)
    watchers.push(scanning)
    await scanning.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    await writeFile(join(inbox, 'pending.txt'), 'keep this file')
    await scanning.scan()

    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    resolve.mockImplementationOnce(resolveWorkspace).mockImplementationOnce(async (owner, workspaceId) => {
      started.resolve()
      await release.promise
      return resolveWorkspace(owner, workspaceId)
    })
    const pending = scanning.scan()
    await started.promise
    try {
      const document = JSON.parse(await readFile(file, 'utf8'))
      document[0].ignored.push('pending.txt')
      await writeFile(file, JSON.stringify(document))
    } finally {
      release.resolve()
      await pending
    }

    await expect(readFile(join(inbox, 'pending.txt'), 'utf8')).resolves.toBe('keep this file')
    await expect(readFile(join(archive, 'pending.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves restored exclusions and updates native events when a rule changes folders', async () => {
    const { root, inbox, archive, file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const newInbox = join(root, 'workspace', 'new-inbox')
    await mkdir(newInbox)
    await writeFile(join(inbox, 'keep.txt'), 'existing file')
    await writeFile(join(newInbox, 'keep.txt'), 'restored file')
    let onChange!: (event: string, name: string | null) => void
    const subscribe = vi.fn((_root, listener: typeof onChange) => {
      onChange = listener
      return () => {}
    })
    const resolve = vi.fn(resolveWorkspace)
    const rules = new FolderWatchRules(file, resolve, { subscribe })
    watchers.push(rules)
    await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    rules.start()
    await rules.list('alice')
    await rm(join(inbox, 'keep.txt'))

    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    resolve.mockImplementationOnce(async (owner, workspaceId) => {
      started.resolve()
      await release.promise
      return resolveWorkspace(owner, workspaceId)
    })
    const pending = rules.scan()
    await started.promise
    try {
      const document = JSON.parse(await readFile(file, 'utf8'))
      const { dev, ino } = await lstat(newInbox, { bigint: true })
      Object.assign(document[0], { source: 'new-inbox', sourceIdentity: `${dev}:${ino}` })
      await writeFile(file, JSON.stringify(document))
    } finally {
      release.resolve()
      await pending
    }
    expect(JSON.parse(await readFile(file, 'utf8'))[0].ignored).toEqual(['keep.txt'])
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(2)
    await writeFile(join(newInbox, 'fresh.txt'), 'ready for archive')
    onChange('rename', 'new-inbox/fresh.txt')
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    await vi.advanceTimersByTimeAsync(15_000)
    await rules.list('alice')
    await expect(readFile(join(archive, 'fresh.txt'), 'utf8')).resolves.toBe('ready for archive')
    await expect(readFile(join(newInbox, 'keep.txt'), 'utf8')).resolves.toBe('restored file')
  })

  it('reloads an idle rule after an atomic restore and archives the first file from its new folder', async () => {
    const { root, inbox, archive, file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const newInbox = join(root, 'workspace', 'new-inbox')
    await mkdir(newInbox)
    const resolve = vi.fn(resolveWorkspace)
    const state = stateNotifications()
    const subscribe = vi.fn(() => () => {})
    const rules = new FolderWatchRules(file, resolve, { subscribe, subscribeState: state.subscribe })
    watchers.push(rules)
    await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    await rules.scan()
    expect(subscribe).not.toHaveBeenCalled()
    rules.start()
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledOnce()
    const { change: emitState } = state.active.get(dirname(file))!
    expect(state.active.size).toBe(2)
    resolve.mockClear()

    emitState('change', 'folder-watch.json.lock')
    emitState('rename', 'tasks-v3.sqlite-wal')
    emitState('change', null)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resolve).not.toHaveBeenCalled()

    const document = JSON.parse(await readFile(file, 'utf8'))
    const { dev, ino } = await lstat(newInbox, { bigint: true })
    Object.assign(document[0], { source: 'new-inbox', sourceIdentity: `${dev}:${ino}` })
    const restore = file + '.restoring'
    await writeFile(restore, JSON.stringify(document))
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(restore, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY')) throw error
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    await writeFile(join(newInbox, 'first.txt'), 'ready for archive')
    await writeFile(join(inbox, 'left.txt'), 'stay here')
    emitState('rename', 'FOLDER-WATCH.JSON')
    emitState('change', 'FOLDER-WATCH.JSON')
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(resolve).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(15_000)
    await rules.list('alice')
    await expect(readFile(join(archive, 'first.txt'), 'utf8')).resolves.toBe('ready for archive')
    await expect(readFile(join(inbox, 'left.txt'), 'utf8')).resolves.toBe('stay here')

    emitState('change', 'folder-watch.json')
    rules.stop()
    emitState('change', 'folder-watch.json')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(state.active.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resubscribes to rule changes after the native state handle is lost', async () => {
    const { file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const state = stateNotifications()
    const rules = new FolderWatchRules(file, resolveWorkspace, { subscribe: () => undefined, subscribeState: state.subscribe })
    watchers.push(rules)
    await mkdir(dirname(file))
    rules.start()
    await rules.list('alice')
    const original = state.active.get(dirname(file))!
    expect(state.active.size).toBe(2)

    original.fault()
    expect(state.active.size).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    await rules.list('alice')
    expect(state.active.size).toBe(2)
    expect(state.active.get(dirname(file))).not.toBe(original)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps watching for a restored rule directory without recreating it during the restore', async () => {
    const { file, resolveWorkspace } = await fixture()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const state = stateNotifications()
    const rules = new FolderWatchRules(file, resolveWorkspace, { subscribe: () => () => {}, subscribeState: state.subscribe })
    watchers.push(rules)
    const directory = dirname(file)
    const ancestor = dirname(directory)
    const backup = directory + '-backup'
    const rule = await rules.create('alice', 'registered', 'inbox', 'archive', new AbortController().signal)
    rules.start()
    await rules.list('alice')
    const original = state.active.get(directory)!

    await rename(directory, backup)
    state.active.get(ancestor)!.change('rename', 'state')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(rules.list('alice')).resolves.toEqual([])
    expect(state.active.has(directory)).toBe(false)
    expect(existsSync(directory)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    await rename(backup, directory)
    state.active.get(ancestor)!.change('rename', 'state')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(rules.list('alice')).resolves.toEqual([rule])
    expect(state.active.get(directory)).toBeDefined()
    expect(state.active.get(directory)).not.toBe(original)
    expect(vi.getTimerCount()).toBe(0)
  })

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
