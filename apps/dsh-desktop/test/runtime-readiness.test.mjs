import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as readiness from '../src/runtime-readiness.mjs'

const { captureRelocationSessionCatalog, finalizeRuntimeReadiness, verifyRelocatedSessionCatalog } = readiness

test('readiness waits for official startup listeners and queued initial HMR work before announcement', async () => {
  const events = []
  let release
  const initialReload = new Promise(resolve => { release = resolve })
  const hmr = {
    async runExclusive(operation) {
      assert.equal(this, hmr)
      events.push('barrier')
      await initialReload
      await operation()
      events.push('settled')
    },
  }
  const pending = finalizeRuntimeReadiness({
    commit() { events.push('commit') }, hmr,
    announce() { events.push('ready') },
  })
  await Promise.resolve()
  assert.deepEqual(events, ['commit', 'barrier'])
  release()
  assert.equal(await pending, true)
  assert.deepEqual(events, ['commit', 'barrier', 'settled', 'ready'])
})

test('legacy runtimes without the serialized HMR API still commit before announcement', async () => {
  for (const hmr of [undefined, {}, { registerConfig() {} }]) {
    const events = []
    assert.equal(await finalizeRuntimeReadiness({ hmr,
      commit() { events.push('commit') }, announce() { events.push('ready') },
    }), true)
    assert.deepEqual(events, ['commit', 'ready'])
  }
})

test('shutdown cancelling a pending official HMR barrier cannot become a startup failure', async () => {
  let stopping = false
  let rejectBarrier
  const barrier = new Promise((_, reject) => { rejectBarrier = reject })
  const pending = finalizeRuntimeReadiness({
    commit() {}, hmr: { runExclusive() { return barrier } },
    isStopping: () => stopping,
    announce() { assert.fail('a stopping runtime must not announce readiness') },
  })
  stopping = true
  rejectBarrier(new Error('HMR is disposed'))
  assert.equal(await pending, false)
})

for (const phase of ['commit', 'barrier', 'announce']) {
  test(`a failed ${phase} cannot become successful runtime readiness`, async () => {
    const failure = new Error(`failed ${phase}`)
    const events = []
    const step = name => { events.push(name); if (phase === name) throw failure }
    await assert.rejects(finalizeRuntimeReadiness({
      commit() { step('commit') },
      hmr: { async runExclusive(operation) { step('barrier'); await operation() } },
      announce() { step('announce') },
    }), error => error === failure)
    assert.deepEqual(events, ['commit', 'barrier', 'announce'].slice(0, ['commit', 'barrier', 'announce'].indexOf(phase) + 1))
  })
}

for (const phase of ['before-commit', 'commit', 'barrier']) {
  test(`shutdown during ${phase} cannot publish a ready carrier`, async () => {
    let stopping = phase === 'before-commit'
    let announcements = 0
    assert.equal(await finalizeRuntimeReadiness({
      isStopping: () => stopping,
      commit() { if (phase === 'commit') stopping = true },
      hmr: { async runExclusive(operation) { if (phase === 'barrier') stopping = true; await operation() } },
      announce() { announcements++ },
    }), false)
    assert.equal(announcements, 0)
  })
}

