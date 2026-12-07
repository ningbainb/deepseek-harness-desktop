import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { stringify } from 'yaml'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { createSettingsRpcRequest } from './verify-runtime-settings-reload.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'dsh-value-mode-routing-'))
const home = join(root, 'dsh-home')
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
const provider = 'value-routing-fixture'
const verifyUsageMetering = process.argv.includes('--verify-usage-metering')
const verifyExpertTerminal = process.argv.includes('--verify-expert-terminal')
const fixtureUsage = {
  prompt_tokens: 31, completion_tokens: 11, total_tokens: 42,
  prompt_tokens_details: { cached_tokens: 7, cache_write_tokens: 3 },
  completion_tokens_details: { reasoning_tokens: 4 },
}
const checks = [
  { model: 'native', effort: 'max', prompt: 'Check the ordinary model effort.', reply: 'Ordinary max verified.' },
  { model: 'controller', effort: 'high', prompt: 'Check the Value Mode effort.', reply: 'Value Mode fallback verified.' },
  { model: 'controller', effort: 'max', prompt: 'Check max on the resumed Value Mode model.', reply: 'Resumed Value Mode max verified.' },
]
const withoutUsage = {
  model: 'controller', effort: 'max',
  prompt: 'Check a reply from a provider without usage counters.', reply: 'Reply without meters verified.',
}
const recoveredRecommendation = [
  '### Recommendations', 'Keep `##` in the synthetic example.', '```markdown', '## Risks', 'Example section.', '```',
  'Preserve this final instruction.',
].join('\n')
const expertChecks = [
  { model: 'controller', effort: 'max', prompt: 'Check a rejected expert consultation.', reply: 'Expert fallback verified.',
    question: 'Fixture expert rejection', outcome: 'rejected' },
  { model: 'controller', effort: 'max', prompt: 'Check expert consultation after a rejection.', reply: 'Expert recovery verified.',
    question: 'Fixture expert recovery', outcome: 'recovered', expectedAdvice: recoveredRecommendation,
    advice: 'Recovered expert analysis detail. '.repeat(18) + '\n' + recoveredRecommendation + '\n\n### Verification\nCheck the final example.' },
  { model: 'controller', effort: 'max', prompt: 'Hold an expert consultation in the first session.', reply: 'Held consultation verified.',
    question: 'Fixture expert held consultation', outcome: 'held', advice: 'Held expert advice.' },
  { model: 'controller', effort: 'max', prompt: 'Consult the expert from a different session.', reply: 'Independent consultation verified.',
    question: 'Fixture expert parallel consultation', outcome: 'parallel', advice: 'Independent expert advice.' },
  { model: 'controller', effort: 'max', prompt: 'Check a second consultation in the same turn.', reply: 'Turn allowance verified.',
    question: 'Fixture expert allowance', outcome: 'capped', advice: 'Allowed expert advice.' },
]
const pendingChecks = [...checks, ...(verifyUsageMetering ? [withoutUsage] : []), ...(verifyExpertTerminal ? expertChecks : [])]
const expertTrips = []
const expertResults = []
const heldExpertStarted = Promise.withResolvers()
const releaseHeldExpert = Promise.withResolvers()
const observed = new Map()
let fixtureFailure
const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end()
    return
  }
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const completion = { id: randomUUID(), model: body.model }
    const expert = verifyExpertTerminal && expertChecks.find(item => body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes('Question: ' + item.question)))
    if (expert) {
      assert.equal(body.model, expert.model)
      assert.equal(body.tools?.length ?? 0, 0)
      expertTrips.push(expert.outcome)
      if (expert.outcome === 'rejected') {
        response.writeHead(400, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { message: 'synthetic expert provider response detail', type: 'invalid_request_error' } }))
      } else {
        if (expert.outcome === 'held') {
          heldExpertStarted.resolve()
          await releaseHeldExpert.promise
        }
        writeFixtureCompletion(response, completion, { role: 'assistant', content: expert.advice }, 'stop')
      }
      return
    }
    const check = pendingChecks.findLast(item => body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes(item.prompt)))
    const actualTurn = check && body.tools?.length
    if (actualTurn) observed.set(check.prompt, { model: body.model, effort: body.reasoning_effort })
    if (actualTurn && check.question) {
      const name = 'consult_expert'
      const callId = 'expert-' + check.outcome
      assert.ok(body.tools.some(tool => tool.function?.name === name), name + ' must be available in the live session')
      const sendExpertCall = (id, question) => {
        const args = { purpose: 'debug', question, context: 'Synthetic expert tool regression.' }
        writeFixtureCompletion(response, completion, { role: 'assistant',
          tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        }, 'tool_calls')
      }
      const result = body.messages.find(message => message.role === 'tool' && message.tool_call_id === callId)
      if (!result) {
        sendExpertCall(callId, check.question)
        return
      }
      const content = typeof result.content === 'string' ? result.content : JSON.stringify(result.content)
      if (check.outcome === 'rejected') {
        assert.match(content, /Expert provider ended the response with an error/u)
        assert.doesNotMatch(content, /synthetic expert provider response detail/u)
      } else {
        assert.ok(content.includes(check.expectedAdvice ?? check.advice), content)
      }
      if (check.outcome === 'capped') {
        const secondCall = callId + '-second'
        const secondResult = body.messages.find(message => message.role === 'tool' && message.tool_call_id === secondCall)
        if (!secondResult) {
          sendExpertCall(secondCall, check.question + ' repeated')
          return
        }
        assert.match(JSON.stringify(secondResult.content), /Expert call limit \(1\) for this turn reached/u)
      }
      expertResults.push(check.outcome)
    }
    writeFixtureCompletion(response, completion,
      { role: 'assistant', content: check?.reply ?? 'Fixture ready.' }, 'stop',
      verifyUsageMetering && actualTurn && check !== withoutUsage ? fixtureUsage : undefined)
  } catch (error) {
    fixtureFailure ??= error
    response.writeHead(400).end()
  }
})

