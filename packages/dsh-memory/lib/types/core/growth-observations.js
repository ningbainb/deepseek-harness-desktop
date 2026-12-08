import { isSafeMemoryId } from "./schema.js";
export const DEFAULT_GROWTH_OBSERVATION_STATE = {
    mode: 'off', revision: 0, corrections: 0, memoryRequests: 0,
};
export function growthCaptureRetryDelay(attempt) {
    return Math.min(1_000 * 2 ** attempt, 60_000);
}
function isPosition(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function parseGrowthObservationSource(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const { workspaceId, sessionId, seq, time, inputSeq, inputTime, kind } = value;
    if (!isSafeMemoryId(sessionId) || (workspaceId !== undefined && !isSafeMemoryId(workspaceId))
        || !isPosition(seq) || !isPosition(time) || !isPosition(inputSeq) || !isPosition(inputTime)
        || inputSeq >= seq || inputTime > time || (kind !== 'correction' && kind !== 'memory-request'))
        return undefined;
    return { workspaceId, sessionId, seq, time, inputSeq, inputTime, kind };
}
export function parseGrowthCaptureReference(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const { source, startSeq, startTime, turn, inputDigest } = value;
    const item = parseGrowthObservationSource(source);
    if (!item || !isPosition(startSeq) || startSeq >= item.inputSeq || !isPosition(startTime) || startTime > item.inputTime
        || !isPosition(turn) || typeof inputDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(inputDigest))
        return undefined;
    return { source: item, startSeq, startTime, turn, inputDigest };
}
