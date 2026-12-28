import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { composeEntries, createRuntimeResolution } from '@deepseek-ai/dsh-app-boot'

const moduleUrl = new URL('../src/runtime-community-index.mjs', import.meta.url)
const appRequire = createRequire(new URL('../package.json', import.meta.url))
const officialRequire = createRequire(appRequire.resolve('@deepseek-ai/dsh/package.json'))
const { parseMarketIndex, marketInstallTarget } = await import(pathToFileURL(officialRequire.resolve('@deepseek-ai/dsh-plugin-market-index')).href)
const name = '@deepseek-ai/dsh-plugin-market'
const base = indexes => [{ insert: [{ id: 'plugin-market', name, config: { indexes, fetchTimeoutMs: 9000, cacheTtlMs: 111 }, disabled: false }] }]

test('Desktop community index exports its patch adapter', async () => {
  const module = await import(moduleUrl).catch(() => ({}))
  assert.equal(typeof module.adaptDesktopCommunityIndexPatches, 'function')
})

test('official format-1 validator accepts the named pinned catalog and retains license metadata', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  const raw = JSON.parse(await readFile(new URL('../runtime-support/community-plugin-index.json', import.meta.url), 'utf8'))
  const parsed = parseMarketIndex(raw, DESKTOP_COMMUNITY_INDEX_URL)
  assert.equal(parsed.format, 1)
  assert.match(parsed.title.en, /DSH Desktop/)
  assert.equal(parsed.title.zh, '创意工坊')
  assert.deepEqual(parsed.plugins.map(plugin => [plugin.name, plugin.versions[0].version]), [
    ['dsh-context', '0.87.1'],
    ['dsh-prompt-customizer', '2.2.0'],
    ['@michengai/dsh-im-connect', '1.0.53'],
  ])
  for (const plugin of parsed.plugins) {
    assert.ok(plugin.metadata.labels.some(label => label.startsWith('license-')))
    assert.ok(plugin.versions[0].publishTimestamp > 0)
    assert.equal(marketInstallTarget(plugin.name, plugin.versions[0]).spec, `${plugin.name}@${plugin.versions[0].version}`)
  }
  assert.match(parsed.description.en, /dsh-context-memory 1\.2\.0.*blocked/)
})