let app
let failed = false
async function launch() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|XDG_|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)
    && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 120_000,
    env: { ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_VALUE_ROUTING_FIXTURE_KEY: 'synthetic-value-routing-key' },
  })
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  return page
}

async function submitPrompt(page, sessionId, check) {
  const accepted = await rpc(page, 'session/prompt', { sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: check.prompt }] })
  assert.equal(accepted.accepted, true)
}

async function expectReply(page, sessionId, check) {
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  await conversation.getByText(check.reply, { exact: true }).waitFor({ timeout: 25_000 })
  assert.deepEqual(observed.get(check.prompt), { model: check.model, effort: check.effort })
}

async function prompt(page, sessionId, check) {
  await submitPrompt(page, sessionId, check)
  await expectReply(page, sessionId, check)
}

async function verifyIndependentConsultation(page, workspaceId, sessionId, held, parallel) {
  const peer = await rpc(page, 'session/create', { workspaceId, agentPreset: 'value-mode' })
  assert.equal(peer.agentPreset, 'value-mode')
  assert.notEqual(peer.sessionId, sessionId)
  await rpc(page, 'session/selectModel', { sessionId: peer.sessionId, provider, model: 'native', reasoningEffort: 'max' })
  await submitPrompt(page, sessionId, held)
  let timer
  try {
    await Promise.race([
      heldExpertStarted.promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('First session did not reach its expert')), 25_000) }),
    ])
    await navigateNativeBrowserSession(await app.browserWindow(page), peer.sessionId)
    await prompt(page, peer.sessionId, parallel)
    assert.ok(!expertResults.includes(held.outcome))
  } finally {
    clearTimeout(timer)
    releaseHeldExpert.resolve()
  }
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  await expectReply(page, sessionId, held)
}

