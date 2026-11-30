import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { createFixtures, expectedFiles, sha, sortFiles, tasks } from './fixtures.mjs'

const { values } = parseArgs({ options: { out: { type: 'string' }, samples: { type: 'string', default: '7' } } })
assert(values.out, 'Usage: node scripts/bench-nbfast-search/collect.mjs --out <external evidence directory>')
const reps = Number(values.samples)
assert(Number.isSafeInteger(reps) && reps > 0, '--samples must be a positive integer')
const repository = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '../..'))
const output = resolve(values.out)
await mkdir(output, { recursive: true })
const outside = relative(repository, await realpath(output))
assert(outside === '..' || outside.startsWith('../') || outside.startsWith('..\\') || isAbsolute(outside),
  'Use an evidence directory outside the source tree')
const directory = await mkdtemp(join(output, 'workload-'))
const baseline = 'bf5b1b3aa54466d4df5b28dc500427835f2a4d93'
const git = (...args) => execFileSync('git', args, { cwd: repository, maxBuffer: 32 * 1024 * 1024 })
const packageDir = join(repository, 'packages/dsh-fast-ops')
const baselineBytes = git('show', baseline + ':packages/dsh-fast-ops/lib/index.js')
const snapshot = join(directory, 'baseline-host.mjs')
await writeFile(snapshot, baselineBytes)
const baselineUrl = pathToFileURL(snapshot).href
registerHooks({ resolve(name, context, next) {
  if (context.parentURL === baselineUrl && /^[a-z@]/i.test(name) && !name.startsWith('node:')) {
    return next(name, { ...context, parentURL: pathToFileURL(join(packageDir, 'lib/index.js')).href })
  }
  return next(name, context)
} })
const runtime = {
  baseline: await import(baselineUrl),
  current: {
    ...await import(pathToFileURL(join(packageDir, 'src/host/tool-registry.ts'))),
    ...await import(pathToFileURL(join(packageDir, 'src/core/settings.ts'))),
  },
}

// The service double is limited to registration, scoped visibility and session binding.
// The registered tool executes production code and supplies its own model-facing renderer.
function mountSession(api, root) {
  const specs = new Map()
  const steps = []
  let guidance
  let denied = new Set()
  const agent = { id: 'bench-agent', session: { id: 'bench-session', header: { cwd: root } }, ctx: {
    tools: { restrict({ deny }) { denied = new Set(deny); return () => { denied = new Set() } } },
  } }
  const ctx = {
    tools: { register(spec) { specs.set(spec.name, spec); return () => specs.delete(spec.name) } },
    systemPrompt: { section(section) { guidance = section.text; return () => {} } },
    userScope: { currentScope: () => ({ source: 'desktop', principalId: 'bench-user' }), canAccess: () => ({ allowed: true }) },
  }
  const controller = new api.FastOpsController({ ctx, getSettings: api.defaultSettings })
  const stop = controller.mount()
  controller.applyToAgent(agent)
  const visible = () => [...specs.keys()].filter(name => !denied.has(name))
  const schemas = Object.fromEntries([...specs.values()].map(({ name, description, parameters }) => [
    name, { name, description, parameters },
  ]))
  async function call(name, args, record = true) {
    const exposed = visible()
    assert(exposed.includes(name), 'Tool call before disclosure: ' + name)
    const spec = specs.get(name)
    const started = performance.now()
    const result = await spec.execute(args, { agent })
    assert(result && result.ok !== false && !result.error, name + ': ' + JSON.stringify(result))
    const content = spec.output.render(args, result).map(block => {
      assert.equal(block.type, 'text')
      return block.text
    }).join('')
    if (record) steps.push({ name, args, content, visible: exposed, elapsedMs: performance.now() - started })
    return result
  }
  return { call, steps, visible, stop, specs: schemas, guide: guidance() }
}

