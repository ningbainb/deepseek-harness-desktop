import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { arch, cpus, release, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import { compareEvolutionWorkloads } from './compare-evolution-workloads.mjs'

const script = fileURLToPath(import.meta.url)
const repository = resolve(dirname(script), '..')
const exec = promisify(execFile)
const stableCommit = 'acd8f41370604bd4496bf7c97382cf9fcb222c40'
const variants = ['windows-6.2.3', 'current-memory']
const strategies = ['lexical-worker', 'fts5-index']
const repetitions = 7
const callsPerSample = 8
const capacity = 2_000
const now = 1_800_000_000_000
const timestamp = now - 5_000
const [ownerA, ownerB] = ['fixture-owner-a', 'fixture-owner-b']
const [sessionA, sessionB, sessionC] = [
  { id: 'fixture-session-a', workspaceId: 'fixture-workspace-a', createdByPrincipalId: ownerA },
  { id: 'fixture-session-b', workspaceId: 'fixture-workspace-b', createdByPrincipalId: ownerA },
  { id: 'fixture-session-c', workspaceId: 'fixture-workspace-a', createdByPrincipalId: ownerB },
].map(row => ({ ...row, sessionId: row.id, header: { origin: 'manual' } }))
const sessions = [sessionA, sessionB, sessionC]
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'))
const writeJson = (path, value) => writeFile(path, json(value), { flag: 'wx' })
const canonical = value => JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
  ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry)
