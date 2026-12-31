import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { stringify } from 'yaml'
import { desktopProfileDirectory } from '../src/desktop-profile-identity.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { hasPromptPilotInstruction } from './conversation-import-provider-fixture.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, openDockSetting } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron, ownedProcessIds, ownedProcessesStopped } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const appDir = join(import.meta.dirname, '..')
const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-value-mode-delegation-')))
const [home, userData, userHome, appData, localAppData, workspace] =
  ['dsh-home', 'user-data', 'user-home', 'app-data', 'local-app-data', 'workspace'].map(path => join(root, path))
const budgetFile = join(desktopProfileDirectory(home), 'state', 'value-mode', 'subagent-budget.sqlite')
const provider = 'value-delegation-fixture'
const fixtureKey = 'synthetic-value-delegation-key'
const historyMarker = 'Earlier-parent-only-note-29c7'
const simplePrompt = `What is 2 + 3? Unrelated note for a later turn: ${historyMarker}.`
const simpleReply = '2 + 3 = 5.'
const parallelPrompt = 'Audit the north and south ledgers independently, then report the total with both sources.'
const expectedReply = 'Verified total: 19 (north-ledger: 7, south-ledger: 12).'
const budgetPrompt = 'Recheck both ledgers with parallel workers and report whether they finish within the request limit.'
const budgetReply = 'Both parallel workers stopped at the request limit. The follow-up delegation was rejected.'
const interruptedPrompt = 'Start a worker to verify the south ledger during the restart check.'
const freshPrompt = 'Start a new worker to verify the north ledger once more.'
const freshReply = 'Fresh turn verified follow-up-ledger: 7 (north-proof-417).'
const requestLimit = 4
const restartedRequestLimit = 2
const fixtureUsage = { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 }
const workerTariff = {
  provider, model: 'worker', currency: 'USD',
  uncachedInputPerMillion: '0.25', cacheReadPerMillion: '0.04', cacheWritePerMillion: '0.35', outputPerMillion: '0.75',
}
const restartedWorkerTariff = { ...workerTariff, uncachedInputPerMillion: '2.5', outputPerMillion: '5.125' }
const otherTariffs = [
  { ...workerTariff, provider: `${provider}-other`, currency: 'EUR' },
  { ...workerTariff, model: 'controller', currency: 'JPY' },
]
const statusTool = 'value_mode_status'
const budgetStatus = {
  name: 'limited-status',
  prompt: 'Report the configured Value Mode cost estimate for the limited audit.',
  reply: 'Read Value Mode status for the limited audit.',
  cost: { requestCount: 4, pricedRequests: 4, unknownRequests: 0, estimates: [{ currency: 'USD', amount: '0.000029' }] },
}
const interruptedStatus = {
  name: 'interrupted-status',
  prompt: 'Report the configured Value Mode cost estimate for the interrupted audit.',
  reply: 'Read Value Mode status for the interrupted audit.',
  cost: { requestCount: 1, pricedRequests: 0, unknownRequests: 1, estimates: [] },
}
const freshStatus = {
  name: 'fresh-status',
  prompt: 'Report the configured Value Mode cost estimate for the new audit.',
  reply: 'Read Value Mode status for the new audit.',
  cost: { requestCount: 2, pricedRequests: 2, unknownRequests: 0, estimates: [{ currency: 'USD', amount: '0.0001165' }] },
}
const usageCostBeforeRestart = {
  requestCount: 8, pricedRequests: 8, unknownRequests: 0, estimates: [{ currency: 'USD', amount: '0.000058' }],
}
const usageCostAfterRestart = { ...usageCostBeforeRestart, requestCount: 9, unknownRequests: 1 }
const usageCostAfterFreshTurn = {
  requestCount: 11, pricedRequests: 10, unknownRequests: 1, estimates: [{ currency: 'USD', amount: '0.0001745' }],
}
const limitCode = 'VALUE_MODE_SUBAGENT_REQUEST_LIMIT'
const tasks = [
  { name: 'north-ledger', file: 'north.txt', quantity: 7, evidence: 'north-proof-417' },
  { name: 'south-ledger', file: 'south.txt', quantity: 12, evidence: 'south-proof-693' },
].map(task => ({
  ...task,
  description: `Audit ${task.name} quantity`,
  prompt: `Goal: verify the quantity in ${task.file}. Input: line 1 of ${task.file}. `
    + 'Scope and permission: read-only. Budget: one file read. Acceptance: return the quantity and its evidence code.',
}))
const [held, independent] = tasks
const budgetTasks = tasks.map(task => ({
  ...task,
  name: `limited-${task.name}`,
  description: `Compare two readings of ${task.file}`,
  prompt: `Read ${task.file} twice, then compare the quantity and evidence. Scope and permission: read-only.`,
}))
const afterLimitTask = {
  ...held,
  name: 'after-limit-ledger',
  description: 'Check whether another worker can verify the north ledger',
  prompt: 'After the parallel attempts, verify the quantity and evidence in north.txt. Scope and permission: read-only.',
}
const interruptedTask = {
  ...independent,
  name: 'interrupted-ledger',
  description: 'Check the south ledger before the restart',
  prompt: 'For the restart audit, check only south.txt. Scope and permission: read-only.',
}
const freshTask = {
  ...held,
  name: 'follow-up-ledger',
  description: 'Verify the north ledger in a new turn',
  prompt: 'For the new audit, read north.txt once and return its quantity and evidence. Scope and permission: read-only.',
}
const controllerTurns = [
  { name: 'parallel', prompt: parallelPrompt, tasks },
  { name: 'limited', prompt: budgetPrompt, tasks: budgetTasks },
  budgetStatus,
  { name: 'interrupted', prompt: interruptedPrompt, tasks: [interruptedTask] },
  interruptedStatus,
  { name: 'fresh', prompt: freshPrompt, tasks: [freshTask] },
  freshStatus,
]
const workerTasks = [...tasks, ...budgetTasks, afterLimitTask, interruptedTask, freshTask]
const heldStarted = Promise.withResolvers()
const releaseHeld = Promise.withResolvers()
const independentReceived = Promise.withResolvers()
const bothSecondRequests = Promise.withResolvers()
const interruptedStreamStarted = Promise.withResolvers()
const interruptedStreamClosed = Promise.withResolvers()
const interruptedControllerWaiting = Promise.withResolvers()
const fixtureFailure = Promise.withResolvers()
let providerFailure, report
let predictionRequests = 0
const trace = []
const reports = new Map()
const workerRequests = new Map()
const waits = new Map()
let simpleRequests = 0
let interruptedControllerRequests = 0

