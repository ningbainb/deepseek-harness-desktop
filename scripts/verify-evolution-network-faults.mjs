import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fileName, line, toolName } from './evolution-network-effect-fixture.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const exec = promisify(execFile)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const roles = ['stable', 'current']
const stableCommit = '4d22449f594d823d652aa1256c53c86d114c63a2'
const providerModel = 'network-fixture'
const expected = {
  'rate-recovery': { original: ['429', 'complete'], errors: ['RATE_LIMIT'], recovery: false },
  'rate-exhaustion': { original: ['429', '429', '429'], errors: ['RATE_LIMIT', 'RATE_LIMIT', 'RATE_LIMIT'], recovery: true },
  'interrupted-after-write': { original: ['tool', 'broken-sse'], errors: ['PI_AI_ERROR'], recovery: true },
  'cancel-pending': { original: ['pending'], errors: [null], recovery: true },
}

const git = async (...args) => (await exec('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
  cwd: repo, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
})).stdout

async function checkSource(root, role, record) {
  const { commit, sdk } = record
  assert.match(commit, /^[a-f0-9]{40}$/u)
  if (role === 'stable') assert.equal(commit, stableCommit)
  const archivePath = join(root, role, 'desktop-source.zip')
  const archive = await readFile(archivePath)
  assert.equal(sha(archive), record.archiveSha256)
  const entries = ['apps/dsh-desktop/package.json', 'apps/dsh-desktop/src', 'apps/dsh-desktop/runtime-support']
  assert.ok(archive.equals(await git('archive', '--format=zip', commit, ...entries)), 'Frozen Desktop source archive differs from Git')
  // Git archive applies the repository's Windows text checkout conversion.
  // Check the extracted execution files byte for byte against that archive.
  await exec('python', ['-c', [
    'import pathlib, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as archive:',
    '    root = pathlib.Path(sys.argv[2]).resolve()',
    '    for item in archive.infolist():',
    '        if item.is_dir(): continue',
    '        child = (root / item.filename).resolve()',
    '        if not child.is_relative_to(root) or child.read_bytes() != archive.read(item):',
    '            raise ValueError(f"Changed execution source: {item.filename}")',
  ].join('\n'), archivePath, join(root, role, 'sources')], { cwd: repo, windowsHide: true })
  // Check each run against its own Git-verified manifest, even if the SDK
  // changed between the baseline commit and the current candidate.
  const manifest = await readJson(join(root, role, 'sources/apps/dsh-desktop/package.json'))
  const pinned = manifest.dependencies['@deepseek-ai/dsh']
  assert.match(pinned, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u)
  if (role === 'stable') assert.equal(pinned, '0.2.3-alpha.2')
  for (const entry of Object.values(sdk)) {
    assert.equal(entry.version, pinned)
    assert.match(entry.sha256, /^[a-f0-9]{64}$/u)
  }
}

function messagesOf(events) {
  return events.filter(event => event.type === 'assistant/message').map(event => event.data)
}

function checkUsage(attempts, messages) {
  const measured = attempts.filter(request => request.sentUsage !== null)
  assert.equal(messages.length, measured.length, 'Unexpected final assistant result count')
  for (const [index, request] of measured.entries()) {
    const result = messages[index]
    assert.equal(result.message.source.provider, providerModel)
    assert.equal(result.message.source.model, providerModel)
    assert.equal(result.message.source.replayState.response.responseId, request.responseId)
    assert.equal(result.interrupted, undefined)
    const { prompt_tokens, completion_tokens, total_tokens } = request.sentUsage
    assert.deepEqual(result.usage, { inputTokens: prompt_tokens, outputTokens: completion_tokens, totalTokens: total_tokens })
  }
  return { providerReportedAttempts: measured.length, unknownProviderUsageAttempts: attempts.length - measured.length,
    totals: Object.fromEntries(['inputTokens', 'outputTokens', 'totalTokens'].map(key => [key,
      messages.reduce((sum, message) => sum + message.usage[key], 0),
    ])) }
}

function messageTexts(messages) {
  return messages.flatMap(message => message.message.content.filter(block => block.type === 'text').map(block => block.text))
}