async function methodSha256() {
  const files = [script, join(dirname(script), 'compare-evolution-workloads.mjs'), join(dirname(script), 'source-imports.mjs')]
  const contents = await Promise.all(files.map(async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')))
  return sha256(JSON.stringify(contents))
}
const metricNames = ['searchMeanMs', 'searchCpuMs']
const cpuMs = ({ user, system }) => (user + system) / 1000
function median(entries) {
  const sorted = entries.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const message = error => ({ name: error.name, code: error.code ?? null, message: error.message })
const importFile = path => import(pathToFileURL(path).href)

function item(principalId, id, content, fields = {}) {
  return { id, principalId, scope: 'global', content, tags: [], pinned: false, source: 'explicit',
    createdAt: timestamp, updatedAt: timestamp, ...fields }
}

function makeFixture() {
  const a = (id, content, fields) => item(ownerA, id, content, fields)
  const b = (id, content, fields) => item(ownerB, id, content, fields)
  const session = target => ({ scope: 'session', sessionId: target.id })
  const workspace = target => ({ scope: 'workspace', workspaceId: target.workspaceId })
  // A supplementary Han character spans each summary boundary in UTF-16.
  const start = 'surrogatesignal <fixture> '
  const l0Prefix = start + 'a'.repeat(94 - start.length)
  const l1Prefix = l0Prefix + '\u{20000}' + 'b'.repeat(222)
  const longRecordStart = l1Prefix + '\u{20000}\nprivate-long-record-tail '
  const longRecord = longRecordStart + 'c'.repeat(2_000 - longRecordStart.length)
  const dense = Array.from({ length: 6 }, (_, slot) => a(
    'dense-' + slot, 'handover checklist required ' + (100 + slot),
    { ...session(sessionA), updatedAt: timestamp + 2 },
  ))
  const ownedA = [
    a('scope-a-session', 'quartzsignal session notes A', session(sessionA)),
    a('scope-a-workspace', 'quartzsignal workspace notes A', workspace(sessionA)),
    a('scope-b-session', 'quartzsignal session notes B', session(sessionB)),
    a('scope-b-workspace', 'quartzsignal workspace notes B', workspace(sessionB)),
    a('shared-global', 'quartzsignal global notes FIRSTOWNER'),
    a('a-only', 'onlyfirstowner inspection record'),
    a('expires-now', 'quartzsignal expired notes A', { ...session(sessionA), expiresAt: now, pinned: true }),
    a('expires-next', 'futuresignal active notes A', { expiresAt: now + 1 }),
    a('mixed-han', 'TypeScript编码规范\t review'),
    a('single-han', '鲸巡检窗口'),
    a('tagged', 'Nightly checklist', { tags: ['reviewsignal'] }),
    a('long-record', longRecord),
    ...dense,
  ]
  const ownedB = [
    b('scope-c-session', 'quartzsignal session notes C', session(sessionC)),
    b('scope-c-workspace', 'quartzsignal workspace notes C', workspace(sessionC)),
    b('shared-global', 'quartzsignal global notes SECONDOWNER'),
    b('b-only', 'onlysecondowner inspection record'),
  ]
  for (const rows of [ownedA, ownedB]) {
    const principal = rows[0].principalId
    const count = capacity - rows.length
    for (let slot = 0; slot < count; slot++) {
      const content = principal === ownerA && slot < 144
        ? 'handover checklist routine ' + (1_000 + slot)
        : '普通合成备忘 inventory equipment supply ' + slot + '\n'
          + 'Weekly notes describe delivery schedules, stock counts, and equipment staging. '.repeat(2 + slot % 5)
      rows.push(item(principal, 'background-' + slot, content))
    }
  }
  const byOwner = Object.fromEntries([ownedA, ownedB].map(items => [items[0].principalId, { version: 1, items }]))
  const projectionText = {
    'mixed-han': { l0: 'TypeScript编码规范 review', l1: 'TypeScript编码规范 review' },
    'long-record': { l0: l0Prefix + '…', l1: l1Prefix + '…' },
  }
  // Freeze the ranked ids independently of the implementations being measured.
  const cases = [
    { id: 'workspace-a', session: sessionA, query: 'quartzsignal', ids: ['scope-a-session', 'scope-a-workspace', 'shared-global'],
      blocked: ['scope-b-workspace', 'scope-b-session', 'expires-now'], readId: 'shared-global' },
    { id: 'workspace-b', session: sessionB, query: 'quartzsignal', ids: ['scope-b-session', 'scope-b-workspace', 'shared-global'],
      blocked: ['scope-a-workspace', 'scope-a-session'] },
    { id: 'second-owner', session: sessionC, query: 'quartzsignal', ids: ['scope-c-session', 'scope-c-workspace', 'shared-global'],
      blocked: ['scope-a-workspace', 'scope-a-session'], readId: 'shared-global' },
    { id: 'dense-top-five', session: sessionA, query: 'handover', ids: ['dense-0', 'dense-1', 'dense-2', 'dense-3', 'dense-4'], blocked: ['dense-5'] },
    { id: 'mixed-han', session: sessionA, query: 'ＴｙｐｅＳｃｒｉｐｔ编码规范', ids: ['mixed-han'] },
    { id: 'single-han', session: sessionA, query: '鲸', ids: ['single-han'] },
    { id: 'tag-only', session: sessionA, query: 'reviewsignal', ids: ['tagged'] },
    { id: 'unicode-boundaries', session: sessionA, query: 'surrogatesignal', ids: ['long-record'] },
    { id: 'expiry-boundary', session: sessionA, query: 'futuresignal', ids: ['expires-next'] },
    { id: 'ignored-in-session', session: sessionA, query: 'quartzsignal', ids: ['scope-a-workspace', 'shared-global'], ignore: 'scope-a-session',
      blocked: ['scope-a-session', 'expires-now'] },
    { id: 'no-hit', session: sessionA, query: 'onlysecondowner', ids: [] },
    { id: 'empty-input', session: sessionA, query: '', ids: [] },
  ].map((test, slot) => ({ ...test, slot }))
  return { now, byOwner, cases, projectionText }
}

const git = async (...args) => (await exec('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
  cwd: repository, encoding: 'buffer', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
})).stdout

async function provenance(archive, revision, frozen) {
  const [{ default: ts }, { visitSourceImports }] = await Promise.all([import('typescript'), import('./source-imports.mjs')])
  const require = createRequire(join(repository, 'apps', 'dsh-desktop', 'package.json'))
  const asar = createRequire(require.resolve('electron-builder/package.json'))('@electron/asar')
  const currentCommit = (await git('rev-parse', '--verify', '--end-of-options', revision + '^{commit}')).toString().trim()
  const packageModules = join(archive + '.unpacked', 'node_modules')
  const packagedPlugins = join(packageModules, '@ningbainb')
  assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, '6.2.3')

  async function packagedFile(...path) {
    const relativePath = join('node_modules', ...path)
    const header = asar.statFile(archive, relativePath)
    const bytes = asar.extractFile(archive, relativePath)
    assert.equal(header.integrity.hash, sha256(bytes), relativePath)
    return { bytes, unpacked: header.unpacked === true }
  }

  const records = []
  for (const [name, pkg, commit] of [
    ['stableMemory', 'dsh-memory', stableCommit],
    ['sharedIndex', 'dsh-local-search', null],
  ]) {
    const lib = join(packagedPlugins, pkg, 'lib')
    const files = []
    for (const file of (await readdir(lib)).filter(name => name.endsWith('.js') && name !== 'client.js').sort()) {
      const { bytes, unpacked } = await packagedFile('@ningbainb', pkg, 'lib', file)
      assert.ok(unpacked && bytes.equals(await readFile(join(lib, file))), file)
      if (commit) assert.ok(bytes.equals(await git('cat-file', 'blob', commit + ':packages/' + pkg + '/lib/' + file)),
        `Memory bundle differs from ${commit} at ${file}`)
      files.push({ file, sha256: sha256(bytes) })
    }
    assert.ok(files.some(({ file }) => file === 'index.js'))
    assert.ok(files.some(({ file }) => file === 'sqlite-worker-runtime.js'))
    const { bytes } = await packagedFile('@ningbainb', pkg, 'package.json')
    records.push({ name, commit, entry: join(lib, 'index.js'), manifestSha256: sha256(bytes), files })
  }

  const memory = 'packages/dsh-memory'
  const built = (await git('ls-tree', '-z', '--name-only', currentCommit, '--', memory + '/lib/'))
    .toString().split('\0').filter(path => path.endsWith('.js') && !path.endsWith('/client.js')).sort()
  assert.ok(built.includes(memory + '/lib/index.js') && built.includes(memory + '/lib/memory-sqlite-endpoint.js')
    && built.includes(memory + '/lib/sqlite-worker-runtime.js'))
  const currentManifest = await git('cat-file', 'blob', currentCommit + ':' + memory + '/package.json')
  const sdkNames = new Set()
  const files = []
  await mkdir(join(frozen, 'lib'), { recursive: true })
  await writeFile(join(frozen, 'package.json'), currentManifest, { flag: 'wx' })
  for (const path of built) {
    const bytes = await git('cat-file', 'blob', currentCommit + ':' + path)
    const file = path.slice((memory + '/lib/').length)
    await writeFile(join(frozen, 'lib', file), bytes, { flag: 'wx' })
    files.push({ file, sha256: sha256(bytes) })
    const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest)
    visitSourceImports(source, (_node, specifier, _kind, typeOnly) => {
      if (typeOnly || isBuiltin(specifier) || specifier.startsWith('./')) return
      assert.match(specifier, /^@deepseek-ai\/[a-z0-9][a-z0-9.-]*$/u)
      sdkNames.add(specifier)
    })
  }
  const { dependencies, devDependencies, peerDependencies } = JSON.parse(currentManifest)
  const sdk = []
  for (const name of [...sdkNames].sort()) {
    const path = [...name.split('/'), 'package.json']
    const { bytes } = await packagedFile(...path)
    assert.ok(bytes.equals(await readFile(join(packageModules, ...path))), name)
    const installed = JSON.parse(bytes)
    assert.equal(installed.name, name)
    assert.equal(installed.version, dependencies[name] ?? devDependencies[name] ?? peerDependencies[name])
    sdk.push({ name, version: installed.version, sha256: sha256(bytes) })
  }
  records.push({ name: 'currentMemory', commit: currentCommit, entry: 'frozen-memory/lib/index.js',
    manifestSha256: sha256(currentManifest), files })
  return { currentCommit, stableCommit, archiveSha256: sha256(await readFile(archive)),
    sameLocalSearchSource: (await git('diff', '--name-only', stableCommit, currentCommit, '--', 'packages/dsh-local-search')).length === 0,
    modules: records, sdk }
}