function contentText(content) {
  return typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n')
}

function toolCall(id, name, args, index = 0) {
  return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

function startWorker({ name, description, prompt }, index) {
  return toolCall('start-' + name, 'subagent', { description, name, prompt }, index)
}

function failedNotice(task) {
  return `Background subagent ${task.name} failed before it finished.`
}

const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
  try {
    assert.equal(request.headers.authorization, 'Bearer ' + fixtureKey)
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString())
    const completion = { id: randomUUID(), model: body.model }
    const usage = body.model === 'worker' ? fixtureUsage : undefined
    const reply = content => writeFixtureCompletion(response, completion, { role: 'assistant', content }, 'stop', usage)
    const call = toolCalls => writeFixtureCompletion(response, completion, { role: 'assistant', tool_calls: toolCalls }, 'tool_calls', usage)
    const users = body.messages.filter(message => message.role === 'user').map(message => contentText(message.content))
    const tools = body.tools?.map(entry => entry.function?.name) ?? []
    const toolResult = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
    if (!tools.length && users.some(text => text.startsWith('Generate the session title from this JSON array of human messages:'))) {
      return reply('Synthetic ledger audit')
    }

    // Prompt Pilot independently asks for a draft after a completed turn.
    // Only its pinned system instruction identifies that separate request.
    if (hasPromptPilotInstruction(body)) {
      assert.equal(body.model, 'controller')
      assert.equal(tools.length, 0)
      assert.deepEqual(body.messages.map(message => message.role), ['system', 'user'])
      predictionRequests++
      return reply('Check the totals again.')
    }

    const task = workerTasks.find(item => users.some(text => text.includes(item.prompt)))
    if (task) {
      const requestNumber = (workerRequests.get(task.name) ?? 0) + 1
      workerRequests.set(task.name, requestNumber)
      assert.notEqual(task, afterLimitTask, 'the worker started after exhaustion reached the provider')
      assert.ok(requestNumber <= 2, `${task.name} sent an unexpected third provider request`)
      assert.equal(body.model, 'worker', `${task.name} must use the configured worker model`)
      assert.ok(!body.messages.some(message => contentText(message.content).includes(historyMarker))
        && !users.some(text => controllerTurns.some(turn => text.includes(turn.prompt))),
        `${task.name} received parent conversation history`)
      assert.ok(tasks.every(other => other.file === task.file || !users.some(text => text.includes(other.file))),
        `${task.name} received its sibling's task`)
      if (task === interruptedTask) {
        assert.equal(requestNumber, 1, 'the interrupted worker must make exactly one request across both Hosts')
        response.once('close', interruptedStreamClosed.resolve)
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        const chunk = {
          ...completion, object: 'chat.completion.chunk', created: 0,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Inspecting the south ledger.' }, finish_reason: null }],
        }
        response.write(`data: ${JSON.stringify(chunk)}\n\n`)
        interruptedStreamStarted.resolve(response)
        return
      }
      const readId = 'read-' + task.name
      const result = toolResult(readId)
      const read = id => {
        assert.ok(tools.includes('read'), 'the worker must use the live SDK read tool')
        return call([toolCall(id, 'read', { file_path: task.file, offset: 1, limit: 1 })])
      }
      assert.equal(requestNumber, result ? 2 : 1, `${task.name} must advance through its read result`)
      if (!result) {
        if (tasks.includes(task)) trace.push(`started:${task.name}`)
        if (task === held) {
          heldStarted.resolve()
          await releaseHeld.promise
        }
        return read(readId)
      }
      if (task === independent) await heldStarted.promise
      const parsed = /quantity=(\d+) evidence=([a-z0-9-]+)/u.exec(contentText(result.content))
      assert.ok(parsed, `${task.name} did not receive a readable ledger row: ${contentText(result.content)}`)
      const quantity = Number(parsed[1])
      assert.deepEqual([quantity, parsed[2]], [task.quantity, task.evidence])
      if (budgetTasks.includes(task)) {
        // Release neither second response until both workers have spent two requests.
        if (budgetTasks.every(item => workerRequests.get(item.name) === 2)) bothSecondRequests.resolve()
        await bothSecondRequests.promise
        return read('read-again-' + task.name)
      }
      const text = `${task.name}: ${quantity} (${parsed[2]})`
      reports.set(task.name, { quantity, text })
      if (tasks.includes(task)) trace.push(`finished:${task.name}`)
      return reply(text)
    }

    assert.equal(body.model, 'controller', 'parent requests must use the configured controller')
    assert.ok(users.some(text => text.includes(historyMarker)), 'the earlier parent turn must still be visible to the controller')
    const turn = controllerTurns.findLast(item => users.some(text => text.includes(item.prompt)))
    if (!turn) {
      simpleRequests++
      return reply(simpleReply)
    }
    if (turn.cost) {
      const id = `status-${turn.name}`
      assert.ok(tools.includes(statusTool), 'Value Mode status must be available to the live local controller')
      if (toolResult(id)) return reply(turn.reply)
      return call([toolCall(id, statusTool, {})])
    }
    const interruptedTurn = turn.prompt === interruptedPrompt
    const interruptedNotice = interruptedTurn && users.some(text => text.includes(failedNotice(interruptedTask))
      || text.includes(`Background subagent ${interruptedTask.name} was stopped before it finished.`))
    if (interruptedTurn && !interruptedNotice) interruptedControllerRequests++

    const receipts = turn.tasks.map(item => toolResult('start-' + item.name))
    if (receipts.every(receipt => receipt === undefined)) {
      for (const name of ['subagent', 'subagent_fork']) assert.ok(tools.includes(name), `${name} must be available in normal mode`)
      return call(turn.tasks.map(startWorker))
    }
    for (const [index, item] of turn.tasks.entries()) {
      assert.ok(contentText(receipts[index]?.content).includes(`started subagent ${item.name}`), `missing ${item.name} activation`)
    }
    const budgetTurn = turn.prompt === budgetPrompt
    const hasFailed = item => users.some(text => text.includes(failedNotice(item)))
    const received = turn.tasks.filter(item => {
      if (budgetTurn) return hasFailed(item)
      if (interruptedTurn) return interruptedNotice
      const report = reports.get(item.name)
      return report && users.some(text => text.includes(`Background subagent ${item.name} finished`) && text.includes(report.text))
    })
    if (received.includes(independent) && !received.includes(held)) independentReceived.resolve()
    if (received.length === turn.tasks.length) {
      if (budgetTurn) {
        const followUp = toolResult('start-' + afterLimitTask.name)
        if (!followUp) return call([startWorker(afterLimitTask)])
        assert.ok(contentText(followUp.content).includes(limitCode), 'the controller must see the stable late-spawn denial code')
        return reply(budgetReply)
      } else if (interruptedTurn) {
        return reply('The interrupted worker stopped before completing its audit.')
      } else if (turn.prompt === freshPrompt) {
        return reply(`Fresh turn verified ${reports.get(freshTask.name).text}.`)
      } else {
        const total = received.reduce((sum, item) => sum + reports.get(item.name).quantity, 0)
        const sources = received.map(item => `${item.name}: ${reports.get(item.name).quantity}`).join(', ')
        return reply(`Verified total: ${total} (${sources}).`)
      }
    }
    assert.ok(tools.includes('wait_agent'), 'the official controller inbox-wait tool must be available')
    const waitCount = (waits.get(turn.name) ?? 0) + 1
    waits.set(turn.name, waitCount)
    assert.ok(waitCount <= turn.tasks.length, 'controller did not receive its settlement notices')
    if (interruptedTurn) interruptedControllerWaiting.resolve()
    return call([toolCall(`wait-${turn.name}-${waitCount}`, 'wait_agent', { timeout_ms: 20_000 })])
  } catch (error) {
    providerFailure ??= error
    fixtureFailure.resolve(error)
    response.writeHead(500).end()
  }
})

