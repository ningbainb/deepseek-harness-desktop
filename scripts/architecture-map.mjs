import { execFileSync } from 'node:child_process'
import { json } from 'node:stream/consumers'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { visitSourceImports } from './source-imports.mjs'
import { copyEntries } from './sync-shared.mjs'

// pnpm reports the active workspace, including projects with no dependencies.
const projects = await json(process.stdin)
if (!Array.isArray(projects) || !projects.length) throw new Error('Expected pnpm workspace list on stdin')
const repository = realpathSync(process.cwd())
const workspaces = projects.map(({ path }) => {
  const root = realpathSync(path)
  return {
    root,
    directory: relative(repository, root).split(sep).join('/') || '.',
    manifest: JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')),
  }
})
const sourceEntries = new Set(workspaces.flatMap(({ root, manifest }) => {
  if (manifest.scripts?.build || typeof manifest.main !== 'string') return []
  return [relative(repository, resolve(root, manifest.main)).split(sep).join('/')]
}))

// Include local packages before their first commit. Ignore generated and deleted files.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  .split('\0')
  .filter(file => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file))
  .filter(file => sourceEntries.has(file) || !/(^|\/)(?:vendor|dist|lib|node_modules|fixtures)\//.test(file))
  .filter(file => existsSync(file))
  .sort()
const sourceFiles = new Set(files)
const workspaceRoots = new Map(workspaces.map(({ root, manifest }) => [manifest.name, root]))
const workspaceNamesByRoot = new Map(workspaces.map(({ root, manifest }) => [root, manifest.name]))
const packages = workspaces.map(({ root, directory, manifest }) => {
  const dependencies = []
  for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const [name, specifier] of Object.entries(manifest[kind] ?? {})) {
      const reference = specifier.startsWith('workspace:') ? specifier.slice('workspace:'.length) : ''
      const alias = /^((?:@[^/@]+\/)?[^/@]+)@.+$/u.exec(reference)?.[1]
      const target = reference.startsWith('.') ? workspaceNamesByRoot.get(resolve(root, reference)) : alias ?? name
      if (workspaceRoots.has(target)) {
        dependencies.push({ name, kind, specifier, ...(name === target ? {} : { target }) })
      }
    }
  }
  return { directory, name: manifest.name, dependencies }
})
const aliasesByDirectory = new Map(packages.map(({ directory, dependencies }) => [
  directory, new Map(dependencies.filter(edge => edge.target).map(edge => [edge.name, edge.target])),
]))

function packageAliasesFor(file) {
  for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
    const aliases = aliasesByDirectory.get(file.slice(0, end))
    if (aliases) return aliases
  }
  return aliasesByDirectory.get('.')
}
const edgeKinds = { 'static-import': 'static', 'static-export': 'static', 'dynamic-import': 'dynamic', require: 'require' }
const localImports = []
const workspaceArtifactImports = []
const bodies = new Map()
const options = { allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler }
const moduleCache = ts.createModuleResolutionCache(repository, ts.sys.useCaseSensitiveFileNames ? s => s : s => s.toLowerCase(), options)

function workspaceArtifactTarget(packageName, importName, resolvedModule) {
  const workspaceRoot = workspaceRoots.get(packageName)
  const physicalFile = realpathSync(resolvedModule.resolvedFileName)
  const subpath = relative(workspaceRoot, physicalFile).split(sep).join('/')
  if (!/^(?:lib|dist)\//u.test(subpath) || subpath.split('/').includes('node_modules')) return

  // Check the installed package itself too: a registry copy can symlink an
  // individual export into the workspace without being a workspace link.
  const lookupPath = resolvedModule.originalPath ?? resolvedModule.resolvedFileName
  const marker = '/node_modules/' + importName + '/'
  const start = lookupPath.lastIndexOf(marker)
  if (start >= 0) {
    const installedRoot = lookupPath.slice(0, start + marker.length - 1)
    if (relative(workspaceRoot, realpathSync(installedRoot)) !== '') return
  } else {
    // A package self-reference can resolve without going through node_modules.
    const lookupSubpath = relative(workspaceRoot, lookupPath).split(sep).join('/')
    if (!/^(?:lib|dist)\//u.test(lookupSubpath)) return
  }
  return relative(repository, physicalFile).split(sep).join('/')
}

for (const file of files) {
  const aliases = packageAliasesFor(file)
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  visitSourceImports(source, (_node, specifier, kind, typeOnly) => {
    const importName = specifier.startsWith('.') ? undefined : specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/')
    const packageName = aliases?.get(importName) ?? importName
    if (packageName !== undefined && !workspaceRoots.has(packageName)) return
    // The containing file's installed link determines whether a package reference
    // reaches workspace source. Registry copies resolve outside the source set.
    const result = ts.resolveModuleName(specifier, resolve(repository, file), options, ts.sys, moduleCache)
    if (!result.resolvedModule) return
    const target = relative(repository, result.resolvedModule.resolvedFileName).split(sep).join('/')
    const edgeKind = typeOnly ? 'type' : edgeKinds[kind]
    if (sourceFiles.has(target)) {
      localImports.push({ file, target, kind: edgeKind })
    } else if (packageName !== undefined) {
      const artifact = workspaceArtifactTarget(packageName, importName, result.resolvedModule)
      if (artifact) workspaceArtifactImports.push({ file, specifier, packageName, target: artifact, kind: edgeKind })
    }
  })
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body) continue
    const body = statement.body.getText(source).replaceAll('\r\n', '\n')
    if (body.length < 120) continue
    const name = statement.name.text
    const key = name + '\n' + body
    if (!bodies.has(key)) bodies.set(key, { name, files: [] })
    bodies.get(key).files.push(file)
  }
}