try {
  await Promise.all([home, userData, workspace].map(path => mkdir(path, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: 'native', reasoningEffort: 'max' },
    'llm-pi-ai': { providers: { [provider]: {
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      apiKeyEnv: 'DSH_VALUE_ROUTING_FIXTURE_KEY', api: 'openai-completions', displayName: 'Value Routing Fixture',
      reasoning: 'high',
      models: [
        { id: 'native', name: 'Native Max', reasoningEfforts: { high: 'high', max: 'max' } },
        { id: 'controller', name: 'Value Controller', reasoningEfforts: { high: 'high' } },
        { id: 'worker', name: 'Value Worker', reasoningEfforts: { high: 'high' } },
      ],
    } } },
  }))
  await writeFile(join(home, 'cordis.patch.yml'), stringify([{
    id: 'ui-value-mode',
    config: { enabled: true, maxExpertCallsPerTurn: 1,
      expert: { provider, model: 'controller', reasoningEffort: 'max' }, executor: { provider, model: 'worker' } },
  }]))
  const page = await launch()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  let valueSessionId
  for (const [index, agentPreset] of ['standard', 'value-mode'].entries()) {
    const created = await rpc(page, 'session/create', { workspaceId, agentPreset })
    assert.equal(created.agentPreset, agentPreset)
    await rpc(page, 'session/selectModel', { sessionId: created.sessionId, provider, model: 'native', reasoningEffort: 'max' })
    await navigateNativeBrowserSession(await app.browserWindow(page), created.sessionId)
    await prompt(page, created.sessionId, checks[index])
    if (agentPreset === 'value-mode') valueSessionId = created.sessionId
  }
  assert.ok(valueSessionId)
  const update = createSettingsRpcRequest('settings/mutate', {
    ns: 'llm-pi-ai',
    ops: [{ op: 'set', path: ['providers', provider, 'models', '1', 'reasoningEfforts', 'max'], value: 'max' }],
  })
  const changed = await page.evaluate(async request => {
    const response = await fetch('/api/' + request.method, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
    return (await response.json()).result
  }, update)
  assert.equal(changed?.ok, true, JSON.stringify(changed))
  assert.equal(changed.value.value.providers[provider].models[1].reasoningEfforts.max, 'max')
  await closeIsolatedElectron(app)
  app = undefined
  const resumed = await launch()
  await navigateNativeBrowserSession(await app.browserWindow(resumed), valueSessionId)
  await prompt(resumed, valueSessionId, checks[2])
  if (verifyUsageMetering) await prompt(resumed, valueSessionId, withoutUsage)
  const usage = verifyUsageMetering ? await waitForAsyncPageFunction(resumed, async expected => {
    const response = await fetch('/api/live-stats/stats')
    if (!response.ok) throw new Error('Usage stats are unavailable')
    const { stats } = await response.json()
    const coverage = stats?.usageCoverage
    if (!coverage || coverage.providerTokens < expected || coverage.estimatedTokens === 0) return undefined
    return {
      providerTokens: coverage.providerTokens,
      estimatedTokens: coverage.estimatedTokens,
      cacheReadTokens: stats.recentDays.reduce((sum, day) => sum + day.cacheReadTokens, 0),
      cacheWriteTokens: stats.recentDays.reduce((sum, day) => sum + day.cacheWriteTokens, 0),
      reasoningReported: Object.hasOwn(coverage, 'reasoningTokens'),
    }
  }, checks.length * fixtureUsage.total_tokens, { timeout: 30_000, polling: 200 }) : undefined
  if (usage) {
    const { estimatedTokens, ...reported } = usage
    assert.ok(estimatedTokens > 0)
    assert.deepEqual(reported, { providerTokens: 126, cacheReadTokens: 21, cacheWriteTokens: 9, reasoningReported: false })
  }
  if (verifyExpertTerminal) {
    const [rejected, recovered, held, parallel, capped] = expertChecks
    await prompt(resumed, valueSessionId, rejected)
    await prompt(resumed, valueSessionId, recovered)
    await verifyIndependentConsultation(resumed, workspaceId, valueSessionId, held, parallel)
    await prompt(resumed, valueSessionId, capped)
    assert.deepEqual(expertTrips, ['rejected', 'recovered', 'held', 'parallel', 'capped'])
    assert.deepEqual(expertResults, ['rejected', 'recovered', 'parallel', 'held', 'capped'])
  }
  if (fixtureFailure) throw fixtureFailure
  console.log(JSON.stringify({ passed: true, checks: [...observed.values()], ...(usage === undefined ? {} : { usage }),
    ...(verifyExpertTerminal ? { expertTrips, expertResults, expertTurnAllowance: 1 } : {}) }))
} catch (error) {
  failed = true
  const log = await readFile(resolve(userData, 'logs/runtime.log'), 'utf8').catch(() => '')
  for (const line of log.split(/\r?\n/u).filter(line => /agent\/request proposed|UNSUPPORTED_REASONING_EFFORT/u.test(line)).slice(-5)) {
    console.error(line)
  }
  console.error('Provider calls:', JSON.stringify([...observed.values()]))
  throw fixtureFailure ?? error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    if (failed) {
      const sessions = join(home, 'sessions')
      for (const file of await readdir(sessions, { recursive: true }).catch(() => [])) {
        if (!file.endsWith('.jsonl.zstd')) continue
        try {
          const bytes = await readFile(join(sessions, file))
          const entries = zstdDecompressSync(bytes).toString().trim().split('\n').map(line => JSON.parse(line))
          for (const entry of entries) {
            if (entry.type === 'turn/end' && entry.data.reason?.kind === 'error') console.error(entry.data.reason.error)
          }
        } catch {
          // The original failure remains authoritative if the session did not flush a complete frame.
        }
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
