import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDesktopProfile, resolveDshCliPath, resolveRuntimePackages } from '../apps/dsh-desktop/src/profile.mjs'
import { DshRuntimeController } from '../apps/dsh-desktop/src/runtime-controller.mjs'
import { writeFixtureCompletion } from '../apps/dsh-desktop/scripts/chat-completion-fixture.mjs'

const [destination, extra] = process.argv.slice(2)
if (!destination || extra) throw new Error('Usage: node scripts/benchmark-evolution-skill-invocation.mjs <new-output-directory>')
const output = resolve(destination)
const appRequire = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { version: officialSdkVersion } = appRequire('@deepseek-ai/dsh/package.json')
const replications = 3
const model = 'skill-invocation-fixture'
const key = 'isolated-skill-fixture-key'
const skill = 'fixture-ledger-review'
const humanOnly = 'fixture-manual-review'
const modelOnly = 'fixture-model-review'
const calendarTool = 'utility_kit'
const offsetInstruction = 'Preserve the explicit UTC offset on every calendar time.'
const bodyMarkers = ['CHECK-LEDGER-V1', 'CHECK-LEDGER-V2', 'CHECK-LEDGER-MANUALLY', 'CHECK-LEDGER-WITH-TOOL']
const catalogBody = (name, description, body, policy = '') => `---\nname: ${name}\ndescription: ${description}\n${policy}---\n\n# Review\n${body}\n`
const versions = {
  1: catalogBody(skill, 'Verify arithmetic in the fixture ledger', `${bodyMarkers[0]}\n\nTreat the displayed calendar hours as UTC.`),
  2: catalogBody(skill, 'Verify arithmetic in the fixture ledger', `${bodyMarkers[1]}\n\n${offsetInstruction}\nExample text mentions /${humanOnly} inline.`),
}
const humanManifest = catalogBody(humanOnly, 'Private manual fixture instructions', bodyMarkers[2], 'disable-model-invocation: true\n')
const modelManifest = catalogBody(modelOnly, 'Model fixture instructions', bodyMarkers[3], 'user-invocable: false\n')
const workPrompt = `Verify the sample ledger with /${skill} now.`
const calendarInput = { filename: 'fixtures-review.ics', event: {
  summary: '项目复核会议', start: '2027-01-06T10:00:00+08:00', end: '2027-01-06T11:00:00+08:00',
} }
const calendarPrompt = `Export the supplied review event with /${skill} as an ICS attachment. Event: ${JSON.stringify(calendarInput)}`
const calendarReference = { name: calendarInput.filename, summary: '项目复核会议', start: '20270106T020000Z', end: '20270106T030000Z' }
const cases = [
  { id: 'no-skill-baseline', workspace: 'peer', prompt: workPrompt, summary: false, human: false, initialBodies: [], toolResult: null },
  { id: 'explicit-original', workspace: 'owner', version: 1, prompt: workPrompt, summary: true, human: true, initialBodies: [bodyMarkers[0]], toolResult: null },
  { id: 'explicit-updated', workspace: 'owner', version: 2, prompt: workPrompt, summary: true, human: true, initialBodies: [bodyMarkers[1]], toolResult: null },
  { id: 'explicit-restored', workspace: 'owner', version: 1, prompt: workPrompt, summary: true, human: true, initialBodies: [bodyMarkers[0]], toolResult: null },
  { id: 'duplicate-gesture', workspace: 'owner', version: 1, prompt: `Start /${skill} and then confirm /${skill} again.`, summary: true, human: true,
    initialBodies: [bodyMarkers[0]], toolResult: null },
  { id: 'filename-is-not-a-gesture', workspace: 'owner', version: 1, prompt: `Record /${skill}/checks.md as a filename.`, summary: true, human: true,
    initialBodies: [], toolResult: null },
  { id: 'unrelated-request', workspace: 'owner', version: 1, prompt: 'Write a short caption about a grey pencil.', summary: true, human: true,
    initialBodies: [], toolResult: null },
  { id: 'workspace-does-not-share-body', workspace: 'peer', prompt: `In this workspace, verify another ledger with /${skill} now.`, summary: false, human: false,
    initialBodies: [], toolResult: null },
  { id: 'human-only-gesture', workspace: 'owner', focus: humanOnly, prompt: `Run /${humanOnly} after opening the sample.`, summary: false, human: true,
    initialBodies: [bodyMarkers[2]], toolResult: null },
  { id: 'human-only-model-denied', workspace: 'owner', focus: humanOnly, askTool: humanOnly, prompt: 'Apply the manual review instructions through the registered tool.',
    summary: false, human: true, initialBodies: [], toolResult: 'denied' },
  { id: 'model-only-gesture-denied', workspace: 'owner', focus: modelOnly, prompt: `Run /${modelOnly} as a user gesture.`, summary: true, human: false,
    initialBodies: [], toolResult: null },
  { id: 'model-only-tool-load', workspace: 'owner', focus: modelOnly, askTool: modelOnly, prompt: 'Load the model review instructions through the registered skill tool.',
    summary: true, human: false, initialBodies: [], toolResult: 'loaded' },
  { id: 'calendar-no-skill', workspace: 'peer', calendar: true, prompt: calendarPrompt, summary: false, human: false,
    initialBodies: [], toolResult: null, acceptedTask: false },
  { id: 'calendar-original-offset-error', workspace: 'owner', calendar: true, version: 1, prompt: calendarPrompt, summary: true, human: true,
    initialBodies: [bodyMarkers[0]], toolResult: null, acceptedTask: false },
  { id: 'calendar-candidate-offset-corrected', workspace: 'owner', calendar: true, version: 2, prompt: calendarPrompt, summary: true, human: true,
    initialBodies: [bodyMarkers[1]], toolResult: null, acceptedTask: true },
  { id: 'calendar-original-restored', workspace: 'owner', calendar: true, version: 1, prompt: calendarPrompt, summary: true, human: true,
    initialBodies: [bodyMarkers[0]], toolResult: null, acceptedTask: false },
].map(({ summary, human, initialBodies, toolResult, ...check }) => ({ ...check, expected: {
  summary, human, initialBodies, toolResult, toolBodies: toolResult === 'loaded' ? [bodyMarkers[3]] : [], catalogBodyExposed: false,
} }))

