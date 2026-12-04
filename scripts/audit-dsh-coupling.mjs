import { createHash } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CONTROLLED_PREFIXES,
  REPOSITORY_ROOT,
  isControlledImportPath,
  listSdkSourceFiles,
  scanSourceText,
} from './dsh-import-boundary.mjs'

export const AUDIT_JSON_PATH = resolve(REPOSITORY_ROOT, 'docs/archive/desktop-2.5-dsh-coupling-audit.json')
export const AUDIT_MARKDOWN_PATH = resolve(REPOSITORY_ROOT, 'docs/archive/desktop-2.5-dsh-coupling-audit.md')

const SEAM_PATTERNS = Object.freeze([
  {
    category: 'slot',
    source: String.raw`\b(?:slots?\.(?:inject|register)|ctx\.slots\.(?:inject|register))\s*\(\s*['"]([^'"]+)['"]`,
  },
  {
    category: 'host-service',
    source: String.raw`\b(?:inject\s*=\s*\[[^\]]*|registerHostService\s*\()[\s\S]{0,200}?['"]([a-z][a-z0-9.-]{1,80})['"]`,
  },
  {
    category: 'runtime-lifecycle',
    source: String.raw`\b(?:controller|runtimeProvider|rawRuntimeController)\.(start|stop|restart|recover)\s*\(`,
  },
  {
    category: 'profile-home',
    source: String.raw`\b(ensureDesktopProfile|resolveRuntimePackages|resolveDshCliPath|DSH_HOME|DSH_PROFILE|profileDir|runtimeHome)\b`,
  },
  {
    category: 'workspace',
    source: String.raw`\b(?:ctx\.)?workspaces?\.(register|create|get|open|watch|list)\s*\(`,
  },
  {
    category: 'session',
    source: String.raw`\b(?:ctx\.)?sessions?\.(create|subscribe|get|watch|prompt|list)\s*\(`,
  },
])

export function canonicalText(value) {
  return value.replace(/\r\n/g, '\n')
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function lineAt(source, index) {
  return source.slice(0, index).split(/\r?\n/u).length
}

function classifyImport(item) {
  if (item.path.startsWith('packages/dsh-desktop-compat/')) return 'compatibility-patch'
  if (item.specifier.includes('/src/') || item.specifier.includes('/lib/')) return 'private-high-risk'
  if (item.specifier.includes('/api/') || /\/(?:client|server)$/u.test(item.specifier)) return 'public-experimental'
  return 'public-stable'
}

async function* sdkSources(root, include = () => true) {
  for (const path of await listSdkSourceFiles(root)) {
    if (include(path)) yield { path, text: await readFile(resolve(root, path), 'utf8') }
  }
}

function scanSourceSeams(text, path) {
  const source = canonicalText(text)
  const results = []
  for (const { category, source: patternSource } of SEAM_PATTERNS) {
    // Each scan owns its matcher and the matcher owns its lastIndex.
    const pattern = new RegExp(patternSource, 'gu')
    for (const match of source.matchAll(pattern)) {
      results.push({ category, path, line: lineAt(source, match.index), operation: match[1] })
    }
  }
  return results
}

function sortSeams(seams) {
  return seams.sort((left, right) => compareText(left.category, right.category)
    || compareText(left.path, right.path) || left.line - right.line)
}

export async function scanRuntimeSeams(root = REPOSITORY_ROOT) {
  const seams = []
  for await (const { path, text } of sdkSources(root)) seams.push(...scanSourceSeams(text, path))
  return sortSeams(seams)
}

async function scanCouplingMatches(root, include) {
  const imports = []
  const seams = []
  for await (const { path, text } of sdkSources(root, include)) {
    for (const item of scanSourceText(text, path)) imports.push({ path, ...item })
    seams.push(...scanSourceSeams(text, path))
  }
  return { imports, seams: sortSeams(seams) }
}

function lockfileHash(lockfile) {
  return createHash('sha256').update(canonicalText(lockfile.toString('utf8'))).digest('hex')
}

function groupEvidence(matches, fields) {
  const groups = new Map()
  for (const match of matches) {
    const row = Object.fromEntries(fields.map(field => [field, match[field]]))
    const key = JSON.stringify(Object.values(row))
    const existing = groups.get(key)
    if (existing) existing.count += 1
    else groups.set(key, { ...row, count: 1 })
  }
  return [...groups.keys()].toSorted(compareText).map(key => groups.get(key))
}

function occurrenceCount(items) {
  return items.reduce((count, item) => count + item.count, 0)
}

export async function createCouplingAudit(root = REPOSITORY_ROOT) {
  const [{ imports, seams }, desktopManifestText, lockfile] = await Promise.all([
    scanCouplingMatches(root),
    readFile(resolve(root, 'apps/dsh-desktop/package.json'), 'utf8'),
    readFile(resolve(root, 'pnpm-lock.yaml')),
  ])
  const desktopManifest = JSON.parse(desktopManifestText)
  return {
    schemaVersion: 2,
    desktopVersion: desktopManifest.version,
    upstreamVersion: desktopManifest.dependencies?.['@deepseek-ai/dsh'],
    lockfileSha256: lockfileHash(lockfile),
    policy: {
      controlledImportPrefixes: [...CONTROLLED_PREFIXES],
      capabilityIsNotAuthorization: true,
    },
    imports: groupEvidence(imports, ['path', 'kind', 'specifier', 'typeOnly']).map(item => ({
      ...item,
      classification: classifyImport(item),
      controlled: isControlledImportPath(item.path),
    })),
    seams: groupEvidence(seams, ['category', 'path', 'operation']),
  }
}

function markdownCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')
}

