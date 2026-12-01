import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useState } from 'react';
import { FILE_ORGANIZER_API, FILE_ORGANIZER_HEADER } from "../core/file-organizer-undo.js";
import css from './artifact.module.css';
export function nativeFileOrganizationUndo() {
    if (typeof window === 'undefined')
        return undefined;
    return window.dshDesktop?.undoFileOrganization;
}
export function FileOrganizationUndoCard({ sessionId, result, undo, t }) {
    const [state, setState] = useState('checking');
    useEffect(() => {
        const controller = new AbortController();
        const query = new URLSearchParams({ sessionId, journalId: result.id });
        void fetch(FILE_ORGANIZER_API + '/status?' + query, {
            headers: { [FILE_ORGANIZER_HEADER]: '1' }, credentials: 'same-origin', cache: 'no-store',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
        }).then(async (response) => {
            if (!response.ok)
                throw new Error('File move status is unavailable');
            const { pending } = await response.json();
            if (typeof pending !== 'number' || !Number.isSafeInteger(pending) || pending < 0 || pending > 24) {
                throw new Error('File move status is unavailable');
            }
            if (!controller.signal.aborted)
                setState(current => current === 'checking' ? pending === 0 ? 'restored' : 'ready' : current);
        }).catch(() => {
            if (!controller.signal.aborted)
                setState(current => current === 'checking' ? 'ready' : current);
        });
        return () => controller.abort();
    }, [sessionId, result.id]);
    async function onUndo() {
        if (state === 'restored' || state === 'working')
            return;
        setState('working');
        try {
            const value = await undo(sessionId, result.id);
            setState(value?.status === 'restored' || value?.status === 'cancelled' ? value.status : 'failed');
        }
        catch {
            setState('failed');
        }
    }
    return _jsxs("div", { className: css.wordDocument, "data-file-organization-undo": result.id, children: [!result.recoveryRequired && _jsx("span", { children: t('fileOrganization.moved', { count: result.moved }) }), state === 'restored' ? _jsx("span", { role: "status", children: t('fileOrganization.restored') }) :
                _jsx("button", { type: "button", className: css.actionButton, onClick: onUndo, disabled: state === 'working' || state === 'checking', children: t(state === 'working' ? 'fileOrganization.working' : 'fileOrganization.undo') }), state === 'cancelled' && _jsx("span", { role: "status", children: t('fileOrganization.cancelled') }), state === 'failed' && _jsx("span", { className: css.errorText, role: "alert", children: t('fileOrganization.failed') })] });
}