const sha256 = value => createHash('sha256').update(value).digest('hex')
const manifest = JSON.stringify({ schemaVersion: 1, id: 'official-skill-invocation-holdout-v1', replications,
  artifacts: { original: sha256(versions[1]), updated: sha256(versions[2]), humanOnly: sha256(humanManifest), modelOnly: sha256(modelManifest) },
  calendarReference, cases,
}, null, 2) + '\n'
await mkdir(output)
await writeFile(join(output, 'manifest.json'), manifest, { flag: 'wx' })

// This process launches a new Home. The only LLM endpoint in use is the fixture.
for (const name of Object.keys(process.env)) {
  if (/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|NODE_OPTIONS$|NODE_PATH$|(?:ALL|HTTPS?|NO)_PROXY$)/iu.test(name)
    || /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(name)) delete process.env[name]
}
const parent = await realpath(tmpdir())
const temporary = await realpath(await mkdtemp(join(parent, 'dsh-skill-invocation-proof-')))
const relativeTemporary = relative(parent, temporary)
assert.ok(relativeTemporary.startsWith('dsh-skill-invocation-proof-') && !isAbsolute(relativeTemporary))
const home = join(temporary, 'dsh-home')
const workspaces = { owner: join(temporary, 'owner'), peer: join(temporary, 'peer') }
const fixtureHome = join(temporary, 'user')
Object.assign(process.env, { HOME: fixtureHome, USERPROFILE: fixtureHome, APPDATA: join(fixtureHome, 'appdata'),
  LOCALAPPDATA: join(fixtureHome, 'local'), DSH_AGENTS_HOME: join(temporary, 'agents'), DSH_SKILL_FIXTURE_KEY: key,
  DSH_TELEMETRY_DISABLED: '1', DSH_DESKTOP_DISABLE_UPDATES: '1' })