test('base empty indexes gains the community source and keeps other official Config fields', async () => {
  const { adaptDesktopCommunityIndexPatches, DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  const patches = base([])
  const before = JSON.stringify(patches)
  const row = composeEntries(adaptDesktopCommunityIndexPatches(patches, { layers: [patches, [], [], []] }))[0]
  assert.deepEqual(row.config, { indexes: [DESKTOP_COMMUNITY_INDEX_URL], fetchTimeoutMs: 9000, cacheTtlMs: 111 })
  assert.equal(row.disabled, false)
  assert.equal(JSON.stringify(patches), before)
})

test('user explicit empty indexes in profile, Home or CLI layers stays disabled', async () => {
  const { adaptDesktopCommunityIndexPatches } = await import(moduleUrl)
  for (const layer of [1, 2, 3]) {
    const layers = [base(['https://example.com/official.json']), [], [], []]
    layers[layer] = [{ id: 'plugin-market', config: { indexes: [] } }]
    const row = composeEntries(adaptDesktopCommunityIndexPatches(layers.flat(), { layers }))[0]
    assert.deepEqual(row.config.indexes, [])
  }
})

test('existing index order, user configuration and disabled state survive idempotent adaptation', async () => {
  const { adaptDesktopCommunityIndexPatches, DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  const userPatches = [{ id: 'plugin-market', config: { indexes: ['https://example.com/a.json', 'https://example.com/b.json'], fetchTimeoutMs: 7700 }, disabled: true }]
  const patches = [...base([]), ...userPatches]
  const first = adaptDesktopCommunityIndexPatches(patches, { userPatches })
  const row = composeEntries(first)[0]
  assert.deepEqual(row.config.indexes, ['https://example.com/a.json', 'https://example.com/b.json'])
  assert.equal(row.disabled, true)
  assert.equal(row.config.fetchTimeoutMs, 7700)
  assert.deepEqual(adaptDesktopCommunityIndexPatches(first, { userPatches }), first)
})

test('a saved custom source is restored beside Workshop when Desktop supplies the market rows', async () => {
  const { adaptDesktopCommunityIndexPatches, DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  const custom = 'https://example.invalid/custom-plugin-index.json'
  const userPatches = [{ id: 'plugin-market', config: { indexes: [custom], fetchTimeoutMs: 200 } }]
  const options = { enableWorkshop: true, userPatches }
  const effective = adaptDesktopCommunityIndexPatches(userPatches, options)
  const row = composeEntries(effective).find(entry => entry.id === 'plugin-market')
  assert.deepEqual(row.config, { indexes: [custom, DESKTOP_COMMUNITY_INDEX_URL], fetchTimeoutMs: 200 })
  assert.deepEqual(adaptDesktopCommunityIndexPatches(effective, options), effective)
  assert.deepEqual(userPatches[0].config.indexes, [custom])
  for (const indexes of [[], [custom, DESKTOP_COMMUNITY_INDEX_URL]]) {
    const overrides = [{ id: 'plugin-market', config: { indexes } }]
    const configured = composeEntries(adaptDesktopCommunityIndexPatches(overrides, { enableWorkshop: true, userPatches: overrides }))
    assert.deepEqual(configured.find(entry => entry.id === 'plugin-market').config.indexes, indexes)
  }
})

test('Desktop enables the official Discover source once and uses the bundled Workshop without network', async () => {
  const { adaptDesktopCommunityIndexPatches, DESKTOP_COMMUNITY_INDEX_URL, installDesktopWorkshopIndexFetch } = await import(moduleUrl)
  const options = { enableWorkshop: true }
  const first = adaptDesktopCommunityIndexPatches([], options)
  assert.deepEqual(adaptDesktopCommunityIndexPatches(first, options), first)
  assert.deepEqual(composeEntries(first).map(row => row.id), ['plugin-market', 'ui-plugin-market'])
  const calls = []
  const original = async input => { calls.push(input); return new Response('ordinary fetch') }
  const target = { fetch: original }
  const dispose = installDesktopWorkshopIndexFetch(target)
  try {
    const response = await target.fetch(DESKTOP_COMMUNITY_INDEX_URL)
    assert.equal(parseMarketIndex(await response.json(), DESKTOP_COMMUNITY_INDEX_URL).title.zh, '创意工坊')
    assert.deepEqual(calls, [])
    assert.equal(await (await target.fetch('https://example.com/index.json')).text(), 'ordinary fetch')
    assert.deepEqual(calls, ['https://example.com/index.json'])
  } finally { dispose() }
  assert.equal(target.fetch, original)
})

test('Workshop can reuse the recent installed inventory without caching other reads or crossing revisions', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL, bindDesktopBundleInventory } = await import(moduleUrl)
  let revision = 'first'
  let time = 0
  let scans = 0
  const manager = { async listBundles() { return [{ name: '@example/test', version: String(++scans), rows: [] }] } }
  const market = { async search() { return manager.listBundles() } }
  const originalRead = manager.listBundles
  const originalSearch = market.search
  const { attachMarket, invalidate, dispose } = bindDesktopBundleInventory(manager, () => revision, () => time)
  const detachMarket = attachMarket(market)
  const scan = async pending => Number((await pending)[0].version)
  try {
    assert.equal(await scan(manager.listBundles()), 1)
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 1)
    assert.equal(await scan(market.search('https://example.com/plugins.json', {})), 2)
    assert.equal(await scan(manager.listBundles()), 3)
    revision = 'second'
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 4)
    invalidate()
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 5)
    time += 5_001
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 6)
    revision = undefined
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 7)
    assert.equal(await scan(market.search(DESKTOP_COMMUNITY_INDEX_URL, {})), 8)
  } finally {
    detachMarket()
    dispose()
  }
  assert.equal(manager.listBundles, originalRead)
  assert.equal(market.search, originalSearch)
})

const suiteCatalog = JSON.parse(await readFile(appRequire.resolve('@ningbainb/ningbainbdsh/catalog.json'), 'utf8'))

test('RC1 named Workshop listings never seed or consume the complete bundle inventory', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL: url, bindDesktopBundleInventory } = await import(moduleUrl)
  const all = ['@example/one', '@example/two'].map(name => ({ name, rows: [], enabled: true }))
  const calls = []
  const manager = {
    async listBundles(options) {
      calls.push(options)
      return all.filter(row => options?.names === undefined || options.names.includes(row.name))
    },
  }
  let page
  const market = { async search() { return manager.listBundles(page === undefined ? {} : { names: page }) } }
  const bound = bindDesktopBundleInventory(manager, () => 'profile')
  const detach = bound.attachMarket(market)
  try {
    assert.deepEqual(await manager.listBundles({ names: [all[1].name] }), [all[1]])
    assert.deepEqual(await market.search(url, {}), all)
    page = [all[0].name]
    assert.deepEqual(await market.search(url, {}), [all[0]])
    assert.deepEqual(await market.search(url, {}), [all[0]])
    page = []
    assert.deepEqual(await market.search(url, {}), [])
    page = undefined
    assert.deepEqual(await market.search(url, {}), all)
    assert.deepEqual(calls, [{ names: [all[1].name] }, {}, { names: [all[0].name] }, { names: [all[0].name] }, { names: [] }])
  } finally {
    detach()
    bound.dispose()
  }
})

