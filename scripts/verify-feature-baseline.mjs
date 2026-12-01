#!/usr/bin/env node
/**
 * Feature Preservation Baseline Verification Gate.
 *
 * Enforces repository rule from AGENTS.md:
 * Prevents silent feature loss, entry point deletion, or plugin removal across:
 * - scripts/feature-baseline.json (the machine-readable feature manifest)
 * - packages/dsh-web-ui-all/aggregate.yml (the aggregate plugin manifest)
 * - packages/dsh-web-ui-all/cordis.patch.yml (active cordis patch injection)
 * - packages/dsh-web-ui-all/package.json (aggregate workspace dependencies)
 * - apps/dsh-desktop/package.json (desktop application dependencies)
 * - apps/dsh-desktop/src/profile-bundle-catalog.mjs (desktop runtime bundles & skins)
 * - desktop surfaces and verification test files
 *
 * Usage:
 *   node scripts/verify-feature-baseline.mjs
 *   node scripts/verify-feature-baseline.mjs --check
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectPatchBlocks, parseManifest, parsePatchRows, resolveEntries } from './aggregate-manifest.mjs'
import { desktopFamilyPackage } from '../apps/dsh-desktop/src/desktop-package-identity.mjs'
import { mergeDesktopPatch } from '../apps/dsh-desktop/src/profile.mjs'
import * as desktopCatalog from '../apps/dsh-desktop/src/profile-bundle-catalog.mjs'
import { adaptDesktopRemoteWebPatches, composeEntries } from '../apps/dsh-desktop/src/runtime-remote-web-patches.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolvePath(SCRIPT_DIR, '..')
const AGGREGATE_DIR = join(REPO_ROOT, 'packages', 'dsh-web-ui-all')
const LEGACY_WEB_ALL = '@linxin666/dsh-web-all'
const desktopRequire = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { parse } = desktopRequire('yaml')

function mountedRows(rows, errors) {
  const mounts = new Map()
  for (const row of rows) {
    if (row.operation === 'insert') {
      if (mounts.has(row.id)) errors.push(`[PATCH DUPLICATE] Cordis insert id "${row.id}" occurs more than once.`)
      mounts.set(row.id, row)
    } else {
      const target = mounts.get(row.id)
      // Cordis treats an override name as a guard on the existing package.
      if (target && (!row.name || row.name === target.name) && row.disabled !== undefined) {
        mounts.set(row.id, { ...target, disabled: row.disabled })
      }
    }
  }
  return mounts
}

function hasEnabledMount(mounts, plugin) {
  const row = mounts.get(plugin.patchId)
  return row?.name === plugin.package && !row.disabled
}

function readDesktopPatch(source) {
  const patch = parse(source ?? '', {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }],
  })
  if (patch === null) return []
  if (!Array.isArray(patch)) throw new TypeError('Desktop patch must be a list')
  return patch
}

/**
 * Pure validation logic for feature baseline consistency.
 *
 * @param {object} baseline Parsed feature-baseline.json
 * @param {object} aggregateManifest Parsed aggregate.yml
 * @param {string} cordisPatchContent Raw cordis.patch.yml
 * @param {object} aggregatePkgJson Parsed packages/dsh-web-ui-all/package.json
 * @param {object} desktopPackageJson Parsed apps/dsh-desktop/package.json
 * @param {object} profile Desktop profile bundle and skin catalog and default managed patch
 * @param {(relativePath: string) => boolean} fileExistsFn Function to check file existence
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateFeatureBaseline(
  baseline,
  aggregateManifest,
  cordisPatchContent,
  aggregatePkgJson,
  desktopPackageJson,
  profile,
  fileExistsFn = (p) => existsSync(join(REPO_ROOT, p))
) {
  const errors = []
  const warnings = []

  if (!baseline || !Array.isArray(baseline.plugins)) {
    errors.push('Feature baseline manifest is missing or invalid: "plugins" array is required.')
    return { errors, warnings }
  }

  const desktopDeps = new Set(Object.keys(desktopPackageJson.dependencies ?? {}))
  const aggregateDeps = new Set(Object.keys(aggregatePkgJson.dependencies ?? {}))

  const patchSources = new Set(aggregateManifest.patchFrom.map(entry => resolvePath(AGGREGATE_DIR, entry)))
  const dependencies = new Set(aggregateManifest.deps.map(entry => resolvePath(AGGREGATE_DIR, entry)))
  const sources = aggregateManifest.blocks && mountedRows(aggregateManifest.blocks.flatMap(
    block => block.rows.map(row => ({ ...row, directory: block.directory }))), errors)
  const dependencyNames = new Map(aggregateManifest.resolvedDeps?.map(({ entry, name }) => [resolvePath(AGGREGATE_DIR, entry), name]))
  const inserted = mountedRows(parsePatchRows(cordisPatchContent, 'cordis.patch.yml', errors), errors)
  const desktopPatches = [
    ...readDesktopPatch(profile.LEGACY_WEB_ALL_PATCH),
    ...readDesktopPatch(profile.DESKTOP_MANAGED_PATCH),
  ]
  const enabledDesktopRows = composeEntries(adaptDesktopRemoteWebPatches(desktopPatches, 'desktop'), () => {})
    .filter(row => !row.disabled)
  const enabledDesktopPackages = new Set(enabledDesktopRows.map(row => row.name))
  const teamPackages = baseline.runtimeMigrations?.['desktop-v5.3.0']?.replacementPackages ?? []
  const hasDesktopMount = (name, plugin) => {
    if (plugin?.requiredInAggregate) {
      if (plugin.desktopMount !== 'via-legacy-web-all') return enabledDesktopPackages.has(name)
      if (!profile.BUILTIN_BUNDLES.includes(LEGACY_WEB_ALL)) return false
      const row = enabledDesktopRows.find(entry => entry.id === plugin.desktopPatchId)
      return Boolean(row && (row.name === name
        || (plugin.desktopWrapper && row.name === plugin.desktopWrapper && row.config?.plugin === name)))
    }
    if (teamPackages.includes(name)) return profile.AGENT_TEAM_RUNTIME_PACKAGES.includes(name)
    if (name === aggregatePkgJson.name || baseline.plugins.some(plugin => plugin.package === name && plugin.desktopMount === 'composed')) {
      return desktopDeps.has(name) && profile.DEPENDENCY_ONLY_BUNDLES.includes(name)
    }
    return profile.BUILTIN_BUNDLES.includes(name)
  }

  // 1. Check all baseline plugins
  for (const plugin of baseline.plugins) {
    // Check package directory exists
    if (plugin.path && !fileExistsFn(plugin.path)) {
      errors.push(`[PLUGIN REMOVED] Plugin directory for ${plugin.package} not found at ${plugin.path}`)
    }

    // Check aggregate.yml inclusion
    if (plugin.requiredInAggregate) {
      const target = resolvePath(REPO_ROOT, plugin.path)
      if (!patchSources.has(target)) {
        errors.push(`[AGGREGATE DRIFT] Plugin ${plugin.id} (${plugin.package}) is missing from aggregate.yml patchFrom!`)
      }
      if (!dependencies.has(target)) {
        errors.push(`[AGGREGATE DRIFT] Plugin ${plugin.id} (${plugin.package}) is missing from aggregate.yml deps!`)
      }
      if (dependencyNames.has(target) && dependencyNames.get(target) !== plugin.package) {
        errors.push(`[AGGREGATE DRIFT] ${plugin.path} declares ${dependencyNames.get(target)} instead of ${plugin.package}.`)
      }
      if (sources && plugin.requiredInCordisPatch &&
        (sources.get(plugin.patchId)?.directory !== target || !hasEnabledMount(sources, plugin))) {
        errors.push(`[PATCH MISSING] ${plugin.path} does not contribute the enabled row ${plugin.patchId} for ${plugin.package}.`)
      }

      // Check package.json in dsh-web-ui-all
      if (!aggregateDeps.has(plugin.package)) {
        errors.push(`[AGGREGATE DEP MISSING] Plugin ${plugin.package} is missing from packages/dsh-web-ui-all dependencies!`)
      }
    }

    // Check cordis.patch.yml patch entry
    if (plugin.requiredInCordisPatch && plugin.patchId) {
      if (resolvePath(REPO_ROOT, plugin.path) === AGGREGATE_DIR &&
        (aggregateManifest.self !== plugin.patchId || aggregatePkgJson.name !== plugin.package)) {
        errors.push(`[AGGREGATE DRIFT] ${plugin.package} must mount its own self row "${plugin.patchId}".`)
      }
      if (!hasEnabledMount(inserted, plugin)) {
        errors.push(`[PATCH MISSING] Plugin ${plugin.id} cordis patch id "${plugin.patchId}" is not present in cordis.patch.yml!`)
      }
    }

    // The independently pinned Desktop build can differ from the workspace child.
    const desktopName = desktopFamilyPackage(plugin.package)
    // Check Desktop package.json dependencies (if directly required)
    if (plugin.requiredInDesktop) {
      if (!desktopDeps.has(desktopName)) {
        errors.push(`[DESKTOP DEPENDENCY REMOVED] Core plugin ${plugin.package} is missing from apps/dsh-desktop package.json!`)
      }
    }

    if (!hasDesktopMount(desktopName, plugin)) {
      errors.push(`[PROFILE BUNDLE MISSING] Desktop profile does not enable the declared mount for ${plugin.package}!`)
    }
  }

  // 2. Check Desktop Built-in Bundles
  if (Array.isArray(baseline.desktopBuiltins)) {
    for (const bundle of baseline.desktopBuiltins) {
      if (!desktopDeps.has(bundle)) {
        errors.push(`[DESKTOP BUILTIN REMOVED] Desktop builtin bundle ${bundle} is missing from apps/dsh-desktop dependencies!`)
      }
      if (!hasDesktopMount(bundle)) {
        errors.push(`[DESKTOP BUILTIN MISSING] Builtin bundle ${bundle} is missing from apps/dsh-desktop profile.mjs BUILTIN_BUNDLES!`)
      }
    }
  }

  // 3. Check Desktop Surfaces & UI Entries
  if (Array.isArray(baseline.desktopSurfaces)) {
    for (const surface of baseline.desktopSurfaces) {
      if (surface.e2eScript) {
        const scriptPath = join('apps/dsh-desktop', surface.e2eScript)
        if (!fileExistsFn(scriptPath)) {
          errors.push(`[E2E VERIFICATION SCRIPT MISSING] Surface "${surface.name}" (${surface.id}) specifies test script ${surface.e2eScript} which does not exist!`)
        }
      }
    }
  }

  // 4. Check Skin Catalog
  if (Array.isArray(baseline.skinCatalog)) {
    for (const skinId of baseline.skinCatalog) {
      if (!profile.BUILTIN_SKIN_IDS.includes(skinId)) {
        errors.push(`[THEME SKIN MISSING] Built-in theme skin "${skinId}" is missing from apps/dsh-desktop profile.mjs BUILTIN_SKIN_IDS!`)
      }
    }
  }

  return { errors, warnings }
}

export function runBaselineCheck() {
  const baselinePath = join(REPO_ROOT, 'scripts', 'feature-baseline.json')
  const aggregatePath = join(REPO_ROOT, 'packages', 'dsh-web-ui-all', 'aggregate.yml')
  const cordisPatchPath = join(REPO_ROOT, 'packages', 'dsh-web-ui-all', 'cordis.patch.yml')
  const aggregatePkgPath = join(REPO_ROOT, 'packages', 'dsh-web-ui-all', 'package.json')
  const desktopPkgPath = join(REPO_ROOT, 'apps', 'dsh-desktop', 'package.json')

  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
  const aggregateManifest = parseManifest(aggregatePath)
  const manifestErrors = []
  const sources = collectPatchBlocks(AGGREGATE_DIR, aggregateManifest, manifestErrors)
  const resolvedDeps = resolveEntries(AGGREGATE_DIR, aggregateManifest.deps, 'deps', manifestErrors)
  const cordisPatchContent = readFileSync(cordisPatchPath, 'utf8')
  const aggregatePkg = JSON.parse(readFileSync(aggregatePkgPath, 'utf8'))
  const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'))
  const legacyRoot = dirname(desktopRequire.resolve(LEGACY_WEB_ALL + '/package.json'))

  const { errors, warnings } = validateFeatureBaseline(
    baseline,
    { ...aggregateManifest, patchFrom: sources.map(block => block.directory), blocks: sources, resolvedDeps },
    cordisPatchContent,
    aggregatePkg,
    desktopPkg,
    {
      ...desktopCatalog,
      LEGACY_WEB_ALL_PATCH: readFileSync(join(legacyRoot, 'cordis.patch.yml'), 'utf8'),
      DESKTOP_MANAGED_PATCH: mergeDesktopPatch(),
    }
  )
  errors.push(...manifestErrors)

  for (const warning of warnings) {
    console.warn(`[WARN] ${warning}`)
  }

  if (errors.length > 0) {
    console.error('\n============================================================')
    console.error(' [FEATURE PRESERVATION GATE FAILED]')
    console.error(' Per AGENTS.md: Existing UI entries, plugins, configurations,')
    console.error(' and capabilities must NOT be deleted or broken silently.')
    console.error('============================================================')
    for (const error of errors) {
      console.error(` x ${error}`)
    }
    console.error('\nTo resolve: Restore the removed feature/entry or obtain explicit confirmation.')
    process.exit(1)
  }

  console.log(`[PASS] Feature baseline gate: all ${baseline.plugins.length} plugins, ${baseline.desktopBuiltins.length} builtins, ${baseline.desktopSurfaces.length} desktop surfaces, and ${baseline.skinCatalog.length} skins verified.`)
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBaselineCheck()
}