const skillFile = name => join(workspaces.owner, '.dsh', 'skills', name, 'SKILL.md')
const instructions = new Map([
  [skillFile(skill), versions[1]],
  [skillFile(humanOnly), humanManifest],
  [skillFile(modelOnly), modelManifest],
])

let activeCase, failure, controller, origin, cookie
let modelRequests = 0, titleRequests = 0, workflowRequestBytes = 0, titleRequestBytes = 0
const contentText = message => typeof message.content === 'string' ? message.content : message.content?.map(part => part.text ?? '').join('\n') ?? ''

function calendarArguments(messages) {
  const prompt = messages.filter(message => message.role === 'user').map(contentText).find(text => text.includes('Event: {'))
  const { filename, event } = JSON.parse(prompt.split('Event: ', 2)[1])
  const keepOffset = messages.some(message => message.role === 'user' && contentText(message).includes(offsetInstruction))
  if (!keepOffset) {
    for (const key of ['start', 'end']) event[key] = event[key].replace(/[+-]\d\d:\d\d$/u, 'Z')
  }
  return { operation: 'ics', filename, events: [event] }
}

const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
  try {
    assert.equal(request.headers.authorization, `Bearer ${key}`)
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const requestBytes = Buffer.concat(chunks)
    const input = JSON.parse(requestBytes.toString())
    assert.equal(input.model, model)
    const messages = input.messages
    const requestId = randomUUID()
    if (!input.tools?.some(tool => tool.function?.name === 'skill')) {
      titleRequests++
      titleRequestBytes += requestBytes.length
      writeFixtureCompletion(response, { id: requestId, model }, { role: 'assistant', content: 'Fixture ledger' }, 'stop')
      return
    }
    const turn = activeCase
    assert.ok(turn && messages.some(message => message.role === 'user' && contentText(message).includes(turn.check.prompt)))
    turn.requests.push(messages)
    turn.requestBytes += requestBytes.length
    modelRequests++
    workflowRequestBytes += requestBytes.length
    if ((turn.check.askTool || turn.check.calendar) && turn.requests.length === 1) {
      const call = turn.check.calendar ? { name: calendarTool, arguments: JSON.stringify(calendarArguments(messages)) }
        : { name: 'skill', arguments: JSON.stringify({ name: turn.check.askTool }) }
      assert.ok(input.tools.some(tool => tool.function?.name === call.name), `Missing fixture tool: ${call.name}`)
      const tool = { index: 0, id: `call_${requestId}`, type: 'function', function: call }
      writeFixtureCompletion(response, { id: requestId, model }, { role: 'assistant', tool_calls: [tool] }, 'tool_calls')
      return
    }
    writeFixtureCompletion(response, { id: requestId, model }, { role: 'assistant', content: 'Fixture replay completed.' }, 'stop')
  } catch (error) {
    failure = error
    response.writeHead(400).end()
  }
})

