/** Yield the physical entries of a single-disk, classic ZIP in directory order. */
export function* zipCentralEntries(buffer, maxEntries, format) {
  // The 22-byte end record can precede up to 65,535 bytes of archive comment.
  const minimum = Math.max(0, buffer.length - 65_557)
  let end = buffer.length - 22
  while (end >= minimum && buffer.readUInt32LE(end) !== 0x06054b50) end--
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
  if (centralOffset + centralSize > end) throw new TypeError(format.label + ' central directory is out of bounds')

  let offset = centralOffset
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
  if (offset !== centralOffset + centralSize) throw new TypeError(format.label + ' central directory length is invalid')
}
