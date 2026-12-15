import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useEffect, useRef, useState } from 'react';
import { asObject, McpAppError } from "../core/mcp-apps.js";
import { APP_STORAGE_QUOTA, PRIVATE_APP_API, PRIVATE_APP_STATE_KEY, flashcardGrades, nextDueFlashcard, privateAppCardData, } from "../core/private-app.js";
import { PrivateTable } from "./PrivateTable.js";
import { readAppState, updateEntry } from "../core/private-app-state.js";
import { downloadDiagram } from "./diagram-export.js";
import css from './artifact.module.css';
const UPDATE = 'dsh-private-app-pin-changed';
// The same table can be open in a conversation and in the sidebar. Only broadcast
// committed changes to these components, never to the page or the transcript.
const rowChanges = new EventTarget();
function publishRows(appId, rows, keys) {
    rowChanges.dispatchEvent(new CustomEvent(appId, { detail: { rows, keys } }));
}
const OWNER_HEADER = { 'x-dsh-private-apps': '1', 'content-type': 'application/json' };
const storageKey = PRIVATE_APP_STATE_KEY;
const canUseApps = () => typeof window !== 'undefined' && window.self === window.top && window.location.protocol === 'dsh-runtime:';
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
export function PrivateAppCard({ initial, t, locked = false, onPending }) {
    const [app, setApp] = useState(initial);
    const [records, setRecords] = useState([]);
    const [state, setState] = useState({ entries: [] });
    const [revision, setRevision] = useState(null);
    const [pinned, setPinned] = useState(false);
    const [pending, setPending] = useState(false);
    const [pendingCheck, setPendingCheck] = useState();
    const [ready, setReady] = useState(false);
    const [readOnly, setReadOnly] = useState(false);
    const [notice, setNotice] = useState();
    const [withData, setWithData] = useState(false);
    const [showAnswer, setShowAnswer] = useState();
    const [now, setNow] = useState(Date.now);
    const form = useRef(null);
    const base = '/' + initial.appId;
    const local = canUseApps();
    const loadState = useCallback(async (signal) => {
        const info = asObject(await action(base, undefined, signal));
        const latest = privateAppCardData(info?.card);
        if (!latest)
            throw new McpAppError(-32000, 'Invalid app');
        if (signal?.aborted)
            return;
        setApp(previous => previous.appId === latest.appId && previous.revision > latest.revision ? previous : latest);
        setPinned(info?.pinned === true);
        if (latest.kind === 'table') {
            rowChanges.dispatchEvent(new CustomEvent('definition:' + latest.appId, { detail: latest }));
            const rows = await action(base + '/rows', undefined, signal);
            if (!Array.isArray(rows))
                throw new McpAppError(-32000, 'Missing table records');
            if (!signal?.aborted)
                setRecords(rows.reverse());
            return;
        }
        const raw = asObject(await action(base + '/storage', { operation: 'get', data: { key: storageKey } }, signal));
        if (signal?.aborted)
            return;
        const parsed = raw?.found === false ? { entries: [] } : readAppState(latest.kind, raw?.value);
        setReadOnly(!parsed);
        setState(parsed ?? { entries: [] });
        setRevision(typeof raw?.revision === 'string' ? raw.revision : null);
        setNow(Date.now());
    }, [base]);
    useEffect(() => {
        if (!local)
            return;
        const abort = new AbortController();
        const load = async () => {
            try {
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
        if (!local || app.kind !== 'table')
            return;
        const receive = (event) => {
            const { keys, rows } = event.detail;
            const changed = new Set(keys);
            setRecords(previous => [...rows, ...previous.filter(entry => !changed.has(entry.key))]
                .sort((a, b) => a.key === b.key ? 0 : a.key > b.key ? -1 : 1));
        };
        rowChanges.addEventListener(app.appId, receive);
        const revise = (event) => {
            const next = event.detail;
            setApp(previous => previous.revision < next.revision ? next : previous);
        };
        rowChanges.addEventListener('definition:' + app.appId, revise);
        return () => {
            rowChanges.removeEventListener(app.appId, receive);
            rowChanges.removeEventListener('definition:' + app.appId, revise);
        };
    }, [app.appId, app.kind, local]);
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
        if (!ready || pending || locked)
            return;
        setPending(true);
        onPending?.(true);
        setNotice(undefined);
        try {
            await task();
        }
        catch (error) {
            if (error instanceof McpAppError && error.code === -32009) {
                setNotice('private.conflict');
                await loadState().catch(() => setNotice('private.failed'));
            }
            else if (error instanceof McpAppError && error.code === -32005)
                setNotice('private.full');
            else
                setNotice('private.failed');
        }
        finally {
            setPending(false);
            onPending?.(false);
        }
    }
    function changeRow({ key, expected, value }, done) {
        void run(async () => {
            const raw = asObject(await action(base + '/storage', {
                operation: value ? 'set' : 'delete', data: { key, expected, value, appRevision: app.revision },
            }));
            if (value ? typeof raw?.revision !== 'string' : raw?.deleted !== true)
                throw new McpAppError(-32000, 'Row update failed');
            const row = value ? { key, value, revision: raw.revision } : undefined;
            publishRows(app.appId, row ? [row] : [], [key]);
            done(row?.revision ?? null);
        });
    }
    function changeBatch(batch, done) {
        void run(async () => {
            const revisions = await action(base + '/batch', { ...batch, revision: app.revision });
            if (!Array.isArray(revisions) || revisions.length !== (batch.operation === 'append' ? batch.entries.length : 0)
                || !revisions.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value))) {
                throw new McpAppError(-32000, 'Missing table revisions');
            }
            const rows = batch.operation === 'append'
                ? batch.entries.map((entry, index) => ({ ...entry, revision: revisions[index] })) : [];
            publishRows(app.appId, rows, batch.entries.map(entry => entry.key));
            done(rows.map(({ key, revision }) => ({ key, revision })));
        });
    }
    function changeFields(fields, revision, done) {
        void run(async () => {
            const result = asObject(await action(base + '/fields', { revision, fields }));
            const card = privateAppCardData(result?.card);
            if (!card?.fields || card.appId !== app.appId || card.revision <= revision)
                throw new McpAppError(-32000, 'Table edit failed');
            rowChanges.dispatchEvent(new CustomEvent('definition:' + card.appId, { detail: card }));
            window.dispatchEvent(new Event(UPDATE));
            setNotice('private.fieldsSaved');
            done();
        });
    }
    function save(next, resetForm = false) {
        if (readOnly)
            return;
        return run(async () => {
            const raw = asObject(await action(base + '/storage', {
                operation: 'set', data: { key: storageKey, value: next, expected: revision },
            }));
            if (typeof raw?.revision !== 'string')
                throw new McpAppError(-32000, 'Missing app data revision');
            setState(next);
            setRevision(raw.revision);
            if (resetForm)
                form.current?.reset();
        });
    }
    async function toggleCheck(item, checked) {
        if (disabled)
            return;
        // Reflect the click immediately. Only a confirmed write changes the
        // stored state, so a conflict or failed write reveals the latest version.
        setPendingCheck({ item, checked });
        try {
            await save(updateEntry(state, item.id, checked ? 1 : 0, app.kind));
        }
        finally {
            setPendingCheck(undefined);
        }
    }
    function add(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        if (app.kind === 'timer') {
            const minutes = Number(fields.get('value'));
            if (Number.isFinite(minutes) && minutes > 0 && minutes <= 1440) {
                setNow(Date.now());
                void save({ ...state, entries: [], deadline: Date.now() + Math.ceil(minutes * 60_000) }, true);
            }
            return;
        }
        const text = String(fields.get('label') ?? '').trim();
        if (!text)
            return;
        if (state.entries.length >= 128) {
            setNotice('private.full');
            return;
        }
        const entry = { id: crypto.randomUUID(), text };
        if (app.kind === 'ledger') {
            const amount = Number(fields.get('value'));
            if (!Number.isFinite(amount) || Math.abs(amount) > 10_000_000)
                return;
            entry.cents = Math.round(amount * 100);
            const currency = fields.get('currency');
            if (typeof currency === 'string' && /^[A-Z]{3}$/u.test(currency))
                entry.currency = currency;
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
        void save({ ...state, entries: [...state.entries, entry] }, true);
    }
    function review(item, grade) {
        if (!revision)
            return;
        void run(async () => {
            const raw = asObject(await action(base + '/review', { cardId: item.id, grade, expected: revision }));
            if (typeof raw?.revision !== 'string')
                throw new McpAppError(-32000, 'Missing app data revision');
            const updated = readAppState(app.kind, raw.value);
            if (!updated)
                throw new McpAppError(-32000, 'Invalid app data');
            setState(updated);
            setRevision(raw.revision);
            setShowAnswer(undefined);
            setNow(Date.now());
        });
    }
    function exportApp() {
        return run(async () => {
            setWithData(false);
            const bundle = await action(base + '/export', { withData });
            const name = app.title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[ .]+$/u, '') || 'private-app';
            downloadDiagram(name + '.dshapp', new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
        });
    }
    const remaining = Math.max(0, Math.ceil(((state.deadline ?? 0) - now) / 1000));
    const timer = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
    const totals = new Map();
    if (app.kind === 'ledger') {
        for (const { currency = '', cents = 0 } of state.entries)
            totals.set(currency, (totals.get(currency) ?? 0) + cents);
        if (!totals.size)
            totals.set('', 0);
    }
    const due = app.kind === 'flashcards' ? nextDueFlashcard(state.entries, now) : undefined;
    const rows = app.kind === 'flashcards' ? due ? [due] : [] : state.entries;
    const busy = !ready || pending || locked;
    const disabled = busy || readOnly;
    return _jsxs("section", { className: css.privateApp, "data-private-app-id": app.appId, "aria-label": app.title, children: [_jsxs("header", { className: css.privateAppHeader, children: [_jsx("strong", { children: app.title }), local && _jsx("button", { type: "button", className: css.actionButton, disabled: busy, onClick: () => void run(async () => {
                            const desired = !pinned;
                            await action(base + '/pin', { pinned: desired });
                            setPinned(desired);
                            window.dispatchEvent(new Event(UPDATE));
                        }), children: t(pinned ? 'private.unpin' : 'private.pin') })] }), app.description && _jsx("p", { children: app.description }), !local ? _jsx("p", { children: t('private.desktop') }) : _jsxs(_Fragment, { children: [app.kind === 'timer' && _jsx("output", { className: css.privateTimer, "aria-label": t('private.remaining'), children: timer }), [...totals].map(([currency, total]) => _jsxs("output", { children: [t('private.balance'), " ", (total / 100).toFixed(2), " ", currency] }, currency)), readOnly && _jsx("p", { role: "alert", children: t('private.readOnly') }), app.kind === 'flashcards' && ready && !readOnly && rows.length === 0 && _jsx("p", { children: t('private.noDue') }), rows.length > 0 && _jsx("ul", { className: css.privateItems, children: rows.map(item => _jsxs("li", { children: [app.kind === 'checklist' ? _jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: pendingCheck?.item === item ? pendingCheck.checked : item.stage === 1, disabled: disabled, onChange: event => void toggleCheck(item, event.currentTarget.checked) }), item.text] }) : _jsx("span", { children: item.text }), app.kind === 'ledger' && _jsxs("span", { children: [((item.cents ?? 0) / 100).toFixed(2), " ", item.currency] }), app.kind === 'kanban' && _jsxs("select", { "aria-label": t('private.status'), disabled: disabled, value: item.stage ?? 0, onChange: event => void save(updateEntry(state, item.id, Number(event.currentTarget.value), app.kind)), children: [_jsx("option", { value: "0", children: t('private.todo') }), _jsx("option", { value: "1", children: t('private.doing') }), _jsx("option", { value: "2", children: t('private.done') })] }), app.kind === 'flashcards' && (showAnswer !== item.id ? _jsx("button", { type: "button", className: css.actionButton, onClick: () => setShowAnswer(item.id), children: t('private.answer') }) : _jsxs(_Fragment, { children: [_jsx("p", { children: item.detail }), flashcardGrades.map(grade => _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => review(item, grade), children: t(grade === 'good' ? 'private.remembered' : `private.${grade}`) }, grade))] })), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => void save({ ...state, entries: state.entries.filter(entry => entry.id !== item.id) }), children: t('private.remove') })] }, item.id)) }), app.fields ? _jsx(PrivateTable, { app: app, fields: app.fields, rows: records, disabled: disabled, draft: initial.draft, onChange: changeRow, onFields: changeFields, onBatch: changeBatch, t: t }, app.appId) : _jsxs("form", { className: css.privateControls, ref: form, onSubmit: add, children: [app.kind !== 'timer' && _jsx("input", { required: true, disabled: disabled, name: "label", maxLength: 250, "aria-label": t(app.kind === 'flashcards' ? 'private.question' : 'private.entry'), placeholder: t(app.kind === 'flashcards' ? 'private.question' : 'private.entry') }), app.kind === 'ledger' && _jsx("input", { required: true, disabled: disabled, name: "value", type: "number", step: "0.01", "aria-label": t('private.amount'), placeholder: t('private.amount') }), app.kind === 'ledger' && _jsx("input", { disabled: disabled, name: "currency", size: 6, maxLength: 3, pattern: "[a-zA-Z]{3}", "aria-label": t('private.currency'), placeholder: t('private.currency'), onInput: event => { event.currentTarget.value = event.currentTarget.value.toUpperCase(); } }), app.kind === 'timer' && _jsx("input", { required: true, disabled: disabled, name: "value", type: "number", min: "0.1", max: "1440", step: "0.1", "aria-label": t('private.minutes'), placeholder: t('private.minutes') }), app.kind === 'flashcards' && _jsx("input", { required: true, disabled: disabled, name: "value", maxLength: 350, "aria-label": t('private.answer'), placeholder: t('private.answer') }), _jsx("button", { type: "submit", className: css.actionButton, disabled: disabled, children: t(app.kind === 'timer' ? 'private.start' : 'private.add') }), app.kind === 'timer' && state.deadline !== undefined && _jsx("button", { type: "button", disabled: disabled, className: css.actionButton, onClick: () => void save({ ...state, deadline: undefined }), children: t('private.reset') })] }), _jsxs("footer", { className: css.privateControls, children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", disabled: busy, checked: withData, onChange: event => setWithData(event.currentTarget.checked) }), t('private.includeData')] }), _jsx("button", { type: "button", className: css.actionButton, disabled: busy, onClick: () => void exportApp(), children: t('private.export') })] }), notice && _jsx("p", { role: "status", children: t(notice) })] })] });
}
function PrivateAppsIcon({ size }) {
    return _jsxs("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.4", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: [_jsx("rect", { x: "2.2", y: "2.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "9.2", y: "2.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "2.2", y: "9.2", width: "4.6", height: "4.6", rx: "1.2" }), _jsx("rect", { x: "9.2", y: "9.2", width: "4.6", height: "4.6", rx: "1.2" })] });
}
export function PrivateAppsSidebar({ t, wide }) {
    const dialog = useRef(null);
    const fileInput = useRef(null);
    const [open, setOpen] = useState(false);
    const [apps, setApps] = useState([]);
    const [unpinned, setUnpinned] = useState(false);
    const [selected, setSelected] = useState();
    const [error, setError] = useState(false);
    const [importing, setImporting] = useState(false);
    const [pending, setPending] = useState(false);
    const [leave, setLeave] = useState();
    const locked = importing || !!leave;
    function navigate(target) {
        if (pending || importing)
            return;
        setLeave(undefined);
        if (target === 'close')
            dialog.current?.close();
        else if (target === 'back')
            setSelected(undefined);
        else
            void importApp(target);
    }
    function requestLeave(target) {
        if (locked || pending)
            return;
        // Check only active editors in this dialog, never the search field or
        // cards open in another conversation. No form contents leave the editor.
        if (dialog.current?.querySelector('[data-private-unsaved]'))
            setLeave(target);
        else
            navigate(target);
    }
    useEffect(() => {
        if (!open)
            return;
        let active;
        const refresh = () => {
            active?.abort();
            active = new AbortController();
            const { signal } = active;
            void action(unpinned ? '/unpinned' : '/pinned', undefined, signal).then(value => {
                if (!signal.aborted && Array.isArray(value))
                    setApps(value.flatMap(item => privateAppCardData(item) ?? []));
            }).catch(() => { if (!signal.aborted)
                setError(true); });
        };
        setApps([]);
        refresh();
        window.addEventListener(UPDATE, refresh);
        return () => {
            active?.abort();
            window.removeEventListener(UPDATE, refresh);
        };
    }, [open, unpinned]);
    async function importApp(file) {
        if (importing || pending)
            return;
        setImporting(true);
        setError(false);
        try {
            if (file && file.size > APP_STORAGE_QUOTA + 256 * 1024)
                throw new Error('Oversized app');
            const bundle = file ? asObject(JSON.parse(await file.text())) : {
                format: 'dshapp', version: 1, entries: [],
                definition: {
                    title: t('private.tracker'), kind: 'table',
                    fields: [
                        { id: 'item', label: t('private.item'), type: 'text' },
                        { id: 'cost', label: t('private.amount'), type: 'number' },
                        { id: 'date', label: t('private.date'), type: 'date' },
                        { id: 'paid', label: t('private.paid'), type: 'check' },
                    ],
                },
            };
            if (!bundle)
                throw new Error('Invalid app');
            const result = asObject(await action('/import', bundle));
            const card = privateAppCardData(result?.card);
            if (!card)
                throw new Error('Invalid imported app');
            setUnpinned(false);
            setSelected(card);
            window.dispatchEvent(new Event(UPDATE));
        }
        catch {
            setError(true);
        }
        finally {
            setImporting(false);
        }
    }
    if (!canUseApps())
        return null;
    return _jsxs(_Fragment, { children: [_jsxs("button", { type: "button", className: css.privateSidebarTrigger, "data-private-app-sidebar": "", "data-wide": wide ? 'wide' : 'rail', title: t('private.sidebar'), "aria-label": t('private.sidebar'), onClick: () => {
                    if (dialog.current?.open || importing || pending)
                        return;
                    setSelected(undefined);
                    setUnpinned(false);
                    setError(false);
                    dialog.current?.showModal();
                    setOpen(true);
                }, children: [_jsx(PrivateAppsIcon, { size: wide ? 15 : 18 }), wide && _jsx("span", { className: css.privateSidebarLabel, children: t('private.sidebar') })] }), _jsxs("dialog", { className: css.privateDialog, ref: dialog, "aria-label": t('private.sidebar'), onCancel: event => {
                    event.preventDefault();
                    if (leave)
                        setLeave(undefined);
                    else
                        requestLeave('close');
                }, onClose: () => { setOpen(false); setSelected(undefined); setLeave(undefined); }, children: [_jsxs("header", { className: css.privateAppHeader, children: [_jsx("strong", { children: t('private.sidebar') }), _jsx("button", { type: "button", className: css.actionButton, disabled: locked || pending, onClick: () => requestLeave('close'), children: t('card.close') })] }), _jsx("input", { type: "file", accept: ".dshapp,.dshapp.json", ref: fileInput, hidden: true, onChange: event => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            if (file)
                                requestLeave(file);
                        } }), !selected && _jsx("p", { className: css.privateHint, children: t('private.example') }), _jsxs("div", { className: css.privateControls, children: [!selected && _jsx("button", { type: "button", disabled: importing, className: css.actionButton, onClick: () => void importApp(), children: t('private.startTracker') }), !selected && _jsx("button", { type: "button", disabled: importing, className: css.actionButton, onClick: () => { setUnpinned(value => !value); setError(false); }, children: t(unpinned ? 'private.pinned' : 'private.unpinned') }), _jsx("button", { type: "button", disabled: locked || pending, className: css.actionButton, onClick: () => fileInput.current?.click(), children: t('private.import') }), selected && _jsx("button", { type: "button", className: css.actionButton, disabled: locked || pending, onClick: () => requestLeave('back'), children: t('private.back') })] }), leave && _jsxs("div", { className: css.privateControls, "data-private-leave-confirm": "", role: "alert", children: [_jsx("span", { children: t('private.unsavedTable') }), _jsx("button", { type: "button", className: css.actionButton, autoFocus: true, onClick: () => setLeave(undefined), children: t('private.stay') }), _jsx("button", { type: "button", className: css.actionButton, onClick: () => navigate(leave), children: t(typeof leave === 'string' ? 'private.discardAndLeave' : 'private.discardAndImport') })] }), error && _jsx("p", { role: "status", children: t('private.failed') }), selected ? _jsx(PrivateAppCard, { initial: selected, t: t, locked: locked, onPending: setPending }, selected.appId) : _jsx("ul", { className: css.privateItems, children: apps.map(app => _jsx("li", { children: _jsx("button", { type: "button", className: css.actionButton, disabled: importing, onClick: () => setSelected(app), children: app.title }) }, app.appId)) })] })] });
}
