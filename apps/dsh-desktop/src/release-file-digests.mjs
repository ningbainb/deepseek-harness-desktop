import { createHash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { basename } from 'node:path'

export function describeReleaseBytes(file, bytes) {
  return { file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs
}

/** Stream the artifact once. Capture raw bytes only when the caller provides their expected size. */
export async function readReleaseFileDigests(path, { includeSha512 = false, captureSize, check } = {}) {
  const file = basename(path)
  const expected = await lstat(path, { bigint: true })
  if (!expected.isFile()) throw new Error(`${file}: expected a regular file`)
  const handle = await open(path, 'r')
  try {
    const original = await handle.stat({ bigint: true })
    if (!sameFile(expected, original)) throw new Error(`${file}: changed during read`)
    if (captureSize !== undefined && original.size !== BigInt(captureSize)) {
      throw new Error(`release artifact size mismatch: ${file}`)
    }
    const bytes = captureSize === undefined ? undefined : Buffer.alloc(captureSize)

    const sha256 = createHash('sha256')
    const sha512 = includeSha512 ? createHash('sha512') : undefined
    let size = 0
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      if (bytes) {
        if (size + chunk.length > bytes.length) throw new Error(`${file}: changed during read`)
        bytes.set(chunk, size)
      }
      size += chunk.length
      sha256.update(chunk)
      sha512?.update(chunk)
    }
    if (BigInt(size) !== original.size) throw new Error(`${file}: changed during read`)
    const digests = { size, sha256: sha256.digest('hex') }
    if (sha512) digests.sha512 = sha512.digest('base64')
    if (bytes) digests.bytes = bytes

    await check?.(digests)
    const current = await lstat(path, { bigint: true })
    if (!sameFile(original, current)) throw new Error(`${file}: changed during read`)
    return digests
  } finally {
    await handle.close()
  }
}