function assertAcyclic(edges, label) {
  const finished = new Set()
  const active = new Set()
  function check(node) {
    if (finished.has(node)) return
    if (active.has(node)) {
      const path = [...active]
      throw new Error(label + ': ' + path.slice(path.indexOf(node)).concat(node).join(' -> '))
    }
    active.add(node)
    for (const dependency of edges.get(node)) check(dependency)
    active.delete(node)
    finished.add(node)
  }
  for (const node of edges.keys()) check(node)
}

// Follow resolved runtime imports, including lazy loads, across intermediate files.
// Each layer traverses a module once. Parent links explain the shortest violating path.
function checkPluginLayers() {
  const hostEntries = new Set(workspaces.filter(({ directory, manifest }) =>
    directory.startsWith('packages/') && manifest.dsh?.bundle,
  ).map(({ directory }) => directory + '/src/index.ts'))
  const layers = new Map()
  const runtimeImports = new Map(files.map(file => [file, []]))
  for (const file of files) {
    const layer = /^packages\/(?:skins\/)?[^/]+\/src\/(host|client|core)\//u.exec(file)?.[1]
    if (layer || hostEntries.has(file)) layers.set(file, layer ?? 'host')
  }
  for (const { file, target, kind } of localImports) {
    if (kind !== 'type') runtimeImports.get(file).push(target)
  }
  for (const origin of ['core', 'host', 'client']) {
    const queue = [...layers.keys()].filter(file => layers.get(file) === origin)
    const parents = new Map(queue.map(file => [file, undefined]))
    for (let index = 0; index < queue.length; index++) {
      const file = queue[index]
      for (const target of runtimeImports.get(file)) {
        if (parents.has(target)) continue
        parents.set(target, file)
        const destination = layers.get(target)
        if (destination && destination !== origin && destination !== 'core') {
          const chain = [target]
          for (let step = file; step !== undefined; step = parents.get(step)) chain.push(step)
          throw new Error('Plugin runtime layer violation (' + origin + ' -> ' + destination + '): ' + chain.reverse().join(' -> '))
        }
        queue.push(target)
      }
    }
  }
}

const duplicateFunctions = [...bodies.values()].filter(group => group.files.length > 1)
if (process.argv.includes('--check')) {
  const packageImports = new Map(packages.map(({ name, dependencies }) => [
    name,
    dependencies.filter(({ kind, specifier }) => (kind === 'dependencies' || kind === 'optionalDependencies')
      && specifier.startsWith('workspace:')).map(edge => edge.target ?? edge.name),
  ]))
  assertAcyclic(packageImports, 'Workspace package dependency cycle')
  // Plugin source contracts also obey the direction of module dependencies.
  // Dynamic imports and require remain visible in the report as separate edge kinds.
  const pluginSource = /^packages\/(?:skins\/)?[^/]+\/src\//u
  const imports = new Map(files.map(file => [file, []]))
  for (const { file, target, kind } of localImports) {
    if (kind === 'static' || (kind === 'type' && pluginSource.test(file) && pluginSource.test(target))) {
      imports.get(file).push(target)
    }
  }
  assertAcyclic(imports, 'Source dependency cycle')
  checkPluginLayers()
  console.log(`Checked workspace package cycles, plugin runtime layers, static imports and plugin type dependencies across ${files.length} source files.`)
} else {
  const root = process.cwd()
  const mirrorOwners = new Map(copyEntries(root).map(({ target, sourceRel }) => [
    relative(root, target).split(sep).join('/'), sourceRel,
  ]))
  const independentDuplicateFunctions = []
  const mirroredDuplicateFunctions = []
  for (const { name, files } of duplicateFunctions) {
    const independent = []
    const mirrors = new Map()
    for (const file of files) {
      const source = mirrorOwners.get(file)
      // Membership in this group proves the owner has the same name and body.
      if (source && files.includes(source)) {
        if (!mirrors.has(source)) mirrors.set(source, [])
        mirrors.get(source).push(file)
      } else {
        independent.push(file)
      }
    }
    for (const [source, copies] of mirrors) mirroredDuplicateFunctions.push({ name, source, files: copies })
    if (independent.length > 1) independentDuplicateFunctions.push({ name, files: independent })
  }
  process.stdout.write(JSON.stringify({
    packages, files, localImports, workspaceArtifactImports, duplicateFunctions, independentDuplicateFunctions, mirroredDuplicateFunctions,
  }, null, 2) + '\n')
}