test('overlapping filtered reads leave an in-flight full Workshop inventory intact in either completion order', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL: url, bindDesktopBundleInventory } = await import(moduleUrl)
  const all = ['@example/a', '@example/b'].map(name => ({ name, rows: [] }))
  const calls = []
  const manager = {
    listBundles(options) {
      const pending = Promise.withResolvers()
      calls.push({ options, ...pending })
      return pending.promise
    },
  }
  const market = { async search() { return manager.listBundles() } }
  const bound = bindDesktopBundleInventory(manager, () => 'same')
  const detach = bound.attachMarket(market)
  try {
    const full = manager.listBundles({})
    const first = manager.listBundles({ names: [all[0].name] })
    const second = manager.listBundles({ names: [all[1].name] })
    const concurrent = market.search(url, {})
    assert.deepEqual(calls.map(({ options }) => options), [{}, { names: [all[0].name] }, { names: [all[1].name] }])
    calls[1].resolve([all[0]])
    assert.deepEqual(await first, [all[0]])
    calls[0].resolve(all)
    assert.deepEqual(await full, all)
    assert.deepEqual(await concurrent, all)
    calls[2].resolve([all[1]])
    assert.deepEqual(await second, [all[1]])
    assert.deepEqual(await market.search(url, {}), all)
    assert.equal(calls.length, 3)
  } finally {
    for (const call of calls) call.resolve([])
    detach()
    bound.dispose()
  }
})

test('only omitted or empty plain bundle options can use a complete Workshop scan', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL: url, bindDesktopBundleInventory } = await import(moduleUrl)
  let calls = 0
  const manager = { async listBundles() { return [{ name: 'sample', rows: [], version: String(++calls) }] } }
  let args = []
  const market = { async search() { return manager.listBundles(...args) } }
  const bound = bindDesktopBundleInventory(manager, () => 'same')
  const detach = bound.attachMarket(market)
  try {
    const complete = await manager.listBundles()
    for (args of [[{ names: undefined }], [{ future: true }], [Object.create({ names: [] })], [null], [{}, 'extra']]) {
      const previous = calls
      const result = await market.search(url, {})
      assert.equal(result[0].version, String(previous + 1))
    }
    for (args of [[], [{}], [Object.create(null)]]) assert.deepEqual(await market.search(url, {}), complete)
    assert.equal(calls, 6)
  } finally {
    detach()
    bound.dispose()
  }
})

test('slow Workshop reads share one in-flight scan, while refresh and changed profiles read again', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL: url, bindDesktopBundleInventory } = await import(moduleUrl)
  let now = 0
  let revision = 'a'
  let scans = 0
  const wait = Promise.withResolvers()
  const manager = { listBundles: async () => { scans++; await wait.promise; return [] } }
  const market = { async search() { return manager.listBundles() } }
  const bound = bindDesktopBundleInventory(manager, () => revision, () => now)
  const detach = bound.attachMarket(market)
  try {
    const pending = manager.listBundles()
    now += 40_000
    const discovery = market.search(url, {})
    assert.equal(scans, 1)
    wait.resolve()
    await Promise.all([pending, discovery])
    await market.search(url, {})
    assert.equal(scans, 1)
    await market.search(url, { refresh: true })
    assert.equal(scans, 2)
    revision = 'b'
    await market.search(url, {})
    assert.equal(scans, 3)
  } finally {
    wait.resolve()
    detach()
    bound.dispose()
  }
})

