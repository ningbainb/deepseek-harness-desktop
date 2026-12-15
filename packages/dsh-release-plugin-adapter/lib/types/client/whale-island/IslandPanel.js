import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { parseBackup, RECORD_LIMIT, sameRecord, UNLOCKS } from "../../core/island.js";
import { outfitName } from "./model.js";
import { exportSave } from "./station.js";
import { useWorkbench } from "./use-workbench.js";
import { WorkButton, WorkDialog } from "./WorkDialog.js";
import { Guide } from "./Guide.js";
import { Scene } from "./Scene.js";
import { IslandIcon } from "./IslandIcon.js";
import css from './IslandPanel.module.css';
const views = ['game', 'guide', 'studio'];
const total = (record) => record.counts.reduce((a, b) => a + b, 0);
export function IslandPanel({ en, t, controller }) {
    const { store, back, open } = controller;
    const { record, view, generation, phase } = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const [outfit, setOutfit] = useState(null);
    const [modal, setModal] = useState();
    const [expanded, setExpanded] = useState(false);
    const [draft, setDraft] = useState('');
    const draftOwner = useRef(undefined);
    const [incoming, setIncoming] = useState();
    const [previous, setPrevious] = useState();
    const [error, setError] = useState('');
    const asset = useRef(undefined);
    const dialog = useRef(null);
    const input = useRef(null);
    const backRef = useRef(null);
    const labels = {
        game: t('island.game'), guide: t('island.guide'), studio: t('island.studio'),
    };
    const waiting = phase === 'initial' || phase === 'loading';
    const damaged = phase === 'invalid';
    const offline = phase === 'offline';
    const conflict = phase === 'conflict';
    const warn = conflict || phase === 'unsaved';
    const inProgress = phase === 'saving' || phase === 'replacing';
    const work = useWorkbench(controller, !!modal || waiting || offline || damaged);
    const activeDialog = !!modal || !!work.request;
    const workspaceId = work.signals.workspaceId;
    useLayoutEffect(() => {
        if (modal === 'draft' && draftOwner.current !== workspaceId) {
            setDraft('');
            setModal(undefined);
        }
    }, [modal, workspaceId]);
    const saves = t('island.saves');
    const canImport = phase === 'ready' || damaged;
    const identical = !!incoming && !damaged && sameRecord(record, incoming);
    const title = modal === 'draft' ? t('island.draftTitle')
        : modal === 'import' ? (identical ? t('island.identical') : t('island.importTitle'))
            : modal === 'reload' ? t('island.reloadTitle') : saves;
    const returnText = t('island.back');
    const expandLabel = expanded ? t('island.restoreView') : t('island.expand');
    const expand = () => {
        setExpanded(value => !value);
        document.querySelector('iframe[data-island-scene]')?.focus({ preventScroll: true });
    };
    const lock = outfit ? UNLOCKS[outfit] - record.score : 0;
    const embark = lock > 0 ? t('island.shortUnlock', { n: lock })
        : t('island.embark');
    const status = conflict ? t('island.conflict')
        : phase === 'unsaved' ? t('island.unsaved')
            : offline ? t('island.offline')
                : damaged ? t('island.invalid')
                    : inProgress ? t('island.saving') : t('island.autoSave');
    const show = (which) => { setError(''); setModal(which); };
    const close = () => {
        if (phase === 'replacing')
            return;
        setIncoming(undefined);
        setDraft('');
        show();
    };
    useEffect(() => {
        const escape = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
                || activeDialog || !controller.current())
                return;
            // The desktop menu may already have restored focus by the time this key
            // bubbles to window. Only act on the original target inside our panel.
            if (event.target !== document.body && (!(event.target instanceof Element)
                || !event.target.closest('[data-dsh-whale-island]')))
                return;
            if (document.querySelector('dialog[open]'))
                return;
            event.preventDefault();
            if (expanded)
                setExpanded(false);
            else
                back();
        };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [activeDialog, controller, back, expanded]);
    useEffect(() => {
        // Loading or replacing a save can finish after the user has moved elsewhere.
        backRef.current?.focus({ preventScroll: true });
    }, [view]);
    useEffect(() => {
        if (view === 'guide')
            asset.current = undefined;
        setOutfit(null);
    }, [view, generation]);
    useEffect(() => {
        const element = dialog.current;
        if (!element)
            return;
        if (modal) {
            if (!element.open)
                element.showModal();
            element.querySelector('[data-initial-focus]')?.focus();
        }
        else if (element.open) {
            element.close();
            element.parentElement?.querySelector('iframe[data-island-scene]')?.focus({ preventScroll: true });
        }
    }, [modal]);
    useEffect(() => {
        if (modal !== 'save' || !canImport)
            return;
        const cancel = new AbortController();
        setPrevious(undefined);
        void store.previous(cancel.signal).then(value => {
            if (value && !cancel.signal.aborted && (damaged || !sameRecord(record, value)))
                setPrevious(value);
        }).catch(() => { });
        return () => cancel.abort();
    }, [store, modal, canImport, record, damaged]);
    async function pick(file) {
        if (!file)
            return;
        try {
            const parsed = file.size <= RECORD_LIMIT && parseBackup(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
            if (!parsed)
                throw new Error('Invalid backup');
            if (!dialog.current?.open || !controller.current())
                return;
            setIncoming(parsed);
            show('import');
        }
        catch {
            setError(t('island.invalidFile'));
        }
    }
    async function restore() {
        if (!incoming)
            return;
        if (await store.restore(incoming)) {
            setIncoming(undefined);
            setModal(undefined);
            setError('');
        }
        else {
            show('save');
            setError(t('island.importFailed'));
        }
    }
    const describe = (value) => t('island.summary', {
        total: total(value), score: value.score, outfit: outfitName(value.outfit, t),
    });
    return _jsxs("section", { className: css.panel, "data-dsh-whale-island": view, "data-expanded": expanded, "aria-label": labels[view], children: [_jsxs("header", { className: css.toolbar, children: [_jsxs("button", { type: "button", "data-island-back": "", className: css.back, ref: backRef, onClick: back, title: returnText, "aria-label": returnText, children: [_jsx("svg", { width: "17", height: "17", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: "m10 5-7 7 7 7M4 12h16" }) }), _jsx("span", { children: t('island.workbench') })] }), _jsx("div", { className: css.switcher, role: "group", "aria-label": t('island.views'), children: views.map(id => _jsxs("button", { type: "button", "data-island-view": id, "aria-pressed": view === id, title: labels[id], "aria-label": labels[id], onClick: () => { if (id !== view)
                                open(id); }, children: [_jsx(IslandIcon, { name: id === 'guide' ? 'book' : id }), _jsx("span", { children: labels[id] })] }, id)) }), _jsxs("div", { className: css.end, children: [!waiting && !offline && !damaged && _jsx(WorkButton, { t: t, work: work }), view === 'studio' && !waiting && !offline && !damaged &&
                                _jsx("button", { type: "button", "data-island-embark": "", className: css.primary, disabled: !outfit || lock > 0, title: outfit ? outfitName(outfit, t) + ' · ' + embark : t('island.fitting'), onClick: () => { if (outfit && store.wear(outfit))
                                        open('game'); }, children: embark }), _jsx("button", { type: "button", "data-island-expand": "", className: css.expand, onClick: expand, "aria-pressed": expanded, title: expandLabel, "aria-label": expandLabel, children: _jsx("svg", { width: "17", height: "17", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: expanded ? 'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6' }) }) }), _jsx("button", { type: "button", "data-island-saves": "", disabled: waiting || offline, onClick: () => show('save'), "aria-label": saves, title: saves, "aria-haspopup": "dialog", className: css.saves, "data-warn": warn || damaged, children: _jsx("svg", { width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", children: _jsx("path", { d: "M4 3h13l4 4v12q0 2-2 2H5q-2 0-2-2V5q0-2 1-2ZM8 3v6h8V3M7 21v-7h10v7" }) }) })] })] }), warn && _jsxs("div", { className: css.warning, role: "status", children: [_jsx("span", { children: status }), _jsx("button", { type: "button", onClick: () => show('save'), children: saves })] }), _jsx("main", { className: css.content, children: waiting ? _jsx("div", { role: "status", className: css.message, children: t('island.loading') })
                    : offline || damaged ? _jsxs("div", { className: css.message, role: "alert", children: [_jsx("strong", { children: damaged ? t('island.restoreTitle') : t('island.offline') }), damaged && _jsx("span", { children: status }), _jsxs("div", { className: css.row, children: [_jsx("button", { type: "button", onClick: () => void store.load(true), children: t('island.reload') }), damaged && _jsx("button", { type: "button", className: css.primary, onClick: () => show('save'), children: saves })] })] })
                        : view === 'guide' ? _jsx(Guide, { record: record, t: t, open: open, wear: store.wear, skill: species => work.open({ action: 'skill', species }) }, generation)
                            : view === 'game' && !work.connected ? null
                                : _jsx(Scene, { view: view, en: en, t: t, controller: controller, held: activeDialog, asset: asset, work: work.pulse, explore: work.explore, workbench: work.open, workspaceId: view === 'game' ? workspaceId : undefined, expanded: expanded, expand: expand, preview: setOutfit, review: text => { draftOwner.current = workspaceId; setDraft(text); show('draft'); } }, view + generation + (en ? 'en' : 'zh') + (view === 'game' ? workspaceId ?? '' : '')) }), work.request && _jsx(WorkDialog, { work: work, initial: work.request, t: t }), _jsx("dialog", { className: css.dialog, ref: dialog, "aria-labelledby": "whale-modal-title", onCancel: event => { event.preventDefault(); close(); }, onClick: event => { if (event.target === event.currentTarget)
                    close(); }, children: _jsxs("section", { children: [_jsx("h2", { id: "whale-modal-title", children: title }), modal === 'save' && _jsxs(_Fragment, { children: [!damaged && _jsx("strong", { children: describe(record) }), _jsx("p", { children: status }), _jsx("input", { type: "file", hidden: true, ref: input, accept: ".json,application/json", onChange: event => { void pick(event.currentTarget.files?.[0]); event.currentTarget.value = ''; } }), _jsxs("div", { className: css.row, children: [!damaged && _jsx("button", { type: "button", "data-island-export": "", onClick: () => exportSave(record), children: t('island.export') }), !warn && _jsx("button", { type: "button", "data-island-import": "", disabled: !canImport, onClick: () => input.current?.click(), children: t('island.import') }), canImport && previous && _jsx("button", { type: "button", "data-island-previous": "", onClick: () => { setIncoming(previous); show('import'); }, children: t('island.previous') }), phase === 'unsaved' && _jsx("button", { type: "button", onClick: store.retry, children: t('island.retrySave') }), conflict && _jsx("button", { type: "button", onClick: () => show('reload'), children: t('island.latest') })] })] }), modal === 'reload' && _jsx("p", { children: t('island.reloadConfirm') }), modal === 'import' && incoming && _jsxs(_Fragment, { children: [!damaged && _jsxs("p", { children: [t('island.current'), describe(record)] }), _jsxs("strong", { children: [t('island.incoming'), describe(incoming)] }), _jsx("p", { children: identical ? t('island.skipImport')
                                        : t('island.replaceConfirm') })] }), modal === 'draft' && _jsxs(_Fragment, { children: [_jsx("p", { children: t('island.draftHint') }), _jsx("textarea", { autoComplete: "off", rows: 5, maxLength: 2048, value: draft, "aria-label": t('island.request'), onChange: event => setDraft(event.target.value) })] }), error && _jsx("p", { role: "alert", children: error }), _jsxs("footer", { className: css.row, children: [_jsx("button", { type: "button", "data-initial-focus": "", disabled: phase === 'replacing', onClick: () => { if (modal === 'reload' || modal === 'import')
                                        show('save');
                                    else
                                        close(); }, children: modal === 'save' ? t('island.done') : t('island.cancel') }), modal === 'import' && !identical && _jsx("button", { type: "button", "data-island-confirm": "", disabled: inProgress, className: css.primary, onClick: () => void restore(), children: t('island.backupImport') }), modal === 'reload' && _jsx("button", { type: "button", className: css.primary, onClick: () => { close(); void store.load(true); }, children: t('island.confirmReload') }), modal === 'draft' && _jsx("button", { type: "button", "data-island-append": "", className: css.primary, disabled: !draft.trim(), onClick: () => {
                                        if (draftOwner.current !== workspaceId || !controller.append(draft.trim()))
                                            setError(t('island.chatChanged'));
                                        else {
                                            const station = work.journey.station(workspaceId);
                                            if (station)
                                                work.journey.remember(workspaceId, '', station.includeReport);
                                        }
                                    }, children: t('island.append') })] })] }) })] });
}
