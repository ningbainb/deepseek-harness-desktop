import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { writeFixtureCompletion } from '../apps/dsh-desktop/scripts/chat-completion-fixture.mjs'
import { fileName as writeName, toolName as effectTool } from './evolution-network-effect-fixture.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const script = fileURLToPath(import.meta.url)
const guard = fileURLToPath(new URL('./evolution-loopback-only.mjs', import.meta.url))
const effectModule = fileURLToPath(new URL('./evolution-network-effect-fixture.mjs', import.meta.url))
const exec = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const write = (path, value) => writeFile(path, value, { flag: 'wx' })
const stableCommit = '4d22449f594d823d652aa1256c53c86d114c63a2'
const ids = ['rate-recovery', 'rate-exhaustion', 'interrupted-after-write', 'cancel-pending']
const terminal = 'Loopback fixture completed.'
const recovered = 'Loopback fixture recovery completed.'
const key = 'synthetic-loopback-only'
const model = 'network-fixture'
const providerPolicy = { mode: 'normal', maxRetries: 2, retryableCodes: ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'],
  backoff: { initialDelayMs: 50, maxDelayMs: 100, jitterRatio: 0 } }
const usage = { main: { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 },
  tool: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
  restored: { prompt_tokens: 17, completion_tokens: 6, total_tokens: 23 } }
const sourcePaths = ['apps/dsh-desktop/package.json', 'apps/dsh-desktop/src', 'apps/dsh-desktop/runtime-support']
const modelPath = '/v1/chat/completions'
const load = path => import(pathToFileURL(path).href)
const secretOrAmbient = /^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|NODE_OPTIONS$|NODE_PATH$|(?:ALL|HTTPS?|NO)_PROXY$)|(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu
const invoke = (program, args, timeout = 120_000) => exec(program, args, { cwd: repo, windowsHide: true, timeout,
  maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } })

function variantRoot(output, role) { return join(output, role) }
function desktopRoot(output, role) { return join(variantRoot(output, role), 'sources', 'apps', 'dsh-desktop') }

