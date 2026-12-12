import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { APP_ENTRY_LIMIT } from "../core/private-app.js";
import { TABLE_FIELD_LIMIT, newRowKey, tableCells, tableFields, tableTotal, tableTypes, } from "../core/private-table.js";
import { previewTablePaste } from "../core/table-paste.js";
import css from './artifact.module.css';
const pageSize = 8;
// Old records may predate this field. An untouched mixed checkbox is missing,
// not an explicit "no". The browser clears indeterminate on the first click.
function CheckCell({ name, value, disabled }) {
    const box = useRef(null);
    useLayoutEffect(() => {
        if (box.current)
            box.current.indeterminate = value === undefined;
    }, [value]);
    return _jsx("input", { ref: box, name: name, type: "checkbox", disabled: disabled, defaultChecked: value === true });
}
function FieldEditor({ app, fields, disabled, onFields, t, close }) {
    const [revision, setRevision] = useState(app.revision);
    const [names, setNames] = useState({});
    const [added, setAdded] = useState([]);
    const [invalid, setInvalid] = useState(false);
    const conflict = revision !== app.revision;
    // Apply only edited labels by stable ID. A concurrent update can add,
    // rename or reorder other fields without discarding the user's draft.
    const proposed = [...fields.map(field => ({ ...field, label: names[field.id] ?? field.label })), ...added];
    const changed = added.length > 0 || fields.some((field, i) => proposed[i].label.trim() !== field.label);
    function submit(event) {
        event.preventDefault();
        if (!changed || conflict || disabled)
            return;
        let next;
        try {
            next = tableFields(proposed);
        }
        catch {
            setInvalid(true);
            return;
        }
        onFields(next, revision, close);
    }
    function update(id, patch) {
        setAdded(previous => previous.map(field => field.id === id ? { ...field, ...patch } : field));
    }
    return _jsxs("form", { className: css.fieldEditor, "data-private-unsaved": changed || undefined, onSubmit: submit, onInput: () => setInvalid(false), "aria-label": t('private.editFields'), children: [proposed.map(({ id, type, label }, index) => {
                const saved = fields[index];
                return _jsxs("div", { className: css.fieldLine, children: [_jsx("input", { required: true, maxLength: 40, disabled: disabled, autoFocus: !saved, value: label, "aria-label": t('private.fieldName') + ' ' + (index + 1), placeholder: t('private.fieldName'), onChange: event => {
                                const value = event.currentTarget.value;
                                if (saved)
                                    setNames({ ...names, [id]: value });
                                else
                                    update(id, { label: value });
                            } }), saved ? _jsx("span", { children: t(`private.type.${type}`) }) : _jsxs(_Fragment, { children: [_jsx("select", { disabled: disabled, "aria-label": t('private.fieldType') + ' ' + (index + 1), value: type, onChange: event => update(id, { type: event.currentTarget.value }), children: tableTypes.map(kind => _jsx("option", { value: kind, children: t(`private.type.${kind}`) }, kind)) }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => { setAdded(added.filter(field => field.id !== id)); setInvalid(false); }, children: t('private.dropNew') })] }), conflict && saved && label !== saved.label && _jsxs("span", { children: [t('private.currentLabel'), " ", saved.label] })] }, id);
            }), _jsxs("div", { className: css.privateControls, children: [_jsx("button", { type: "button", className: css.actionButton, disabled: disabled || proposed.length >= TABLE_FIELD_LIMIT, onClick: () => setAdded([...added, { id: 'col_' + crypto.randomUUID().slice(0, 8), label: '', type: 'text' }]), children: t('private.addField') }), _jsx("button", { type: "submit", className: css.actionButton, disabled: disabled || !changed || conflict, children: t('private.saveFields') }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: close, children: t('private.cancel') })] }), conflict && _jsxs("div", { className: css.privateControls, role: "status", children: [t('private.fieldsConflict'), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => setRevision(app.revision), children: t('private.fieldsReviewed') })] }), invalid && _jsx("p", { role: "alert", children: t('private.invalidFields') })] });
}
function PasteRows({ fields, app, rows, disabled, onBatch, t, close }) {
    const [text, setText] = useState('');
    const [header, setHeader] = useState();
    const [version, setVersion] = useState(app.revision);
    // A retry uses the same keys. Descending suffixes preserve spreadsheet order.
    const [prefix] = useState(() => newRowKey(crypto.randomUUID()).slice(0, -3));
    const remaining = APP_ENTRY_LIMIT - rows.length;
    const preview = useMemo(() => previewTablePaste(text, fields, remaining, header), [text, fields, remaining, header]);
    const conflict = version !== app.revision;
    const sample = preview.rows[0];
    function append() {
        if (disabled || !sample || conflict)
            return;
        const entries = preview.rows.map((value, index) => ({
            key: prefix + (APP_ENTRY_LIMIT - index).toString(16).padStart(3, '0'), value,
        }));
        onBatch({ operation: 'append', entries }, close);
    }
    return _jsxs("section", { className: css.fieldEditor, "data-private-unsaved": !!text.trim() || undefined, "aria-label": t('private.paste'), children: [_jsx("p", { className: css.privateHint, children: t('private.pasteHint') }), _jsx("textarea", { rows: 4, "aria-label": t('private.paste'), value: text, disabled: disabled, autoFocus: true, autoComplete: "off", spellCheck: false, onChange: event => setText(event.currentTarget.value), onPaste: event => event.stopPropagation() }), _jsxs("div", { className: css.privateControls, children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", disabled: disabled, checked: preview.header, onChange: event => setHeader(event.currentTarget.checked) }), t('private.header')] }), _jsx("output", { children: t('private.records').replace('{count}', String(preview.total)) })] }), preview.issue && _jsx("p", { role: "alert", children: t(preview.issue === 'header' ? 'private.headerError' : 'private.capacity').replace('{count}', String(remaining)) }), preview.errors.length > 0 && _jsxs("p", { role: "alert", children: [t('private.rowErrors'), " ", preview.errors.join(', ')] }), sample && _jsxs("p", { className: css.privateHint, children: [t('private.firstRow'), " ", preview.columns.map(({ id, label }) => {
                        const value = sample[id];
                        return label + ' · ' + (typeof value === 'boolean' ? t(value ? 'private.yes' : 'private.no') : value ?? '-');
                    }).join(' / ')] }), _jsxs("div", { className: css.privateControls, children: [conflict && _jsxs(_Fragment, { children: [_jsx("span", { role: "status", children: t('private.fieldsConflict') }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: () => setVersion(app.revision), children: t('private.fieldsReviewed') })] }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled || !sample || conflict, onClick: append, children: t('private.confirmPaste') }), _jsx("button", { type: "button", className: css.actionButton, disabled: disabled, onClick: close, children: t('private.cancel') })] })] });
}
export function PrivateTable({ app, fields, rows, draft, disabled, onChange, onFields, onBatch, t }) {
    const [editingFields, setEditingFields] = useState(false);
    const [pasting, setPasting] = useState(false);
    const [batchUndo, setBatchUndo] = useState();
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(0);
    const [editing, setEditing] = useState();
    const [switchKey, setSwitchKey] = useState();
    const [changed, setChanged] = useState(false);
    const [ignored, setIgnored] = useState();
    const [undo, setUndo] = useState();
    const [invalid, setInvalid] = useState(false);
    const [copied, setCopied] = useState();
    const form = useRef(null);
    const ref = useRef(null);
    const view = useMemo(() => {
        const term = query.trim().toLowerCase();
        const matches = term ? rows.filter(row => Object.values(row.value).some(cell => typeof cell === 'string' && cell.toLowerCase().includes(term))) : rows;
        const totals = fields.filter(field => field.type === 'number').map(field => ({
            ...field, total: tableTotal(matches, field.id),
        }));
        return { matches, totals };
    }, [rows, query, fields]);
    const count = view.matches.length;
    const pages = Math.ceil(count / pageSize);
    const current = Math.max(0, Math.min(page, pages - 1));
    const visible = view.matches.slice(current * pageSize, (current + 1) * pageSize);
    const proposal = draft && draft.key !== ignored && !rows.some(row => row.key === draft.key) ? draft : undefined;
    const source = editing ?? proposal;
    const switchRow = switchKey && rows.find(row => row.key === switchKey);
    const full = !editing && rows.length >= APP_ENTRY_LIMIT;
    const stale = editing && !rows.some(row => row.key === editing.key && row.revision === editing.revision);
    const canUndo = undo && (rows.find(row => row.key === undo.key)?.revision ?? null) === undo.expected;
    const canUndoBatch = useMemo(() => {
        if (!batchUndo)
            return false;
        const versions = new Map(rows.map(row => [row.key, row.revision]));
        return batchUndo.every(row => versions.get(row.key) === row.revision);
    }, [rows, batchUndo]);
    function trackEdit(event) {
        const cells = event.currentTarget.elements;
        setChanged(fields.some(({ id, type }) => {
            const cell = cells.namedItem('cell-' + id);
            if (cell instanceof HTMLInputElement && type === 'check') {
                return (cell.indeterminate ? undefined : cell.checked) !== (source ? source.value[id] : false);
            }
            return (cell instanceof HTMLInputElement || cell instanceof HTMLTextAreaElement)
                && (cell.validity.badInput || cell.value !== cell.defaultValue);
        }));
        setSwitchKey(undefined);
        setInvalid(false);
    }
    function resetEdit(row) {
        setChanged(false);
        setSwitchKey(undefined);
        setEditing(row);
        setInvalid(false);
    }
    function focusForm() {
        requestAnimationFrame(() => form.current?.querySelector('input, textarea')?.focus());
    }
    function startEdit(row) {
        if (editing?.key === row.key && editing.revision === row.revision)
            setSwitchKey(undefined);
        else if (changed) {
            setSwitchKey(row.key);
            return;
        }
        else
            resetEdit(row);
        focusForm();
    }
    function commit(change, revert = false) {
        const previous = rows.find(row => row.key === change.key);
        onChange(change, revision => {
            setBatchUndo(undefined);
            setUndo(revert ? undefined : { key: change.key, expected: revision, value: previous?.value });
            if (proposal?.key === change.key)
                setIgnored(change.key);
            if (editing?.key === change.key || (change.value && !previous && !revert))
                resetEdit();
            if (change.value && !previous && !revert) {
                form.current?.reset();
                setQuery('');
                setPage(0);
            }
            setInvalid(false);
        });
    }
    function save(event) {
        event.preventDefault();
        if (stale || disabled || full)
            return;
        const input = {};
        for (const { id, type } of fields) {
            const cell = event.currentTarget.elements.namedItem('cell-' + id);
            if (cell instanceof HTMLInputElement && type === 'check') {
                if (!cell.indeterminate)
                    input[id] = cell.checked;
            }
            else if (cell instanceof HTMLInputElement || cell instanceof HTMLTextAreaElement) {
                input[id] = cell.value;
            }
            else {
                setInvalid(true);
                return;
            }
        }
        if (!editing && fields.some(field => field.type !== 'check') && !Object.values(input).some(value => value === true || typeof value === 'string' && value.trim())) {
            setInvalid(true);
            return;
        }
        let value;
        try {
            value = tableCells(fields, input);
        }
        catch {
            setInvalid(true);
            return;
        }
        commit({ key: source?.key ?? newRowKey(crypto.randomUUID()), value, expected: editing?.revision ?? null });
    }
    // Only the user-selected design goes to the clipboard. Exclude records, drafts and instructions.
    const design = JSON.stringify({ appId: app.appId, revision: app.revision, kind: app.kind, title: app.title, fields });
    async function copyDesign() {
        try {
            await navigator.clipboard.writeText(design);
            setCopied(app.revision);
        }
        catch {
            ref.current?.focus();
            ref.current?.select();
        }
    }
    return _jsxs("div", { className: css.privateTable, "data-private-table": "", children: [!editing && proposal && _jsx("p", { children: t('private.reviewDraft') }), _jsxs("form", { ref: form, "data-private-unsaved": changed || undefined, onSubmit: save, onInput: trackEdit, children: [_jsx("div", { className: css.tableFields, children: fields.map(({ id, label, type }) => _jsxs("label", { children: [_jsx("span", { children: label }), type === 'check' ? _jsx(CheckCell, { name: 'cell-' + id, disabled: disabled, value: source ? source.value[id] : false })
                                    : type === 'text' ? _jsx("textarea", { name: 'cell-' + id, disabled: disabled, defaultValue: String(source?.value[id] ?? ''), rows: Math.min(4, String(source?.value[id] ?? '').split('\n').length), onPaste: event => event.stopPropagation() })
                                        : _jsx("input", { name: 'cell-' + id, disabled: disabled, type: type, defaultValue: String(source?.value[id] ?? ''), maxLength: 250, step: type === 'number' ? '0.01' : undefined })] }, id)) }), _jsxs("div", { className: css.privateControls, children: [_jsx("button", { className: css.actionButton, type: "submit", disabled: disabled || stale || full, children: t(editing ? 'private.save' : proposal ? 'private.acceptDraft' : 'private.add') }), source && _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => {
                                    if (!editing)
                                        setIgnored(source.key);
                                    resetEdit();
                                }, children: t(editing ? 'private.cancel' : 'private.skipDraft') }), undo && canUndo && _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => commit(undo, true), children: t('private.undo') }), batchUndo && (canUndoBatch ? _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => onBatch({ operation: 'undo', entries: batchUndo }, () => setBatchUndo(undefined)), children: t('private.undoPaste') })
                                : _jsx("span", { role: "status", children: t('private.pasteConflict') })), _jsx("button", { className: css.actionButton, type: "button", disabled: disabled || editingFields || pasting, "aria-expanded": editingFields, onClick: () => setEditingFields(true), children: t('private.editFields') }), _jsx("button", { className: css.actionButton, type: "button", disabled: disabled || editingFields || pasting, "aria-expanded": pasting, onClick: () => setPasting(true), children: t('private.paste') }), (invalid || full || stale) && _jsx("span", { role: "status", children: t(full ? 'private.full' : stale ? 'private.stale' : 'private.invalid') })] })] }, editing ? editing.key + '/' + editing.revision : proposal?.key ?? 'new'), switchRow && _jsxs("div", { className: css.privateControls, role: "alert", children: [_jsx("span", { children: t('private.unsavedRow') }), _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, autoFocus: true, onClick: () => { setSwitchKey(undefined); focusForm(); }, children: t('private.keepEditing') }), _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => { resetEdit(switchRow); focusForm(); }, children: t('private.discardAndSwitch') })] }), editingFields && _jsx(FieldEditor, { app: app, fields: fields, disabled: disabled, t: t, onFields: onFields, close: () => setEditingFields(false) }), pasting && _jsx(PasteRows, { fields: fields, app: app, rows: rows, disabled: disabled, t: t, close: () => setPasting(false), onBatch: (batch, done) => onBatch(batch, versions => {
                    setUndo(undefined);
                    setBatchUndo(versions);
                    setQuery('');
                    setPage(0);
                    done(versions);
                }) }), rows.length > 0 && _jsxs(_Fragment, { children: [_jsxs("div", { className: css.privateControls, children: [_jsx("input", { type: "search", value: query, placeholder: t('private.find'), "aria-label": t('private.find'), onChange: event => { setQuery(event.currentTarget.value); setPage(0); } }), _jsx("output", { children: t('private.records').replace('{count}', String(count)) }), view.totals.map(field => _jsxs("output", { children: [field.label, " ", t('private.balance'), " ", field.total] }, field.id))] }), count > 0 && _jsx("div", { className: css.tableScroll, children: _jsxs("table", { "aria-label": app.title, children: [_jsx("thead", { children: _jsxs("tr", { children: [fields.map(field => _jsx("th", { scope: "col", children: field.label }, field.id)), _jsx("th", { scope: "col", children: t('private.actions') })] }) }), _jsx("tbody", { children: visible.map(row => _jsxs("tr", { children: [fields.map(({ id }) => {
                                                const cell = row.value[id];
                                                return _jsx("td", { children: typeof cell === 'boolean' ? t(cell ? 'private.yes' : 'private.no') : cell ?? '-' }, id);
                                            }), _jsxs("td", { children: [_jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => startEdit(row), children: t('private.edit') }), _jsx("button", { className: css.actionButton, type: "button", disabled: disabled, onClick: () => commit({ key: row.key, expected: row.revision }), children: t('private.remove') })] })] }, row.key)) })] }) }), pages > 1 && _jsxs("div", { className: css.privateControls, children: [_jsx("button", { type: "button", className: css.actionButton, disabled: !current, onClick: () => setPage(current - 1), children: t('private.prev') }), _jsxs("span", { children: [current + 1, " / ", pages] }), _jsx("button", { type: "button", className: css.actionButton, disabled: current + 1 >= pages, onClick: () => setPage(current + 1), children: t('private.next') })] })] }), _jsxs("details", { onToggle: () => setCopied(undefined), children: [_jsx("summary", { children: t('private.customize') }), _jsx("p", { children: t('private.copyHint') }), _jsx("textarea", { ref: ref, readOnly: true, rows: 2, value: design, "aria-label": t('private.design'), onFocus: event => event.currentTarget.select() }), _jsx("button", { className: css.actionButton, type: "button", onClick: () => void copyDesign(), children: t(copied === app.revision ? 'private.copied' : 'private.design') })] })] });
}
