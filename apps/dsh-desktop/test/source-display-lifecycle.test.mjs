import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import threads from 'node:worker_threads'
import { createSourceDisplayLookup, desktopDisplayStamp, DISPLAY_READ } from '../src/runtime-community-display.mjs'
import { bindDesktopDisplayMetadata } from '../src/runtime-community-index.mjs'

function controlledWorkers(t) {
  const workers = []
  const original = threads.Worker
  threads.Worker = class extends EventEmitter {
    constructor(_url, { workerData, env }) {
      super()
      this.entries = workerData.entries
      this.readState = workerData.readState
      this.env = env
      workers.push(this)
    }
    async terminate() { this.stopped = true }
  }
  syncBuiltinESMExports()
  t.after(() => { threads.Worker = original; syncBuiltinESMExports() })
  return workers
}

function sourceTree(root) {
  const modules = join(root, 'apps', 'dsh-desktop', 'node_modules')
  const entries = ['first', 'second'].map(id => {
    const name = '@deepseek-ai/dsh-' + id
    const packageDir = join(root, 'node_modules', '.pnpm', name.replace('/', '+') + '@1', 'node_modules', name)
    return { name, packageDir, scope: 'installation' }
  })
  return { modules, entries }
}

test('RC2 Host inventory starts the display worker and always reads fresh entry state', async t => {
  const workers = controlledWorkers(t)
  const { modules, entries } = sourceTree(tmpdir())
  const service = { resolution: { entries }, packageOf() {}, metaOf() {} }
  const binding = bindDesktopDisplayMetadata(service, () => 'active', Date.now, modules)
  let reads = 0
  const inventory = { async list() { return ++reads } }
  const detach = binding.attach(inventory, 'list')
  t.after(() => { detach(); binding.dispose() })
  const first = inventory.list()
  assert.equal(workers.length, 1)
  assert.equal(reads, 0)
  workers[0].emit('message', { records: {}, roots: {}, complete: true })
  assert.equal(await first, 1)
  assert.equal(await inventory.list(), 2)
  assert.equal(workers.length, 1)
})

test('a pending listing joins a replacement resolution and stops before invoking a disposed service', async t => {
  const workers = controlledWorkers(t)
  const { modules, entries } = sourceTree(tmpdir())
  const service = { resolution: { entries }, packageOf() {}, metaOf() {} }
  const binding = bindDesktopDisplayMetadata(service, () => 'active', Date.now, modules)
  t.after(() => binding.dispose())
  const calls = []
  const list = () => binding.read(() => { calls.push(service.resolution); return service.resolution })
  const first = list()
  const next = service.resolution = { entries: entries.slice(1) }
  const second = list()
  const complete = { records: {}, roots: {}, complete: true }
  workers[0].emit('message', complete)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(workers[0].stopped, true)
  assert.equal(workers.length, 2)
  assert.equal(calls.length, 0, 'no synchronous SDK fallback while the new worker is preparing')
  workers[1].emit('message', complete)
  assert.deepEqual(await Promise.all([first, second]), [next, next])
  service.resolution = { entries }
  const pending = list()
  binding.dispose()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(workers[2].stopped, true)
  assert.equal(calls.length, 2)
})

test('shutdown releases listings but waits for a native SDK metadata read to leave the worker', async t => {
  const workers = controlledWorkers(t)
  const { modules, entries } = sourceTree(tmpdir())
  const service = { resolution: { entries }, packageOf() {}, metaOf() {} }
  const binding = bindDesktopDisplayMetadata(service, () => 'active', Date.now, modules)
  const listing = binding.read(() => assert.fail('disposed metadata must not reach the SDK'))
  const [worker] = workers
  assert.ok(worker.readState?.buffer instanceof SharedArrayBuffer)
  Atomics.store(worker.readState, 0, DISPLAY_READ.reading)
  let finished = false
  const stopped = Promise.resolve(binding.dispose()).then(() => { finished = true })
  await assert.rejects(listing, { name: 'AbortError' })
  assert.equal(Atomics.load(worker.readState, 0), DISPLAY_READ.cancelled)
  assert.ok(!worker.stopped, 'a worker in native code must not receive terminate()')
  assert.equal(finished, false)
  worker.emit('exit', 0)
  await stopped
  assert.equal(finished, true)
})