test('plugin panels share isolated display data but always read live status, review changes and explicit refresh', async () => {
  const { bindDesktopDisplayMetadata, bindDesktopBundleInventory, DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  let revision = 'one'
  let time = 0
  let reads = 0
  let enabled = false
  const packages = { resolution: {}, metaOf: () => ({ title: { en: String(++reads) } }) }
  const original = packages.metaOf
  const list = async (base = 'file:///a') => ({ enabled, meta: packages.metaOf('example', base) })
  const inventory = { list }
  const manager = { listPlugins: list, async listBundles() { return [{ name: 'example', rows: [], ...await list() }] } }
  const market = { async search() { return manager.listBundles() } }
  const metadata = bindDesktopDisplayMetadata(packages, () => revision, () => time)
  const detachInventory = metadata.attach(inventory, 'list')
  const detachPlugins = metadata.attach(manager, 'listPlugins')
  const bundles = bindDesktopBundleInventory(manager, () => revision, () => time, metadata)
  const detachMarket = bundles.attachMarket(market)
  try {
    const first = await inventory.list()
    first.meta.title.en = 'edited'
    enabled = true
    assert.deepEqual(await manager.listPlugins(), { enabled, meta: { title: { en: '1' } } })
    await manager.listBundles()
    assert.equal(reads, 1)
    assert.equal((await inventory.list('file:///b')).meta.title.en, '2')
    assert.equal((await list()).meta.title.en, '3', 'outside a panel read, query SDK directly')
    packages.resolution = {}
    await market.search(DESKTOP_COMMUNITY_INDEX_URL, {})
    assert.equal(reads, 4)
    await market.search(DESKTOP_COMMUNITY_INDEX_URL, { refresh: true })
    assert.equal(reads, 5)
    revision = 'two'
    assert.equal((await manager.listPlugins()).meta.title.en, '6')
    time += 5_001
    assert.equal((await manager.listPlugins()).meta.title.en, '7')
    revision = undefined
    await Promise.all([manager.listPlugins(), inventory.list()])
    assert.equal(reads, 9)
  } finally {
    detachMarket()
    bundles.dispose()
    detachPlugins()
    detachInventory()
    metadata.dispose()
  }
  assert.equal(packages.metaOf, original)
  assert.equal(inventory.list, list)
})

test('unknown SDK inventory formats remain readable without rewriting them', async () => {
  const { presentWorkbenchBundles } = await import('../src/workbench-bundle-presentation.mjs')
  const newer = { entries: [], cursor: 'more' }
  assert.equal(presentWorkbenchBundles(newer), newer)
  const future = { name: suiteCatalog.name, entries: [], meta: { visible: false } }
  assert.equal(presentWorkbenchBundles([future])[0], future)
  assert.deepEqual(presentWorkbenchBundles([{ name: suiteCatalog.name, rows: [null, { future: true }] }])[0].rows, [null, { future: true }])
})

function inventoryRows() {
  return Array.from({ length: 48 }, (_, id) => ({
    options: { name: 'example-' + id }, parent: { tree: { ctx: { baseUrl: 'file:///demo/' } } },
  }))
}

test('a full SDK inventory yields to pending I/O without caching live plugin state or repeating metadata', async () => {
  const { bindDesktopDisplayMetadata } = await import(moduleUrl)
  const rows = inventoryRows()
  const reads = []
  let enabled = false
  let resumedAt = 0
  const packages = { resolution: {}, metaOf(name) {
    reads.push(name)
    if (reads.length === 1) setImmediate(() => { resumedAt = reads.length; enabled = true })
    return { title: { en: name } }
  } }
  const service = {
    ctx: { loader: { entries: () => rows } },
    async list() {
      return this.ctx.loader.entries().map(({ options, parent }) =>
        ({ enabled, meta: packages.metaOf(options.name, parent.tree.ctx.baseUrl) }))
    },
  }
  const metadata = bindDesktopDisplayMetadata(packages, () => 'rev')
  const detach = metadata.attach(service, 'list')
  try {
    const result = await service.list()
    assert.ok(resumedAt > 0 && resumedAt < rows.length, 'let pending child IPC run before finishing metadata')
    assert.ok(result.every(row => row.enabled), 'the SDK must read the current state after yielding')
    assert.deepEqual(reads, rows.map(row => row.options.name))
    result[0].meta.title.en = 'changed'
    assert.equal((await service.list())[0].meta.title.en, 'example-0')
  } finally { detach(); metadata.dispose() }
})

test('a profile change during two inventory scans refreshes metadata before the SDK reads live state', async () => {
  const { bindDesktopDisplayMetadata } = await import(moduleUrl)
  const entries = inventoryRows()
  let revision = 1
  let inline = 0
  let calls = 0
  let inList = false
  const packages = { resolution: {}, metaOf() {
    if (inList) inline++
    return { title: { en: String(revision) } }
  } }
  const inventory = {
    ctx: { loader: { entries: () => entries } },
    async list() {
      calls++
      inList = true
      try { return entries.map(row => packages.metaOf(row.options.name, row.parent.tree.ctx.baseUrl).title.en) }
      finally { inList = false }
    },
  }
  const metadata = bindDesktopDisplayMetadata(packages, () => revision)
  const detach = metadata.attach(inventory, 'list')
  try {
    setImmediate(() => { revision++ })
    const lists = await Promise.all([inventory.list(), inventory.list()])
    assert.equal(calls, 2)
    assert.ok(lists.flat().every(name => name === '2'))
    assert.equal(inline, 0, 'never fall back to a whole synchronous scan after a settings change')
  } finally { detach(); metadata.dispose() }
})

test('disposing during a yielding inventory stops the scan before calling the SDK', async () => {
  const { bindDesktopDisplayMetadata } = await import(moduleUrl)
  let reads = 0
  const packages = { resolution: {}, metaOf() { reads++; return { title: { en: 'Example' } } } }
  const metadata = bindDesktopDisplayMetadata(packages, () => 'one')
  const rows = inventoryRows()
  const inventory = { ctx: { loader: { entries: () => rows } }, list() { assert.fail('disposed inventory was called') } }
  const detach = metadata.attach(inventory, 'list')
  const pending = inventory.list()
  detach()
  metadata.dispose()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(reads > 0 && reads < rows.length)
})

test('source listing uses physical pnpm SDK resources only for the active installation', async t => {
  const { bindDesktopDisplayMetadata } = await import(moduleUrl)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dsh-source-display-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const modules = join(root, 'apps', 'dsh-desktop', 'node_modules')
  const store = join(root, 'node_modules', '.pnpm')
  const name = '@deepseek-ai/dsh-client-ui-source-fixture'
  const dir = join(store, '@deepseek-ai+dsh-client-ui-_' + 'a'.repeat(32), 'node_modules', name)
  const file = join(dir, 'package.json')
  const locale = join(dir, 'locale', 'en.json')
  const manifest = {
    name, version: '1.0.0',
    exports: { './package.json': './package.json', './locale/*.json': './locale/*.json' },
  }
  await mkdir(join(dir, 'locale'), { recursive: true })
  await writeFile(file, JSON.stringify(manifest))
  await writeFile(locale, JSON.stringify({ meta: { title: 'Original' } }))
  const entry = { scope: 'installation', packageDir: dir, name }
  const installed = { name, version: manifest.version, dir, manifestPath: file, manifest }
  let selected = installed
  const service = {
    resolution: { entries: [entry] },
    packageOf: () => selected,
    metaOf: () => ({ title: { en: 'Live SDK' } }),
  }
  const binding = bindDesktopDisplayMetadata(service, () => 'current', Date.now, modules)
  const list = () => service.metaOf(name, pathToFileURL(file)).title.en
  try {
    assert.equal(await binding.read(list, false), 'Live SDK', 'partial reads do not start a source scan')
    assert.deepEqual(await Promise.all([binding.read(list), binding.read(list)]), ['Original', 'Original'])
    assert.equal(list(), 'Live SDK', 'operational checks stay live')
    selected = { ...installed, version: '2.0.0' }
    assert.equal(await binding.read(list), 'Live SDK')
    const link = join(root, 'profile', 'node_modules', name)
    await mkdir(join(root, 'profile', 'node_modules', '@deepseek-ai'), { recursive: true })
    await symlink(dir, link, process.platform === 'win32' ? 'junction' : 'dir')
    selected = { ...installed, dir: link, manifestPath: join(link, 'package.json') }
    assert.equal(await binding.read(list), 'Live SDK', 'a profile link is not a source installation')
    selected = installed
    await writeFile(locale, JSON.stringify({ meta: { title: 'Modified' } }))
    assert.equal(await binding.read(list), 'Live SDK', 'a same-size locale edit invalidates the record')
    service.resolution = { entries: [{ ...entry, scope: 'profile' }] }
    assert.equal(await binding.read(list), 'Live SDK')
    service.resolution = { entries: [entry] }
    assert.equal(await binding.read(list), 'Modified')
  } finally {
    binding.dispose()
  }
})

test('packaged community display records require a concrete installed entry and omit unmatched packages', async t => {
  const { writeDesktopDisplayIndex } = await import('../scripts/desktop-display-index.mjs')
  const { createDesktopDisplayLookup } = await import('../src/runtime-community-display.mjs')
  const base = await mkdtemp(join(await realpath(tmpdir()), 'dsh-local-display-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'app.asar.unpacked')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@deepseek-ai'), { recursive: true })
  await mkdir(join(root, 'runtime-support'))
  let selected
  for (const name of ['@linxin666/dsh-display', '@ningbainb/dsh-display', '@ningbainb/other']) {
    const dir = join(modules, name)
    await mkdir(dir, { recursive: true })
    const manifest = { name, version: '1.0.0', exports: { './package.json': './package.json' } }
    const manifestPath = join(dir, 'package.json')
    await writeFile(manifestPath, JSON.stringify(manifest))
    if (name === '@ningbainb/dsh-display') selected = { name, dir, manifest, version: manifest.version, manifestPath }
  }
  const report = await writeDesktopDisplayIndex(modules)
  assert.equal(report.packages, 2)
  const get = createDesktopDisplayLookup({ packageOf: () => selected }, modules)
  const { name, dir, manifestPath } = selected
  const parent = pathToFileURL(manifestPath).href
  const resolution = { entries: [{ name, packageDir: dir, scope: 'installation' }] }
  assert.equal(get(name, parent, { entries: [] }), undefined)
  assert.equal(get(name, parent, resolution).title, name)
  selected = { ...selected, dir: join(base, 'other') }
  assert.equal(get(name, parent, resolution), undefined)
})

test('installed display metadata is ready on the first listing and never applies to user overrides or stale files', async t => {
  const { bindDesktopDisplayMetadata } = await import(moduleUrl)
  const { writeDesktopDisplayIndex } = await import('../scripts/desktop-display-index.mjs')
  const staging = await mkdtemp(join(await realpath(tmpdir()), 'dsh-builtin-display-'))
  t.after(() => rm(staging, { recursive: true, force: true }))
  const root = join(staging, 'app.asar.unpacked')
  const modules = join(root, 'node_modules')
  const name = '@deepseek-ai/dsh-display-fixture'
  const dir = join(modules, name)
  const manifestPath = join(dir, 'package.json')
  const parent = pathToFileURL(manifestPath).href
  const manifest = {
    name, version: '1.0.0', icon: './icon.svg',
    exports: {
      './package.json': './package.json', './locale/*.json': './locale/*.json',
      './assets/*': './lib/assets/*', './tools': './lib/tools.js', './tools/locale/*.json': './locale/tools/*.json',
    },
  }
  const locale = join(dir, 'locale', 'en.json')
  const secondary = join(dir, 'locale', 'zh.json')
  const moved = join(dir, 'locale', 'fr.json')
  const language = JSON.stringify({ meta: { title: 'Built in' } })
  await mkdir(join(dir, 'locale', 'tools'), { recursive: true })
  await mkdir(join(root, 'runtime-support'))
  await writeFile(manifestPath, JSON.stringify(manifest))
  await writeFile(locale, language)
  await writeFile(secondary, JSON.stringify({ meta: { title: '内置' } }))
  await writeFile(join(dir, 'locale', 'tools', 'en.json'), JSON.stringify({ meta: { title: 'Tools' } }))
  await writeFile(join(dir, 'icon.svg'), '<svg/>')
  await assert.rejects(writeDesktopDisplayIndex(join(staging, 'node_modules')), /physical unpacked/)
  const report = await writeDesktopDisplayIndex(modules)
  assert.equal(report.packages, 1)
  assert.equal(report.subpaths, 1)
  const index = join(root, 'runtime-support', 'desktop-display-index.json')
  assert.equal((await readFile(index, 'utf8')).includes(staging), false)
  let calls = 0
  let enabled = false
  let selected = { name, version: manifest.version, dir, manifestPath, manifest }
  const service = {
    resolution: { entries: [{ scope: 'installation', name, packageDir: dir }] },
    packageOf: () => selected,
    metaOf: () => ({ title: { en: 'SDK ' + ++calls } }),
  }
  const list = async () => ({ enabled, meta: service.metaOf(name, parent) })
  const binding = bindDesktopDisplayMetadata(service, () => 'constant', Date.now, modules)
  try {
    const first = await binding.read(list)
    assert.equal(first.meta.title.en, 'Built in')
    assert.match(first.meta.icon, /^data:image\/svg\+xml;base64,/)
    const tools = await binding.read(() => service.metaOf(name + '/tools', parent))
    assert.equal(tools.title.en, 'Tools')
    assert.equal(tools.icon, undefined, 'the subpath must not inherit its parent icon')
    first.meta.title.en = 'Edited'
    enabled = true
    const second = await binding.read(list)
    assert.equal(second.meta.title.en, 'Built in')
    assert.equal(second.enabled, true)
    assert.equal(calls, 0)
    assert.equal((await list()).meta.title.en, 'SDK 1', 'non-presentation reads retain SDK behavior')
    const installed = selected
    selected = { ...installed, dir: join(staging, 'profile') }
    assert.equal((await binding.read(list)).meta.title.en, 'SDK 2')
    selected = installed
    service.resolution = { entries: [{ scope: 'profile', name, packageDir: dir }] }
    assert.equal((await binding.read(list)).meta.title.en, 'SDK 3')

    // Desktop projects shipped packages into the active profile. The SDK can
    // select this local path even when its dependency table points at the app.
    const home = join(staging, 'isolated')
    const profileDir = join(home, 'profiles', 'desktop')
    const link = join(profileDir, 'node_modules', name)
    const user = join(home, 'other', 'node_modules', name)
    const carrier = join(modules, 'display-carrier')
    const installAnchor = join(root, 'package.json')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await mkdir(join(profileDir, 'node_modules', '@deepseek-ai'), { recursive: true })
    await mkdir(join(user, 'locale'), { recursive: true })
    await mkdir(carrier)
    await writeFile(join(user, 'package.json'), JSON.stringify(manifest))
    await writeFile(join(user, 'locale', 'en.json'), JSON.stringify({ meta: { title: 'User' } }))
    await writeFile(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [name]: 'link:' + dir } }))
    await writeFile(join(carrier, 'package.json'), JSON.stringify({ name: 'display-carrier', dependencies: { [name]: manifest.version } }))
    await symlink(dir, link, linkType)
    const profile = { dir: profileDir, skippedBundles: [], layers: [{ packageName: 'display-carrier', packageDir: carrier, patches: [] }] }
    const resolutionFor = async dependencies => {
      await writeFile(installAnchor, JSON.stringify({ name: 'display-runtime', dependencies }))
      return createRuntimeResolution({ installAnchor, profile, home })
    }
    const shipped = await resolutionFor({ [name]: manifest.version })
    const carried = await resolutionFor({})
    assert.deepEqual(shipped.entries.filter(row => row.name === name).map(row => row.scope), ['installation'])
    assert.deepEqual(carried.entries.filter(row => row.name === name).map(row => row.scope), ['profile'])
    const source = pathToFileURL(join(profileDir, 'cordis.yml')).href
    const linked = {
      resolution: shipped,
      packageOf: () => ({ ...installed, dir: link, manifestPath: join(link, 'package.json') }),
      metaOf: () => ({ title: { en: 'SDK selected' } }),
    }
    const scoped = bindDesktopDisplayMetadata(linked, () => 'constant', Date.now, modules)
    const title = async () => (await scoped.read(() => linked.metaOf(name, source))).title.en
    try {
      assert.equal(await title(), 'Built in')
      linked.resolution = { ...shipped, linkedRoots: [] }
      assert.equal(await title(), 'SDK selected', 'unregistered profile links stay with the SDK')
      linked.resolution = { ...carried, entries: [] }
      assert.equal(await title(), 'SDK selected', 'a link alone cannot authorize a package')
      linked.resolution = carried
      assert.equal(await title(), 'Built in')
      linked.resolution = shipped
      assert.equal(await title(), 'Built in')
      await unlink(link)
      await symlink(user, link, linkType)
      assert.equal(await title(), 'SDK selected', 'retargeting a link invalidates even an unchanged generation')
      await unlink(link)
      await rename(user, link)
      assert.equal(await title(), 'SDK selected', 'the locally installed package wins over a matching installation entry')
    } finally { scoped.dispose() }

    service.resolution = { entries: [{ scope: 'installation', name, packageDir: dir }] }
    await writeFile(locale, JSON.stringify({ meta: { title: 'Edited translation' } }))
    assert.equal((await binding.read(list)).meta.title.en, 'SDK 4')
    await writeFile(locale, language)
    assert.equal((await binding.read(list)).meta.title.en, 'Built in')
    await rename(secondary, moved)
    assert.equal((await binding.read(list)).meta.title.en, 'SDK 5')
    await rename(moved, secondary)
    await writeFile(join(dir, 'icon.svg'), '<svg>changed</svg>')
    assert.equal((await binding.read(list)).meta.title.en, 'SDK 6')
  } finally { binding.dispose() }
  await writeFile(index, 'invalid')
  const broken = bindDesktopDisplayMetadata(service, () => 'constant', Date.now, modules)
  try { assert.equal((await broken.read(list)).meta.title.en, 'SDK 7') }
  finally { broken.dispose() }
})

