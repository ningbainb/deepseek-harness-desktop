import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { AsyncLocalStorage } from 'node:async_hooks'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as yieldToIO } from 'node:timers/promises'
import { DESKTOP_PROFILE_NAME } from './desktop-profile-identity.mjs'
import { DESKTOP_COMMUNITY_INDEX_URL } from './dock-pages.mjs'
import { createDesktopDisplayLookup, createSourceDisplayLookup } from './runtime-community-display.mjs'
import { presentWorkbenchBundles } from './workbench-bundle-presentation.mjs'

export { DESKTOP_COMMUNITY_INDEX_URL }
const officialMarket = '@deepseek-ai/dsh-plugin-market'
const officialMarketUi = '@deepseek-ai/dsh-client-ui-plugin-market'
const bundledIndex = new URL('../runtime-support/community-plugin-index.json', import.meta.url)

function* rows(entries) {
  for (const entry of entries) {
    yield entry
    if (Array.isArray(entry?.insert)) yield* rows(entry.insert)
    if (entry?.group && Array.isArray(entry.config)) yield* rows(entry.config)
  }
}

/** In-memory Desktop projection only. The official SDK retains lazy index reads and installation ownership. */
export function adaptDesktopCommunityIndexPatches(patches, { layers, userPatches = layers?.slice(1).flat() ?? [], profileName = DESKTOP_PROFILE_NAME, enableWorkshop = false } = {}) {
  if (profileName !== DESKTOP_PROFILE_NAME) return patches
  const additions = []
  let effective = patches
  let composed = [...rows(composeEntries(effective))]
  if (enableWorkshop && !composed.some(row => row?.id === 'plugin-market' || row?.name === officialMarket)) {
    // Insert defaults before the Profile or Home patches that refer to these IDs.
    effective = [{ insert: [
      { id: 'plugin-market', name: officialMarket, config: { indexes: [DESKTOP_COMMUNITY_INDEX_URL] } },
      ...(composed.some(row => row?.id === 'ui-plugin-market' || row?.name === officialMarketUi) ? []
        : [{ id: 'ui-plugin-market', name: officialMarketUi }]),
    ] }, ...patches]
    composed = [...rows(composeEntries(effective))]
  }
  for (const row of composed) {
    if (row?.name !== officialMarket || typeof row.id !== 'string') continue
    if ([...rows(patches)].some(patch => patch?.id === row.id && typeof patch.name === 'string' && patch.name !== officialMarket)) continue
    const indexes = row.config?.indexes ?? []
    // Dynamic user expressions belong to the official evaluator; do not replace them.
    if (!Array.isArray(indexes) || indexes.includes(DESKTOP_COMMUNITY_INDEX_URL)) continue
    const explicitlyConfigured = [...rows(userPatches)].some(patch =>
      (patch?.id === row.id || patch?.name === officialMarket)
      && Object.hasOwn(patch.config ?? {}, 'indexes'),
    )
    if (explicitlyConfigured && (!indexes.length || row.disabled === true)) continue
    additions.push({ id: row.id, name: officialMarket, config: { ...row.config, indexes: [...indexes, DESKTOP_COMMUNITY_INDEX_URL] } })
  }
  return additions.length ? [...effective, ...additions] : effective
}

// The official reader still validates, searches and paginates this index. The
// Desktop source is pinned to the candidate and works before any network read.
export function installDesktopWorkshopIndexFetch(target = globalThis) {
  const original = target.fetch
  let pendingIndex
  const fetchIndex = async (input, options) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
    if (url !== DESKTOP_COMMUNITY_INDEX_URL || (options?.method ?? input?.method ?? 'GET') !== 'GET') {
      return original.call(target, input, options)
    }
    const signal = options?.signal ?? input?.signal
    signal?.throwIfAborted()
    // Profile reloads can overlap. Cancellation belongs to a caller, never to the shared disk read.
    pendingIndex ??= readFile(bundledIndex).catch(error => {
      pendingIndex = undefined
      throw error
    })
    const bytes = await pendingIndex
    signal?.throwIfAborted()
    return new Response(bytes, { headers: { 'content-type': 'application/json' } })
  }
  target.fetch = fetchIndex
  return () => { if (target.fetch === fetchIndex) target.fetch = original }
}

// A Cordis service returns a fresh callable proxy on each read. Compare stored
// descriptors so unloading restores the original method without touching a later owner.
function overrideServiceMethod(service, key, method) {
  const previous = Object.getOwnPropertyDescriptor(service, key)
  Object.defineProperty(service, key, {
    value: method,
    writable: previous?.writable ?? true,
    enumerable: previous?.enumerable ?? false,
    configurable: previous?.configurable ?? true,
  })
  return () => {
    if (Object.getOwnPropertyDescriptor(service, key)?.value !== method) return
    if (previous) Object.defineProperty(service, key, previous)
    else delete service[key]
  }
}