async function watch(action, label) {
  let timer
  try {
    return await Promise.race([
      action, fixtureFailure.promise.then(error => { throw error }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), 30_000) }),
    ])
  } finally { clearTimeout(timer) }
}

async function sessionEvents(page, address, throughSeq) {
  const { records } = await rpc(page, 'session/events', { address, throughSeq, maxMessages: 40 })
  return records.map(({ event }) => event)
}

async function submit(page, sessionId, text) {
  const accepted = await rpc(page, 'session/prompt', {
    sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }],
  })
  assert.equal(accepted.accepted, true)
}

async function assertCostStatus(page, sessionId, conversation, turn) {
  const before = readBudget(sessionId)
  const { cursor } = await rpc(page, 'session/state', { sessionId })
  await submit(page, sessionId, turn.prompt)
  await watch(conversation.getByText(turn.reply, { exact: true }).waitFor(), `missing controller reply: ${turn.reply}`)
  const settled = await rpc(page, 'session/wait', { sessionId, afterSeq: cursor, timeoutMs: 15_000 })
  assert.equal(settled.reason, 'idle')
  const events = (await sessionEvents(page, { kind: 'session', sessionId }, settled.state.cursor)).filter(event => event.seq > cursor)
  const calls = events.filter(event => event.type === 'tool/call')
  assert.deepEqual(calls.map(event => event.data.name), [statusTool])
  const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === calls[0].data.callId)
  const statusText = contentText(result?.data.message.content)
  assert.ok(result && !result.data.message.isError, `Value Mode status failed: ${statusText}`)
  const status = JSON.parse(statusText)
  assert.equal(status.selected, true)
  assert.equal(status.enabled, true)
  assert.equal(status.configured, true)
  assert.equal(status.usage.coverage, 'committed-since-open')
  assert.deepEqual(status.latestDelegatedCost, {
    coverage: 'latest-delegated-task', source: 'configured-route-estimate', ...turn.cost,
  }, `${turn.name} must report the latest delegated task estimate`)
  const after = readBudget(sessionId)
  assert.deepEqual(after.tasks.filter(row => row.taskId !== after.current), before.tasks,
    'reading status must preserve prior budget groups')
  assert.deepEqual(after.relays, before.relays, 'reading status must preserve worker relays')
  assert.deepEqual(after.requests, before.requests, 'reading status must preserve worker admissions and receipts')
  return { cost: status.latestDelegatedCost, budget: after }
}

