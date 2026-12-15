import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import YAML from 'yaml'
import sharp from 'sharp'

import afterPack from '../scripts/after-pack.cjs'

const {
  classifyPrunableFile,
  packageSupportsPlatform,
  prunePackagedRuntime,
  restoreRequiredNativeBindings,
  restoreRequiredPackagedPeers,
  restoreWindowsAstPayload,
  verifyWindowsAstPayload,
  verifyWindowsOfficePayload,
} = afterPack

const execFileAsync = promisify(execFile)

test('Windows AST packaging recovers the nbfast native runtime and all eight pinned grammar packages', {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
}, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-ast-closure-'))
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 5 }))
  const root = join(temporary, 'node_modules')
  const nbfastRoot = join(root, '@ningbainb', 'nbfast')
  await mkdir(nbfastRoot, { recursive: true })
  await writeFile(join(nbfastRoot, 'package.json'), JSON.stringify({ name: '@ningbainb/nbfast' }))
  assert.deepEqual(await restoreWindowsAstPayload(root, { platform: 'linux', arch: 'x64' }), [])
  await assert.rejects(verifyWindowsAstPayload(root), /@ast-grep\/napi/u)
  const restored = await restoreWindowsAstPayload(root)
  assert.equal(restored.length, 11)
  // The Windows loader holds the native parser files open until process exit.
  const verifier = fileURLToPath(new URL('../scripts/after-pack.cjs', import.meta.url))
  const { stdout } = await execFileAsync(process.execPath, ['-e', `
    require(process.argv[1]).verifyWindowsAstPayload(process.argv[2])
      .then(packages => console.log(packages.length))
      .catch(error => { console.error(error); process.exitCode = 1 })
  `, verifier, root], { windowsHide: true, timeout: 15_000 })
  assert.equal(stdout.trim(), '11')
  assert.deepEqual(await restoreWindowsAstPayload(root), [])
  await assert.rejects(access(join(root, '@ast-grep', 'lang-c', 'src', 'parser.c')), { code: 'ENOENT' })
  await assert.rejects(access(join(root, '@ast-grep', 'lang-c', 'prebuilds', 'prebuild-Linux-X64', 'parser.so')), { code: 'ENOENT' })
})

test('Windows prunes only reviewed grammar build inputs with an installed Windows parser', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ast-grammar-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const checked = join(root, '@ast-grep', 'lang-c')
  const incomplete = join(root, '@ast-grep', 'lang-go')
  const updated = join(root, '@ast-grep', 'lang-java')
  const files = ['src/parser.c', 'src/scanner.c', 'src/grammar.json', 'src/node-types.json',
    'LICENSE', 'index.js', 'parser.so', 'prebuilds/prebuild-Linux-X64/parser.so',
    'prebuilds/prebuild-Windows-X64/parser.so', 'prebuilds/prebuild-macOS-ARM64/NOTICE']
  for (const [directory, name, version] of [[checked, 'lang-c', '0.0.6'], [incomplete, 'lang-go', '0.0.6'], [updated, 'lang-java', '9.9.9']]) {
    for (const file of files) {
      if (directory === incomplete && file === 'prebuilds/prebuild-Windows-X64/parser.so') continue
      await mkdir(dirname(join(directory, file)), { recursive: true })
      await writeFile(join(directory, file), file)
    }
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@ast-grep/' + name, version }))
  }
  const report = await prunePackagedRuntime(root, { platform: 'win32', arch: 'x64' })
  assert.equal(report.removedFiles, 2)
  assert.equal(report.removedBytes, Buffer.byteLength('src/parser.cprebuilds/prebuild-Linux-X64/parser.so'))
  for (const file of files) {
    if (['src/parser.c', 'prebuilds/prebuild-Linux-X64/parser.so'].includes(file)) {
      await assert.rejects(access(join(checked, file)), { code: 'ENOENT' })
    } else await access(join(checked, file))
  }
  for (const directory of [incomplete, updated]) {
    await access(join(directory, 'src/parser.c'))
    await access(join(directory, 'prebuilds/prebuild-Linux-X64/parser.so'))
  }
  assert.equal((await prunePackagedRuntime(root)).removedFiles, 0)
})

