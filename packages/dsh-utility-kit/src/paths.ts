export const MAX_INPUT_BYTES = 32 * 1024 * 1024
export const MAX_ARCHIVE_BYTES = MAX_INPUT_BYTES + 1024 * 1024
export const MAX_ENTRIES = 128
const MAX_PATH_NODES = 512

const windowsDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?: *\.|$)/iu

/** Accept only portable paths that name the same components on Windows and POSIX. */
export function safePath(value: string): string {
  const path = value.replaceAll('\\', '/')
  const parts = path.split('/')
  if (path.length > 2048 || parts.length > 20 || parts.some((part) => (
    !part || part === '.' || part === '..' || part.toLowerCase() === '.git'
    || /[<>:"|?*\x00-\x1f\x7f\ufffd]|[. ]$/u.test(part) || windowsDevice.test(part)
    || !part.isWellFormed() || Buffer.byteLength(part) > 240
  ))) throw new Error('Unsafe workspace or ZIP path.')
  return path
}

export type PathEntry = { path: string; directory: boolean }
export type ArtifactEntry = { path: string; bytes: Uint8Array<ArrayBuffer> } | { path: string; bytes?: undefined }

export function requireDistinctPaths(entries: readonly PathEntry[]): void {
  const nodes = new Map<string, PathEntry & { explicit: boolean }>()
  for (const entry of entries) {
    const parts = safePath(entry.path).split('/')
    for (let depth = 1; depth <= parts.length; depth++) {
      const path = parts.slice(0, depth).join('/')
      const key = path.normalize('NFC').toLowerCase()
      const explicit = depth === parts.length
      const directory = !explicit || entry.directory
      const previous = nodes.get(key)
      if (previous && (previous.path !== path || previous.directory !== directory || (explicit && previous.explicit))) {
        throw new Error('Conflicting ZIP entries or workspace paths.')
      }
      if (!previous || explicit) nodes.set(key, { path, explicit, directory })
    }
    if (nodes.size > MAX_PATH_NODES) throw new Error('Archive contains too many paths.')
  }
}

export function leaf(value: string, extension?: string): string {
  const name = safePath(value)
  if (name.includes('/') || (extension && !name.toLowerCase().endsWith(extension))) {
    throw new Error(`Expected a filename${extension ? ` ending in ${extension}` : ''}.`)
  }
  return name
}
