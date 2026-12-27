// Exercise the real desktop Host, plugins, HTTP transport and persisted turns.
// Only the gateway is local. No desktop profile, relay key or network is needed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { fileName, line } from './evolution-network-effect-fixture.mjs'
import { burst, createRelayFixture, marker, partial, testKey } from './relay-stream-fixture.mjs'
import {
  RELAY_PROVIDER_ID as provider, RELAY_PREFERRED_MODEL_ID, relayFlashModel, relayProviderProfile,
} from '../packages/dsh-web-ui-settings/src/relay-protocol.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    desktop: { type: 'string' }, turns: { type: 'string', default: '64' },
    model: { type: 'string', default: RELAY_PREFERRED_MODEL_ID },
    rounds: { type: 'string', default: '1' }, 'idle-ms': { type: 'string', default: '6500' },
    'native-idle': { type: 'boolean' }, 'kernel-defaults': { type: 'boolean' }, 'context-limits': { type: 'boolean' },
  },
})
assert.equal(positionals.length, 1, 'Usage: pnpm relay:stream:check <new-directory> [--desktop <app.asar.unpacked>] [--model <Flash ID>] [--turns 64] [--rounds 1] [--idle-ms 6500 | --native-idle | --context-limits] [--kernel-defaults]')
const model = values.model
assert.ok(relayFlashModel([{ id: model, name: model }]), 'Expected a known Flash model ID')
const turns = Number(values.turns)
const rounds = Number(values.rounds)
const nativeIdle = values['native-idle']
const contextLimits = values['context-limits']
assert.ok(!nativeIdle || !contextLimits, 'Run native idle timing and context limits separately')
const idleMs = nativeIdle ? 300_000 : Number(values['idle-ms'])
assert.ok(Number.isSafeInteger(turns) && turns >= 1 && turns <= 80)
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 10)
assert.ok(Number.isSafeInteger(idleMs) && idleMs >= 1500 && idleMs <= 300_000)