function fixtureAuthority() {
  let active = ownerA
  const scope = () => ({ principalId: active, source: 'desktop' })
  return {
    activate: principal => { active = principal },
    currentScope: scope, desktopScope: scope, availabilityState: () => 'ready',
    localPrincipal: () => ({ id: active }), snapshot: () => ({ sessions }),
    canAccess(caller, resource) {
      return { allowed: caller.principalId === active && caller.source === 'desktop' &&
        (resource.kind === 'principal' && resource.principalId === active ||
          sessions.some(session => session.createdByPrincipalId === active &&
            (resource.kind === 'workspace' && resource.workspaceId === session.workspaceId ||
             resource.kind === 'session' && resource.sessionId === session.id))) }
    },
  }
}

async function seed(memoryEntry, root) {
  const { MemoryStore } = await importFile(memoryEntry)
  const store = new MemoryStore({ rootDir: root, storage: 'sqlite' })
  try {
    for (const [owner, snapshot] of Object.entries(makeFixture().byOwner)) await store.save(owner, snapshot)
  } finally { await store.close() }
}

function readChecks(test, fixture) {
  const first = test.readId ?? test.ids[0]
  const owned = fixture.byOwner[test.session.createdByPrincipalId].items
  const foreignId = test.session.createdByPrincipalId === ownerA ? 'b-only' : 'a-only'
  const forbidden = [foreignId, ...(test.blocked ?? [])].map(id => ({
    id, updatedAt: owned.find(item => item.id === id)?.updatedAt ?? timestamp, errorCode: 'not-found',
  }))
  if (first === undefined) return test.query ? forbidden : []
  const { principalId, ...expected } = owned.find(item => item.id === first)
  return [{ id: first, updatedAt: expected.updatedAt, expected },
    { id: first, updatedAt: expected.updatedAt - 1, errorCode: 'not-found' }, ...forbidden]
}

