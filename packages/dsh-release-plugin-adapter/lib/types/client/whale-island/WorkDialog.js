import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { artUrl } from "./model.js";
import { boardFailure } from "./board-link.js";
import { specimens, suggestedTarget } from "./work-state.js";
import { IslandIcon } from "./IslandIcon.js";
import css from './WorkDialog.module.css';
const boardErrors = {
    busy: 'taskBusy', pending: 'taskCheck', changed: 'taskChanged', invalid: 'taskInvalid', full: 'taskFull',
    unavailable: 'unavailable',
};
const stateLabel = (t, state) => t(`island.work.${state}`);
const taskLabel = (t, task) => t(task?.status === 'done'
    ? 'island.work.taskCompleted' : task?.status === 'failed' ? 'island.work.taskFailed' : 'island.work.taskUpdated');
const titleFrom = (value) => Array.from(value.trim().split(/\r?\n/u)[0]).slice(0, 64).join('');
export function WorkButton({ work, t }) {
    const { waiting, state } = work.signals;
    const badge = waiting ? 'waiting' : work.revision?.latest?.status === 'failed' ? 'failed'
        : work.revision?.latest?.status === 'done' || work.trip?.ready ? 'completed' : state;
    const label = waiting ? t('island.work.waiting') + ' ' + waiting
        : work.revision?.failed ? t('island.work.checkTask')
            : work.revision ? taskLabel(t, work.revision.latest)
                : work.trip ? t(work.trip.ready ? 'island.work.ready' : 'island.work.traveling')
                    : state !== 'idle' ? stateLabel(t, state) : t('island.work.work');
    return _jsxs("button", { type: "button", "data-island-workbench": "", "data-state": badge, "aria-label": label, title: label, "aria-haspopup": "dialog", onClick: () => work.open({
            action: waiting || (!work.trip && (state !== 'idle' || !work.board)) ? 'sessions' : 'focus',
        }), children: [_jsx(IslandIcon, { name: "link", size: 17 }), _jsx("span", { children: label })] });
}
function SessionList({ t, work, failed }) {
    return _jsxs(_Fragment, { children: [_jsx("p", { children: work.signals.targets.length ? t('island.work.sessionHint') : t('island.work.sessionEmpty') }), _jsx("div", { className: css.sessions, children: work.signals.targets.map(row => _jsxs("button", { type: "button", "data-island-session": row.state, "data-current": row.current, onClick: async () => { if (!await work.openSession(row.key))
                        failed(); }, children: [_jsx("span", { className: css.dot, "data-state": row.state }), _jsxs("span", { children: [_jsx("strong", { children: row.label || t(row.current ? 'island.work.current' : 'island.work.unnamed') }), _jsxs("small", { children: [row.label && row.current ? t('island.work.current') + ' · ' : '', row.review === 'question' ? t('chat.question') : row.review === 'approval' ? t('chat.approval')
                                            : row.review === 'plan-review' ? t('chat.plan') : stateLabel(t, row.state)] })] }), _jsx("span", { children: t(row.state === 'waiting' ? 'island.work.process' : 'island.work.openSession') }), _jsx(IslandIcon, { name: "next", size: 15 })] }, row.key)) })] });
}
function useLastStep(board, task) {
    const [last, setLast] = useState();
    useEffect(() => {
        if (!task || !board)
            return;
        const signal = new AbortController();
        void board.next(task, signal.signal).then(text => {
            if (!signal.signal.aborted)
                setLast({ task, text });
        }).catch(() => { if (!signal.signal.aborted)
            setLast(undefined); });
        return () => signal.abort();
    }, [board, task]);
    return task && last?.task === task ? last.text : '';
}
function TaskPicker({ t, work, initial, create, check }) {
    const board = work.board;
    const [tasks, setTasks] = useState();
    const [chosen, choose] = useState(initial || '');
    const [target, setTarget] = useState();
    const [problem, setProblem] = useState('');
    const [retry, setRetry] = useState(0);
    const task = tasks?.find(value => value.id === chosen);
    const species = target ?? suggestedTarget(task?.title ?? '');
    const previous = useLastStep(board, task);
    useEffect(() => {
        if (!board)
            return;
        let request;
        const refresh = () => {
            request?.abort();
            const current = request = new AbortController();
            void board.list(current.signal).then(list => {
                if (current.signal.aborted)
                    return;
                setTasks(list);
                setProblem('');
                choose(id => id || list[0]?.id || '');
            }).catch(error => {
                if (current.signal.aborted)
                    return;
                setTasks([]);
                setProblem(t(`island.work.${boardErrors[boardFailure(error)]}`));
            });
        };
        refresh();
        const off = board.subscribe(refresh);
        return () => { off(); request?.abort(); };
    }, [board, t, retry]);
    if (!board)
        return _jsx("p", { role: "status", children: t(work.signals.workspaceId ? 'island.work.unavailable' : 'island.work.needWorkspace') });
    if (!tasks)
        return _jsx("p", { role: "status", children: t('island.loading') });
    if (problem)
        return _jsxs(_Fragment, { children: [_jsx("p", { role: "alert", children: problem }), _jsxs("footer", { children: [_jsx("button", { type: "button", onClick: check, children: t('island.work.openBoard') }), _jsx("button", { type: "button", onClick: () => setRetry(n => n + 1), children: t('island.retry') })] })] });
    if (!tasks.length)
        return _jsxs(_Fragment, { children: [_jsx("p", { children: t(chosen ? 'island.work.taskChanged' : 'island.work.emptyBoard') }), _jsxs("footer", { children: [_jsx("button", { type: "button", onClick: check, children: t('island.work.openBoard') }), _jsx("button", { type: "button", "data-island-new": "", className: css.primary, onClick: create, children: t('island.work.newTask') })] })] });
    const kind = specimens[species];
    return _jsxs(_Fragment, { children: [_jsx("p", { children: t('island.work.tripIntro') }), _jsxs("div", { className: css.between, children: [_jsx("label", { htmlFor: "island-task-picker", children: t('island.work.taskChoice') }), _jsxs("button", { type: "button", className: css.link, "data-island-new": "", onClick: create, children: [_jsx(IslandIcon, { name: "add", size: 14 }), t('island.work.newTask')] })] }), _jsxs("select", { id: "island-task-picker", "data-island-pick": "", value: task?.id ?? '', onChange: event => { choose(event.currentTarget.value); setTarget(undefined); }, children: [!task && _jsx("option", { disabled: true, value: "", children: t('island.work.choose') }), tasks.map(item => _jsxs("option", { value: item.id, children: [t(item.status === 'backlog' ? 'island.work.backlog' : item.status === 'running' ? 'island.work.running' : 'island.work.todo'), " \u00B7 ", item.title] }, item.id))] }), chosen && !task && _jsx("p", { role: "alert", children: t('island.work.taskChanged') }), previous && _jsxs("p", { className: css.excerpt, children: [t('island.work.previous'), " \u00B7 ", previous] }), _jsxs("fieldset", { className: css.choices, children: [_jsx("legend", { children: t('island.work.chooseGoal') }), _jsx("div", { children: specimens.slice(0, 5).map((id, index) => _jsxs("button", { type: "button", "data-island-target": index, "aria-pressed": index === species, title: t(`island.${id}.name`), onClick: () => setTarget(index), children: [_jsx("img", { alt: "", src: artUrl('guide-' + index + '.svg') }), t(`island.work.${id}`)] }, id)) })] }), _jsxs("div", { className: css.clue, "aria-live": "polite", children: [_jsx("strong", { children: t(`island.work.${kind}Question`) }), _jsxs("p", { children: [t(`island.${kind}.region`), " \u00B7 ", t(`island.${kind}.name`), " \u00B7 ", t(`island.${kind}.habitat`)] })] }), _jsxs("footer", { children: [_jsx("button", { type: "button", "data-island-board": "", onClick: check, children: t('island.work.openBoard') }), _jsxs("button", { type: "button", className: css.primary, "data-island-start": "", disabled: !task, onClick: () => {
                            if (task) {
                                work.journey.start(board.workspaceId, task, species);
                                work.play();
                            }
                        }, children: [_jsx(IslandIcon, { name: "game" }), t('island.work.start')] })] })] });
}
function CompanionNote({ t, work, trip, save, leave, draft, initial, inspect }) {
    const { species, task, ready } = trip;
    const kind = specimens[species], name = t(`island.${kind}.name`);
    const latest = work.revision?.latest;
    const previous = useLastStep(work.board, work.revision?.failed ? undefined : latest ?? task);
    return _jsxs(_Fragment, { children: [initial && initial !== task.id && _jsx("p", { role: "status", children: t('island.work.otherTrip') }), _jsxs("div", { className: css.task, "data-island-trip": ready ? 'ready' : 'active', children: [_jsx("img", { alt: "", src: artUrl('guide-' + species + '.svg') }), _jsxs("div", { children: [_jsx("small", { children: ready ? t('island.work.found', { name }) : t(`island.${kind}.region`) + ' · ' + name }), _jsx("strong", { children: task.title }), (task.status === 'done' || task.status === 'failed') && _jsx("small", { children: taskLabel(t, task) })] })] }), work.revision && _jsxs("div", { className: css.clue, role: "status", "data-island-revision": "", children: [latest ? _jsxs(_Fragment, { children: [_jsx("strong", { children: taskLabel(t, latest) }), latest.title !== task.title && _jsx("p", { children: latest.title })] }) : _jsx("p", { children: t(`island.work.${boardErrors[work.revision.failed ?? 'changed']}`) }), _jsxs("div", { className: css.between, children: [work.revision.failed && _jsx("button", { type: "button", className: css.link, "data-island-recheck": "", onClick: work.recheck, children: t('island.retry') }), latest && _jsx("button", { type: "button", className: css.link, "data-island-refresh": "", onClick: () => work.journey.review(latest), children: t('island.work.keepNote') }), _jsx("button", { type: "button", className: css.link, onClick: inspect, children: t(work.revision.failed ? 'island.work.openBoard' : 'island.work.viewTask') })] })] }), previous && _jsxs("p", { className: css.excerpt, children: [t('island.work.previous'), " \u00B7 ", previous] }), !ready && _jsx("p", { children: t('island.work.focusHint') }), _jsxs("label", { children: [t(`island.work.${kind}Question`), _jsx("textarea", { "data-island-note": "", rows: 3, autoComplete: "off", maxLength: 600, value: trip.note, placeholder: t('island.work.next'), onChange: event => work.journey.note(event.currentTarget.value) })] }), _jsxs("div", { className: css.between, children: [_jsxs("button", { type: "button", "data-island-idea": "", className: css.link, onClick: () => draft(), children: [_jsx(IslandIcon, { name: "link", size: 15 }), t('island.work.skillUse', { name: t(`island.work.${kind}`) })] }), previous && !work.revision && _jsx("button", { type: "button", className: css.link, "data-work-include": "", onClick: () => draft(previous), children: t('island.work.lastStep') }), _jsxs("small", { children: [trip.note.length, " / 600"] })] }), _jsx("p", { children: t('island.work.notDone') }), _jsxs("footer", { children: [_jsx("button", { type: "button", className: css.link, "data-island-finish": "", onClick: leave, children: t('island.work.endTrip') }), _jsx("button", { type: "button", "data-island-play": "", onClick: work.play, children: ready ? t('island.work.continuePlaying') : t('island.work.find', { name }) }), _jsx("button", { type: "button", className: css.primary, "data-island-handoff": "", disabled: !trip.note.trim() || !work.board || !!work.revision, onClick: save, children: t('island.work.handoff') })] })] });
}
export function WorkDialog({ work, t, initial }) {
    const dialog = useRef(null);
    const lifetime = useRef(undefined);
    const saving = useRef(false);
    const [busy, setBusy] = useState(false);
    const [page, setPage] = useState(initial);
    const [prior, setPrior] = useState();
    const [error, setError] = useState('');
    const [uncertain, setUncertain] = useState(false);
    // The trusted dialog owns this flag. A scene cannot attach journal content or remove its export review.
    const [hasJournalContext, markJournal] = useState(false);
    const [content, edit] = useState(() => initial.action === 'skill' ? t(`island.work.${specimens[initial.species]}Prompt`)
        : initial.action === 'task' ? initial.text : '');
    const [title, setTitle] = useState(() => initial.action === 'task' ? titleFrom(initial.text) : '');
    const { board, trip } = work;
    const workspace = work.signals.workspaceId ?? board?.workspaceId;
    const original = useRef(workspace);
    useLayoutEffect(() => {
        const el = dialog.current;
        const controller = lifetime.current = new AbortController();
        const from = document.activeElement;
        el.showModal();
        return () => {
            controller.abort();
            el.close();
            if (from instanceof HTMLElement && from.isConnected && !document.hidden &&
                (document.activeElement === document.body || document.activeElement === el)) {
                from.focus({ preventScroll: true });
            }
        };
    }, []);
    useLayoutEffect(() => {
        if (original.current && workspace !== original.current)
            work.close();
        else
            original.current ??= workspace;
    }, [workspace, work.close]);
    useLayoutEffect(() => {
        const el = dialog.current;
        if (!el)
            return;
        el.scrollTop = 0;
        el.querySelector(page.action === 'task' && !title ? '[data-work-title]' : 'h2')?.focus({ preventScroll: true });
    }, [page.action]);
    function change(next) {
        setError('');
        setPage(next);
    }
    function close() { if (!saving.current)
        work.close(); }
    function dismiss() {
        if (saving.current)
            return;
        if (page.action === 'end')
            change({ action: 'focus' });
        else if (prior) {
            change(prior);
            setPrior(undefined);
        }
        else
            close();
    }
    function newTask(input = '', name = '') {
        if (page.action !== 'skill')
            markJournal(false);
        edit(input);
        setTitle(name || titleFrom(input));
        if (page.action === 'focus' || page.action === 'skill')
            setPrior(page);
        change({ action: 'task', text: input });
    }
    function check(id) {
        if (!work.openBoard(id))
            setError(t('island.work.unavailable'));
    }
    async function write(note) {
        const active = lifetime.current;
        if (!board || !active || active.signal.aborted || saving.current || uncertain || (note && work.revision))
            return;
        saving.current = true;
        setBusy(true);
        setError('');
        try {
            if (note) {
                await board.append(note.task, note.note.trim(), active.signal);
                if (active.signal.aborted)
                    return;
                if (work.journey.getSnapshot().trip === note)
                    work.journey.end();
                change({ action: 'saved', task: note.task, note: note.note.trim() });
            }
            else {
                const task = await board.create({
                    title: title.trim(), prompt: content.trim(), ...(hasJournalContext ? { hasJournalContext: true } : {}),
                }, active.signal);
                if (!active.signal.aborted)
                    change({ action: 'saved', task });
            }
            setPrior(undefined);
        }
        catch (cause) {
            if (active.signal.aborted)
                return;
            const code = boardFailure(cause);
            if (code === 'pending')
                setUncertain(true);
            setError(t(`island.work.${boardErrors[code]}`));
        }
        finally {
            saving.current = false;
            if (!active.signal.aborted)
                setBusy(false);
        }
    }
    const indexed = page.action === 'skill' ? specimens[page.species] : undefined;
    const tabs = page.action === 'sessions' || page.action === 'focus';
    const heading = page.action === 'saved' ? t(page.note ? 'island.work.noteSaved' : 'island.work.taskSaved')
        : page.action === 'task' ? t('island.work.newTask') : page.action === 'end' ? t('island.work.endTrip')
            : indexed ? t(`island.work.${indexed}`) : t('island.work.work');
    return _jsx("dialog", { ref: dialog, "aria-labelledby": "island-work-title", className: css.dialog, "data-island-work": page.action, onCancel: event => { event.preventDefault(); dismiss(); }, onClick: event => { if (event.target === event.currentTarget)
            close(); }, children: _jsxs("section", { "aria-busy": busy, children: [_jsxs("header", { className: css.between, children: [_jsxs("h2", { tabIndex: -1, id: "island-work-title", children: [page.action === 'saved' ? _jsx(IslandIcon, { name: "check", size: 20 }) : _jsx(IslandIcon, { name: "link", size: 19 }), heading] }), _jsx("button", { type: "button", className: css.close, "data-work-close": "", title: t('island.work.close'), "aria-label": t('island.work.close'), onClick: close, disabled: busy, children: _jsx(IslandIcon, { name: "close", size: 18 }) })] }), tabs && _jsxs("div", { role: "group", "aria-label": t('island.work.switch'), className: css.tabs, children: [_jsxs("button", { type: "button", "data-work-tab": "sessions", "aria-pressed": page.action === 'sessions', onClick: () => change({ action: 'sessions' }), children: [t('island.work.sessions'), work.signals.waiting > 0 && _jsx("small", { children: work.signals.waiting })] }), _jsxs("button", { type: "button", "data-work-tab": "focus", "aria-pressed": page.action === 'focus', onClick: () => change({ action: 'focus' }), children: [t('island.work.trips'), trip?.ready && _jsx(IslandIcon, { name: "check", size: 15 })] })] }), error && _jsx("p", { role: "alert", children: error }), uncertain && _jsx("footer", { children: _jsx("button", { type: "button", className: css.primary, onClick: () => check(trip?.task.id), children: t('island.work.checkTask') }) }), _jsxs("fieldset", { className: css.body, disabled: busy || uncertain, children: [page.action === 'sessions' && _jsx(SessionList, { work: work, t: t, failed: () => setError(t('island.work.noChat')) }), page.action === 'focus' && (trip
                            ? _jsx(CompanionNote, { work: work, t: t, trip: trip, initial: page.taskId, save: () => void write(trip), leave: () => {
                                    if (trip.note.trim())
                                        change({ action: 'end' });
                                    else {
                                        work.journey.end();
                                        change({ action: 'focus', taskId: page.taskId });
                                    }
                                }, inspect: () => check(work.revision?.failed ? undefined : trip.task.id), draft: previous => {
                                    const prompt = t(`island.work.${specimens[trip.species]}Prompt`);
                                    markJournal(!!previous);
                                    edit([t('island.work.idea', { name: trip.task.title }), trip.note.trim(), prompt,
                                        previous && t('island.work.context'), previous && t('island.work.previous') + ' · ' + previous,
                                    ].filter(Boolean).join('\n'));
                                    setPrior(page);
                                    change({ action: 'skill', species: trip.species });
                                } })
                            : _jsx(TaskPicker, { work: work, t: t, initial: page.taskId, create: () => newTask(), check: () => check() })), page.action === 'end' && _jsxs(_Fragment, { children: [_jsx("p", { children: t('island.work.leaveTripHint') }), _jsxs("footer", { children: [_jsx("button", { type: "button", onClick: dismiss, children: t('island.cancel') }), _jsx("button", { type: "button", className: css.primary, onClick: () => {
                                                work.journey.end();
                                                change(initial.action === 'focus' ? initial : { action: 'focus' });
                                            }, children: t('island.work.endTrip') })] })] }), page.action === 'skill' && indexed && _jsxs(_Fragment, { children: [_jsxs("div", { className: css.task, children: [_jsx("img", { alt: "", src: artUrl('guide-' + page.species + '.svg') }), _jsxs("div", { children: [_jsx("small", { children: t(`island.${indexed}.name`) }), _jsx("strong", { children: t(`island.work.${indexed}Question`) })] })] }), _jsxs("label", { children: [t('island.work.preview'), _jsx("textarea", { autoComplete: "off", rows: 5, "data-island-prompt": "", maxLength: 2048, value: content, onChange: event => edit(event.currentTarget.value) })] }), _jsx("p", { children: t('island.work.editHint') }), _jsxs("footer", { children: [_jsx("button", { type: "button", onClick: dismiss, children: t(prior ? 'island.work.back' : 'island.cancel') }), board && _jsx("button", { type: "button", "data-work-plan": "", disabled: !content.trim(), onClick: () => newTask(content, t(`island.work.${indexed}`)), children: t('island.work.newTask') }), _jsx("button", { type: "button", className: css.primary, "data-work-draft": "", disabled: !content.trim(), onClick: () => { if (!work.append(content.trim()))
                                                setError(t('island.chatChanged')); }, children: t('island.append') })] })] }), page.action === 'task' && _jsxs(_Fragment, { children: [_jsxs("label", { children: [t('island.work.subject'), _jsx("input", { autoComplete: "off", "data-work-title": "", maxLength: 240, value: title, placeholder: t('island.work.subjectHint'), onChange: event => setTitle(event.currentTarget.value) })] }), _jsxs("label", { children: [t('island.work.prompt'), _jsx("textarea", { autoComplete: "off", "data-work-content": "", rows: 4, maxLength: 2048, value: content, placeholder: t('island.work.promptHint'), onChange: event => edit(event.currentTarget.value) })] }), _jsx("p", { children: t(board ? 'island.work.boardHint' : 'island.work.unavailable') }), _jsxs("footer", { children: [_jsx("button", { type: "button", onClick: dismiss, children: t(prior ? 'island.work.back' : 'island.cancel') }), _jsx("button", { type: "button", className: css.primary, "data-work-create": "", disabled: !title.trim() || !content.trim() || !board, onClick: () => void write(), children: t(busy ? 'island.saving' : 'island.work.saveTask') })] })] }), page.action === 'saved' && _jsxs(_Fragment, { children: [_jsxs("div", { className: css.clue, role: "status", children: [_jsx("strong", { children: page.task.title }), _jsx("p", { children: page.note || t('island.work.savedHint') })] }), _jsxs("footer", { children: [_jsx("button", { type: "button", "data-island-open-task": "", onClick: () => check(page.task.id), children: t('island.work.viewTask') }), !page.note && !trip && _jsx("button", { type: "button", className: css.primary, "data-island-take": "", onClick: () => change({ action: 'focus', taskId: page.task.id }), children: t('island.work.takeAlong') }), (page.note || trip) && _jsx("button", { type: "button", "data-work-done": "", className: css.primary, onClick: close, children: t('island.done') })] })] })] })] }) });
}
