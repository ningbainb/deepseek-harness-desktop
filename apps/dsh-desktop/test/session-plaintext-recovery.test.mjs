import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { installSessionPersistenceRecovery } from '../../../packages/dsh-desktop-compat/lib/session-recovery.js'

const desktopRequire = createRequire(new URL('../package.json', import.meta.url))
const runtimeRequire = createRequire(desktopRequire.resolve('@deepseek-ai/dsh-base/package.json'))
const { Context } = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/cordis')))
const backend = await import(pathToFileURL(runtimeRequire.resolve('@deepseek-ai/dsh-session-persistence-jsonl')))

test('the installed Runtime lists and reopens a historical plaintext session with a Zstd suffix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plaintext-history-'))
  const ctx = new Context()
  let recovery
  try {
    const cwd = join(root, 'workspace')
    await mkdir(cwd)
    await ctx.plugin(backend, { root: join(root, 'sessions'), compression: 'zstd' })
    const persistence = ctx.sessionPersistence
    const header = { type: 'session', version: 0, id: 'fixture-plaintext', createdAt: 1, cwd, delegationDepth: 0, agentPreset: 'standard' }
    const event = { type: 'permission/preset', seq: 0, time: 1, data: { preset: 'standard' } }
    const source = [header, event].map(value => JSON.stringify(value)).join('\n') + '\n'
    const path = join(dirname(persistence.locate(header).path), 'session.jsonl.zstd')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, source, { flag: 'wx' })
    recovery = installSessionPersistenceRecovery(persistence)
    const results = await Promise.all(Array.from({ length: 6 }, () => persistence.list()))
    for (const list of results) assert.deepEqual(list.map(entry => entry.header.id), [header.id])
    assert.equal(recovery.getRecoveredCount(), 1)
    assert.equal(recovery.getSkippedCount(), 0)
    assert.equal(await readFile(path + '.desktop-plaintext-backup-v3.4.0', 'utf8'), source)
    const handle = await persistence.open(header.id, 'read', { signal: AbortSignal.timeout(15000) })
    try {
      const { events } = await handle.read()
      assert.deepEqual(events.map(({ type, data }) => ({ type, data })), [{ type: event.type, data: event.data }])
    } finally { await handle.close() }
  } finally {
    recovery?.restore()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
