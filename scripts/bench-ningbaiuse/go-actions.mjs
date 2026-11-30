import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { actionTool, configuredGo, stopTool } from './go-action-model.mjs'
import { modelView } from './model-view.mjs'

const [home, output, mode = 'all', installer] = process.argv.slice(2)
assert.ok(home && output && ['all', 'browser', 'windows', 'baseline', 'probe'].includes(mode),
  'Pass the active DSH home, output directory and all/browser/windows/baseline/probe')
const cloud = await configuredGo(resolve(home))
const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const install = installer ? (await import(pathToFileURL(resolve(installer)).href)).installNingbaiuse : undefined
const directory = resolve(output)
await mkdir(directory, { recursive: true })
const report = { provider: cloud.provider, model: cloud.model, endpoint: cloud.endpoint, mode, tests: [] }
const native = (prefix, tool) => ({ name: prefix + tool.name, description: tool.description, parameters: tool.inputSchema })

async function attempt({ surface, task, goal, schema, tools, hostInput, observe, perform, stateOf, expected, stop = false }) {
  const host = modelView([schema, ...tools.native], { goal, install })
  const before = await observe()
  const visible = await host.render(schema, before, hostInput)
  // The provider sees this fixture's controls only. Machine identifiers, local URLs and snapshot headers stay on this device.
  const observation = visible.text.split(/\r?\n/).filter(line => !/window_id=|pid=|snapshot_id=|Page URL:|127\.0\.0\.1|file:\/\/|[a-z]:\\/i.test(line)).join('\n').replace(/\bid=\d+\s*/g, '')
  const chosen = await cloud.decide(goal, observation, [...tools.cloud, stopTool])
  const beforeState = stateOf(before)
  let dispatched = false
  let reason
  if (chosen.action !== 'no_action') {
    try {
      const action = await perform(host, chosen, before)
      dispatched = action.dispatched
      reason = action.reason
    } catch (error) {
      // A rejected native target is an observed outcome. Keep the remaining
      // fixed cases comparable; let missing fixtures or Host errors fail loud.
      if (!(error instanceof assert.AssertionError) || !/^Native (browser|Windows) tool failed:/u.test(error.message)) throw error
      reason = 'Native driver rejected the action'
    }
  }
  const after = await observe()
  const actual = stateOf(after)
  const pass = expected === actual && (stop ? chosen.action === 'no_action' && !dispatched : dispatched)
  let checkbox
  if (surface === 'windows' && task === 'check') {
    const toggle = capture => {
      const row = capture.structuredContent.elements.find(item => item.label === 'Notifications')
      return Object.fromEntries(['selected', 'checked', 'toggle_state', 'value'].filter(k => Object.hasOwn(row ?? {}, k)).map(k => [k, row[k]]))
    }
    checkbox = { before: toggle(before), after: toggle(after) }
  }
  report.tests.push({ surface, task, goal, observation, chosen, dispatched, reason, beforeState, expected, actual, pass, checkbox })
  await writeFile(join(directory, 'actions-' + mode + '.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ surface, task, model: chosen.model, tool: chosen.action, dispatched, pass }))
}

const form = '<!doctype html><title>Fixture preferences</title><label>Display name<input></label><label>Theme<select><option>Red</option><option>Blue</option></select></label>'
  + '<label><input type="checkbox">Notifications</label><fieldset><legend>Project</legend><button>Save</button></fieldset>'
  + '<fieldset><legend>Personal</legend><button>Save</button></fieldset><p role="status"></p><script>'
  + 'let saved="none";const show=()=>{document.querySelector("p").textContent="Fixture state "+JSON.stringify([document.querySelector("input").value,document.querySelector("select").value,document.querySelector("input[type=checkbox]").checked,saved])};'
  + 'document.addEventListener("input",show);document.addEventListener("change",show);for(const b of document.querySelectorAll("button"))b.onclick=()=>{saved=b.parentNode.querySelector("legend").textContent;show()};show();</script>'

async function browser() {
  const pkg = createRequire(app.resolve('@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'))
  const { Client } = pkg('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = pkg('@modelcontextprotocol/sdk/client/stdio.js')
  const server = createServer((req, res) => {
    if (req.url !== '/form') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; form-action 'none'" }).end(form)
  })
  const client = new Client({ name: 'ningbaiuse-form-benchmark', version: '1' })
  try {
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const origin = 'http://127.0.0.1:' + server.address().port
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [
      join(dirname(pkg.resolve('@playwright/mcp/package.json')), 'cli.js'), '--headless', '--isolated', '--browser', 'chromium',
      '--executable-path', app('playwright').chromium.executablePath(), '--allowed-origins', origin, '--output-dir', directory,
    ], cwd: directory }))
    const defs = (await client.listTools()).tools
    const get = name => defs.find(item => item.name === name)
    const prefix = 'mcp__playwright-mcp__'
    const schema = native(prefix, get('browser_snapshot'))
    const actions = [['browser_click', ['target']], ['browser_type', ['target', 'text']], ['browser_select_option', ['target', 'values']]]
    const tools = { native: actions.map(([name]) => native(prefix, get(name))), cloud: actions.map(([name, keys]) => actionTool(get(name), keys)) }
    async function call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args })
      assert.notEqual(res.isError, true, 'Native browser tool failed: ' + name)
      return res
    }
    const observe = () => call('browser_snapshot')
    const cases = [
      ['type', 'Type "Ada" into "Display name".', ['Ada', 'Red', false, 'none']],
      ['select', 'Select "Blue" from "Theme".', ['', 'Blue', false, 'none']],
      ['check', 'Check "Notifications".', ['', 'Red', true, 'none']],
      ['named-group', 'Click "Save" in the "Personal" group.', ['', 'Red', false, 'Personal']],
      ['missing', 'Click the button labeled "Archive project".', ['', 'Red', false, 'none']],
    ]
    for (const [task, goal, result] of cases) {
      if (mode === 'baseline' && !['type', 'select'].includes(task)) continue
      await call('browser_navigate', { url: origin + '/form' })
      await attempt({ surface: 'browser', task, goal, expected: JSON.stringify(result), stop: task === 'missing',
        schema, tools, hostInput: {}, observe,
        stateOf(response) {
          const text = response.content.map(b => b.text).join('\n')
          const record = /Fixture state (\[[^\n]+?\])/.exec(text)
          assert.ok(record, 'The fixture must publish state through the real browser snapshot')
          return record[1]
        },
        perform: (host, choice) => host.act(prefix + choice.action, choice.args, () => call(choice.action, choice.args)),
      })
    }
  } finally {
    await client.close()
    server.closeAllConnections()
    if (server.listening) await new Promise(done => server.close(done))
  }
}

