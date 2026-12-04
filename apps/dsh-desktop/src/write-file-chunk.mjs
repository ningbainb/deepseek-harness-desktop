/** Complete an already-open file write before asking the reader for another chunk. */
export async function writeFileChunk(handle, chunk, signal) {
  let offset = 0
  while (offset < chunk.byteLength) {
    signal?.throwIfAborted()
    const { bytesWritten } = await handle.write(chunk.subarray(offset))
    if (!Number.isInteger(bytesWritten) || bytesWritten < 1 || bytesWritten > chunk.byteLength - offset) {
      throw new Error('file write did not make valid progress')
    }
    offset += bytesWritten
  }
}
