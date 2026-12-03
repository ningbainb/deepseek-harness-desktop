import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { collectPatchBlocks, parseManifest } from './aggregate-manifest.mjs'

const desktop = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))
const { parse } = desktop('yaml')
const { composeEntries } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-app-boot')).href)

test('generated aggregate activates its own compatibility plugin before child plugins', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./aggregate.mjs', import.meta.url)), '--check'], { stdio: 'pipe' })
  const patch = readFileSync(new URL('../packages/dsh-web-ui-all/cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /# from self\r?\n- insert:\r?\n    - id: ui-web-ui-compat\r?\n      name: '@ningbainb\/dsh-web-ui-all'/u)
  assert.equal((patch.match(/id: ui-web-ui-compat/gu) ?? []).length, 1)
  assert.ok(patch.indexOf('id: ui-web-ui-compat') < patch.indexOf('id: ui-web-ui-settings'))
})

test('real nested skin and remote startup entries retain their source directory and Cordis role', () => {
  const directory = fileURLToPath(new URL('../packages/dsh-web-ui-all', import.meta.url))
  const manifest = parseManifest(join(directory, 'aggregate.yml'))
  const errors = []
  const blocks = collectPatchBlocks(directory, manifest, errors)
  assert.deepEqual(errors, [])
  assert.equal(manifest.self, 'ui-web-ui-compat')
  const skin = blocks.find(block => block.directory === join(directory, '..', 'skins', 'skin-center'))
  assert.deepEqual(skin.via, ['../dsh-skins'])
  assert.equal(skin.entry, '../skins/skin-center')
  assert.ok(skin.rows.some(row => row.operation === 'insert' && row.id === 'ui-skin-center'))
  const remote = blocks.find(block => block.entry === '../dsh-remote-web-ui')
  assert.deepEqual(remote.rows.find(row => row.id === 'web-startup'),
    { operation: 'override', id: 'web-startup', name: '@ningbainb/dsh-remote-web-ui/startup' })
})

test('aggregate manifests accept YAML sequence syntax and reject malformed recognized fields', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-aggregate-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'aggregate.yml')
  writeFileSync(file, [
    'deps: ["../foundation"]',
    'children:',
    '  - "../first" # mounted as well as installed',
    '  - ../second',
    'patchFrom: ["../patch"]',
    'externalRows: ["id @linxin666/dsh-legacy 0.4.4"]',
    'self: [compat]',
  ].join('\n'))
  assert.deepEqual(parseManifest(file), {
    patchFrom: ['../first', '../second', '../patch'],
    deps: ['../foundation', '../first', '../second'],
    externalRows: ['id @linxin666/dsh-legacy 0.4.4'],
    self: 'compat',
  })
  for (const source of ['children: ../first', 'patchFrom: [{path: ../first}]', 'deps: [']) {
    writeFileSync(file, source)
    assert.throws(() => parseManifest(file), /aggregate\.yml/u)
  }
})

test('the aggregate CLI preserves insert settings and the order of later Cordis overrides', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-aggregate-order-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of ['scripts', 'packages/all', 'packages/child']) mkdirSync(join(root, path), { recursive: true })
  for (const name of ['aggregate.mjs', 'aggregate-manifest.mjs']) {
    copyFileSync(new URL(name, import.meta.url), join(root, 'scripts', name))
  }
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(dirname(desktop.resolve('yaml/package.json')), join(root, 'node_modules/yaml'), 'junction')
  mkdirSync(join(root, 'node_modules/@deepseek-ai'))
  symlinkSync(dirname(desktop.resolve('@deepseek-ai/cordis-plugin-include/package.json')),
    join(root, 'node_modules/@deepseek-ai/cordis-plugin-include'), 'junction')
  writeFileSync(join(root, 'packages/all/package.json'), '{"name":"all"}')
  writeFileSync(join(root, 'packages/child/package.json'), '{"name":"child"}')
  writeFileSync(join(root, 'packages/all/aggregate.yml'), 'patchFrom:\n  - ../child\ndeps:\n  - ../child\n')
  const source = [
    '- insert:', '    - id: off', '      name: child', '      disabled: true',
    '      config:', '        label: "stable # value"', '        body: |', '          before', '', '          after',
    '    - id: on', '      name: child', '      disabled: true',
    '- id: on', '  disabled: false',
    '- insert:', '    - id: visible', '      name: child', '      disabled: false',
    '- id: off', '  config:', '    label: kept', '',
  ].join('\n')
  writeFileSync(join(root, 'packages/child/cordis.patch.yml'), source)
  execFileSync(process.execPath, [join(root, 'scripts/aggregate.mjs')], { stdio: 'pipe' })
  const generated = parse(readFileSync(join(root, 'packages/all/cordis.patch.yml'), 'utf8'))
  assert.deepEqual(generated, parse(source))
  assert.deepEqual(composeEntries(generated).map(({ id, disabled }) => [id, disabled]),
    [['off', true], ['on', false], ['visible', false]])
  writeFileSync(join(root, 'packages/child/cordis.patch.yml'), JSON.stringify(parse(source)))
  execFileSync(process.execPath, [join(root, 'scripts/aggregate.mjs')], { stdio: 'pipe' })
  assert.deepEqual(parse(readFileSync(join(root, 'packages/all/cordis.patch.yml'), 'utf8')), generated)
})