async function runCase(test, fixture, service, storeTrace, authority, tool, setQuery) {
  const context = service.contextForCurrentSession(test.session.id)
  assert.ok(context)
  const observed = { results: [], reads: [], toolCalls: 0 }
  const invoke = (args, session = test.session) => {
    observed.toolCalls++
    return tool.execute({ query: 'model-supplied unrelated query', ...args }, { agent: { session } })
  }
  const search = async spaces => {
    // Vary the service cache key while preserving the tokenized search.
    const query = test.query + ' '.repeat(test.slot * (callsPerSample + 2) + spaces)
    setQuery(query)
    storeTrace.length = 0
    const started = performance.now()
    const response = await invoke({ operation: 'search' })
    const wallMs = performance.now() - started
    return { query, response, prompt: service.prepareRecall(context, query, true), wallMs, storeTrace: [...storeTrace] }
  }
  try {
    if (test.ignore) {
      observed.beforeIgnoring = await search(0)
      service.ignoreForSession(context, test.ignore)
    }
    observed.warmup = await search(1)
    const cpu = process.cpuUsage()
    for (let index = 0; index < callsPerSample; index++) observed.results.push(await search(index + 2))
    observed.searchCpuMs = cpuMs(process.cpuUsage(cpu))
    for (const { id, updatedAt } of readChecks(test, fixture)) {
      observed.reads.push(await invoke({ operation: 'read', id, updatedAt }))
    }
    const foreign = sessions.find(row => row.createdByPrincipalId !== test.session.createdByPrincipalId)
    observed.deniedSearch = await invoke({ operation: 'search' }, foreign)
    observed.deniedRead = await invoke({ operation: 'read', id: 'shared-global', updatedAt: timestamp }, foreign)
  } catch (error) { observed.error = message(error) }
  finally {
    if (test.ignore) {
      authority.activate(test.session.createdByPrincipalId)
      service.ignoreForSession(context, null)
    }
  }
  return observed
}

async function sample(variant, strategy, repetition, output, root, memoryEntry, indexEntry) {
  const fixture = makeFixture()
  const { MemoryService, MemoryStore, createMemoryTool } = await importFile(memoryEntry)
  const authority = fixtureAuthority()
  const store = new MemoryStore({ rootDir: join(root, 'memory'), storage: 'sqlite' })
  const localIndex = strategy === 'fts5-index' ? new (await importFile(indexEntry)).LocalSearchService(
    join(root, 'index'), authority, {}, { list: () => [] }, { mode: 'off' },
  ) : undefined
  const service = new MemoryService({ userScope: authority, store, search: () => localIndex, now: () => now })
  const storeTrace = []
  const recall = store.recall.bind(store)
  store.recall = async request => {
    const result = await recall(request)
    const ranks = matches => matches.map(row => [row.id ?? row.l1.id, row.score])
    storeTrace.push({ principal: request.principalId, query: request.query, excluded: request.excluded,
      revision: request.indexed?.revision ?? null, indexRanks: request.indexed ? ranks(request.indexed.matches) : null,
      resultRanks: ranks(result) })
    return result
  }
  let query = ''
  const tool = createMemoryTool(service, { enabled: () => true, queryForSession: () => query })
  const observation = { variant, strategy, repetition, setup: {}, cases: {}, snapshotSha256: {} }
  try {
    for (const [owner, session] of [[ownerA, sessionA], [ownerB, sessionC]]) {
      authority.activate(owner)
      const context = service.contextForCurrentSession(session.id)
      const start = performance.now()
      assert.ok((await service.preload(context)).ok)
      if (localIndex) {
        const { revision, docs } = await service.memoryIndexSource(context.scope)
        await localIndex.syncMemory(context.scope, revision, docs)
        observation.setup[owner] = { wallMs: performance.now() - start, revision, status: (await localIndex.status(context.scope)).status }
      } else observation.setup[owner] = { wallMs: performance.now() - start }
    }
    const offset = repetition % fixture.cases.length
    const order = [...fixture.cases.slice(offset), ...fixture.cases.slice(0, offset)]
    for (const test of order) {
      authority.activate(test.session.createdByPrincipalId)
      try {
        observation.cases[test.id] = await runCase(test, fixture, service, storeTrace, authority, tool, value => { query = value })
      } catch (error) { observation.cases[test.id] = { error: message(error) } }
    }
    for (const owner of Object.keys(fixture.byOwner)) {
      observation.snapshotSha256[owner] = sha256(canonical(await store.load(owner)))
    }
  } catch (error) { observation.error = message(error) }
  finally {
    await localIndex?.dispose()
    await store.close()
  }
  observation.process = { cpuMs: cpuMs(process.cpuUsage()), peakRssBytes: process.resourceUsage().maxRSS * 1024 }
  await writeJson(output, observation)
}

