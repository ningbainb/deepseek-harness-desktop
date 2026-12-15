import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { postLocalSearch } from "./local-search-api.js";
import styles from './memory.module.css';
let dialogOpen = false;
const listeners = new Set();
function subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
function setDialogOpen(next) {
    if (dialogOpen === next)
        return;
    dialogOpen = next;
    for (const listener of listeners)
        listener();
}
export function openQuickSearch() {
    setDialogOpen(true);
}
export function toggleQuickSearch() {
    setDialogOpen(!dialogOpen);
}
function SearchGlyph() {
    return (_jsxs("svg", { width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: [_jsx("circle", { cx: "11", cy: "11", r: "7" }), _jsx("path", { d: "m20 20-3.5-3.5" })] }));
}
function KnowledgeExcerpt({ t, hit }) {
    const [copyState, setCopyState] = useState('idle');
    const source = [hit.path, ...(hit.headings?.length ? hit.headings : [hit.title])]
        .filter((part, index, parts) => part && part !== parts[index - 1]).join(' / ');
    useEffect(() => {
        if (copyState !== 'copied')
            return;
        const timer = setTimeout(() => setCopyState('idle'), 1800);
        return () => clearTimeout(timer);
    }, [copyState]);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(hit.excerpt + '\n\n' + source);
            setCopyState('copied');
        }
        catch {
            setCopyState('failed');
        }
    };
    return (_jsxs("li", { className: styles.knowledgeExcerpt, children: [_jsxs("div", { className: styles.citationRow, children: [_jsx("strong", { children: source }), _jsx("button", { type: "button", className: styles.button, onClick: () => void copy(), "aria-live": "polite", children: t(copyState === 'copied' ? 'search.copied' : 'search.copyCitation') })] }), _jsx("p", { className: styles.quickHitExcerpt, children: hit.excerpt }), copyState === 'failed' && _jsx("span", { className: styles.error, role: "alert", children: t('search.copyError') })] }));
}
// This component is keyed by workspace and query so that a scope change
// immediately removes old excerpts, even before the next request starts.
function KnowledgeResults({ t, workspaceId, query }) {
    const [hits, setHits] = useState();
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const timer = setTimeout(() => {
            void postLocalSearch('knowledge', { workspaceId, query, limit: 8 }, signal)
                .then(result => { if (!signal.aborted)
                setHits(result.hits); })
                .catch(() => { if (!signal.aborted)
                setHits(null); });
        }, 160);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [workspaceId, query]);
    if (hits === null)
        return _jsx("p", { className: styles.error, role: "alert", children: t('search.knowledgeError') });
    if (!hits)
        return _jsxs("p", { className: styles.muted, role: "status", children: [t('search.kbSectionTitle'), " \u00B7 ", t('settings.loading')] });
    if (!hits.length)
        return _jsx("p", { className: styles.muted, children: t('search.knowledgeEmpty') });
    return (_jsxs("details", { className: styles.knowledgeGroup, open: true, children: [_jsxs("summary", { children: [t('search.kbSectionTitle'), " \u00B7 ", hits.length] }), _jsx("ul", { className: styles.searchHits, "aria-label": t('search.kbSectionTitle'), children: hits.map(hit => _jsx(KnowledgeExcerpt, { hit: hit, t: t }, hit.id)) })] }));
}
export function QuickSearchDialog({ t, onOpenSession }) {
    const open = useSyncExternalStore(subscribe, () => dialogOpen, () => false);
    const dialog = useRef(null);
    const inputRef = useRef(null);
    const [query, setQuery] = useState('');
    const [workspaceId, setWorkspaceId] = useState('');
    const [status, setStatus] = useState();
    const [hits, setHits] = useState();
    const [progress, setProgress] = useState('idle');
    const [error, setError] = useState(false);
    useEffect(() => {
        const node = dialog.current;
        if (!node)
            return;
        if (open && !node.open) {
            node.showModal();
            inputRef.current?.focus();
        }
        else if (!open && node.open) {
            node.close();
        }
    }, [open]);
    useEffect(() => {
        if (!open)
            return;
        const controller = new AbortController();
        void postLocalSearch('status', { workspaceId: workspaceId || undefined }, controller.signal)
            .then(next => { if (!controller.signal.aborted)
            setStatus(next); })
            .catch(() => { });
        return () => controller.abort();
    }, [open, workspaceId]);
    useEffect(() => {
        if (!open)
            return;
        const trimmed = query.trim();
        setHits(undefined);
        setError(false);
        setProgress(trimmed ? 'loading' : 'idle');
        if (!trimmed)
            return;
        const controller = new AbortController();
        const filter = { workspaceId: workspaceId || undefined };
        const { signal } = controller;
        let timer;
        const search = async (waitForIndex = false) => {
            try {
                if (waitForIndex) {
                    const snapshot = await postLocalSearch('status', filter, signal);
                    if (signal.aborted)
                        return;
                    setStatus(snapshot);
                    if (snapshot.indexing) {
                        timer = setTimeout(() => { void search(true); }, 2500);
                        return;
                    }
                }
                const result = await postLocalSearch('sessions', {
                    ...filter, query: trimmed, limit: 20,
                }, signal);
                if (signal.aborted)
                    return;
                setHits(result.hits);
                setProgress(result.indexing ? 'indexing' : 'idle');
                if (result.indexing)
                    timer = setTimeout(() => { void search(true); }, 2500);
            }
            catch {
                if (signal.aborted)
                    return;
                setError(true);
                setProgress('idle');
            }
        };
        timer = setTimeout(() => { void search(); }, 160);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [open, query, workspaceId]);
    if (!open)
        return null;
    return (_jsxs("dialog", { ref: dialog, className: styles.quickDialog, "data-dsh-quick-search-dialog": "true", "aria-label": t('search.quickOpen'), onClose: () => setDialogOpen(false), onClick: event => {
            if (event.target === event.currentTarget)
                setDialogOpen(false);
        }, children: [_jsxs("header", { className: styles.quickHeader, children: [_jsxs("div", { className: styles.quickSearchBox, children: [_jsx(SearchGlyph, {}), _jsx("input", { ref: inputRef, type: "search", value: query, maxLength: 1200, "aria-label": t('search.history'), placeholder: t('search.quickPlaceholder'), onChange: event => setQuery(event.target.value) })] }), _jsx("button", { type: "button", className: styles.button, onClick: () => setDialogOpen(false), children: t('search.close') })] }), _jsxs("div", { className: styles.quickControls, children: [_jsxs("select", { "aria-label": t('settings.workspace'), value: workspaceId, onChange: event => setWorkspaceId(event.target.value), children: [_jsx("option", { value: "", children: t('search.allWorkspaces') }), status?.workspaces.map(ws => _jsx("option", { value: ws.id, children: ws.title }, ws.id))] }), status && (_jsxs("div", { className: styles.searchStatus, children: [_jsx("span", { children: status.status.vectorCount > 0 ? `BM25 + ${t('search.vector')}` : 'BM25' }), _jsxs("span", { children: [t('search.sessionCount'), " ", status.status.counts.sessions] }), _jsxs("span", { children: [t('search.chunkCount'), " ", status.status.counts.knowledge] })] }))] }), _jsxs("div", { className: styles.quickResults, children: [error && _jsx("p", { className: styles.error, role: "alert", children: t('search.unavailable') }), !query.trim() && _jsx("p", { className: styles.muted, children: t(workspaceId ? 'search.quickScopedHint' : 'search.quickHint') }), query.trim() && (workspaceId
                        ? _jsx(KnowledgeResults, { t: t, workspaceId: workspaceId, query: query.trim() }, JSON.stringify([workspaceId, query.trim()]))
                        : _jsx("p", { className: styles.muted, children: t('search.quickScope') })), progress !== 'idle' && _jsx("p", { className: styles.muted, role: "status", children: t(progress === 'indexing' ? 'search.indexing' : 'settings.loading') }), progress === 'idle' && !error && query.trim() && hits && hits.length === 0 && (_jsx("p", { className: styles.muted, role: "status", children: t('search.noMatches') })), hits && hits.length > 0 && (_jsx("ul", { className: styles.searchHits, "aria-label": t('search.history'), children: hits.map(hit => (_jsx("li", { children: _jsxs("button", { type: "button", className: styles.quickHitBtn, onClick: () => {
                                    onOpenSession?.(hit.sessionId);
                                    setDialogOpen(false);
                                }, children: [_jsxs("div", { className: styles.quickHitHead, children: [_jsx("strong", { children: hit.title || hit.sessionId }), _jsxs("span", { className: styles.muted, children: [t('search.turn'), " ", hit.turn] })] }), _jsx("p", { className: styles.quickHitExcerpt, children: hit.excerpt }), _jsx("div", { className: styles.searchStatus, children: hit.reasons.map(reason => (_jsx("span", { children: t(('search.reason.' + reason)) }, reason))) })] }) }, `${hit.sessionId}:${hit.seq}:${hit.excerpt}`))) }))] })] }));
}
export function QuickSearchSidebarEntry({ wide, t, onOpenSession }) {
    const label = t('search.quickOpen');
    return (_jsxs("div", { className: styles.quickFooterWrap, "data-wide": wide ? 'wide' : 'rail', "data-dsh-quick-search-entry": "true", children: [_jsxs("button", { type: "button", className: styles.quickFooterBtn, "data-dsh-quick-search-trigger": "true", "aria-label": label, title: `${label} (Ctrl+K)`, onClick: () => openQuickSearch(), children: [_jsx(SearchGlyph, {}), wide && _jsx("span", { className: styles.quickFooterLabel, children: label }), wide && _jsx("span", { className: styles.quickShortcut, children: "Ctrl+K" })] }), _jsx(QuickSearchDialog, { t: t, onOpenSession: onOpenSession })] }));
}