const root = resolve(positionals[0])
const desktop = resolve(values.desktop ?? join(import.meta.dirname, '..', 'apps/dsh-desktop'))
const user = join(root, 'user')
const tmp = join(root, 'tmp')
const home = join(root, 'home')
const project = join(root, 'workspaces', 'interrupted-after-write-1')
const audit = join(root, 'loopback.jsonl')
const ambient = /^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|NODE_OPTIONS$|NODE_PATH$|(?:ALL|HTTPS?|NO)_PROXY$)|(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu
for (const key of Object.keys(process.env)) if (ambient.test(key)) delete process.env[key]
await mkdir(root)
for (const dir of [tmp, home, project, join(user, 'roaming'), join(user, 'local')]) await mkdir(dir, { recursive: true })
Object.assign(process.env, {
  USERPROFILE: user, HOME: user, APPDATA: join(user, 'roaming'), LOCALAPPDATA: join(user, 'local'), TEMP: tmp, TMP: tmp, TMPDIR: tmp,
  DSH_HOME: home, DSH_AGENTS_HOME: join(root, 'agents'), DSH_NETWORK_EFFECT_ROOT: join(root, 'workspaces'),
  DSH_TELEMETRY_DISABLED: '1', DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
  PROJECT_RELAY_API_KEY: testKey, DSH_NETWORK_BENCH_AUDIT: audit,
  NODE_OPTIONS: '--import=' + new URL('./relay-stream-loopback.mjs', import.meta.url).href,
})
const load = path => import(pathToFileURL(join(desktop, 'src', path)).href)
const { ensureDesktopProfile, resolveRuntimePackages, resolveDshCliPath } = await load('profile.mjs')
const { DshRuntimeController } = await load('runtime-controller.mjs')
const { DEFAULT_API_RETRY_POLICY } = await load('api-retry-policy.mjs')
const profile = relayProviderProfile([{ id: model, name: 'DeepSeek Flash' }])
// A per-model maximum near its context size forces the real SDK to lower
// the requested output cap. The synthetic gateway never generates that much.
if (contextLimits) profile.models[0] = { ...profile.models[0], contextWindow: 262_144, maxTokens: 250_000 }
if (!nativeIdle) profile.streamIdleTimeoutMs = idleMs
if (!values['kernel-defaults']) profile.retryPolicy = DEFAULT_API_RETRY_POLICY
const settings = {
  'agent-default-model': { provider, model },
  'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_NETWORK_FIXTURE_KEY' },
  'llm-pi-ai': { providers: { [provider]: profile } },
}
await writeFile(join(home, 'settings.yaml'), JSON.stringify(settings))
await ensureDesktopProfile({ dshHome: home, packageRoots: resolveRuntimePackages() })
const overlay = join(root, 'fixture.yml')
await writeFile(overlay, JSON.stringify([{ insert: [
  { id: 'stream-effect', name: new URL('./evolution-network-effect-fixture.mjs', import.meta.url).href },
] }]))
const fixture = await createRelayFixture(model)
process.env.DSH_RELAY_TEST_ORIGIN = fixture.origin
const controller = new DshRuntimeController({
  cliPath: resolveDshCliPath(), cwd: root, dshHome: home, executable: process.execPath, patchFiles: [overlay],
  preferredPort: 0, startupTimeoutMs: 180_000, shutdownTimeoutMs: 15_000, logStore: { append: async () => {} },
})
const expectedError = new Map([
  ['reset', 'TRANSPORT'], ['eof', 'TRANSPORT'], ['done-only', 'TRANSPORT'], ['stall', 'TIMEOUT'],
  ['missing-done', 'TIMEOUT'], ['reasoning', 'TIMEOUT'], ['tool-args', 'TRANSPORT'], ['malformed', 'PI_AI_ERROR'],
  ['after-write', 'TRANSPORT'], ['drop', 'TRANSPORT'], ['before-headers', 'TIMEOUT'], ['headers-only', 'TIMEOUT'],
  ['heartbeat', 'TIMEOUT'], ['http-408', 'PI_AI_ERROR'], ['http-499', 'PI_AI_ERROR'],
  ['http-502', 'SERVER'], ['http-504', 'SERVER'], ['http-520', 'SERVER'], ['http-522', 'SERVER'],
  ['http-524', 'SERVER'], ['http-598', 'SERVER'], ['http-599', 'SERVER'],
  ['burst-eof', 'TRANSPORT'], ['inband-gateway', 'SERVER'], ['usage-rate-limit', 'RATE_LIMIT'],
  ['usage-only', 'EMPTY_RESPONSE'], ['tool-missing', 'UNKNOWN'], ['tool-tail', 'UNKNOWN'],
  ['inband-bracket', 'SERVER'], ['inband-html', 'SERVER'], ['inband-cn', 'SERVER'], ['inband-eof', 'SERVER'],
  ['inband-wrapped', 'SERVER'], ['inband-read', 'SERVER'], ['http-wrapped', 'SERVER'],
  ['tool-no-id', 'INVALID_TOOL_ARGUMENTS'], ['tool-mixed', 'INVALID_TOOL_ARGUMENTS'], ['tool-replay', 'INVALID_TOOL_ARGUMENTS'],
  ['reason-stop', 'INVALID_RESPONSE'], ['space-stop', 'INVALID_RESPONSE'],
])
const recoverable = new Map([
  ['http-429', 'RATE_LIMIT'], ['http-503', 'SERVER'], ['empty', 'EMPTY_RESPONSE'], ['usage-zero', 'EMPTY_RESPONSE'],
  ['inband-delay', 'SERVER'], ['inband-bytes', 'SERVER'], ['http-500', 'SERVER'],
])
const scenarioIds = nativeIdle ? ['stall', 'slow'] : contextLimits ? ['cap-text', 'cap-reasoning', 'cap-tool', 'cap-usage'] : [
  ...expectedError.keys(), ...recoverable.keys(), 'slow', 'burst', 'segmented', 'same-id',
  'cancel-pending', 'cancel-stream', 'cancel-backoff', 'thought-text',
]
const report = {
  passed: false, startedAt: new Date().toISOString(), model, turns, rounds, idleMs, nativeIdle: !!nativeIdle,
  contextLimits: !!contextLimits, policy: profile.retryPolicy ? 'desktop' : 'kernel', samples: [], auxiliary: fixture.auxiliary, calls: fixture.calls,
}
let sessionId
let origin
let cookie
let writes = 0
async function rpc(method, request) {
  const result = await fetch(origin + '/api/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request } } }),
    signal: AbortSignal.timeout(idleMs * 2 + 65_000),
  }).then(response => response.json())
  assert.equal(result.result?.ok, true, method + ' failed')
  return result.result.value
}

async function bounded(promise, timeout) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('No HTTP progress')), timeout)
  })
  try { await Promise.race([promise, deadline]) }
  finally { clearTimeout(timer) }
}

async function eventsSince(cursor) {
  const { records } = await rpc('session/events', { address: { kind: 'session', sessionId }, maxMessages: 48 })
  return records.map(record => record.event).filter(event => event.seq > cursor)
}

