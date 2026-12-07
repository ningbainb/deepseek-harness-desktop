import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'

const NOW = 1_785_000_000_000
const REPETITIONS = 7
const MARKER = 'Synthetic private task instruction'
const WORKLOADS = [
  { id: 'live-mixed-ledger', historicalTasks: 37, historicalRuns: 2, targets: 1, reopen: false },
  { id: 'reopened-shared-batch', historicalTasks: 173, historicalRuns: 3, targets: 3, reopen: true },
]
const METRICS = ['latencyMs', 'settlementWrites', 'requestBytes']
const SOURCE_FILES = [
  ['controller', 'core/controller.ts'],
  ['client', 'client/v3-host-store.ts'],
  ['host', 'host/v3-file-store.ts'],
  ['routes', 'host/v3-routes.ts'],
  ['sqlite', 'host/ledger-sqlite-endpoint.ts'],
]
const sha256 = data => createHash('sha256').update(data).digest('hex')

function task(id, status, executions = [], runs = []) {
  return { id, title: 'Fixture ' + id, description: 'Fixed ledger fixture', prompt: MARKER + ' ' + id,
    status, createdAt: NOW - 60_000, updatedAt: NOW - 60_000, executions, runs, isolationMode: 'shared-workspace' }
}

function targetRun(id) {
  return { runId: 'run-' + id, sessionId: 'session-' + id, workspaceId: 'workspace-local', startedAt: NOW }
}

function fixture(spec) {
  const evidences = []
  const tasks = Array.from({ length: spec.historicalTasks }, (_, index) => {
    const id = 'history-' + index
    const runs = Array.from({ length: spec.historicalRuns }, (_, slot) => {
      const { runId, sessionId, workspaceId } = targetRun(id + '-' + slot)
      const startedAt = NOW - 60_000 - slot * 1000
      const finishedAt = startedAt + 500
      const evidenceId = 'ev-' + runId
      evidences.push({ evidenceId, runId, sessionId, workspaceId, startedAt, finishedAt, resultStatus: 'accepted',
        changedFiles: [], additions: 0, deletions: 0, clean: true, dirty: false, diffSource: 'unavailable', audit: [] })
      return { evidenceId, runId, sessionId, workspaceId, startedAt, finishedAt,
        resultStatus: 'accepted', runtimeProviderEvidence: {} }
    })
    const executions = runs.map(({ runId, sessionId, workspaceId, startedAt, finishedAt }) => ({
      id: runId, runId, sessionId, workspaceId, startedAt, endedAt: finishedAt, finishedAt, result: 'succeeded',
    }))
    return task(id, 'done', executions, runs)
  })
  const targets = Array.from({ length: spec.targets }, (_, index) => 'target-' + index)
  for (const id of targets) {
    const run = targetRun(id)
    tasks.push(spec.reopen ? task(id, 'running', [{ ...run, id: run.runId }], [
      { ...run, resultStatus: 'running', runtimeProviderEvidence: {} },
    ]) : task(id, 'todo'))
  }
  const seed = { tasks, evidences, projects: [] }
  return { spec, seed, targets, inputSha256: sha256(JSON.stringify({ spec, seed, targets })) }
}

async function loadVariant(id, root) {
  const files = await Promise.all(SOURCE_FILES.map(async ([name, relative]) => {
    const url = pathToFileURL(join(root, 'packages/dsh-task-board/src', relative))
    return { name, sha256: sha256(await readFile(url)), exports: await import(url) }
  }))
  return { id, modules: Object.fromEntries(files.map(file => [file.name, file.exports])),
    source: { commit: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      sha256: Object.fromEntries(files.map(file => [file.name, file.sha256])) }, samples: [] }
}

function terminalBundle(document, targets) {
  return targets.every(id => {
    const task = document.tasks.find(candidate => candidate.id === id)
    const { runId, sessionId, workspaceId } = targetRun(id)
    const run = task?.runs?.find(candidate => candidate.runId === runId)
    const execution = task?.executions.find(candidate => candidate.id === runId)
    const evidence = document.evidences.find(candidate => candidate.evidenceId === run?.evidenceId)
    return task?.status === 'done' && execution?.result === 'succeeded'
      && execution.sessionId === sessionId && execution.finishedAt === NOW
      && run?.resultStatus === 'awaiting-review' && evidence?.runId === runId
      && evidence.sessionId === sessionId && evidence.workspaceId === workspaceId
      && evidence.resultStatus === 'awaiting-review' && evidence.diffSource === 'unavailable'
  })
}