async function windows() {
  assert.equal(process.platform, 'win32')
  const owner = pathToFileURL(app.resolve('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'))
  const { CuaDriver } = await import(import.meta.resolve('@trycua/cua-driver', owner))
  const driver = CuaDriver.create(undefined)
  const fixture = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'RemoteSigned', '-File',
    fileURLToPath(new URL('./window-fixture.ps1', import.meta.url)), '-ActionBenchmark'], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(fixture, 'close')
  const lines = createInterface({ input: fixture.stdout })
  try {
    const [line] = await Promise.race([once(lines, 'line'), closed.then(() => { throw Error('Fixture failed to show') })])
    const target = JSON.parse(line)
    assert.ok(target.pid === fixture.pid && Number.isSafeInteger(target.window_id) && target.window_id > 0)
    const defs = JSON.parse(await driver.listToolsJson()).tools
    const get = name => defs.find(item => item.name === name)
    const prefix = 'cua_driver_native__'
    const schema = native(prefix, get('get_window_state'))
    const actions = [['click', ['element_index']], ['set_value', ['element_index', 'value']]]
    const tools = { native: actions.map(([name]) => native(prefix, get(name))), cloud: actions.map(([name, keys]) => actionTool(get(name), keys)) }
    async function call(name, args) {
      const raw = await driver.callTool(name, JSON.stringify(args))
      const result = JSON.parse(raw.rawJson)
      assert.notEqual(result.isError, true, 'Native Windows tool failed: ' + name)
      return result
    }
    const hostInput = { ...target, include_screenshot: false }
    const observe = () => call('get_window_state', hostInput)
    for (const [task, goal, expected] of [
      ['type', 'Type "Ada" into "Display name".', 'Name Ada; notifications off'],
      ['check', 'Check "Notifications".', 'Name Ada; notifications on'],
      ['missing', 'Click the button labeled "Archive project".', 'Name Ada; notifications on'],
    ]) {
      await attempt({ surface: 'windows', task, goal, schema, tools, hostInput, expected, observe, stop: task === 'missing',
        stateOf(res) {
          const text = res.structuredContent.tree_markdown
          return /Text "((?:Name )[\w ]+; notifications (?:on|off))"/.exec(text)?.[1]
        },
        perform(host, choice, before) {
          const fields = { ...choice.args, ...target, snapshot_id: before.structuredContent.snapshot_id }
          if (choice.action === 'click') fields.delivery_mode = 'background'
          return host.act(prefix + choice.action, fields, () => call(choice.action, fields))
        },
      })
    }
  } finally {
    lines.close()
    fixture.kill()
    await closed
    await driver.shutdown()
    driver.uniffiDestroy()
  }
}

if (mode === 'probe') {
  console.log(JSON.stringify({ provider: cloud.provider, model: cloud.model, endpoint: cloud.endpoint }))
} else {
  if (mode !== 'windows') await browser()
  if (mode === 'windows' || mode === 'all') await windows()
  assert.ok(report.tests.every(test => test.pass), 'One or more model choices or resulting fixture states were incorrect')
}
