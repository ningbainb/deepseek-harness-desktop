import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
    if (next && typeof document !== 'undefined'
        && Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'))
            .some(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'))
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
function HistoryHit({ hit, t, session }) {
    return _jsxs(_Fragment, { children: [_jsxs("div", { className: styles.quickHitHead, children: [_jsx("strong", { children: session?.title || hit.title || hit.sessionId }), _jsxs("span", { className: styles.muted, children: [t('search.turn'), " ", hit.turn] })] }), _jsx("p", { className: styles.quickHitExcerpt, children: hit.excerpt }), _jsxs("div", { className: styles.searchStatus, children: [session?.detail && _jsx("span", { children: session.detail }), hit.reasons.map(reason => _jsx("span", { children: t(('search.reason.' + reason)) }, reason))] })] });
}
const noSubscribe = () => () => { };
const noVersion = () => 0;
const destinationKeys = {
    project: 'search.project', session: 'search.session', feature: 'search.feature',
    draft: 'search.draft', restore: 'search.restore',
};
export function QuickSearchDialog({ t, onOpenSession, getWorkspaceSearch }) {
    const open = useSyncExternalStore(subscribe, () => dialogOpen, () => false);
    if (!open)
        return null;
    return _jsx(SearchPanel, { t: t, onOpenSession: onOpenSession, navigation: getWorkspaceSearch?.() });
}
function SearchPanel({ t, onOpenSession, navigation }) {
    const revision = useSyncExternalStore(navigation?.subscribe ?? noSubscribe, navigation?.getSnapshot ?? noVersion);
    const dialog = useRef(null);
    const inputRef = useRef(null);
    const results = useRef(null);
    const pending = useRef(false);
    const selection = useRef(0);
    const [query, setQuery] = useState('');
    const [workspaceId, setWorkspaceId] = useState('');
    const [drafts, setDrafts] = useState(false);
    const [openError, setOpenError] = useState(false);
    const [status, setStatus] = useState();
    const [hits, setHits] = useState();
    const [progress, setProgress] = useState('idle');
    const [error, setError] = useState(false);
    const term = query.trim();
    const historyQuery = drafts ? '' : term;
    const choices = useMemo(() => navigation?.find(term, workspaceId, drafts) ?? [], [navigation, term, workspaceId, drafts, revision]);
    // Enrich the existing title button in place. Removing it when history arrives
    // would drop keyboard focus or change the first Enter target.
    const sessions = new Map(choices.filter(item => item.kind === 'session').map(item => [item.id, item]));
    const previews = new Map();
    const history = hits?.filter(hit => {
        if (!sessions.has(hit.sessionId) || previews.has(hit.sessionId))
            return true;
        previews.set(hit.sessionId, hit);
        return false;
    });
    useEffect(() => {
        const node = dialog.current;
        if (!node || node.open)
            return;
        const previous = document.activeElement;
        node.showModal();
        inputRef.current?.focus();
        return () => {
            if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body) {
                previous.focus({ preventScroll: true });
            }
        };
    }, []);
    function clearResults() {
        selection.current++;
        setOpenError(false);
        setHits(undefined);
        if (results.current)
            results.current.scrollTop = 0;
    }
    async function choose(item) {
        if (pending.current)
            return;
        const node = dialog.current;
        const token = selection.current;
        const active = () => token === selection.current && !!node?.isConnected && node.open && dialogOpen;
        if (!active())
            return;
        pending.current = true;
        setOpenError(false);
        try {
            let opened;
            if (typeof item === 'string') {
                onOpenSession?.(item);
                opened = !!onOpenSession;
            }
            else
                opened = await item.open(active);
            if (!active())
                return;
            if (opened)
                setDialogOpen(false);
            else
                setOpenError(true);
        }
        catch {
            if (active())
                setOpenError(true);
        }
        finally {
            pending.current = false;
        }
    }
    function navigate(event) {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
            || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return;
        const input = event.target === inputRef.current;
        if (event.key === 'Enter' && input && (drafts || term)) {
            event.preventDefault();
            results.current?.querySelector('[data-dsh-quick-result]')?.click();
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
            return;
        const rows = Array.from(results.current?.querySelectorAll('[data-dsh-quick-result]') ?? []);
        const index = rows.indexOf(event.target);
        if (!rows.length || (!input && index < 0))
            return;
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? index + 1 : input ? rows.length - 1 : index - 1;
        const target = rows[next] ?? inputRef.current;
        target?.focus();
    }
    useEffect(() => {
        const controller = new AbortController();
        void postLocalSearch('status', { workspaceId: workspaceId || undefined }, controller.signal)
            .then(next => { if (!controller.signal.aborted)
            setStatus(next); })
            .catch(() => { });
        return () => controller.abort();
    }, [workspaceId]);
    useEffect(() => {
        setHits(undefined);
        setError(false);
        setProgress(historyQuery ? 'loading' : 'idle');
        if (!historyQuery)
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
                    ...filter, query: historyQuery, limit: 20,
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
    }, [historyQuery, workspaceId]);
    return (_jsxs("dialog", { ref: dialog, className: styles.quickDialog, "data-dsh-quick-search-dialog": "true", "aria-label": t('search.quickOpen'), onKeyDown: navigate, onClose: () => setDialogOpen(false), onClick: event => {
            if (event.target === event.currentTarget)
                setDialogOpen(false);
        }, children: [_jsxs("header", { className: styles.quickHeader, children: [_jsxs("div", { className: styles.quickSearchBox, children: [_jsx(SearchGlyph, {}), _jsx("input", { ref: inputRef, type: "search", value: query, maxLength: 1200, "aria-label": t(drafts ? 'search.drafts' : 'search.history'), placeholder: t(drafts ? 'search.draftPlaceholder' : navigation ? 'search.allPlaceholder' : 'search.quickPlaceholder'), onChange: event => {
                                    if (event.target.value.trim() !== term)
                                        clearResults();
                                    setQuery(event.target.value);
                                } })] }), _jsx("button", { type: "button", className: styles.button, onClick: () => setDialogOpen(false), children: t('search.close') })] }), _jsxs("div", { className: styles.quickControls, children: [_jsxs("select", { "aria-label": t('settings.workspace'), value: workspaceId, onChange: event => { clearResults(); setWorkspaceId(event.target.value); }, children: [_jsx("option", { value: "", children: t('search.allWorkspaces') }), status?.workspaces.map(ws => _jsx("option", { value: ws.id, children: ws.title }, ws.id))] }), navigation && _jsx("button", { type: "button", className: styles.draftFilter, "data-dsh-quick-drafts": "", "aria-pressed": drafts, onClick: () => {
                            setDrafts(!drafts);
                            clearResults();
                            setQuery('');
                            inputRef.current?.focus();
                        }, children: t('search.drafts') }), !drafts && status && (_jsxs("div", { className: styles.searchStatus, children: [_jsx("span", { children: status.status.vectorCount > 0 ? `BM25 + ${t('search.vector')}` : 'BM25' }), _jsxs("span", { children: [t('search.sessionCount'), " ", status.status.counts.sessions] }), _jsxs("span", { children: [t('search.chunkCount'), " ", status.status.counts.knowledge] })] }))] }), _jsxs("div", { ref: results, className: styles.quickResults, children: [openError && _jsx("p", { className: styles.error, role: "alert", children: t('search.openFailed') }), choices.length > 0 && _jsx("div", { className: styles.destinations, role: "group", "aria-label": t('search.shortcuts'), children: choices.map(item => {
                            const hit = item.kind === 'session' && previews.get(item.id);
                            return _jsx("button", { type: "button", "data-dsh-quick-result": item.kind, className: hit ? styles.quickHitBtn : styles.destination, onClick: () => { void choose(item); }, children: hit ? _jsx(HistoryHit, { hit: hit, t: t, session: item }) : _jsxs(_Fragment, { children: [item.kind !== 'draft' && _jsx("span", { className: styles.destinationLabel, children: t(destinationKeys[item.kind]) }), _jsxs("span", { className: styles.destinationText, children: [_jsx("strong", { children: item.title || t('search.untitled') }), item.detail && item.detail !== item.title && _jsx("small", { children: item.detail })] })] }) }, item.kind + ':' + item.id);
                        }) }), drafts && !choices.length && _jsx("p", { className: styles.muted, role: "status", children: t(term ? 'search.noMatches' : 'search.emptyDrafts') }), !drafts && error && _jsx("p", { className: styles.error, role: "alert", children: t('search.unavailable') }), !drafts && !choices.length && !term && _jsx("p", { className: styles.muted, children: t(workspaceId ? 'search.quickScopedHint' : 'search.quickHint') }), historyQuery && (workspaceId
                        ? _jsx(KnowledgeResults, { t: t, workspaceId: workspaceId, query: historyQuery }, JSON.stringify([workspaceId, historyQuery]))
                        : !choices.length && _jsx("p", { className: styles.muted, children: t('search.quickScope') })), !drafts && progress !== 'idle' && _jsx("p", { className: styles.muted, role: "status", children: t(progress === 'indexing' ? 'search.indexing' : 'settings.loading') }), historyQuery && !choices.length && progress === 'idle' && !error && hits && hits.length === 0 && (_jsx("p", { className: styles.muted, role: "status", children: t('search.noMatches') })), !drafts && history && history.length > 0 && (_jsx("ul", { className: styles.searchHits, "aria-label": t('search.history'), children: history.map(hit => (_jsx("li", { children: _jsx("button", { type: "button", "data-dsh-quick-result": "history", className: styles.quickHitBtn, onClick: () => { void choose(sessions.get(hit.sessionId) ?? hit.sessionId); }, children: _jsx(HistoryHit, { hit: hit, t: t }) }) }, `${hit.sessionId}:${hit.seq}:${hit.excerpt}`))) }))] })] }));
}
export function QuickSearchSidebarEntry({ wide, t, onOpenSession }) {
    const label = t('search.quickOpen');
    return (_jsxs("div", { className: styles.quickFooterWrap, "data-wide": wide ? 'wide' : 'rail', "data-dsh-quick-search-entry": "true", children: [_jsxs("button", { type: "button", className: styles.quickFooterBtn, "data-dsh-quick-search-trigger": "true", "aria-label": label, title: `${label} (Ctrl+K)`, onClick: () => openQuickSearch(), children: [_jsx(SearchGlyph, {}), wide && _jsx("span", { className: styles.quickFooterLabel, children: label }), wide && _jsx("span", { className: styles.quickShortcut, children: "Ctrl+K" })] }), _jsx(QuickSearchDialog, { t: t, onOpenSession: onOpenSession })] }));
}
