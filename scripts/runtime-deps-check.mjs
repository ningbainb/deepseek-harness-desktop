#!/usr/bin/env node
/**
 * Runtime dependency guardrail (issue #70).
 *
 * Every bare (non-relative) import in a package's tracked runtime output must
 * resolve at consumer install time:
 *
 * - node:* builtins are always available;
 * - @deepseek-ai/* is provided by the DSH runtime (see .npmrc);
 * - everything else must be declared in dependencies, optionalDependencies or peerDependencies.
 *
 * A runtime import of a package that only sits in devDependencies crashes
 * dsh web at boot with ERR_MODULE_NOT_FOUND (skin-center 0.1.9, issue #70):
 * pnpm/npm do not install a dependency's devDependencies, so the module
 * cannot resolve. This script makes that whole bug class fail fast in CI
 * instead of at user boot.
 *
 * Only git-tracked lib/ files are scanned: some packages deliberately do not
 * commit lib/ (e.g. dsh-ssh ships a release build that bundles its deps), so
 * scanning the working tree would flag stale build leftovers that are not
 * part of the repository's shipped state.
 *
 * Usage: node scripts/runtime-deps-check.mjs
 * Tests: node --test scripts/runtime-deps-check.test.mjs
 */

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, posix } from 'node:path'
import { createRequire, isBuiltin } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import ts from 'typescript'
import { visitSourceImports } from './source-imports.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function* runtimeEntrypoints(value) {
  if (typeof value === 'string') {
    yield value.replace(/^\.\//u, '')
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'types' && !key.startsWith('types@')) yield* runtimeEntrypoints(child)
    }
  }
}

/**
 * Check a single package's lib sources against its declared dependencies.
 *
 * Pure function (no filesystem access) so the node:test suite can feed it
 * inline fixtures.
 *
 * @param {{ dependencies?: Record<string,string>, optionalDependencies?: Record<string,string> }} pkgJson package.json
 * @param {Record<string,string>} files map of file path -> source text
 * @returns {{ file: string, specifier: string }[]} violations
 */
