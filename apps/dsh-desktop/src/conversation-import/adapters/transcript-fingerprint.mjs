import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { finished } from 'node:stream/promises'

// Hash stored bytes before decoding. A preview may stop before the file ends.
export function trackTranscriptPrefix(stream, limit = Infinity) {
  const hash = createHash('sha256')
  let byteLength = 0
  const onData = chunk => {
    const length = Math.min(chunk.length, limit - byteLength)
    if (length === 0) return
    hash.update(length === chunk.length ? chunk : chunk.subarray(0, length))
    byteLength += length
  }
  stream.on('data', onData)
  return () => {
    stream.off('data', onData)
    return { byteLength, fingerprint: 'sha256:' + hash.digest('hex') }
  }
}

export function trackTranscript(stream) {
  const readPrefix = trackTranscriptPrefix(stream)
  return () => {
    if (!stream.readableEnded) throw new Error('Incomplete transcript read')
    return readPrefix().fingerprint
  }
}

export async function fingerprintTranscript(path, limit, signal, transcriptPrefix) {
  signal?.throwIfAborted()
  const info = await stat(path)
  if (!info.isFile() || info.size > limit) throw new Error('Unsupported transcript size or type')
  const stream = createReadStream(path, { highWaterMark: 256 * 1024, end: limit, signal })
  const digest = trackTranscript(stream)
  const readPrefix = transcriptPrefix && trackTranscriptPrefix(stream, transcriptPrefix.byteLength)
  await finished(stream, { cleanup: true })
  signal?.throwIfAborted()
  if (stream.bytesRead > limit) throw new Error('Transcript exceeds the import limit')
  if (readPrefix) {
    const observed = readPrefix()
    if (!observed.byteLength || observed.byteLength !== transcriptPrefix.byteLength || observed.fingerprint !== transcriptPrefix.fingerprint) {
      throw new Error('Transcript changed since preview metadata was read')
    }
  }
  return digest()
}
