import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url))

/** Use the same pnpm CLI for discovery, candidate setup and repository scripts. */
export function pnpmInvocation(args) {
  const npmExecPath = process.env.npm_execpath
  if (typeof npmExecPath === 'string' && /(?:^|[\\/])pnpm(?:\.cjs|\.mjs|\.js)$/iu.test(npmExecPath)) {
    return [process.execPath, [npmExecPath, ...args]]
  }
  if (process.platform !== 'win32') return ['pnpm', args]
  const { packageManager } = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'))
  const version = /^pnpm@(\d+\.\d+\.\d+)$/u.exec(String(packageManager ?? ''))?.[1]
  if (version) {
    const cli = join(repositoryRoot, 'node_modules', '.pnpm', `pnpm@${version}`, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')
    if (existsSync(cli)) return [process.execPath, [cli, ...args]]
  }
  // CI may install the requested pnpm directly on PATH rather than under .pnpm.
  for (const entry of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const directory = entry.replace(/^"(.*)"$/u, '$1')
    const executable = join(directory, 'pnpm.exe')
    if (existsSync(executable)) return [executable, args]
    const cli = [
      join(directory, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
      join(directory, '..', 'pnpm', 'bin', 'pnpm.cjs'),
    ].find(existsSync)
    if (cli) return [process.execPath, [cli, ...args]]
  }
  throw new Error('pnpm CLI is unavailable; run with the repository pnpm version')
}

export function listPnpmWorkspaceProjects(root) {
  const [command, args] = pnpmInvocation(['-r', 'list', '--depth', '-1', '--json'])
  let json
  try {
    json = execFileSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true })
  } catch (cause) {
    const diagnostic = [cause.stderr, cause.stdout].filter(Boolean).join('\n').trim()
    throw new Error('Could not list pnpm projects in ' + root + (diagnostic ? ': ' + diagnostic.slice(-2000) : ''), { cause })
  }
  return readPnpmWorkspaceProjects(root, JSON.parse(json))
}

/** Preserve declared sections and mark the effective pnpm runtime dependencies. */
export function* packageDependencyDeclarations(manifest) {
  const optional = manifest.optionalDependencies ?? {}
  for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const [name, specifier] of Object.entries(manifest[kind] ?? {})) {
      const shadowed = kind === 'dependencies' && Object.hasOwn(optional, name)
      const runtime = kind === 'optionalDependencies' || (kind === 'dependencies' && !shadowed)
      yield { name, specifier, kind, runtime, shadowed }
    }
  }
}

/** Resolve explicit links to pnpm-selected projects, independent of node_modules. */
export function createWorkspaceDependencyResolver(projects) {
  const namesByRoot = new Map(projects.map(({ root, manifest }) => [root, manifest.name]))
  const names = new Set(namesByRoot.values())
  return ({ name, specifier, shadowed }, root) => {
    const workspace = specifier.startsWith('workspace:')
    const link = specifier.startsWith('link:')
    if (!workspace && !link) return undefined
    const reference = specifier.slice(specifier.indexOf(':') + 1)
    let target
    if (link || reference.startsWith('.')) {
      try {
        target = namesByRoot.get(realpathSync.native(resolve(root, reference)))
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      }
    } else {
      const candidate = /^((?:@[^/@]+\/)?[^/@]+)@.+$/u.exec(reference)?.[1] ?? name
      if (names.has(candidate)) target = candidate
    }
    if (workspace && !target && !shadowed) {
      throw new Error(`Workspace dependency ${name} (${specifier}) in ${root} references a package outside the pnpm project list`)
    }
    return target
  }
}

/** Load manifests for the projects selected by pnpm's recursive workspace list. */
export function readPnpmWorkspaceProjects(repository, projects) {
  if (!Array.isArray(projects) || !projects.length) throw new Error('Expected a pnpm workspace project list')
  const checkout = realpathSync.native(repository)
  return projects.map(({ path }) => {
    const root = realpathSync.native(path)
    const directory = relative(checkout, root)
    if (isAbsolute(directory) || directory === '..' || directory.startsWith('..' + sep)) {
      throw new Error(`pnpm project is outside the repository: ${root}`)
    }
    return {
      root,
      directory: directory.split(sep).join('/') || '.',
      manifest: JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')),
    }
  })
}
