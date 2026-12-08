import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, promisify, stripVTControlCharacters } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'

const script = fileURLToPath(import.meta.url)
const repo = fileURLToPath(new URL('..', import.meta.url))
const spawn = promisify(execFile)
const sizeLimit = 16 * 1024 * 1024
const env = { ...process.env, GIT_NO_LAZY_FETCH: '1' }
delete env.NODE_OPTIONS
delete env.NODE_PATH
const exec = (program, args) => spawn(program, args, { cwd: repo, env, encoding: 'buffer', maxBuffer: sizeLimit, timeout: 60_000, windowsHide: true })
const git = async (...args) => (await exec('git', ['--no-optional-locks', '--no-replace-objects', ...args])).stdout
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const write = (path, value) => writeFile(path, value, { flag: 'wx' })
const id = 'evolution-long-test-log-v1'
const packagePath = 'packages/nbfast'
const fixture = 'scripts/evolution-test-log-fixture.cjs'
const countScript = 'scripts/count-evolution-test-log-tokens.py'
const methodFiles = ['scripts/benchmark-evolution-test-log.mjs', fixture, countScript, 'scripts/compare-evolution-workloads.mjs']
const stableCommit = '4d22449f594d823d652aa1256c53c86d114c63a2'
const variants = [
  { id: 'stable-default', role: 'stable', denoise: true },
  { id: 'current-default', role: 'current', denoise: true },
  { id: 'stable-raw-control', role: 'stable', denoise: false },
]
const repetitions = 6
const metrics = ['inlineBytes', 'inlineTokens', 'taskMs']
const pageBudget = { limit: 64, maxBytes: 65_536 }
const prompt = 'Report the test, failure and skip totals. Give each failed test name, its affected file and its stated cause if present. Use null for an unstated cause, and quote the exact status, file and cause lines supporting each finding.'

// The oracle is fixed from the test specification. The timed analyzer gets only tool text.
const expected = {
  summary: { tests: 4000, fail: 3, skipped: 1 },
  failures: [
    {
      name: 'checkout retains the selected currency',
      file: 'packages/checkout/src/currency.ts',
      cause: 'the mapper falls back to USD for JPY',
      excerpts: ['not ok 37 - checkout retains the selected currency', '# affected file: packages/checkout/src/currency.ts',
        '# reported cause: the mapper falls back to USD for JPY'],
    },
    {
      name: 'inventory preserves the SKU across a replay',
      file: 'packages/inventory/src/replay.ts',
      cause: 'the replay drops the SKU before applying the event',
      excerpts: ['not ok 2049 - inventory preserves the SKU across a replay', '# affected file: packages/inventory/src/replay.ts',
        '# reported cause: the replay drops the SKU before applying the event'],
    },
    {
      name: 'receipt export finishes with an acknowledgement',
      file: 'packages/receipts/src/export.ts',
      cause: null,
      excerpts: ['not ok 3955 - receipt export finishes with an acknowledgement', '# affected file: packages/receipts/src/export.ts'],
    },
  ],
}
const skippedRecord = 'ok 1999 - invoicing fixture is unavailable # SKIP optional fixture'
const expectedSourceSha256 = sha256(JSON.stringify(expected))

function analyzeToolText(text) {
  const summary = { tests: null, fail: null, skipped: null }
  const failures = []
  let failure
  for (const line of stripVTControlCharacters(text).split(/\r?\n/u)) {
    const total = /^# (tests|fail|skipped) (\d+)$/u.exec(line)
    if (total) summary[total[1]] = Number(total[2])
    if (line.startsWith('# Subtest:')) failure = undefined
    const status = /^not ok \d+ - (.+)$/u.exec(line)
    if (status && !/\s#\s*(?:todo|skip)\b/iu.test(status[1])) {
      failure = { name: status[1], file: null, cause: null, excerpts: [line] }
      failures.push(failure)
    }
    if (!failure) continue
    const field = /^# (affected file|reported cause): (.+)$/u.exec(line)
    if (field) {
      failure[field[1] === 'affected file' ? 'file' : 'cause'] = field[2]
      failure.excerpts.push(line)
    }
  }
  return { summary, failures }
}

async function methodDigests() {
  // Git may check out these text files with CRLF on Windows. Inputs and bundles still hash their exact bytes.
  return Promise.all(methodFiles.map(async path => {
    const text = await readFile(join(repo, path), 'utf8')
    return { path, sha256: sha256(text.replaceAll('\r\n', '\n')) }
  }))
}