async function assertUsageCost(page, sessionId, expected, path = '/api/live-stats/stats?delegatedCost=1') {
  const response = await page.evaluate(async path => {
    const reply = await fetch(path, { headers: { accept: 'application/json' } })
    return { status: reply.status, cacheControl: reply.headers.get('cache-control'), text: await reply.text() }
  }, path)
  assert.equal(response.status, 200)
  assert.equal(response.cacheControl, 'no-store', 'owner estimates must remain private to this request')
  for (const secret of [fixtureKey, sessionId, historyMarker, parallelPrompt]) {
    assert.ok(!response.text.includes(secret), 'usage stats must omit credentials and raw conversation details')
  }
  const payload = JSON.parse(response.text)
  assert.equal(payload.ok, true)
  assert.ok(Array.isArray(payload.stats?.recentDays), 'the existing usage series must remain available')
  assert.deepEqual(payload.delegatedCost, expected, 'Usage Center must aggregate all owned delegated receipts with their original tariffs')
  return payload.delegatedCost
}

async function assertDisplayedUsageCost(view) {
  await view.locator('[data-dsh-plugin="usage"]').waitFor({ timeout: 30_000 })
  const costSummary = view.getByTestId('delegated-cost-summary')
  await costSummary.getByText('USD 0.0001745', { exact: true }).waitFor({ timeout: 30_000 })
  await Promise.all([
    costSummary.getByText(/^(?:请求总数|Total requests) 11$/u).waitFor({ timeout: 30_000 }),
    costSummary.getByText(/^(?:已估算|Estimated) 10$/u).waitFor({ timeout: 30_000 }),
    costSummary.getByText(/^(?:费用未知|Unknown cost) 1$/u).waitFor({ timeout: 30_000 }),
  ])
  return costSummary.innerText()
}

function readBudget(sessionId) {
  const db = new DatabaseSync(budgetFile, { readOnly: true, timeout: 2_000 })
  try {
    db.exec('BEGIN')
    const rows = sql => db.prepare(sql).all(sessionId).map(row => ({ ...row }))
    const current = db.prepare('SELECT task_id FROM subagent_budget_current WHERE controller_id = ?').get(sessionId)?.task_id
    const tasks = rows(`SELECT task_id AS taskId, turn, request_limit AS requestLimit
      FROM subagent_budget_tasks WHERE controller_id = ? ORDER BY turn, task_id`)
    const relays = rows(`SELECT task_id AS taskId, child_id AS childId, relay_id AS relayId, parent_id AS parentId
      FROM subagent_budget_relays WHERE controller_id = ? ORDER BY task_id, child_id, relay_id`)
    const requests = rows(`SELECT task_id AS taskId, request_id AS requestId, child_id AS childId,
        worker_turn AS workerTurn, step, provider, model, outcome, input_tokens AS inputTokens,
        output_tokens AS outputTokens, total_tokens AS totalTokens, cache_read_tokens AS cacheReadTokens,
        cache_write_tokens AS cacheWriteTokens, reasoning_tokens AS reasoningTokens, tariff_json AS tariffJson
      FROM subagent_budget_requests WHERE controller_id = ? ORDER BY task_id, child_id, worker_turn, step, request_id`)
    return { current, tasks, relays, requests }
  } finally {
    db.close()
  }
}

