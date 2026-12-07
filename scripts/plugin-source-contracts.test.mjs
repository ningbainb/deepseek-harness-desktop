import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// These packages export ./src/*. A consumer can import a single module without
// loading the plugin entry point and its Cordis or slot type augmentations.
const packages = fileURLToPath(new URL('../packages/', import.meta.url))

function missingDeclarationSources(root) {
  const maps = execFileSync('git', ['ls-files', '-z', '--',
    ':(glob)packages/*/lib/**/*.d.ts.map', ':(glob)packages/skins/*/lib/**/*.d.ts.map',
    ':(glob)packages/*/lib/**/*.d.mts.map',
  ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const missing = []
  for (const map of maps) {
    if (map.split('/').some(segment => ['fixtures', 'node_modules', 'vendor'].includes(segment))) continue
    const file = join(root, map)
    if (!existsSync(file)) continue
    const { sourceRoot = '', sources } = JSON.parse(readFileSync(file, 'utf8'))
    const sourceDirectory = join(root, map.slice(0, map.indexOf('/lib/')), 'src')
    for (const source of sources) {
      const target = resolve(dirname(file), sourceRoot, source)
      if (target.startsWith(sourceDirectory + sep) && !statSync(target, { throwIfNoEntry: false })?.isFile()) {
        missing.push(`${map} -> ${source}`)
      }
    }
  }
  return missing
}

test('tracked declaration maps point to existing package sources', () => {
  assert.deepEqual(missingDeclarationSources(resolve(packages, '..')), [])
})

test('the checked-in Desktop compat entry resolves its checked-in runtime chunks', async t => {
  const root = resolve(packages, '..')
  const packagePath = 'packages/dsh-desktop-compat'
  const lib = `${packagePath}/lib/`
  const tempRoot = realpathSync(tmpdir())
  const output = mkdtempSync(join(tempRoot, 'dsh-checked-in-runtime-'))
  assert.equal(dirname(output), tempRoot)
  const modules = join(output, 'node_modules')
  t.after(() => {
    rmSync(modules, { force: true })
    rmSync(output, { recursive: true, force: true })
  })
  // Keep this copy outside the workspace scans while preserving package resolution.
  copyFileSync(join(root, packagePath, 'package.json'), join(output, 'package.json'))
  symlinkSync(join(root, packagePath, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir')
  // Read the index so a local rebuild cannot hide partially committed output.
  const files = execFileSync('git', ['ls-files', '-z', '--', lib], { cwd: root, encoding: 'utf8' }).split('\0')
  for (const file of files.filter(file => file.endsWith('.js'))) {
    const target = join(output, 'lib', file.slice(lib.length))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, execFileSync('git', ['show', `:${file}`], { cwd: root }))
  }
  await import(pathToFileURL(join(output, 'lib', 'index.js')).href)
})

test('a missing package source is reported only for a tracked declaration map', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-declaration-map-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pkg = join(root, 'packages', 'example')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  mkdirSync(join(pkg, 'lib'), { recursive: true })
  const source = join(pkg, 'src', 'feature.ts')
  writeFileSync(source, 'export {}')
  writeFileSync(join(pkg, 'lib', 'feature.d.ts.map'), JSON.stringify({ sourceRoot: '../src', sources: ['feature.ts', '../vendor/external.ts'] }))
  writeFileSync(join(pkg, 'lib', 'untracked.d.ts.map'), JSON.stringify({ sources: ['../src/never-present.ts'] }))
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  execFileSync('git', ['add', 'packages/example/lib/feature.d.ts.map', 'packages/example/src/feature.ts'], { cwd: root })
  assert.deepEqual(missingDeclarationSources(root), [])
  rmSync(source)
  assert.deepEqual(missingDeclarationSources(root), ['packages/example/lib/feature.d.ts.map -> feature.ts'])
})

const cases = [
  ['dsh-git-graph/tsconfig.client.json', ['src/client/chips/BranchChip.tsx', 'src/css-modules.d.ts']],
  ['dsh-tool-describe-image/tsconfig.host.json', ['src/model-capability.ts']],
  ['dsh-value-mode/tsconfig.host.json', ['src/preset-registry.ts', 'src/preset-schema.ts', 'src/sync.ts']],
  ['dsh-local-search/tsconfig.host.json', ['src/host/embeddings.ts']],
  ['dsh-win-control/tsconfig.host.json', ['src/host/toolchain.ts']],
]
for (const [config, files] of cases) {
  test(`public source compiles on its own: ${config.split('/')[0]}/${files[0]}`, () => {
    const path = resolve(packages, config)
    const project = ts.readConfigFile(path, ts.sys.readFile)
    assert.equal(project.error, undefined)
    const { options, errors } = ts.parseJsonConfigFileContent(project.config, ts.sys, dirname(path), undefined, path)
    const program = ts.createProgram(files.map(file => resolve(dirname(path), file)), {
      ...options, composite: false, noEmit: true,
    })
    const diagnostics = [...errors, ...ts.getPreEmitDiagnostics(program)]
    assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getCanonicalFileName: file => file,
      getNewLine: () => '\n',
    }))
  })
}

test('preset consumers receive the SDK contracts needed by their published imports', () => {
  const consumers = [
    ['dsh-liangshen', ['@deepseek-ai/cordis']],
    ['dsh-value-mode', ['@deepseek-ai/cordis', '@deepseek-ai/dsh-agent-preset-registry', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-tools']],
  ]
  for (const [pkg, requirements] of consumers) {
    const manifest = JSON.parse(readFileSync(resolve(packages, pkg, 'package.json'), 'utf8'))
    for (const dependency of requirements) {
      assert.ok(manifest.dependencies?.[dependency] || manifest.peerDependencies?.[dependency],
        `${pkg} must declare ${dependency} for its published Host or source entry`)
    }
  }

  const config = resolve(packages, 'dsh-liangshen', 'tsconfig.build.json')
  const project = ts.getParsedCommandLineOfConfigFile(config, {}, ts.sys)
  assert.ok(project.fileNames.map(file => resolve(file)).includes(resolve(dirname(config), 'src/schema.ts')),
    'LiangShen must emit the existing lib/types/schema.d.ts entry')
})