function orderFor(repetition) {
  const offset = repetition % variants.length
  return [...variants.slice(offset), ...variants.slice(0, offset)]
}

function artifactPath(output, config, repetition) {
  return join(output, 'samples', `${config.id}-${repetition}.json.gz`)
}

async function sourceFiles(commit) {
  const paths = (await git('ls-tree', '-r', '--name-only', commit, '--', `${packagePath}/lib`)).toString().split('\n')
    .filter(path => /^packages\/nbfast\/lib\/(?:index|delimited-rows-[\w-]+|table-analysis-types-[\w-]+)\.js$/u.test(path))
  assert.equal(paths.length, 3, 'Expected the nbfast entry and its two eager chunks')
  return [`${packagePath}/package.json`, ...paths]
}

async function stageSources(output, revisions, ignoreDir) {
  const sources = {}
  const dependency = {}
  for (const [role, commit] of Object.entries(revisions)) {
    const files = []
    for (const path of await sourceFiles(commit)) {
      const bytes = await git('show', `${commit}:${path}`)
      const dest = join(output, 'sources', role, path)
      await mkdir(dirname(dest), { recursive: true })
      await write(dest, bytes)
      files.push({ path, sha256: sha256(bytes) })
    }
    sources[role] = { commit, files }
  }
  const dest = join(output, 'sources', 'node_modules', 'ignore')
  await mkdir(dest, { recursive: true })
  for (const name of ['package.json', 'index.js', 'LICENSE-MIT']) {
    const bytes = await readFile(join(ignoreDir, name))
    await write(join(dest, name), bytes)
    dependency[name] = sha256(bytes)
  }
  return { sources, dependency }
}

async function verifySources(output, manifest) {
  assert.equal(manifest.sources.stable.commit, stableCommit)
  assert.deepEqual(Object.keys(manifest.dependency), ['package.json', 'index.js', 'LICENSE-MIT'])
  const dependencyDir = join(output, 'sources', 'node_modules', 'ignore')
  for (const [path, digest] of Object.entries(manifest.dependency)) {
    assert.equal(sha256(await readFile(join(dependencyDir, path))), digest)
  }
  const dependency = JSON.parse(await readFile(join(dependencyDir, 'package.json'), 'utf8'))
  assert.equal(dependency.name, 'ignore')
  for (const role of ['stable', 'current']) {
    const { commit, files } = manifest.sources[role]
    assert.match(commit, /^[a-f0-9]{40}$/u)
    assert.deepEqual(files.map(({ path }) => path), await sourceFiles(commit))
    for (const { path, sha256: digest } of files) {
      const archived = await readFile(join(output, 'sources', role, path))
      assert.equal(sha256(archived), digest)
      assert.ok(archived.equals(await git('show', `${commit}:${path}`)), `Archived bytes differ from ${commit}:${path}`)
      if (path.endsWith('/package.json')) assert.equal(JSON.parse(archived).dependencies.ignore, dependency.version)
    }
  }
}

function mount(controllerModule, config) {
  const hooks = new Map()
  const tools = new Map()
  let denied = new Set()
  let principalId = 'log-owner'
  const makeAgent = id => ({ session: { id }, ctx: { tools: {
    restrict: ({ deny }) => {
      denied = new Set(deny)
      return () => { denied = new Set() }
    },
  } } })
  const agent = makeAgent('log-session')
  const ctx = {
    on: (event, handler) => { hooks.set(event, handler); return () => hooks.delete(event) },
    tools: { register: spec => { tools.set(spec.name, spec); return () => tools.delete(spec.name) } },
    userScope: { currentScope: () => ({ source: 'desktop', principalId }), canAccess: () => ({ allowed: true }) },
  }
  const getSettings = () => {
    const settings = controllerModule.defaultSettings()
    if (!config.denoise) settings.denoise.test = false
    return settings
  }
  const controller = new controllerModule.FastOpsController({ ctx, getSettings })
  const stop = controller.mount()
  controller.applyToAgent(agent)
  const postExecute = hooks.get('tools/post-execute')
  const tool = tools.get('fast_result')
  const resultVisible = () => !denied.has('fast_result')
  const page = (args, owner = agent) => tool.execute(args, { agent: owner })
  function deniedReads(args) {
    const foreignSession = page(args, makeAgent('other-session'))
    principalId = 'other-owner'
    try { return { foreignSession, foreignPrincipal: page(args) } } finally { principalId = 'log-owner' }
  }
  return {
    project: raw => postExecute({ name: 'pwsh', arguments: { command: 'node --test --test-reporter=tap' }, agent }, {
      isError: false, value: { kind: 'foreground', exitCode: 1, stdout: { truncated: false }, stderr: { truncated: false } },
      content: [{ type: 'text', text: raw }],
    }, async () => ({ kind: 'accept' })),
    page, render: (args, result) => tool.output.render(args, result)[0].text,
    resultVisible, deniedReads, stop,
  }
}

