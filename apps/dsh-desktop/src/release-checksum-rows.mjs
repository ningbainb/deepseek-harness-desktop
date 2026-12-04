const SHA256_LENGTH = 64
const SHA256_PATTERN = /^[a-f0-9]{64}$/iu

const fileColumns = {
  legacy: /^\s+\*?(.+)$/u,
  native: /^ [ *](.+)$/u,
  canonical: /^  (.+)$/u,
}

/** Parse a single row without trimming its filename or discarding duplicates. */
export function parseReleaseChecksumRow(line, format) {
  const digest = line.slice(0, SHA256_LENGTH)
  if (!SHA256_PATTERN.test(digest)) return undefined
  const sha256 = digest.toLowerCase()
  if (format === 'canonical' && digest !== sha256) return undefined

  const file = fileColumns[format].exec(line.slice(SHA256_LENGTH))?.[1]
  return file === undefined ? undefined : { file, sha256 }
}

/** The published format always uses a lowercase digest, two spaces and LF. */
export function formatReleaseChecksumRow({ file, sha256 }) {
  return `${sha256.toLowerCase()}  ${file}\n`
}
