import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { stringify } from 'yaml'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const appDir = join(import.meta.dirname, '..')
const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-value-mode-delegation-')))
const [home, userData, userHome, appData, localAppData, workspace] =
  ['dsh-home', 'user-data', 'user-home', 'app-data', 'local-app-data', 'workspace'].map(path => join(root, path))
const provider = 'value-delegation-fixture'
const fixtureKey = 'synthetic-value-delegation-key'
const historyMarker = 'Earlier-parent-only-note-29c7'
const simplePrompt = `What is 2 + 3? Unrelated note for a later turn: ${historyMarker}.`
const simpleReply = '2 + 3 = 5.'
const parallelPrompt = 'Audit the north and south ledgers independently, then report the total with both sources.'
const expectedReply = 'Verified total: 19 (north-ledger: 7, south-ledger: 12).'
const budgetPrompt = 'Recheck both ledgers with parallel workers and report whether they finish within the request limit.'
const budgetReply = 'Both parallel workers stopped at the request limit. The follow-up delegation was rejected.'
const freshPrompt = 'Start a new worker to verify the north ledger once more.'
const freshReply = 'Fresh turn verified follow-up-ledger: 7 (north-proof-417).'
const requestLimit = 4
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
const freshTask = {
  ...held,
  name: 'follow-up-ledger',
  description: 'Verify the north ledger in a new turn',
  prompt: 'For the new audit, read north.txt once and return its quantity and evidence. Scope and permission: read-only.',
}
const controllerTurns = [
  { name: 'parallel', prompt: parallelPrompt, tasks },
  { name: 'limited', prompt: budgetPrompt, tasks: budgetTasks },
  { name: 'fresh', prompt: freshPrompt, tasks: [freshTask] },
]
const workerTasks = [...tasks, ...budgetTasks, afterLimitTask, freshTask]
const heldStarted = Promise.withResolvers()
const releaseHeld = Promise.withResolvers()
const independentReceived = Promise.withResolvers()
const bothSecondRequests = Promise.withResolvers()
const fixtureFailure = Promise.withResolvers()
const trace = []
const reports = new Map()
const workerRequests = new Map()
const waits = new Map()
let simpleRequests = 0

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
    const reply = content => writeFixtureCompletion(response, completion, { role: 'assistant', content }, 'stop')
    const call = toolCalls => writeFixtureCompletion(response, completion, { role: 'assistant', tool_calls: toolCalls }, 'tool_calls')
    const users = body.messages.filter(message => message.role === 'user').map(message => contentText(message.content))
    const tools = body.tools?.map(entry => entry.function?.name) ?? []
    const toolResult = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
    if (!tools.length && users.some(text => text.startsWith('Generate the session title from this JSON array of human messages:'))) {
      return reply('Synthetic ledger audit')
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
    return call([toolCall(`wait-${turn.name}-${waitCount}`, 'wait_agent', { timeout_ms: 20_000 })])
  } catch (error) {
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
  const { records } = await rpc(page, 'session/page', { address, throughSeq, maxMessages: 40 })
  return records.map(({ event }) => event)
}

async function submit(page, sessionId, text) {
  const accepted = await rpc(page, 'session/prompt', {
    sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }],
  })
  assert.equal(accepted.accepted, true)
}

let app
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
  await writeFile(join(home, 'cordis.patch.yml'), stringify([{
    id: 'ui-value-mode', config: {
      enabled: true, expert: { provider, model: 'controller' }, executor: { provider, model: 'worker' },
      maxSubagentRequestsPerTurn: requestLimit,
    },
  }]))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)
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
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'value-mode' })
  assert.equal(agentPreset, 'value-mode')
  await rpc(page, 'session/selectModel', { sessionId, provider, model: 'controller' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
  const address = { kind: 'session', sessionId }
  const before = await rpc(page, 'session/state', { sessionId })
  await submit(page, sessionId, simplePrompt)
  await watch(conversation.getByText(simpleReply, { exact: true }).waitFor(), 'missing direct reply')
  assert.equal((await rpc(page, 'session/wait', { sessionId, afterSeq: before.cursor, timeoutMs: 15_000 })).reason, 'idle')
  assert.equal(simpleRequests, 1)
  assert.deepEqual(trace, [])
  assert.equal(workerRequests.size, 0)
  assert.ok(!(await sessionEvents(page, address)).some(event => event.type === 'tool/call'), 'the simple turn must use no tool')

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
  const additionalTurns = [
    { prompt: budgetPrompt, reply: budgetReply, code: limitCode,
      workers: budgetTasks.map(task => ({ task, requests: 2, reads: 2 })) },
    { prompt: freshPrompt, reply: freshReply, workers: [{ task: freshTask, requests: 2, reads: 1 }] },
  ]
  const observedTurns = []
  const allChildIds = new Set(childSessionIds)
  for (const { prompt, reply, code, workers } of additionalTurns) {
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
    observedTurns.push({ reply, workers: observedWorkers, lateDenial })
  }
  console.log(JSON.stringify({ passed: true, simpleRequests, directChildren: 0, trace, childSessionIds,
    routedModels: { controller: 'controller', worker: 'worker' }, reports: tasks.map(task => reports.get(task.name)),
    finalReply: expectedReply, requestLimit, observedTurns }))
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
