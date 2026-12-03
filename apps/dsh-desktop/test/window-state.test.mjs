import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { attachWindowStatePersistence, loadWindowState, loadWindowStateForRestore, normalizeWindowState } from '../src/window-state.mjs'

const displays = [
  { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, workArea: { x: 1920, y: 0, width: 1280, height: 984 } },
]

test('window state preserves visible geometry and clamps size', () => {
  assert.deepEqual(
    normalizeWindowState({ x: 2000, y: 30, width: 300, height: 200, maximized: true }, displays),
    { x: 2000, y: 30, width: 720, height: 540, maximized: true },
  )
})

test('restores a saved window on the display holding most of its area regardless of enumeration order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-two-displays-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'window-state.json')
  const saved = { x: 1880, y: 30, width: 900, height: 600, maximized: false }
  await writeFile(path, JSON.stringify(saved))
  for (const screens of [displays, [...displays].reverse()]) {
    const { state, restoredBounds } = await loadWindowStateForRestore(path, screens)
    assert.deepEqual(state, { ...saved, x: 1920 })
    assert.deepEqual(restoredBounds, saved)
  }
})

test('window state recenters geometry that is outside every display', () => {
  assert.deepEqual(
    normalizeWindowState({ x: -9000, y: 9000, width: 1200, height: 800 }, displays),
    { x: 360, y: 120, width: 1200, height: 800, maximized: false },
  )
})

test('window state save is a no-op after the Electron window is destroyed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  window.isDestroyed = () => true
  window.getNormalBounds = () => { throw new Error('destroyed window was accessed') }
  window.isMaximized = () => { throw new Error('destroyed window was accessed') }
  try {
    const save = attachWindowStatePersistence(window, statePath)
    await save()
    await assert.rejects(readFile(statePath, 'utf8'), (error) => error?.code === 'ENOENT')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('terminal window state close drains its final snapshot and rejects late geometry events until resumed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-terminal-'))
  const path = join(root, 'window-state.json'), window = new EventEmitter()
  let bounds = { x: 20, y: 30, width: 960, height: 700 }, release, entered
  const gate = new Promise(resolve => { release = resolve })
  const writing = new Promise(resolve => { entered = resolve })
  let writes = 0
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  const save = attachWindowStatePersistence(window, path, {
    writeState: async (destination, content) => { writes += 1; entered(); await gate; await writeFile(destination, content) },
  })
  try {
    assert.equal(typeof save.close, 'function', 'window persistence needs a final drain barrier')
    let closed = false
    const closing = save.close()
    assert.equal(save.close(), closing)
    void closing.then(() => { closed = true })
    await writing
    bounds = { ...bounds, x: 999 }
    window.emit('move'); window.emit('close')
    void save()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(closed, false)
    assert.equal(writes, 1)
    release()
    await closing
    assert.equal(JSON.parse(await readFile(path, 'utf8')).x, 20)
    save.resume()
    await save()
    assert.equal(JSON.parse(await readFile(path, 'utf8')).x, 999)
    assert.equal(writes, 2)
    await save.close()
  } finally { release(); await save(); await rm(root, { recursive: true, force: true }) }
})

