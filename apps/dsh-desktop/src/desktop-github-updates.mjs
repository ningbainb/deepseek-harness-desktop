import { createRequire } from 'node:module'
import semver from 'semver'
import { betaDesktopVersionFromTag, stableDesktopVersionFromTag } from './desktop-release-version.mjs'
import { updaterMetadataFileFor } from './release-channel-contract.mjs'
import { DESKTOP_GITHUB_ASSET_BASE, DESKTOP_GITHUB_REPOSITORY, DESKTOP_UPDATE_PROVIDER } from './release-downloads.mjs'

const require = createRequire(import.meta.url)
const updaterRequire = createRequire(require.resolve('electron-updater/package.json'))
const { GitHubProvider } = updaterRequire('./out/providers/GitHubProvider.js')
const { parseUpdateInfo } = updaterRequire('./out/providers/Provider.js')
const { CancellationToken, newError, parseXml } = updaterRequire('builder-util-runtime')
const releasesUrl = `${DESKTOP_GITHUB_REPOSITORY}/releases`
const STABLE_LOOKUP_TIMEOUT_MS = 3_000

function desktopReleases(feed) {
  const releases = new Map()
  for (const entry of feed.getElements('entry')) {
    const href = entry.elementOrNull('link')?.attributes?.href
    const tag = typeof href === 'string' ? /\/tag\/([^/]+)$/u.exec(href)?.[1] : undefined
    const beta = betaDesktopVersionFromTag(tag)
    const version = beta ?? stableDesktopVersionFromTag(tag)
    if (version && !releases.has(tag)) releases.set(tag, { tag, version, channel: beta ? 'beta' : 'stable', entry })
  }
  return releases
}

class DesktopGitHubProvider extends GitHubProvider {
  constructor(configuration, updater, runtimeOptions) {
    super({ ...configuration, provider: 'github' }, updater, runtimeOptions)
    this.desktopUpdater = updater
    this.metadataPlatform = runtimeOptions.platform
  }

  async lookupLatestStable() {
    const cancellation = new CancellationToken()
    let timer
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(newError('Timed out looking up latest Stable Desktop release', 'ETIMEDOUT'))
          cancellation.cancel()
        }, STABLE_LOOKUP_TIMEOUT_MS)
        timer.unref?.()
      })
      return await Promise.race([
        this.httpRequest(new URL(`${releasesUrl}/latest`), { Accept: 'application/json' }, cancellation),
        deadline,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async getLatestVersion() {
    if (!this.desktopUpdater.allowPrerelease) return super.getLatestVersion()

    const cancellation = new CancellationToken()
    const [atom, latest] = await Promise.allSettled([
      this.httpRequest(new URL(`${releasesUrl}.atom`), { Accept: 'application/atom+xml' }, cancellation),
      this.lookupLatestStable(),
    ])
    if (atom.status === 'rejected') throw atom.reason
    let releases
    try {
      releases = desktopReleases(parseXml(atom.value))
    } catch {
      throw newError('Cannot parse Desktop releases feed', 'ERR_UPDATER_INVALID_RELEASE_FEED')
    }

    let stableLookupError
    if (latest.status === 'fulfilled') {
      try {
        const tag = JSON.parse(latest.value)?.tag_name
        const version = stableDesktopVersionFromTag(tag)
        if (version && !releases.has(tag)) releases.set(tag, { tag, version, channel: 'stable' })
      } catch {
        stableLookupError = newError('Cannot parse the latest Stable Desktop release', 'ERR_UPDATER_INVALID_RELEASE_FEED')
      }
    } else if (latest.reason?.statusCode !== 404) {
      stableLookupError = latest.reason
    }
    if (releases.size === 0) {
      throw stableLookupError ?? newError('No published Desktop versions on GitHub', 'ERR_UPDATER_NO_PUBLISHED_VERSIONS')
    }

    const candidates = [...releases.values()].sort((a, b) => semver.rcompare(a.version, b.version))
    for (const release of candidates) {
      const filename = updaterMetadataFileFor(release.channel, this.metadataPlatform)
      const url = new URL(`${DESKTOP_GITHUB_ASSET_BASE}${release.tag}/${filename}`)
      let raw
      try {
        raw = await this.httpRequest(url, undefined, cancellation)
      } catch (error) {
        // The Windows Beta workflow may lack assets for another platform.
        if (error?.statusCode === 404) continue
        throw error
      }
      const info = parseUpdateInfo(raw, filename, url.href)
      if (info?.version !== release.version) {
        throw newError('Desktop release tag and updater metadata version differ', 'ERR_UPDATER_INVALID_UPDATE_INFO')
      }
      const notes = release.entry?.elementValueOrEmpty('content')
      return {
        ...info,
        tag: release.tag,
        releaseName: info.releaseName ?? release.entry?.elementValueOrEmpty('title'),
        releaseNotes: info.releaseNotes ?? (notes === 'No content.' ? '' : notes),
      }
    }
    throw stableLookupError ?? newError('No Desktop update metadata for this platform', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND')
  }
}

export function configureDesktopReleaseProvider(updater, configuration) {
  if (configuration.provider !== DESKTOP_UPDATE_PROVIDER.provider
    || configuration.owner !== DESKTOP_UPDATE_PROVIDER.owner || configuration.repo !== DESKTOP_UPDATE_PROVIDER.repo) return
  if (configuration.private || configuration.token != null) return
  if (configuration.host != null && configuration.host !== 'github.com') return
  if (configuration.protocol != null && configuration.protocol !== 'https') return
  updater.setFeedURL({ ...configuration, provider: 'custom', updateProvider: DesktopGitHubProvider })
}
