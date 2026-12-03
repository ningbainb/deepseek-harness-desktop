export const DESKTOP_UPDATE_PROVIDER = Object.freeze({
  provider: 'github',
  owner: 'ningbainb',
  repo: 'deepseek-harness-desktop',
})

const { owner, repo } = DESKTOP_UPDATE_PROVIDER
export const DESKTOP_GITHUB_REPOSITORY = `https://github.com/${owner}/${repo}`
export const DESKTOP_GITHUB_ASSET_BASE = `${DESKTOP_GITHUB_REPOSITORY}/releases/download/`
export const DESKTOP_RELEASE_MIRROR = 'https://download.1521003.xyz/releases/'

export function parseGitHubReleaseAsset(url) {
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') return undefined
  const match = /^\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/u.exec(url.pathname)
  if (!match) return undefined
  return { owner: match[1], repo: match[2], tag: match[3], file: match[4] }
}

export function isDesktopReleaseAsset(asset) {
  return asset.owner.toLowerCase() === owner && asset.repo.toLowerCase() === repo
}

export function releasePathOnMirror(asset, prefix = DESKTOP_RELEASE_MIRROR) {
  return new URL(`${prefix}${asset.tag}/${asset.file}`)
}