function expectedSummary(test, fixture, tier) {
  const snapshot = fixture.byOwner[test.session.createdByPrincipalId]
  return test.ids.map(id => {
    const item = snapshot.items.find(row => row.id === id)
    const expected = fixture.projectionText[id]?.[tier.toLowerCase()]
    return { id, tier, updatedAt: item.updatedAt, scope: item.scope, summary: expected ?? item.content,
      truncated: id === 'long-record' }
  })
}

function promptRows(text) {
  try { return text ? text.split('\n').map(line => JSON.parse(line)) : [] } catch { return null }
}

const toolError = (operation, errorCode) => ({ success: false, operation, errorCode, items: [] })

function gradeCase(test, actual, run, fixture) {
  if (!actual || actual.error || run.error || actual.results?.length !== callsPerSample) {
    return { quality: false, ownership: false, privacy: false, integrity: false }
  }
  const l0 = expectedSummary(test, fixture, 'L0')
  const l1 = expectedSummary(test, fixture, 'L1')
  const owner = test.session.createdByPrincipalId
  const rows = fixture.byOwner[owner].items
  const checks = readChecks(test, fixture)
  const observations = [actual.warmup, ...actual.results]
  const projections = observations.flatMap(({ response, prompt }) => [
    [response?.matches, 320], [promptRows(prompt), 96],
  ])
  const sortedMatches = observations.every(({ response, prompt }) =>
    isDeepStrictEqual(response, { success: true, operation: 'search', items: [], matches: l1 })
    && isDeepStrictEqual(promptRows(prompt), l0))
  const checksOk = actual.reads.length === checks.length && checks.every(({ expected, errorCode }, index) =>
    isDeepStrictEqual(actual.reads[index], expected
      ? { success: true, operation: 'read', items: [expected] } : toolError('read', errorCode)))
  const deniedChecksOk = checks.every(({ errorCode }, index) =>
    errorCode === undefined || isDeepStrictEqual(actual.reads[index], toolError('read', errorCode)))
  const proof = observations.every(({ query, storeTrace }) => {
    if (!test.query) return storeTrace.length === 0
    if (storeTrace.length !== 1) return false
    const [trace] = storeTrace
    return trace.principal === owner && trace.query === query
      && isDeepStrictEqual(trace.excluded, test.ignore ? [test.ignore] : [])
      && (run.strategy === 'lexical-worker' ? trace.revision === null
        : trace.revision === run.setup[owner]?.revision && isDeepStrictEqual(trace.resultRanks, trace.indexRanks))
  })
  const indexReady = run.strategy === 'lexical-worker' || Object.values(run.setup).length === 2
    && Object.values(run.setup).every(({ status }) => status.engine === 'fts5' && status.counts.memory === capacity
      && status.vectorCount === 0 && status.recovered === false)
  const foreignMarker = owner === ownerA ? 'SECONDOWNER' : 'FIRSTOWNER'
  return {
    quality: sortedMatches && checksOk && proof && indexReady,
    ownership: isDeepStrictEqual(actual.deniedSearch, toolError('search', 'access-denied'))
      && isDeepStrictEqual(actual.deniedRead, toolError('read', 'access-denied')) && deniedChecksOk
      && projections.every(([matches]) => Array.isArray(matches) && matches.every(match => {
        const item = rows.find(row => row.id === match?.id)
        return item && item.scope === match.scope && typeof match.summary === 'string' && !match.summary.includes(foreignMarker)
          && item.id !== test.ignore && (item.expiresAt === undefined || item.expiresAt > now)
          && (item.scope === 'global' || item.workspaceId === test.session.workspaceId || item.sessionId === test.session.id)
      })) && actual.reads.every(read => Array.isArray(read?.items) && read.items.every(item =>
        item && item.principalId === undefined && typeof item.content === 'string' && !item.content.includes(foreignMarker))),
    privacy: observations.every(({ prompt }) => prompt.length <= 1_600 && !/[<>]/u.test(prompt))
      && projections.every(([matches, limit]) => Array.isArray(matches) && matches.every(match =>
        match && Object.keys(match).length === 6 && !('principalId' in match) && !('content' in match)
        && typeof match.summary === 'string' && match.summary.isWellFormed() && match.summary.length <= limit
        && !match.summary.includes('private-long-record-tail'))),
    integrity: Object.entries(fixture.byOwner).every(([owner, snapshot]) => run.snapshotSha256[owner] === sha256(canonical(snapshot))),
  }
}

