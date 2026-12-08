import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useState } from 'react';
import css from './memory.module.css';
const evidenceCache = new Map();
const CACHE_TTL_MS = 4_000;
async function loadTurnEvidence(sessionId, signal, bypassCache = false) {
    const cached = evidenceCache.get(sessionId);
    if (!bypassCache && cached && Object.keys(cached.turns).length > 0 && Date.now() - cached.at < CACHE_TTL_MS) {
        return cached.turns;
    }
    const response = await fetch(`/api/dsh-memory/turn-evidence?sessionId=${encodeURIComponent(sessionId)}`, {
        signal,
        cache: 'no-store',
    });
    if (!response.ok)
        return {};
    const data = await response.json();
    const turns = data?.ok && data.turns && typeof data.turns === 'object' ? data.turns : {};
    if (Object.keys(turns).length > 0) {
        evidenceCache.set(sessionId, { at: Date.now(), turns });
        while (evidenceCache.size > 32) {
            const oldest = evidenceCache.keys().next().value;
            if (oldest !== undefined)
                evidenceCache.delete(oldest);
        }
    }
    return turns;
}
function isZhDocument() {
    return typeof document === 'undefined' || !document.documentElement.lang.toLowerCase().startsWith('en');
}
function scopeLabel(scope, zh) {
    if (scope === 'global')
        return zh ? '全局' : 'Global';
    if (scope === 'workspace')
        return zh ? '工作区' : 'Workspace';
    return zh ? '当前会话' : 'Session';
}
/**
 * Renders a whisper-quiet, verifiable reuse evidence pill below assistant turns
 * that actually applied saved local memories or invoked skills. Renders nothing
 * when no memory or skill was reused.
 */
export function TurnReuseEvidence({ sessionId, turn }) {
    const turnNumber = typeof turn?.turn === 'number' ? turn.turn : undefined;
    const isSettled = turn?.finished === true
        || turn?.endedAt !== undefined
        || turn?.status === 'done'
        || turn?.status === 'idle'
        || turn?.status === 'completed';
    const turnPhase = `${turn?.status ?? ''}:${turn?.endedAt ?? ''}:${String(turn?.finished ?? '')}`;
    const [record, setRecord] = useState(null);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (!sessionId || turnNumber === undefined) {
            setRecord(null);
            return;
        }
        const controller = new AbortController();
        let retryTimer;
        const read = async (bypassCache, allowRetry) => {
            try {
                const turns = await loadTurnEvidence(sessionId, controller.signal, bypassCache);
                if (controller.signal.aborted)
                    return;
                const hit = turns[String(turnNumber)];
                if (hit && (hit.memories.length > 0 || hit.skills.length > 0)) {
                    setRecord(hit);
                    return;
                }
                setRecord(null);
                if (allowRetry) {
                    retryTimer = setTimeout(() => { void read(true, false); }, 1_800);
                }
            }
            catch {
                if (!controller.signal.aborted)
                    setRecord(null);
            }
        };
        void read(isSettled, true);
        return () => {
            controller.abort();
            if (retryTimer !== undefined)
                clearTimeout(retryTimer);
        };
    }, [sessionId, turnNumber, turnPhase, isSettled]);
    if (!record)
        return null;
    const zh = isZhDocument();
    const parts = [];
    if (record.memories.length > 0) {
        parts.push(zh ? `参考了 ${record.memories.length} 条本机记忆` : `Used ${record.memories.length} local ${record.memories.length === 1 ? 'memory' : 'memories'}`);
    }
    if (record.skills.length > 0) {
        const names = record.skills.map(name => `/${name}`).join('、');
        parts.push(record.memories.length > 0
            ? (zh ? `技能 ${names}` : `skill ${names}`)
            : (zh ? `使用了技能 ${names}` : `Used skill ${names}`));
    }
    return (_jsxs("div", { className: css.reuseEvidence, "data-dsh-turn-reuse": turnNumber, children: [_jsxs("button", { type: "button", className: css.reuseChip, "aria-expanded": open, onClick: () => { setOpen(value => !value); }, children: [_jsx("svg", { className: css.reuseIcon, width: "13", height: "13", viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.4", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: "M4.5 2.5h7a1 1 0 0 1 1 1v10l-4.5-2.7-4.5 2.7v-10a1 1 0 0 1 1-1Z" }) }), _jsx("span", { children: parts.join(' · ') }), _jsx("svg", { className: css.reuseChevron, "data-open": open || undefined, width: "11", height: "11", viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: "M3 4.5 6 7.5 9 4.5" }) })] }), open && (_jsxs("div", { className: css.reuseDetail, role: "region", "aria-label": zh ? '复用证据明细' : 'Verifiable reuse evidence', children: [record.skills.length > 0 && (_jsxs("div", { className: css.reuseGroup, children: [_jsx("span", { className: css.reuseGroupLabel, children: zh ? '本次用到的技能' : 'Applied skills' }), _jsx("div", { className: css.reusePillRow, children: record.skills.map(skill => (_jsxs("code", { className: css.reuseSkillTag, children: ["/", skill] }, skill))) })] })), record.memories.length > 0 && (_jsxs("div", { className: css.reuseGroup, children: [_jsx("span", { className: css.reuseGroupLabel, children: zh ? '本次参考的本机记忆' : 'Applied local memories' }), _jsx("ul", { className: css.reuseMemoryList, children: record.memories.map(item => (_jsxs("li", { className: css.reuseMemoryItem, children: [_jsx("span", { className: css.reuseScopeBadge, children: scopeLabel(item.scope, zh) }), _jsx("span", { className: css.reuseMemoryText, children: item.preview }), _jsx("time", { className: css.reuseMemoryTime, dateTime: new Date(item.updatedAt).toISOString(), children: new Date(item.updatedAt).toLocaleDateString() })] }, `${item.id}-${item.updatedAt}`))) })] }))] }))] }));
}
