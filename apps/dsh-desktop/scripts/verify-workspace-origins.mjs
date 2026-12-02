// Run from the source checkout before Electron tests or Windows packaging.
// For one plugin: node apps/dsh-desktop/scripts/verify-workspace-origins.mjs --package @ningbainb/dsh-client-ui-aionui-panel
import { globSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'
import { resolvePackageRoot, resolveRuntimePackages } from '../src/profile.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const json = file => JSON.parse(readFileSync(file, 'utf8'))

export function verifyWorkspaceOrigins({ appDir = desktop, packages = [], runtimeRoots = anchor => resolveRuntimePackages(undefined, anchor) } = {}) {
  const appManifest = join(appDir, 'package.json')
  const { dependencies, optionalDependencies } = json(appManifest)
  const declarations = Object.entries({ ...dependencies, ...optionalDependencies })
    .filter(([, spec]) => spec.startsWith('workspace:'))
    .map(([name, spec]) => {
      const target = spec.slice('workspace:'.length)
      const separator = target.lastIndexOf('@')
      return { name, target: separator > 0 ? target.slice(0, separator) : name }
    })
  const targets = new Set(packages.length ? packages.map(request => {
    const decl = declarations.find(({ name, target }) => name === request || target === request)
    if (!decl) throw new Error('Not a declared Desktop workspace dependency: ' + request)
    return decl.target
  }) : declarations.map(decl => decl.target))
  const workspace = realpathSync(resolve(appDir, '../..'))
  const patterns = parse(readFileSync(join(workspace, 'pnpm-workspace.yaml'), 'utf8')).packages
  const expected = new Map()
  for (const file of globSync(patterns.map(pattern => pattern + '/package.json'), { cwd: workspace })) {
    const name = json(join(workspace, file)).name
    if (!targets.has(name)) continue
    const root = realpathSync(dirname(join(workspace, file)))
    const inside = relative(workspace, root)
    if (isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep)) throw new Error('Workspace source outside checkout: ' + root)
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
