import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { visitSourceImports } from './source-imports.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
export const REPOSITORY_ROOT = resolve(SCRIPT_DIR, '..')
export const BASELINE_PATH = resolve(SCRIPT_DIR, 'dsh-import-boundary.baseline.json')

const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'])
const IGNORED_SOURCE_PREFIXES = Object.freeze(['.cache/', '.patch-work/', '.pnpm_patches/'])
export const CONTROLLED_PREFIXES = Object.freeze([
  'shared/host/presets/preset-registry.ts',
  'shared/client/model-selection.ts',
  'shared/tests/session-fixture.ts',
  'apps/dsh-desktop/test/fixtures/runtime-carrier-probe.mjs',
  'apps/dsh-desktop/test/fixtures/session-sdk-adapter.mjs',
  'packages/dsh-chat-artifacts/tests/tool-sdk-adapter.ts',
  'packages/dsh-tool-describe-image/tests/tool-sdk-adapter.ts',
  'packages/dsh-win-control/tests/tool-sdk-adapter.ts',
  'packages/dsh-model-preferences/src/core/model-selection.ts',
  'packages/dsh-remote-web-ui/src/mobile/model-selection.ts',
  'packages/dsh-value-mode/src/client/model-sdk-adapter.ts',
  'packages/dsh-release-plugin-adapter/src/client/sdk-adapter.ts',
  'packages/dsh-release-plugin-adapter/src/host/sdk-adapter.ts',
  'packages/dsh-task-board/src/client/sdk-adapter.ts',
  'apps/dsh-desktop/src/atomic-write-adapter.mjs',
  'apps/dsh-desktop/src/skill-market-sdk-adapter.mjs',
  'apps/dsh-desktop/src/runtime-client-hmr.mjs',
  'apps/dsh-desktop/src/runtime-market-team-compat.mjs',
  'apps/dsh-desktop/src/runtime-provider.mjs',
  'apps/dsh-desktop/src/runtime-wire-stream.mjs',
  'apps/dsh-desktop/src/runtime-remote-web-patches.mjs',
  'packages/dsh-agent-inbox/src/host/sdk-adapter.ts',
  'packages/dsh-chat-artifacts/src/client/sdk-adapter.ts',
  'packages/dsh-chat-artifacts/src/host/private-app-sdk.ts',
  'packages/dsh-council/src/host/sdk-adapter.ts',
  'packages/dsh-council/src/client/sdk-adapter.ts',
  'packages/dsh-utility-kit/src/sdk-adapter.ts',
  'packages/dsh-remote-web-ui/src/host-sdk-adapter.ts',
  'packages/dsh-remote-web-ui/src/client/slot-contracts.ts',
  'apps/dsh-desktop/src/runtime-subagent-list-compat.mjs',
  'packages/dsh-desktop-pipe-webserver/lib/',
  'packages/dsh-desktop-compat/src/',
  'packages/dsh-desktop-compat/tests/session-sdk-fixture.ts',
  'packages/dsh-desktop-repair/src/',
  'packages/dsh-privacy-shield/src/host/sdk-adapter.ts',
  'packages/dsh-checkpoints/src/core/sdk-adapter.ts',
  'packages/dsh-checkpoints/src/host/sdk-adapter.ts',
  'packages/dsh-local-search/src/host/sdk-adapter.ts',
  'packages/dsh-memory/src/host/turn-growth-durable-source.ts',
  'packages/dsh-doc-ingest/src/host/sdk-adapter.ts',
  'packages/dsh-doc-ingest/src/client/sdk-adapter.ts',
  'packages/dsh-git-graph/src/client/slot-contracts.ts',
  'packages/dsh-tool-describe-image/src/model-capability.ts',
  'packages/dsh-web-ui-settings/src/chatgpt-auth.ts',
  'packages/dsh-web-ui-settings/src/chatgpt-auth-routes.ts',
  'packages/dsh-web-ui-settings/src/custom-provider-key-sdk-adapter.ts',
  'packages/dsh-web-ui-settings/src/client/desktop-preset-navigation.ts',
  'packages/dsh-web-ui-settings/src/client/settings-sdk-adapter.ts',
  'packages/dsh-web-ui-settings/tests/settings-sdk-adapter.ts',
  'packages/dsh-model-preferences/src/client/persist-config.ts',
  'packages/dsh-personal-prompt/src/client/persist-config.ts',
  'packages/dsh-value-mode/src/subagent-budget.ts',
  'packages/dsh-value-mode/tests/subagent-budget.spec.ts',
])

function normalizedPath(root, path) {
  return relative(root, path).split(sep).join('/')
}

function signatureOf(item) {
  return `${item.path}\u0000${item.kind}\u0000${item.specifier}`
}

export function scanSourceText(source, path = 'source.ts') {
  if (typeof source !== 'string') throw new TypeError('source text must be a string')
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const found = []
  visitSourceImports(parsed, (node, specifier, kind, typeOnly) => {
    if (!specifier.startsWith('@deepseek-ai/dsh')) return
    const { line } = parsed.getLineAndCharacterOfPosition(node.getStart(parsed))
    found.push({ kind, specifier, line: line + 1, typeOnly })
  })
  return found.toSorted((left, right) => left.line - right.line || left.kind.localeCompare(right.kind))
}

