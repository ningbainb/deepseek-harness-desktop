import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import { IslandIcon } from "./IslandIcon.js";
import { attentionOptions, navigateAttention } from "./session-attention.js";
import css from './ReturnButton.module.css';
function reviewKind(item, t) {
    if (item.kind === 'question')
        return t('chat.question');
    if (item.kind === 'approval')
        return t('chat.approval');
    if (item.kind === 'plan-review')
        return t('chat.plan');
    return t('chat.pending');
}
function RequestPicker({ items, label, t, select }) {
    const id = useId();
    const [expanded, setExpanded] = useState(false);
    const first = items[0];
    const many = items.length > 1;
    const detail = many ? t('chat.choose') : (first.title || t('island.work.unnamed'));
    const kind = reviewKind(first, t);
    const tip = (many ? label + ' ' + items.length : label === kind ? label : label + ' · ' + kind) + ' · ' + detail;
    return _jsxs(_Fragment, { children: [_jsxs("button", { type: "button", className: css.pending, "data-dsh-review": "", title: tip, "aria-label": tip, "aria-haspopup": many ? 'dialog' : undefined, "aria-expanded": many ? expanded : undefined, popoverTarget: many ? id : undefined, onClick: many ? undefined : () => select(first), children: [_jsx(IslandIcon, { name: !many && first.kind === 'approval' ? 'approval' : 'review' }), _jsx("span", { children: label }), many && _jsx("b", { children: items.length })] }, many ? 'choose' : first.key), many && _jsxs("div", { id: id, popover: "auto", role: "dialog", "aria-label": t('chat.choose'), className: css.picker, "data-dsh-review-list": "", onToggle: event => {
                    const open = event.newState === 'open';
                    setExpanded(open);
                    if (open)
                        event.currentTarget.querySelector('button')?.focus({ preventScroll: true });
                }, onKeyDown: event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
                        return;
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
                        return;
                    event.preventDefault();
                    event.stopPropagation();
                    const rows = Array.from(event.currentTarget.querySelectorAll('button'));
                    const index = rows.indexOf(document.activeElement);
                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
                        : (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
                    rows[next]?.focus();
                }, children: [_jsx("div", { className: css.heading, children: t('chat.choose') }), items.map((item, index) => _jsxs("button", { type: "button", title: item.title || undefined, onClick: event => {
                            event.currentTarget.closest('[popover]')?.hidePopover();
                            select(item);
                        }, children: [_jsx(IslandIcon, { name: item.kind === 'approval' ? 'approval' : 'review' }), _jsx("bdi", { children: item.title || (t('island.work.unnamed') + ' ' + (index + 1)) }), _jsx("span", { className: css.kind, children: reviewKind(item, t) }), _jsx(IslandIcon, { name: "next", size: 14 })] }, JSON.stringify([item.id, item.key])))] })] });
}
// List subscriptions live only while there is something to review or return to.
function ReviewActions({ ctx, path, sessionId, t, history, link }) {
    const catalog = ctx.get('sessions', false)?.list;
    const workspaces = ctx.get('workspaces', false)?.list;
    useObservable(catalog);
    useObservable(workspaces);
    const [failed, setFailed] = useState(false);
    const options = attentionOptions(ctx, sessionId, link);
    if (!options)
        return null;
    const { back, requests } = options;
    const go = (request) => setFailed(!navigateAttention(ctx, path, history, options, link, request));
    const backTitle = back?.title ? t('chat.back') + ' · ' + back.title : t('chat.back');
    return _jsxs(_Fragment, { children: [back && _jsxs("div", { className: css.return, children: [_jsxs("button", { type: "button", title: backTitle, "aria-label": backTitle, "data-dsh-review-back": "", onClick: () => go(), children: [_jsx(IslandIcon, { name: "return" }), _jsx("span", { children: t('chat.back') })] }), _jsx("button", { type: "button", title: t('island.work.dismiss'), "aria-label": t('island.work.dismiss'), "data-dsh-review-dismiss": "", onClick: () => path.set(), children: _jsx(IslandIcon, { name: "close", size: 13 }) })] }), !!requests.length && _jsx(RequestPicker, { t: t, items: requests, select: go, label: link?.sessionId === sessionId ? t('chat.next') : t('chat.pending') }, requests.length > 1 ? 'list' : 'direct'), failed && _jsx("span", { role: "status", className: css.error, children: t('chat.stale') })] });
}
// RC1 exposes both arrow functions and receiver-dependent store methods.
function useObservable(source) {
    const subscribe = useCallback((notify) => source?.subscribe(notify) ?? (() => { }), [source]);
    return useSyncExternalStore(subscribe, () => source?.getSnapshot());
}
export function SessionActions(props) {
    const { ctx, sessionId, t, path, resume } = props;
    const link = useSyncExternalStore(path.subscribe, path.getSnapshot);
    const pending = ctx.get('uiSession', false)?.pendingInteractions;
    const requests = useObservable(pending);
    const here = link?.sessionId === sessionId;
    const island = here && !link.chat;
    const review = (here && !!link.chat) || !!requests?.size;
    if (!island && !review)
        return null;
    const label = t('island.work.resume');
    return _jsxs("div", { className: css.actions, children: [island && _jsxs("div", { className: css.return, children: [_jsxs("button", { type: "button", title: label, "aria-label": label, "data-island-resume": "", onClick: () => {
                            if (link === path.getSnapshot())
                                resume(link);
                        }, children: [_jsx(IslandIcon, { name: "game", size: 16 }), _jsx("span", { children: label })] }), _jsx("button", { type: "button", title: t('island.work.dismiss'), "aria-label": t('island.work.dismiss'), "data-island-dismiss": "", onClick: () => path.set(), children: _jsx(IslandIcon, { name: "close", size: 13 }) })] }), review ? _jsx(ReviewActions, { ...props, link: link }, sessionId) : null] });
}