function routesFor(version, taskId) {
  const routes = ['resident']
  if (taskId === 'deep') routes.push('resident-window')
  if (version === 'baseline' || taskId === 'known') return routes
  routes.push('resident-find', 'progressive-cold', 'progressive-warm')
  if (['deep', 'inventory', 'project'].includes(taskId)) routes.push('progressive-default-cold')
  if (taskId === 'deep') routes.push('resident-find-window', 'progressive-window-cold', 'progressive-window-warm')
  return routes
}

function assertLine(row, file, path, line) {
  assert.equal(row.path, path)
  assert.equal(row.startLine, line)
  assert.equal(row.endLine, line)
  assert.equal(row.content, file.lines[line - 1])
  assert.equal(row.revision, file.revision)
  return { path, line, contentSha256: sha(row.content), revision: row.revision }
}

async function verifyDetails(call, route, task, selected, file, adaptive) {
  const { path, inner } = task
  const { firstLine, revision, ...selection } = selected
  if (route.includes('window')) {
    // A small pinned range is the cheaper old route for this file. Compare like with like.
    const count = 9
    const row = adaptive
      ? await call('fast_follow', { ...selection, after: count - 1 })
      : (await call('fast_read_files', { files: [{ path, offset: firstLine, limit: count, expectedRevision: revision }] })).items[0]
    assert.equal(row.path, path)
    assert.equal(row.startLine, firstLine)
    assert.equal(row.revision, file.revision)
    const range = row.content.split(/\r?\n/)
    const index = range.findIndex(text => text.includes(inner))
    assert(index >= 0)
    const line = firstLine + index
    assert.equal(range[index], file.lines[line - 1])
    return { column: range[index].indexOf(inner) + 1, path, line, contentSha256: sha(range[index]), revision: row.revision }
  }

  let line = firstLine
  const position = {}
  if (inner) {
    const result = adaptive
      ? await call('fast_follow', { ...selection, view: 'matches', pattern: inner })
      : await call('fast_search', { mode: 'grep', view: 'matches', pattern: inner, path, expectedRevision: revision })
    line = file.lines.findIndex(text => text.includes(inner)) + 1
    const hit = result.items[0]
    assert.equal(hit.line, line)
    assert.equal(hit.column, file.lines[line - 1].indexOf(inner) + 1)
    assert(hit.text.includes(inner))
    assert.equal(hit.truncated, true)
    position.column = hit.column
  }
  const row = adaptive
    ? await call('fast_follow', { ...selection, ...(inner ? { line } : {}) })
    : (await call('fast_read_files', { files: [{ path, offset: line, limit: 1, expectedRevision: revision }] })).items[0]
  return { ...position, ...assertLine(row, file, path, line) }
}