test('official bundle inventory presents every suite member in both languages and retains its operational identity', async () => {
  const { bindDesktopBundleInventory } = await import(moduleUrl)
  const suiteNames = [suiteCatalog.name, ...suiteCatalog.members.map(member => member.name)]
  const originals = suiteNames.map(name => ({
    name, version: '1.2.3', installed: true, enabled: false, official: false, optional: false,
    availability: 'profile', removable: false, readOnlyReason: 'management-required', source: '1.2.3',
    rows: [], overrides: [], description: 'Original package description.',
    meta: { title: { en: name, de: 'Paket' }, description: { en: 'Original.', de: 'Paketbeschreibung' }, icon: 'data:original', error: 'original metadata diagnostic' },
  }))
  const otherNames = ['@linxin666/dsh-skins', '@other/dsh-desktop-compat', '@linxin666/unrelated', '@linxin666/dsh-desktop-compat-extra']
  const excluded = otherNames.map(name => ({ name, meta: { title: name }, rows: [] }))
  const inventory = [...originals, ...excluded]
  const before = structuredClone(inventory)
  const manager = { async listBundles() { return inventory } }
  const binding = bindDesktopBundleInventory(manager, () => undefined)
  try {
    const result = await manager.listBundles()
    assert.deepEqual(result.map(bundle => bundle.name), inventory.map(bundle => bundle.name))
    const suite = result.find(bundle => bundle.name === suiteCatalog.name)
    for (const lang of ['zh', 'en']) {
      assert.match(typeof suite.meta.title === 'string' ? suite.meta.title : suite.meta.title[lang], /ningbainbdsh/)
      assert.match(suite.meta.description[lang], /ningbainb/)
    }
    for (const member of suiteCatalog.members) {
      const shown = result.find(bundle => bundle.name === member.name)
      const { meta: display, ...operational } = shown
      const { meta: originalMeta, ...originalFields } = originals.find(bundle => bundle.name === member.name)
      assert.deepEqual(operational, originalFields, member.name)
      for (const lang of ['zh', 'en']) {
        assert.ok(display.title[lang].includes(member.displayName[lang]), member.name)
        assert.ok(display.description[lang].includes(member.description[lang]), member.name)
        assert.match(display.description[lang], /ningbainbdsh/)
      }
      assert.equal(display.title.de, originalMeta.title.de)
      assert.equal(display.description.de, originalMeta.description.de)
      assert.equal(display.icon, originalMeta.icon)
      assert.equal(display.error, originalMeta.error)
    }
    assert.deepEqual(result.slice(suiteNames.length), excluded)
    assert.deepEqual(inventory, before, 'SDK inventory may be shared by other readers')
  } finally { binding.dispose() }
})

