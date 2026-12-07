import { createHash } from 'node:crypto';
import { parseGrowthObservationSource } from "../core/growth-observations.js";
import { containsSensitiveMemoryContent } from "../core/schema.js";
import { directGrowthMemoryRequestBody, readExactGrowthEvent } from "./turn-growth-observer.js";
const MAX_REQUEST_BODY_CHARACTERS = 320;
const QUOTED_BODY = /^[「『《〖【>~]/u;
const ROLE_INSTRUCTIONS = /^(?:system|developer|assistant|tool|系统|开发者|助手|工具)\s*[:：]|<\/?(?:system|developer|assistant|tool|system-reminder|skill_content)\b/iu;
function safeBody(content) {
    const normalized = content.normalize('NFKC');
    return [...content].length <= MAX_REQUEST_BODY_CHARACTERS
        && !/[\p{Cc}\p{Cf}]/u.test(content)
        && !QUOTED_BODY.test(content)
        && !ROLE_INSTRUCTIONS.test(normalized)
        && !containsSensitiveMemoryContent(normalized);
}
function readFailure(error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (code === 'SESSION_QUERY_EVENT_NOT_FOUND' || code === 'SESSION_QUERY_SESSION_NOT_FOUND')
        return { kind: 'unusable' };
    if (code === 'SESSION_QUERY_ABORTED')
        return { kind: 'deferred' };
    return { kind: 'retry' };
}
/** Recover the authorized exact request body for this review only. */
export async function readGrowthMemoryRequest(evidence, { readEvent, isAllowed, signal }) {
    const source = parseGrowthObservationSource(evidence);
    if (source?.kind !== 'memory-request')
        return { kind: 'unusable' };
    const canRead = async () => {
        try {
            return !signal?.aborted && await isAllowed() && !signal?.aborted;
        }
        catch {
            return false;
        }
    };
    if (!await canRead())
        return { kind: 'deferred' };
    const sessionId = source.sessionId;
    try {
        const end = await readExactGrowthEvent(readEvent, sessionId, source.seq, source.time, signal);
        if (!await canRead())
            return { kind: 'deferred' };
        if (end?.type !== 'turn/end' || end.data.reason.kind !== 'completed')
            return { kind: 'unusable' };
        const input = await readExactGrowthEvent(readEvent, sessionId, source.inputSeq, source.inputTime, signal);
        if (!await canRead())
            return { kind: 'deferred' };
        if (input?.type !== 'user/message')
            return { kind: 'unusable' };
        const content = directGrowthMemoryRequestBody(input);
        if (content === undefined || !safeBody(content))
            return { kind: 'unusable' };
        const contentDigest = createHash('sha256')
            .update(JSON.stringify(['growth-memory-request-v1', source.sessionId, source.inputSeq, source.inputTime, content]))
            .digest('hex');
        return { kind: 'ready', content, contentDigest };
    }
    catch (error) {
        return signal?.aborted ? { kind: 'deferred' } : readFailure(error);
    }
}
/** Process one due source using the existing idle lease and the ledger's atomic publication. */
export function createIdleGrowthMemoryReview({ readEvent, next, verify, hasSourceAccess, finish, signal, }) {
    let running = false;
    return async (allowsIdleWork) => {
        if (running || signal?.aborted)
            return false;
        running = true;
        try {
            const work = await next();
            if (work === undefined || signal?.aborted)
                return false;
            const canProcess = async () => !signal?.aborted && await allowsIdleWork()
                && !signal?.aborted && await verify(work) && !signal?.aborted;
            if (!await hasSourceAccess(work)) {
                if (!await canProcess() || await hasSourceAccess(work) || signal?.aborted)
                    return false;
                return await finish(work, { kind: 'unusable' });
            }
            const isAllowed = async () => await canProcess() && await hasSourceAccess(work) && !signal?.aborted;
            const evidence = await readGrowthMemoryRequest(work.source, { readEvent, isAllowed, signal });
            if (evidence.kind === 'deferred' || !await isAllowed())
                return false;
            const decision = evidence.kind === 'ready' ? { kind: 'ready', contentDigest: evidence.contentDigest } : evidence;
            return await finish(work, decision);
        }
        catch {
            return false;
        }
        finally {
            running = false;
        }
    };
}
