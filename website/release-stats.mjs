import { stableDesktopVersionFromTag } from './desktop-release-version.mjs'
import { DESKTOP_GITHUB_ASSET_BASE, parseGitHubReleaseAsset, releasePathOnMirror } from './release-downloads.mjs'

const installerPattern = /^DeepSeek-Harness-Desktop-Setup-[\w.-]+-x64\.exe$/
const verifiedMirrorTags = new Set(['desktop-v5.6.0', 'desktop-v6.0.0', 'desktop-v6.1.0', 'desktop-v6.2.0', 'desktop-v7.0.0', 'desktop-v8.0.0', 'desktop-v8.0.1', 'desktop-v8.0.2', 'desktop-v8.0.3', 'desktop-v8.0.4', 'desktop-v9.0.0', 'desktop-v9.1.0'])

export function resolveMirroredDownload(download) {
  if (typeof download !== 'string' || !download.startsWith(DESKTOP_GITHUB_ASSET_BASE)) return download
  const asset = parseGitHubReleaseAsset(new URL(download))
  if (!asset || !verifiedMirrorTags.has(asset.tag) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(asset.file)) return download
  if (download !== `${DESKTOP_GITHUB_ASSET_BASE}${asset.tag}/${asset.file}`) return download
  return releasePathOnMirror(asset).href
}

export function resolvePlatformDownloads(release) {
  const version = stableDesktopVersionFromTag(release?.tag_name)
  const names = {
    'windows-x64': [`DeepSeek-Harness-Desktop-Setup-${version}-x64.exe`],
    'macos-arm64': [`DeepSeek-Harness-Desktop-${version}-arm64.dmg`],
    'linux-x64': [`DeepSeek-Harness-Desktop-${version}-amd64.deb`, `DeepSeek-Harness-Desktop-${version}-x86_64.AppImage`],
  }
  const assets = Array.isArray(release?.assets) ? release.assets : []
  return Object.fromEntries(Object.entries(names).map(([platform, candidates]) => {
    const asset = version
      ? candidates.map(name => assets.find(candidate => candidate?.name === name)).find(candidate => candidate?.browser_download_url)
      : undefined
    return [platform, asset?.browser_download_url || release?.html_url]
  }))
}

export function sumInstallerDownloads(releases) {
  if (!Array.isArray(releases)) return null

  let total = 0
  let matched = false

  for (const release of releases) {
    if (!Array.isArray(release?.assets)) continue
    for (const asset of release.assets) {
      if (!installerPattern.test(asset?.name ?? '')) continue
      const downloads = Number(asset.download_count)
      if (!Number.isFinite(downloads) || downloads < 0) continue
      total += downloads
      matched = true
    }
  }

  return matched ? total : null
}
