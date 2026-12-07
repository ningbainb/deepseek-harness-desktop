import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync, gunzipSync } from 'node:zlib'
import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'
import { createHistoryFixtures, expectedHistoryEvidence, gradeHistoryArtifact, historySnapshot } from './evolution-history-fixtures.mjs'
import { stageHistorySources } from './evolution-history-sources.mjs'
import { sampleTerminal, transferHistory } from './evolution-history-transport.mjs'

const script = fileURLToPath(import.meta.url)
const repository = fileURLToPath(new URL('..', import.meta.url))
const exec = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const configurations = [
  { id: 'a-stable', cache: 'stable', pipe: 'stable', memory: 'stable' },
  { id: 'b-growth', cache: 'stable', pipe: 'stable', memory: 'current' },
  { id: 'c-efficiency', cache: 'current', pipe: 'current', memory: 'stable' },
  { id: 'd-pipe-only', cache: 'stable', pipe: 'current', memory: 'stable' },
  { id: 'e-integrated', cache: 'current', pipe: 'current', memory: 'current' },
]
const entryPaths = {
  cache: 'packages/nbfast/src/host/result-cache.ts',
  pipe: 'apps/dsh-desktop/src/runtime-pipe.mjs',
  memory: 'packages/dsh-memory/lib/index.js',
}
const metrics = ['requestBytes', 'responseBytes', 'cacheWriteMs', 'cacheReadMs', 'firstFrameMs',
  'transferMs', 'memoryMs', 'wallMs', 'cpuMs', 'peakRssBytes']
const repetitions = configurations.length
const fixtureId = /^[a-z0-9][a-z0-9-]{0,63}$/u
const measurement = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const commitSha = /^[0-9a-f]{40}$/u
const sourceSha = /^[0-9a-f]{64}$/u
const sampleLimit = 48 * 1024 * 1024
const stableCommit = '4d22449f594d823d652aa1256c53c86d114c63a2'
const manifestId = 'evolution-long-history-component-matrix-v1'
const methodFiles = ['scripts/benchmark-evolution-history-matrix.mjs', 'scripts/evolution-history-fixtures.mjs',
  'scripts/evolution-history-sources.mjs', 'scripts/evolution-history-transport.mjs', 'scripts/compare-evolution-workloads.mjs',
  'scripts/source-imports.mjs']

async function methodology() {
  return Promise.all(methodFiles.map(async path => ({ path, sha256: digest(await readFile(join(repository, path))) })))
}

async function readCompressed(path) {
  const details = await stat(path)
  assert.ok(details.isFile() && details.size <= sampleLimit, 'Oversized compressed history record')
  const bytes = await readFile(path)
  assert.ok(bytes.length <= sampleLimit, 'Oversized compressed history record')
  return { bytes, body: gunzipSync(bytes, { maxOutputLength: sampleLimit }) }
}

function fixtureCases(fixtures) {
  assert.ok(fixtures.length >= 3)
  assert.equal(new Set(fixtures.map(({ id }) => id)).size, fixtures.length)
  return fixtures.map(fixture => {
    assert.match(fixture.id, fixtureId)
    return {
      id: fixture.id,
      inputSha256: digest(JSON.stringify(historySnapshot(fixture, fixture.log))),
      expectedSourceSha256: digest(expectedHistoryEvidence(fixture)),
      repetitions,
      terminalBytes: Buffer.byteLength(fixture.log),
      usedFor: fixture.usedFor,
    }
  })
}

function artifactName(variant, id, repetition) {
  return `samples/${variant}-${id}-${repetition}.json.gz`
}