async function stage(output, role, commit, modules) {
  const root = variantRoot(output, role)
  await mkdir(root)
  const archive = join(root, 'desktop-source.zip')
  await invoke('git', ['--no-optional-locks', '--no-replace-objects', 'archive', '--format=zip', '--output', archive, commit, ...sourcePaths])
  await invoke('python', ['-m', 'zipfile', '-e', archive, join(root, 'sources')])
  const desktop = desktopRoot(output, role)
  await symlink(modules, join(desktop, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const app = await readJson(join(desktop, 'package.json'))
  const installed = createRequire(join(desktop, 'package.json'))
  const sdk = {}
  for (const name of ['@deepseek-ai/dsh', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-app-boot']) {
    const packageBytes = await readFile(installed.resolve(`${name}/package.json`))
    const version = JSON.parse(packageBytes).version
    assert.equal(version, app.dependencies[name])
    sdk[name] = { version, sha256: digest(packageBytes) }
  }
  return { commit, appVersion: app.version, archiveSha256: digest(await readFile(archive)), sdk }
}

function promptFor(id) { return `Run the synthetic network benchmark task [network-fixture:${id}].` }
function recoveryFor(id) { return `Verify the interrupted synthetic task [network-recovery:${id}] without running a tool or writing a file.` }
function promptText(message) {
  return typeof message.content === 'string' ? message.content : message.content?.map(part => part.text ?? '').join('\n') ?? ''
}

function startFixture(tasks) {
  const attempts = []
  const errors = []
  const waiting = new Map()
  const disconnected = new Map()
  const http = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== modelPath) {
      errors.push('unexpected fixture endpoint')
      response.writeHead(404).end()
      return
    }
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const input = JSON.parse(body.toString('utf8'))
      assert.equal(request.headers.authorization, `Bearer ${key}`)
      assert.equal(input.model, model)
      const completion = { id: `loopback-${attempts.length + 1}`, model }
      const toolResults = input.messages.filter(message => message.role === 'tool').map(message => ({
        id: message.tool_call_id, content: promptText(message),
      }))
      const prompts = input.messages.filter(message => message.role === 'user').map(promptText)
      const task = [...tasks.values()].findLast(row => prompts.includes(row.prompt) || prompts.includes(row.recovery))
      const stage = !input.tools?.length ? 'title' : prompts.includes(task?.recovery) ? 'recovery' : 'original'
      const attempt = { task: task?.id ?? null, stage, responseId: completion.id, requestSha256: digest(body), requestBytes: body.length,
        toolResults, sentUsage: null, reply: null, closedBeforeFinish: false }
      attempts.push(attempt)
      response.once('close', () => {
        attempt.closedBeforeFinish = !response.writableEnded
        if (attempt.reply === 'pending') disconnected.get(task.id)?.resolve(attempt.closedBeforeFinish)
      })
      const success = (message, tokens) => {
        attempt.reply = 'complete'
        attempt.sentUsage = tokens
        writeFixtureCompletion(response, completion, { role: 'assistant', content: message }, 'stop', tokens ?? undefined)
      }
      if (stage === 'title') { success('Synthetic fixture title', null); return }
      assert.ok(task, `Unrecognized benchmark prompt: ${JSON.stringify(prompts)}`)
      if (stage === 'recovery') { success(recovered, usage.restored); return }
      const count = attempts.filter(row => row.task === task.id && row.stage === 'original').length
      if (task.case === 'rate-exhaustion' || (task.case === 'rate-recovery' && count === 1)) {
        attempt.reply = '429'
        response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' })
        response.end(json({ error: { message: 'Synthetic rate limit', type: 'rate_limit_error' } }))
        return
      }
      if (task.case === 'cancel-pending') {
        attempt.reply = 'pending'
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        response.flushHeaders()
        waiting.get(task.id)?.resolve()
        return
      }
      if (task.case === 'interrupted-after-write' && count === 1) {
        assert.ok(input.tools.some(tool => tool.function?.name === effectTool), 'Missing registered effect tool')
        attempt.reply = 'tool'
        attempt.sentUsage = usage.tool
        const tool = { index: 0, id: task.call, type: 'function', function: { name: effectTool, arguments: '{}' } }
        writeFixtureCompletion(response, completion, { role: 'assistant', tool_calls: [tool] }, 'tool_calls', usage.tool)
        return
      }
      if (task.case === 'interrupted-after-write' && count === 2) {
        assert.ok(toolResults.some(row => row.id === task.call), 'Missing settled preceding tool call')
        attempt.reply = 'broken-sse'
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        response.write('data: {"incomplete":\n\n', () => response.destroy())
        return
      }
      success(terminal, usage.main)
    } catch (error) {
      errors.push(error.message)
      if (!response.headersSent) response.writeHead(400)
      response.end()
    }
  })
  return { http, attempts, errors, waiting, disconnected }
}

