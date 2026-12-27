import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as git from '../src/core/git.ts'
import type { nativeWorkspaceWatch } from '../src/core/native-workspace-watcher.ts'
import { ShadowGit } from '../src/core/shadow-git.ts'
import * as workspaceFiles from '../src/core/workspace.ts'
import { collectWorkspace } from '../src/core/workspace.ts'

const gitPath = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' })
  .split(/\r?\n/u).find(isAbsolute)!
const roots: string[] = []
const engines: ShadowGit[] = []

function fixtureEngine(
  options: ConstructorParameters<typeof ShadowGit>[0],
  subscribe?: typeof nativeWorkspaceWatch.subscribe | null,
): ShadowGit {
  const engine = new ShadowGit(options, subscribe)
  engines.push(engine)
  return engine
}
const sessionId = 'session-for-undo'

function cleanGit(workspace: string, args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/iu.test(name)))
  return execFileSync(gitPath, ['-c', 'core.hooksPath=', '-C', workspace, ...args], {
    env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function fixture(subscribe?: typeof nativeWorkspaceWatch.subscribe | null) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-shadow-git-test-')))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const homePath = join(root, 'home')
  await mkdir(workspace)
  await mkdir(homePath)
  return { root, workspace, homePath, engine: fixtureEngine({ homePath, gitPath, maxFileBytes: 1024 * 1024 }, subscribe) }
}

async function manifestFile(homePath: string): Promise<string> {
  const parent = join(homePath, 'checkpoints')
  const [key] = await readdir(parent)
  return join(parent, key!, 'repo.git', 'manifest.json')
}

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.dispose()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 })
})