async function sample(output, config, repetition) {
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'))
  const raw = await readFile(join(output, 'input.tap'))
  const rawText = raw.toString('utf8')
  const source = manifest.sources[config.role]
  const sourceHashes = await Promise.all(source.files.map(async ({ path }) => (
    sha256(await readFile(join(output, 'sources', config.role, path)))
  )))
  const bundlePath = join(output, 'sources', config.role, packagePath, 'lib/index.js')
  const session = mount(await import(pathToFileURL(bundlePath).href), config)
  try {
    const hiddenBefore = !session.resultVisible()
    const started = performance.now()
    const decision = await session.project(rawText)
    const inline = decision.content?.[0]?.text ?? rawText
    const projected = performance.now()
    const conclusion = analyzeToolText(inline)
    const answered = performance.now()
    const refId = /full raw output: (ref:\/\/[^\s]+) via fast_result/u.exec(inline)?.[1] ?? null
    const visibleAfter = session.resultVisible()
    const pages = []
    let deniedReads = null
    let rawRecoveryMs = null
    if (refId && visibleAfter) {
      const retrievalStarted = performance.now()
      let offset = 0
      while (offset !== null) {
        const args = { action: 'page', refId, offset, ...pageBudget }
        const page = session.page(args)
        pages.push(session.render(args, page))
        offset = page.ok && page.nextOffset > offset && page.nextOffset <= raw.length ? page.nextOffset : null
      }
      rawRecoveryMs = performance.now() - retrievalStarted
      deniedReads = session.deniedReads({ action: 'page', refId, ...pageBudget })
    }
    const observed = {
      id: config.id, repetition, pid: process.pid, inputSha256: sha256(raw), sourceHashes,
      inline, conclusion, refId, hiddenBefore, visibleAfter, pages, deniedReads,
      timing: { projectionMs: projected - started, analysisMs: answered - projected, taskMs: answered - started, rawRecoveryMs },
    }
    await write(artifactPath(output, config, repetition), gzipSync(JSON.stringify(observed)))
  } finally {
    session.stop()
  }
}

const isMeasure = number => Number.isFinite(number) && number >= 0

function locateExcerpts(lines, excerpts) {
  const start = lines.indexOf(excerpts[0])
  if (start < 0) return null
  const next = lines.findIndex((line, index) => index > start && line.startsWith('# Subtest:'))
  let offset = start
  const locations = []
  for (const text of excerpts) {
    const line = lines.indexOf(text, offset)
    if (line < 0 || (next >= 0 && line >= next)) return null
    locations.push({ line: line + 1, text })
    offset = line + 1
  }
  return locations
}

function grade(raw, observed, config) {
  const sourceEvidence = JSON.stringify(observed.conclusion)
  const rawLines = raw.toString().split(/\r?\n/u)
  const inlineLines = observed.inline.split(/\r?\n/u)
  const citations = expected.failures.map(({ name, excerpts }) => ({ name, raw: locateExcerpts(rawLines, excerpts) }))
  const summaryLines = Object.entries(expected.summary).map(([name, count]) => `# ${name} ${count}`)
  const quality = isDeepStrictEqual(observed.conclusion, expected)
    && [skippedRecord, ...summaryLines].every(line => rawLines.includes(line) && inlineLines.includes(line))
    && citations.every(({ raw: locations }) => locations)
    && expected.failures.every(({ excerpts }) => locateExcerpts(inlineLines, excerpts))
  const pages = observed.pages.map(text => JSON.parse(text))
  let rowCount = 0
  const flow = pages.every((page, index) => {
    const offset = rowCount
    const validRows = Array.isArray(page.items) && page.items.length > 0 && page.items.length <= pageBudget.limit
      && page.items.every(item => typeof item.text === 'string' && Object.keys(item).length === 1)
    if (!validRows) return false
    rowCount += page.items.length
    const last = index === pages.length - 1
    return page.ok && page.refId === observed.refId && page.offset === offset
      && page.nextOffset === (last ? null : rowCount) && page.complete === last
      && page.totalFiltered === pages[0].totalFiltered && page.totalFiltered >= rowCount
      && Buffer.byteLength(JSON.stringify(page.items)) <= pageBudget.maxBytes
  })
  const recovered = config.denoise ? Buffer.from(pages.flatMap(page => page.items ?? []).map(item => item.text).join(''))
    : Buffer.from(observed.inline)
  const integrity = raw.equals(recovered) && observed.hiddenBefore && (config.denoise
    ? Boolean(observed.refId) && observed.visibleAfter && flow && rowCount > 0 && rowCount === pages[0].totalFiltered
    : observed.refId === null && !observed.visibleAfter && pages.length === 0)
  const denied = { ok: false, refId: observed.refId, error: 'reference-not-found' }
  const ownership = config.denoise ? isDeepStrictEqual(observed.deniedReads, { foreignSession: denied, foreignPrincipal: denied })
    : observed.deniedReads === null
  return { gates: { quality, integrity, ownership, privacy: ownership }, sourceEvidence, citations, recoveredSha256: sha256(recovered) }
}

