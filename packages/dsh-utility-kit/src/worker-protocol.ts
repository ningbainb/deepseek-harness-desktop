import type { ZipEncoding } from './archive.ts'
import type { ArtifactEntry } from './paths.ts'
import type { VolumeManifest } from './volumes.ts'

export interface Book {
  title: string
  author?: string
  language?: string
  chapters: { title: string; body: string }[]
}

export type Work =
  | { kind: 'zip'; files: ArtifactEntry[]; name: string }
  | { kind: 'unzip'; bytes: Uint8Array<ArrayBuffer>; encoding: ZipEncoding }
  | { kind: 'split'; name: string; bytes: Uint8Array<ArrayBuffer>; volumeMiB: number }
  | { kind: 'join'; manifest: VolumeManifest; parts: Uint8Array<ArrayBuffer>[] }
  | { kind: 'epub'; book: Book; name: string }
  | { kind: 'qr-generate'; text: string; name: string }
  | { kind: 'qr-recognize'; bytes: Uint8Array<ArrayBuffer> }

export type WorkReply = { files: ArtifactEntry[]; decoded?: string[] } | { error: string }

export function inputBuffers(work: Work): ArrayBuffer[] {
  switch (work.kind) {
    case 'zip': return artifactBuffers(work.files)
    case 'unzip': case 'split': case 'qr-recognize': return [work.bytes.buffer]
    case 'join': return work.parts.map(part => part.buffer)
    default: return []
  }
}

export function artifactBuffers(files: readonly ArtifactEntry[]): ArrayBuffer[] {
  return files.flatMap(file => file.bytes ? [file.bytes.buffer] : [])
}
