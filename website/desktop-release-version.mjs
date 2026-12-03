export const STABLE_DESKTOP_TAG_PREFIX = 'desktop-v'

const numeric = '(0|[1-9]\\d*)'
const core = `${numeric}\\.${numeric}\\.${numeric}`
const comparableVersion = new RegExp(`^${core}(?:-([0-9A-Za-z.-]+))?$`, 'u')

export function isExactStableDesktopVersion(value) {
  const parsed = parseDesktopVersionCore(value)
  return parsed !== undefined && parsed.prerelease === undefined
}

export function stableDesktopVersionFromTag(tag) {
  if (typeof tag !== 'string' || !tag.startsWith(STABLE_DESKTOP_TAG_PREFIX)) return undefined
  const version = tag.slice(STABLE_DESKTOP_TAG_PREFIX.length)
  return isExactStableDesktopVersion(version) ? version : undefined
}

export function parseDesktopVersionCore(value) {
  if (typeof value !== 'string') return undefined
  const match = comparableVersion.exec(value)
  if (!match) return undefined
  const components = match.slice(1, 4).map(Number)
  if (!components.every(Number.isSafeInteger)) return undefined
  return { components, prerelease: match[4] }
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
