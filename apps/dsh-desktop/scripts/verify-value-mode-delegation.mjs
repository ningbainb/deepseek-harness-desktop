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
const heldStarted = Promise.withResolvers()
const releaseHeld = Promise.withResolvers()
const independentReceived = Promise.withResolvers()
const fixtureFailure = Promise.withResolvers()
const trace = []
const reports = new Map()
let simpleRequests = 0
let waits = 0

function contentText(content) {
  return typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n')
}

function toolCall(id, name, args, index = 0) {
  return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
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

    const task = tasks.find(item => users.some(text => text.includes(item.prompt)))
    if (task) {
      assert.equal(body.model, 'worker', `${task.name} must use the configured worker model`)
      assert.ok(!body.messages.some(message => contentText(message.content).includes(historyMarker))
        && !users.some(text => text.includes(parallelPrompt)),
        `${task.name} received parent conversation history`)
      const other = task === held ? independent : held
      assert.ok(!users.some(text => text.includes(other.file)), `${task.name} received its sibling's task`)
      const readId = 'read-' + task.name
      const result = toolResult(readId)
      if (!result) {
        assert.ok(tools.includes('read'), 'the worker must use the live SDK read tool')
        trace.push(`started:${task.name}`)
        if (task === held) {
          heldStarted.resolve()
          await releaseHeld.promise
        }
        return call([toolCall(readId, 'read', { file_path: task.file, offset: 1, limit: 1 })])
      }
      if (task === independent) await heldStarted.promise
      const parsed = /quantity=(\d+) evidence=([a-z0-9-]+)/u.exec(contentText(result.content))
      assert.ok(parsed, `${task.name} did not receive a readable ledger row: ${contentText(result.content)}`)
      const quantity = Number(parsed[1])
      assert.deepEqual([quantity, parsed[2]], [task.quantity, task.evidence])
      const text = `${task.name}: ${quantity} (${parsed[2]})`
      reports.set(task.name, { quantity, text })
      trace.push(`finished:${task.name}`)
      return reply(text)
    }

    assert.equal(body.model, 'controller', 'parent requests must use the configured controller')
    assert.ok(users.some(text => text.includes(historyMarker)), 'the earlier parent turn must still be visible to the controller')
    if (!users.some(text => text.includes(parallelPrompt))) {
      simpleRequests++
      return reply(simpleReply)
    }

    const receipts = tasks.map(item => toolResult('start-' + item.name))
    if (receipts.every(receipt => receipt === undefined)) {
      for (const name of ['subagent', 'subagent_fork']) assert.ok(tools.includes(name), `${name} must be available in normal mode`)
      return call(tasks.map(({ name, description, prompt }, index) =>
        toolCall('start-' + name, 'subagent', { description, name, prompt }, index)))
    }
    for (const [index, item] of tasks.entries()) {
      assert.ok(contentText(receipts[index]?.content).includes(`started subagent ${item.name}`), `missing ${item.name} activation`)
    }
    const received = tasks.filter(item => {
      const report = reports.get(item.name)
      return report && users.some(text => text.includes(`Background subagent ${item.name} finished`) && text.includes(report.text))
    })
    if (received.includes(independent) && !received.includes(held)) independentReceived.resolve()
    if (received.length === tasks.length) {
      const total = received.reduce((sum, item) => sum + reports.get(item.name).quantity, 0)
      const sources = received.map(item => `${item.name}: ${reports.get(item.name).quantity}`).join(', ')
      return reply(`Verified total: ${total} (${sources}).`)
    }
    assert.ok(tools.includes('wait_agent'), 'the official controller inbox-wait tool must be available')
    assert.ok(++waits <= tasks.length, 'controller did not receive both completion notices')
    return call([toolCall(`wait-${waits}`, 'wait_agent', { timeout_ms: 20_000 })])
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

async function sessionEvents(page, address) {
  const { records } = await rpc(page, 'session/page', { address, maxMessages: 40 })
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
    id: 'ui-value-mode', config: { enabled: true, expert: { provider, model: 'controller' }, executor: { provider, model: 'worker' } },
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
  console.log(JSON.stringify({ passed: true, simpleRequests, directChildren: 0, trace, childSessionIds,
    routedModels: { controller: 'controller', worker: 'worker' }, reports: [...reports.values()], finalReply: expectedReply }))
} catch (error) {
  const log = await readFile(join(userData, 'logs', 'runtime.log'), 'utf8').catch(() => '')
  const relevant = log.split(/\r?\n/u).filter(line => /subagent|agent\/request|wait_agent/iu.test(line)).slice(-12)
  console.error('Delegation trace:', JSON.stringify(trace))
  for (const line of relevant) console.error(line)
  throw error
} finally {
  heldStarted.resolve()
  releaseHeld.resolve()
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
