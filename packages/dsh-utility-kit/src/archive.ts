import type { Entry, FileEntry } from '@zip.js/zip.js'
import { MAX_ARCHIVE_BYTES, MAX_ENTRIES, MAX_INPUT_BYTES, requireDistinctPaths, safePath, type ArtifactEntry } from './paths.ts'

export type ZipEncoding = 'auto' | 'gb18030' | 'cp437'

export async function packZip(files: readonly ArtifactEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  if (!files.length || files.length > MAX_ENTRIES || files.reduce((sum, file) => sum + (file.bytes?.byteLength ?? 0), 0) > MAX_INPUT_BYTES) {
    throw new Error('ZIP needs 1 to 128 entries and at most 32 MiB of input.')
  }
  requireDistinctPaths(files.map(({ path, bytes }) => ({ path, directory: !bytes })))
  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate')
  const chunks: Uint8Array[] = []
  let size = 0
  let failure: Error | undefined
  const writer = new Zip((error, chunk) => {
    if (error) { failure = error; return }
    size += chunk.byteLength
    if (size > MAX_ARCHIVE_BYTES) failure = new Error('Generated ZIP exceeds the output limit.')
    else chunks.push(chunk)
  })
  for (const file of files) {
    const path = safePath(file.path)
    const entry = file.bytes ? new ZipDeflate(path, { level: 5 }) : new ZipPassThrough(`${path}/`)
    writer.add(entry)
    entry.push(file.bytes ?? new Uint8Array(), true)
    if (failure) throw failure
  }
  writer.end()
  if (failure) throw failure
  const archive = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    archive.set(chunk, offset)
    offset += chunk.byteLength
  }
  return archive
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const gb18030 = new TextDecoder('gb18030', { fatal: true })

function decodeLegacy(encoding: ZipEncoding, bytes: Uint8Array, label: string, type: string): string | undefined {
  if (type !== 'filename') return
  if (label === 'utf-8' || label === 'utf8') return utf8.decode(bytes)
  if (encoding === 'cp437') return
  if (encoding === 'gb18030') return gb18030.decode(bytes)
  try { return utf8.decode(bytes) } catch { /* Try legacy Chinese. */ }
  try { return gb18030.decode(bytes) } catch { /* Let zip.js decode CP437. */ }
}

async function readEntry(entry: FileEntry): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(entry.uncompressedSize)
  let offset = 0
  await entry.getData(new WritableStream<Uint8Array>({
    write(chunk) {
      if (offset + chunk.byteLength > bytes.byteLength) throw new Error('ZIP entry expanded beyond its declared size.')
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    },
  }), { checkCrc32: true, checkLocalFilename: true, checkOverlappingEntry: true, useWebWorkers: false })
  if (hasUnixLinkData(entry.localDirectory)) throw new Error('ZIP links and special entries are not supported.')
  if (offset !== bytes.byteLength) throw new Error('ZIP entry size does not match its header.')
  return bytes
}

function hasUnixLinkData(header: { extraFieldPkwareUnix?: { data: Uint8Array } } | undefined): boolean {
  // The fixed PKWARE Unix fields are timestamps and IDs. The optional payload describes links or devices.
  return (header?.extraFieldPkwareUnix?.data.byteLength ?? 0) > 12
}

export async function unpackZip(bytes: Uint8Array<ArrayBuffer>, encoding: ZipEncoding): Promise<ArtifactEntry[]> {
  if (!bytes.byteLength || bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error('ZIP exceeds the archive size limit.')
  const { Uint8ArrayReader, ZipReader } = await import('@zip.js/zip.js')
  const reader = new ZipReader(new Uint8ArrayReader(bytes))
  try {
    let total = 0
    const entries: { path: string; entry: Entry }[] = []
    for await (const entry of reader.getEntriesGenerator({
      strictness: 'strict', filenameValidation: 'strict',
      ...(encoding === 'auto' ? {} : { filenameEncoding: encoding }),
      decodeText: (value, label, type) => decodeLegacy(encoding, value, label, type),
    })) {
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      const ordinary = entry.directory ? 0o040000 : 0o100000
      if (entry.symlink || (type !== 0 && type !== ordinary) || (entry.externalFileAttributes & 0x400)
        || hasUnixLinkData(entry)) throw new Error('ZIP links and special entries are not supported.')
      if (entry.encrypted || ![0, 8].includes(entry.compressionMethod)) throw new Error('Unsupported ZIP encryption or compression.')
      const path = safePath(entry.directory ? entry.filename.replace(/[\\/]$/u, '') : entry.filename)
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
        || (entry.directory && entry.uncompressedSize !== 0)) throw new Error('Invalid ZIP entry size.')
      total += entry.uncompressedSize
      if (entries.length >= MAX_ENTRIES || total > MAX_INPUT_BYTES) throw new Error('ZIP exceeds 128 entries or 32 MiB extracted.')
      entries.push({ path, entry })
    }
    requireDistinctPaths(entries.map(({ path, entry }) => ({ path, directory: entry.directory })))
    const files: ArtifactEntry[] = []
    for (const { path, entry } of entries) files.push(entry.directory ? { path } : { path, bytes: await readEntry(entry) })
    return files
  } finally {
    await reader.close()
  }
}