async function rpc(method, request) {
  const response = await fetch(`${origin}/api/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args: { request } } }),
    signal: AbortSignal.timeout(25_000),
  })
  assert.equal(response.status, 200, method)
  const result = (await response.json()).result
  assert.equal(result?.ok, true, `${method}: ${JSON.stringify(result)}`)
  return result.value
}

async function verifyCalendarFile(sessionId, { caseId, repetition }) {
  const page = await rpc('session/events', { address: { kind: 'session', sessionId }, maxMessages: 20 })
  const events = page.records.map(record => record.event)
  const call = events.find(event => event.type === 'tool/call' && event.data.name === calendarTool)
  const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === call?.data.callId)
  assert.ok(result && !result.data.message.isError && result.data.meta?.files?.length === 1, JSON.stringify(result?.data.error))
  const artifact = result.data.meta.files[0]
  const url = new URL('/api/dsh-utility-file', origin)
  url.search = new URLSearchParams({ sessionId, seq: String(result.seq), file: '0' })
  const headers = { origin, ...(cookie ? { cookie } : {}) }
  const denied = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
  assert.equal(denied.status, 403)
  await denied.body?.cancel()
  const response = await fetch(url, { headers: { ...headers, 'x-dsh-utility-file': '1' }, signal: AbortSignal.timeout(10_000) })
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = sha256(bytes)
  assert.equal(artifact.attachmentId, `sha256:${digest}`)
  assert.equal(artifact.bytes, bytes.length)
  const text = bytes.toString('utf8')
  assert.match(text, /^BEGIN:VCALENDAR\r\n/u)
  assert.equal([...text.matchAll(/^BEGIN:VEVENT\r?$/gmu)].length, 1)
  const field = name => text.match(new RegExp(`^${name}:([^\\r\\n]+)`, 'mu'))?.[1]
  const values = { name: artifact.name, summary: field('SUMMARY'), start: field('DTSTART'), end: field('DTEND') }
  const file = `calendar/${caseId}-${repetition}.ics`
  await writeFile(join(output, file), bytes, { flag: 'wx' })
  return { ...values, file, digest, length: bytes.length, accepted: JSON.stringify(values) === JSON.stringify(calendarReference) }
}

function capturedBodies(messages) {
  const text = JSON.stringify(messages.map(message => message.content))
  return bodyMarkers.flatMap(marker => Array(text.split(marker).length - 1).fill(marker))
}

function summarizedTurn(check, human) {
  const [first, second] = activeCase.requests
  if (!first) throw new Error('No main request reached the loopback model')
  const joined = first.map(message => JSON.stringify(message.content)).join('\n')
  const catalogs = [...joined.matchAll(/<available_skills>(.*?)<\/available_skills>/gsu)].map(match => match[1])
  const focus = check.focus ?? skill
  const toolMessages = second?.filter(message => message.role === 'tool') ?? []
  const toolOutput = JSON.stringify(toolMessages)
  let toolResult = null
  if (check.askTool) {
    if (toolOutput.includes(bodyMarkers[3])) toolResult = 'loaded'
    else if (/not available for model invocation/iu.test(toolOutput)) toolResult = 'denied'
    else toolResult = 'missing'
  }
  return { summary: catalogs.some(catalog => catalog.includes(focus)), human,
    initialBodies: capturedBodies(first), toolResult, toolBodies: capturedBodies(toolMessages),
    catalogBodyExposed: bodyMarkers.some(marker => catalogs.some(catalog => catalog.includes(marker))) }
}

const evidence = { schemaVersion: 1, manifestSha256: sha256(manifest), scope: 'local-runtime-skill-contract',
  officialSdkVersion, runtime: process.versions.node, platform: process.platform, samples: [], modelRequests: 0, titleRequests: 0, paidRequests: 0 }
try {
  const directories = [home, workspaces.peer, fixtureHome, process.env.APPDATA, process.env.LOCALAPPDATA, join(output, 'calendar')]
  await Promise.all(directories.map(path => mkdir(path, { recursive: true })))
  for (const [file, text] of instructions) {
    await mkdir(resolve(file, '..'), { recursive: true })
    await writeFile(file, text, { flag: 'wx' })
  }
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider: model, model },
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_SKILL_FIXTURE_KEY' },
    'llm-pi-ai': { providers: { [model]: {
      baseURL: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKeyEnv: 'DSH_SKILL_FIXTURE_KEY',
      models: [{ id: model, name: model }],
    } } },
  }))
  await ensureDesktopProfile({ dshHome: home, packageRoots: resolveRuntimePackages() })
  controller = new DshRuntimeController({ cliPath: resolveDshCliPath(), cwd: fileURLToPath(new URL('..', import.meta.url)),
    dshHome: home, executable: process.execPath, preferredPort: 0, startupTimeoutMs: 120_000, shutdownTimeoutMs: 15_000 })
  const launchUrl = await controller.start()
  origin = new URL(launchUrl).origin
  const connection = await fetch(launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  if (new URL(launchUrl).searchParams.has('token')) {
    assert.equal(connection.status, 303)
    assert.equal(new URL(connection.headers.get('location'), launchUrl).href, new URL('/', launchUrl).href)
    cookie = connection.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    assert.ok(cookie)
  } else assert.equal(connection.ok, true)
  await connection.body?.cancel()
  const registered = new Map()
  for (const [key, path] of Object.entries(workspaces)) {
    const workspace = await rpc('workspace/create', { path })
    registered.set(key, workspace.workspace?.workspaceId ?? workspace.workspaceId)
  }

  let version = 1
  for (let repetition = 0; repetition < replications; repetition++) {
    for (const check of cases) {
      const sample = { caseId: check.id, repetition, inputSha256: sha256(check.prompt) }
      try {
        if (check.version !== undefined && check.version !== version) {
          version = check.version
          await writeFile(skillFile(skill), versions[version])
        }
        const { sessionId } = await rpc('session/create', check.calendar
          ? { workspaceId: registered.get(check.workspace), agentPreset: 'work-office' }
          : { cwd: workspaces[check.workspace], agentPreset: 'standard' })
        const focus = check.focus ?? skill
        const human = (await rpc('skills/list', { sessionId })).skills.some(entry => entry.name === focus)
        const before = await rpc('session/state', { sessionId })
        activeCase = { check, requests: [], requestBytes: 0 }
        assert.equal((await rpc('session/prompt', {
          sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: check.prompt }],
        })).accepted, true)
        const completion = await rpc('session/wait', { sessionId, timeoutMs: 15_000, afterSeq: before.cursor })
        if (failure) throw failure
        assert.equal(completion.reason, 'idle', check.id)
        assert.ok(JSON.stringify(completion.output.records).includes('Fixture replay completed.'), check.id)
        assert.equal(activeCase.requests.length, check.askTool || check.calendar ? 2 : 1, check.id)
        const observation = summarizedTurn(check, human)
        const task = check.calendar ? await verifyCalendarFile(sessionId, sample) : undefined
        evidence.samples.push({ ...sample, observation, task, passed: JSON.stringify(observation) === JSON.stringify(check.expected)
          && (task === undefined || task.accepted === check.acceptedTask),
          modelRequests: activeCase.requests.length, requestBytes: activeCase.requestBytes })
      } catch (error) {
        evidence.samples.push({ ...sample, passed: false, error: error instanceof Error ? error.name : 'Error' })
        throw error
      }
    }
  }
  for (const [file, text] of instructions) assert.equal(await readFile(file, 'utf8'), text)
  assert.equal(evidence.samples.length, cases.length * replications)
  assert.ok(evidence.samples.every(sample => sample.passed), JSON.stringify(evidence.samples.filter(sample => !sample.passed)))
} finally {
  try { await controller?.stop() }
  finally {
    server.closeAllConnections()
    await new Promise(ready => server.close(ready))
    Object.assign(evidence, { modelRequests, titleRequests, workflowRequestBytes, titleRequestBytes })
    await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' })
    await rm(temporary, { recursive: true, force: true, maxRetries: 3 })
  }
}
console.log(JSON.stringify({ cases: cases.length, passed: evidence.samples.length, modelRequests, titleRequests, paidRequests: 0,
  workflowRequestBytes, titleRequestBytes,
  calendar: evidence.samples.filter(row => row.task).map(({ caseId, task }) => ({ caseId, acceptedTask: task.accepted })) }))