test('release package constraints retain only the target operating system and architecture', () => {
  const target = { platform: 'win32', arch: 'x64' }
  assert.equal(packageSupportsPlatform({}, target), true)
  assert.equal(packageSupportsPlatform({ os: ['win32'], cpu: ['x64'] }, target), true)
  assert.equal(packageSupportsPlatform({ os: ['linux'], cpu: ['x64'] }, target), false)
  assert.equal(packageSupportsPlatform({ os: ['win32'], cpu: ['arm64'] }, target), false)
  assert.equal(packageSupportsPlatform({ os: ['!win32'] }, target), false)
  assert.equal(packageSupportsPlatform({ os: ['win32', '!darwin'] }, target), true)
})

test('release pruner classifies only non-runtime package files', () => {
  assert.equal(classifyPrunableFile('openai/src/client.ts'), 'published-source')
  assert.equal(classifyPrunableFile('@mistralai/mistralai/packages/example.ts'), 'published-source')
  assert.equal(classifyPrunableFile('zod/v4/index.d.cts'), 'type-declaration')
  assert.equal(classifyPrunableFile('sdk/examples/client/demo.js'), 'development-material')
  assert.equal(classifyPrunableFile('cytoscape-fcose/demo/constraints.gif'), 'development-material')
  assert.equal(classifyPrunableFile('rxjs/README.md'), 'package-documentation')
  assert.equal(classifyPrunableFile('rxjs/src/internal/Subscriber.ts'), 'published-source')
  assert.equal(classifyPrunableFile('rxjs/dist/cjs/internal/Subscriber.js'), undefined)
  assert.equal(classifyPrunableFile('rxjs/src/internal/Subscriber.ts', { platform: 'linux', arch: 'x64' }), undefined)
  assert.equal(classifyPrunableFile('@tencent-connect/qqbot-nodejs/src/client.ts'), 'published-source')
  assert.equal(classifyPrunableFile('@deepseek-ai/dsh-client-ui-conversation/src/client/index.tsx'), undefined)
  assert.equal(classifyPrunableFile('openai/README.zh.md'), 'package-documentation')
  assert.equal(classifyPrunableFile('@linxin666/example/README.i18n.yaml'), 'package-documentation')
  assert.equal(classifyPrunableFile('undici/CHANGELOG.md'), 'package-documentation')
  assert.equal(classifyPrunableFile('undici/LICENSE'), undefined)
  assert.equal(classifyPrunableFile('undici/NOTICE.txt'), undefined)
  assert.equal(classifyPrunableFile('undici/history.js'), undefined)
  assert.equal(classifyPrunableFile('undici/changes.js'), undefined)
  assert.equal(classifyPrunableFile('node-pty/prebuilds/win32-arm64/pty.node'), 'foreign-native-binary')
  assert.equal(classifyPrunableFile('node-pty/prebuilds/win32-x64/pty.node'), undefined)
  assert.equal(
    classifyPrunableFile('dsh-better-sidebar/node_modules/node-pty/prebuilds/win32-arm64/pty.node'),
    'foreign-native-binary',
  )
  assert.equal(
    classifyPrunableFile('dsh-better-sidebar/node_modules/node-pty/prebuilds/win32-x64/pty.node'),
    undefined,
  )
  assert.equal(classifyPrunableFile('pnpm/artifacts/exe/dist/pnpm.mjs'), 'duplicate-runtime-artifact')
  assert.equal(
    classifyPrunableFile('pnpm/dist/vendor/fastlist-0.3.0-x86.exe'),
    'foreign-native-binary',
  )
  assert.equal(classifyPrunableFile('pnpm/dist/pnpm.mjs'), undefined)
  assert.equal(classifyPrunableFile('@deepseek-ai/dsh/lib/index.js'), undefined)
  assert.equal(classifyPrunableFile('pnpm/bin/pnpm.mjs'), undefined)
  assert.equal(
    classifyPrunableFile('@ningbainb/dsh-client-ui-task-board/docs/e2e/demo.png'),
    'first-party-source',
  )
  assert.equal(
    classifyPrunableFile('@linxin666/dsh-client-ui-skin-dragon-heir/src/client/art.ts'),
    'first-party-source',
  )
  assert.equal(
    classifyPrunableFile('@linxin666/dsh-client-ui-skin-dragon-heir/artwork/original.png'),
    'first-party-source',
  )
  assert.equal(
    classifyPrunableFile('@linxin666/dsh-client-ui-skin-dragon-heir/preview/light.png'),
    undefined,
  )
  assert.equal(
    classifyPrunableFile('@ningbainb/dsh-client-ui-task-board/lib/client.js.map'),
    'source-map',
  )
  assert.equal(
    classifyPrunableFile('@ningbainb/dsh-client-ui-task-board/lib/client.js'),
    undefined,
  )
  assert.equal(
    classifyPrunableFile('@ningbainb/dsh-desktop-pipe-webserver/lib/index.mjs'),
    undefined,
  )
})

