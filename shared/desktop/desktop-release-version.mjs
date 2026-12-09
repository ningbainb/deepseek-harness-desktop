export const STABLE_DESKTOP_TAG_PREFIX = 'desktop-v'
export const DESKTOP_700_TAG = 'v7.0.0'
export const BETA_DESKTOP_TAG_PREFIX = 'desktop-beta-v'

const numeric = '(0|[1-9]\\d*)'
const core = `${numeric}\\.${numeric}\\.${numeric}`
const comparableVersion = new RegExp(`^${core}(?:-([0-9A-Za-z.-]+))?$`, 'u')
const prereleaseIdentifier = /^(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)$/u

export function isExactStableDesktopVersion(value) {
  const parsed = parseDesktopVersionCore(value)
  return parsed !== undefined && parsed.prerelease === undefined
}

export function stableDesktopTagForVersion(version) {
  if (!isExactStableDesktopVersion(version)) return undefined
  return version === '7.0.0' ? DESKTOP_700_TAG : `${STABLE_DESKTOP_TAG_PREFIX}${version}`
}

export function stableDesktopVersionFromTag(tag) {
  if (tag === DESKTOP_700_TAG) return '7.0.0'
  if (typeof tag !== 'string' || !tag.startsWith(STABLE_DESKTOP_TAG_PREFIX)) return undefined
  const version = tag.slice(STABLE_DESKTOP_TAG_PREFIX.length)
  return isExactStableDesktopVersion(version) ? version : undefined
}

export function betaDesktopVersionFromTag(tag) {
  if (typeof tag !== 'string' || !tag.startsWith(BETA_DESKTOP_TAG_PREFIX)) return undefined
  const version = tag.slice(BETA_DESKTOP_TAG_PREFIX.length)
  return parseDesktopVersionCore(version)?.prerelease !== undefined ? version : undefined
}

export function parseDesktopVersionCore(value) {
  if (typeof value !== 'string' || value.length > 256) return undefined
  const match = comparableVersion.exec(value)
  if (!match) return undefined
  const components = match.slice(1, 4).map(Number)
  if (!components.every(Number.isSafeInteger)) return undefined
  const prerelease = match[4]
  if (prerelease !== undefined && !prerelease.split('.').every(part => prereleaseIdentifier.test(part))) return undefined
  return { components, prerelease }
}

// Release floors and website snapshots compare the numeric core. The runtime
// updater applies full SemVer precedence, including prerelease identifiers.
export function compareDesktopVersionCores(left, right) {
  for (const [index, component] of left.components.entries()) {
    const other = right.components[index]
    if (component !== other) return component < other ? -1 : 1
  }
  return 0
}
