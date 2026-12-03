import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { finished } from 'node:stream/promises'

// Hash the stored bytes, including compressed Codex archives, before parsing.
export function trackTranscript(stream) {
  const hash = createHash('sha256')
  stream.on('data', chunk => hash.update(chunk))
  return () => {
    if (!stream.readableEnded) throw new Error('Incomplete transcript read')
    return 'sha256:' + hash.digest('hex')
  }
}

export async function fingerprintTranscript(path, limit, signal) {
  signal?.throwIfAborted()
  const info = await stat(path)
  if (!info.isFile() || info.size > limit) throw new Error('Unsupported transcript size or type')
  const stream = createReadStream(path, { highWaterMark: 256 * 1024, end: limit, signal })
  const digest = trackTranscript(stream)
  await finished(stream, { cleanup: true })
  signal?.throwIfAborted()
  if (stream.bytesRead > limit) throw new Error('Transcript exceeds the import limit')
  return digest()
}