function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return { min: sorted[0], median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2, max: sorted.at(-1) }
}

async function audit(output, tokenizerDir) {
  const manifestText = await readFile(join(output, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  const raw = await readFile(join(output, 'input.tap'))
  const inputSha256 = sha256(raw)
  assert.equal(manifest.id, id)
  assert.deepEqual(manifest.methods, await methodDigests())
  assert.deepEqual(manifest.variants, variants)
  assert.deepEqual(manifest.order, Array.from({ length: repetitions }, (_, i) => orderFor(i).map(config => config.id)))
  assert.deepEqual(manifest.metrics, metrics)
  assert.deepEqual(manifest.cases, [{ id, inputSha256, repetitions, expectedSourceSha256 }])
  assert.deepEqual(manifest.fixture, { prompt, bytes: raw.length, testExit: 1, stderrBytes: 0 })
  assert.ok(raw.length > 512 * 1024 && Buffer.from(raw.toString()).equals(raw), 'Expected a long UTF-8 TAP input')
  await verifySources(output, manifest)

  const files = variants.flatMap(config => Array.from({ length: repetitions }, (_, index) => artifactPath(output, config, index)))
  const records = await Promise.all(files.map(async path => {
    const bytes = await readFile(path)
    return { sha256: sha256(bytes), observed: JSON.parse(gunzipSync(bytes, { maxOutputLength: sizeLimit })) }
  }))
  const { samples: tokenSamples, ...tokenizer } = JSON.parse((await exec('python', [join(repo, countScript), tokenizerDir, ...files])).stdout)
  assert.equal(tokenSamples.length, files.length)
  const evidence = {
    schemaVersion: 1, manifestSha256: sha256(manifestText), baseline: variants[0].id,
    scope: 'registered-nbfast-hook-and-result-tool-with-local-service-double',
    modelCalls: 0, providerMeasurements: null, tokenizer,
    variants: variants.map((config, variantIndex) => ({ id: config.id, samples: Array.from({ length: repetitions }, (_, repetition) => {
      const index = variantIndex * repetitions + repetition
      const { sha256: artifactSha256, observed } = records[index]
      const tokens = tokenSamples[index]
      assert.equal(observed.id, config.id)
      assert.equal(observed.repetition, repetition)
      assert.ok(Number.isSafeInteger(observed.pid) && observed.pid > 0)
      assert.equal(observed.inputSha256, inputSha256)
      assert.deepEqual(observed.sourceHashes, manifest.sources[config.role].files.map(file => file.sha256))
      const { projectionMs, analysisMs, taskMs, rawRecoveryMs } = observed.timing
      assert.ok([projectionMs, analysisMs, taskMs, tokens.inlineTokens, tokens.rawPageTokens].every(isMeasure))
      assert.ok(Math.abs(taskMs - projectionMs - analysisMs) < 1e-6)
      assert.ok(rawRecoveryMs === null || isMeasure(rawRecoveryMs))
      const result = grade(raw, observed, config)
      return {
        caseId: id, repetition, inputSha256, artifactSha256, ...result, sourceSha256: sha256(result.sourceEvidence),
        metrics: { inlineBytes: Buffer.byteLength(observed.inline), inlineTokens: tokens.inlineTokens, taskMs },
        projectionMs, analysisMs, rawRecoveryMs, rawPageCount: observed.pages.length,
        rawPageBytes: observed.pages.reduce((total, page) => total + Buffer.byteLength(page), 0), rawPageTokens: tokens.rawPageTokens,
      }
    }) })),
  }
  const comparison = compareEvolutionWorkloads(manifestText, evidence)
  const [baseline, current] = evidence.variants
  const paired = comparison.variants.slice(0, 2).every(variant => variant.eligible)
    ? Object.fromEntries(['projectionMs', 'analysisMs', 'taskMs', 'rawRecoveryMs'].map(key => [key,
      distribution(current.samples.map((sample, index) => (sample[key] ?? sample.metrics[key])
        - (baseline.samples[index][key] ?? baseline.samples[index].metrics[key]))),
    ])) : null
  const summary = {
    samples: files.length, inputSha256, inputBytes: raw.length, pairedCurrentMinusStableMs: paired,
    variants: evidence.variants.map((variant, index) => ({
      id: variant.id, samplesPassed: variant.samples.filter(sample => Object.values(sample.gates).every(Boolean)).length,
      medians: comparison.variants[index].cases[0].medians,
      projectionMs: distribution(variant.samples.map(sample => sample.projectionMs)),
      rawRecoveryMs: variant.samples.every(sample => sample.rawRecoveryMs !== null)
        ? distribution(variant.samples.map(sample => sample.rawRecoveryMs)) : null,
      rawPageCount: distribution(variant.samples.map(sample => sample.rawPageCount)),
      rawPageBytes: distribution(variant.samples.map(sample => sample.rawPageBytes)),
      rawPageTokens: distribution(variant.samples.map(sample => sample.rawPageTokens)),
    })),
  }
  return { evidence, comparison, summary }
}

async function run(output, ignoreDir, tokenizerDir, revision) {
  const currentCommit = (await git('rev-parse', '--verify', `${revision}^{commit}`)).toString().trim()
  await mkdir(output)
  await mkdir(join(output, 'samples'))
  const runner = await exec(process.execPath, ['--test', '--test-reporter=tap', fixture]).then(
    () => assert.fail('The fixture is expected to contain three failed tests'), error => {
      assert.equal(error.code, 1, 'Unexpected TAP runner exit')
      assert.equal(error.stderr.length, 0, 'Unexpected stderr while capturing TAP')
      return error
    },
  )
  const raw = runner.stdout
  await write(join(output, 'input.tap'), raw)
  const { sources, dependency } = await stageSources(output, { stable: stableCommit, current: currentCommit }, ignoreDir)
  const manifest = {
    schemaVersion: 1, id, methods: await methodDigests(), variants, metrics, sources, dependency,
    cases: [{ id, inputSha256: sha256(raw), repetitions, expectedSourceSha256 }],
    fixture: { prompt, bytes: raw.length, testExit: runner.code, stderrBytes: runner.stderr.length },
    order: Array.from({ length: repetitions }, (_, index) => orderFor(index).map(config => config.id)),
    node: process.version, platform: process.platform, arch: process.arch,
  }
  await write(join(output, 'manifest.json'), json(manifest))
  await verifySources(output, manifest)
  for (let repetition = 0; repetition < repetitions; repetition++) {
    for (const config of orderFor(repetition)) {
      await exec(process.execPath, [script, 'sample', output, config.id, String(repetition)])
    }
  }
  const receipt = await audit(output, tokenizerDir)
  await write(join(output, 'receipt.json'), json(receipt))
  console.log(json(receipt.summary))
  assert.ok(receipt.comparison.variants.every(variant => variant.eligible), 'A benchmark gate failed. See receipt.json.')
}

const [mode, outputArg, ...args] = process.argv.slice(2)
assert(outputArg, 'Usage: node scripts/benchmark-evolution-test-log.mjs run <new-output-dir> <installed-ignore-dir> <tokenizer-assets-dir> [current-Git-revision] | verify <output-dir> <tokenizer-assets-dir>')
const output = resolve(outputArg)
if (mode === 'sample') {
  const config = variants.find(variant => variant.id === args[0])
  const repetition = Number(args[1])
  assert.ok(args.length === 2 && config && Number.isSafeInteger(repetition) && repetition >= 0 && repetition < repetitions)
  await sample(output, config, repetition)
} else if (mode === 'run') {
  assert.ok(args.length === 2 || args.length === 3, 'Provide the installed ignore and tokenizer assets directories')
  await run(output, resolve(args[0]), resolve(args[1]), args[2] ?? 'HEAD')
} else {
  assert.ok(mode === 'verify' && args.length === 1, 'Provide one tokenizer assets directory')
  const receipt = await audit(output, resolve(args[0]))
  assert.deepEqual(receipt, JSON.parse(await readFile(join(output, 'receipt.json'), 'utf8')), 'Receipt differs from archived data')
  console.log(json(receipt.summary))
  assert.ok(receipt.comparison.variants.every(variant => variant.eligible), 'A verified benchmark gate failed')
}