export function renderCouplingAuditMarkdown(audit) {
  const counts = Object.fromEntries(
    ['public-stable', 'public-experimental', 'compatibility-patch', 'private-high-risk']
      .map((classification) => [classification, occurrenceCount(audit.imports.filter(item => item.classification === classification))]),
  )
  const lines = [
    '# Desktop 2.5 DSH coupling audit',
    '',
    `Authoritative Desktop version: ${audit.desktopVersion}.`,
    '',
    `Stable DSH package version: ${audit.upstreamVersion}.`,
    '',
    `Lockfile SHA-256: \`${audit.lockfileSha256}\`.`,
    '',
    'Capability discovery is compatibility evidence only. Renderer surface identity, channel allowlists, and argument validation remain the authorization boundary.',
    '',
    'Each row records the number of matching occurrences in one file. Run the audit with --locations to locate the current occurrences.',
    '',
    '## Classification summary',
    '',
    '| Classification | Count |',
    '| --- | ---: |',
    ...Object.entries(counts).map(([classification, count]) => `| ${classification} | ${count} |`),
    '',
    '## Direct imports, dynamic imports, and requires',
    '',
    '| File | Count | Kind | Specifier | Type-only | Classification | Controlled |',
    '| --- | ---: | --- | --- | --- | --- | --- |',
    ...audit.imports.map((item) => `| ${markdownCell(item.path)} | ${item.count} | ${item.kind} | ${markdownCell(item.specifier)} | ${item.typeOnly ? 'yes' : 'no'} | ${item.classification} | ${item.controlled ? 'yes' : 'no'} |`),
    '',
    '## Slot, Host service, Profile/Home, Workspace, Session, and Runtime lifecycle seams',
    '',
    '| Category | File | Count | Operation or identity |',
    '| --- | --- | ---: | --- |',
    ...audit.seams.map((item) => `| ${item.category} | ${markdownCell(item.path)} | ${item.count} | ${markdownCell(item.operation)} |`),
    '',
  ]
  return lines.join('\n')
}

async function atomicWrite(path, content) {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  const backup = `${path}.bak-${process.pid}-${Date.now()}`
  await writeFile(temporary, content, { flag: 'wx' })
  let movedExisting = false
  try {
    try {
      await rename(path, backup)
      movedExisting = true
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    await rename(temporary, path)
    if (movedExisting) await rm(backup, { force: true })
  } catch (error) {
    await rm(temporary, { force: true })
    if (movedExisting) {
      await rm(path, { force: true })
      await rename(backup, path)
    }
    throw error
  }
}

export async function findCouplingLocations(root = REPOSITORY_ROOT, path = '') {
  const normalized = posix.normalize(path.replaceAll('\\', '/'))
  const filter = normalized === '.' ? '' : normalized.replace(/\/+$/u, '')
  const include = path => !filter || path === filter || path.startsWith(filter + '/')
  const { imports, seams } = await scanCouplingMatches(root, include)
  return [
    ...imports.map(item =>
      `${item.path}:${item.line} ${item.typeOnly ? 'type ' : ''}${item.kind} ${item.specifier}`),
    ...seams.map(item =>
      `${item.path}:${item.line} ${item.category} ${item.operation}`),
  ]
}

async function main() {
  const locationsOption = process.argv.indexOf('--locations')
  if (locationsOption !== -1) {
    const path = process.argv[locationsOption + 1]
    if (process.argv.includes('--check') || process.argv.includes('--write') || path?.startsWith('--')) {
      throw new Error('use --locations [repository path] by itself')
    }
    const lines = await findCouplingLocations(REPOSITORY_ROOT, path)
    if (lines.length) console.log(lines.join('\n'))
    return
  }
  const audit = await createCouplingAudit()
  const json = `${JSON.stringify(audit, null, 2)}\n`
  const markdown = renderCouplingAuditMarkdown(audit)
  if (process.argv.includes('--check')) {
    const [existingJson, existingMarkdown] = await Promise.all([
      readFile(AUDIT_JSON_PATH, 'utf8'),
      readFile(AUDIT_MARKDOWN_PATH, 'utf8'),
    ])
    if (canonicalText(existingJson) !== json || canonicalText(existingMarkdown) !== markdown) {
      throw new Error('DSH coupling audit is stale; run node scripts/audit-dsh-coupling.mjs --write')
    }
    console.log('DSH coupling audit is current')
    return
  }
  if (!process.argv.includes('--write')) throw new Error('use --write, --check or --locations [repository path]')
  await Promise.all([
    atomicWrite(AUDIT_JSON_PATH, json),
    atomicWrite(AUDIT_MARKDOWN_PATH, markdown),
  ])
  console.log(`wrote DSH coupling audit with ${occurrenceCount(audit.imports)} imports and ${occurrenceCount(audit.seams)} seams`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
