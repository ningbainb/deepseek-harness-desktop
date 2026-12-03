import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { electronBuilderEnvironment, runPackageCommand } from '../scripts/package-command.mjs'
import { packNative } from '../scripts/package-native.mjs'

test('a successful package command receives the desktop cwd, environment and literal arguments', async () => {
  const desktopDirectory = resolve(import.meta.dirname, '..')
  const literal = 'a b & c'
  const script = [
    "const assert = require('node:assert/strict')",
    'assert.equal(process.cwd(), process.argv[1])',
    'assert.equal(process.env.DSH_PACK_COMMAND_TEST, process.argv[2])',
  ].join('\n')
  await runPackageCommand(process.execPath, ['-e', script, desktopDirectory, literal], {
    ...process.env, DSH_PACK_COMMAND_TEST: literal,
  })
})

test('a failed package command reports its command, arguments and exit code', async () => {
  const args = ['-e', 'process.exit(7)']
  await assert.rejects(runPackageCommand(process.execPath, args), {
    message: `${process.execPath} ${args.join(' ')} exited with code 7`,
  })
})

test('a missing package executable preserves the spawn error', async () => {
  const command = join(import.meta.dirname, 'missing-' + randomUUID())
  await assert.rejects(runPackageCommand(command, []), { code: 'ENOENT', path: command })
})

test('a terminated package command reports the signal name', async () => {
  const args = ['-e', 'setTimeout(() => {}, 5000)']
  function spawnAndTerminate(command, argv, options) {
    assert.equal(options.stdio, 'inherit')
    assert.equal(options.shell, false)
    const child = spawn(command, argv, options)
    child.once('spawn', () => child.kill('SIGTERM'))
    return child
  }
  await assert.rejects(runPackageCommand(process.execPath, args, process.env, spawnAndTerminate), {
    message: `${process.execPath} ${args.join(' ')} exited with SIGTERM`,
  })
})

const desktopManifest = new URL('../package.json', import.meta.url)
const nativeTargets = [
  { host: 'darwin', cli: 'mac', label: 'macOS', arch: 'arm64', discovery: 'false' },
  { host: 'linux', cli: 'linux', label: 'Linux', arch: 'x64', discovery: 'fixture' },
]

for (const { host, cli, label, arch, discovery } of nativeTargets) {
  test('pack:' + cli + ' prepares once and passes native target settings to electron-builder', async () => {
    const calls = []
    const env = { PATH: '/opt/tools', CSC_IDENTITY_AUTO_DISCOVERY: 'fixture', npm_config_user_agent: 'pnpm/fixture' }
    const options = {
      hostPlatform: host,
      env,
      prepare: async () => calls.push('prepare'),
      runCommand: async (command, args, env) => calls.push({ command, args, env }),
    }
    await packNative(host, {
      ...options, argv: ['--config', 'example path.yml', '--dir', '--dir'], releaseChannel: '  BETA  ',
    })
    assert.deepEqual(calls, ['prepare', {
      command: resolve(import.meta.dirname, '../node_modules/.bin/electron-builder'),
      args: ['--' + cli, '--' + arch, '--publish', 'never', '--config.publish.channel=beta',
        '--dir', '--config', 'example path.yml'],
      env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: discovery },
    }])
    calls.length = 0
    await packNative(host, { ...options, argv: [], releaseChannel: 'stable' })
    assert.deepEqual(calls[1].args, ['--' + cli, '--' + arch, '--publish', 'never', '--config.publish.channel=latest'])

    calls.length = 0
    await assert.rejects(packNative(host, { ...options, hostPlatform: 'win32' }),
      { message: 'pack:' + cli + ' only runs on ' + label })
    assert.deepEqual(calls, [], 'a wrong host must not prepare or run a builder')
  })

  test('pack:' + cli + ' entry and default channel remain available', async () => {
    const { scripts, version } = JSON.parse(await readFile(desktopManifest, 'utf8'))
    const script = 'scripts/package-' + cli + '.mjs'
    assert.equal(scripts['pack:' + cli], 'node ' + script)
    assert.equal(scripts['pack:' + cli + ':dir'], 'node ' + script + ' --dir')
    const expectedDefault = version.includes('-') ? 'beta' : 'latest'
    const observed = []
    const options = {
      hostPlatform: host, argv: [], prepare: async () => {},
      runCommand: async (_command, args) => observed.push(args[4]),
    }
    await packNative(host, { ...options, env: {} })
    await packNative(host, { ...options, env: { DSH_DESKTOP_UPDATE_CHANNEL: 'beta' } })
    assert.deepEqual(observed, ['--config.publish.channel=' + expectedDefault, '--config.publish.channel=beta'])

    if (process.platform !== host) {
      const path = fileURLToPath(new URL(script, desktopManifest))
      const result = spawnSync(process.execPath, [path, '--dir'], { encoding: 'utf8' })
      assert.equal(result.status, 1)
      assert.ok(result.stderr.includes('pack:' + cli + ' only runs on ' + label))
    }
  })
}

test('a failed release preparation stops native packaging before the builder', async () => {
  const error = new Error('fixture: release directory unavailable')
  await assert.rejects(packNative('darwin', {
    argv: [], hostPlatform: 'darwin', env: {},
    prepare: async () => { throw error },
    runCommand: async () => { assert.fail('builder ran without preparation') },
  }), candidate => candidate === error)
})

test('electron-builder fallback uses the workspace pnpm version and preserves each platform policy', async () => {
  const root = new URL('../../../package.json', import.meta.url)
  const { packageManager } = JSON.parse(await readFile(root, 'utf8'))
  const version = /^pnpm@([^+]+)/u.exec(packageManager)[1]
  for (const [platform, arch, preference] of [
    ['win32', 'x64', 'false'], ['darwin', 'arm64', 'false'], ['linux', 'x64', 'fixture'],
  ]) {
    const callerEnv = { PATH: '/path', CSC_IDENTITY_AUTO_DISCOVERY: 'fixture', npm_config_user_agent: 'npm/fixture' }
    assert.deepEqual(electronBuilderEnvironment(platform, arch, callerEnv), {
      ...callerEnv,
      CSC_IDENTITY_AUTO_DISCOVERY: preference,
      npm_config_user_agent: 'pnpm/' + version + ' npm/? node/? ' + platform + ' ' + arch,
    })
  }
})