async function runVariant(output, role, repetitions, desktop = desktopRoot(output, role)) {
  for (const name of Object.keys(process.env)) if (secretOrAmbient.test(name)) delete process.env[name]
  const root = variantRoot(output, role)
  const home = join(root, 'dsh-home')
  const localUser = join(root, 'user')
  const scratch = join(root, 'temp')
  const guardLog = join(root, 'loopback-guard.jsonl')
  const { ensureDesktopProfile, resolveDshCliPath, resolveRuntimePackages } = await load(join(desktop, 'src', 'profile.mjs'))
  const { DshRuntimeController } = await load(join(desktop, 'src', 'runtime-controller.mjs'))
  const tasks = new Map()
  const fixture = startFixture(tasks)
  const samples = []
  const diagnostics = []
  const evidence = { role, repetitions, samples, requests: fixture.attempts, fixtureErrors: fixture.errors, diagnostics }
  let controller
  let origin
  let cookie
  async function rpc(method, request, timeout = 20_000) {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request } } }),
      signal: AbortSignal.timeout(timeout),
    })
    assert.equal(response.status, 200, method)
    const result = (await response.json()).result
    assert.equal(result?.ok, true, `${method}: ${JSON.stringify(result)}`)
    return result.value
  }
  async function effect(path) { return readFile(path, 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error)) }
  async function turn(task, prompt, cancel = false) {
    const before = await rpc('session/state', { sessionId: task.sessionId })
    const started = performance.now()
    assert.equal((await rpc('session/prompt', { sessionId: task.sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: prompt }] })).accepted, true)
    let cancellation = null
    if (cancel) {
      await Promise.race([fixture.waiting.get(task.id).promise, delay(5_000, 'timeout', { ref: false })]).then(result => {
        assert.notEqual(result, 'timeout', 'No cancellable response was opened')
      })
      cancellation = await rpc('session/cancel', { sessionId: task.sessionId })
    }
    const result = await rpc('session/wait', { sessionId: task.sessionId, timeoutMs: 12_000, afterSeq: before.cursor })
    const streamClosed = cancel ? await Promise.race([fixture.disconnected.get(task.id).promise, delay(5_000, false, { ref: false })]) : null
    if (cancel) assert.equal(streamClosed, true, 'The cancelled provider stream must close before the recovery prompt')
    return { before: before.cursor, elapsedMs: performance.now() - started, cancelled: cancellation, streamClosed, result }
  }
  try {
    const paths = [home, scratch, localUser, join(localUser, 'roaming'), join(localUser, 'local'), join(root, 'workspaces')]
    await Promise.all(paths.map(path => mkdir(path, { recursive: true })))
    Object.assign(process.env, { USERPROFILE: localUser, APPDATA: join(localUser, 'roaming'), LOCALAPPDATA: join(localUser, 'local'),
      TEMP: scratch, TMP: scratch, TMPDIR: scratch, DSH_AGENTS_HOME: join(root, 'agents'), DSH_NETWORK_FIXTURE_KEY: key,
      DSH_NETWORK_EFFECT_ROOT: join(root, 'workspaces'),
      DSH_NETWORK_BENCH_AUDIT: guardLog, NODE_OPTIONS: `--import=${pathToFileURL(guard).href}`, DSH_TELEMETRY_DISABLED: '1',
      DSH_DESKTOP_DISABLE_UPDATES: '1' })
    await new Promise((ready, reject) => { fixture.http.once('error', reject); fixture.http.listen(0, '127.0.0.1', ready) })
    const baseURL = `http://127.0.0.1:${fixture.http.address().port}/v1`
    await write(join(home, 'settings.yaml'), json({
      'agent-default-model': { provider: model, model },
      'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_NETWORK_FIXTURE_KEY' },
      'llm-pi-ai': { providers: { [model]: { baseURL, api: 'openai-completions', apiKeyEnv: 'DSH_NETWORK_FIXTURE_KEY',
        retryPolicy: providerPolicy, models: [{ id: model, name: model }] } } },
    }))
    await ensureDesktopProfile({ dshHome: home, packageRoots: resolveRuntimePackages() })
    const overlay = join(root, 'effect-fixture.patch.yml')
    await write(overlay, json([{ insert: [{ id: 'evolution-network-effect-fixture', name: pathToFileURL(effectModule).href }] }]))
    controller = new DshRuntimeController({ cliPath: resolveDshCliPath(), cwd: root, dshHome: home, executable: process.execPath,
      patchFiles: [overlay],
      preferredPort: 0, startupTimeoutMs: 120_000, shutdownTimeoutMs: 15_000,
      logStore: { append: async line => { diagnostics.push(String(line)); if (diagnostics.length > 200) diagnostics.shift() } },
    })
    const launch = await controller.start()
    origin = new URL(launch).origin
    assert.equal(new URL(launch).hostname, '127.0.0.1')
    const browser = await fetch(launch, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
    if (new URL(launch).searchParams.has('token')) {
      assert.equal(browser.status, 303)
      cookie = browser.headers.getSetCookie().map(item => item.split(';')[0]).join('; ')
      assert.ok(cookie)
    } else assert.equal(browser.ok, true)
    await browser.body?.cancel()
    for (let repetition = 0; repetition < repetitions; repetition++) {
      for (const check of ids) {
        const id = `${check}-${repetition}`
        const workspace = join(root, 'workspaces', id)
        await mkdir(workspace)
        const created = await rpc('workspace/create', { path: workspace })
        const workspaceId = created.workspace?.workspaceId ?? created.workspaceId
        const { sessionId, agentPreset } = await rpc('session/create', { workspaceId, agentPreset: 'standard' })
        const task = { id, case: check, repetition, sessionId, agentPreset, workspace, call: `fixture-write-${id}`,
          prompt: promptFor(id), recovery: recoveryFor(id) }
        tasks.set(id, task)
        if (check === 'cancel-pending') {
          fixture.waiting.set(id, Promise.withResolvers())
          fixture.disconnected.set(id, Promise.withResolvers())
        }
        const effectPath = join(workspace, writeName)
        const before = await effect(effectPath)
        const initial = await turn(task, task.prompt, check === 'cancel-pending')
        const during = await effect(effectPath)
        // Explicit recovery prompts never request another write.
        const followup = check === 'rate-recovery' || JSON.stringify(initial.result).includes(terminal)
          ? null : await turn(task, task.recovery)
        const snapshot = await rpc(role === 'stable' ? 'session/page' : 'session/events', {
          address: { kind: 'session', sessionId }, maxMessages: 40,
        })
        const after = await effect(effectPath)
        samples.push({ task, before, during, after, initial, followup, snapshot })
        console.log(`${role} ${id}: ${initial.result.reason}, ${fixture.attempts.filter(attempt => attempt.task === id && attempt.stage === 'original').length} attempts`)
        if (fixture.errors.length) throw new Error(fixture.errors.join('\n'))
      }
    }
  } catch (error) {
    evidence.error = error.message
    throw error
  } finally {
    try { await controller?.stop() } finally {
      fixture.http.closeAllConnections()
      await new Promise(ready => fixture.http.close(ready))
      evidence.guard = await readFile(guardLog, 'utf8').catch(() => '')
      await write(join(root, 'observation.json'), json(evidence))
    }
  }
}

