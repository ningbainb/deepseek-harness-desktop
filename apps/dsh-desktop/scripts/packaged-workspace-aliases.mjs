import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

// Bundled by Desktop before migration, in addition to npm's files lists.
const desktopAssets = {
  '@ningbainb/dsh-client-ui-task-board': ['scripts'],
  '@ningbainb/dsh-client-ui-web-ui-settings': ['community.json'],
  '@ningbainb/dsh-release-plugin-adapter': ['compat'],
  '@ningbainb/dsh-web-ui-all': ['aggregate.yml'],
}
export const isWorkspaceNotice = name => /^(?:licen[cs]e|notice|copying)/i.test(name)

async function materialDirectory(path) {
  await mkdir(path, { recursive: true })
  if (relative(path, await realpath(path)) !== '') throw new Error('Packaged alias directory must be material: ' + path)
}

function forwarder(source, file, target, type) {
  const extension = extname(file)
  if (!['.js', '.mjs', '.cjs'].includes(extension)) return undefined
  if (extension === '.cjs' || (extension === '.js' && type !== 'module')) {
    return 'module.exports = require(' + JSON.stringify(target) + ')\n'
  }
  const program = ts.createSourceFile(file, source.toString('utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  // Browser scripts such as the remote mobile bundle are fetched as raw bytes.
  if (!ts.isExternalModule(program) && extension !== '.mjs') return undefined
  const hasDefault = program.statements.some(stmt => ts.isExportAssignment(stmt)
    || stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword)
    || (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)
      && stmt.exportClause.elements.some(item => item.name.text === 'default')))
  const from = ' from ' + JSON.stringify(target) + '\n'
  const shebang = source[0] === 35 ? source.toString('utf8').match(/^#![^\r\n]*[\r\n]+/)?.[0] : ''
  return (shebang ?? '') + 'export *' + from + (hasDefault ? 'export { default }' + from : '')
}

async function replaceFile(path, bytes, mode) {
  const previous = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (previous && !previous.isFile()) throw new Error('Unexpected packaged alias entry: ' + path)
  if (previous && Buffer.from(bytes).equals(await readFile(path))) return
  // electron-builder can hard-link staging files. Replace the directory entry
  // instead of modifying another package's file through its existing inode.
  const scratch = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(scratch, bytes, { flag: 'wx', mode })
    await rename(scratch, path)
  } finally { await rm(scratch, { force: true }) }
}

