export type Frame = { type: 'graph'; graph: object } | { type: 'rebuilt'; id: string; rev: string }
export type ParsedFrame = { kind: 'frame'; frame: Frame } | { kind: 'invalid' | 'unknown' }

export function parseFrame(value: unknown): ParsedFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { kind: 'invalid' }
  const record = value as Record<string, unknown>
  if (record.type === 'graph') {
    return typeof record.graph === 'object' && record.graph !== null && !Array.isArray(record.graph)
      ? { kind: 'frame', frame: { type: 'graph', graph: record.graph } } : { kind: 'invalid' }
  }
  if (record.type === 'rebuilt') {
    return typeof record.id === 'string' && record.id.length > 0 && typeof record.rev === 'string' && record.rev.length > 0
      ? { kind: 'frame', frame: { type: 'rebuilt', id: record.id, rev: record.rev } } : { kind: 'invalid' }
  }
  return { kind: typeof record.type === 'string' ? 'unknown' : 'invalid' }
}
import { createEventStreamDecoder } from './sse-stream.ts'

export const HMR_STREAM_OPTIONS = { eventType: 'message', maxFrameChars: 1024 * 1024 } as const


export function createSseDecoder(receive: (data: string) => void) {
  return createEventStreamDecoder(data => receive(data), HMR_STREAM_OPTIONS)
}
