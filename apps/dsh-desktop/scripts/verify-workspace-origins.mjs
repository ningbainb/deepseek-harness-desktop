// Run from the source checkout before Electron tests or Windows packaging.
// For one plugin: node apps/dsh-desktop/scripts/verify-workspace-origins.mjs --package @ningbainb/dsh-client-ui-aionui-panel
import { realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { listPnpmWorkspaceProjects, workspaceDependencyTarget } from '../../../scripts/pnpm-workspace-projects.mjs'
import { resolvePackageRoot, resolveRuntimePackages } from '../src/profile.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))

export function verifyWorkspaceOrigins({ appDir = desktop, packages = [], runtimeRoots = anchor => resolveRuntimePackages(undefined, anchor) } = {}) {
  const appManifest = join(appDir, 'package.json')
  const appRoot = realpathSync(appDir)
  const workspace = realpathSync(resolve(appRoot, '../..'))
  const projects = listPnpmWorkspaceProjects(workspace)
  const desktopProject = projects.find(project => relative(project.root, appRoot) === '')
  if (!desktopProject) throw new Error('Desktop is not in the pnpm workspace: ' + appRoot)
  const { dependencies, optionalDependencies } = desktopProject.manifest
  const namesByRoot = new Map(projects.map(({ root, manifest }) => [root, manifest.name]))
  const declarations = Object.entries({ ...dependencies, ...optionalDependencies })
    .filter(([, spec]) => spec.startsWith('workspace:'))
    .map(([name, spec]) => {
      const target = workspaceDependencyTarget(name, spec, appRoot, namesByRoot)
      if (!target) throw new Error(`Workspace dependency ${name} references a directory outside the pnpm project list: ${spec}`)
      return { name, target }
    })
  const targets = new Set(packages.length ? packages.map(request => {
    const decl = declarations.find(({ name, target }) => name === request || target === request)
    if (!decl) throw new Error('Not a declared Desktop workspace dependency: ' + request)
    return decl.target
  }) : declarations.map(decl => decl.target))
  const expected = new Map()
  for (const { root, manifest: { name } } of projects) {
    if (!targets.has(name)) continue
    if (expected.has(name)) throw new Error('Duplicate workspace package: ' + name)
    expected.set(name, root)
  }
  // Resolve the complete production graph even when checking one plugin. The
  // aggregate changes lookup precedence and can choose a different root than
  // a direct require.resolve from the Desktop application.
  const resolved = runtimeRoots(appManifest)
  const failures = []
  const verify = (label, actual, want) => {
    const physical = actual && realpathSync(actual)
    if (!physical || relative(want, physical) !== '') failures.push(`${label}\n  expected ${want}\n  resolved ${physical ?? '(missing)'}`)
  }
  for (const target of targets) {
    const want = expected.get(target)
    if (!want) throw new Error('No source workspace package named ' + target + ' in ' + workspace)
    verify(target + ' (runtime)', resolved.get(target), want)
    for (const declaration of declarations.filter(item => item.target === target)) {
      verify(declaration.name + ' (Desktop dependency)', resolvePackageRoot(declaration.name, [appManifest]), want)
    }
  }
  if (failures.length) throw new Error('Desktop workspace dependencies must resolve to this checkout:\n' + failures.join('\n'))
  return targets.size
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { package: { type: 'string', multiple: true } } })
  try {
    const count = verifyWorkspaceOrigins({ packages: values.package })
    console.log(`Verified source directories for ${count} Desktop workspace packages.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
