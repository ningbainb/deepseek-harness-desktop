import assert from 'node:assert/strict'
import { nativeOfficeEnginePackage } from './office-engine-package.mjs'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const load = path => import(pathToFileURL(path).href)
export const chatPackage = 'packages/dsh-chat-artifacts'
export const fastPackage = 'packages/nbfast'
export const csvName = 'synthetic-ledger.csv'
export const recalculatedName = 'recalculated.xlsx'

export async function produceWorkbook(sourceRoot, draft) {
  const chat = join(sourceRoot, chatPackage, 'lib', 'types')
  const { registerOfficeTools } = await load(join(chat, 'host', 'office-tools.js'))
  const { exportWorkbook, officeFilename, WORKBOOK_MIME } = await load(join(chat, 'client', 'office-export.js'))
  const session = { id: 'spreadsheet-benchmark-session' }
  const toolMap = new Map()
  registerOfficeTools({
    effect: callback => callback(),
    sessions: { get: id => id === session.id ? session : undefined },
    tools: { register: tool => toolMap.set(tool.name, tool) },
  })
  const tool = toolMap.get('create_xlsx')
  assert.ok(tool, 'The product must register its Excel tool')
  const start = performance.now()
  const value = await tool.execute(draft, { agent: { session }, signal: new AbortController().signal })
  const created = performance.now()
  const presentation = tool.output.presentationMeta(draft, value)
  const rendered = tool.output.render(draft, value)
  const bytes = exportWorkbook(presentation)
  return {
    bytes,
    observation: { tool: tool.name, rendered, filename: officeFilename(presentation.title, 'xlsx'), mime: WORKBOOK_MIME,
      createMs: created - start, exportMs: performance.now() - created },
  }
}

function officePaths(dependencyRoot) {
  const app = createRequire(join(dependencyRoot, 'apps/dsh-desktop/package.json'))
  const dsh = createRequire(app.resolve('@deepseek-ai/dsh/package.json'))
  const web = createRequire(dsh.resolve('@deepseek-ai/dsh-web-app/package.json'))
  const officePackage = web.resolve('@deepseek-ai/dsh-office-kit/package.json')
  const official = createRequire(officePackage)
  const kitPackage = official.resolve('@deepseek-ai/libreoffice-kit/package.json')
  const kit = createRequire(kitPackage)
  return { officePackage, official, kitPackage, kit }
}


export async function officeProvenance(dependencyRoot) {
  const { officePackage, kitPackage, kit } = officePaths(dependencyRoot)
  const office = JSON.parse(await readFile(officePackage, 'utf8'))
  const runtime = JSON.parse(await readFile(kitPackage, 'utf8'))
  const manifestPath = kit.resolve(`${nativeOfficeEnginePackage(runtime)}/prebuilds.json`)
  const manifestBytes = await readFile(manifestPath)
  const manifest = JSON.parse(manifestBytes)
  assert.equal(manifest.engine.kind, 'native')
  const executableSha256 = digest(await readFile(join(dirname(manifestPath), manifest.engine.executable)))
  assert.equal(executableSha256, manifest.files[manifest.engine.executable])
  return { officeKit: office.version, libreOfficeKit: runtime.version, prebuildSha256: digest(manifestBytes), executableSha256 }
}

export async function recalculate(dependencyRoot, workspace, filename, bytes) {
  const { official } = officePaths(dependencyRoot)
  const { Context } = await load(official.resolve('@deepseek-ai/cordis'))
  const sdk = await load(official.resolve('@deepseek-ai/dsh-office-kit'))
  const kit = await load(official.resolve('@deepseek-ai/libreoffice-kit'))
  const scratch = join(workspace, 'office-scratch')
  const cache = join(workspace, 'office-cache')
  await mkdir(scratch)
  await mkdir(cache)
  const environment = { TEMP: scratch, TMP: scratch, TMPDIR: scratch, LOCALAPPDATA: cache, XDG_CACHE_HOME: cache }
  const previous = Object.fromEntries(Object.keys(environment).map(name => [name, process.env[name]]))
  Object.assign(process.env, environment)
  let fiber
  try {
    const discovered = await kit.discoverRuntime()
    assert.equal(discovered.backend, 'native', 'Expected the installed native engine')
    const ctx = new Context()
    fiber = ctx.plugin(sdk.OfficeKit, { outputDirectory: join(workspace, 'office-store'), timeoutMs: 120_000,
      maxConcurrentConversions: 1, maxBackgroundConversions: 0 })
    await fiber
    const version = digest(bytes)
    const started = performance.now()
    const result = await ctx.officeKit.recalculate({ extension: 'xlsx', format: 'xlsx',
      source: { key: sdk.OfficeSourceKey(JSON.stringify({ owner: 'spreadsheet-benchmark', path: join(workspace, filename) })),
        version, bytes: bytes.length, read: async (signal, maximum) => {
          signal.throwIfAborted()
          assert.ok(bytes.length <= maximum)
          return { bytes: bytes.slice(), version }
        } },
      output: { owner: 'spreadsheet-benchmark', name: recalculatedName },
    })
    return { bytes: await readFile(result.path), elapsedMs: performance.now() - started, backend: discovered.backend }
  } finally {
    try { await fiber?.dispose() } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }
}

