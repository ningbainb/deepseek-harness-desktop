import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from 'react';
import { asObject, McpAppError } from "../core/mcp-apps.js";
import { APP_STORAGE_QUOTA, PRIVATE_APP_API, PRIVATE_APP_STATE_KEY, flashcardGrades, nextDueFlashcard, privateAppCardData, } from "../core/private-app.js";
import { downloadDiagram } from "./diagram-export.js";
import css from './artifact.module.css';
const UPDATE = 'dsh-private-app-pin-changed';
const OWNER_HEADER = { 'x-dsh-private-apps': '1', 'content-type': 'application/json' };
const storageKey = PRIVATE_APP_STATE_KEY;
const canUseApps = () => typeof window !== 'undefined' && window.self === window.top && window.location.protocol === 'dsh-runtime:';
function appState(raw) {
    const value = asObject(raw);
    const entries = [];
    if (Array.isArray(value?.entries)) {
        for (const input of value.entries.slice(0, 128)) {
            const item = asObject(input);
            if (typeof item?.id !== 'string' || typeof item.text !== 'string' || !item.text.trim())
                continue;
            const fsrs = asObject(item.fsrs);
            entries.push({
                id: item.id.slice(0, 64), text: item.text.slice(0, 250),
                ...(typeof item.detail === 'string' ? { detail: item.detail.slice(0, 350) } : {}),
                ...(typeof item.cents === 'number' && Number.isSafeInteger(item.cents) ? { cents: item.cents } : {}),
                ...(item.stage === 0 || item.stage === 1 || item.stage === 2 ? { stage: item.stage } : {}),
                ...(typeof item.due === 'number' && Number.isSafeInteger(item.due) ? { due: item.due } : {}),
                ...(typeof item.repetitions === 'number' && Number.isSafeInteger(item.repetitions) ? { repetitions: item.repetitions } : {}),
                ...(fsrs ? { fsrs } : {}),
            });
        }
    }
    return {
        entries,
        ...(typeof value?.deadline === 'number' && Number.isSafeInteger(value.deadline) ? { deadline: value.deadline } : {}),
    };
}
async function action(path, body, signal) {
    const request = { headers: OWNER_HEADER, signal, cache: 'no-store', credentials: 'same-origin' };
    const response = await fetch(PRIVATE_APP_API + path, body === undefined ? request : { ...request, method: 'POST', body: JSON.stringify(body) });
    const value = asObject(await response.json());
    if (!response.ok) {
        const error = asObject(value?.error);
        throw new McpAppError(typeof error?.code === 'number' ? error.code : -32000, 'Private app action failed');
    }
    return value?.result;
}
export function PrivateAppCard({ initial, t }) {
    const [app, setApp] = useState(initial);
    const [state, setState] = useState({ entries: [] });
    const [revision, setRevision] = useState(null);
    const [pinned, setPinned] = useState(false);
    const [pending, setPending] = useState(false);
    const [ready, setReady] = useState(false);
    const [notice, setNotice] = useState();
    const [withData, setWithData] = useState(false);
    const [showAnswer, setShowAnswer] = useState();
    const [now, setNow] = useState(Date.now);
    const form = useRef(null);
    const base = '/' + initial.appId;
    const local = canUseApps();
    const loadState = useCallback(async (signal) => {
        const raw = asObject(await action(base + '/storage', { operation: 'get', data: { key: storageKey } }, signal));
        if (signal?.aborted)
            return;
        setState(appState(raw?.value));
        setRevision(typeof raw?.revision === 'string' ? raw.revision : null);
        setNow(Date.now());
    }, [base]);
    useEffect(() => {
        if (!local)
            return;
        const abort = new AbortController();
        const load = async () => {
            try {
                const raw = asObject(await action(base, undefined, abort.signal));
                const latest = privateAppCardData(raw?.card);
                if (!latest || abort.signal.aborted)
                    return;
                setApp(latest);
                setPinned(raw?.pinned === true);
                await loadState(abort.signal);
                if (!abort.signal.aborted)
                    setReady(true);
            }
            catch {
                if (!abort.signal.aborted)
                    setNotice('private.failed');
            }
        };
        setReady(false);
        void load();
        return () => abort.abort();
    }, [initial.revision, local, base, loadState]);
    useEffect(() => {
        if (!state.deadline || state.deadline <= Date.now())
            return;
        const tick = () => setNow(Date.now());
        tick();
        const timer = setInterval(() => {
            tick();
            if (Date.now() >= state.deadline)
                clearInterval(timer);
        }, 500);
        return () => clearInterval(timer);
    }, [state.deadline]);
    useEffect(() => {
        if (app.kind !== 'flashcards')
            return;
        let nextDue = Infinity;
        for (const entry of state.entries) {
            const due = entry.due ?? 0;
            if (due > now)
                nextDue = Math.min(due, nextDue);
        }
        if (!Number.isFinite(nextDue))
            return;
        const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(2_147_483_647, nextDue - Date.now())));
        return () => clearTimeout(timer);
    }, [app.kind, now, state.entries]);
    async function run(task) {
        if (!ready || pending)
            return;
        setPending(true);
        setNotice(undefined);
        try {
            await task();
        }
        catch (error) {
            if (error instanceof McpAppError && error.code === -32009) {
                setNotice('private.conflict');
                await loadState().catch(() => setNotice('private.failed'));
            }
            else
                setNotice('private.failed');
        }
        finally {
            setPending(false);
        }
    }
    function save(next) {
        return run(async () => {
            const raw = asObject(await action(base + '/storage', {
                operation: 'set', data: { key: storageKey, value: next, expected: revision },
            }));
            if (typeof raw?.revision !== 'string')
                throw new McpAppError(-32000, 'Missing app data revision');
            setState(next);
            setRevision(raw.revision);
            form.current?.reset();
        });
    }
    function add(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        if (app.kind === 'timer') {
            const minutes = Number(fields.get('value'));
            if (Number.isFinite(minutes) && minutes > 0 && minutes <= 1440) {
                setNow(Date.now());
                void save({ entries: [], deadline: Date.now() + Math.ceil(minutes * 60_000) });
            }
            return;
        }
        const text = String(fields.get('label') ?? '').trim();
        if (!text || state.entries.length >= 128)
            return;
        const entry = { id: crypto.randomUUID(), text };
        if (app.kind === 'ledger') {
            const amount = Number(fields.get('value'));
            if (!Number.isFinite(amount) || Math.abs(amount) > 10_000_000)
                return;
            entry.cents = Math.round(amount * 100);
        }
        if (app.kind === 'checklist' || app.kind === 'kanban')
            entry.stage = 0;
        if (app.kind === 'flashcards') {
            const answer = String(fields.get('value') ?? '').trim();
            if (!answer)
                return;
            entry.detail = answer;
            entry.due = 0;
            entry.repetitions = 0;
        }
        void save({ entries: [...state.entries, entry] });
    }
    function update(item, changes) {
        void save({ entries: state.entries.map(entry => entry.id === item.id ? { ...entry, ...changes } : entry) });
    }
    function review(item, grade) {
        if (!revision)
            return;
        void run(async () => {
            const raw = asObject(await action(base + '/review', { cardId: item.id, grade, expected: revision }));
            if (typeof raw?.revision !== 'string')
                throw new McpAppError(-32000, 'Missing app data revision');
            setState(appState(raw.value));
            setRevision(raw.revision);
            setShowAnswer(undefined);
            setNow(Date.now());
        });
    }
    function exportApp() {
        return run(async () => {
            const bundle = await action(base + '/export', { withData });
            const name = app.title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[ .]+$/u, '') || 'private-app';
            downloadDiagram(name + '.dshapp', new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
        });
    }
    const remaining = Math.max(0, Math.ceil(((state.deadline ?? 0) - now) / 1000));
    const timer = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
    const total = state.entries.reduce((sum, entry) => sum + (entry.cents ?? 0), 0);
    const due = app.kind === 'flashcards' ? nextDueFlashcard(state.entries, now) : undefined;
    const rows = app.kind === 'flashcards' ? due ? [due] : [] : state.entries;
    const disabled = !ready || pending;
    return _jsxs("section", { className: css.privateApp, "data-private-app-id": app.appId, "aria-label": app.title, children: [_jsxs("header", { className: css.privateAppHeader, children: [_jsx("strong", { children: app.title }), local && _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => void run(async () => {
                            const desired = !pinned;
                            await action(base + '/pin', { pinned: desired });
                            setPinned(desired);
                            window.dispatchEvent(new Event(UPDATE));
                        }), children: t(pinned ? 'private.unpin' : 'private.pin') })] }), app.description && _jsx("p", { children: app.description }), !local ? _jsx("p", { children: t('private.desktop') }) : _jsxs(_Fragment, { children: [app.kind === 'timer' && _jsx("output", { className: css.privateTimer, "aria-label": t('private.remaining'), children: timer }), app.kind === 'ledger' && _jsxs("output", { children: [t('private.balance'), " ", (total / 100).toFixed(2)] }), app.kind === 'flashcards' && ready && rows.length === 0 && _jsx("p", { children: t('private.noDue') }), rows.length > 0 && _jsx("ul", { className: css.privateItems, children: rows.map(item => _jsxs("li", { children: [app.kind === 'checklist' ? _jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: item.stage === 1, disabled: disabled, onChange: () => update(item, { stage: item.stage === 1 ? 0 : 1 }) }), item.text] }) : _jsx("span", { children: item.text }), app.kind === 'ledger' && _jsx("span", { children: ((item.cents ?? 0) / 100).toFixed(2) }), app.kind === 'kanban' && _jsxs("select", { "aria-label": t('private.status'), disabled: disabled, value: item.stage ?? 0, onChange: event => update(item, { stage: Number(event.currentTarget.value) }), children: [_jsx("option", { value: "0", children: t('private.todo') }), _jsx("option", { value: "1", children: t('private.doing') }), _jsx("option", { value: "2", children: t('private.done') })] }), app.kind === 'flashcards' && (showAnswer !== item.id ? _jsx("button", { type: "button", className: css.actionButton, onClick: () => setShowAnswer(item.id), children: t('private.answer') }) : _jsxs(_Fragment, { children: [_jsx("p", { children: item.detail }), flashcardGrades.map(grade => _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => review(item, grade), children: t(grade === 'good' ? 'private.remembered' : `private.${grade}`) }, grade))] })), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => void save({ entries: state.entries.filter(entry => entry.id !== item.id) }), children: t('private.remove') })] }, item.id)) }), _jsxs("form", { className: css.privateControls, ref: form, onSubmit: add, children: [app.kind !== 'timer' && _jsx("input", { required: true, disabled: disabled, name: "label", maxLength: 250, "aria-label": t(app.kind === 'flashcards' ? 'private.question' : 'private.entry'), placeholder: t(app.kind === 'flashcards' ? 'private.question' : 'private.entry') }), app.kind === 'ledger' && _jsx("input", { required: true, disabled: disabled, name: "value", type: "number", step: "0.01", "aria-label": t('private.amount'), placeholder: t('private.amount') }), app.kind === 'timer' && _jsx("input", { required: true, disabled: disabled, name: "value", type: "number", min: "0.1", max: "1440", step: "0.1", "aria-label": t('private.minutes'), placeholder: t('private.minutes') }), app.kind === 'flashcards' && _jsx("input", { required: true, disabled: disabled, name: "value", maxLength: 350, "aria-label": t('private.answer'), placeholder: t('private.answer') }), _jsx("button", { type: "submit", className: css.actionButton, disabled: disabled, children: t(app.kind === 'timer' ? 'private.start' : 'private.add') }), app.kind === 'timer' && state.deadline !== undefined && _jsx("button", { type: "button", disabled: disabled, className: css.actionButton, onClick: () => void save({ entries: [] }), children: t('private.reset') })] }), _jsxs("footer", { className: css.privateControls, children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: withData, onChange: event => setWithData(event.currentTarget.checked) }), t('private.includeData')] }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => void exportApp(), children: t('private.export') })] }), notice && _jsx("p", { role: "status", children: t(notice) })] })] });
}
function PrivateAppsIcon({ size }) {
    return _jsxs("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.4", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: [_jsx("rect", { x: "2.2", y: "2.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "9.2", y: "2.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "2.2", y: "9.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "9.2", y: "9.2", width: "4.6", height: "4.6", rx: "1.2" })] });
}
export function PrivateAppsSidebar({ t, wide }) {
    const dialog = useRef(null);
    const fileInput = useRef(null);
    const [open, setOpen] = useState(false);
    const [apps, setApps] = useState([]);
    const [selected, setSelected] = useState();
    const [error, setError] = useState(false);
    const [importing, setImporting] = useState(false);
    const load = useCallback(async () => {
        try {
            const value = await action('/pinned');
            if (Array.isArray(value))
                setApps(value.flatMap(item => privateAppCardData(item) ?? []));
        }
        catch {
            setError(true);
        }
    }, []);
    useEffect(() => {
        if (!open)
            return;
        void load();
        const refresh = () => { void load(); };
        window.addEventListener(UPDATE, refresh);
        return () => window.removeEventListener(UPDATE, refresh);
    }, [open, load]);
    async function importFile(file) {
        if (!file || importing)
            return;
        setImporting(true);
        setError(false);
        try {
            if (file.size > APP_STORAGE_QUOTA + 256 * 1024)
                throw new Error('Oversized app');
            const bundle = asObject(JSON.parse(await file.text()));
            if (!bundle)
                throw new Error('Invalid app');
            const result = asObject(await action('/import', bundle));
            const card = privateAppCardData(result?.card);
            if (!card)
                throw new Error('Invalid imported app');
            setSelected(card);
            window.dispatchEvent(new Event(UPDATE));
        }
        catch {
            setError(true);
        }
        finally {
            setImporting(false);
            if (fileInput.current)
                fileInput.current.value = '';
        }
    }
    if (!canUseApps())
        return null;
    return _jsxs(_Fragment, { children: [_jsxs("button", { type: "button", className: css.privateSidebarTrigger, "data-private-app-sidebar": "", "data-wide": wide ? 'wide' : 'rail', title: t('private.sidebar'), "aria-label": t('private.sidebar'), onClick: () => {
                    setSelected(undefined);
                    setError(false);
                    dialog.current?.showModal();
                    setOpen(true);
                }, children: [_jsx(PrivateAppsIcon, { size: wide ? 15 : 18 }), wide && _jsx("span", { className: css.privateSidebarLabel, children: t('private.sidebar') })] }), _jsxs("dialog", { className: css.privateDialog, ref: dialog, onClose: () => { setOpen(false); setSelected(undefined); }, "aria-label": t('private.sidebar'), children: [_jsxs("header", { className: css.privateAppHeader, children: [_jsx("strong", { children: t('private.sidebar') }), _jsx("button", { type: "button", className: css.actionButton, onClick: () => dialog.current?.close(), children: t('card.close') })] }), _jsx("input", { type: "file", accept: ".dshapp", ref: fileInput, hidden: true, onChange: event => void importFile(event.currentTarget.files?.[0]) }), _jsxs("div", { className: css.privateControls, children: [_jsx("button", { type: "button", disabled: importing, className: css.actionButton, onClick: () => fileInput.current?.click(), children: t('private.import') }), selected && _jsx("button", { type: "button", className: css.actionButton, onClick: () => setSelected(undefined), children: t('private.back') })] }), error && _jsx("p", { role: "status", children: t('private.failed') }), selected ? _jsx(PrivateAppCard, { initial: selected, t: t }, selected.appId) : _jsx("ul", { className: css.privateItems, children: apps.map(app => _jsx("li", { children: _jsx("button", { type: "button", className: css.actionButton, onClick: () => setSelected(app), children: app.title }) }, app.appId)) })] })] });
}