async function runSample(variantId, caseId, repetitionText, output, cachePath, pipePath, memoryPath) {
  const [fixture] = createHistoryFixtures(caseId)
  const repetition = Number(repetitionText)
  if (!fixture || !configurations.some(config => config.id === variantId) || !Number.isInteger(repetition)
    || repetition < 0 || repetition >= repetitions || !output || !cachePath || !pipePath || !memoryPath) {
    throw new Error('Invalid history sample arguments')
  }
  const paths = { cache: cachePath, pipe: pipePath, memory: memoryPath }
  const [cacheModule, pipeModule, memoryModule] = await Promise.all(Object.values(paths)
    .map(path => import(pathToFileURL(path).href)))
  const sourceHashes = Object.fromEntries(await Promise.all(Object.entries(paths)
    .map(async ([component, path]) => [component, digest(await readFile(path))])))
  const inputSha256 = digest(JSON.stringify(historySnapshot(fixture, fixture.log)))
  const cpu = process.cpuUsage()
  const started = performance.now()
  const terminal = await sampleTerminal(cacheModule, fixture.log)
  const source = historySnapshot(fixture, terminal.rows.join(''))
  const transported = await transferHistory(pipeModule, source)
  const historyMs = performance.now() - started
  const historyCpu = process.cpuUsage(cpu)
  const before = digest(JSON.stringify(transported.snapshot))
  const memoryCpuStart = process.cpuUsage()
  const memoryStart = performance.now()
  const suggestion = memoryModule.proposeTurnMemory(transported.snapshot, true) ?? null
  const memoryMs = performance.now() - memoryStart
  const memoryCpu = process.cpuUsage(memoryCpuStart)
  const peakRssBytes = process.resourceUsage().maxRSS * 1024
  const sourceUnchanged = before === digest(JSON.stringify(transported.snapshot))
  const measured = {
    requestBytes: transported.requestBytes,
    responseBytes: transported.responseBytes,
    cacheWriteMs: terminal.cacheWriteMs,
    cacheReadMs: terminal.cacheReadMs,
    firstFrameMs: transported.firstFrameMs,
    transferMs: transported.transferMs,
    memoryMs,
    wallMs: historyMs + memoryMs,
    cpuMs: (historyCpu.user + historyCpu.system + memoryCpu.user + memoryCpu.system) / 1000,
    peakRssBytes,
  }
  const observation = {
    rows: terminal.rows,
    ownerRef: terminal.ownerRef,
    foreignPrincipal: terminal.foreignPrincipal,
    foreignSession: terminal.foreignSession,
    receivedSnapshot: transported.snapshot,
    append: transported.append,
    suggestion,
    sourceUnchanged,
  }
  const body = Buffer.from(JSON.stringify({ variantId, caseId, repetition, inputSha256, sourceHashes, measured, observation }))
  if (body.length > sampleLimit) throw new Error('History sample exceeds the artifact size limit')
  await writeFile(output, gzipSync(body), { flag: 'wx' })
}

async function verifySourceFiles(output, sources) {
  assert.equal(sources.stable.commit, stableCommit)
  assert.deepEqual(sources.stable.dependencies, sources.current.dependencies)
  for (const role of ['stable', 'current']) {
    const { commit, files } = sources[role]
    assert.match(commit, commitSha)
    const seen = new Set()
    for (const { path, sha256 } of files) {
      assert.ok(typeof path === 'string' && path.split('/').every(part => /^[a-zA-Z0-9_.-]+$/u.test(part) && part !== '.' && part !== '..')
        && !seen.has(path), 'Invalid source file in frozen manifest')
      assert.match(sha256, sourceSha)
      seen.add(path)
      assert.equal(digest(await readFile(join(output, 'sources', role, path))), sha256, `${role} source changed: ${path}`)
    }
    for (const entry of [...Object.values(entryPaths), 'apps/dsh-desktop/src/runtime-pipe-framing.mjs']) {
      assert.ok(seen.has(entry), `Missing ${role} entry: ${entry}`)
    }
  }
}

