import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { installVisualPreview } from '../../packages/dsh-desktop-compat/src/ningbaiuse-visual.ts'
import { NativeToolRegistry, ToolStep } from '../../packages/dsh-desktop-compat/src/ningbaiuse-registry.ts'

assert.ok(process.argv[2], 'Specify an output directory for this local synthetic fixture')
const output = resolve(process.argv[2])
await mkdir(output, { recursive: true })
const scratch = await mkdtemp(join(output, 'fixture-'))
const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const browserSdk = createRequire(app.resolve('@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'))
const nativeSdk = createRequire(app.resolve('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'))
const core = createRequire(app.resolve('@deepseek-ai/dsh/package.json'))
const { LocalAttachmentStore } = await import(pathToFileURL(core.resolve('@deepseek-ai/dsh-attachment-local')))
const { createMcpToolDefinition } = await import(pathToFileURL(nativeSdk.resolve('@deepseek-ai/dsh-mcp-client')))
const { Context } = await import(pathToFileURL(app.resolve('@deepseek-ai/cordis')))
const sharp = app('sharp')
const ctx = new Context()
const store = new LocalAttachmentStore(ctx, { dshHome: scratch })
const signal = AbortSignal.timeout(120_000)
const session = { requestHeader: () => ({ config: { provider: 'synthetic', model: 'fixture' } }) }
const agent = { session, options: session.requestHeader().config, model: { current: () => session.requestHeader().config } }
const tools = new NativeToolRegistry()
let removeNative
const llm = { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }
Object.assign(ctx, { tools: Object.assign(tools, { checkGuards: () => undefined }), llm })
ctx.provide('agents', { list: () => [agent] })
installVisualPreview(ctx)
const message = { source: { kind: 'user' }, content: [{ type: 'text', text: 'Visual preview' }] }
const report = { platform: process.platform, samples: [] }

async function capture(surface, prefix, spec, invoke, ids = {}) {
  const rawName = spec.name
  const bridge = { get: service => ({ attachments: store, llm })[service] }
  let rawMeta
  const definition = createMcpToolDefinition(bridge, { name: prefix + rawName, rawName, description: spec.description,
    inputSchema: spec.inputSchema, outputSchema: spec.outputSchema,
    call: async args => {
      const result = await invoke(args)
      assert.notEqual(result.isError, true, 'Native fixture capture failed')
      const rawImage = result.content.find(item => item.type === 'image')
      assert.ok(rawImage, 'Provider did not return an inline image')
      const buffer = Buffer.from(rawImage.data, 'base64')
      const metadata = await sharp(buffer).metadata()
      rawMeta = { width: metadata.width, height: metadata.height, bytes: buffer.length, format: metadata.format }
      if (surface === 'computer') {
        console.log('Window receipt', JSON.stringify({ fields: Object.keys(result.structuredContent ?? {}), pid: result.structuredContent?.pid, window_id: result.structuredContent?.window_id }))
      }
      return result
    } })
  removeNative?.()
  removeNative = tools.register(definition)
  ctx.emit('tools/change')
  ctx.emit(ctx, 'agent/inbox/inserted', { agent, message })
  await Promise.resolve()
  ctx.emit(ctx, 'agent/inbox/claimed', { agent, message, turn: 1 })
  const toolStep = ToolStep.capture(tools, agent)
  const helper = tools.get('ningbaiuse_preview', agent)
  assert.ok(helper && toolStep.declares(helper) && toolStep.declares(definition))
  ctx.emit(ctx, 'session/event', session, { type: 'user/message', data: message })
  const instruction = await helper.execute({ surface, ...ids }, { agent, signal, toolStep, definition: helper })
  const plan = /^Next call (\S+) with (\{.*\})\.$/u.exec(instruction)
  assert.equal(plan?.[1], definition.name)
  const args = JSON.parse(plan[2])
  const exec = { agent, name: definition.name, token: Symbol(), signal, arguments: args, definition, toolStep }
  const value = await ctx.waterfall(ctx, 'tools/execute', exec, () => definition.execute(args, exec))
  const native = { value, isError: false, content: definition.output.render(args, value) }
  native.content = definition.projectContent(exec, native) ?? native.content
  assert.ok(native.content.some(item => item.type === 'image'), 'Official MCP adapter did not admit the screenshot')
  Object.assign(ctx, { attachments: store })
  const decision = await ctx.waterfall(ctx, 'tools/post-execute', exec, native, async () => ({ kind: 'accept' }))
  const content = decision.content ?? native.content
  const image = content.find(item => item.type === 'image')
  assert.ok(image, 'Missing bounded visual preview: ' + content.filter(x => x.type === 'text').map(x => x.text.slice(0, 180)).join(' '))
  const meta = image.attachment
  assert.ok(meta.width <= 640 && meta.height <= 640 && meta.bytes <= 131072)
  const stored = await store.readImage(meta)
  assert.equal(stored.data.byteLength, meta.bytes)
  assert.ok(!content.some(x => x.type === 'text' && /data:image\/|[a-z0-9/+]{256,}/iu.test(x.text)))
  const { data, info } = await sharp(stored.data).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let cyan = 0, magenta = 0
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] < 45 && data[i + 1] > 185 && data[i + 2] > 185) cyan++
    if (data[i] > 185 && data[i + 1] < 45 && data[i + 2] > 185) magenta++
  }
  const pixels = info.width * info.height
  assert.ok(cyan > pixels * 0.10 && magenta > pixels * 0.10, 'Synthetic cyan and magenta markers missing')
  report.samples.push({ surface, nativeTool: exec.name, args, raw: rawMeta, preview: { width: meta.width, height: meta.height, bytes: meta.bytes, format: meta.mediaType },
    cyanPixels: cyan, magentaPixels: magenta, verifiedPixels: pixels })
  console.log(surface, JSON.stringify(report.samples.at(-1)))
}

