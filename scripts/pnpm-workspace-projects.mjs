import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** Load manifests for the projects selected by pnpm's recursive workspace list. */
export function readPnpmWorkspaceProjects(repository, projects) {
  if (!Array.isArray(projects) || !projects.length) throw new Error('Expected a pnpm workspace project list')
  const repositoryRoot = realpathSync(repository)
  return projects.map(({ path }) => {
    const root = realpathSync(path)
    const directory = relative(repositoryRoot, root)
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
