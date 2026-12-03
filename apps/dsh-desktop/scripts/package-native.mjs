import { join } from 'node:path'
import manifest from '../package.json' with { type: 'json' }

import { APP_DIRECTORY, electronBuilderEnvironment, runPackageCommand } from './package-command.mjs'
import { prepareReleaseDirectory } from './prepare-release-directory.mjs'
import { defaultReleaseChannel, updaterChannelFor } from '../src/release-channel.mjs'

const TARGETS = {
  darwin: { command: 'mac', name: 'macOS', arch: 'arm64' },
  linux: { command: 'linux', name: 'Linux', arch: 'x64' },
}
const ELECTRON_BUILDER = join(APP_DIRECTORY, 'node_modules', '.bin', 'electron-builder')

export async function packNative(targetPlatform, {
  argv = process.argv.slice(2),
  hostPlatform = process.platform,
  env = process.env,
  prepare = prepareReleaseDirectory,
  runCommand = runPackageCommand,
  releaseChannel,
} = {}) {
  if (!Object.hasOwn(TARGETS, targetPlatform)) throw new TypeError('Unsupported native packaging platform')
  const { command, name, arch } = TARGETS[targetPlatform]
  if (hostPlatform !== targetPlatform) throw new Error('pack:' + command + ' only runs on ' + name)

  const channel = releaseChannel ?? defaultReleaseChannel({
    version: manifest.version,
    configuredChannel: env.DSH_DESKTOP_UPDATE_CHANNEL,
  })
  const args = [
    '--' + command, '--' + arch,
    '--publish', 'never',
    '--config.publish.channel=' + updaterChannelFor(channel),
  ]
  if (argv.includes('--dir')) args.push('--dir')
  args.push(...argv.filter(argument => argument !== '--dir'))

  const builderEnv = electronBuilderEnvironment(targetPlatform, arch, env)
  await prepare()
  await runCommand(ELECTRON_BUILDER, args, builderEnv)
}