export function listRepositoryFiles(root) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', ['ls-files', '-z', '--deduplicate', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.once('error', reject)
    // `exit` can precede the stdio streams closing, which occasionally yielded
    // an empty or truncated file list under concurrent Linux CI scans.
    child.once('close', (code) => {
      if (code !== 0) reject(new Error(`git ls-files failed: ${stderr.trim()}`))
      else resolvePromise(
        stdout
          .split('\0')
          .filter(Boolean)
          .filter((path) => existsSync(resolve(root, path))),
      )
    })
  })
}

function sourceExtension(path) {
  const dot = path.lastIndexOf('.')
  return dot < 0 ? '' : path.slice(dot)
}

export function isControlledImportPath(path) {
  return CONTROLLED_PREFIXES.some((prefix) => prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix)
}

export function isIgnoredRepositorySourcePath(path) {
  return IGNORED_SOURCE_PREFIXES.some((prefix) => path.startsWith(prefix))
}

export async function listSdkSourceFiles(root = REPOSITORY_ROOT) {
  const files = (await listRepositoryFiles(root)).filter(path => !isIgnoredRepositorySourcePath(path))
  const generatedDirectory = /(?:^|\/)(?:lib|dist|build)\//u
  const source = files.filter(path => SOURCE_EXTENSIONS.has(sourceExtension(path)) && !/\.d\.[cm]?ts$/u.test(path))
  const candidates = new Set(source.filter(path => generatedDirectory.test(path)))
  const sourceEntries = new Set()
  for (const path of files.filter(path => path === 'package.json' || path.endsWith('/package.json'))) {
    const manifest = JSON.parse(await readFile(resolve(root, path), 'utf8'))
    if (manifest.scripts?.build || typeof manifest.main !== 'string') continue
    const entry = normalizedPath(root, resolve(root, dirname(path), manifest.main))
    if (candidates.has(entry)) sourceEntries.add(entry)
  }
  return source.filter(path => !generatedDirectory.test(path) || sourceEntries.has(path)).toSorted()
}

export async function scanRepositoryImports(root = REPOSITORY_ROOT) {
  const entries = []
  for (const path of await listSdkSourceFiles(root)) {
    const source = await readFile(resolve(root, path), 'utf8')
    for (const item of scanSourceText(source, path)) entries.push({ path, ...item })
  }
  return entries
}

export function createBoundaryBaseline(entries) {
  const counts = {}
  const runtimeCounts = {}
  for (const item of entries) {
    if (isControlledImportPath(item.path)) continue
    const signature = signatureOf(item)
    counts[signature] = (counts[signature] ?? 0) + 1
    if (!item.typeOnly) runtimeCounts[signature] = (runtimeCounts[signature] ?? 0) + 1
  }
  return {
    schemaVersion: 2,
    policy: 'New direct @deepseek-ai/dsh* imports are allowed only in controlled adapter/compat modules.',
    controlledPrefixes: [...CONTROLLED_PREFIXES],
    counts: Object.fromEntries(Object.entries(counts).toSorted(([left], [right]) => left.localeCompare(right))),
    runtimeCounts: Object.fromEntries(Object.entries(runtimeCounts).toSorted(([left], [right]) => left.localeCompare(right))),
  }
}

export function compareImportBoundary(entries, baseline) {
  if (baseline?.schemaVersion !== 2 || !baseline.counts || typeof baseline.counts !== 'object'
    || !baseline.runtimeCounts || typeof baseline.runtimeCounts !== 'object') {
    throw new TypeError('invalid DSH import boundary baseline')
  }
  const actual = createBoundaryBaseline(entries)
  const violations = []
  for (const [signature, count] of Object.entries(actual.counts)) {
    const allowed = baseline.counts[signature] ?? 0
    const [path, kind, specifier] = signature.split('\u0000')
    if (count > allowed) {
      violations.push({ path, kind, specifier, allowed, actual: count })
      continue
    }
    const runtimeCount = actual.runtimeCounts[signature] ?? 0
    const allowedRuntime = baseline.runtimeCounts[signature] ?? 0
    if (runtimeCount > allowedRuntime) {
      violations.push({ path, kind, specifier, runtime: true, allowed: allowedRuntime, actual: runtimeCount })
    }
  }
  return violations.toSorted((left, right) => left.path.localeCompare(right.path) || left.specifier.localeCompare(right.specifier))
}

export async function checkImportBoundary({ root = REPOSITORY_ROOT, baselinePath = BASELINE_PATH } = {}) {
  const [entries, baselineText] = await Promise.all([
    scanRepositoryImports(root),
    readFile(baselinePath, 'utf8'),
  ])
  return compareImportBoundary(entries, JSON.parse(baselineText))
}

async function main() {
  const writeBaseline = process.argv.includes('--write-baseline')
  const entries = await scanRepositoryImports()
  if (writeBaseline) {
    const baseline = createBoundaryBaseline(entries)
    await writeFile(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, { flag: 'w' })
    console.log(`wrote ${Object.keys(baseline.counts).length} DSH import boundary signatures`)
    return
  }
  const baseline = JSON.parse(await readFile(BASELINE_PATH, 'utf8'))
  const violations = compareImportBoundary(entries, baseline)
  if (violations.length === 0) {
    console.log('DSH import boundary is unchanged')
    return
  }
  for (const violation of violations) {
    console.error(`${violation.path}: new ${violation.runtime ? 'runtime ' : ''}${violation.kind} of ${violation.specifier} (${violation.actual} > ${violation.allowed})`)
  }
  process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