test('launcher publishes both pipe and diagnostic readiness only through the completion barrier', async () => {
  const source = await readFile(new URL('../src/runtime-launcher.mjs', import.meta.url), 'utf8')
  const guarded = source.slice(source.indexOf('await finalizeRuntimeReadiness('))
  assert.match(guarded, /commit: \(\) => \{\s*ready\.commit\(\)\s*markStartup\('sdk-startup'\)\s*\}/u)
  assert.match(guarded, /hmr: ctx\.get\('hmr'\)/u)
  assert.match(guarded, /isStopping: \(\) => shuttingDown/u)
  assert.match(guarded, /if \(pipeIdentity === undefined\) process\.stdout\.write\(`\$\{RUNTIME_HTTP_READY_LINE\}\\n`\)/u)
  assert.match(guarded, /announce: \(\) => \{\s*markStartup\('hmr-settled'\)\s*if \(pipeIdentity !== undefined\) process\.stdout\.write\(`\$\{RUNTIME_PIPE_READY_LINE\}\\n`\)\r?\n\s*markStartup\('ready'\)/u)
  assert.equal(source.split('ready.commit()').length, 2)
  assert.equal(source.split("markStartup('ready')").length, 2)
})

test('relocation checks routed session metadata while portable JSONL needs one header listing', async () => {
  const calls = []
  const { signal } = new AbortController()
  const portable = { header: { id: 'portable' }, location: { kind: 'jsonl' } }
  const routed = { header: { id: 'routed' } }
  const persistence = {
    async list(options) { calls.push(['list', options]); return [portable, routed] },
    async stat(id, options) { calls.push(['stat', id, options]); return routed },
    async open() { assert.fail('relocation verification must not import or decode event bodies') },
  }
  assert.equal(await verifyRelocatedSessionCatalog(persistence, { signal }), 2)
  assert.deepEqual(calls, [['list', { signal }], ['stat', 'routed', { signal }]])
})

test('a listed session with an invalid SQLite route cannot satisfy relocation readiness', async () => {
  const persistence = {
    async list() { return [{ header: { id: 'sensitive-id' } }] },
    async stat() {
      throw Object.assign(new Error('absolute path for sensitive-id'), { code: 'SESSION_STORAGE_IDENTITY' })
    },
  }
  await assert.rejects(verifyRelocatedSessionCatalog(persistence), error => {
    assert.match(error.message, /SESSION_STORAGE_IDENTITY/u)
    assert.doesNotMatch(error.message, /sensitive-id|absolute path/u)
    return true
  })
})

test('relocation refuses absent, duplicate or mismatched stored sessions', async () => {
  const one = { header: { id: 'stored' } }
  const wrong = { header: { id: 'different' } }
  for (const persistence of [
    undefined,
    { list: async () => [one, one], stat: async () => one },
    { list: async () => [one], stat: async () => undefined },
    { list: async () => [one], stat: async () => wrong },
  ]) {
    await assert.rejects(verifyRelocatedSessionCatalog(persistence), /relocated session storage verification failed/iu)
  }
})

test('relocation reconciles exact source identities while allowing newly durable sessions', async () => {
  const from = ['source-alpha', 'source-beta']
  const catalog = ids => ids.map(id => ({ header: { id }, location: { kind: 'jsonl' } }))
  const calls = []
  const source = {
    async flush() { calls.push('flush') },
    async list() { calls.push('list'); return catalog(from) },
    async stat() { assert.fail('portable sessions use verified headers') },
  }
  const expectedCatalog = await captureRelocationSessionCatalog(source)
  assert.deepEqual(calls, ['flush', 'list'])
  assert.deepEqual(expectedCatalog.keys.map(key => key.length), [64, 64])
  assert.doesNotMatch(JSON.stringify(expectedCatalog), /source-(?:alpha|beta)/u)

  const target = { ...source, list: async () => catalog(['source-alpha', 'target-gamma']) }
  await assert.rejects(verifyRelocatedSessionCatalog(target, { expectedCatalog }), error => {
    assert.match(error.message, /DESKTOP_SESSION_CATALOG_MISMATCH/u)
    assert.doesNotMatch(error.message, /source-beta|target-gamma/u)
    return true
  })
  target.list = async () => catalog(['target-gamma', 'source-beta', 'source-alpha'])
  assert.equal(await verifyRelocatedSessionCatalog(target, { expectedCatalog }), 3)
})

test('a rejected relocation exits after Runtime cleanup even when a plugin leaves a live handle', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'dsh-relocation-startup-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profiles', 'desktop')
  const probe = join(home, 'catalog-probe.mjs')
  const journalPath = join(home, 'desktop-data-migration.json')
  const expectedCatalog = await captureRelocationSessionCatalog({
    flush: async () => {},
    list: async () => [{ header: { id: 'original-session' } }],
  })
  await mkdir(profile, { recursive: true })
  await Promise.all([
    writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'relocation-startup-fixture', private: true })),
    writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
      { insert: [{ id: 'catalog-probe', name: pathToFileURL(probe).href }] },
    ])),
    writeFile(probe, `
      import { writeFile } from 'node:fs/promises'
      export function apply(ctx) {
        ctx.provide('sessionPersistence', { list: async () => [], stat: async () => undefined })
        setInterval(() => {}, 60_000)
        ctx.effect(() => () => writeFile(new URL('cleanup', import.meta.url), 'completed'))
      }
    `),
    writeFile(journalPath, JSON.stringify({ id: 'move', phase: 'booting', target: home, sourceCatalog: expectedCatalog })),
  ])

  const launcher = fileURLToPath(new URL('../src/runtime-launcher.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [launcher, '--profile', 'desktop'], {
    cwd: home,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|WINDIR|SYSTEMROOT)$/iu.test(key))),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, DSH_HOME: home,
      DSH_AGENTS_HOME: join(home, 'agents'), TEMP: home, TMP: home, TMPDIR: home,
      DSH_TELEMETRY_DISABLED: '1',
      [readiness.RUNTIME_RELOCATION_VERIFY_ENV]: JSON.stringify({
        migrationId: 'move', journalPath, catalogDigest: readiness.relocationSessionCatalogDigest(expectedCatalog),
      }),
    },
    encoding: 'utf8', timeout: 15_000, windowsHide: true,
  })
  assert.match(result.stderr, /Relocated session storage verification failed \(DESKTOP_SESSION_CATALOG_MISMATCH\)/u)
  assert.equal(await readFile(join(home, 'cleanup'), 'utf8'), 'completed')
  assert.ifError(result.error)
  assert.equal(result.status, 1)
})