/** Replace duplicate Host implementations with movable forwarders. Preserve raw scripts and static resources. */
export async function materializeWorkspaceAliases(modulesRoot, aliases, outputRoot = modulesRoot) {
  const root = await realpath(modulesRoot)
  const stageOriginals = relative(root, await realpath(outputRoot)) !== ''
  let forwarded = 0
  for (const [legacy, canonical] of Object.entries(aliases)) {
    if (!/^@linxin666\/[a-z0-9-]+$/.test(legacy) || !/^@ningbainb\/[a-z0-9-]+$/.test(canonical)) {
      throw new Error('Unexpected workspace package alias')
    }
    const source = await realpath(join(root, canonical))
    const dest = join(outputRoot, legacy)
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
    if (manifest.name !== canonical) throw new Error('Packaged workspace identity mismatch: ' + canonical)
    const client = manifest.exports?.['./client']
    const rawClient = resolve(source, (typeof client === 'string' ? client : client?.default) || './lib/client.js')
    // Only shipped code and declared resources enter the staging area.
    // The package manifest is preserved for Cordis loaders reading it as data.
    const roots = new Set(['package.json', 'lib', ...(desktopAssets[canonical] ?? []),
      ...((manifest.files ?? []).map(name => name.replace(/^\.\//, '').split('/')[0]))])
    if (manifest.dsh?.bundle?.patch) roots.add(manifest.dsh.bundle.patch.replace(/^\.\//, '').split('/')[0])
    for (const target of Object.values(manifest.exports ?? {})) {
      if (typeof target === 'string') roots.add(target.replace(/^\.\//, '').split('/')[0])
    }
    async function copy(from, to) {
      await materialDirectory(to)
      const originalOutput = join(outputRoot, canonical, relative(source, from))
      if (stageOriginals) await materialDirectory(originalOutput)
      for (const entry of await readdir(from, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || (from === source && ((!isWorkspaceNotice(entry.name) && !roots.has(entry.name)) || entry.name === 'src'))) continue
        if (entry.name.endsWith('.map') || /\.d\.[cm]?ts$|\.tsbuildinfo$/.test(entry.name)) continue
        const original = join(from, entry.name)
        const target = join(to, entry.name)
        if (entry.isDirectory()) { await copy(original, target); continue }
        if (!entry.isFile()) throw new Error('Unexpected canonical package entry: ' + original)
        const bytes = await readFile(original)
        const mode = bytes[0] === 35 && bytes[1] === 33 ? (await stat(original)).mode : undefined
        // With pnpm 11, hoisting a workspace alias can omit the canonical
        // link from electron-builder's production graph. Pin its exact built
        // bytes in this ASAR input alongside the legacy forwarders.
        if (stageOriginals) await replaceFile(join(originalOutput, entry.name), bytes, mode)
        // These private scenes are served by the canonical Host route, including through legacy JS forwarders.
        if (canonical === '@ningbainb/dsh-release-plugin-adapter' && from === join(source, 'lib', 'whale-island')) continue
        const publicFile = relative(source, original)
        const specifier = relative(dirname(join(legacy, publicFile)), join(canonical, publicFile)).split(sep).join('/')
        const stub = original !== rawClient && forwarder(bytes, original, specifier, manifest.type)
        if (typeof stub === 'string') forwarded++
        await replaceFile(target, typeof stub === 'string' ? stub : bytes, mode)
      }
    }
    await copy(source, dest)
  }
  return { packages: Object.keys(aliases).length, forwarded }
}

const prepared = new WeakMap()

/** Generate aliases before the archiver computes file sizes and the executable's ASAR integrity hash. */
export default async function beforePack(context) {
  const { config, info: { appDir } } = context.packager
  if (prepared.has(config)) return prepared.get(config)
  const preparing = (async () => {
    if (context.electronPlatformName === 'win32') {
      const { verifyWorkspaceOrigins } = await import('./verify-workspace-origins.mjs')
      verifyWorkspaceOrigins({ appDir })
    }
    const { desktopPackageAliases } = await import('../src/desktop-package-identity.mjs')
    // The original workspace package manifests reside outside node_modules.
    // Keep their raw data through electron-builder's manifest transformation.
    const cache = join(appDir, 'dist')
    await mkdir(cache, { recursive: true })
    const stage = await mkdtemp(join(cache, 'dsh-pack-aliases-'))
    process.once('exit', () => rmSync(stage, { recursive: true, force: true }))
    await materializeWorkspaceAliases(join(appDir, 'node_modules'), desktopPackageAliases, stage)
    const exclusions = Object.keys(desktopPackageAliases).map(name => '!node_modules/' + name + '/**/*')
    // electron-builder has already normalized the YAML globs into FileSets.
    // Loose negative globs would create a second, exclusion-only app-root
    // matcher to which the builder implicitly adds **/*.
    const fileSets = config.files ?? [{ filter: ['**/*'] }]
    config.files = fileSets.map(set => set.from == null && set.to == null
      ? { ...set, filter: [...(set.filter ?? ['**/*']), ...exclusions] }
      : set)
    config.files.push({ from: stage, to: 'node_modules', filter: ['**/*'] })
    config.asarUnpack = [...(config.asarUnpack ?? []), relative(appDir, stage).split(sep).join('/') + '/**/*']
  })()
  prepared.set(config, preparing)
  await preparing
}