export function checkRuntimeImports(pkgJson, files) {
  const deps = new Set(['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap(key => Object.keys(pkgJson[key] ?? {})))
  if (pkgJson.exports) deps.add(pkgJson.name)
  const violations = []
  const paths = Object.keys(files)
  const pending = new Set(paths.filter(file => !file.startsWith('lib/types/')))
  // The two-phase client build uses lib/types JS as compiler input. Audit it
  // when an entry or another runtime module can actually load it.
  for (const entry of runtimeEntrypoints([pkgJson.main, pkgJson.module, pkgJson.browser, pkgJson.bin, pkgJson.exports])) {
    const wildcard = entry.indexOf('*')
    if (wildcard < 0) {
      if (Object.hasOwn(files, entry)) pending.add(entry)
    } else {
      const prefix = entry.slice(0, wildcard)
      const suffix = entry.slice(wildcard + 1)
      for (const file of paths) {
        if (file.startsWith(prefix) && file.endsWith(suffix) && file.length >= prefix.length + suffix.length) pending.add(file)
      }
    }
  }
  for (const file of pending) {
    const source = ts.createSourceFile(file, files[file], ts.ScriptTarget.Latest)
    visitSourceImports(source, (_node, specifier, _kind, typeOnly) => {
      if (typeOnly) return
      if (specifier.startsWith('.')) {
        const path = posix.join(posix.dirname(file), specifier.split(/[?#]/u, 1)[0])
        const target = [path, path + '.js', path + '.cjs', path + '.mjs', path + '/index.js'].find(candidate => Object.hasOwn(files, candidate))
        if (target) pending.add(target)
        return
      }
      if (isBuiltin(specifier) || specifier.startsWith('@deepseek-ai/')) return
      // Support subpath imports ('pkg/sub/path' or '@scope/pkg/sub').
      const depKey = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
      if (!deps.has(depKey)) violations.push({ file, specifier })
    })
  }
  return violations
}

export function checkFastOpsNativePackaging(manifest, unpackGlobs, allowBuilds) {
  const optional = manifest.optionalDependencies ?? {}
  const direct = manifest.dependencies ?? {}
  const grammars = Object.keys(optional).filter(name => name.startsWith('@ast-grep/lang-'))
  const problems = []
  if (!optional['@ast-grep/napi'] || Object.keys(direct).some(name => name.startsWith('@ast-grep/'))) {
    problems.push('ast-grep must remain optional for the TypeScript fallback')
  }
  if (!unpackGlobs.includes('**/node_modules/@ast-grep/napi-*/**/*.node')
      || !unpackGlobs.includes('**/node_modules/@ast-grep/lang-*/prebuilds/**/*')) {
    problems.push('ast-grep native files must be unpacked from ASAR')
  }
  for (const grammar of grammars) {
    if (allowBuilds[grammar] !== false) problems.push(`${grammar} must use its shipped prebuilds`)
  }
  return problems
}

export function checkLocalSearchNativePackaging(manifest, unpackGlobs) {
  const problems = []
  if (!manifest.optionalDependencies?.['sqlite-vec'] || manifest.dependencies?.['sqlite-vec']) {
    problems.push('sqlite-vec must remain optional for local search')
  }
  if (!unpackGlobs.includes('**/node_modules/sqlite-vec*/**/*.{dll,so,dylib}')) {
    problems.push('sqlite-vec platform extensions must be unpacked from ASAR')
  }
  return problems
}

/** Audit tracked lib files using the package manifest at their build root. */
export function checkTrackedRuntimeDependencies(files, read) {
  const tracked = new Set(files)
  const libraries = new Map()
  for (const file of files) {
    const end = file.indexOf('/lib/')
    if (end < 0 || !/\.[cm]?js$/u.test(file)) continue
    const directory = file.slice(0, end)
    if (!tracked.has(directory + '/package.json')) continue
    if (!libraries.has(directory)) libraries.set(directory, {})
    libraries.get(directory)[file.slice(end + 1)] = read(file)
  }
  return [...libraries].map(([directory, sources]) => {
    const manifest = JSON.parse(read(directory + '/package.json'))
    return { name: manifest.name, directory, violations: checkRuntimeImports(manifest, sources) }
  })
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url

if (isCli) {
  const files = execFileSync('git', ['ls-files', '-z', '--deduplicate', '--', 'packages'], { encoding: 'utf8', cwd: ROOT })
    .split('\0').filter(Boolean)
  const reports = checkTrackedRuntimeDependencies(files, file => readFileSync(join(ROOT, file), 'utf8'))
  let failed = 0
  for (const { name, directory, violations } of reports) {
    if (violations.length === 0) {
      console.log(`[OK]   ${name}`)
    } else {
      failed += 1
      console.error(`[FAIL] ${name}`)
      for (const v of violations) {
        console.error(`       ${directory}/${v.file} imports "${v.specifier}" without a runtime dependency declaration`)
      }
    }
  }
  const { parse } = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))('yaml')
  const fastOpsManifest = JSON.parse(readFileSync(join(ROOT, 'packages/nbfast/package.json'), 'utf8'))
  const localSearchManifest = JSON.parse(readFileSync(join(ROOT, 'packages/dsh-local-search/package.json'), 'utf8'))
  const packaging = parse(readFileSync(join(ROOT, 'apps/dsh-desktop/electron-builder.yml'), 'utf8'))
  const workspace = parse(readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8'))
  const nativeProblems = checkFastOpsNativePackaging(fastOpsManifest, packaging.asarUnpack ?? [], workspace.allowBuilds ?? {})
  if (nativeProblems.length) {
    failed += 1
    for (const problem of nativeProblems) console.error(`[FAIL] nbfast native packaging: ${problem}`)
  }
  const vectorProblems = checkLocalSearchNativePackaging(localSearchManifest, packaging.asarUnpack ?? [])
  if (vectorProblems.length) {
    failed += 1
    for (const problem of vectorProblems) console.error(`[FAIL] Local search native packaging: ${problem}`)
  }
  if (failed > 0) {
    console.error(`\n${failed} package(s) FAILED runtime dependency check`)
    process.exit(1)
  }
  console.log(`\n${reports.length} packages with tracked runtime output pass the dependency check`)
}