// The SDK reads the same translated names and icons for inventory, plugin
// switches and bundles. Share only these presentation reads during a scan.
// Loader state, permissions, starts, installs and mutation checks remain live.
export function bindDesktopDisplayMetadata(packages, getRevision, now = Date.now, nodeModulesRoot) {
  if (typeof packages?.metaOf !== 'function') return
  const context = new AsyncLocalStorage()
  const metaOf = packages.metaOf
  const packaged = createDesktopDisplayLookup(packages, nodeModulesRoot)
  const source = packaged ? undefined : createSourceDisplayLookup(packages, nodeModulesRoot)
  const display = packaged ?? source?.lookup
  let disposed = false
  let recent
  let expiry
  function invalidate() {
    clearTimeout(expiry)
    recent?.rows.clear()
    recent = undefined
  }
  const restore = overrideServiceMethod(packages, 'metaOf', function (name, parent, ...rest) {
    const request = context.getStore()
    const scan = request?.scan
    const base = parent instanceof URL ? parent.href : parent
    if (!request?.active || !scan || scan !== recent || scan.resolution !== packages.resolution || rest.length
      || typeof name !== 'string' || typeof base !== 'string') return metaOf.call(this, name, parent, ...rest)
    const key = JSON.stringify([base, name])
    // For an indexed build every distinct listing rechecks the selected directory
    // and resources. Profile plugins and negative lookups are request-local.
    const rows = display ? request.rows : scan.rows
    if (rows.has(key)) return structuredClone(rows.get(key))
    const value = display?.(name, base, scan.resolution) ?? metaOf.call(this, name, parent)
    if (rows.size < 512 && ((value && !value.error && typeof value.then !== 'function') || (display && value === undefined))) {
      try { rows.set(key, structuredClone(value)) } catch { /* Unknown SDK metadata stays uncached. */ }
    }
    return value
  })
  // The SDK reads presentation data synchronously in list(). Fill this request's
  // existing cache in small slices, so child-process replies can run between
  // slow HMR and filesystem lookups. Let the SDK read all live state itself.
  const changed = Symbol('inventory changed')
  async function prepareInventory(loader, scan) {
    let until = performance.now() + 8
    let count = 0
    for (const entry of loader.entries()) {
      if (entry.options.group) continue
      const base = entry.parent.tree.ctx.baseUrl
      if (base === undefined) continue
      packages.metaOf(entry.options.name, base)
      if (++count < 16 && performance.now() < until) continue
      await yieldToIO()
      if (disposed) throw new DOMException('Desktop plugin listing cancelled', 'AbortError')
      if (scan !== recent || scan.resolution !== packages.resolution) return false
      count = 0
      until = performance.now() + 8
    }
    return scan === recent && scan.resolution === packages.resolution && scan.revision === getRevision()
  }
  async function read(operation, fullListing = true, loader) {
    // Changing resolution releases the previous worker's waiters. Join the
    // replacement before scanning, so an old caller cannot block its messages.
    while (!disposed && source && fullListing && getRevision() !== undefined) {
      const generation = packages.resolution
      const pending = source.prepare(generation)
      if (!pending) break
      await pending
      if (disposed || generation === packages.resolution) break
    }
    if (disposed) throw new DOMException('Desktop plugin listing cancelled', 'AbortError')
    const resolution = packages.resolution
    const revision = getRevision()
    if (revision === undefined || !resolution) {
      invalidate()
      return operation()
    }
    const age = recent?.pending || recent?.completed === undefined ? 0 : now() - recent.completed
    if (!recent || recent.revision !== revision || recent.resolution !== resolution || age < 0 || age > 5_000) {
      invalidate()
      recent = { revision, resolution, rows: new Map(), pending: 0 }
    }
    const scan = recent
    const request = { scan, active: true, rows: new Map() }
    clearTimeout(expiry)
    scan.pending++
    try {
      if (loader && !await context.run(request, prepareInventory, loader, scan)) return changed
      return await context.run(request, operation)
    } finally {
      request.active = false
      request.rows.clear()
      if (--scan.pending === 0 && scan === recent) {
        const completed = now()
        scan.completed ??= completed
        expiry = setTimeout(invalidate, Math.max(0, 5_000 - (completed - scan.completed)))
        expiry.unref?.()
      }
    }
  }
  function attach(service, key) {
    const original = service?.[key]
    if (typeof original !== 'function') return () => {}
    return overrideServiceMethod(service, key, async function (...args) {
      const list = () => original.apply(this, args)
      const loader = key === 'list' ? this.ctx?.loader : undefined
      // A settings save may replace the profile while the scan yields. Rejoin
      // the current revision before calling the SDK. Only retry preparation,
      // never the operation, and bound this work if the profile keeps changing.
      if (loader) for (let attempt = 0; attempt < 2; attempt++) {
        const value = await read(list, true, loader)
        if (value !== changed) return value
      }
      return read(list, key === 'listPlugins' || key === 'list')
    })
  }
  return { read, attach, invalidate, get resolution() { return packages.resolution },
    dispose() {
      disposed = true
      const drained = source?.dispose()
      invalidate()
      restore()
      context.disable()
      return drained
    } }
}

