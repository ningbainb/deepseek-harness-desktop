import { isSafeMemoryId } from "./schema.js";
export const TURN_CANDIDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
export function parseTurnSource(key) {
    let value;
    try {
        value = JSON.parse(key);
    }
    catch {
        return undefined;
    }
    if (!Array.isArray(value) || value.length !== 3)
        return undefined;
    const [sessionId, seq, time] = value;
    if (!isSafeMemoryId(sessionId) || !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(time) || time < 0)
        return undefined;
    return { sessionId, seq, time };
}