// Read-only waits stay shorter than the HTTP header deadline even when
// observing the kernel's full five-minute idle window. Never resubmit.
async function waitForTurn(afterSeq, deadline) {
  for (;;) {
    const remaining = deadline - Date.now()
    assert.ok(remaining > 0, 'The turn did not settle within the observation window')
    const waited = await rpc('session/wait', { sessionId, afterSeq, timeoutMs: Math.min(60_000, remaining) })
    if (waited.reason !== 'timeout') return waited
    console.log('Still observing the same turn at cursor', waited.state.cursor)
  }
}

async function submit(id, kind = 'normal', text = 'Synthetic local test. Do not call tools.') {
  const cancel = kind.startsWith('cancel-')
  const capped = kind.startsWith('cap-')
  const write = kind === 'after-write' || kind === 'tool-replay'
  const error = expectedError.get(kind)
  const retry = recoverable.get(kind)
  const { cursor } = await rpc('session/state', { sessionId })
  const prompt = { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: marker(id) + '\n' + text }] }
  const active = fixture.prepare(id, kind, Math.ceil(idleMs / 8))
  const start = Date.now()
  const send = async () => assert.equal((await rpc('session/prompt', prompt)).accepted, true)
  await Promise.all(Array.from({ length: kind === 'same-id' ? 3 : 1 }, send))
  if (cancel) {
    await bounded(active.received.promise, 15_000)
    if (kind === 'cancel-stream') await delay(240)
    if (kind === 'cancel-backoff') {
      const deadline = Date.now() + 4_000
      while (!(await eventsSince(cursor)).some(event => event.type === 'llm/retry')) {
        assert.ok(Date.now() < deadline, 'Expected a visible rate-limit countdown')
        await delay(60)
      }
    }
    assert.equal((await rpc('session/cancel', { sessionId })).accepted, true)
    await bounded(active.closed.promise, 5_000)
  }
  const waited = await waitForTurn(cursor, start + idleMs * 2 + 45_000)
  assert.equal(waited.reason, 'idle', id)
  assert.equal(waited.state.running, false, id)
  assert.deepEqual(waited.state.queue, [], id)
  if (kind === 'same-id') {
    await send()
    await delay(600)
    assert.equal((await rpc('session/state', { sessionId })).running, false)
  }
  const events = await eventsSince(cursor)
  const ofType = type => events.filter(event => event.type === type).map(event => event.data)
  const terminal = ofType('turn/end')
  const outcome = terminal[0]?.reason
  const attempts = fixture.calls.filter(call => call.id === id)
  const retries = ofType('llm/retry').map(data => data.failure.code)
  const stream = ofType('assistant/attempt').flatMap(data => data.stream)
  const sample = { id, kind, durationMs: Date.now() - start, requests: attempts.length,
    bytes: attempts[0]?.bytes, end: outcome?.kind, error: outcome?.error?.code, retries }
  report.samples.push(sample)
  if (kind !== 'normal' || report.samples.length % 16 === 0) console.log(JSON.stringify(sample))
  assert.deepEqual(fixture.errors, [], id)
  assert.equal(terminal.length, 1, id)
  assert.equal(outcome.kind, error ? 'error' : cancel ? 'aborted' : capped ? 'max-tokens' : 'completed', id)
  assert.equal(outcome.error?.code, error, id)
  assert.equal(ofType('user/message').filter(data => data.source?.kind === 'user').length, 1, id)
  assert.equal(attempts.length, retry || write ? 2 : 1, id)
  for (const call of attempts) {
    assert.ok(call.firstTurn, id + ' lost the start of the conversation')
    assert.equal(call.copies, 1, id + ' duplicated history')
    if (kind !== 'normal') assert.ok(call.bytes > 6000 * turns, id + ' history is too short')
  }
  if (kind === 'cancel-backoff') {
    assert.deepEqual(retries, ['RATE_LIMIT'])
    assert.equal(ofType('llm/retry-started').length, 0)
    assert.equal(attempts[0].closedEarly, false)
  } else assert.deepEqual(retries, retry ? [retry] : [], id)
  if (retry) assert.equal(attempts[0].digest, attempts[1].digest, id)
  if ((cancel && kind !== 'cancel-backoff') || error === 'TIMEOUT') assert.equal(attempts[0].closedEarly, true, id)
  if (error === 'TIMEOUT' || kind === 'slow') assert.ok(sample.durationMs >= idleMs - 100, id)
  if (['reset', 'eof', 'done-only', 'stall', 'missing-done', 'malformed', 'after-write', 'tool-tail', 'tool-no-id', 'tool-mixed'].includes(kind)) {
    assert.equal(stream.flatMap(row => row.texts ?? []).join(''), partial, id + ' lost the first reply')
  }
  if (kind.startsWith('usage-')) {
    const usage = stream.find(row => row.type === 'chunk' && row.chunk.type === 'usage')?.chunk.usage
    assert.equal(usage?.outputTokens, kind === 'usage-zero' ? 0 : 7, id)
  }
  if (kind === 'tool-missing' || kind === 'tool-tail') {
    assert.match(outcome.error?.message ?? '', /工具调用/u, id)
    assert.equal(ofType('assistant/message').length, 0, id)
  }
  if (kind === 'reasoning') assert.ok(stream.some(row => row.type === 'reasoning-chunks'))
  if (kind === 'burst-eof') assert.equal(stream.flatMap(row => row.texts ?? []).join(''), burst.join(''))
  if (kind === 'tool-args') assert.ok(stream.some(row => row.type === 'tool-call-chunks'))
  assert.equal(ofType('tool/call').length, write ? 1 : 0, id)
  assert.equal(ofType('tool/result').length, write ? 1 : 0, id)
  if (write) {
    assert.equal(ofType('tool/result')[0].message.isError, false)
    assert.ok(attempts[1].toolResult)
    assert.notEqual(attempts[0].digest, attempts[1].digest)
    writes++
  }
  if (kind === 'reason-stop' || kind === 'space-stop') {
    assert.match(outcome.error?.message ?? '', /可显示的正文/u)
    assert.equal(ofType('assistant/message').length, 0, id)
  }
  if (!cancel && !error) {
    const messages = ofType('assistant/message')
    assert.equal(messages.length, 1, id)
    const result = messages[0].message.content.map(block => block.text ?? '').join('')
    if (capped) {
      const last = messages[0].stream.at(-1)?.chunk
      assert.equal(last?.reason?.kind, 'max-tokens', id)
      assert.ok(last.reason.maxTokens > 0 && last.reason.maxTokens < profile.models[0].maxTokens, id)
      sample.outputCap = last.reason.maxTokens
      assert.equal(ofType('assistant/attempt').length, 0, id)
      if (kind === 'cap-text') assert.equal(result, partial, id)
      if (kind === 'cap-usage') assert.equal(messages[0].usage.outputTokens, 7, id)
      if (kind === 'cap-reasoning') assert.ok(messages[0].message.content.some(block => block.type === 'reasoning'), id)
      if (kind === 'cap-tool') assert.equal(messages[0].message.content.some(block => block.type === 'tool-call'), false, id)
    } else if (kind === 'thought-text') {
      assert.deepEqual(messages[0].message.content.map(block => [block.type, block.text]), [
        ['reasoning', 'Synthetic reasoning'], ['text', 'Completed ' + id],
      ], id)
    } else if (kind === 'slow') assert.equal(result, Array.from({ length: 12 }, (_, i) => '连续片段 ' + i).join('\n') + '\n')
    else if (kind === 'burst') assert.equal(result, burst.join(''))
    else if (kind === 'segmented') assert.equal(result, '分段传输')
    else if (kind === 'same-id') assert.equal(result, 'One user message')
    else assert.equal(result, 'Completed ' + id)
  }
}