async function browser() {
  const { Client } = browserSdk('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = browserSdk('@modelcontextprotocol/sdk/client/stdio.js')
  const server = createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" })
    .end('<title>Local visual fixture</title><body style="margin:0;background:cyan"><div style="height:100vh;width:50vw;background:magenta"></div></body>'))
  const client = new Client({ name: 'local-visual-fixture', version: '1' })
  try {
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const origin = 'http://127.0.0.1:' + server.address().port
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [
      join(dirname(browserSdk.resolve('@playwright/mcp/package.json')), 'cli.js'), '--headless', '--isolated', '--browser', 'chromium',
      '--viewport-size', '1200x800', '--executable-path', app('playwright').chromium.executablePath(), '--allowed-origins', origin, '--output-dir', scratch,
    ], cwd: scratch }))
    assert.notEqual((await client.callTool({ name: 'browser_navigate', arguments: { url: origin } })).isError, true)
    const { tools } = await client.listTools()
    const spec = tools.find(item => item.name === 'browser_take_screenshot')
    await capture('browser', 'mcp__playwright-mcp__', spec, args => client.callTool({ name: spec.name, arguments: args }))
  } finally {
    await client.close()
    await new Promise(done => server.close(done))
  }
}

async function computer() {
  assert.equal(process.platform, 'win32')
  const owner = pathToFileURL(app.resolve('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'))
  const { CuaDriver } = await import(import.meta.resolve('@trycua/cua-driver', owner))
  const driver = CuaDriver.create(undefined)
  const fixtureScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'Local visual preview fixture'
$form.Width = 960
$form.Height = 620
$form.ShowInTaskbar = $false
$form.BackColor = [Drawing.Color]::Cyan
$panel = New-Object Windows.Forms.Panel
$panel.Dock = 'Left'
$panel.Width = 450
$panel.BackColor = [Drawing.Color]::Magenta
$form.Controls.Add($panel)
$form.Add_Shown({[Console]::Out.WriteLine((@{pid=$PID; window_id=$form.Handle.ToInt64()} | ConvertTo-Json -Compress)); [Console]::Out.Flush()})
[Windows.Forms.Application]::Run($form)`
  const form = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(fixtureScript, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(form, 'close')
  const lines = createInterface({ input: form.stdout })
  try {
    const [line] = await Promise.race([once(lines, 'line', { signal }), closed.then(() => { throw Error('Form exited') })])
    const ids = JSON.parse(line)
    assert.equal(ids.pid, form.pid)
    assert.ok(Number.isSafeInteger(ids.window_id) && ids.window_id > 0)
    const spec = JSON.parse(await driver.listToolsJson({ signal })).tools.find(item => item.name === 'get_window_state')
    await capture('computer', 'cua_driver_native__', spec, async args => {
      assert.equal(args.pid, ids.pid)
      assert.equal(args.window_id, ids.window_id)
      assert.equal(args.include_screenshot, true)
      assert.equal(args.include_accessibility_tree, false)
      return JSON.parse((await driver.callTool(spec.name, JSON.stringify(args), { signal })).rawJson)
    }, ids)
  } finally {
    lines.close()
    form.kill()
    await closed
    await driver.shutdown()
    driver.uniffiDestroy()
  }
}

try {
  await browser()
  await computer()
  report.passed = true
  report.inputActions = 0
} finally {
  await writeFile(join(output, 'visual-preview.json'), JSON.stringify(report, null, 2) + '\n')
}