test('a timeout retry reads only missing packages and retains earlier batches through a second interruption', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dsh-display-partial-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { modules, entries } = sourceTree(root)
  const [{ name, packageDir: dir }, missing] = entries
  const manifestPath = join(dir, 'package.json')
  const manifest = { name, version: '1', exports: { './package.json': './package.json' } }
  await mkdir(dir, { recursive: true })
  await writeFile(manifestPath, JSON.stringify(manifest))
  const resources = [desktopDisplayStamp(dir, 'package.json')]
  const workers = controlledWorkers(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  const source = createSourceDisplayLookup({ packageOf: () => ({ name, dir, manifest, manifestPath, version: '1' }) }, modules)
  t.after(() => source.dispose())
  const resolution = { entries }
  const title = () => source.lookup(name, 'file:///root', resolution)?.title
  const initial = source.prepare(resolution)
  t.mock.timers.tick(4_000)
  workers[0].emit('message', {
    records: { [name]: { version: '1', resources, meta: { title: 'First' } } },
    roots: { [name]: dir }, complete: false,
  })
  t.mock.timers.tick(4_000)
  assert.ok(!workers[0].stopped, 'a completed batch resets the idle timeout')
  t.mock.timers.tick(1_001)
  await initial
  assert.equal(title(), 'First')
  assert.equal(source.prepare(resolution), initial)
  t.mock.timers.tick(60_001)
  const retry = source.prepare(resolution)
  assert.deepEqual(workers[1].entries, [[missing.name, missing.packageDir]])
  assert.equal(title(), 'First')
  workers[1].emit('error', new Error('disk unavailable'))
  await retry
  assert.equal(title(), 'First')
  t.mock.timers.tick(60_001)
  assert.equal(source.prepare(resolution), retry, 'the retry budget is still bounded')
  assert.equal(workers.length, 2)
  const replacement = source.prepare({ entries })
  assert.equal(title(), undefined)
  assert.equal(workers[2].entries.length, 2)
  source.dispose()
  await replacement
})

test('display worker forwards allowlisted OS temp/cache vars without leaking secrets', async t => {
  const workers = controlledWorkers(t)
  // Resolve the fixture before replacing TEMP and TMP. On Linux without
  // TMPDIR, tmpdir() would otherwise return a relative Windows path.
  const { modules, entries } = sourceTree(tmpdir())
  const saved = {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    SystemRoot: process.env.SystemRoot,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.LOCALAPPDATA = 'C:\\Users\\test\\AppData\\Local'
  process.env.TEMP = 'C:\\Users\\test\\Temp'
  process.env.TMP = 'C:\\Users\\test\\Temp'
  process.env.SystemRoot = 'C:\\Windows'
  process.env.DEEPSEEK_API_KEY = 'sk-should-not-leak'
  const source = createSourceDisplayLookup({ packageOf: () => undefined }, modules)
  t.after(() => source.dispose())
  const pending = source.prepare({ entries })
  assert.equal(workers.length, 1)
  assert.equal(workers[0].env.LOCALAPPDATA, 'C:\\Users\\test\\AppData\\Local')
  assert.equal(workers[0].env.TEMP, 'C:\\Users\\test\\Temp')
  assert.equal(workers[0].env.TMP, 'C:\\Users\\test\\Temp')
  assert.equal(workers[0].env.SystemRoot, 'C:\\Windows')
  assert.equal(Object.hasOwn(workers[0].env, 'DEEPSEEK_API_KEY'), false)
  workers[0].emit('message', { records: {}, roots: {}, complete: true })
  await pending
})