function budgetGroup(snapshot, sessionId, { turn, limit, workers }) {
  const tasks = snapshot.tasks.filter(row => row.turn === turn)
  assert.equal(tasks.length, 1, `durable task groups for controller turn ${turn}`)
  const [{ taskId, requestLimit }] = tasks
  assert.equal(requestLimit, limit, `original request limit for controller turn ${turn}`)
  const relays = snapshot.relays.filter(row => row.taskId === taskId)
  assert.deepEqual(relays.map(row => row.childId).sort(), workers.map(worker => worker.childSessionId).sort())
  assert.ok(relays.every(row => row.parentId === sessionId && row.relayId.length > 0), 'SDK relay ownership must persist')

  const requests = snapshot.requests.filter(row => row.taskId === taskId)
  assert.equal(requests.length, workers.reduce((sum, worker) => sum + worker.providerRequests, 0),
    `durable admissions for controller turn ${turn}`)
  assert.equal(new Set(requests.map(row => row.requestId)).size, requests.length, 'every admission needs its own request identity')
  for (const { childSessionId, providerRequests } of workers) {
    const childRequests = requests.filter(row => row.childId === childSessionId)
    assert.equal(childRequests.length, providerRequests, `durable admissions for worker ${childSessionId}`)
    for (const row of childRequests) {
      assert.ok(row.requestId.length > 0)
      assert.deepEqual([row.provider, row.model], [provider, 'worker'])
    }
  }
  return { taskId, requests }
}

function assertCompletedReceipts(requests, expectedTariff) {
  for (const { outcome, inputTokens, outputTokens, totalTokens, tariffJson } of requests) {
    assert.equal(outcome, 'completed')
    assert.deepEqual([inputTokens, outputTokens, totalTokens],
      [fixtureUsage.prompt_tokens, fixtureUsage.completion_tokens, fixtureUsage.total_tokens])
    assert.deepEqual(JSON.parse(tariffJson), expectedTariff, 'each receipt must retain the exact route tariff at admission')
  }
}

function writeValueModeConfig(limit, tariff) {
  return writeFile(join(home, 'cordis.patch.yml'), stringify([{
    id: 'ui-value-mode', config: {
      enabled: true, expert: { provider, model: 'controller' }, executor: { provider, model: 'worker' },
      maxSubagentRequestsPerTurn: limit, requestTariffs: [...otherTariffs, tariff],
    },
  }]))
}

let app
async function launch() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$|(?:ALL|HTTPS?|NO)_PROXY$)/iu.test(key)
      && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 120_000,
    env: { ...env, HOME: userHome, USERPROFILE: userHome, APPDATA: appData, LOCALAPPDATA: localAppData,
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_DELEGATION_FIXTURE_KEY: fixtureKey },
  })
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  return page
}

async function stopForRestart() {
  const owned = await ownedProcessIds(app.process().pid)
  await closeIsolatedElectron(app)
  app = undefined
  const deadline = Date.now() + 30_000
  while (!await ownedProcessesStopped(owned)) {
    assert.ok(Date.now() < deadline, 'the first Electron and Host process tree must exit before relaunch')
    await delay(200)
  }
}

async function restartWithInterruptedWorker(page, sessionId) {
  const { cursor } = await rpc(page, 'session/state', { sessionId })
  await submit(page, sessionId, interruptedPrompt)
  const [stream] = await watch(Promise.all([interruptedStreamStarted.promise, interruptedControllerWaiting.promise]),
    'the controller and worker did not reach the live interrupted request')
  const events = (await sessionEvents(page, { kind: 'session', sessionId })).filter(event => event.seq > cursor)
  const turn = events.find(event => event.type === 'turn/start')?.data.turn
  const childSessionId = events.find(event => event.type === 'subagent/catalog' && event.data.name === interruptedTask.name)?.data.childId
  assert.ok(childSessionId && childSessionId !== sessionId, 'the interrupted worker needs a real SDK child session')

  const live = readBudget(sessionId)
  const { taskId, requests: [pending] } = budgetGroup(live, sessionId, {
    turn, limit: requestLimit, workers: [{ childSessionId, providerRequests: 1 }],
  })
  assert.equal(live.current, taskId)
  assert.equal(live.requests.length, [...workerRequests.values()].reduce((total, count) => total + count, 0))
  assert.deepEqual([pending.outcome, pending.inputTokens, pending.outputTokens, pending.totalTokens,
    pending.cacheReadTokens, pending.cacheWriteTokens, pending.reasoningTokens], Array(7).fill(null),
    'an in-flight admission must have no finalized receipt or token usage')
  assert.deepEqual(JSON.parse(pending.tariffJson), workerTariff, 'the in-flight admission must already pin its exact route tariff')
  assert.ok(!stream.destroyed && !stream.writableEnded, 'the provider stream must still be held open before Host shutdown')

  await stopForRestart()
  await watch(interruptedStreamClosed.promise, 'the first Host did not close the held provider stream')
  const stopped = readBudget(sessionId)
  const outcome = stopped.requests.find(row => row.requestId === pending.requestId)?.outcome
  assert.ok(outcome === null || outcome === 'cancelled', `unexpected outcome after shutdown: ${outcome}`)
  assert.deepEqual(stopped, {
    ...live, requests: live.requests.map(row => row.requestId === pending.requestId ? { ...row, outcome } : row),
  }, 'shutdown must preserve the admitted request and its unknown usage, including all earlier receipts')

  const controllerRequestsAtExit = interruptedControllerRequests
  await writeValueModeConfig(restartedRequestLimit, restartedWorkerTariff)
  const restartedPage = await launch()
  await navigateNativeBrowserSession(await app.browserWindow(restartedPage), sessionId)
  const snapshot = readBudget(sessionId)
  assert.deepEqual(snapshot, stopped, 'a new Host must retain the exact original groups, caps, relay links and receipts')
  return { page: restartedPage, snapshot, controllerRequestsAtExit,
    report: { sessionId, childSessionId, outcome, retainedAdmissions: snapshot.requests.length,
      knownReceipts: snapshot.requests.filter(row => row.outcome === 'completed').length,
      restartedRequestLimit } }
}

