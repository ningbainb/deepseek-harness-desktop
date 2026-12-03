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

export function workspaceDependencyTarget(name, specifier, root, namesByRoot) {
  if (!specifier.startsWith('workspace:')) return name
  const reference = specifier.slice('workspace:'.length)
  if (reference.startsWith('.')) return namesByRoot.get(resolve(root, reference))
  return /^((?:@[^/@]+\/)?[^/@]+)@.+$/u.exec(reference)?.[1] ?? name
}

/** Load manifests for the projects selected by pnpm's recursive workspace list. */
export function readPnpmWorkspaceProjects(repository, projects) {
  if (!Array.isArray(projects) || !projects.length) throw new Error('Expected a pnpm workspace project list')
  const checkout = realpathSync(repository)
  return projects.map(({ path }) => {
    const root = realpathSync(path)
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
