// Generate a standalone Cordis bundle and the projection used by existing Desktop profiles.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_BUNDLES } from '../apps/dsh-desktop/src/profile-bundle-catalog.mjs'
import { desktopFamilyPackage, legacyDesktopPackage } from '../apps/dsh-desktop/src/desktop-package-identity.mjs'
import { suiteCopy } from './ningbainbdsh-copy.mjs'

const desktop = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { parse, stringify } = desktop('yaml')
const legacy = createRequire(desktop.resolve('@ningbainb/dsh-web-ui-all/package.json'))
const upstream = createRequire(desktop.resolve('@linxin666/dsh-web-all/package.json'))
const output = fileURLToPath(new URL('../packages/dsh-ningbainbdsh/', import.meta.url))
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const suite = JSON.parse(read(join(output, 'package.json')))
const desktopDeps = desktop('./package.json').dependencies
const family = legacy('./package.json')
const publicFamily = upstream('./package.json')
const workshop = new Map(JSON.parse(read(new URL('../packages/dsh-web-ui-settings/community.json', import.meta.url)))
  .filter(item => item.npm).map(item => [item.npm, item]))
const visual = name => name.includes('/dsh-client-ui-skin-') || name.endsWith('/dsh-skins') || name.endsWith('/dsh-particle-theme')
const readPatch = (manifest, directory) => manifest.dsh?.bundle?.patch
  ? parse(read(join(directory, manifest.dsh.bundle.patch))) : []
const insertions = patch => patch.flatMap(operation => operation.insert ?? [])
const compatibility = readPatch(family, dirname(legacy.resolve('./package.json')))
const original = new Map(insertions(compatibility).map(entry => [entry.id, entry]))
const publicRows = insertions(readPatch(publicFamily, dirname(upstream.resolve('./package.json'))))

// Desktop has shipped some rows under different IDs from the standalone modules.
// Keep their order and existing user override targets. Config and package names
// come from the canonical Cordis rows rather than another hand-written copy.
const desktopLayout = [
  ['ui-web-ui-settings', 'desktop-web-ui-settings'], ['ui-task-board'], ['ui-git-graph'], ['pet'], ['ssh'],
  ['user-scope'], ['ui-model-preferences'], ['data-location'], ['agent-inbox'], ['llm-antigravity'],
  ['personal-prompt'], ['local-search'], ['checkpoints'], ['memory'], ['ui-mode-switcher', 'web-ui-mode-switcher'],
  ['live-stats'], ['ui-dsh-aionui-panel', 'web-ui-dsh-aionui-panel'], ['ui-chat-recovery', 'web-ui-chat-recovery'],
  ['desktop-launcher', 'web-ui-desktop-launcher'], ['describe-image', 'web-ui-describe-image'], ['chat-artifacts'], ['council'], ['utility-kit'],
  ['win-control'], ['privacy-shield'], ['fast-ops'], ['doc-ingest'], ['im-hub'], ['windows-mcp-bridge'],
  ['particle-theme'], ['ui-web-ui-compat'],
]
const desktopRows = desktopLayout.map(([id, target = id]) => {
  const row = original.get(id)
  if (!row) throw new Error('Missing Desktop compatibility row ' + id)
  return id === 'particle-theme' ? { ...row, config: { ...row.config, enabled: false } } : { ...row, id: target, name: desktopFamilyPackage(row.name) }
})

function packageInfo(name) {
  for (const loader of [desktop, upstream, legacy]) {
    let manifestPath
    try { manifestPath = loader.resolve(name + '/package.json') }
    catch (error) { if (error.code === 'MODULE_NOT_FOUND') continue; throw error }
    return { manifest: JSON.parse(read(manifestPath)), directory: dirname(manifestPath) }
  }
  throw new Error('Cannot resolve suite member ' + name)
}

// Only publish source links for public forges and names without contact details.
function sourceRepository(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url
  if (!raw) return undefined
  const url = URL.parse(raw.replace(/^git\+/u, ''))
  const publicForges = ['github.com', 'gitlab.com', 'codeberg.org', 'git.sr.ht']
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !publicForges.includes(url.hostname)) return undefined
  return url.origin + url.pathname.replace(/\.git\/?$/u, '')
}

