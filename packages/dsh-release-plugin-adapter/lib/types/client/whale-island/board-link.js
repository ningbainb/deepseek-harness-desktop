import { isObject } from "../../core/island.js";
export function boardLink(ctx) {
    try {
        const connect = ctx.get('workspaceTaskNotes');
        if (typeof connect !== 'function')
            return;
        const link = connect();
        if (!isObject(link) || typeof link.workspaceId !== 'string' || !link.workspaceId.trim())
            return;
        if (['list', 'current', 'create', 'next', 'append', 'open', 'subscribe'].every(k => typeof link[k] === 'function')) {
            return link;
        }
    }
    catch { /* Optional on legacy hosts and while the board is disabled. */ }
}
/** Pending means the board accepted an edit, but a durable receipt is missing. Never auto-retry. */
export function boardFailure(error) {
    const code = isObject(error) ? error.code : undefined;
    switch (code) {
        case 'busy':
        case 'pending':
        case 'full':
        case 'changed':
        case 'invalid': return code;
        default: return 'unavailable';
    }
}