describe('isolated workspace checkpoints', () => {
  it('isolates standalone Git from unrelated credentials and repository overrides', () => {
    vi.stubEnv('GIT_DIR', 'fixture-other-repository')
    vi.stubEnv('DSH_TEST_AMBIENT_SECRET', 'fixture-secret')
    const env = git.gitEnvironment('fixture-gitconfig')
    expect(Object.keys(env).some(key => key.toUpperCase() === 'PATH')).toBe(true)
    expect(env).not.toHaveProperty('GIT_DIR')
    expect(env).not.toHaveProperty('DSH_TEST_AMBIENT_SECRET')
    expect(env).toHaveProperty('GIT_CONFIG_GLOBAL', 'fixture-gitconfig')
  })

  it('updates a known changed file without walking the full tree and never uses that shortcut for restore', async () => {
    let changed!: (event: string, filename: string | null) => void
    const { workspace, engine } = await fixture((_root, onChange) => {
      changed = onChange
      return () => {}
    })
    const collect = vi.spyOn(workspaceFiles, 'collectWorkspace')
    try {
      await writeFile(join(workspace, 'draft.txt'), 'before\n')
      const checkpoint = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      expect(collect).toHaveBeenCalledTimes(1)
      await writeFile(join(workspace, 'draft.txt'), 'middle\n')
      await writeFile(join(workspace, 'added.txt'), 'observed new file\n')
      changed('change', 'draft.txt')
      changed('rename', 'added.txt')
      expect(await engine.capture(workspace, { sessionId, source: 'post-tool' })).toBeDefined()
      expect(collect).toHaveBeenCalledTimes(1)
      await writeFile(join(workspace, 'other.txt'), 'unobserved edit\n')
      const plan = await engine.previewRestore(workspace, checkpoint.checkpointId)
      expect(collect).toHaveBeenCalledTimes(2)
      expect(plan.files.map(file => file.path)).toEqual(['added.txt', 'draft.txt', 'other.txt'])
    } finally { engine.dispose(); collect.mockRestore() }
  })

  it('accounts for retained bytes before writing a changed blob and frees space on deletion', async () => {
    let changed!: (event: string, filename: string) => void
    const { workspace, homePath } = await fixture(null)
    const engine = fixtureEngine({ homePath, gitPath, maxFileBytes: 8, retention: { maxBytes: 8 } }, (_root, onChange) => {
      changed = onChange
      return () => {}
    })
    const draft = join(workspace, 'draft.txt')
    const kept = join(workspace, 'kept.txt')
    const capture = () => engine.capture(workspace, { sessionId, source: 'post-tool' })
    await writeFile(kept, '12345')
    await writeFile(draft, '123')
    await capture()
    await writeFile(draft, 'abc')
    changed('change', 'draft.txt')
    expect((await capture())?.stats.filesChanged).toBe(1)
    const save = vi.spyOn(git, 'writeGitObject')
    try {
      await writeFile(draft, 'abcd')
      changed('change', 'draft.txt')
      await expect(capture()).rejects.toThrow('checkpoint storage quota')
      expect(save).not.toHaveBeenCalled()
    } finally { save.mockRestore() }
    await writeFile(draft, 'abc')
    changed('change', 'draft.txt')
    expect(await capture()).toBeUndefined()
    await rm(kept)
    await writeFile(draft, 'abcdefgh')
    changed('rename', 'kept.txt')
    changed('change', 'draft.txt')
    expect((await capture())?.stats.filesChanged).toBe(2)
  })

  it('captures a same-size rewrite when the native backend cannot observe it immediately', async () => {
    const { workspace, engine } = await fixture(null)
    const path = join(workspace, 'draft.txt')
    await writeFile(path, 'before\n')
    await engine.capture(workspace, { sessionId, source: 'pre-turn' })
    await writeFile(path, 'edited\n')
    const result = await engine.capture(workspace, { sessionId, source: 'post-tool' })
    expect(result?.stats).toEqual({ filesChanged: 1, insertions: 1, deletions: 1 })
    expect((await engine.diff(workspace, result!.checkpointId)).patch).toContain('+edited')
  })

  it('reuses committed fingerprints after a fresh engine without rewriting unchanged blobs', async () => {
    const { workspace, homePath, engine } = await fixture()
    await writeFile(join(workspace, 'notes.txt'), 'first content')
    await engine.capture(workspace, { sessionId, source: 'pre-turn' })
    const save = vi.spyOn(git, 'writeGitObject')
    try {
      const reopened = fixtureEngine({ homePath, gitPath })
      expect(await reopened.capture(workspace, { sessionId, source: 'post-turn' })).toBeUndefined()
      expect(save).not.toHaveBeenCalled()
    } finally { save.mockRestore() }
  })

  it('computes multi-edit turn statistics without listing the entire older baseline tree', async () => {
    const { workspace, engine } = await fixture()
    try {
      await writeFile(join(workspace, 'one.txt'), 'old one\n')
      await writeFile(join(workspace, 'two.txt'), 'old two\n')
      const base = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      const origin = { sessionId, source: 'post-tool' as const, baseCheckpointId: base.checkpointId }
      await writeFile(join(workspace, 'one.txt'), 'new one\n')
      await engine.capture(workspace, origin)
      await writeFile(join(workspace, 'two.txt'), 'new two\n')
      const gitCalls = vi.spyOn(git, 'runGit')
      try {
        const latest = await engine.capture(workspace, origin)
        expect(latest?.stats).toEqual({ filesChanged: 2, insertions: 2, deletions: 2 })
        expect(gitCalls.mock.calls.filter(call => call[3][0] === 'ls-tree' && call[3].includes(base.treeHash))).toHaveLength(0)
      } finally { gitCalls.mockRestore() }
    } finally { engine.dispose() }
  })

  it('preserves a file omitted at capture when it later shrinks below the size limit', async () => {
    const { workspace, engine } = await fixture()
    const filename = join(workspace, 'report.csv')
    try {
      await writeFile(filename, Buffer.alloc(1024 * 1024 + 1, 97))
      await writeFile(join(workspace, 'notes.txt'), 'original notes')
      const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      expect(baseline.skippedLargeFiles).toEqual(['report.csv'])
      await writeFile(filename, 'new compact report')
      await writeFile(join(workspace, 'notes.txt'), 'changed notes')
      await writeFile(join(workspace, 'later.txt'), 'genuinely added')
      const preview = await engine.previewRestore(workspace, baseline.checkpointId)
      const result = await engine.restore(workspace, { sessionId, checkpointId: baseline.checkpointId, token: preview.token })
      expect(await readFile(filename, 'utf8')).toBe('new compact report')
      expect(await readFile(join(workspace, 'notes.txt'), 'utf8')).toBe('original notes')
      await expect(readFile(join(workspace, 'later.txt'))).rejects.toHaveProperty('code', 'ENOENT')
      expect(preview.files.map(file => file.path)).toEqual(['later.txt', 'notes.txt'])
      expect(result.files).toEqual(preview.files)
    } finally { engine.dispose() }
  })

  it('leaves newer directory contents alone where an omitted file used to be', async () => {
    const { workspace, engine } = await fixture()
    const path = join(workspace, 'report')
    try {
      await writeFile(path, Buffer.alloc(1024 * 1024 + 1))
      const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await rm(path)
      await mkdir(path)
      await writeFile(join(path, 'daily.txt'), 'user data')
      const preview = await engine.previewRestore(workspace, baseline.checkpointId, ['report/daily.txt'])
      expect(preview.files).toEqual([])
    } finally { engine.dispose() }
  })

  it('preserves a formerly nested repository when it is imported as ordinary files', async () => {
    const { workspace, root, engine } = await fixture(null)
    const vendor = join(workspace, 'vendor')
    const readme = join(vendor, 'README.md')
    const draft = join(workspace, 'draft.txt')
    await mkdir(vendor)
    cleanGit(vendor, ['init', '--quiet'])
    await writeFile(readme, 'vendor documentation')
    await writeFile(draft, 'saved draft')
    const checkpoint = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await rename(vendor, join(root, 'original-vendor'))
    await mkdir(vendor)
    await writeFile(readme, 'imported vendor documentation')
    await writeFile(draft, 'later draft')
    await writeFile(join(workspace, 'scratch.txt'), 'later addition')
    const preview = await engine.previewRestore(workspace, checkpoint.checkpointId)
    await engine.restore(workspace, { sessionId, ...preview })
    expect(await readFile(readme, 'utf8')).toBe('imported vendor documentation')
    expect(await readFile(draft, 'utf8')).toBe('saved draft')
    expect(existsSync(join(workspace, 'scratch.txt'))).toBe(false)
    expect(preview.files.map(file => file.path)).toEqual(['draft.txt', 'scratch.txt'])
  })

  it('keeps files excluded by the historical ignore rules after those rules were edited', async () => {
    const { workspace, engine } = await fixture()
    try {
      const folder = join(workspace, 'reports')
      await mkdir(folder)
      await writeFile(join(workspace, '.gitignore'), '*.csv\n')
      await writeFile(join(folder, '.gitignore'), '!shared.csv\n')
      await writeFile(join(folder, 'private.csv'), 'local report')
      const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await writeFile(join(workspace, '.gitignore'), '')
      await writeFile(join(folder, 'shared.csv'), 'new unignored file')
      const preview = await engine.previewRestore(workspace, baseline.checkpointId)
      await engine.restore(workspace, { sessionId, checkpointId: baseline.checkpointId, token: preview.token })
      expect(await readFile(join(folder, 'private.csv'), 'utf8')).toBe('local report')
      await expect(readFile(join(folder, 'shared.csv'))).rejects.toHaveProperty('code', 'ENOENT')
      expect(await readFile(join(workspace, '.gitignore'), 'utf8')).toBe('*.csv\n')
      expect(preview.files.map(file => file.path)).toEqual(['.gitignore', 'reports/shared.csv'])
    } finally { engine.dispose() }
  })

  it.each(['root', 'nested'])('protects actual exclusions from an uncaptured %s ignore file', async location => {
    const { workspace, homePath, engine } = await fixture()
    const dir = location === 'root' ? workspace : join(workspace, 'sub')
    if (location === 'nested') {
      await mkdir(dir)
      await writeFile(join(workspace, '.gitignore'), 'sub/.gitignore\n')
    }
    try {
      const ignoreFile = join(dir, '.gitignore')
      await writeFile(ignoreFile, '.gitignore\nprivate-*.csv\nreports/\n')
      await writeFile(join(dir, 'private-17.csv'), 'original private bytes')
      await mkdir(join(dir, 'reports'))
      await writeFile(join(workspace, 'note'), 'before')
      const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await writeFile(ignoreFile, '  \n')
      await writeFile(join(dir, 'later.txt'), 'new file')
      await rm(join(dir, 'reports'), { recursive: true })
      await writeFile(join(dir, 'reports'), 'replacement file')
      await writeFile(join(workspace, 'note'), 'after')
      const preview = await engine.previewRestore(workspace, target.checkpointId)
      const result = await engine.restore(workspace, { sessionId, checkpointId: target.checkpointId, token: preview.token })
      expect(result.files).toEqual(preview.files)
      expect(await readFile(join(dir, 'private-17.csv'), 'utf8')).toBe('original private bytes')
      expect(await readFile(join(dir, 'reports'), 'utf8')).toBe('replacement file')
      expect(await readFile(ignoreFile, 'utf8')).toBe('  \n')
      await expect(readFile(join(dir, 'later.txt'))).rejects.toHaveProperty('code', 'ENOENT')
      const manifest = JSON.parse(await readFile(await manifestFile(homePath), 'utf8'))
      expect(JSON.stringify(manifest.checkpoints.find((item: { checkpointId: string }) => item.checkpointId === target.checkpointId))).not.toContain('private-17.csv')
    } finally { engine.dispose() }
  })

  it('does not rescan for writes to an existing ignored file or churn inside an ignored directory', async () => {
    let changed!: (event: string, filename: string | null) => void
    const { workspace, engine } = await fixture((_root, callback) => { changed = callback; return () => {} })
    const scans = vi.spyOn(workspaceFiles, 'collectWorkspace')
    try {
      await writeFile(join(workspace, '.gitignore'), 'local.csv\ncache/\n')
      await writeFile(join(workspace, 'local.csv'), 'before')
      await mkdir(join(workspace, 'cache'))
      await engine.capture(workspace, { sessionId, source: 'pre-turn' })
      const count = scans.mock.calls.length
      for (let n = 0; n < 3; n++) {
        await writeFile(join(workspace, 'local.csv'), String(n))
        changed('change', 'local.csv')
        await writeFile(join(workspace, 'cache', 'file' + n), String(n))
        changed('rename', 'cache/file' + n)
        expect(await engine.capture(workspace, { sessionId, source: 'pre-turn' })).toBeUndefined()
      }
      expect(scans).toHaveBeenCalledTimes(count)
    } finally { scans.mockRestore(); engine.dispose() }
  })

  it('rechecks exclusions on a watcher event even when the captured file tree is unchanged', async () => {
    let changed!: (event: string, filename: string | null) => void
    const { workspace, engine } = await fixture((_root, callback) => { changed = callback; return () => {} })
    try {
      await writeFile(join(workspace, '.gitignore'), '.gitignore\n*.csv\n')
      await writeFile(join(workspace, 'note'), 'untouched')
      const first = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await writeFile(join(workspace, 'added.csv'), 'preserve')
      changed('rename', 'added.csv')
      const second = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      expect(second?.treeHash).toBe(first.treeHash)
      expect(await engine.capture(workspace, { sessionId, source: 'pre-turn' })).toBeUndefined()
      await writeFile(join(workspace, '.gitignore'), '')
      expect((await engine.previewRestore(workspace, second.checkpointId)).files).toEqual([])
    } finally { engine.dispose() }
  })

  it('keeps unproven deletions in older checkpoints without exclusion information', async () => {
    const { workspace, homePath, engine } = await fixture()
    try {
      await writeFile(join(workspace, '.gitignore'), '.gitignore\nprivate.csv\n')
      await writeFile(join(workspace, 'private.csv'), 'before')
      await writeFile(join(workspace, 'note'), 'original')
      const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      const file = await manifestFile(homePath)
      const manifest = JSON.parse(await readFile(file, 'utf8'))
      delete manifest.checkpoints[0].ignoredPaths
      await writeFile(file, JSON.stringify(manifest))
      await writeFile(join(workspace, '.gitignore'), '')
      await writeFile(join(workspace, 'note'), 'after')
      const preview = await engine.previewRestore(workspace, target.checkpointId)
      expect(preview.files.map(item => item.path)).toEqual(['note'])
    } finally { engine.dispose() }
  })

  it('uses a saved empty rule layer to prove a later addition in a legacy checkpoint', async () => {
    const { workspace, homePath, engine } = await fixture()
    try {
      await writeFile(join(workspace, '.gitignore'), '')
      const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      const file = await manifestFile(homePath)
      const manifest = JSON.parse(await readFile(file, 'utf8'))
      delete manifest.checkpoints[0].ignoredPaths
      await writeFile(file, JSON.stringify(manifest))
      await writeFile(join(workspace, 'new.txt'), 'later')
      const preview = await engine.previewRestore(workspace, target.checkpointId)
      expect(preview.files.map(item => item.path)).toEqual(['new.txt'])
      const result = await engine.restore(workspace, { sessionId, checkpointId: target.checkpointId, token: preview.token })
      expect(result.files).toEqual(preview.files)
      await expect(readFile(join(workspace, 'new.txt'))).rejects.toHaveProperty('code', 'ENOENT')
    } finally { engine.dispose() }
  })

  it('stops before changing files when a historical rule blob becomes unreadable after preview', async () => {
    const { workspace, engine } = await fixture()
    try {
      await writeFile(join(workspace, '.gitignore'), '*.csv\n')
      const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await writeFile(join(workspace, '.gitignore'), '')
      await writeFile(join(workspace, 'later.txt'), 'keep on failure')
      const preview = await engine.previewRestore(workspace, target.checkpointId)
      const run = git.runGit
      const failure = vi.spyOn(git, 'runGit').mockImplementation((...args) => {
        if (args[3][0] === 'cat-file') throw new Error('Rule blob unavailable')
        return run(...args)
      })
      try {
        await expect(engine.restore(workspace, { sessionId, checkpointId: target.checkpointId, token: preview.token }))
          .rejects.toThrow('Rule blob unavailable')
      } finally { failure.mockRestore() }
      expect(await readFile(join(workspace, 'later.txt'), 'utf8')).toBe('keep on failure')
      expect(await readFile(join(workspace, '.gitignore'), 'utf8')).toBe('')
      expect(await engine.list(workspace)).toHaveLength(1)
    } finally { engine.dispose() }
  })

  it('invalidates a whole undo preview if an unrelated file appears before confirmation', async () => {
    const { workspace, engine } = await fixture()
    const paths = Array.from({ length: 129 }, (_, i) => join(workspace, i + '.txt'))
    for (const path of paths) await writeFile(path, 'before')
    const saved = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    for (const path of paths) await writeFile(path, 'after')
    const restore = await engine.previewRestore(workspace, saved.checkpointId)
    const { undoCheckpoint } = await engine.restore(workspace, { sessionId, ...restore })
    const undo = await engine.previewRestore(workspace, undoCheckpoint.checkpointId)
    expect(undo.files).toHaveLength(paths.length)
    const later = join(workspace, 'later.txt')
    await writeFile(later, 'keep')
    await expect(engine.restore(workspace, { sessionId, ...undo })).rejects.toThrow(/stale/)
    for (const path of paths) expect(await readFile(path, 'utf8')).toBe('before')
    expect(await readFile(later, 'utf8')).toBe('keep')
    await rm(later)
    const fresh = await engine.previewRestore(workspace, undoCheckpoint.checkpointId)
    await engine.restore(workspace, { sessionId, ...fresh })
    for (const path of paths) expect(await readFile(path, 'utf8')).toBe('after')
  }, 30_000)

  it('restores a selection from turn changes when a deleted file is already absent', async () => {
    const { workspace, engine } = await fixture(null)
    const draft = join(workspace, 'draft.txt')
    const obsolete = join(workspace, 'obsolete.txt')
    await writeFile(draft, 'original draft')
    await writeFile(obsolete, 'old notes')
    const before = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await rm(obsolete)
    await engine.capture(workspace, { sessionId, source: 'post-tool', baseCheckpointId: before.checkpointId })
    await writeFile(draft, 'completed draft')
    const checkpoint = (await engine.capture(workspace, {
      sessionId, source: 'post-turn', baseCheckpointId: before.checkpointId,
    }))!
    const { files } = await engine.diff(workspace, checkpoint.checkpointId, { against: 'parent' })
    const paths = files.map(file => file.path)
    expect(paths).toEqual(['draft.txt', 'obsolete.txt'])

    const unchanged = await engine.previewRestore(workspace, checkpoint.checkpointId, ['obsolete.txt'])
    expect(unchanged.files).toEqual([])
    await writeFile(draft, 'later draft')
    const plan = await engine.previewRestore(workspace, checkpoint.checkpointId, paths)
    expect(plan.files.map(file => file.path)).toEqual(['draft.txt'])
    await engine.restore(workspace, { sessionId, checkpointId: checkpoint.checkpointId, paths, token: plan.token })
    expect(await readFile(draft, 'utf8')).toBe('completed draft')
    expect(existsSync(obsolete)).toBe(false)
    await expect(engine.previewRestore(workspace, checkpoint.checkpointId, ['unrelated.txt'])).rejects.toThrow('not part')
  })

  it('restores an exact selection whose paths exceed the Windows command line limit together', async () => {
    const { workspace, engine } = await fixture()
    const dir = ['a', 'b', 'c'].map(letter => letter.repeat(90)).join('/')
    await mkdir(join(workspace, dir), { recursive: true })
    const paths = Array.from({ length: 128 }, (_, i) => dir + '/' + i + '.txt')
    for (const path of paths) await writeFile(join(workspace, path), 'before')
    const { checkpointId } = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    for (const path of paths) await writeFile(join(workspace, path), 'after')
    await writeFile(join(workspace, 'extra.txt'), 'keep')
    const plan = await engine.previewRestore(workspace, checkpointId, paths)
    expect(plan.files.map(file => file.path)).toEqual(paths.toSorted())
    await engine.restore(workspace, { sessionId, checkpointId, paths, token: plan.token })
    for (const path of paths) expect(await readFile(join(workspace, path), 'utf8')).toBe('before')
    expect(await readFile(join(workspace, 'extra.txt'), 'utf8')).toBe('keep')
  }, 30_000)

  it('fetches several blobs through one isolated cat-file batch before restoring', async () => {
    const { workspace, engine } = await fixture()
    const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt']
    for (const name of files) await writeFile(join(workspace, name), 'before ' + name)
    const checkpoint = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    for (const name of files) await writeFile(join(workspace, name), 'after ' + name)
    const plan = await engine.previewRestore(workspace, checkpoint.checkpointId)
    const run = vi.spyOn(git, 'runGit')
    try {
      await engine.restore(workspace, { sessionId, checkpointId: checkpoint.checkpointId, token: plan.token })
      expect(run.mock.calls.filter(call => call[3][0] === 'cat-file').map(call => call[3])).toEqual([['cat-file', '--batch']])
      for (const name of files) expect(await readFile(join(workspace, name), 'utf8')).toBe('before ' + name)
    } finally { run.mockRestore() }
  })

  it.runIf(process.platform === 'win32')('removes the per-user Git junction and its configuration after a failed operation', async () => {
    const { homePath } = await fixture()
    const deep = join(homePath, 'x'.repeat(135), 'y'.repeat(135), 'repo.git')
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, 'marker'), 'untouched')
    let scratch = ''
    await expect(git.withGitDirectory(deep, async link => {
      scratch = dirname(link)
      expect(dirname(scratch)).toBe(git.windowsCheckpointScratchRoot())
      expect(await realpath(link)).toBe(deep)
      expect(await readFile(join(scratch, 'empty.gitconfig'), 'utf8')).toContain('longpaths = true')
      throw new Error('injected checkpoint failure')
    })).rejects.toThrow('injected checkpoint failure')
    await expect(readdir(scratch)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(deep, 'marker'), 'utf8')).toBe('untouched')
  })

  it('keeps private checkpoint directories out of both capture and restore selection', async () => {
    const { workspace, homePath } = await fixture()
    const scratch = join(workspace, 'local-app-data', 'checkpoint-git')
    await mkdir(join(scratch, 'other-operation'), { recursive: true })
    await writeFile(join(scratch, 'other-operation', 'empty.gitconfig'), 'private')
    await writeFile(join(workspace, 'draft.txt'), 'visible')
    const scan = await collectWorkspace(workspace, [homePath, scratch])
    expect(scan.candidates).toEqual(['draft.txt'])
    expect(scan.isIgnored('local-app-data/checkpoint-git/other-operation/empty.gitconfig')).toBe(true)
    await expect(collectWorkspace(scratch, [homePath, scratch])).rejects.toThrow()
  })

  it.runIf(process.platform === 'win32').each([190, 280])('previews, restores and undoes a checkpoint from a long Windows profile path (bare path >= %i)', async (length) => {
    const { workspace, homePath } = await fixture()
    const repoSuffix = join('checkpoints', '0'.repeat(64), 'repo.git')
    const componentLength = Math.max(1, length - homePath.length - repoSuffix.length - 2)
    const deepHome = join(homePath, 'p'.repeat(componentLength))
    const repoPath = join(deepHome, repoSuffix)
    expect(repoPath.length).toBeGreaterThanOrEqual(length)
    expect(join(repoPath, 'objects', 'aa', 'a'.repeat(62)).length).toBeGreaterThan(260)
    await mkdir(deepHome)
    const engine = fixtureEngine({ homePath: deepHome, gitPath })
    const path = join(workspace, 'draft.txt')
    const paths = ['draft.txt']
    await writeFile(path, 'before\n')
    const before = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await writeFile(path, 'after\n')
    const after = (await engine.capture(workspace, { sessionId, source: 'post-turn', baseCheckpointId: before.checkpointId }))!
    const diff = await engine.diff(workspace, after.checkpointId)
    expect(diff.files).toMatchObject([{ path: 'draft.txt', status: 'modified', insertions: 1, deletions: 1 }])
    const preview = await engine.previewRestore(workspace, before.checkpointId, paths)
    expect(await readFile(path, 'utf8')).toBe('after\n')
    const { undoCheckpoint } = await engine.restore(workspace, { sessionId, checkpointId: before.checkpointId, paths, token: preview.token })
    expect(await readFile(path, 'utf8')).toBe('before\n')
    const undo = await engine.previewRestore(workspace, undoCheckpoint.checkpointId, paths)
    await engine.restore(workspace, { sessionId, checkpointId: undoCheckpoint.checkpointId, paths, token: undo.token })
    expect(await readFile(path, 'utf8')).toBe('after\n')
    expect(await readdir(deepHome)).toEqual(['checkpoints'])
  }, 30_000)

  it('handles a deadline reached after hashing the tree and before committing the checkpoint', async () => {
    const { workspace, engine } = await fixture()
    await writeFile(join(workspace, 'file.txt'), 'snapshot')
    const controller = new AbortController()
    const deadline = new DOMException('Checkpoint timed out', 'TimeoutError')
    const writeTree = git.writeGitTree
    const hook = vi.spyOn(git, 'writeGitTree').mockImplementationOnce(async (...args) => {
      const hash = await writeTree(...args)
      controller.abort(deadline)
      return hash
    })
    try {
      await expect(engine.capture(workspace, { sessionId, source: 'pre-turn' }, controller.signal)).rejects.toBe(deadline)
      expect(await engine.list(workspace, sessionId)).toEqual([])
      expect(await engine.capture(workspace, { sessionId, source: 'pre-turn' })).toBeDefined()
    } finally { hook.mockRestore() }
  })

  it('runs thirty real snapshot/restore cycles and leaves user Git, ignored files and nested repositories intact', async () => {
    const { workspace, root, homePath, engine } = await fixture()
    cleanGit(workspace, ['init', '--initial-branch=main'])
    await writeFile(join(workspace, 'main.txt'), 'committed\n')
    cleanGit(workspace, ['add', 'main.txt'])
    cleanGit(workspace, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'fixture'])
    await writeFile(join(workspace, 'main.txt'), 'editor-only\n')
    await writeFile(join(workspace, '.env'), 'fixture secret')
    await mkdir(join(workspace, 'node_modules'))
    await writeFile(join(workspace, 'node_modules', 'keep.txt'), 'fixture dependency')
    await mkdir(join(workspace, 'nested'))
    cleanGit(join(workspace, 'nested'), ['init'])
    await writeFile(join(workspace, 'nested', 'outside.txt'), 'fixture nested data')
    await writeFile(join(workspace, 'large.dat'), Buffer.alloc(1024 * 1024 + 1, 6))
    await mkdir(join(root, 'hooks'))
    await writeFile(join(root, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 91\n', { mode: 0o755 })
    await writeFile(join(root, 'global.gitconfig'), '[core]\n\thooksPath = hooks\n\tautocrlf = true\n[filter "stop"]\n\trequired = true\n\tclean = false\n')
    await writeFile(join(workspace, '.gitattributes'), '*.txt filter=stop\n')
    await writeFile(join(workspace, '.gitignore'), 'private.log\n')
    await writeFile(join(workspace, 'private.log'), 'fixture ignored data')
    const gitHead = await readFile(join(workspace, '.git', 'HEAD'))
    const gitIndex = await readFile(join(workspace, '.git', 'index'))
    const gitLog = cleanGit(workspace, ['log', '--format=%H'])
    const nestedHead = await readFile(join(workspace, 'nested', '.git', 'HEAD'))
    vi.stubEnv('GIT_DIR', join(workspace, '.git'))
    vi.stubEnv('GIT_WORK_TREE', join(root, 'hooks'))
    vi.stubEnv('GIT_INDEX_FILE', join(workspace, '.git', 'index'))
    vi.stubEnv('GIT_OBJECT_DIRECTORY', join(workspace, '.git', 'objects'))
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'global.gitconfig'))
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'filter.stop.clean')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'false')

    await mkdir(join(workspace, 'data'))
    await Promise.all(Array.from({ length: 1_000 }, (_, i) => writeFile(join(workspace, 'data', `${i}.txt`), `original ${i}\n`)))
    const baseline = await engine.capture(workspace, { sessionId, source: 'pre-turn' })
    expect(baseline?.skippedLargeFiles).toEqual(['large.dat'])
    expect(baseline?.stats.filesChanged).toBe(1003)
    const times: number[] = []
    for (let i = 0; i < 30; i++) {
      const turnId = `turn-${i}`
      const dataFile = join(workspace, 'data', `${i}.txt`)
      const newFile = join(workspace, `added-${i}.txt`)
      await writeFile(dataFile, `updated ${i}\r\n`)
      await writeFile(newFile, `new ${i}\r\n`)
      const before = performance.now()
      const snapshot = await engine.capture(workspace, { sessionId, turnId, source: 'post-turn' })
      times.push(performance.now() - before)
      expect(snapshot?.stats.filesChanged).toBe(2)
      const preview = await engine.previewRestore(workspace, baseline!.checkpointId)
      expect(preview.files.map(file => file.path).sort()).toEqual([`added-${i}.txt`, `data/${i}.txt`])
      const restored = await engine.restore(workspace, { checkpointId: baseline!.checkpointId, sessionId, turnId, token: preview.token })
      expect(restored.undoCheckpoint.source).toBe('pre-restore')
      expect(await readFile(dataFile, 'utf8')).toBe(`original ${i}\n`)
      await expect(readFile(newFile)).rejects.toMatchObject({ code: 'ENOENT' })
    }
    const snapshots = await engine.list(workspace, sessionId)
    const undo = snapshots.find(checkpoint => checkpoint.source === 'pre-restore' && checkpoint.turnId === 'turn-29')!
    const preview = await engine.previewRestore(workspace, undo.checkpointId, ['data/29.txt'])
    await engine.restore(workspace, { checkpointId: undo.checkpointId, sessionId, token: preview.token, paths: ['data/29.txt'] })
    expect(await readFile(join(workspace, 'data', '29.txt'), 'utf8')).toBe('updated 29\r\n')
    await expect(readFile(join(workspace, 'added-29.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(workspace, '.git', 'HEAD'))).toEqual(gitHead)
    expect(await readFile(join(workspace, '.git', 'index'))).toEqual(gitIndex)
    expect(cleanGit(workspace, ['log', '--format=%H'])).toBe(gitLog)
    expect(await readFile(join(workspace, 'main.txt'), 'utf8')).toBe('editor-only\n')
    expect(await readFile(join(workspace, 'nested', '.git', 'HEAD'))).toEqual(nestedHead)
    expect(await readFile(join(workspace, 'nested', 'outside.txt'), 'utf8')).toBe('fixture nested data')
    expect(await readFile(join(workspace, '.env'), 'utf8')).toBe('fixture secret')
    expect(await readFile(join(workspace, 'node_modules', 'keep.txt'), 'utf8')).toBe('fixture dependency')
    expect(await readFile(join(workspace, 'private.log'), 'utf8')).toBe('fixture ignored data')
    await expect(readFile(join(workspace, '.git_disabled'))).rejects.toMatchObject({ code: 'ENOENT' })
    const shadowRepo = join((await manifestFile(homePath)), '..')
    const published = await engine.list(workspace)
    const refs = cleanGit(shadowRepo, ['for-each-ref', '--format=%(refname)']).split('\n')
    expect(refs.filter(name => name.startsWith('refs/dsh/checkpoints/'))).toHaveLength(published.length)
    expect(refs.filter(name => name.startsWith('refs/dsh/sessions/'))).toHaveLength(1)
    expect(cleanGit(shadowRepo, ['reflog', 'list'])).toBe('')
    const p95 = times.toSorted((a, b) => a - b)[Math.ceil(times.length * .95) - 1]!
    console.log(`Shadow Git 1,000-file incremental capture P95 ${p95.toFixed(2)} ms`)
    expect(p95).toBeLessThan(300)
  }, 150_000)

  it('uses an exact file selection and refuses a stale preview or a junction replacing the file parent', async () => {
    const { workspace, root, engine } = await fixture()
    await mkdir(join(workspace, 'src'))
    await writeFile(join(workspace, 'src', '中文.txt'), 'original\r\n')
    const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    expect(await engine.capture(workspace, { sessionId, source: 'post-turn' })).toBeUndefined()
    await writeFile(join(workspace, 'src', '中文.txt'), 'updated\n')
    const checkpoint = (await engine.capture(workspace, { sessionId, turnId: 'turn-1', source: 'post-turn' }))!
    const diff = await engine.diff(workspace, checkpoint.checkpointId, { path: 'src/中文.txt', baseCheckpointId: baseline.checkpointId })
    expect(diff.files).toEqual([{ path: 'src/中文.txt', status: 'modified', insertions: 1, deletions: 1, binary: false }])
    expect(diff.patch).toContain('+updated')
    const preview = await engine.previewRestore(workspace, baseline.checkpointId, ['src/中文.txt'])
    await writeFile(join(workspace, 'src', '中文.txt'), 'external editor\n')
    await expect(engine.restore(workspace, { checkpointId: baseline.checkpointId, sessionId, token: preview.token, paths: ['src/中文.txt'] })).rejects.toThrow()
    expect(await readFile(join(workspace, 'src', '中文.txt'), 'utf8')).toBe('external editor\n')
    await rm(join(workspace, 'src', '中文.txt'))
    await rm(join(workspace, 'src'), { recursive: true })
    const outside = join(root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, '中文.txt'), 'unrelated outside file')
    await symlink(outside, join(workspace, 'src'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(engine.previewRestore(workspace, baseline.checkpointId, ['src/中文.txt'])).rejects.toThrow()
    expect(await readFile(join(outside, '中文.txt'), 'utf8')).toBe('unrelated outside file')
    await expect(engine.previewRestore(workspace, baseline.checkpointId, ['../outside/中文.txt'])).rejects.toThrow()
  }, 30_000)

  it('takes over a manifest lock after its actual owner process has been killed', async () => {
    const { workspace, homePath, engine } = await fixture()
    await writeFile(join(workspace, 'sample.txt'), 'before\n')
    const original = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    const lock = (await manifestFile(homePath)) + '.lock'
    const child = spawn(process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1], process.pid + "\\n", {flag: "wx"}); console.log("locked"); setInterval(() => {}, 1000)', lock], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exit = once(child, 'exit')
    try {
      expect(String((await once(child.stdout, 'data'))[0])).toContain('locked')
    } finally {
      child.kill('SIGKILL')
      await exit
    }
    await writeFile(join(workspace, 'sample.txt'), 'after\n')
    const recovered = await engine.capture(workspace, { sessionId, source: 'post-turn' })
    expect(recovered?.parentHash).toBe(original.commitHash)
    expect(JSON.parse(await readFile(await manifestFile(homePath), 'utf8')).checkpoints).toHaveLength(2)
    await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 20_000)

  it('honors anchored, ordered and nested Git ignore rules before staging any bytes', async () => {
    const { workspace, homePath, engine } = await fixture()
    await mkdir(join(workspace, 'nested'))
    await mkdir(join(workspace, 'hidden'))
    await writeFile(join(workspace, '.gitignore'), [
      '# ordinary comment', '\\#secret.txt', '/root-only.txt', '*.log', 'hidden/', '!hidden/pinned.txt', '',
    ].join('\n'))
    await writeFile(join(workspace, 'nested', '.gitignore'), '!saved.log\n/anchored.txt\n')
    for (const file of ['#secret.txt', 'root-only.txt', 'plain.log', 'hidden/pinned.txt', 'nested/anchored.txt', 'nested/ignored.log']) {
      await writeFile(join(workspace, ...file.split('/')), 'ignored fixture bytes\n')
    }
    for (const file of ['visible.txt', 'nested/root-only.txt', 'nested/saved.log']) {
      await writeFile(join(workspace, ...file.split('/')), 'tracked fixture bytes\n')
    }
    const checkpoint = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    const files = (await engine.diff(workspace, checkpoint.checkpointId)).files.map(file => file.path).sort()
    expect(files).toEqual(['.gitignore', 'nested/.gitignore', 'nested/root-only.txt', 'nested/saved.log', 'visible.txt'])
    const repo = join((await manifestFile(homePath)), '..')
    expect(cleanGit(repo, ['rev-parse', '--show-object-format'])).toBe('sha256')
    expect(cleanGit(repo, ['fsck', '--no-reflogs', '--no-dangling'])).toBe('')
    await writeFile(join(workspace, '.gitignore'), 'visible.txt\n')
    await rm(join(workspace, 'visible.txt'))
    await expect(engine.previewRestore(workspace, checkpoint.checkpointId, ['visible.txt'])).rejects.toThrow('excluded path')
  }, 30_000)

  it('records the final empty tree when a turn creates and then removes its only file', async () => {
    const { workspace, engine } = await fixture(null)
    const origin = { sessionId, turnId: 'empty-again' }
    const baseline = (await engine.capture(workspace, { ...origin, source: 'pre-turn' }))!
    const turn = { ...origin, baseCheckpointId: baseline.checkpointId }
    const path = join(workspace, 'draft.txt')
    await writeFile(path, 'temporary draft')
    const intermediate = (await engine.capture(workspace, { ...turn, source: 'post-tool' }))!
    await rm(path)
    await engine.capture(workspace, { ...turn, source: 'post-tool' })
    await engine.capture(workspace, { ...turn, source: 'post-turn' })
    const [final] = await engine.list(workspace, sessionId)
    expect(final).toMatchObject({ source: 'post-turn', treeHash: baseline.treeHash, stats: { filesChanged: 0 } })
    expect((await engine.previewRestore(workspace, final!.checkpointId)).files).toEqual([])
    expect((await engine.previewRestore(workspace, intermediate.checkpointId)).files).toMatchObject([
      { path: 'draft.txt', status: 'added' },
    ])
  })

  it('finalizes the last write as a completed turn and reports aggregate edits against the first baseline', async () => {
    const { workspace, engine } = await fixture()
    await writeFile(join(workspace, 'one.txt'), 'one\n')
    await writeFile(join(workspace, 'two.txt'), 'two\n')
    const turnId = 'turn-with-two-writes'
    const baseline = (await engine.capture(workspace, { sessionId, turnId, source: 'pre-turn' }))!
    const baseCheckpointId = baseline.checkpointId
    await writeFile(join(workspace, 'one.txt'), 'first\n')
    await engine.capture(workspace, { sessionId, turnId, source: 'post-tool', baseCheckpointId })
    await writeFile(join(workspace, 'two.txt'), 'second\n')
    const last = (await engine.capture(workspace, { sessionId, turnId, source: 'post-tool', baseCheckpointId }))!
    const completed = await engine.capture(workspace, { sessionId, turnId, source: 'post-turn', baseCheckpointId })
    expect(completed?.checkpointId).toBe(last.checkpointId)
    expect(completed?.source).toBe('post-turn')
    expect(completed?.stats).toEqual({ filesChanged: 2, insertions: 2, deletions: 2 })
    const diff = await engine.diff(workspace, completed!.checkpointId, { summariesOnly: true })
    expect(diff.files.map(file => file.path).sort()).toEqual(['one.txt', 'two.txt'])
    expect(diff.patch).toBe('')
    expect(await engine.list(workspace, sessionId)).toHaveLength(3)
  }, 30_000)

  it('rolls back workspace changes when publishing the completed restore checkpoint fails', async () => {
    const { workspace, engine } = await fixture()
    const file = join(workspace, 'notes.txt'), extra = join(workspace, 'extra.txt')
    try {
      await writeFile(file, 'old notes')
      const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
      await writeFile(file, 'current notes')
      await writeFile(extra, 'current extra')
      const preview = await engine.previewRestore(workspace, baseline.checkpointId)
      const run = git.runGit
      const failure = vi.spyOn(git, 'runGit').mockImplementation((...args) => {
        if (args[3][0] === 'fast-import' && String(args[4]?.input).includes('"source":"restore"')) {
          throw new Error('Cannot publish restore checkpoint')
        }
        return run(...args)
      })
      try {
        await expect(engine.restore(workspace, { sessionId, checkpointId: baseline.checkpointId, token: preview.token }))
          .rejects.toThrow('Cannot publish restore checkpoint')
      } finally { failure.mockRestore() }
      expect(await readFile(file, 'utf8')).toBe('current notes')
      expect(await readFile(extra, 'utf8')).toBe('current extra')
      expect((await engine.list(workspace))[0]?.source).toBe('pre-restore')
      const retry = await engine.previewRestore(workspace, baseline.checkpointId)
      await engine.restore(workspace, { sessionId, checkpointId: baseline.checkpointId, token: retry.token })
      expect(await readFile(file, 'utf8')).toBe('old notes')
    } finally { engine.dispose() }
  })

  it.each(['added', 'modified', 'deleted'])('compensates the %s file when its first post-write stat fails', async status => {
    const { workspace, engine } = await fixture(null)
    const file = join(workspace, 'draft.txt')
    if (status !== 'deleted') await writeFile(file, 'saved')
    const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    if (status === 'added') await rm(file)
    else await writeFile(file, 'working')
    const preview = await engine.previewRestore(workspace, target.checkpointId)
    const info = workspaceFiles.fileInfo
    let failed = false
    const stat = vi.spyOn(workspaceFiles, 'fileInfo').mockImplementation(async path => {
      if (!failed && path === file && (status === 'deleted' ? !existsSync(file)
        : existsSync(file) && readFileSync(file, 'utf8') === 'saved')) {
        failed = true
        throw new Error('Post-write stat unavailable')
      }
      return info(path)
    })
    try {
      await expect(engine.restore(workspace, { sessionId, ...preview })).rejects.toThrow('Post-write stat unavailable')
      if (status === 'added') expect(existsSync(file)).toBe(false)
      else expect(await readFile(file, 'utf8')).toBe('working')
      expect((await engine.list(workspace, sessionId))[0]?.source).toBe('pre-restore')
    } finally { stat.mockRestore() }
  })

  it('preserves a concurrent save when the post-write fingerprint is unavailable', async () => {
    const { workspace, engine } = await fixture(null)
    const file = join(workspace, 'draft.txt')
    await writeFile(file, 'saved')
    const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await writeFile(file, 'working')
    const preview = await engine.previewRestore(workspace, target.checkpointId)
    const info = workspaceFiles.fileInfo
    const stat = vi.spyOn(workspaceFiles, 'fileInfo').mockImplementation(async path => {
      if (path === file && readFileSync(file, 'utf8') === 'saved') {
        await writeFile(file, 'edits')
        throw new Error('Post-write stat unavailable')
      }
      return info(path)
    })
    try {
      await expect(engine.restore(workspace, { sessionId, ...preview })).rejects.toThrow('saved pre-restore checkpoint')
      expect(await readFile(file, 'utf8')).toBe('edits')
      expect((await engine.list(workspace, sessionId))[0]?.source).toBe('pre-restore')
    } finally { stat.mockRestore() }
  })

  it.each(['modified', 'added', 'deleted'])('preserves an editor save before the rollback fingerprint of a %s path', async status => {
    const { workspace, homePath, engine } = await fixture()
    const file = join(workspace, 'edited.txt'), sibling = join(workspace, 'other.txt')
    const latest = 'new editor text' // Same length as the intended write.
    if (status !== 'deleted') await writeFile(file, 'checkpoint text')
    await writeFile(sibling, 'checkpoint sibling')
    const target = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    if (status === 'added') await rm(file)
    else await writeFile(file, 'before restore')
    await writeFile(sibling, 'before sibling')
    const preview = await engine.previewRestore(workspace, target.checkpointId)
    const info = workspaceFiles.fileInfo
    let editorSaved = false
    const edit = vi.spyOn(workspaceFiles, 'fileInfo').mockImplementation(async path => {
      if (!editorSaved && path === file && (status === 'deleted'
        ? !existsSync(file)
        : existsSync(file) && readFileSync(file, 'utf8') === 'checkpoint text')) {
        editorSaved = true
        await writeFile(file, latest)
      }
      return info(path)
    })
    const run = git.runGit
    const fail = vi.spyOn(git, 'runGit').mockImplementation((...args) => {
      if (args[3][0] === 'fast-import' && String(args[4]?.input).includes('"source":"restore"')) throw Error('publication failed')
      return run(...args)
    })
    try {
      const error = await engine.restore(workspace, { sessionId, checkpointId: target.checkpointId, token: preview.token })
        .then(() => undefined, (error: unknown) => error)
      expect(editorSaved).toBe(true)
      expect(await readFile(file, 'utf8')).toBe(latest)
      expect(await readFile(sibling, 'utf8')).toBe('before sibling')
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('saved pre-restore checkpoint')
    } finally { edit.mockRestore(); fail.mockRestore(); engine.dispose() }
    const reopened = fixtureEngine({ homePath, gitPath })
    expect((await reopened.list(workspace))[0]?.source).toBe('pre-restore')
  }, 30_000)

  it('does not report success when an editor changes a restored file before the last replacement', async () => {
    const { workspace, engine } = await fixture()
    const first = join(workspace, 'first.txt')
    const second = join(workspace, 'second.txt')
    await writeFile(first, 'old first')
    await writeFile(second, 'old second')
    const { checkpointId } = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await writeFile(first, 'current first')
    await writeFile(second, 'current second')
    const { token } = await engine.previewRestore(workspace, checkpointId)
    await expect(engine.restore(workspace, { checkpointId, sessionId, token,
      beforeApply() {
        if (readFileSync(first, 'utf8') === 'old first') writeFileSync(first, 'concurrent edit')
      },
    })).rejects.toThrow('saved pre-restore checkpoint')
    expect(await readFile(first, 'utf8')).toBe('concurrent edit')
    expect(await readFile(second, 'utf8')).toBe('current second')
    expect((await engine.list(workspace, sessionId))[0]?.source).toBe('pre-restore')
  }, 30_000)

  it('preserves the durable undo checkpoint if authorization is revoked mid-restore', async () => {
    const { workspace, engine } = await fixture()
    const first = join(workspace, 'first.txt')
    const second = join(workspace, 'second.txt')
    await writeFile(first, 'old first\n')
    await writeFile(second, 'old second\n')
    const baseline = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await writeFile(first, 'current first\n')
    await writeFile(second, 'current second\n')
    const initial = await engine.previewRestore(workspace, baseline.checkpointId)
    await expect(engine.restore(workspace, { checkpointId: baseline.checkpointId, sessionId, token: initial.token,
      beforeApply() {
        if (readFileSync(first, 'utf8') === 'old first\n') throw new Error('Authorization revoked')
      },
    })).rejects.toThrow('saved pre-restore checkpoint')
    expect(await readFile(first, 'utf8')).toBe('old first\n')
    expect(await readFile(second, 'utf8')).toBe('current second\n')
    const [undo] = await engine.list(workspace, sessionId)
    expect(undo?.source).toBe('pre-restore')
    const fresh = await engine.previewRestore(workspace, undo!.checkpointId)
    await engine.restore(workspace, { checkpointId: undo!.checkpointId, sessionId, token: fresh.token })
    expect(await readFile(first, 'utf8')).toBe('current first\n')
    expect(await readFile(second, 'utf8')).toBe('current second\n')
  }, 30_000)

  it('collects aged private references after a quiet interval and keeps the oldest visible diff readable', async () => {
    const { workspace, homePath } = await fixture()
    const engine = fixtureEngine({ homePath, gitPath, retention: { maxItems: 3 } })
    for (let turn = 0; turn < 5; turn++) {
      await writeFile(join(workspace, 'prune.txt'), `turn ${turn}\n`)
      await engine.capture(workspace, { sessionId, turnId: String(turn), source: 'post-turn' })
    }
    await expect.poll(async () => (await engine.list(workspace, sessionId)).map(entry => entry.turnId), { timeout: 20_000 })
      .toEqual(['4', '3', '2'])
    const oldest = (await engine.list(workspace, sessionId)).at(-1)!
    expect((await engine.diff(workspace, oldest.checkpointId)).patch).toContain('turn 1')
    expect((await engine.diff(workspace, oldest.checkpointId)).patch).toContain('turn 2')
    const shadowRepo = join((await manifestFile(homePath)), '..')
    const refs = cleanGit(shadowRepo, ['for-each-ref', '--format=%(refname)']).split('\n')
    expect(refs.filter(name => name.startsWith('refs/dsh/checkpoints/'))).toHaveLength(4)
  }, 30_000)

  it('enforces disk quota across small idle-separated writes while preserving the latest state and undo', async () => {
    const { workspace, homePath } = await fixture()
    const maxBytes = 96 * 1024
    const engine = fixtureEngine({ homePath, gitPath, maxFileBytes: 8 * 1024, retention: { maxBytes, idleMs: 45 } })
    const path = join(workspace, 'data.bin')
    const smallWrite = () => writeFile(path, randomBytes(7_800))
    await smallWrite()
    const original = (await engine.capture(workspace, { sessionId, source: 'pre-turn' }))!
    await smallWrite()
    const plan = await engine.previewRestore(workspace, original.checkpointId)
    const { undoCheckpoint } = await engine.restore(workspace, { checkpointId: original.checkpointId, sessionId, token: plan.token })
    let latest: Awaited<ReturnType<ShadowGit['capture']>>
    for (let turn = 0; turn < 18; turn++) {
      await smallWrite()
      latest = await engine.capture(workspace, { sessionId, turnId: String(turn), source: 'post-turn' })
      // Every individual write is less than one tenth of the quota, and each
      // cleanup runs in a distinct quiet interval before the next capture.
      await delay(180)
      await engine.list(workspace)
    }
    const history = await engine.list(workspace)
    expect(history[0]?.checkpointId).toBe(latest?.checkpointId)
    expect(history.some(entry => entry.checkpointId === undoCheckpoint.checkpointId)).toBe(true)
    expect(history.length).toBeLessThan(20)
    const shadowRepo = join((await manifestFile(homePath)), '..')
    const counts = cleanGit(shadowRepo, ['count-objects', '-v'])
    const allocated = [...counts.matchAll(/^size(?:-pack)?: (\d+)$/gmu)].reduce((sum, match) => sum + Number(match[1]) * 1024, 0)
    expect(allocated).toBeLessThanOrEqual(maxBytes)
  }, 60_000)
})