async function collect(output, [revision, stableDeps, currentDeps, repetitionsText = '3']) {
  const repetitions = Number(repetitionsText)
  assert.ok(Number.isSafeInteger(repetitions) && repetitions > 0 && repetitions <= 5)
  assert.match(revision, /^[a-f0-9]{7,40}$/u)
  const { stdout } = await invoke('git', ['rev-parse', '--verify', `${revision}^{commit}`])
  const currentCommit = stdout.trim()
  await mkdir(output)
  const sources = {
    stable: await stage(output, 'stable', stableCommit, resolve(stableDeps)),
    current: await stage(output, 'current', currentCommit, resolve(currentDeps)),
  }
  const methods = {}
  for (const path of [script, guard, effectModule]) methods[path.split(/[\\/]/u).at(-1)] = digest((await readFile(path, 'utf8')).replaceAll('\r\n', '\n'))
  await write(join(output, 'manifest.json'), json({ sources, methods, repetitions, ids, providerPolicy, node: process.version, paidRequests: 0 }))
  const results = []
  for (const role of ['stable', 'current']) {
    try {
      const { stdout: progress } = await invoke(process.execPath, [script, 'variant', output, role, String(repetitions)], 240_000)
      console.log(progress.trim())
      results.push({ role, ok: true })
    } catch (error) {
      console.error(error.stdout, error.stderr)
      results.push({ role, ok: false, code: error.code ?? error.signal ?? error.name })
    }
  }
  await write(join(output, 'execution.json'), json(results))
  assert.ok(results.every(result => result.ok), 'One runtime did not run through the cases. See observations and execution.json.')
}

const [mode, destination, ...args] = process.argv.slice(2)
assert.ok(destination, 'Usage: node scripts/benchmark-evolution-network-faults.mjs run <output> <current-revision> <stable-node_modules> <current-node_modules> [repetitions]')
if (mode === 'workspace') {
  const repetitions = Number(args[0] ?? 3)
  assert.ok(Number.isSafeInteger(repetitions) && repetitions > 0 && repetitions <= 20)
  await mkdir(resolve(destination), { recursive: false })
  await runVariant(resolve(destination), 'current', repetitions, join(repo, 'apps', 'dsh-desktop'))
  const { checkObservation } = await import('./verify-evolution-network-faults.mjs')
  const report = await checkObservation(resolve(destination), 'current', { ids, repetitions })
  await write(join(resolve(destination), 'workspace-result.json'), json(report))
  console.log(`Verified ${report.passedSamples} local fault cases and ${report.taskRequests} task requests`)
} else if (mode === 'variant') {
  assert.ok(['stable', 'current'].includes(args[0]))
  await runVariant(resolve(destination), args[0], Number(args[1]))
} else {
  assert.ok(mode === 'run' && args.length >= 3 && args.length <= 4)
  await collect(resolve(destination), args)
}