async function checkCase(root, role, sample, requests) {
  const { task, initial, followup, snapshot } = sample
  const spec = expected[task.case]
  assert.equal(task.id, `${task.case}-${task.repetition}`)
  assert.equal(task.prompt, `Run the synthetic network benchmark task [network-fixture:${task.id}].`)
  assert.equal(task.recovery, `Verify the interrupted synthetic task [network-recovery:${task.id}] without running a tool or writing a file.`)
  assert.equal(task.agentPreset, 'standard')
  const original = requests.filter(request => request.stage === 'original')
  const recovery = requests.filter(request => request.stage === 'recovery')
  assert.deepEqual(original.map(request => request.reply), spec.original)
  assert.deepEqual(recovery.map(request => request.reply), spec.recovery ? ['complete'] : [])
  for (const request of [...original, ...recovery]) {
    assert.match(request.requestSha256, /^[a-f0-9]{64}$/u)
    assert.ok(Number.isSafeInteger(request.requestBytes) && request.requestBytes > 0)
    if (!['complete', 'tool'].includes(request.reply)) assert.equal(request.sentUsage, null)
  }
  if (task.case === 'cancel-pending') {
    assert.deepEqual(initial.cancelled, { accepted: true })
    assert.equal(initial.streamClosed, true)
    assert.equal(original[0].closedBeforeFinish, true)
  } else assert.equal(initial.cancelled, null)
  assert.equal(initial.result.reason, 'idle')
  assert.ok(initial.elapsedMs >= 0 && initial.elapsedMs < 15_000)
  if (spec.recovery) {
    assert.equal(followup.result.reason, 'idle')
    assert.ok(followup.elapsedMs >= 0 && followup.elapsedMs < 15_000)
  } else assert.equal(followup, null)
  const events = snapshot.records.map(record => record.event)
  const unsuccessful = events.filter(event => event.type === 'assistant/attempt')
  const failures = unsuccessful.map(event => event.data.stream.find(item => item.chunk?.type === 'finish')?.chunk.reason.failure?.code ?? null)
  assert.deepEqual(failures, spec.errors)
  if (task.case === 'interrupted-after-write') {
    assert.match(JSON.stringify(unsuccessful[0].data.stream), /malformed server-sent event JSON/u)
    assert.equal(original[1].closedBeforeFinish, true)
  }
  const messages = messagesOf(events)
  const reported = checkUsage([...original, ...recovery], messages)
  assert.deepEqual(messageTexts(messages.filter(message => message.turn === 1)),
    spec.recovery ? [] : ['Loopback fixture completed.'])
  assert.deepEqual(messageTexts(messages.filter(message => message.turn === 2)),
    spec.recovery ? ['Loopback fixture recovery completed.'] : [])
  const calls = events.filter(event => event.type === 'tool/call')
  const results = events.filter(event => event.type === 'tool/result')
  const physical = await readFile(join(root, role, 'workspaces', task.id, fileName), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  assert.equal(sample.before, null)
  if (task.case === 'interrupted-after-write') {
    assert.equal(calls.length, 1)
    assert.equal(results.length, 1)
    assert.equal(calls[0].data.name, toolName)
    assert.equal(calls[0].data.callId, task.call)
    assert.equal(results[0].data.message.toolCallId, task.call)
    assert.notEqual(results[0].data.message.isError, true)
    assert.deepEqual(results[0].data.message.content, [{ type: 'text', text: '{"appended":true}' }])
    for (const postEffect of [original[1], recovery[0]]) {
      assert.deepEqual(postEffect.toolResults, [{ id: task.call, content: '{"appended":true}' }])
    }
    assert.equal(physical, line + '\n')
    assert.equal(sample.during, physical)
    assert.equal(sample.after, physical)
  } else {
    assert.equal(calls.length, 0)
    assert.equal(results.length, 0)
    assert.equal(physical, null)
    assert.equal(sample.during, null)
    assert.equal(sample.after, null)
  }
  const adapterFallbackUsage = unsuccessful.map(event => event.data.stream.find(item => item.chunk?.type === 'usage')?.chunk.usage ?? null)
  assert.ok(adapterFallbackUsage.every(value => value === null || Object.values(value).every(count => count === 0)))
  return { caseId: task.case, repetition: task.repetition, elapsedMs: initial.elapsedMs, recoveryMs: followup?.elapsedMs ?? null,
    originalRequests: original.length, recoveryRequests: recovery.length, originalReplies: original.map(row => row.reply),
    errorCodes: failures, effectCalls: calls.length, fileSha256: physical === null ? null : sha(physical),
    providerUsage: reported, sdkFallbackUsage: adapterFallbackUsage,
  }
}

async function checkRole(root, role, manifest) {
  await checkSource(root, role, manifest.sources[role])
  return checkObservation(root, role, manifest)
}

export async function checkObservation(root, role, manifest) {
  assert.deepEqual(manifest.ids, Object.keys(expected))
  assert.ok(Number.isSafeInteger(manifest.repetitions) && manifest.repetitions > 0)
  const bytes = await readFile(join(root, role, 'observation.json'))
  const evidence = JSON.parse(bytes)
  assert.equal(evidence.role, role)
  assert.equal(evidence.repetitions, manifest.repetitions)
  assert.equal(evidence.error, undefined)
  assert.deepEqual(evidence.fixtureErrors, [])
  const guard = evidence.guard.trim().split(/\r?\n/u).filter(Boolean).map(entry => JSON.parse(entry))
  assert.ok(guard.some(entry => entry.type === 'loaded' && Number.isSafeInteger(entry.pid)), 'The runtime child did not load the loopback restriction')
  const titles = evidence.requests.filter(request => request.stage === 'title')
  assert.ok(titles.every(request => request.reply === 'complete' && request.sentUsage === null))
  const tasks = evidence.requests.filter(request => request.stage !== 'title')
  assert.equal(new Set(evidence.requests.map(request => request.responseId)).size, evidence.requests.length)
  const samples = []
  for (let repetition = 0; repetition < manifest.repetitions; repetition++) {
    for (const caseId of Object.keys(expected)) {
      const id = `${caseId}-${repetition}`
      const [sample, ...duplicates] = evidence.samples.filter(item => item.task.id === id)
      assert.ok(sample && duplicates.length === 0)
      assert.equal(sample.task.repetition, repetition)
      samples.push(await checkCase(root, role, sample, tasks.filter(request => request.task === id)))
    }
  }
  assert.equal(samples.length, evidence.samples.length)
  assert.equal(tasks.length, samples.reduce((total, sample) => total + sample.originalRequests + sample.recoveryRequests, 0))
  return { role, observationSha256: sha(bytes), passedSamples: samples.length, titleRequests: titles.length,
    taskRequests: tasks.length, refusedExternalConnections: guard.filter(entry => entry.type === 'rejected'), samples }
}

async function verifyArchive() {
  const [mode, directory, extra] = process.argv.slice(2)
  assert.ok(directory && !extra && ['record', 'verify'].includes(mode), 'Usage: node scripts/verify-evolution-network-faults.mjs <record|verify> <archive>')
  const root = resolve(directory)
  const manifestText = await readFile(join(root, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  assert.deepEqual(manifest.ids, Object.keys(expected))
  assert.deepEqual(manifest.providerPolicy, { mode: 'normal', maxRetries: 2,
    retryableCodes: ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'],
    backoff: { initialDelayMs: 50, maxDelayMs: 100, jitterRatio: 0 },
  })
  assert.deepEqual(await readJson(join(root, 'execution.json')), roles.map(role => ({ role, ok: true })))
  assert.equal(manifest.paidRequests, 0)
  for (const [name, expectedHash] of Object.entries(manifest.methods)) {
    assert.match(name, /^[a-z0-9.-]+\.mjs$/u)
    assert.equal(sha((await readFile(join(repo, 'scripts', name), 'utf8')).replaceAll('\r\n', '\n')), expectedHash)
  }
  const evidence = []
  for (const role of roles) evidence.push(await checkRole(root, role, manifest))
  const methods = {}
  for (const path of ['scripts/verify-evolution-network-faults.mjs', 'apps/dsh-desktop/scripts/chat-completion-fixture.mjs']) {
    methods[path] = sha((await readFile(join(repo, path), 'utf8')).replaceAll('\r\n', '\n'))
  }
  const receipt = { id: 'evolution-network-faults-v1', manifestSha256: sha(manifestText), methods, paidRequests: 0,
    scope: 'headless-desktop-runtime-loopback-foreground-sdk-tool-fixture', reservationMeasurements: null,
    usageScope: 'fixture-reported successful attempts only; failed and cancelled wire usage is unknown',
    sources: manifest.sources, providerPolicy: manifest.providerPolicy, evidence }
  const receiptPath = join(root, 'receipt.json')
  if (mode === 'record') await writeFile(receiptPath, json(receipt), { flag: 'wx' })
  else assert.deepEqual(receipt, await readJson(receiptPath), 'Recorded receipt differs from archived data')
  console.log(json({ receiptSha256: sha(await readFile(receiptPath)), evidence: evidence.map(({ role, passedSamples, taskRequests, titleRequests,
    refusedExternalConnections }) => ({ role, passedSamples, taskRequests, titleRequests, refusedExternalConnections })) }))
}

if (import.meta.main) await verifyArchive()