// Official Discover decorates each entry from the same bundle inventory that
// the Plugins panel has just read. Reuse that scan only for bundled Workshop
// requests. Other reads, including mutation preconditions, stay authoritative.
export function bindDesktopBundleInventory(manager, getRevision, now = Date.now, metadata) {
  const workshopRead = new AsyncLocalStorage()
  const readBundles = manager.listBundles
  let recent
  const invalidate = () => { recent = undefined }
  function completeListing(args) {
    if (!args.length) return true
    const [options] = args
    if (args.length !== 1 || !options || typeof options !== 'object') return false
    const proto = Object.getPrototypeOf(options)
    return (proto === Object.prototype || proto === null) && !('names' in options) && !Reflect.ownKeys(options).length
  }
  const listBundles = function (...args) {
    const load = () => readBundles.apply(this, args)
    const read = (full = true) => Promise.resolve(metadata ? metadata.read(load, full) : load()).then(presentWorkbenchBundles)
    // RC1 Market requests just the current page's package names. Even an empty
    // names list is a filter. Keep filtered and future options out of the full scan.
    if (!completeListing(args)) return read(false)
    const revision = getRevision()
    const resolution = metadata?.resolution
    if (workshopRead.getStore() && revision !== undefined && recent?.revision === revision && recent.resolution === resolution) {
      // A slow disk scan must not expire while its callers are still waiting for the same revision.
      if (recent.at === undefined) return recent.result
      const elapsed = now() - recent.at
      if (elapsed >= 0 && elapsed <= 5_000) return recent.result
    }
    invalidate()
    const result = read()
    if (revision !== undefined && getRevision() === revision) {
      const record = { revision, resolution, at: undefined, result }
      recent = record
      void result.then(() => {
        if (recent !== record) return
        if (getRevision() === revision && metadata?.resolution === resolution) record.at = now()
        else invalidate()
      }, () => { if (recent === record) invalidate() })
    }
    return result
  }
  const restoreInventory = overrideServiceMethod(manager, 'listBundles', listBundles)
  return {
    invalidate,
    attachMarket(market) {
      const searchMarket = market.search
      const search = function (url, ...args) {
        if (args[0]?.refresh === true) metadata?.invalidate()
        if (url === DESKTOP_COMMUNITY_INDEX_URL) return workshopRead.run(args[0]?.refresh !== true, () => searchMarket.call(this, url, ...args))
        return searchMarket.call(this, url, ...args)
      }
      return overrideServiceMethod(market, 'search', search)
    },
    dispose() {
      invalidate()
      restoreInventory()
    },
  }
}

export function installDesktopWorkshopInventory(ctx, profileDir) {
  const paths = ['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml'].map(file => join(profileDir, file))
  const profileRevision = () => {
    try {
      const stats = paths.map(path => statSync(path, { bigint: true, throwIfNoEntry: false }))
      if (!stats[0]) return undefined
      return stats.map(stat => stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : '-').join('/')
    } catch {
      return undefined
    }
  }
  ctx.inject(['pluginManager'], scope => {
    const manager = scope.get('pluginManager')
    if (typeof manager?.listBundles !== 'function') return
    const metadata = bindDesktopDisplayMetadata(scope.get('pluginPackages'), profileRevision)
    if (metadata) {
      const detach = metadata.attach(manager, 'listPlugins')
      scope.effect(() => () => { detach(); return metadata.dispose() }, 'Desktop display metadata')
      scope.inject(['pluginInventory'], inventoryScope => {
        const inventory = inventoryScope.get('pluginInventory')
        inventoryScope.effect(() => metadata.attach(inventory, 'list'), 'Desktop inventory presentation')
      })
    }
    const { attachMarket, invalidate, dispose } = bindDesktopBundleInventory(manager, profileRevision, Date.now, metadata)
    scope.on('plugin-manager/changed', () => { invalidate(); metadata?.invalidate() })
    scope.effect(() => dispose, 'Desktop plugin inventory')
    scope.inject(['pluginMarket'], marketScope => {
      const market = marketScope.get('pluginMarket')
      if (typeof market?.search === 'function') marketScope.effect(() => attachMarket(market), 'Desktop Workshop inventory')
    })
  })
}
