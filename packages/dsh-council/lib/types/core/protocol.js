export const councilCommand = 'council';
export const councilUsageService = 'communityCouncilUsage';
const cardPrefix = 'dsh-council:v1\n';
const cardLimit = 30_000;
const maxQuestion = 6000;
export const memberLimit = 3;
const modes = new Set(['quick', 'deep', 'debate']);
export function seatsFor(mode) {
    return mode === 'debate' ? 2 : memberLimit;
}
export function validRoute(route) {
    return /^[a-z\d][a-z\d._:@-]{0,127}$/iu.test(route.provider)
        && /^[a-z\d][a-z\d._:/@-]{0,199}$/iu.test(route.model);
}
export function routeKey(route) {
    return route.provider + '/' + route.model;
}
export function parseCouncilInput(source) {
    let question = source.trim();
    let mode = 'quick';
    const first = question.split(/\s/u, 1)[0]?.toLowerCase();
    if (modes.has(first)) {
        mode = first;
        question = question.slice(first.length).trimStart();
    }
    let routes;
    if (question.startsWith('--models')) {
        const match = /^--models\s+([^\s]+)\s+--\s+/u.exec(question);
        if (!match)
            return undefined;
        const entries = match[1].split(',');
        if (entries.length > seatsFor(mode))
            return undefined;
        routes = entries.map(entry => {
            const split = entry.indexOf('/');
            return { provider: entry.slice(0, split), model: entry.slice(split + 1) };
        });
        if (entries.some(entry => !entry.includes('/')) || !routes.every(validRoute))
            return undefined;
        if (new Set(routes.map(routeKey)).size !== routes.length)
            return undefined;
        question = question.slice(match[0].length);
    }
    else if (question.startsWith('-- ')) {
        question = question.slice(3);
    }
    return question && question.length <= maxQuestion ? { mode, question, ...(routes ? { routes } : {}) } : undefined;
}
export function jsonObject(text) {
    try {
        const raw = text.replace(/^ *\x60{3}(?:json)?\s*|\s*\x60{3} *$/giu, '').trim();
        const value = JSON.parse(raw);
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    }
    catch {
        return undefined;
    }
}
export function statementList(value) {
    return Array.isArray(value) ? value.filter((line) => typeof line === 'string' && !!line.trim())
        .slice(0, 6).map(line => line.trim().slice(0, 600)) : [];
}
function validId(value) {
    return value === 'A' || value === 'B' || value === 'C';
}
function textValue(value, limit) {
    return typeof value === 'string' && value.length > 0 && value.length <= limit;
}
/** The SDK persists the command outcome and the keyed renderer reconstructs it on replay. */
export function encodeCouncilResult(result) {
    return cardPrefix + JSON.stringify(result);
}
export function decodeCouncilResult(text) {
    if (!text?.startsWith(cardPrefix) || text.length > cardLimit)
        return undefined;
    const value = jsonObject(text.slice(cardPrefix.length));
    if (!value || !modes.has(value.mode) || !textValue(value.conclusion, 4500))
        return undefined;
    const { consensus, differences, proposals, reviews, singleModel, synthesized, unavailable } = value;
    if (!Array.isArray(consensus) || !Array.isArray(differences) || !Array.isArray(proposals) || !Array.isArray(reviews)
        || typeof singleModel !== 'boolean' || typeof synthesized !== 'boolean' || !Number.isSafeInteger(unavailable))
        return undefined;
    if ([consensus, differences].some(lines => lines.length > 6 || !lines.every(line => textValue(line, 600)))
        || proposals.length < 1 || proposals.length > memberLimit || reviews.length > memberLimit)
        return undefined;
    if (!proposals.every(p => p && validId(p.id) && ['member', 'red', 'blue'].includes(p.role) && textValue(p.text, 2400)))
        return undefined;
    const ids = new Set(proposals.map(proposal => proposal.id));
    if (ids.size !== proposals.length || !reviews.every(r => r && ids.has(r.from) && Array.isArray(r.ranking)
        && r.ranking.length <= memberLimit && r.ranking.every((id) => validId(id) && ids.has(id))
        && textValue(r.text, 1700)))
        return undefined;
    if (unavailable < 0 || unavailable > 7)
        return undefined;
    return value;
}