async function measure(variant, fixture, repetition, output) {
  const runDirectory = join(output, `${fixture.spec.id}-${variant.id}-${repetition}`)
  await mkdir(runDirectory)
  const { HostTaskStoreV3 } = variant.modules.host
  const host = new HostTaskStoreV3({ path: join(runDirectory, 'authorized', 'tasks-v3.json'), storage: 'sqlite', now: () => NOW })
  const other = new HostTaskStoreV3({ path: join(runDirectory, 'other-profile', 'tasks-v3.json'), storage: 'sqlite', now: () => NOW })
  const family = variant.modules.routes.makeTaskBoardV3Routes(host)
  const ledgerRoute = family.routes.find(route => route.path === variant.modules.client.TASK_BOARD_V3_API_PATH)
  assert.ok(ledgerRoute)
  let hostError
  const server = createServer((request, response) => {
    if (request.url !== ledgerRoute.path) { response.writeHead(404).end(); return }
    void ledgerRoute.handler(request, response).catch(error => {
      hostError = error
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  let controller
  let deadline
  try {
    const seed = await host.save(fixture.seed)
    const separate = await other.save([task('other-profile-only', 'todo')])
    await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
    const origin = 'http://127.0.0.1:' + server.address().port
    const complete = Promise.withResolvers()
    const resume = Promise.withResolvers()
    let start
    let settlementWrites = 0
    let requestBytes = 0
    let executions = 0
    const client = new variant.modules.client.RemoteTaskStoreV3(async (path, options) => {
      assert.equal(path, ledgerRoute.path)
      const timedWrite = start !== undefined && options?.method === 'PUT'
      if (timedWrite) {
        settlementWrites++
        requestBytes += Buffer.byteLength(options.body, 'utf8')
      }
      const response = await fetch(origin + path, { ...options, signal: AbortSignal.timeout(15_000) })
      if (timedWrite && response.ok && terminalBundle(JSON.parse(options.body), fixture.targets)) {
        complete.resolve(performance.now() - start)
      }
      return response
    })
    const settled = (taskId, executionId) => ({ kind: 'settled', taskId, executionId, outcome: 'succeeded' })
    const exec = {
      async run(task, execution, emit) {
        executions++
        const { sessionId, workspaceId } = targetRun(task.id)
        assert.equal(await emit({ kind: 'started', taskId: task.id, executionId: execution.id,
          sessionId, workspaceId, turnBoundary: { seq: 3 } }), true)
        start = performance.now()
        emit(settled(task.id, execution.id))
      },
      async reconcile(task) {
        await resume.promise
        return settled(task.id, targetRun(task.id).runId)
      },
    }
    controller = new variant.modules.controller.BoardController({
      store: client, evidenceStore: client, exec, now: () => NOW, uuid: () => targetRun(fixture.targets[0]).runId,
      sessions: { list: { getSnapshot: () => ({ current: undefined }), subscribe: () => () => {} }, open: () => {} },
    })
    await controller.start()
    if (fixture.spec.reopen) {
      start = performance.now()
      resume.resolve()
    } else {
      assert.equal(await controller.runTask(fixture.targets[0]), true)
    }
    const latencyMs = await Promise.race([complete.promise, new Promise((_, reject) => {
      deadline = setTimeout(() => reject(hostError ?? new Error('Complete settlement document was not published')), 15_000)
    })])
    const acknowledged = await controller.waitForPersistence()
    const saved = await host.load()
    const stable = saved.tasks.filter(row => !fixture.targets.includes(row.id))
    const priorIds = new Set(seed.evidences.map(row => row.evidenceId))
    const prior = saved.evidences.filter(row => priorIds.has(row.evidenceId))
    const quality = acknowledged && terminalBundle(saved, fixture.targets) && executions === (fixture.spec.reopen ? 0 : 1)
    const ownership = isDeepStrictEqual(await other.load(), separate)
    const privacy = !JSON.stringify(saved.evidences).includes(MARKER)
    const integrity = isDeepStrictEqual(stable, seed.tasks.filter(row => !fixture.targets.includes(row.id)))
      && isDeepStrictEqual(prior, seed.evidences) && saved.evidences.length === prior.length + fixture.targets.length
    const source = { tasks: saved.tasks, evidences: saved.evidences, projects: saved.projects }
    return { caseId: fixture.spec.id, repetition, inputSha256: fixture.inputSha256, sourceSha256: sha256(JSON.stringify(source)),
      gates: { quality, ownership, privacy, integrity }, metrics: { latencyMs, settlementWrites, requestBytes } }
  } finally {
    clearTimeout(deadline)
    controller?.dispose()
    family.dispose()
    server.closeAllConnections()
    await new Promise(ready => server.close(ready))
    await host.close()
    await other.close()
  }
}

const [, , baselineDirectory, outputDirectory, extra] = process.argv
if (!baselineDirectory || !outputDirectory || extra) {
  throw new Error('Usage: node --experimental-transform-types scripts/benchmark-evolution-task-settlement.mjs <baseline-worktree> <new-output-directory>')
}
const output = resolve(outputDirectory)
await mkdir(output)
const fixtures = WORKLOADS.map(fixture)
const manifest = JSON.stringify({ schemaVersion: 1, id: 'task-settlement-holdout-v1', metrics: METRICS,
  cases: fixtures.map(({ spec, inputSha256 }) => ({ id: spec.id, inputSha256, repetitions: REPETITIONS })),
}, null, 2) + '\n'
await writeFile(join(output, 'manifest.json'), manifest, { flag: 'wx' })
const variants = [
  await loadVariant('baseline', resolve(baselineDirectory)),
  await loadVariant('candidate', fileURLToPath(new URL('..', import.meta.url))),
]
for (const fixture of fixtures) {
  for (let repetition = 0; repetition < REPETITIONS; repetition++) {
    const ordered = repetition % 2 ? variants.toReversed() : variants
    for (const variant of ordered) variant.samples.push(await measure(variant, fixture, repetition, output))
  }
  const outcomes = variants.flatMap(variant => variant.samples.filter(sample => sample.caseId === fixture.spec.id))
  assert.equal(new Set(outcomes.map(sample => sample.sourceSha256)).size, 1, 'Settlement changed the resulting task or Evidence')
}
const evidence = { schemaVersion: 1, manifestSha256: sha256(manifest), baseline: 'baseline',
  node: process.versions.node, platform: process.platform,
  variants: variants.map(({ id, source, samples }) => ({ id, source, samples })),
}
await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' })
const comparison = compareEvolutionWorkloads(manifest, evidence)
await writeFile(join(output, 'comparison.json'), JSON.stringify(comparison, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(comparison, null, 2))