async function verifySearch(session, route, scope, task, id) {
  const { call } = session
  if (id === 'known') {
    const result = await call('fast_read_files', { files: [{ path: task.path, offset: 6, limit: 1 }] })
    return assertLine(result.items[0], scope.files.get(task.path), task.path, 6)
  }
  const bridged = route.startsWith('resident-find')
  const adaptive = bridged || route.startsWith('progressive')
  if (adaptive && !bridged) await call('fast_discover', { query: 'select:fast_find' }, route.endsWith('-cold'))
  const find = args => bridged
    ? call('fast_search', { mode: 'grep', view: 'find', ...args })
    : call('fast_find', args)
  const expected = expectedFiles(scope, task.query)
  const evidence = {
    inventorySha256: sha(JSON.stringify(expected)), matchedFiles: expected.length,
    matchingLines: expected.reduce((sum, row) => sum + row[1], 0),
  }
  if (id === 'short' || id === 'none') {
    const result = adaptive ? await find({ pattern: task.query }) : await call('fast_search', { mode: 'grep', pattern: task.query })
    assert(!session.visible().includes('fast_follow'))
    if (id === 'none') {
      assert.equal(result.complete, true)
      assert.equal(result.totalMatches, 0)
      assert.deepEqual(adaptive ? result.files : result.items, [])
      return evidence
    }
    if (!adaptive) {
      assert.equal(result.complete, true)
      assert.equal(result.totalMatches, 1)
      assert.equal(result.filesMatched, 1)
      assert.equal(result.items.length, 1)
      assert.equal(result.nextOffset, null)
    }
    const row = adaptive ? result.hit : result.items[0]
    assert.deepEqual([row.path, row.line, row.text], ['control.txt', 1, scope.files.get('control.txt').lines[0]])
    return { ...evidence, path: row.path, line: row.line, contentSha256: sha(row.text) }
  }

  const observed = []
  let offset = 0
  let selected
  do {
    const paging = offset ? { offset } : {}
    const limit = bridged || route.includes('-default-') ? {} : { limit: 48 }
    const result = adaptive
      ? await find({ pattern: task.query, ...limit, ...paging })
      : await call('fast_search', { mode: 'grep', view: 'files', pattern: task.query, ...paging })
    assert.equal(result.complete, true)
    assert.equal(result.filesMatched, evidence.matchedFiles)
    assert.equal(result.totalMatches, evidence.matchingLines)
    assert(!result.spilled, 'Fixture overview should fit inline')
    const rows = adaptive ? result.files : result.items.map(row => [row.path, row.matchingLines, row.firstLine])
    const index = rows.findIndex(row => row[0] === task.path)
    if (index >= 0) {
      selected = adaptive
        ? { refId: result.refId, index, firstLine: rows[index][2] }
        : { revision: result.items[index].revision, firstLine: rows[index][2] }
    }
    observed.push(...rows)
    assert(result.nextOffset === null || result.nextOffset > offset, 'Paging must advance')
    offset = result.nextOffset
  } while (offset !== null)
  assert.deepEqual(sortFiles(observed), expected)
  if (!task.path) return evidence
  return { ...evidence, ...await verifyDetails(call, route, task, selected, scope.files.get(task.path), adaptive) }
}

const { fixture, project } = await createFixtures(directory, git, baseline)
const registry = {}
const scenarios = {}
for (const [id, task] of Object.entries(tasks)) {
  const scope = id === 'project' ? project : fixture
  const traces = {}
  for (const [version, api] of Object.entries(runtime)) {
    for (const route of routesFor(version, id)) {
      const samples = []
      for (let i = 0; i < reps; i++) {
        const session = mountSession(api, scope.root)
        registry[version] ??= { specs: session.specs, guide: session.guide }
        try {
          const verified = await verifySearch(session, route, scope, task, id)
          if (traces['baseline/resident']) assert.deepEqual(verified, traces['baseline/resident'][0].verified)
          samples.push({ steps: session.steps, finalVisible: session.visible(), verified })
        } finally {
          session.stop()
        }
      }
      traces[version + '/' + route] = samples
      console.log(id, version + '/' + route, samples[0].steps.length, 'calls')
    }
  }
  scenarios[id] = { prompt: task.prompt, traces }
}
const currentHashes = {}
for (const sourceDir of ['src/core', 'src/host']) {
  for (const name of (await readdir(join(packageDir, sourceDir))).filter(name => name.endsWith('.ts')).sort()) {
    const path = sourceDir + '/' + name
    currentHashes[path] = sha(await readFile(join(packageDir, path)))
  }
}
const manifests = Object.fromEntries(Object.entries({ fixture, project }).map(([key, scope]) => [
  key, Object.fromEntries([...scope.files].map(([path, file]) => [path, file.revision])),
]))
const result = {
  baseline, currentHead: git('rev-parse', 'HEAD').toString().trim(), node: process.version, currentHashes,
  baselineBundleSha256: sha(baselineBytes), fixtureDirectory: relative(output, directory),
  reps, manifests, registry, scenarios,
}
await writeFile(join(output, 'wire-traces.json'), JSON.stringify(result))