async function readArtifact(output, variant, fixture, frozen, repetition, sourceHashes) {
  const path = artifactName(variant.id, fixture.id, repetition)
  let record
  try {
    record = await readCompressed(join(output, path))
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  const detail = JSON.parse(record.body)
  assert.equal(detail.variantId, variant.id)
  assert.equal(detail.caseId, fixture.id)
  assert.equal(detail.repetition, repetition)
  assert.equal(detail.inputSha256, frozen.inputSha256)
  assert.deepEqual(detail.sourceHashes, sourceHashes, 'History artifact ran different source modules')
  assert.deepEqual(Object.keys(detail.measured), metrics)
  assert.ok(metrics.every(name => measurement(detail.measured[name])), 'Incomplete measurements')
  assert.ok(detail.measured.requestBytes > 0 && detail.measured.responseBytes > 0 && detail.measured.peakRssBytes > 0,
    'Missing observed transport or process measurement')
  const { gates, sourceEvidence } = gradeHistoryArtifact(fixture, detail.observation)
  return {
    caseId: fixture.id, repetition, inputSha256: frozen.inputSha256,
    artifact: path, artifactSha256: digest(record.bytes), gates,
    sourceSha256: digest(sourceEvidence), sourceEvidence, metrics: detail.measured,
  }
}

function pairedMeasurements(comparison, variants) {
  const accepted = (variant, id) => {
    const item = comparison.variants.find(row => row.id === variant.id).cases.find(row => row.id === id)
    return !item.failedGates.length && !item.missingMetrics.length && !item.missingRepetitions.length
  }
  const baseline = variants[0]
  return variants.slice(1).map(variant => ({
    id: variant.id,
    cases: comparison.variants[0].cases.map(({ id }) => {
      if (!accepted(baseline, id) || !accepted(variant, id)) return { id, paired: false }
      const before = baseline.samples.filter(sample => sample.caseId === id)
      const after = variant.samples.filter(sample => sample.caseId === id)
      const differences = Object.fromEntries(metrics.map(metric => {
        const values = after.map((sample, i) => sample.metrics[metric] - before[i].metrics[metric]).sort((a, b) => a - b)
        return [metric, { median: values[Math.floor(values.length / 2)], min: values[0], max: values.at(-1) }]
      }))
      return { id, paired: true, differences }
    }),
  }))
}

async function auditMatrix(output) {
  const manifestText = await readFile(join(output, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  const fixtures = createHistoryFixtures()
  assert.equal(manifest.id, manifestId)
  assert.deepEqual(manifest.configurations, configurations)
  assert.deepEqual(manifest.metrics, metrics)
  assert.deepEqual(manifest.cases, fixtureCases(fixtures))
  assert.deepEqual(manifest.method, await methodology())
  await verifySourceFiles(output, manifest.sources)
  for (const fixture of manifest.cases) {
    const frozenInput = await readCompressed(join(output, 'inputs', fixture.id + '.json.gz'))
    assert.equal(digest(frozenInput.body), fixture.inputSha256, `Frozen history changed: ${fixture.id}`)
  }
  const variants = configurations.map(config => ({ id: config.id, samples: [] }))
  // Each artifact is read and graded independently of the process that recorded it.
  for (const [variantIndex, variant] of variants.entries()) {
    const config = configurations[variantIndex]
    const sourceHashes = Object.fromEntries(Object.entries(entryPaths).map(([component, path]) => [
      component, manifest.sources[config[component]].files.find(entry => entry.path === path).sha256,
    ]))
    for (const [index, fixture] of fixtures.entries()) {
      for (let repetition = 0; repetition < repetitions; repetition++) {
        const sample = await readArtifact(output, variant, fixture, manifest.cases[index], repetition, sourceHashes)
        if (sample) variant.samples.push(sample)
      }
    }
  }
  const evidence = {
    schemaVersion: 1, manifestSha256: digest(manifestText), baseline: configurations[0].id,
    workload: 'local-long-history-components', observedModelCalls: 0, paidModelCalls: 0, providerMeasurements: null, variants,
  }
  const comparison = compareEvolutionWorkloads(manifestText, evidence)
  return { evidence, comparison: { ...comparison, pairedMeasurements: pairedMeasurements(comparison, variants) } }
}

function summarize({ evidence, comparison }) {
  const { variants } = evidence
  return {
    cases: comparison.variants[0].cases.length,
    repetitions,
    observed: variants.reduce((total, variant) => total + variant.samples.length, 0),
    variants: comparison.variants.map(variant => ({
      id: variant.id,
      passedCases: variant.cases.filter(item => !item.failedGates.length && item.missingRepetitions.length === 0).length,
      failedCases: variant.cases.filter(item => item.failedGates.length || item.missingRepetitions.length).map(item => item.id),
    })),
    baselineEligible: comparison.baselineEligible,
    observedModelCalls: evidence.observedModelCalls,
  }
}

async function run(output) {
  const fixtures = createHistoryFixtures()
  const cases = fixtureCases(fixtures)
  await mkdir(output)
  await mkdir(join(output, 'samples'))
  await mkdir(join(output, 'inputs'))
  const sources = await stageHistorySources(repository, join(output, 'sources'))
  const manifest = {
    schemaVersion: 1, id: manifestId, cases, metrics, configurations,
    sources: Object.fromEntries(Object.entries(sources)
      .map(([role, { commit, files, dependencies }]) => [role, { commit, files, dependencies }])),
    method: await methodology(),
    node: process.version, platform: process.platform, arch: process.arch,
  }
  await writeFile(join(output, 'manifest.json'), json(manifest), { flag: 'wx' })
  for (const fixture of fixtures) {
    const input = JSON.stringify(historySnapshot(fixture, fixture.log))
    await writeFile(join(output, 'inputs', fixture.id + '.json.gz'), gzipSync(input), { flag: 'wx' })
  }
  const failures = []
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  for (const [index, fixture] of fixtures.entries()) {
    for (let repetition = 0; repetition < repetitions; repetition++) {
      // Rotate each case through every execution position before comparing pairs.
      const offset = (repetition + index) % configurations.length
      const order = [...configurations.slice(offset), ...configurations.slice(0, offset)]
      for (const config of order) {
        const path = join(output, artifactName(config.id, fixture.id, repetition))
        try {
          await exec(process.execPath, ['--experimental-transform-types', script, 'sample', config.id, fixture.id, String(repetition),
            path, sources[config.cache].cache, sources[config.pipe].pipe, sources[config.memory].memory],
          { env, timeout: 45_000, windowsHide: true })
        } catch (error) {
          failures.push({ variant: config.id, caseId: fixture.id, repetition, code: error.code ?? error.name,
            stderr: String(error.stderr ?? '').slice(0, 2_000) })
        }
      }
    }
    console.log(`Recorded ${fixture.id}`)
  }
  await writeFile(join(output, 'execution-failures.json'), json(failures), { flag: 'wx' })
  const audited = await auditMatrix(output)
  await writeFile(join(output, 'evidence.json'), json(audited.evidence), { flag: 'wx' })
  await writeFile(join(output, 'comparison.json'), json(audited.comparison), { flag: 'wx' })
  console.log(JSON.stringify(summarize(audited)))
  assert.equal(failures.length, 0, 'History samples failed to execute; see execution-failures.json')
}

async function verify(output) {
  const audited = await auditMatrix(output)
  for (const name of ['evidence', 'comparison']) {
    assert.deepEqual(JSON.parse(await readFile(join(output, name + '.json'), 'utf8')), audited[name], `Stored ${name} differs from raw artifacts`)
  }
  const summary = summarize(audited)
  assert.equal(summary.observed, summary.cases * configurations.length * repetitions, 'Some raw history samples are missing')
  assert.deepEqual(JSON.parse(await readFile(join(output, 'execution-failures.json'), 'utf8')), [])
  console.log(JSON.stringify(summary))
}

const [mode, ...args] = process.argv.slice(2)
if (mode === 'sample') {
  assert.equal(args.length, 7)
  await runSample(...args)
} else {
  assert.ok((mode === 'run' || mode === 'verify') && args.length === 1,
    'Usage: node --experimental-transform-types scripts/benchmark-evolution-history-matrix.mjs <run|verify> <output-directory>')
  const output = resolve(args[0])
  await (mode === 'run' ? run(output) : verify(output))
}