test('standalone Windows MCP stays disabled with its full settings until an authorized profile override enables it', async () => {
  const { buildBridgeOverrideBlock, defaultSettings, upsertBridgeOverride } = await import('../packages/dsh-win-control/lib/index.js')
  const { DESKTOP_PATCH_CONFIG } = await import('../apps/dsh-desktop/src/profile.mjs')
  const readPatch = name => parse(readFileSync(new URL(`../packages/${name}/cordis.patch.yml`, import.meta.url), 'utf8'))
  const aggregate = readPatch('dsh-web-ui-all')
  const leaf = readPatch('dsh-win-control')
  const bridge = patch => composeEntries(patch).find(row => row.id === 'windows-mcp-bridge')
  const base = bridge(leaf)
  assert.equal(base.disabled, true)
  assert.deepEqual(bridge(aggregate), base)
  const desktopPatch = parse(DESKTOP_PATCH_CONFIG)
  assert.deepEqual(bridge(desktopPatch), base)
  const settings = defaultSettings()
  settings.bridge.screenshotScale = 0.5
  settings.bridge.excludeTools = ['FileSystem', 'PowerShell']
  const block = buildBridgeOverrideBlock('fixture path/windows-mcp.exe', settings)
  const oldProfile = '# >>> dsh-win-control (machine managed) >>>\n- id: windows-mcp-bridge\n  disabled: false\n  config: {command: old}\n# <<< dsh-win-control <<<\n- id: custom-plugin\n  disabled: true\n'
  const updated = upsertBridgeOverride(oldProfile, block)
  assert.equal(upsertBridgeOverride(updated, block), updated)
  assert.match(updated, /- id: custom-plugin\n  disabled: true/u)
  for (const installed of [aggregate, leaf, desktopPatch]) {
    const enabled = bridge([...installed, ...parse(updated)])
    assert.equal(enabled.disabled, false)
    assert.deepEqual(enabled.config, {
      ...base.config, command: 'fixture path/windows-mcp.exe', args: ['serve', '--exclude-tools', 'FileSystem,PowerShell'],
      env: { ...base.config.env, WINDOWS_MCP_SCREENSHOT_SCALE: '0.5', WINDOWS_MCP_VERSION: '0.8.8' },
    })
    const off = { id: base.id, disabled: true }
    assert.equal(bridge([...installed, ...parse(updated), off]).disabled, true)
    assert.deepEqual(bridge([...installed, off, ...parse(updated)]), enabled)
    assert.deepEqual(bridge([...installed, ...parse(updated), { ...off, name: 'wrong-package' }]), enabled)
    const noExclusions = { ...settings, bridge: { ...settings.bridge, excludeTools: [] } }
    const unrestricted = buildBridgeOverrideBlock('fixture path/windows-mcp.exe', noExclusions)
    const reenabled = bridge([...installed, ...parse(updated), off, ...parse(unrestricted)])
    assert.deepEqual(reenabled, { ...enabled, config: { ...enabled.config, args: ['serve'] } })
  }
})