try {
  await Promise.all([home, userData, userHome, appData, localAppData, workspace].map(path => mkdir(path, { recursive: true })))
  await Promise.all([
    seedPrimaryRuntimePermissionForTest({ userData }),
    writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] })),
    ...tasks.map(task => writeFile(join(workspace, task.file), `quantity=${task.quantity} evidence=${task.evidence}\n`)),
  ])
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  const route = { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKeyEnv: 'DSH_DELEGATION_FIXTURE_KEY' }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: 'controller' },
    'llm-deepseek': { ...route, baseURL: 'http://127.0.0.1:9/unused' },
    'llm-pi-ai': { providers: { [provider]: { ...route, api: 'openai-completions', displayName: 'Value Delegation Fixture',
      models: [{ id: 'controller', name: 'Fixture Controller' }, { id: 'worker', name: 'Fixture Worker' }] } } },
  }))
  await writeValueModeConfig(requestLimit, workerTariff)
  let page = await launch()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'value-mode' })
  assert.equal(agentPreset, 'value-mode')
  await rpc(page, 'session/selectModel', { sessionId, provider, model: 'controller' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversationSelector = `[data-conversation-content][data-conversation-session="${sessionId}"]`
  let conversation = page.locator(conversationSelector)
  const address = { kind: 'session', sessionId }
  const before = await rpc(page, 'session/state', { sessionId })
  await submit(page, sessionId, simplePrompt)
  await watch(conversation.getByText(simpleReply, { exact: true }).waitFor(), 'missing direct reply')
  assert.equal((await rpc(page, 'session/wait', { sessionId, afterSeq: before.cursor, timeoutMs: 15_000 })).reason, 'idle')
  assert.equal(simpleRequests, 1)
  assert.deepEqual(trace, [])
  assert.equal(workerRequests.size, 0)
  assert.ok(!(await sessionEvents(page, address)).some(event => event.type === 'tool/call'), 'the simple turn must use no tool')
  await assertUsageCost(page, sessionId, undefined)

  const beforeDelegation = await rpc(page, 'session/state', { sessionId })
  await submit(page, sessionId, parallelPrompt)
  await watch(independentReceived.promise, 'controller did not receive the independent worker while the other was held')
  assert.deepEqual(trace.filter(step => step.startsWith('finished:')), [`finished:${independent.name}`])
  assert.deepEqual(trace.filter(step => step.startsWith('started:')).sort(), tasks.map(item => `started:${item.name}`).sort())
  trace.push(`released:${held.name}`)
  releaseHeld.resolve()
  await watch(conversation.getByText(expectedReply, { exact: true }).waitFor(), 'missing controller synthesis')
  assert.equal((await rpc(page, 'session/wait', { sessionId, afterSeq: beforeDelegation.cursor, timeoutMs: 15_000 })).reason, 'idle')

  const parent = await sessionEvents(page, address)
  assert.equal(parent.findLast(event => event.type === 'turn/end')?.data.reason.kind, 'completed')
  const completionNotices = parent.filter(event => event.type === 'user/message' && event.data.source.kind === 'subagent-settled')
  assert.equal(completionNotices.length, tasks.length)
  const childSessionIds = []
  for (const task of tasks) {
    const notice = completionNotices.find(event => contentText(event.data.content).includes(reports.get(task.name).text))
    assert.equal(notice?.data.source.stopReason, 'completed')
    const childSessionId = notice.data.source.senderSessionId
    assert.ok(typeof childSessionId === 'string' && childSessionId.length > 0 && childSessionId !== sessionId)
    childSessionIds.push(childSessionId)
    const child = await sessionEvents(page, { kind: 'subagent', parentSessionId: sessionId, childSessionId, mode: 'continuable' })
    const inputs = child.filter(event => event.type === 'user/message').map(event => contentText(event.data.content))
    assert.ok(inputs.some(text => text.includes(task.prompt)))
    assert.ok(!inputs.some(text => text.includes(historyMarker)))
    assert.ok(child.some(event => event.type === 'assistant/message' && contentText(event.data.message.content) === reports.get(task.name).text))
    assert.ok(child.some(event => event.type === 'turn/end' && event.data.reason.kind === 'completed'))
  }
  assert.equal(new Set(childSessionIds).size, tasks.length)
  const parallelTurn = parent.find(event => event.seq > beforeDelegation.cursor && event.type === 'turn/start')?.data.turn
  const parallelBudget = readBudget(sessionId)
  const parallelGroup = budgetGroup(parallelBudget, sessionId, { turn: parallelTurn, limit: requestLimit,
    workers: childSessionIds.map(childSessionId => ({ childSessionId, providerRequests: 2 })) })
  assert.equal(parallelBudget.current, parallelGroup.taskId)
  assert.deepEqual(parallelBudget.requests, parallelGroup.requests, 'the parallel turn must only charge its worker provider requests')
  assertCompletedReceipts(parallelGroup.requests, workerTariff)
  const additionalTurns = [
    { prompt: budgetPrompt, reply: budgetReply, code: limitCode,
      workers: budgetTasks.map(task => ({ task, requests: 2, reads: 2 })) },
    { prompt: freshPrompt, reply: freshReply, workers: [{ task: freshTask, requests: 2, reads: 1 }] },
  ]
  const observedTurns = []
  const costEstimates = {}
  const usageCostEstimates = {}
  const allChildIds = new Set(childSessionIds)
  let restart
  for (const { prompt, reply, code, workers } of additionalTurns) {
    if (prompt === freshPrompt) {
      costEstimates.beforeRestart = (await assertCostStatus(page, sessionId, conversation, budgetStatus)).cost
      usageCostEstimates.beforeRestart = await assertUsageCost(page, sessionId, usageCostBeforeRestart)
      restart = await restartWithInterruptedWorker(page, sessionId)
      page = restart.page
      conversation = page.locator(conversationSelector)
      allChildIds.add(restart.report.childSessionId)
      await watch(conversation.getByText(budgetReply, { exact: true }).waitFor(), 'missing previous turn in the original session after restart')
      const checked = await assertCostStatus(page, sessionId, conversation, interruptedStatus)
      costEstimates.interrupted = checked.cost
      usageCostEstimates.afterRestart = await assertUsageCost(page, sessionId, usageCostAfterRestart)
      restart.budgetAfterStatus = checked.budget
    }
    const { cursor } = await rpc(page, 'session/state', { sessionId })
    await submit(page, sessionId, prompt)
    await watch(conversation.getByText(reply, { exact: true }).waitFor(), `missing controller reply: ${reply}`)
    const settled = await rpc(page, 'session/wait', { sessionId, afterSeq: cursor, timeoutMs: 15_000 })
    assert.equal(settled.reason, 'idle')

    const throughSeq = settled.state.cursor
    const events = (await sessionEvents(page, address, throughSeq)).filter(event => event.seq > cursor)
    assert.equal(events.length, throughSeq - cursor, 'the history page must cover the complete controller turn')
    const starts = events.filter(event => event.type === 'turn/start')
    const ends = events.filter(event => event.type === 'turn/end')
    assert.equal(starts.length, 1)
    assert.deepEqual(ends.map(event => event.data), [{ turn: starts[0].data.turn, reason: { kind: 'completed' } }])
    const calls = events.filter(event => event.type === 'tool/call' && event.data.name === 'subagent')
    const workerNames = workers.map(({ task }) => task.name)
    const callNames = code ? [...workerNames, afterLimitTask.name] : workerNames
    assert.deepEqual(calls.map(event => JSON.parse(event.data.arguments).name).sort(), callNames.sort())
    const catalog = events.filter(event => event.type === 'subagent/catalog').map(event => event.data)
    assert.deepEqual(catalog.map(entry => entry.name).sort(), workerNames.sort(), 'only admitted workers may have catalog records')
    const notices = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'subagent-settled')
    assert.equal(notices.length, workers.length)
    let lateDenial
    if (code) {
      const laterSpawn = calls.find(event => JSON.parse(event.data.arguments).name === afterLimitTask.name)
      assert.equal(notices.filter(event => event.seq < laterSpawn.seq).length, budgetTasks.length,
        'the controller must attempt its extra delegation after both parallel workers settle')
      const denied = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === laterSpawn.data.callId)
      assert.equal(denied?.data.message.isError, true, 'the late delegation must fail through the official tool')
      assert.equal(denied.data.error?.code, code)
      assert.ok(contentText(denied.data.message.content).includes(code))
      const providerRequests = workerRequests.get(afterLimitTask.name) ?? 0
      assert.equal(providerRequests, 0, 'the denied worker must make no provider requests')
      lateDenial = { name: afterLimitTask.name, providerRequests, code: denied.data.error.code }
    }

    const stopReason = code ? 'error' : 'completed'
    const observedWorkers = []
    for (const { task, requests, reads } of workers) {
      const providerRequests = workerRequests.get(task.name) ?? 0
      assert.equal(providerRequests, requests, `provider requests for ${task.name}`)
      const terminalNotice = code ? failedNotice(task) : reports.get(task.name).text
      const notice = notices.find(event => contentText(event.data.content).includes(terminalNotice))
      assert.equal(notice?.data.source.stopReason, stopReason, `controller notice for ${task.name}`)
      const childSessionId = notice.data.source.senderSessionId
      assert.ok(typeof childSessionId === 'string' && childSessionId.length > 0 && childSessionId !== sessionId)
      assert.equal(childSessionId, catalog.find(entry => entry.name === task.name)?.childId)
      assert.ok(!allChildIds.has(childSessionId), 'each worker must own a distinct SDK child session')
      allChildIds.add(childSessionId)
      const child = await sessionEvents(page, { kind: 'subagent', parentSessionId: sessionId, childSessionId, mode: 'continuable' })
      const readCalls = child.filter(event => event.type === 'tool/call' && event.data.name === 'read')
      const results = child.filter(event => event.type === 'tool/result').map(event => event.data.message)
      assert.equal(readCalls.length, reads, `read calls for ${task.name}`)
      assert.deepEqual(results.map(result => result.toolCallId), readCalls.map(event => event.data.callId))
      for (const result of results) {
        assert.ok(!result.isError && contentText(result.content).includes(`quantity=${task.quantity} evidence=${task.evidence}`),
          `${task.name} must read the expected ledger row`)
      }
      const terminal = child.findLast(event => event.type === 'turn/end')?.data.reason
      assert.deepEqual([terminal?.kind, terminal?.error?.code], [stopReason, code], `terminal outcome for ${task.name}`)
      if (!code) assert.ok(child.some(event => event.type === 'assistant/message'
        && contentText(event.data.message.content) === reports.get(task.name).text))
      observedWorkers.push({ name: task.name, childSessionId, providerRequests, reads: results.length, terminal })
    }
    const budget = readBudget(sessionId)
    const group = budgetGroup(budget, sessionId, { turn: starts[0].data.turn,
      limit: restart ? restartedRequestLimit : requestLimit, workers: observedWorkers })
    assert.equal(budget.current, group.taskId)
    assertCompletedReceipts(group.requests, restart ? restartedWorkerTariff : workerTariff)
    if (restart) {
      const { current, ...previous } = restart.budgetAfterStatus
      assert.notEqual(group.taskId, current, 'the post-restart human turn must start a distinct budget group')
      assert.notEqual(group.taskId, restart.snapshot.current, 'the new group must differ from the interrupted task group')
      assert.deepEqual({
        tasks: budget.tasks.filter(row => row.taskId !== group.taskId),
        relays: budget.relays.filter(row => row.taskId !== group.taskId),
        requests: budget.requests.filter(row => row.taskId !== group.taskId),
      }, previous, 'the fresh delegation must leave all earlier budget data intact')
      assert.equal(restart.controllerRequestsAtExit, interruptedControllerRequests, 'the interrupted controller turn must not restart')
      assert.equal(workerRequests.get(interruptedTask.name), 1, 'the interrupted worker request must not replay')
      costEstimates.afterRestart = (await assertCostStatus(page, sessionId, conversation, freshStatus)).cost
      usageCostEstimates.afterFreshTurn = await assertUsageCost(page, sessionId, usageCostAfterFreshTurn)
      await assertUsageCost(page, sessionId, undefined, '/api/live-stats/stats')
    }
    observedTurns.push({ reply, workers: observedWorkers, lateDenial })
  }
  const { dock, settings } = await openDockSetting(app, page, 'usage')
  const dockUsageCost = await assertDisplayedUsageCost(settings)
  await dock.close()
  await page.locator('[data-dsh-usage-foot-card] button[data-dsh-part="foot-card-main"]').click({ timeout: 30_000 })
  const modal = page.locator('[role="dialog"].dsh-desktop-settings-window').last()
  const mainUsageCost = await assertDisplayedUsageCost(modal)
  report = { simpleRequests, directChildren: 0, trace, childSessionIds,
    routedModels: { controller: 'controller', worker: 'worker' }, reports: tasks.map(task => reports.get(task.name)),
    finalReply: expectedReply, requestLimit, observedTurns, restart: restart.report, costEstimates, usageCostEstimates,
    dockUsageCost, mainUsageCost }
} catch (error) {
  const log = await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
  const relevant = log.split(/\r?\n/u).filter(line => /subagent|agent\/request|wait_agent/iu.test(line)).slice(-12)
  console.error('Delegation trace:', JSON.stringify(trace))
  console.error('Worker provider requests:', JSON.stringify(Object.fromEntries(workerRequests)))
  for (const line of relevant) console.error(line)
  throw error
} finally {
  heldStarted.resolve()
  releaseHeld.resolve()
  bothSecondRequests.resolve()
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
// Include requests that settled between the final UI assertion and shutdown.
if (providerFailure) throw providerFailure
console.log(JSON.stringify({ passed: true, ...report, predictionRequests }))