test('failed final window write restores event ownership without duplicate listeners', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-terminal-error-'))
  const path = join(root, 'window-state.json'), window = new EventEmitter()
  let bounds = { x: 20, y: 30, width: 960, height: 700 }, attempt = 0
  const failure = new Error('atomic rename unavailable')
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  const save = attachWindowStatePersistence(window, path, { writeState: async (destination, content) => {
    if (++attempt === 1) throw failure
    await writeFile(destination, content)
  } })
  try {
    await assert.rejects(save.close(), error => error === failure)
    assert.equal(window.listenerCount('move'), 1)
    assert.equal(window.listenerCount('close'), 1)
    save.resume()
    assert.equal(window.listenerCount('move'), 1)
    bounds = { ...bounds, x: 77 }
    await save()
    await save.close()
    assert.equal(JSON.parse(await readFile(path, 'utf8')).x, 77)
    assert.equal(window.listenerCount('move'), 0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('two windows persist snapshots targeting the same state file in request order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-shared-state-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'window-state.json')
  const firstEntered = Promise.withResolvers()
  const releaseFirst = Promise.withResolvers()
  const writes = []
  const attach = (x, block) => {
    const window = new EventEmitter()
    window.getNormalBounds = () => ({ x, y: 30, width: 960, height: 700 })
    window.isMaximized = () => false
    return attachWindowStatePersistence(window, path, { writeState: async (destination, content) => {
      writes.push(x)
      if (block) { firstEntered.resolve(); await releaseFirst.promise }
      await writeFile(destination, content)
    } })
  }
  const first = attach(20, true).close()
  await firstEntered.promise
  const second = attach(40, false).close()
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(writes, [20])
  } finally {
    releaseFirst.resolve()
    await Promise.all([first, second])
  }
  assert.deepEqual(writes, [20, 40])
  assert.equal(JSON.parse(await readFile(path, 'utf8')).x, 40)
})

test('window state readers never observe partial JSON during queued saves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-atomic-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  let bounds = { x: 80, y: 60, width: 960, height: 700 }
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  const save = attachWindowStatePersistence(window, statePath)
  try {
    await save()
    await Promise.all([
      (async () => {
        for (let iteration = 0; iteration < 150; iteration += 1) {
          const state = JSON.parse(await readFile(statePath, 'utf8'))
          assert.equal(state.width, 960)
          assert.equal(state.height, 700)
          assert.equal(state.maximized, false)
          assert.ok(Number.isInteger(state.x))
        }
      })(),
      (async () => {
        for (let iteration = 0; iteration < 75; iteration += 1) {
          bounds = { ...bounds, x: 80 + iteration }
          window.emit('move')
          await save()
        }
      })(),
    ])
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...bounds, maximized: false })
  } finally {
    window.emit('closed')
    window.isDestroyed = () => true
    await save()
    await rm(root, { recursive: true, force: true })
  }
})

test('explicit window save cancels a pending event-driven capture', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-timer-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  const bounds = { x: 80, y: 60, width: 960, height: 700 }
  let captures = 0
  window.isDestroyed = () => false
  window.getNormalBounds = () => {
    captures += 1
    return { ...bounds }
  }
  window.isMaximized = () => false
  const save = attachWindowStatePersistence(window, statePath)
  try {
    window.emit('move')
    await save()
    assert.equal(captures, 1)
    context.mock.timers.tick(250)
    assert.equal(captures, 1)
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...bounds, maximized: false })
  } finally {
    window.emit('closed')
    window.isDestroyed = () => true
    await save()
    await rm(root, { recursive: true, force: true })
  }
})

