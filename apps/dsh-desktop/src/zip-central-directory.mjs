const ZIP_END_SEARCH_BYTES = 65_557

function zipDirectoryInfo(buffer, fileOffset, maxEntries, format) {
  const minimum = Math.max(0, buffer.length - ZIP_END_SEARCH_BYTES)
  let fallback = -1
  let end = buffer.length - 22
  for (; end >= minimum; end--) {
    if (buffer.readUInt32LE(end) !== 0x06054b50) continue
    if (end + 22 + buffer.readUInt16LE(end + 20) === buffer.length) break
    if (fallback === -1) fallback = end
  }
  if (end < minimum) end = fallback
  if (end < minimum) throw new TypeError(format.missingDirectory)

  const disk = buffer.readUInt16LE(end + 4)
  const centralDisk = buffer.readUInt16LE(end + 6)
  const entriesOnDisk = buffer.readUInt16LE(end + 8)
  const count = buffer.readUInt16LE(end + 10)
  const centralSize = buffer.readUInt32LE(end + 12)
  const centralOffset = buffer.readUInt32LE(end + 16)
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== count || count === 0 || count > maxEntries) {
    throw new TypeError(format.label + ' uses unsupported multi-disk or entry metadata')
  }
  if (centralOffset + centralSize > fileOffset + end) throw new TypeError(format.label + ' central directory is out of bounds')
  return { count, centralOffset, centralSize }
}

function* parseZipDirectory(buffer, { count, centralOffset, centralSize }, format) {
  let offset = 0
  for (let index = 0; index < count; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new TypeError(format.label + ' central directory is malformed')
    }
    const madeBy = buffer.readUInt16LE(offset + 4)
    const flags = buffer.readUInt16LE(offset + 8)
    const compression = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const size = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const externalAttributes = buffer.readUInt32LE(offset + 38)
    const localOffset = buffer.readUInt32LE(offset + 42)
    if ([compressedSize, size, localOffset].includes(0xffffffff)) throw new TypeError(format.unsupportedZip64)
    if ((flags & format.forbiddenFlags) !== 0 || ![0, 8].includes(compression)) throw new TypeError(format.unsupportedEncoding)
    const nameStart = offset + 46
    const nameEnd = nameStart + nameLength
    offset = nameEnd + extraLength + commentLength
    if (offset > buffer.length) throw new TypeError(format.label + ' entry metadata is out of bounds')
    // The caller checks this entry's name, local header, limits and platform
    // policy before the next directory entry is visited.
    yield { rawName: buffer.subarray(nameStart, nameEnd), madeBy, flags, compression, compressedSize, size, externalAttributes, localOffset, centralOffset }
  }
  if (offset !== centralSize) throw new TypeError(format.label + ' central directory length is invalid')
}

/** Yield the physical entries of a single-disk, classic ZIP in directory order. */
export function* zipCentralEntries(buffer, maxEntries, format) {
  const info = zipDirectoryInfo(buffer, 0, maxEntries, format)
  yield* parseZipDirectory(buffer.subarray(info.centralOffset, info.centralOffset + info.centralSize), info, format)
}

/** Read a payload range from a borrowed handle without attaching stream listeners or closing it. */
export async function* readZipChunks(handle, { start = 0, length, chunkBytes = 64 * 1024, signal }) {
  const end = start + length
  for (let position = start; position < end;) {
    signal?.throwIfAborted()
    const buffer = Buffer.allocUnsafe(Math.min(chunkBytes, end - position))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    signal?.throwIfAborted()
    if (bytesRead === 0) return
    position += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

export async function readZipRegion(handle, start, length, format, signal) {
  signal?.throwIfAborted()
  const buffer = Buffer.allocUnsafe(length)
  let received = 0
  while (received < length) {
    const { bytesRead } = await handle.read(buffer, received, length - received, start + received)
    signal?.throwIfAborted()
    if (bytesRead === 0) throw new TypeError(format.label + ' ended while reading its metadata')
    received += bytesRead
  }
  return buffer
}

/** Read only the end record and directory from an already open archive. */
export async function readZipCentralEntries(handle, archiveSize, maxEntries, format, { maxDirectoryBytes, signal }) {
  const tailSize = Math.min(archiveSize, ZIP_END_SEARCH_BYTES)
  const tailStart = archiveSize - tailSize
  const tail = await readZipRegion(handle, tailStart, tailSize, format, signal)
  const info = zipDirectoryInfo(tail, tailStart, maxEntries, format)
  if (info.centralSize > maxDirectoryBytes) throw new TypeError(format.label + ' central directory exceeds its size limit')
  const central = info.centralOffset >= tailStart
    ? tail.subarray(info.centralOffset - tailStart, info.centralOffset - tailStart + info.centralSize)
    : await readZipRegion(handle, info.centralOffset, info.centralSize, format, signal)
  return parseZipDirectory(central, info, format)
}
