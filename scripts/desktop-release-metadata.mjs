import { appendFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopDistributionLayout } from '../apps/dsh-desktop/src/desktop-distribution-layout.mjs'
import { updaterChannelFor } from '../apps/dsh-desktop/src/release-channel-contract.mjs'
import { BETA_DESKTOP_TAG_PREFIX, DESKTOP_700_TAG, STABLE_DESKTOP_TAG_PREFIX, parseDesktopVersionCore, stableDesktopTagForVersion, stableDesktopVersionFromTag } from '../website/desktop-release-version.mjs'

const PREVIEW_LABEL = /^(?:rc|beta|alpha|test)\.(?:0|[1-9]\d*)$/u
const TAG_REF_PREFIX = 'refs/tags/'
const STABLE_TAG_REF_PREFIX = `${TAG_REF_PREFIX}${STABLE_DESKTOP_TAG_PREFIX}`
const BETA_TAG_REF_PREFIX = `${TAG_REF_PREFIX}${BETA_DESKTOP_TAG_PREFIX}`

export function classifyDesktopReleaseMetadata({ eventName, ref, version } = {}) {
  const parsed = parseDesktopVersionCore(version)
  if (!parsed || (parsed.prerelease !== undefined && !PREVIEW_LABEL.test(parsed.prerelease))) {
    throw new Error('Desktop package version must be an exact stable version')
  }
  if (eventName !== 'push' || typeof ref !== 'string'
    || (!ref.startsWith(STABLE_TAG_REF_PREFIX) && ref !== `${TAG_REF_PREFIX}${DESKTOP_700_TAG}`)) {
    return Object.freeze({ version, publish: false })
  }
  if (parsed.prerelease !== undefined) throw new Error('Desktop tag publication requires an exact stable package version')
  const tag = ref.slice(TAG_REF_PREFIX.length)
  const tagVersion = stableDesktopVersionFromTag(tag)
  if (tagVersion === undefined) throw new Error('Desktop push tag must contain an exact stable version')
  if (tagVersion !== version) throw new Error('Desktop push tag version must match the package version')
  if (tag !== stableDesktopTagForVersion(version)) throw new Error('Desktop push tag must use the canonical tag for the package version')
  return Object.freeze({ version, publish: true })
}

export function classifyDesktopBetaReleaseMetadata({ eventName, ref, version } = {}) {
  if (eventName !== 'push' || typeof ref !== 'string' || !ref.startsWith(BETA_TAG_REF_PREFIX)) {
    throw new Error('Desktop Beta publication requires a desktop-beta-v tag push')
  }
  if (parseDesktopVersionCore(version)?.prerelease === undefined) {
    throw new Error('Desktop Beta package version must be an exact prerelease version')
  }
  if (ref.slice(BETA_TAG_REF_PREFIX.length) !== version) {
    throw new Error('Desktop Beta tag version must match the package version')
  }
  const channel = 'beta'
  return Object.freeze({ version, channel, updater_channel: updaterChannelFor(channel), prerelease: true })
}

async function main([mode, assetVersion]) {
  const assetsOnly = mode === '--assets'
  const version = assetsOnly && assetVersion !== undefined
    ? assetVersion
    : JSON.parse(await readFile(new URL('../apps/dsh-desktop/package.json', import.meta.url), 'utf8')).version
  const classify = mode === '--beta' ? classifyDesktopBetaReleaseMetadata : classifyDesktopReleaseMetadata
  if (assetsOnly && !parseDesktopVersionCore(version)) throw new Error('Desktop asset version must be an exact SemVer version')
  const metadata = assetsOnly
    ? { version }
    : classify({ eventName: process.env.GITHUB_EVENT_NAME, ref: process.env.GITHUB_REF, version })
  if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required for Desktop release metadata')
  const assets = desktopDistributionLayout(version)
  const releaseTag = !assetsOnly && mode !== '--beta' ? stableDesktopTagForVersion(version) : undefined
  const outputs = { ...metadata, ...(releaseTag ? { tag: releaseTag } : {}), assets: JSON.stringify(assets) }
  const output = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join('')
  await appendFile(process.env.GITHUB_OUTPUT, output, 'utf8')
  console.log(JSON.stringify({ ...metadata, assets }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