export async function observeTables(sourceRoot, workspace, workbookFilename, requests) {
  const api = await load(join(sourceRoot, fastPackage, 'lib', 'index.js'))
  const registrations = new Map()
  const calls = []
  let principalId = 'owner'
  let denied = new Set()
  const agent = { session: { id: 'table-session', header: { cwd: workspace } }, ctx: { tools: {
    restrict({ deny }) {
      denied = new Set(deny)
      return () => { denied = new Set() }
    },
  } } }
  const ctx = {
    tools: { register(tool) { registrations.set(tool.name, tool); return () => registrations.delete(tool.name) } },
    userScope: { currentScope: () => ({ source: 'desktop', principalId }), canAccess: () => ({ allowed: true }) },
  }
  const controller = new api.FastOpsController({ ctx, getSettings: api.defaultSettings })
  const stop = controller.mount()
  controller.applyToAgent(agent)
  const signal = new AbortController().signal
  async function call(name, args, actor = agent) {
    const spec = registrations.get(name)
    assert.ok(spec && !denied.has(name), `Expected a visible tool: ${name}`)
    const started = performance.now()
    const result = await spec.execute(args, { agent: actor, signal })
    const rendered = spec.output.render(args, result)
    assert.equal(rendered.length, 1)
    assert.equal(rendered[0].type, 'text')
    calls.push({ name, args, actor: { sessionId: actor.session.id, principalId }, content: rendered[0].text,
      elapsedMs: performance.now() - started })
    return result
  }
  try {
    for (const name of ['fast_read_table', 'fast_analyze_table']) {
      await call('fast_discover', { query: `select:${name}` })
    }
    const preview = await call('fast_read_table', requests.csvRead)
    assert.ok(preview.ok && preview.spilled && preview.ref)
    // The pinned stable bundle omits the cursor on a spill. Its public ref still supports an explicit offset.
    const cursorSource = Object.hasOwn(preview, 'nextOffset') ? 'tool' : 'preview-length'
    let offset = cursorSource === 'tool' ? preview.nextOffset : requests.csvRead.offset + preview.rows.length
    const start = offset
    let pages = 0
    while (offset !== null) {
      assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset < preview.totalRows)
      const result = await call('fast_result', { action: 'page', refId: preview.ref.refId, offset, limit: 512, maxBytes: 65_536 })
      assert.ok(result.ok && result.items.length)
      const next = result.nextOffset
      assert.ok(next === null || next > offset)
      pages++
      offset = next
    }
    const page = { action: 'page', refId: preview.ref.refId, offset: start, limit: 1 }
    await call('fast_result', page, { ...agent, session: { ...agent.session, id: 'foreign-session' } })
    principalId = 'foreign-principal'
    try { await call('fast_result', page) } finally { principalId = 'owner' }
    await call('fast_read_table', requests.csvTail)
    await call('fast_analyze_table', requests.csvAnalysis)
    await call('fast_analyze_table', { ...requests.xlsxAnalysis, path: workbookFilename })
    await call('fast_analyze_table', { ...requests.xlsxAnalysis, path: recalculatedName })
    await call('fast_read_table', { path: workbookFilename })
    await call('fast_analyze_table', { path: workbookFilename, sheet: 'Dropdowns' })
    return { cursorSource, continuationStart: start, pages, calls }
  } finally {
    stop()
  }
}
