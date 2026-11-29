import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconShareOutlineMedium, Input, Modal, Tooltip } from "./sdk-adapter.js";
import { downloadDiagram } from "./diagram-export.js";
import { renderShare } from "./share-export.js";
import { selectShareRows } from "./share-transcript.js";
import css from './share.module.css';
function rowTitle(row, t) {
    const title = t(`share.${row.kind}`);
    if (row.changes)
        return title + ' · ' + t('share.files', row.changes) + ' (+' + row.changes.added + ' / -' + row.changes.deleted + ')';
    return row.durationMs === undefined ? title : title + ' · ' + t('share.duration', { ms: row.durationMs });
}
export function createShareSelection() {
    let current;
    const listeners = new Set();
    return {
        get: () => current,
        select(value) { current = value; for (const listener of listeners)
            listener(); },
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
export function ConversationShare({ sessionId, messageId, t, selection }) {
    return _jsx(Tooltip, { label: t('share.title'), portal: true, children: _jsx("button", { type: "button", "aria-label": t('share.title'), "aria-haspopup": "dialog", "data-dsh-share-message": "", className: css.trigger, onClick: () => selection.select({ sessionId, messageId }), children: _jsx(IconShareOutlineMedium, { "aria-hidden": "true" }) }) });
}
export function ShareOverlay({ selection, t, read }) {
    const selected = useSyncExternalStore(selection.subscribe, selection.get, selection.get);
    return selected ? _jsx(ShareDialog, { ...selected, t: t, read: read, close: () => selection.select() }, selected.sessionId + '/' + selected.messageId) : null;
}
function SelectField({ label, children }) {
    return _jsxs("label", { className: css.field, children: [_jsx("span", { children: label }), _jsxs("span", { className: css.selectWrap, children: [children, _jsx(IconChevronDownOutlineRegular, { size: 12, "aria-hidden": "true" })] })] });
}
function ShareDialog({ sessionId, messageId, t, read, close }) {
    const [scope, setScope] = useState('single');
    return _jsx(Modal, { open: true, title: t('share.title'), closeLabel: t('card.close'), onClose: close, className: css.dialog, contentClassName: css.scrollContent, children: _jsxs("div", { className: css.panel, children: [_jsx(SelectField, { label: t('share.scope'), children: _jsx("select", { "data-modal-autofocus": "", value: scope, onChange: event => setScope(event.currentTarget.value), children: ['single', 'range', 'all'].map(value => _jsx("option", { value: value, children: t(`share.${value}`) }, value)) }) }), _jsx(SharePreview, { sessionId, messageId, scope, t, read }, sessionId + '/' + messageId + '/' + scope)] }) });
}
function SharePreview({ sessionId, messageId, scope, t, read }) {
    const [snapshot, setSnapshot] = useState();
    const [failed, setFailed] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [first, setFirst] = useState('1');
    const [last, setLast] = useState('1');
    const [format, setFormat] = useState('markdown');
    const [visible, setVisible] = useState(40);
    const [downloadError, setDownloadError] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        setFailed('');
        void read(sessionId, messageId, scope !== 'single', controller.signal).then(result => {
            if (controller.signal.aborted)
                return;
            const messages = result.rows.filter(({ row }) => row.kind === 'assistant' || row.kind === 'user');
            const index = messages.findIndex(item => item.messageId === messageId);
            if (!messages.length || index < 0) {
                setFailed('no-visible-message');
                return;
            }
            setFirst(String(index + 1));
            setLast(String(index + 1));
            setSnapshot(result);
        }).catch((error) => {
            if (!controller.signal.aborted)
                setFailed(error instanceof Error ? error.name : 'unavailable');
        });
        return () => controller.abort();
    }, [sessionId, messageId, scope, read, attempt]);
    if (failed)
        return _jsxs("div", { className: css.feedback, role: "alert", "data-dsh-share-error": failed, children: [t('share.unavailable'), " ", _jsx(Button, { size: "sm", onClick: () => setAttempt(attempt + 1), children: t('share.retry') })] });
    if (!snapshot)
        return _jsx("p", { className: css.hint, role: "status", children: t('share.loading') });
    const messages = snapshot.rows.filter(({ row }) => row.kind === 'assistant' || row.kind === 'user');
    const start = Number(first), end = Number(last);
    const valid = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start && end <= messages.length;
    const rows = scope !== 'range' ? snapshot.rows.map(item => item.row) : valid
        ? selectShareRows(snapshot.rows, messages[start - 1].seq, messages[end - 1].seq) : [];
    return _jsxs(_Fragment, { children: [scope === 'range' && _jsxs("div", { className: css.range, children: [_jsxs("label", { children: [t('share.from'), _jsx(Input, { className: css.number, type: "number", min: 1, max: messages.length, value: first, onChange: e => setFirst(e.currentTarget.value) })] }), _jsxs("label", { children: [t('share.to'), _jsx(Input, { className: css.number, type: "number", min: start, max: messages.length, value: last, onChange: e => setLast(e.currentTarget.value) })] }), _jsx("span", { className: css.hint, children: t('share.total', { count: messages.length }) })] }), snapshot.checkpointError && _jsx("p", { className: css.hint, role: "status", children: t('share.noCheckpoints') }), _jsxs("section", { className: css.preview, children: [_jsx("h3", { children: t('share.preview') }), scope === 'range' && !valid && _jsx("p", { className: css.hint, role: "status", children: t('share.invalidRange', { count: messages.length }) }), _jsx("ol", { className: css.timeline, "aria-label": t('share.preview'), "data-dsh-share-preview": "", children: rows.slice(0, visible).map((row, index) => _jsxs("li", { "data-kind": row.kind, children: [_jsxs("div", { className: css.rowHead, children: [_jsx("strong", { children: rowTitle(row, t) }), " ", _jsx("time", { dateTime: new Date(row.time).toISOString(), children: new Date(row.time).toLocaleString() })] }), row.text && _jsx("pre", { children: row.text }), row.checkpoint && _jsx("code", { children: row.checkpoint })] }, index)) }), visible < rows.length && _jsx(Button, { size: "sm", onClick: () => setVisible(visible + 40), children: t('share.more') })] }), _jsxs("div", { className: css.footer, children: [_jsx(SelectField, { label: t('share.format'), children: _jsxs("select", { value: format, onChange: event => setFormat(event.currentTarget.value), children: [_jsx("option", { value: "markdown", children: "Markdown" }), _jsx("option", { value: "html", children: "HTML" }), _jsx("option", { value: "json", children: "JSON" }), _jsx("option", { value: "portable", children: t('share.portable') })] }) }), _jsx(Button, { variant: "primary", icon: _jsx(IconDownloadOutlineRegular, { size: 16, "aria-hidden": "true" }), disabled: !rows.length, onClick: () => {
                            try {
                                const result = renderShare(rows, format, { title: t('share.title'), timeline: t('share.preview'), data: t('share.data'), row: item => rowTitle(item, t) });
                                downloadDiagram(result.name, new Blob([result.content], { type: result.mime }));
                                setDownloadError(false);
                            }
                            catch {
                                setDownloadError(true);
                            }
                        }, children: t('share.save') })] }), downloadError && _jsx("p", { className: css.feedback, role: "alert", children: t('share.downloadFailed') })] });
}