test('release pruner removes classified files and preserves runtime entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-prune-'))
  try {
    const fixtures = new Map([
      ['openai/src/client.ts', 'source'],
      ['openai/index.js', 'runtime'],
      ['zod/index.d.cts', 'types'],
      ['rxjs/README.md', 'documentation'],
      ['rxjs/LICENSE', 'license'],
      ['node-pty/prebuilds/win32-arm64/pty.node', 'arm64'],
      ['node-pty/prebuilds/win32-x64/pty.node', 'x64'],
      ['dsh-better-sidebar/node_modules/node-pty/prebuilds/win32-arm64/pty.node', 'nested-arm64'],
      ['dsh-better-sidebar/node_modules/node-pty/prebuilds/win32-x64/pty.node', 'nested-x64'],
      ['@ningbainb/dsh-client-ui-task-board/docs/e2e/demo.png', 'docs'],
      ['@ningbainb/dsh-client-ui-task-board/lib/client.js', 'runtime'],
      ['@linxin666/dsh-client-ui-skin-dragon-heir/preview/light.png', 'preview'],
      ['@linxin666/dsh-client-ui-skin-dragon-heir/src/client/art.ts', 'source'],
    ])
    for (const [path, content] of fixtures) {
      const absolute = join(root, ...path.split('/'))
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, content)
    }

    const report = await prunePackagedRuntime(root)
    assert.equal(report.removedFiles, 7)
    assert.equal(await readFile(join(root, 'openai', 'index.js'), 'utf8'), 'runtime')
    assert.equal(await readFile(join(root, 'rxjs', 'LICENSE'), 'utf8'), 'license')
    assert.equal(
      await readFile(join(root, 'node-pty', 'prebuilds', 'win32-x64', 'pty.node'), 'utf8'),
      'x64',
    )
    assert.equal(
      await readFile(
        join(root, 'dsh-better-sidebar', 'node_modules', 'node-pty', 'prebuilds', 'win32-x64', 'pty.node'),
        'utf8',
      ),
      'nested-x64',
    )
    assert.equal(
      await readFile(join(root, '@ningbainb', 'dsh-client-ui-task-board', 'lib', 'client.js'), 'utf8'),
      'runtime',
    )
    assert.equal(
      await readFile(join(root, '@linxin666', 'dsh-client-ui-skin-dragon-heir', 'preview', 'light.png'), 'utf8'),
      'preview',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Windows retains the sidebar icon families, license and unrelated consumers', async t => {
  for (const [scenario, otherManifest, iconVersion, platform, prune, sidebarSource = 'import { SiGit } from "react-icons/si"'] of [
    ['reviewed sidebar', undefined, '5.7.0', 'win32', true],
    ['additional consumer', { peerDependencies: { 'react-icons': '^5.0.0' } }, '5.7.0', 'win32', false],
    ['future icon version', undefined, '5.8.0', 'win32', false],
    ['new sidebar import', undefined, '5.7.0', 'win32', false, 'import { GiDice } from "react-icons/gi"'],
    ['dynamic sidebar import', undefined, '5.7.0', 'win32', false, 'import(`react-icons/${family}`)'],
    ['other target', undefined, '5.7.0', 'linux', false],
  ]) await t.test(scenario, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sidebar-icons-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const exports = Object.fromEntries(['si', 'vsc', 'gi'].map(family => [
      `./${family}`, { require: `./${family}/index.js`, import: `./${family}/index.mjs` },
    ]))
    const files = {
      'dsh-better-sidebar/package.json': JSON.stringify({ name: 'dsh-better-sidebar', version: '0.24.1', dependencies: { 'react-icons': '5.7.0' } }),
      'dsh-better-sidebar/lib/client.js': sidebarSource,
      'react-icons/package.json': JSON.stringify({ name: 'react-icons', version: iconVersion, exports }),
      'react-icons/LICENSE': 'license',
      'react-icons/index.js': 'base exports',
      'react-icons/lib/index.js': 'core',
      'react-icons/si/index.js': 'simple-icons CJS',
      'react-icons/si/index.mjs': 'simple-icons ESM',
      'react-icons/vsc/index.js': 'codicons CJS',
      'react-icons/vsc/index.mjs': 'codicons ESM',
      'react-icons/gi/index.js': 'unused game icons CJS',
      'react-icons/gi/index.mjs': 'unused game icons ESM',
      'react-icons/gi/package.json': '{}',
    }
    if (otherManifest) files['@fixture/other-plugin/package.json'] = JSON.stringify({ name: '@fixture/other-plugin', ...otherManifest })
    for (const [name, content] of Object.entries(files)) {
      const path = join(root, name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content)
    }
    const report = await prunePackagedRuntime(root, { platform, arch: 'x64' })
    if (prune) assert.equal(report.categories['unused-sidebar-icon-family'], 3)
    for (const [name, content] of Object.entries(files)) {
      if (prune && name.startsWith('react-icons/gi/')) await assert.rejects(access(join(root, name)), { code: 'ENOENT' })
      else assert.equal(await readFile(join(root, name), 'utf8'), content)
    }
  })
})