function productCopy(manifest) {
  const listing = workshop.get(manifest.name)
  const [zhName, enName, zhSummary, enSummary] = suiteCopy[manifest.name] ?? []
  const declaredName = manifest.displayName
  const plainName = typeof declaredName === 'string' ? declaredName : undefined
  const declaredSummary = manifest.description
  const displayName = {
    zh: declaredName?.zh ?? declaredName?.['zh-CN'] ?? listing?.name ?? zhName ?? plainName,
    en: declaredName?.en ?? declaredName?.['en-US'] ?? listing?.nameEn ?? enName ?? plainName,
  }
  const description = {
    zh: declaredSummary?.zh ?? declaredSummary?.['zh-CN'] ?? listing?.description ?? zhSummary,
    en: declaredSummary?.en ?? declaredSummary?.['en-US'] ?? listing?.descriptionEn ?? enSummary ?? declaredSummary,
  }
  for (const text of [displayName.zh, displayName.en, description.zh, description.en]) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Missing bilingual suite copy for ' + manifest.name)
  }
  return { displayName, description }
}

const members = []
const dependencies = {}
const standalone = []
const familyOrder = insertions(compatibility).map(row => row.name).filter(name => Object.hasOwn(family.dependencies, name))
const names = new Set([...familyOrder, ...Object.keys(family.dependencies), ...Object.keys(publicFamily.dependencies), ...Object.keys(desktopDeps)].map(desktopFamilyPackage))
for (const name of names) {
  if (name === suite.name || visual(name) || !/^@(linxin666|ningbainb)\//u.test(name)) continue
  const { manifest, directory } = packageInfo(name)
  const carrier = name === family.name || name === publicFamily.name
  const desktopOnly = !Object.hasOwn(family.dependencies, name) &&
    (name.startsWith('@ningbainb/dsh-desktop-') || name === '@ningbainb/dsh-release-plugin-adapter')
  const role = carrier ? 'compatibility' : desktopOnly ? 'desktop' : 'feature'
  const patch = readPatch(manifest, directory)
  if (role === 'feature') {
    if (!patch.length) throw new Error('Missing standalone Cordis patch for ' + name)
    standalone.push(...patch)
    dependencies[name] = desktopDeps[name] ?? (family.dependencies[name] === 'workspace:*' ? 'workspace:*' : manifest.version)
  }
  const desktopIds = desktopRows.filter(row => row.name === name).map(row => row.id)
  for (const row of publicRows) {
    if (desktopFamilyPackage(row.name) === name || desktopFamilyPackage(row.config?.plugin) === name) desktopIds.push(row.id)
  }
  // Packages outside the two family carriers are mounted directly (or only in
  // Desktop repair/HMR contexts). Their native patch is the authority on IDs.
  if (!carrier && (BUILTIN_BUNDLES.includes(name) || name === '@ningbainb/dsh-desktop-repair')) {
    desktopIds.push(...insertions(patch).map(row => row.id))
  }
  if (name === '@ningbainb/dsh-win-control') desktopIds.push('windows-mcp-bridge')
  const { license } = manifest
  if (!license) throw new Error('Missing component license for ' + name)
  const author = typeof manifest.author === 'string' ? manifest.author : manifest.author?.name
  const originalAuthor = author?.split(/[<(]/u)[0].trim()
  members.push({ name, legacyName: legacyDesktopPackage(name), role, license, desktopIds: [...new Set(desktopIds)], ...productCopy(manifest),
    originalAuthor: originalAuthor && !originalAuthor.includes('@') ? originalAuthor : undefined,
    sourceRepository: sourceRepository(manifest.repository) })
}
const seen = new Set()
for (const { id } of insertions(standalone)) {
  if (seen.has(id)) throw new Error('Duplicate standalone mount ' + id)
  seen.add(id)
}

const yaml = value => stringify(value, { singleQuote: true, lineWidth: 0 })
const json = value => JSON.stringify(value, null, 2) + '\n'
const generated = '# Generated by scripts/ningbainbdsh.mjs from component package manifests.\n'
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const outputs = {
  'cordis.patch.yml': generated + yaml(standalone),
  'desktop.patch.yml': generated + yaml([{ insert: desktopRows }]),
  'catalog.json': json({ schemaVersion: 1, name: suite.name, integrationAuthor: suite.author, members: members.sort((a, b) => compare(a.name, b.name)) }),
  'package.json': json({ ...suite, dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => compare(a, b))) }),
}
for (const [file, content] of Object.entries(outputs)) {
  const path = join(output, file)
  if (process.argv.includes('--check')) {
    if (read(path) !== content) throw new Error(file + ' is stale; run node scripts/ningbainbdsh.mjs')
  } else writeFileSync(path, content)
}
console.log('ningbainbdsh: ' + members.length + ' catalog members, ' + seen.size + ' standalone mounts, ' + desktopRows.length + ' Desktop rows')
