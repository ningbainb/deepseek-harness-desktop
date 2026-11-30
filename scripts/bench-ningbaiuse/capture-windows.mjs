import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { modelView } from './model-view.mjs'

assert.equal(process.platform, 'win32', 'This fixture needs native Windows UI Automation')
assert.ok(process.argv[2], 'Pass an output directory for the synthetic snapshots')
const directory = resolve(process.argv[2])
await mkdir(directory, { recursive: true })
const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const owner = pathToFileURL(app.resolve('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'))
const { CuaDriver } = await import(import.meta.resolve('@trycua/cua-driver', owner))
const driver = CuaDriver.create(undefined)
const fixture = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'RemoteSigned', '-File',
  fileURLToPath(new URL('./window-fixture.ps1', import.meta.url))], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
const closed = once(fixture, 'close')
const lines = createInterface({ input: fixture.stdout })
try {
  const [line] = await Promise.race([once(lines, 'line'), closed.then(() => { throw Error('Fixture exited before showing its form') })])
  const target = JSON.parse(line)
  assert.equal(target.pid, fixture.pid)
  assert.ok(Number.isSafeInteger(target.window_id) && target.window_id > 0)
  const { tools } = JSON.parse(await driver.listToolsJson())
  const schema = tools.find(tool => tool.name === 'get_window_state')
  assert.ok(schema)
  await writeFile(resolve(directory, 'window-schema.json'), JSON.stringify(schema, null, 2) + '\n')
  const native = { name: 'cua_driver_native__get_window_state', parameters: schema.inputSchema, description: schema.description }
  const goal = 'Click the button labeled "Apply changes".'
  const view = modelView([native], { goal })
  async function call(name, args) {
    const response = JSON.parse((await driver.callTool(name, JSON.stringify({ ...target, ...args }))).rawJson)
    assert.notEqual(response.isError, true, JSON.stringify(response.content))
    return response
  }
  async function capture(name, options = {}) {
    const response = await call('get_window_state', { include_screenshot: false, ...options })
    await writeFile(resolve(directory, name), JSON.stringify(response, null, 2) + '\n')
    return response
  }
  const before = await capture('window-before.json')
  const buttons = before.structuredContent.elements
  assert.equal(buttons.filter(row => row.label === 'Save').length, 2)
  const visible = await view.render(native, before, { ...target, include_screenshot: false })
  const targetWindow = /^window_id=(\d+) pid=(\d+)/m.exec(visible.text)
  const index = /^\s*(?:-\s+)?\[(\d+)\] Button "Apply changes"/m.exec(visible.text)
  const snapshot = /^snapshot_id=(s[\da-f]{8})$/m.exec(visible.text)
  assert.ok(targetWindow && index && snapshot, 'All action fields must be obtainable from the model-visible projection')
  const addressed = { pid: Number(targetWindow[2]), window_id: Number(targetWindow[1]) }
  assert.deepEqual(addressed, target, 'Action must target the exact fixture HWND')
  const click = { ...addressed, element_index: Number(index[1]), snapshot_id: snapshot[1], delivery_mode: 'background' }
  const clickTool = 'cua_driver_native__click'
  let calls = 0
  const deliver = args => { calls++; return call('click', args) }
  const action = await view.act(clickTool, click, () => deliver(click))
  assert.equal(action.dispatched, true, 'The native driver should receive the exact grounded click')
  const after = await capture('window-after.json')
  const result = await view.render(native, after, { ...target, include_screenshot: false })
  assert.match(result.text, /Text "Changes applied"/, 'Verify the effect in a fresh visible observation')
  assert.ok(!result.text.includes(snapshot[0]), 'The fresh tree must carry a new snapshot identity')
  const absent = modelView([native], { goal: 'Click the button labeled "Archive project".' })
  const missing = await absent.render(native, after, { ...target, include_screenshot: false })
  assert.match(missing.text, /No matching control/)
  const currentIndex = /^\s*(?:-\s+)?\[(\d+)\] Button "Apply changes"/m.exec(result.text)
  const currentSnapshot = /^snapshot_id=(s[\da-f]{8})$/m.exec(result.text)
  assert.ok(currentIndex && currentSnapshot)
  const guessed = { ...click, element_index: Number(currentIndex[1]), snapshot_id: currentSnapshot[1] }
  const rejected = await absent.act(clickTool, guessed, () => deliver(guessed))
  assert.equal(rejected.dispatched, false, 'An existing native target outside the requested scope must not execute')
  assert.equal(calls, 1)
  await writeFile(resolve(directory, 'window-click-acceptance.json'), JSON.stringify({
    goal, matched: visible.text, dispatched: action.dispatched, status: 'Changes applied',
    missing: missing.text, guessedClickDispatched: rejected.dispatched, nativeClicks: calls,
  }, null, 2) + '\n')
  await capture('window-filtered.json', { query: 'Save' })
  console.log('Captured the real Windows driver response and verified the button changed the fixture label.')
} finally {
  lines.close()
  fixture.kill()
  await closed
  await driver.shutdown()
  driver.uniffiDestroy()
}