test('window close persists the final geometry before BrowserWindow destruction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-close-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  let destroyed = false
  let bounds = { x: 80, y: 60, width: 960, height: 700 }
  window.isDestroyed = () => destroyed
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  try {
    const save = attachWindowStatePersistence(window, statePath)
    window.emit('resize')
    bounds = { x: 120, y: 90, width: 720, height: 540 }
    window.emit('close')
    destroyed = true
    window.emit('closed')

    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), {
      x: 120,
      y: 90,
      width: 720,
      height: 540,
      maximized: false,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('window state readers never observe a truncated snapshot during queued saves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-atomic-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  let bounds = { x: 80, y: 60, width: 960, height: 700 }
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  try {
    const save = attachWindowStatePersistence(window, statePath)
    await save()
    const writes = []
    for (let index = 0; index < 80; index++) {
      bounds = { ...bounds, width: 960 + index }
      writes.push(save())
    }
    const reads = Array.from({ length: 80 }, async () => {
      const value = JSON.parse(await readFile(statePath, 'utf8'))
      assert.equal(value.x, 80)
      assert.ok(Number.isInteger(value.width) && value.width >= 960 && value.width < 1040)
    })
    await Promise.all([...writes, ...reads])
    assert.deepEqual(await readdir(root), ['window-state.json'])
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).width, 1039)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restored logical bounds do not accumulate native constructor DPI rounding on save', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-rounding-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  const intended = { x: 80, y: 60, width: 1280, height: 820 }
  let bounds = { x: 82, y: 60, width: 1286, height: 824 }
  let maximized = false
  let save
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => maximized
  try {
    save = attachWindowStatePersistence(window, statePath, { restoredBounds: intended })
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, maximized: false })
    // A cancelled gesture has not changed native geometry and must not
    // accidentally turn the constructor rounding into a user preference.
    window.emit('will-resize')
    window.emit('will-move')
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, maximized: false })
    maximized = true
    bounds = { x: 7, y: 0, width: 720, height: 540 }
    window.emit('maximize')
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, maximized: true })
    maximized = false
    window.emit('unmaximize')
    bounds = { x: 17, y: 4, width: 724, height: 544 }
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, maximized: false })
    // Windows can restore before the debounced maximize write runs. The
    // maximize event must still remember the native normal bounds that the OS
    // temporarily substituted during that transition.
    maximized = true
    bounds = { x: 9, y: 0, width: 722, height: 542 }
    window.emit('maximize')
    maximized = false
    window.emit('unmaximize')
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, maximized: false })
    // A real resize adopts the user's new dimensions, including a later
    // deliberate return to the native dimensions seen at construction.
    window.emit('will-resize')
    bounds = { ...bounds, width: 1000, height: 700 }
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, width: 1000, height: 700, maximized: false })
    bounds = { ...bounds, width: 1286, height: 824 }
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...intended, width: 1286, height: 824, maximized: false })
    window.emit('will-move')
    bounds = { ...bounds, x: 200, y: 180 }
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...bounds, maximized: false })
  } finally {
    window.emit('closed')
    window.isDestroyed = () => true
    await save?.()
    await rm(root, { recursive: true, force: true })
  }
})

test('programmatic geometry changes replace only changed restored coordinates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-programmatic-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  let bounds = { x: 82, y: 60, width: 1286, height: 824 }
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  try {
    const save = attachWindowStatePersistence(window, statePath,
      { restoredBounds: { x: 80, y: 60, width: 1280, height: 820 } })
    bounds = { ...bounds, x: 240, width: 1100 }
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')),
      { x: 240, y: 60, width: 1100, height: 820, maximized: false })
  } finally {
    window.emit('closed')
    await rm(root, { recursive: true, force: true })
  }
})

test('native launch clamp settling does not replace restored logical geometry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-clamp-settling-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  const restoredBounds = { x: 100, y: 90, width: 1102, height: 742 }
  const visibleBounds = { x: 0, y: 0, width: 1024, height: 720 }
  let bounds = { x: 0, y: 0, width: 1026, height: 722 }
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => false
  try {
    const save = attachWindowStatePersistence(window, statePath, { restoredBounds, visibleBounds })
    bounds = { ...visibleBounds }
    window.emit('move')
    window.emit('resize')
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...restoredBounds, maximized: false })

    bounds = { x: 120, y: 95, width: 900, height: 650 }
    window.emit('move')
    window.emit('resize')
    await save()
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...bounds, maximized: false })
  } finally {
    window.emit('closed')
    await rm(root, { recursive: true, force: true })
  }
})

