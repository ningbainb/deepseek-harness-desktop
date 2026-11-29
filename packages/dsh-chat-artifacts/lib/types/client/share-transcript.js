import { redactShareText } from "../core/share-text.js";
const turnStatus = {
    completed: 'completed', aborted: 'interrupted', interrupted: 'interrupted', blocked: 'blocked',
    error: 'failed', 'max-tokens': 'limited', forked: 'forked',
};
function toolRows(output, block, seq, turn) {
    const text = /^[\w.-]{1,100}$/u.test(block.name) ? redactShareText(block.name) : undefined;
    if ('kind' in block) {
        if (block.callTime !== null)
            output.push({ seq, row: { kind: 'toolStarted', time: block.callTime, text, turn } });
        const denied = /denied|rejected|forbidden|disallowed/iu.test(block.error?.code ?? '');
        output.push({ seq: block.seq, row: {
                kind: !block.isError ? 'toolCompleted' : denied ? 'toolRejected' : 'toolFailed',
                time: block.time, turn, text, durationMs: block.callTime === null ? undefined : Math.max(0, block.time - block.callTime),
            } });
    }
    else if (block.phase === 'start') {
        output.push({ seq, row: { kind: 'toolStarted', time: block.time, turn, text } });
    }
    for (const child of block.subCalls)
        toolRows(output, child, seq, turn);
}
/** The Chat target has already applied replacements, compaction and visibility. */
export function shareTranscript(snapshot, singleMessage) {
    const output = [];
    let size = 0;
    const redact = (text) => {
        size += text.length;
        if (size > 8_000_000)
            throw new RangeError('Share text exceeds local preview limit');
        return redactShareText(text);
    };
    for (const untyped of snapshot.nodes.values()) {
        if (untyped.visibility !== 'visible')
            continue;
        const node = untyped;
        const turn = node.location.kind === 'step' || node.location.kind === 'turn' ? node.location.turn.turn : undefined;
        if (node.kind === 'assistant-step') {
            const message = node.data.finalNode;
            if (!message || singleMessage !== undefined && singleMessage !== message.messageId)
                continue;
            const text = node.data.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('\n');
            if (text.trim())
                output.push({ seq: message.seq, messageId: message.messageId,
                    row: { kind: 'assistant', time: message.time, text: redact(text), turn } });
        }
        else if (singleMessage === undefined && (node.kind === 'user' || node.kind === 'steering')) {
            const message = node.data;
            const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
            if (text.trim())
                output.push({ seq: message.seq, messageId: message.messageId,
                    row: { kind: 'user', time: message.time, text: redact(text), turn } });
        }
        else if (singleMessage === undefined && node.kind === 'tool-call' && turn !== undefined) {
            toolRows(output, node.data.root, node.anchorSeq, turn);
        }
    }
    if (singleMessage === undefined) {
        for (const [turn, info] of snapshot.timeline.turns) {
            if (info.start)
                output.push({ seq: info.start.seq, row: { kind: 'started', time: info.start.time, turn } });
            if (info.end) {
                const kind = turnStatus[info.end.data.reason.kind];
                if (kind)
                    output.push({ seq: info.end.seq, row: { kind, time: info.end.time, turn,
                            durationMs: info.start ? Math.max(0, info.end.time - info.start.time) : undefined } });
            }
        }
    }
    return output.sort((a, b) => a.seq - b.seq || a.row.time - b.row.time);
}
export function selectShareRows(rows, first, last) {
    return rows.filter(entry => entry.seq >= first && entry.seq <= last).map(entry => entry.row);
}
