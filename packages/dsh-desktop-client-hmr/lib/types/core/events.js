export function parseFrame(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return { kind: 'invalid' };
    const record = value;
    if (record.type === 'graph') {
        return typeof record.graph === 'object' && record.graph !== null && !Array.isArray(record.graph)
            ? { kind: 'frame', frame: { type: 'graph', graph: record.graph } } : { kind: 'invalid' };
    }
    if (record.type === 'rebuilt') {
        return typeof record.id === 'string' && record.id.length > 0 && typeof record.rev === 'string' && record.rev.length > 0
            ? { kind: 'frame', frame: { type: 'rebuilt', id: record.id, rev: record.rev } } : { kind: 'invalid' };
    }
    return { kind: typeof record.type === 'string' ? 'unknown' : 'invalid' };
}
import { createEventStreamDecoder } from "./sse-stream.js";
export const HMR_STREAM_OPTIONS = { eventType: 'message', maxFrameChars: 1024 * 1024 };
export function createSseDecoder(receive) {
    return createEventStreamDecoder(data => receive(data), HMR_STREAM_OPTIONS);
}