test('native row presentation resolves root and subpath fallbacks, preserving independent row names', async () => {
  const { bindDesktopBundleInventory } = await import(moduleUrl)
  const member = suiteCatalog.members.find(row => row.name === '@ningbainb/dsh-desktop-compat')
  const subpath = member.name + '/session-recovery'
  const originalRows = [
    { rowId: 'desktop-compat', entryId: 'loader:0', moduleName: member.name, meta: { title: member.name } },
    { rowId: 'session-persistence-recovery', moduleName: subpath },
    { rowId: 'custom-config', moduleName: subpath + '/custom', meta: { title: { en: 'Already named', zh: '已有名称' }, description: 'Custom setup.' } },
    { rowId: 'external', moduleName: '@example/other', meta: { title: '@example/other' } },
    { rowId: 'partially-translated', moduleName: subpath, meta: {
      title: { en: subpath, de: 'Sitzungswiederherstellung' }, description: { de: 'Wiederherstellung.' },
    } },
  ]
  const before = structuredClone(originalRows)
  const manager = { async listBundles() { return [{ name: member.name, rows: originalRows }] } }
  const { dispose } = bindDesktopBundleInventory(manager, () => undefined)
  try {
    const [{ rows }] = await manager.listBundles()
    assert.deepEqual(rows.map(({ meta, ...identity }) => identity), before.map(({ meta, ...identity }) => identity))
    for (const lang of ['en', 'zh']) {
      assert.ok(rows[0].meta.title[lang].includes(member.displayName[lang]))
      assert.ok(rows[1].meta.title[lang].includes(member.displayName[lang]))
      assert.match(rows[1].meta.title[lang], /session-recovery/)
    }
    assert.deepEqual(rows.slice(2, 4), before.slice(2, 4))
    for (const lang of ['en', 'zh']) {
      assert.equal(rows[4].meta.title[lang], rows[1].meta.title[lang], 'only fill SDK specifier fallbacks')
    }
    assert.equal(rows[4].meta.title.de, before[4].meta.title.de)
    assert.deepEqual(rows[4].meta.description, before[4].meta.description)
    assert.deepEqual(originalRows, before)
  } finally { dispose() }
})