try {
  const url = new URL(await controller.start())
  assert.equal(url.hostname, '127.0.0.1')
  origin = url.origin
  const handoff = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  cookie = handoff.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  await handoff.body?.cancel()
  const { workspace } = await rpc('workspace/create', { path: project })
  sessionId = (await rpc('session/create', { workspaceId: workspace.workspaceId, agentPreset: 'standard' })).sessionId
  for (let i = 0; i < turns; i++) {
    await submit('seed-' + i, 'normal', ('Synthetic row ' + i + ' red blue green sample. ').repeat(168))
  }
  for (let i = 1; i <= rounds; i++) {
    for (const kind of scenarioIds) {
      const id = kind + '-' + i
      await submit(id, kind)
      await submit('follow-' + id)
    }
  }
  const effect = await readFile(join(project, fileName), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  assert.equal(effect, (line + '\n').repeat(writes))
  report.writes = writes
  assert.equal(fixture.calls.length, report.samples.reduce((total, sample) => total + sample.requests, 0))
  assert.ok(fixture.auxiliary.catalog >= 1)
  assert.deepEqual(fixture.errors, [])
  const auditRows = (await readFile(audit, 'utf8')).trim().split('\n').map(row => JSON.parse(row))
  assert.ok(auditRows.length > 0 && auditRows.every(row => row.type === 'loaded'), 'Detected a non-loopback connection')
  report.passed = true
} finally {
  try { await controller.stop() }
  finally {
    await fixture.close()
    report.finishedAt = new Date().toISOString()
    await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  }
}
console.log('Verified %d scenarios, %d turns and %d local model POSTs', scenarioIds.length * rounds, report.samples.length, fixture.calls.length)