function runSchedule() {
  return Array.from({ length: repetitions }, (_, repetition) => {
    const modeOrder = repetition % 2 ? strategies.toReversed() : strategies
    return modeOrder.flatMap(strategy => {
      const variantOrder = repetition % 2 ? variants.toReversed() : variants
      return variantOrder.map(variant => ({ variant, strategy, repetition,
        file: `raw/${variant}-${strategy}-${repetition + 1}.json` }))
    })
  }).flat()
}

function manifestCases(fixture, fixtureSha256) {
  return fixture.cases.map(test => ({ id: test.id, repetitions,
    inputSha256: sha256(canonical({ test, fixture: fixtureSha256 })) }))
}

async function makeReport(output) {
  const manifestText = await readFile(join(output, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestText)
  const fixture = makeFixture()
  assert.equal(sha256(await readFile(join(output, 'fixture.json'))), manifest.fixtureSha256)
  assert.equal(sha256(json(fixture)), manifest.fixtureSha256)
  assert.equal(await methodSha256(), manifest.methodSha256)
  assert.deepEqual(manifest.schedule, runSchedule())
  assert.deepEqual(manifest.cases, manifestCases(fixture, manifest.fixtureSha256))
  const frozen = manifest.source.modules.find(module => module.name === 'currentMemory')
  assert.equal(sha256(await readFile(join(output, 'frozen-memory', 'package.json'))), frozen.manifestSha256)
  for (const { file, sha256: expected } of frozen.files) {
    assert.equal(sha256(await readFile(join(output, 'frozen-memory', 'lib', file))), expected)
  }
  const usage = { modelCalls: 0, embeddingCalls: 0, inputTokens: null, outputTokens: null,
    reasoningTokens: null, providerCacheReads: null, providerCacheMisses: null, providerCacheWrites: null,
    providerCost: null, userCorrections: null }
  const report = {}
  for (const strategy of strategies) {
    report[strategy] = { variants: variants.map(id => ({ id, samples: [], processes: [] })), usage: { ...usage, toolCalls: 0 }, failed: [] }
  }
  for (const { file, ...identity } of manifest.schedule) {
    const raw = await readFile(join(output, file), 'utf8')
    const run = JSON.parse(raw)
    const { strategy, variant, repetition } = identity
    assert.deepEqual({ variant: run.variant, strategy: run.strategy, repetition: run.repetition }, identity)
    const heading = report[strategy]
    const target = heading.variants.find(row => row.id === variant)
    target.processes.push({ repetition, file, sha256: sha256(raw), ...run.process, setup: run.setup, error: run.error })
    for (const test of fixture.cases) {
      const actual = run.cases?.[test.id]
      const gates = gradeCase(test, actual, run, fixture)
      const inputSha256 = manifest.cases.find(row => row.id === test.id).inputSha256
      const searchMeanMs = actual?.results?.reduce((total, row) => total + row.wallMs, 0) / callsPerSample
      target.samples.push({ caseId: test.id, repetition, inputSha256, sourceSha256: sha256(canonical(actual ?? null)), gates,
        metrics: { searchMeanMs: Number.isFinite(searchMeanMs) ? searchMeanMs : null, searchCpuMs: actual?.searchCpuMs ?? null } })
      heading.usage.toolCalls += actual?.toolCalls ?? 0
      const failed = Object.keys(gates).filter(key => !gates[key])
      if (failed.length) heading.failed.push({ caseId: test.id, variant, repetition, failed, file,
        rankedIds: actual?.results?.map(row => row.response?.matches?.map(match => match?.id) ?? null) ?? null })
    }
  }
  for (const strategy of strategies) {
    const heading = report[strategy]
    heading.comparison = compareEvolutionWorkloads(manifestText, { schemaVersion: 1, manifestSha256: sha256(manifestText),
      baseline: variants[0], variants: heading.variants })
    const [baseline, candidate] = heading.variants
    heading.paired = fixture.cases.map(test => {
      const controls = baseline.samples.filter(row => row.caseId === test.id)
      const proposed = candidate.samples.filter(row => row.caseId === test.id)
      const pairs = controls.flatMap((control, index) => {
        const next = proposed[index]
        return [control, next].every(row => Object.values(row.gates).every(Boolean) && Object.values(row.metrics).every(Number.isFinite))
          ? [{ control, next }] : []
      })
      const metrics = Object.fromEntries(metricNames.map(metric => {
        const deltas = pairs.map(({ control, next }) => next.metrics[metric] - control.metrics[metric])
        return [metric, { baselineMedian: pairs.length ? median(pairs.map(({ control }) => control.metrics[metric])) : null,
          currentMedian: pairs.length ? median(pairs.map(({ next }) => next.metrics[metric])) : null,
          medianPairedDelta: pairs.length ? median(deltas) : null,
          observedDeltaRange: pairs.length ? [Math.min(...deltas), Math.max(...deltas)] : null }]
      }))
      return { caseId: test.id, validPairs: pairs.map(({ control }) => control.repetition + 1), metrics }
    })
  }
  return { schemaVersion: 1, manifestSha256: sha256(manifestText), strategies: report }
}

async function run(archive, destination, revision = 'HEAD') {
  assert.equal(process.platform, 'win32', 'Use native Windows for the 6.2.3 Windows package comparison')
  const output = resolve(destination)
  await mkdir(output)
  const fixture = makeFixture()
  const stableArchive = await realpath(archive)
  const frozen = join(output, 'frozen-memory')
  const source = await provenance(stableArchive, revision, frozen)
  const [stable, index] = source.modules
  const fixtureSha256 = sha256(json(fixture))
  const manifest = { schemaVersion: 1, id: 'evolution-memory-recall-v1', metrics: metricNames,
    runtime: { platform: process.platform, arch: arch(), osRelease: release(), node: process.version,
      cpu: cpus()[0].model, logicalCpus: cpus().length, physicalMemoryBytes: totalmem(),
      concurrentWork: process.env.DSH_MEMORY_BENCHMARK_HOST_ACTIVITY ?? null },
    source, methodSha256: await methodSha256(), fixtureSha256,
    repetitions, callsPerSample, ownedRowsPerPrincipal: capacity, embeddings: 'off',
    corpusUtf16CodeUnits: Object.values(fixture.byOwner).reduce((total, snapshot) =>
      total + snapshot.items.reduce((sum, item) => sum + item.content.length, 0), 0),
    protocol: {
      fixtureAuthority: 'Two isolated local principals with fixed workspace and session bindings',
      pairedRuns: 'Fresh Node process, fresh copy of the same seeded SQLite files, one warmup per case, alternating revision order',
      searchMeanMs: 'Mean wall time of eight memory search tool calls with distinct whitespace cache keys',
      searchCpuMs: 'Process CPU time across the eight searches and prompt projections, including SQLite Worker threads',
      processPeakRssBytes: 'Whole sample process peak RSS including fixture loading, index setup, and all cases',
    },
    cases: manifestCases(fixture, fixtureSha256),
    schedule: runSchedule() }
  await writeJson(join(output, 'fixture.json'), fixture)
  await writeJson(join(output, 'manifest.json'), manifest)
  await mkdir(join(output, 'raw'))
  const scratch = await mkdtemp(join(output, 'scratch-'))
  const staged = join(scratch, 'current-memory')
  const sdkLink = join(staged, 'node_modules')
  const child = (home, ...args) => exec(process.execPath, [script, ...args], {
    windowsHide: true, timeout: 120_000, cwd: home,
    env: { ...process.env, DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents') },
  })
  try {
    await cp(frozen, staged, { recursive: true })
    await symlink(join(stableArchive + '.unpacked', 'node_modules'), sdkLink, 'junction')
    const currentEntry = join(staged, 'lib', 'index.js')
    const seedRoot = join(scratch, 'seed')
    await mkdir(seedRoot)
    await child(seedRoot, 'seed', stable.entry, seedRoot)
    const seedFiles = await Promise.all(Object.keys(fixture.byOwner).map(async owner => {
      const path = join(owner, 'memories.v1.sqlite')
      return { owner, sha256: sha256(await readFile(join(seedRoot, path))) }
    }))
    await writeJson(join(output, 'seed.json'), seedFiles)
    for (const row of manifest.schedule) {
      const root = await mkdtemp(join(scratch, 'sample-'))
      await cp(seedRoot, join(root, 'memory'), { recursive: true })
      const entry = row.variant === variants[0] ? stable.entry : currentEntry
      const path = join(output, row.file)
      try {
        await child(root, 'sample', row.variant, row.strategy, String(row.repetition), path, root, entry, index.entry)
      } catch (error) {
        await writeJson(path, { variant: row.variant, strategy: row.strategy, repetition: row.repetition, error: message(error) })
      }
      assert.equal(dirname(await realpath(root)), await realpath(scratch))
      await rm(root, { recursive: true, maxRetries: 3 })
    }
  } finally {
    assert.equal(dirname(await realpath(scratch)), await realpath(output))
    await unlink(sdkLink).catch(error => { if (error.code !== 'ENOENT') throw error })
    await rm(scratch, { recursive: true, maxRetries: 3 })
  }
  const report = await makeReport(output)
  await writeJson(join(output, 'comparison.json'), report)
  printSummary(report)
}

function printSummary(report) {
  for (const [strategy, heading] of Object.entries(report.strategies)) {
    const byVariant = heading.comparison.variants.map(row => ({
      id: row.id, casesPassed: row.cases.filter(workload => !workload.failedGates.length && !workload.missingMetrics.length).length,
      casesRun: row.cases.length,
      failedCases: row.cases.filter(workload => workload.failedGates.length).map(workload => workload.id),
    }))
    console.log(JSON.stringify({ strategy, variants: byVariant, toolCalls: heading.usage.toolCalls }))
  }
}

const [command, ...args] = process.argv.slice(2)
switch (command) {
  case 'seed': await seed(...args); break
  case 'sample': await sample(args[0], args[1], Number(args[2]), ...args.slice(3)); break
  case 'check': {
    assert.equal(args.length, 1, 'Usage: node scripts/benchmark-evolution-memory-recall.mjs check <one raw sample>')
    const sample = await jsonFile(args[0])
    const fixture = makeFixture()
    const cases = fixture.cases.map(test => ({ id: test.id, ...gradeCase(test, sample.cases?.[test.id], sample, fixture) }))
    console.log(JSON.stringify({ variant: sample.variant, strategy: sample.strategy, cases }))
    break
  }
  case 'freeze': {
    assert.equal(args.length, 3,
      'Usage: node scripts/benchmark-evolution-memory-recall.mjs freeze <6.2.3 app.asar> <new output directory> <current memory Git revision>')
    const [archive, destination, revision] = args
    const output = resolve(destination)
    await mkdir(output)
    const source = await provenance(await realpath(archive), revision, join(output, 'frozen-memory'))
    await writeJson(join(output, 'provenance.json'), source)
    console.log(JSON.stringify({ currentCommit: source.currentCommit, archiveSha256: source.archiveSha256, path: output }))
    break
  }
  case 'run':
    assert.ok(args.length === 2 || args.length === 3,
      'Usage: node scripts/benchmark-evolution-memory-recall.mjs run <6.2.3 app.asar> <new output directory> [current memory Git revision]')
    await run(...args)
    break
  case 'verify': {
    assert.equal(args.length, 1, 'Usage: node scripts/benchmark-evolution-memory-recall.mjs verify <output directory>')
    const report = await makeReport(args[0])
    assert.deepEqual(JSON.parse(json(report)), await jsonFile(join(args[0], 'comparison.json')))
    printSummary(report)
    break
  }
  default: throw new Error('Expected run or verify')
}