test('disabling Workshop leaves native suite metadata active and an earlier projected result intact', async () => {
  const { DESKTOP_COMMUNITY_INDEX_URL, bindDesktopBundleInventory } = await import(moduleUrl)
  const member = suiteCatalog.members.find(row => row.name === '@linxin666/dsh-desktop-launcher')
  let enabled = false
  const manager = { async listBundles() { return [{ name: member.name, rows: [], enabled }] } }
  const market = { async search() { return manager.listBundles() } }
  const originalRead = manager.listBundles
  const originalSearch = market.search
  const { attachMarket, dispose } = bindDesktopBundleInventory(manager, () => String(enabled))
  try {
    const before = await manager.listBundles()
    assert.equal(before[0].meta.title.zh, member.displayName.zh)
    const detachMarket = attachMarket(market)
    assert.deepEqual(await market.search(DESKTOP_COMMUNITY_INDEX_URL), before)
    detachMarket()
    assert.equal(market.search, originalSearch)
    enabled = true
    const [after] = await manager.listBundles()
    assert.equal(after.meta.title.zh, before[0].meta.title.zh)
    assert.equal(before[0].enabled, false)
    assert.equal(after.enabled, true)
  } finally { dispose() }
  assert.equal(manager.listBundles, originalRead)
})

test('foreign market replacements and independent Web profiles remain untouched', async () => {
  const { adaptDesktopCommunityIndexPatches } = await import(moduleUrl)
  const patches = [...base([]), { id: 'plugin-market', name: 'third-party-market' }]
  assert.deepEqual(adaptDesktopCommunityIndexPatches(patches), patches)
  assert.deepEqual(adaptDesktopCommunityIndexPatches(base([]), { profileName: 'web' }), base([]))
  assert.deepEqual(adaptDesktopCommunityIndexPatches([]), [])
})

test('nested group configuration and disabled carrier are retained by official composition', async () => {
  const { adaptDesktopCommunityIndexPatches, DESKTOP_COMMUNITY_INDEX_URL } = await import(moduleUrl)
  const patches = [{ insert: [{ id: 'optional-group', group: true, disabled: true, config: [{ id: 'plugin-market', name, config: { indexes: [], maxBytes: 98765 } }] }] }]
  const result = composeEntries(adaptDesktopCommunityIndexPatches(patches, { layers: [patches, [], [], []] }))
  assert.equal(result[0].disabled, true)
  assert.equal(result[0].config[0].config.maxBytes, 98765)
  assert.deepEqual(result[0].config[0].config.indexes, [DESKTOP_COMMUNITY_INDEX_URL])
})
