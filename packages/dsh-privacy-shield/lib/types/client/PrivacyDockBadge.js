import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePrivacyState } from "./api.js";
import { auditLabel, auditTarget } from "./locales.js";
import { LiveChecks, PrivacyIcon, SelfCheckButton } from "./PrivacyStatus.js";
import css from './privacy.module.css';
function RecentActivity({ state, t }) {
    const { blockedTotal, scrubbedEnvVarsTotal } = state.counters;
    const events = state.recentAudit.filter(row => row.action !== 'allowed').slice(0, 3);
    return _jsxs("details", { className: css.activity, children: [_jsxs("summary", { className: css.activitySummary, children: [_jsx("span", { children: t('recentActivity') }), _jsxs("span", { className: css.counts, children: [blockedTotal > 0 && _jsxs("span", { children: [t('totalBlocked'), " ", blockedTotal] }), scrubbedEnvVarsTotal > 0 && _jsxs("span", { children: [t('totalFiltered'), " ", scrubbedEnvVarsTotal] })] }), _jsx("span", { className: css.chevron, children: _jsx(PrivacyIcon, { name: "chevron", size: 13 }) })] }), _jsxs("div", { className: css.activityBody, children: [_jsx("h4", { className: css.activityGroupTitle, children: t('domains') }), state.outboundHosts.length ? _jsx("ul", { className: css.activityRows, children: state.outboundHosts.slice(0, 4).map(row => _jsxs("li", { children: [_jsx("span", { children: row.host }), _jsxs("span", { title: t('count'), children: ["\u00D7 ", row.requests] })] }, row.host)) })
                        : _jsx("p", { className: css.activityNote, children: t('empty') }), _jsx("h4", { className: css.activityGroupTitle, children: t('recent') }), events.length ? _jsx("ul", { className: css.activityRows, children: events.map(row => _jsxs("li", { children: [_jsx("span", { children: auditTarget(t, row) }), _jsx("span", { title: auditLabel(t, 'reason', row.detailCode), children: auditLabel(t, 'action', row.action) })] }, row.id)) }) : _jsx("p", { className: css.activityNote, children: t('empty') })] })] });
}
export function PrivacyDockBadge({ t, surface = 'dock' }) {
    const { state, unavailable } = usePrivacyState();
    const [mode, setMode] = useState('closed');
    const root = useRef(null);
    const trigger = useRef(null);
    const panel = useRef(null);
    const timer = useRef(undefined);
    const id = useId();
    const enabled = state?.effectivePolicy.ui.showDockBadge !== false;
    const visible = enabled && mode !== 'closed';
    const clearTimer = () => clearTimeout(timer.current);
    const close = () => {
        clearTimer();
        setMode('closed');
    };
    useEffect(() => clearTimer, []);
    useEffect(() => { if (!enabled) {
        clearTimeout(timer.current);
        setMode('closed');
    } }, [enabled]);
    useLayoutEffect(() => {
        const menu = panel.current;
        const anchor = trigger.current;
        if (!visible || !menu || !anchor)
            return;
        const composer = surface === 'dock' && mode === 'preview'
            ? anchor.closest('[data-conversation-content]')?.querySelector('[data-composer-card]')
            : undefined;
        // The native top layer escapes the composer's clipping containers and
        // retains the surrounding skin and keyboard tab order.
        menu.setAttribute('popover', 'manual');
        menu.showPopover();
        function place() {
            if (!menu || !anchor)
                return;
            const rect = anchor.getBoundingClientRect();
            // A hover preview must leave the active input and send controls reachable.
            const aboveEdge = Math.min(rect.top, composer?.getBoundingClientRect().top ?? rect.top);
            const above = aboveEdge - 14;
            const below = window.innerHeight - rect.bottom - 14;
            const placeAbove = above >= below;
            menu.style.maxHeight = Math.max(0, placeAbove ? above : below) + 'px';
            const idealLeft = surface === 'hero' ? rect.right - menu.offsetWidth : rect.left;
            menu.style.left = Math.max(8, Math.min(idealLeft, window.innerWidth - menu.offsetWidth - 8)) + 'px';
            menu.style.top = placeAbove ? 'auto' : Math.max(8, rect.bottom + 6) + 'px';
            menu.style.bottom = placeAbove ? Math.max(8, window.innerHeight - aboveEdge + 6) + 'px' : 'auto';
        }
        place();
        const observer = new ResizeObserver(place);
        observer.observe(anchor);
        if (composer)
            observer.observe(composer);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
            if (menu.matches(':popover-open'))
                menu.hidePopover();
        };
    }, [visible, mode, surface]);
    useEffect(() => {
        if (!visible)
            return;
        function outside(event) { if (!root.current?.contains(event.target))
            close(); }
        function escape(event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                close();
                trigger.current?.focus({ preventScroll: true });
            }
        }
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', escape);
        };
    }, [visible]);
    if (!enabled)
        return null;
    const checks = state?.officialChecks;
    const protectedNow = checks && checks.productAnalyticsDisabled && checks.sessionLogUploadDisabled &&
        checks.pluginInventoryDisabled && checks.sessionTelemetryDisabled && state.envFirewall.mode !== 'inherit' && state.effectivePolicy.network.egressGuardEnabled;
    const tone = !state ? 'neutral' : protectedNow ? 'healthy' : 'partial';
    const heading = !state ? t(unavailable ? 'unavailable' : 'loading')
        : !protectedNow ? t('shieldPartial') : state.effectivePolicy.network.strictOfflineMode ? t('shieldOffline') : t('shieldActive');
    return _jsxs("div", { className: css.dock, ref: root, "data-dsh-privacy-dock": "", "data-surface": surface, onPointerEnter: event => {
            if (event.pointerType !== 'mouse')
                return;
            clearTimer();
            if (mode === 'closed')
                timer.current = setTimeout(() => setMode(current => current === 'closed' ? 'preview' : current), 180);
        }, onPointerLeave: event => {
            if (event.pointerType !== 'mouse')
                return;
            clearTimer();
            if (mode === 'preview')
                timer.current = setTimeout(() => {
                    if (!panel.current?.contains(document.activeElement))
                        setMode(current => current === 'preview' ? 'closed' : current);
                }, 240);
        }, onBlur: event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            close(); }, children: [_jsxs("button", { ref: trigger, type: "button", className: css.pill, "data-tone": tone, "aria-haspopup": "dialog", "aria-label": heading, "aria-expanded": visible, "aria-controls": visible ? id : undefined, onClick: () => { clearTimer(); setMode(current => current === 'pinned' ? 'closed' : 'pinned'); }, children: [_jsx(PrivacyIcon, { name: "shield", size: surface === 'hero' ? 15 : 13 }), _jsx("span", { children: !state || !protectedNow || state.effectivePolicy.network.strictOfflineMode ? heading : t('shield') }), _jsx("span", { className: css.pillDot, "aria-hidden": "true" })] }), visible && _jsxs("div", { id: id, role: "dialog", "aria-labelledby": id + '-title', ref: panel, className: css.popover, "data-tone": tone, onPointerDown: () => { clearTimer(); setMode('pinned'); }, children: [_jsxs("header", { className: css.popHeader, children: [_jsx("span", { className: css.shieldTile, children: _jsx(PrivacyIcon, { name: protectedNow ? 'shieldCheck' : 'shield', size: 18 }) }), _jsx("h3", { id: id + '-title', className: css.popTitle, children: heading }), _jsx("button", { type: "button", className: css.settingsLink, title: t('openSettings'), "aria-label": t('openSettings'), onClick: () => { close(); window.dispatchEvent(new Event('dsh-privacy-shield:open-settings')); }, children: _jsx(PrivacyIcon, { name: "settings", size: 16 }) })] }), state && _jsxs(_Fragment, { children: [_jsx(LiveChecks, { state: state, t: t }), _jsx(RecentActivity, { state: state, t: t }), _jsx(SelfCheckButton, { t: t, compact: true })] })] })] });
}