test('release pruner removes complete foreign-platform optional packages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-platform-prune-'))
  try {
    const packages = new Map([
      ['native-linux-x64', { os: ['linux'], cpu: ['x64'] }],
      ['native-win-arm64', { os: ['win32'], cpu: ['arm64'] }],
      ['native-win-x64', { os: ['win32'], cpu: ['x64'] }],
      ['portable-runtime', {}],
    ])
    for (const [name, constraints] of packages) {
      const packageRoot = join(root, name)
      await mkdir(packageRoot, { recursive: true })
      await writeFile(join(packageRoot, 'package.json'), `${JSON.stringify({ name, ...constraints })}\n`)
      await writeFile(join(packageRoot, 'runtime.bin'), name)
    }

    const report = await prunePackagedRuntime(root, { platform: 'win32', arch: 'x64' })

    assert.equal(report.categories['foreign-platform-package'], 4)
    await assert.rejects(readFile(join(root, 'native-linux-x64', 'package.json')), { code: 'ENOENT' })
    await assert.rejects(readFile(join(root, 'native-win-arm64', 'package.json')), { code: 'ENOENT' })
    assert.equal(
      JSON.parse(await readFile(join(root, 'native-win-x64', 'package.json'), 'utf8')).name,
      'native-win-x64',
    )
    assert.equal(
      JSON.parse(await readFile(join(root, 'portable-runtime', 'package.json'), 'utf8')).name,
      'portable-runtime',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Windows pruning removes Office WASM only after validating the bundled native engine', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'dsh-office-engine-prune-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'node_modules')
  const scope = join(root, '@deepseek-ai')
  const native = join(scope, 'libreoffice-kit-win32-x64')
  const wasm = join(scope, 'libreoffice-kit-wasm')
  const executable = 'bin/dsoffice.exe'
  const bytes = 'native engine fixture'
  const digest = createHash('sha256').update(bytes).digest('hex')
  for (const [id, metadata] of [
    ['dsh', {}], ['dsh-office-kit', {}],
    ['libreoffice-kit', { optionalDependencies: {
      '@deepseek-ai/libreoffice-kit-win32-x64': '0.2.3', '@deepseek-ai/libreoffice-kit-wasm': '0.2.3',
    } }],
    ['libreoffice-kit-win32-x64', { os: ['win32'], cpu: ['x64'] }],
    ['libreoffice-kit-wasm', {}],
  ]) {
    const directory = join(scope, id)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${id}`, version: '0.2.3', ...metadata }))
  }
  await mkdir(join(native, 'bin'))
  await mkdir(join(native, 'program', 'program'), { recursive: true })
  await writeFile(join(native, 'program/program/bootstrap.ini'), 'runtime')
  await writeFile(join(native, 'prebuilds.json'), JSON.stringify({ schemaVersion: 1, version: '0.2.3', platform: 'win32-x64', status: 'built',
    engine: { kind: 'native', executable, programDirectory: 'program/program' }, files: { [executable]: digest },
  }))
  await writeFile(join(wasm, 'engine.wasm'), 'wasm fallback fixture')
  await writeFile(join(wasm, 'prebuilds.json'), '{}')
  await writeFile(join(native, executable), 'corrupt native engine')
  await assert.rejects(prunePackagedRuntime(root), /Windows Office native executable integrity/u)
  assert.equal(await readFile(join(wasm, 'engine.wasm'), 'utf8'), 'wasm fallback fixture')

  await writeFile(join(native, executable), bytes)
  const report = await prunePackagedRuntime(root)
  assert.equal(report.categories['duplicate-office-engine'], 3)
  await assert.rejects(access(wasm), { code: 'ENOENT' })
  assert.equal(await readFile(join(native, executable), 'utf8'), bytes)
})

test('Windows Office verifies independent kit and engine pins even when the SDK ships no WASM fallback', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'dsh-office-version-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'node_modules')
  const scope = join(root, '@deepseek-ai')
  const kit = '@deepseek-ai/libreoffice-kit'
  const native = 'libreoffice-kit-win32-x64'
  const engine = join(scope, native)
  const executable = 'bin/dsoffice.exe'
  const bytes = 'native engine'
  const manifest = async (name, version, fields = {}) => {
    const dir = join(scope, name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/' + name, version, ...fields }))
  }
  const pinNative = version => manifest('libreoffice-kit', '0.2.5', {
    optionalDependencies: { ['@deepseek-ai/' + native]: version },
  })
  await manifest('dsh', '0.3.0-rc.1')
  await manifest('dsh-office-kit', '0.3.0-rc.1', { dependencies: { [kit]: '0.2.5' } })
  await pinNative('0.2.4')
  await manifest(native, '0.2.4', { os: ['win32'], cpu: ['x64'] })
  await mkdir(join(engine, 'bin'))
  await mkdir(join(engine, 'program/program'), { recursive: true })
  await writeFile(join(engine, 'program/program/bootstrap.ini'), 'fixture')
  await writeFile(join(engine, executable), bytes)
  await writeFile(join(engine, 'prebuilds.json'), JSON.stringify({
    schemaVersion: 1, platform: 'win32-x64', version: '0.2.4', status: 'built',
    engine: { kind: 'native', executable, programDirectory: 'program/program' },
    files: { [executable]: createHash('sha256').update(bytes).digest('hex') },
  }))
  await verifyWindowsOfficePayload(root)
  await pinNative('0.2.5')
  await assert.rejects(verifyWindowsOfficePayload(root), /Invalid Windows Office native engine manifest/u)
  await pinNative('0.2.4')
  await manifest('dsh-office-kit', '0.3.0-rc.1', { dependencies: { [kit]: '0.2.4' } })
  await assert.rejects(verifyWindowsOfficePayload(root), /Invalid Windows Office native engine manifest/u)
})

test('portable Office engine remains packaged for macOS and Linux', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-office-engine-portable-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const wasm = join(root, '@deepseek-ai/libreoffice-kit-wasm')
  await mkdir(wasm, { recursive: true })
  await writeFile(join(wasm, 'package.json'), '{"name":"@deepseek-ai/libreoffice-kit-wasm"}')
  await writeFile(join(wasm, 'engine.wasm'), 'portable')
  for (const target of [{ platform: 'darwin', arch: 'arm64' }, { platform: 'linux', arch: 'x64' }]) {
    const report = await prunePackagedRuntime(root, target)
    assert.equal(report.categories['duplicate-office-engine'], undefined)
    assert.equal(await readFile(join(wasm, 'engine.wasm'), 'utf8'), 'portable')
  }
})

test('release pruner bounds Skin Center preview dimensions without removing the preview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-preview-optimize-'))
  try {
    const packageRoot = join(root, '@linxin666', 'dsh-client-ui-skin-center')
    const skinRoot = join(packageRoot, 'skins', 'fixture')
    const previewPath = join(skinRoot, 'preview', 'light.png')
    await mkdir(dirname(previewPath), { recursive: true })
    await writeFile(
      join(packageRoot, 'package.json'),
      '{"name":"@linxin666/dsh-client-ui-skin-center"}\n',
    )
    await writeFile(
      join(skinRoot, 'skin.json'),
      '{"id":"fixture","preview":{"light":"preview/light.png"}}\n',
    )
    await sharp({
      create: {
        width: 2880,
        height: 1800,
        channels: 4,
        background: { r: 45, g: 95, b: 160, alpha: 1 },
      },
    }).png().toFile(previewPath)

    const report = await prunePackagedRuntime(root, { platform: 'win32', arch: 'x64' })
    const metadata = await sharp(previewPath).metadata()

    assert.equal(metadata.width, 1440)
    assert.equal(metadata.height, 900)
    assert.equal(report.optimizedFiles, 1)
    assert.ok(report.optimizedBytes > 0)
    assert.equal(report.optimizations['skin-preview'], 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('release pruner removes the retired skin carrier assets while retaining its manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-runtime-retired-skins-'))
  try {
    const carrier = join(root, '@linxin666', 'dsh-skins')
    await mkdir(join(carrier, 'skins', 'legacy'), { recursive: true })
    await writeFile(join(carrier, 'package.json'), '{"name":"@linxin666/dsh-skins"}\n')
    await writeFile(join(carrier, 'skins', 'legacy', 'skin.json'), '{"id":"legacy"}\n')

    const report = await prunePackagedRuntime(root)

    assert.equal(report.categories['retired-skin-assets'], 1)
    await assert.rejects(readFile(join(carrier, 'skins', 'legacy', 'skin.json')), { code: 'ENOENT' })
    assert.equal(
      await readFile(join(carrier, 'package.json'), 'utf8'),
      '{"name":"@linxin666/dsh-skins"}\n',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('release recovery restores pnpm peer snapshots omitted by electron-builder', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-runtime-peers-'))
  const root = join(temporary, 'node_modules')
  try {
    await mkdir(root)
    const restored = await restoreRequiredPackagedPeers(root)
    assert.deepEqual(restored, [
      '@deepseek-ai/dsh-error',
      '@deepseek-ai/dsh-atomic-write',
      '@deepseek-ai/dsh-attachment',
      '@deepseek-ai/dsh-brand',
      '@deepseek-ai/dsh-host-directory-picker',
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-sandbox-policy',
      '@deepseek-ai/dsh-settings',
      '@deepseek-ai/dsh-timeout',
      '@deepseek-ai/dsh-typert-protocol',
      '@deepseek-ai/dsh-user-approval',
      '@deepseek-ai/dsh-workspace',
      'ssh2',
      'asn1',
      'safer-buffer',
      'bcrypt-pbkdf',
      'tweetnacl',
    ])
    for (const packageName of restored) {
      const manifest = JSON.parse(await readFile(join(root, ...packageName.split('/'), 'package.json'), 'utf8'))
      assert.equal(manifest.name, packageName)
    }
    await prunePackagedRuntime(root)
    const isolatedRequire = createRequire(join(temporary, 'ssh-probe.cjs'))
    const physicalRoot = await realpath(root)
    for (const packageName of ['ssh2', 'asn1', 'safer-buffer', 'bcrypt-pbkdf', 'tweetnacl']) {
      const resolved = await realpath(isolatedRequire.resolve(`${packageName}/package.json`))
      const pathFromRoot = relative(physicalRoot, resolved)
      assert.equal(pathFromRoot.startsWith('..'), false, `${packageName} must resolve from the packaged dependency root`)
    }
    const probePath = join(temporary, 'ssh-probe.cjs')
    await writeFile(probePath, "const { Client } = require('ssh2')\nif (typeof Client !== 'function') process.exit(1)\n")
    await execFileAsync(process.execPath, [probePath], { windowsHide: true })
    assert.deepEqual(await restoreRequiredPackagedPeers(root), [])
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('release recovery restores Windows native optional bindings omitted by electron-builder', { skip: process.platform !== 'win32' }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-runtime-native-bindings-'))
  const root = join(temporary, 'node_modules')
  try {
    const restored = await restoreRequiredNativeBindings(root, {
      platform: 'win32',
      arch: 'x64',
    })
    assert.deepEqual(restored, [
      '@img/sharp-win32-x64',
      '@koromix/koffi-win32-x64',
      '@vscode/ripgrep-win32-x64',
      'lightningcss-win32-x64-msvc',
      'node-addon-require-builtin-win32-x64-msvc',
      '@napi-rs/canvas',
      '@napi-rs/canvas-win32-x64-msvc',
    ])
    await access(join(
      root,
      '@img',
      'sharp-win32-x64',
      'lib',
      'sharp-win32-x64-0.35.5.node',
    ))
    await access(join(root, '@koromix', 'koffi-win32-x64', 'win32_x64', 'koffi.node'))
    await access(join(root, '@vscode', 'ripgrep-win32-x64', 'bin', 'rg.exe'))
    await access(join(
      root,
      'lightningcss-win32-x64-msvc',
      'lightningcss.win32-x64-msvc.node',
    ))
    await access(join(
      root,
      'node-addon-require-builtin-win32-x64-msvc',
      'prebuilt',
      'win32-x64-msvc-napi-v9.node',
    ))
    const canvasProbe = `
      const { createRequire } = require('node:module')
      const load = createRequire(require('node:path').resolve(process.argv[1], 'probe.cjs'))
      const { createCanvas } = load('./@napi-rs/canvas')
      const png = createCanvas(2, 2).toBuffer('image/png')
      if (png.subarray(1, 4).toString() !== 'PNG') process.exit(1)
    `
    await execFileAsync(process.execPath, ['-e', canvasProbe, root], { windowsHide: true })
    assert.deepEqual(await restoreRequiredNativeBindings(root, {
      platform: 'win32',
      arch: 'x64',
    }), [])
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows packaging favors install speed and retains only supported Electron locales', async () => {
  const config = YAML.parse(await readFile(
    resolve(import.meta.dirname, '..', 'electron-builder.yml'),
    'utf8',
  ))
  assert.equal(config.npmRebuild, false)
  assert.equal(config.compression, 'normal')
  assert.deepEqual(config.electronLanguages, ['en-US', 'zh-CN', 'zh-TW'])
})
