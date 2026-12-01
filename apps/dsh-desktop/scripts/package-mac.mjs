import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { APP_DIRECTORY, runPackageCommand } from './package-command.mjs'
import { prepareReleaseDirectory } from './prepare-release-directory.mjs'
import { defaultReleaseChannel } from '../src/release-manifest.mjs'

const ELECTRON_BUILDER_BIN = join(APP_DIRECTORY, 'node_modules', '.bin', 'electron-builder')
const PACKAGE_MANIFEST = JSON.parse(await readFile(resolve(APP_DIRECTORY, 'package.json'), 'utf8'))
const RELEASE_CHANNEL = defaultReleaseChannel({
  version: PACKAGE_MANIFEST.version,
  configuredChannel: process.env.DSH_DESKTOP_UPDATE_CHANNEL,
})

export function assertDarwinPackHost(platform = process.platform) {
  if (platform !== 'darwin') throw new Error('pack:mac only runs on macOS')
}

export function parsePackMacArguments(argv) {
  return { dir: argv.includes('--dir') }
}

export function electronBuilderCommand() {
  return ELECTRON_BUILDER_BIN
}

export function electronBuilderPublishChannel(releaseChannel = RELEASE_CHANNEL) {
  return releaseChannel === 'beta' ? 'beta' : 'latest'
}

export function electronBuilderArgs(argv = [], releaseChannel = RELEASE_CHANNEL) {
  const extra = argv.filter((argument) => argument !== '--dir')
  const args = [
    '--mac',
    '--arm64',
    '--publish',
    'never',
    `--config.publish.channel=${electronBuilderPublishChannel(releaseChannel)}`,
  ]
  if (argv.includes('--dir')) args.push('--dir')
  args.push(...extra)
  return args
}

export function packEnvironment(env = process.env) {
  const userAgent = env.npm_config_user_agent
  return {
    ...env,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    // electron-builder looks in the app directory for pnpm-lock.yaml. Direct
    // node invocation has no user-agent, so it would collect modules as npm
    // and drop optional darwin natives (sharp / koffi / lightningcss).
    npm_config_user_agent: typeof userAgent === 'string' && userAgent.includes('pnpm')
      ? userAgent
      : 'pnpm/11.22.0 npm/? node/? darwin arm64',
  }
}

export async function packMac({
  argv = process.argv.slice(2),
  platform = process.platform,
  runCommand = runPackageCommand,
  prepare = prepareReleaseDirectory,
  releaseChannel = RELEASE_CHANNEL,
} = {}) {
  assertDarwinPackHost(platform)
  await prepare()
  await runCommand(electronBuilderCommand(), electronBuilderArgs(argv, releaseChannel), packEnvironment())
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await packMac()
}