test('DPI viewport clamping preserves logical bounds through maximize, restore, and an explicit move or resize', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-dpi-clamp-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  t.after(async () => {
    window.emit('closed')
    await rm(root, { recursive: true, force: true })
  })
  const original = { x: 1920, y: 145, width: 1280, height: 820, maximized: false }
  const reducedDisplays = [{
    bounds: { x: 0, y: 0, width: 2986, height: 1440 },
    workArea: { x: 0, y: 0, width: 2986, height: 1400 },
  }]
  await writeFile(statePath, JSON.stringify(original))
  const { state, restoredBounds } = await loadWindowStateForRestore(statePath, reducedDisplays)
  assert.deepEqual(state, { ...original, x: 1706 })
  assert.deepEqual(restoredBounds, original)
  assert.deepEqual(await loadWindowState(statePath, reducedDisplays), state)

  let bounds = { x: state.x, y: state.y, width: 1284, height: 824 }
  let maximized = false
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ ...bounds })
  window.isMaximized = () => maximized
  const save = attachWindowStatePersistence(window, statePath, { restoredBounds })
  await save()
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), original)
  maximized = true
  window.emit('maximize')
  await save()
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { ...original, maximized: true })
  maximized = false
  window.emit('unmaximize')
  await save()
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), original)

  const expandedDisplays = [{
    bounds: { x: 0, y: 0, width: 3840, height: 1440 },
    workArea: { x: 0, y: 0, width: 3840, height: 1400 },
  }]
  assert.deepEqual(await loadWindowState(statePath, expandedDisplays), original)
  bounds = { ...bounds, x: 100, width: 1100 }
  window.emit('move')
  window.emit('resize')
  await save()
  const changed = { ...original, x: 100, width: 1100 }
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), changed)
  assert.deepEqual(await loadWindowState(statePath, expandedDisplays), changed)
})

test('temporary size clamping and a missing display do not replace the saved normal rectangle', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-display-clamp-'))
  const statePath = join(root, 'window-state.json')
  const window = new EventEmitter()
  t.after(async () => {
    window.emit('closed')
    await rm(root, { recursive: true, force: true })
  })
  const original = { x: 9000, y: 9000, width: 2800, height: 1800, maximized: true }
  await writeFile(statePath, JSON.stringify(original))
  const { state, restoredBounds } = await loadWindowStateForRestore(statePath, displays.slice(0, 1))
  assert.deepEqual(state, { x: 0, y: 0, width: 1920, height: 1040, maximized: true })
  assert.deepEqual(restoredBounds, original)
  window.isDestroyed = () => false
  window.getNormalBounds = () => ({ x: state.x, y: state.y, width: state.width, height: state.height })
  window.isMaximized = () => true
  await attachWindowStatePersistence(window, statePath, { restoredBounds })()
  assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), original)
  const returnedDisplays = [{
    bounds: { x: 8000, y: 8000, width: 5000, height: 4000 },
    workArea: { x: 8000, y: 8000, width: 5000, height: 3960 },
  }]
  assert.deepEqual(await loadWindowState(statePath, returnedDisplays), original)
})

test('restore metadata rounds valid logical values and retains malformed-state and minimum-size recovery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-window-state-restore-input-'))
  const statePath = join(root, 'window-state.json')
  t.after(() => rm(root, { recursive: true, force: true }))
  const rounded = { x: -2500, y: 71, width: 1100, height: 701, maximized: true }
  await writeFile(statePath, JSON.stringify({ x: -2500.2, y: 70.6, width: 1100.4, height: 700.6, maximized: true }))
  const restored = await loadWindowStateForRestore(statePath, displays)
  assert.deepEqual(restored.restoredBounds, rounded)
  assert.deepEqual(restored.state, normalizeWindowState(rounded, displays))

  const invalid = { x: '1920', y: null, width: 719, height: 539, maximized: 'true' }
  await writeFile(statePath, JSON.stringify(invalid))
  const normalized = normalizeWindowState(invalid, displays)
  assert.deepEqual(await loadWindowStateForRestore(statePath, displays), { state: normalized, restoredBounds: normalized })
  assert.deepEqual(await loadWindowState(statePath, displays), normalized)
  for (const content of ['{invalid JSON', 'null']) {
    await writeFile(statePath, content)
    const fallback = normalizeWindowState({}, displays)
    assert.deepEqual(await loadWindowStateForRestore(statePath, displays), { state: fallback, restoredBounds: fallback })
    assert.deepEqual(await loadWindowState(statePath, displays), fallback)
  }
})
