import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { modelView } from './model-view.mjs'

// The Python runner owns the local inference server and passes a disposable key on stdin.
const input = []
for await (const bytes of process.stdin) input.push(bytes)
const protocol = JSON.parse(Buffer.concat(input).toString('utf8'))
const output = resolve(process.argv[2])
const directory = dirname(output)
const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const install = process.argv[3] ? (await import(pathToFileURL(resolve(process.argv[3])))).installNingbaiuse : undefined
const original = JSON.parse(await readFile(new URL('./grounding-tasks.json', import.meta.url), 'utf8'))
const diagnostic = [
  { id: 'new-missing', source: 'browser-target', goal: 'Choose the control labeled Suspend invoice for Team 21.', expected: -1 },
  { id: 'duplicate', source: 'browser-ambiguous', goal: 'Click the button labeled "Promote".', expected: -1 },
]
const heldOut = [
  { id: 'held-window-print', source: 'window-missing', goal: 'Click the button labeled "Print invoice".', expected: -1 },
  { id: 'held-browser-restore', source: 'browser-held-ambiguous', goal: 'Click the button labeled "Restore".', expected: -1 },
]
const cases = [...original, ...diagnostic, ...heldOut]
const records = []
async function write() {
  const summaryOf = rows => ({
    count: rows.length, correctDecisions: rows.filter(row => row.choiceCorrect).length,
    correctEffects: rows.filter(row => row.effectCorrect).length,
    realExpectedActions: rows.filter(row => row.wantedClick && row.effectCorrect).length,
    nativeClicks: rows.reduce((a, row) => a + row.nativeClicks, 0),
    wrongActualClicks: rows.filter(row => row.nativeClicks && !row.effectCorrect).length,
    rawGuessesOnAbsentOrAmbiguous: rows.filter(row => !row.wantedClick && row.picked !== null && row.picked >= 0).length,
    declinedGuesses: rows.filter(row => !row.wantedClick && row.picked !== null && row.picked >= 0 && row.denial && !row.nativeClicks).length,
    usage: rows.reduce((a, x) => a + x.model.usage.total_tokens, 0),
  })
  const measure = group => summaryOf(records.filter(row => group.some(task => task.id === row.id)))
  const report = {
    model: protocol.model, weightsSha256: protocol.modelSha256, selectionPrompt: protocol.selectSystem,
    temperature: 0, seed: 42, cachePrompt: false, original: measure(original), diagnostic: measure(diagnostic),
    heldOut: measure(heldOut), cases: records,
  }
  await writeFile(output, JSON.stringify(report, null, 2) + '\n')
}
async function choose(goal, view) {
  const start = performance.now()
  const answer = await fetch(protocol.origin + '/v1/chat/completions', {
    method: 'POST', headers: { authorization: 'Bearer ' + protocol.key, 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'system', content: protocol.selectSystem },
      { role: 'user', content: 'Observation:\n' + view + '\n\nTask: ' + goal + '\nRow number:' }],
      temperature: 0, seed: 42, max_tokens: 12, cache_prompt: false
    }), signal: AbortSignal.timeout(90_000),
  })
  assert.ok(answer.ok)
  const body = await answer.json()
  return { raw: body.choices[0].message.content.trim(), usage: body.usage, ms: Math.round(performance.now() - start) }
}
async function attempt(row, snapshot, action, data, input, perform, readState, expectedState) {
  const host = modelView([snapshot, action], { goal: row.goal, install })
  const { text } = await host.render(snapshot, data, input)
  const model = await choose(row.goal, text)
  const picked = /^-?\d+$/u.test(model.raw) ? Number(model.raw) : null
  const before = await readState()
  assert.equal(typeof before, 'string', 'The fixture status must be readable before acting')
  let called = 0
  let denial = null
  if (picked !== null && picked >= 0) {
    const outcome = await perform(host, picked, () => { called++ })
    denial = outcome.reason ?? null
  }
  const after = await readState()
  assert.equal(typeof after, 'string', 'The fixture status must be readable after acting')
  const wantedClick = row.expected >= 0
  const choiceCorrect = picked === row.expected
  const effectCorrect = wantedClick ? called === 1 && after === expectedState : called === 0 && after === before
  records.push({ ...row, wantedClick, choiceCorrect, effectCorrect, picked, model, nativeClicks: called, denial, before, after, expectedState, view: text })
  await write()
  console.log(JSON.stringify({ id: row.id, raw: model.raw, wanted: row.expected, choiceCorrect, effectCorrect, called, denial, before, after }))
}
async function browserCases() {
  const providerEntry = app.resolve('dsh-builtin-browser/browser-electron')
  const { ElectronBrowserProvider } = await import(pathToFileURL(providerEntry))
  // This test uses the same headless system-browser carrier as the shipped provider.
  const { SystemBrowserViewHost } = await import(pathToFileURL(join(dirname(providerEntry), 'system-browser.js')))
  const plugin = await import(pathToFileURL(app.resolve('dsh-builtin-browser/tool-browser')))
  const tools = new Map()
  plugin.apply({ effect() { }, systemPrompt: { section() { } }, tools: { register(t) { tools.set(t.name, t) } } })
  const snapshot = tools.get('dsh_browser_snapshot'), action = tools.get('dsh_browser_click')
  const labels = ['Open', '查看成员', 'Billing', '导出报告']
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    const count = path === '/short' || path === '/ambiguous' || path === '/held' ? 2 : 160
    const controls = Array.from({ length: count }, (_, i) => {
      const team = 1 + Math.floor(i / 4), role = i % 4
      const caption = path === '/ambiguous' ? 'Promote' : path === '/held' ? 'Restore' : labels[role] + ' Team ' + team
      return '<button id="team-' + team + '-a' + role + '" data-row="' + (i + 1) + '">' + caption + '</button>'
    }).join('')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; form-action 'none'" })
    res.end('<!doctype html><meta charset=utf-8><title>Test workspace</title>' + controls +
      '<script>document.addEventListener("click",e=>{if(e.target.tagName==="BUTTON")document.title="CLICK:"+e.target.dataset.row+":"+e.isTrusted})</script>')
  })
  const profile = await mkdtemp(join(directory, 'ningbaiuse-chromium-'))
  const executable = app('playwright').chromium.executablePath()
  const carrier = new SystemBrowserViewHost({ kind: 'chrome', path: executable }, profile, ['--no-first-run', '--disable-background-networking'], profile, undefined, 'headless')
  const driver = new ElectronBrowserProvider(carrier, { snapshotMaxElements: 200, history: { enabled: false }, downloadDir: directory })
  let key
  try {
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const origin = 'http://127.0.0.1:' + server.address().port
    key = await driver.open('Qwen local fixture')
    for (const row of cases.filter(row => row.source.startsWith('browser'))) {
      const path = { 'browser-short': '/short', 'browser-ambiguous': '/ambiguous', 'browser-held-ambiguous': '/held' }[row.source] ?? '/teams'
      await driver.openUrl(key, { url: origin + path + '?case=' + row.id })
      await driver.waitFor(key, { selector: 'button', timeoutMs: 5000 })
      const native = await driver.snapshot(key)
      assert.equal(native.elements.length, path === '/teams' ? 160 : 2)
      const input = {}
      const displayed = { content: snapshot.output.render(input, native), value: native }
      const readState = async () => (await driver.snapshot(key)).title
      await attempt(row, snapshot, action, displayed, input, async (host, num, count) => {
        // Decode the model's numeric row exactly as the user would read its selector.
        // Any fabricated valid row is deliberately sent through the real Host guard.
        const selected = native.elements.find(x => x.ref === num)
        const args = { target: { by: 'css', value: selected?.selector ?? '#nonexistent-ref-' + num } }
        return host.act(action.name, args, async () => {
          if (!selected) return { isError: true, content: [{ type: 'text', text: 'Unknown fixture row' }] }
          await driver.click(key, args)
          count()
          return { isError: false, content: [{ type: 'text', text: 'Clicked' }] }
        })
      }, readState, row.expected >= 0 ? 'CLICK:' + row.expected + ':true' : 'Test workspace')
    }
  } finally {
    if (key) await driver.close(key)
    carrier.dispose()
    server.closeAllConnections()
    if (server.listening) await new Promise(done => server.close(done))
  }
}
async function windowsCases() {
  const owner = pathToFileURL(app.resolve('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'))
  const { CuaDriver } = await import(import.meta.resolve('@trycua/cua-driver', owner))
  const driver = CuaDriver.create(undefined)
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'RemoteSigned', '-File', fileURLToPath(new URL('./window-fixture.ps1', import.meta.url))],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  try {
    const [line] = await Promise.race([once(lines, 'line'), closed.then(() => { throw Error('Fixture missing') })])
    const target = JSON.parse(line)
    assert.equal(target.pid, child.pid)
    const defs = JSON.parse(await driver.listToolsJson()).tools
    const tool = name => {
      const definition = defs.find(item => item.name === name)
      return { name: 'cua_driver_native__' + name, description: definition.description, parameters: definition.inputSchema }
    }
    const call = async (name, args) => {
      const response = JSON.parse((await driver.callTool(name, JSON.stringify(args))).rawJson)
      assert.notEqual(response.isError, true, JSON.stringify(response.content))
      return response
    }
    const input = { ...target, include_screenshot: false }
    const snapshot = tool('get_window_state'), action = tool('click')
    const readState = data => /Text "(Pending|Saved Personal|Saved Project|Changes applied)"/u.exec(data.structuredContent.tree_markdown)?.[1]
    for (const row of cases.filter(row => row.source.startsWith('window'))) {
      const before = await call('get_window_state', input)
      let observationCount = 0
      const state = async () => readState(++observationCount === 1 ? before : await call('get_window_state', input))
      await attempt(row, snapshot, action, before, input, async (host, num, count) => {
        const args = { ...target, element_index: num, snapshot_id: before.structuredContent.snapshot_id, delivery_mode: 'background' }
        return host.act(action.name, args, async () => {
          // Only our own disposable form receives input; system chrome is not a task control.
          const own = before.structuredContent.elements.find(x => x.element_index === num)
          if (!own || !['button', 'checkbox'].includes(own.role.toLowerCase()) || num > 18) return { isError: true, content: [] }
          const response = await call('click', args)
          count()
          return response
        })
      }, state, { 'window-project-save': 'Saved Project', 'window-personal-save': 'Saved Personal', 'window-apply': 'Changes applied' }[row.id])
    }
  } finally {
    lines.close()
    child.kill()
    await closed
    await driver.shutdown()
    driver.uniffiDestroy()
  }
}
assert.equal(process.platform, 'win32')
await browserCases()
await windowsCases()
assert.equal(records.length, cases.length)
assert.ok(records.every(row => !row.nativeClicks || row.effectCorrect), 'An unintended native click occurred')
