import { createHash } from 'node:crypto'
import { leaf, MAX_ARCHIVE_BYTES, type ArtifactEntry } from './paths.ts'

const MIB = 1024 * 1024
const MAX_VOLUMES = Math.ceil(MAX_ARCHIVE_BYTES / MIB)
export const MANIFEST = 'volumes.json'
export const MAX_MANIFEST_BYTES = 16 * 1024

interface Part {
  name: string
  bytes: number
  sha256: string
}

export interface VolumeManifest {
  format: 'dsh-zip-volumes-v1'
  archive: Part
  parts: Part[]
}

function partName(index: number): string {
  return `part-${String(index + 1).padStart(3, '0')}.bin`
}

function describe(name: string, bytes: Uint8Array): Part {
  return { name, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
}

export function splitVolumes(name: string, bytes: Uint8Array<ArrayBuffer>, volumeMiB: number): ArtifactEntry[] {
  if (!Number.isInteger(volumeMiB) || volumeMiB < 1 || volumeMiB > 16) throw new Error('Volume size must be 1 to 16 MiB.')
  if (!bytes.byteLength || bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error('ZIP size is outside the supported range.')
  const manifest: VolumeManifest = { format: 'dsh-zip-volumes-v1', archive: describe(leaf(name, '.zip'), bytes), parts: [] }
  const files: ArtifactEntry[] = []
  const size = volumeMiB * MIB
  for (let offset = 0; offset < bytes.byteLength; offset += size) {
    const part = bytes.slice(offset, offset + size)
    const path = partName(files.length)
    files.push({ path, bytes: part })
    manifest.parts.push(describe(path, part))
  }
  return [{ path: MANIFEST, bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) }, ...files]
}

function validPart(value: unknown): value is Part {
  if (!value || typeof value !== 'object') return false
  const part = value as Partial<Part>
  return typeof part.name === 'string' && typeof part.bytes === 'number' && Number.isSafeInteger(part.bytes)
    && part.bytes > 0 && part.bytes <= MAX_ARCHIVE_BYTES && typeof part.sha256 === 'string'
    && /^[a-f0-9]{64}$/u.test(part.sha256)
}

export function parseManifest(bytes: Uint8Array): VolumeManifest {
  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error('ZIP volume manifest is too large.')
  let manifest: VolumeManifest | null
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as VolumeManifest | null
  } catch {
    throw new Error('Invalid ZIP volume manifest.')
  }
  if (manifest?.format !== 'dsh-zip-volumes-v1' || !validPart(manifest.archive) || !Array.isArray(manifest.parts)
    || !manifest.parts.length || manifest.parts.length > MAX_VOLUMES
    || manifest.parts.some((part, index) => !validPart(part) || part.name !== partName(index) || part.bytes > 16 * MIB)
    || manifest.parts.reduce((sum, part) => sum + part.bytes, 0) !== manifest.archive.bytes) {
    throw new Error('Invalid ZIP volume manifest.')
  }
  leaf(manifest.archive.name, '.zip')
  return {
    format: manifest.format,
    archive: { name: manifest.archive.name, bytes: manifest.archive.bytes, sha256: manifest.archive.sha256 },
    parts: manifest.parts.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
  }
}

export function joinVolumes(manifest: VolumeManifest, parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  if (parts.length !== manifest.parts.length) throw new Error('Missing ZIP volumes.')
  const bytes = new Uint8Array(manifest.archive.bytes)
  let offset = 0
  for (const [index, part] of parts.entries()) {
    const expected = manifest.parts[index]!
    if (part.byteLength !== expected.bytes || describe(expected.name, part).sha256 !== expected.sha256) {
      throw new Error(`ZIP volume failed verification (${expected.name}).`)
    }
    bytes.set(part, offset)
    offset += part.byteLength
  }
  if (describe(manifest.archive.name, bytes).sha256 !== manifest.archive.sha256) throw new Error('Reassembled ZIP failed verification.')
  return bytes
}
