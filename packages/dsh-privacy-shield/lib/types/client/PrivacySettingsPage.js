import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useState } from 'react';
import { changePrivacy, refresh, usePrivacyState } from "./api.js";
import { auditLabel, auditTarget } from "./locales.js";
import { SelfCheckButton } from "./PrivacyStatus.js";
import css from './privacy.module.css';
const desktopTransportKey = /^(?:DSH_DESKTOP_(?:PIPE_.+|SHUTDOWN_CONTROL|WORKSPACE_FILE_OPEN_TOKEN|PRIVACY_(?:MCP_ENV|LAUNCH_ENV))|DSH_WEB_CONTROL_TOKEN)$/iu;
const completedNotice = {
    config: 'saved', 'repair-application': 'applicationRepaired', 'clear-audit': 'cleared', 'reset-anonymous-id': 'idReset',
};
function Flag({ label, value, change, disabled }) {
    return _jsxs("label", { className: css.row, children: [_jsx("span", { children: label }), _jsx("input", { type: "checkbox", role: "switch", checked: value, disabled: disabled, onChange: e => change(e.currentTarget.checked) })] });
}
function Choice({ t, label, value, options, change }) {
    return _jsxs("label", { className: css.row, children: [_jsx("span", { children: t(label) }), _jsx("select", { value: value, onChange: e => change(e.currentTarget.value), children: options.map(k => _jsx("option", { value: k, children: t(k) }, k)) })] });
}
function EditableList({ t, label, values, change }) {
    const [draft, setDraft] = useState('');
    const id = useId();
    async function add(e) {
        e.preventDefault();
        const value = draft.trim();
        if (value && await change([...new Set([...values, value])]))
            setDraft('');
    }
    return _jsxs("details", { className: css.details, children: [_jsxs("summary", { children: [t(label), " (", values.length, ")"] }), _jsx("ul", { className: css.list, children: values.map(v => _jsxs("li", { children: [_jsx("code", { children: v }), _jsx("button", { type: "button", "aria-label": t('remove') + ' ' + v, onClick: () => void change(values.filter(item => item !== v)), children: t('remove') })] }, v)) }), _jsxs("form", { onSubmit: add, className: css.editor, children: [_jsx("label", { htmlFor: id, children: t(label) }), _jsx("input", { id: id, maxLength: 253, spellCheck: false, value: draft, onChange: e => setDraft(e.currentTarget.value) }), _jsx("button", { disabled: !draft.trim(), children: t('add') })] })] });
}
function Section({ title, children }) {
    return _jsxs("section", { className: css.card, "aria-label": title, children: [_jsx("h3", { children: title }), children] });
}
function Audit({ state, t }) {
    const [tab, setTab] = useState('events');
    const id = useId();
    const events = state.recentAudit.filter(row => row.action !== 'allowed');
    return _jsxs(_Fragment, { children: [_jsx("div", { role: "tablist", "aria-label": t('network'), className: css.tabs, children: ['events', 'domains'].map(key => _jsx("button", { type: "button", role: "tab", id: id + key, "aria-selected": key === tab, "aria-controls": id + '-panel', tabIndex: key === tab ? 0 : -1, onClick: () => setTab(key), onKeyDown: e => {
                        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key))
                            return;
                        e.preventDefault();
                        const next = e.key === 'Home' ? 'events' : e.key === 'End' ? 'domains' : key === 'events' ? 'domains' : 'events';
                        setTab(next);
                        document.getElementById(id + next)?.focus();
                    }, children: t(key) }, key)) }), _jsx("div", { className: css.tableWrap, role: "tabpanel", id: id + '-panel', "aria-labelledby": id + tab, children: tab === 'events' ? events.length ? _jsxs("table", { children: [_jsx("thead", { children: _jsx("tr", { children: ['time', 'layer', 'source', 'target', 'action', 'reason'].map(k => _jsx("th", { scope: "col", children: t(k) }, k)) }) }), _jsx("tbody", { children: events.map(row => _jsxs("tr", { children: [_jsx("td", { children: new Date(row.timestamp).toLocaleTimeString() }), _jsx("td", { children: auditLabel(t, 'layer', row.layer) }), _jsx("td", { children: auditLabel(t, 'layer', row.source) }), _jsx("td", { children: auditTarget(t, row) }), _jsx("td", { children: auditLabel(t, 'action', row.action) }), _jsx("td", { children: auditLabel(t, 'reason', row.detailCode) })] }, row.id)) })] }) : _jsx("p", { children: t('empty') }) : state.outboundHosts.length ? _jsxs("table", { children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { scope: "col", children: t('domains') }), _jsx("th", { scope: "col", children: t('count') }), _jsx("th", { scope: "col", children: t('lastSeen') })] }) }), _jsx("tbody", { children: state.outboundHosts.map(row => _jsxs("tr", { children: [_jsx("td", { children: row.host }), _jsx("td", { children: row.requests }), _jsx("td", { children: new Date(row.lastSeenAt).toLocaleTimeString() })] }, row.host)) })] }) : _jsx("p", { children: t('empty') }) })] });
}
export function PrivacySettingsPage({ t }) {
    const { state, unavailable } = usePrivacyState();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState();
    async function act(action, patch) {
        if (busy)
            return false;
        setBusy(true);
        setNotice(undefined);
        try {
            await changePrivacy(action, patch);
            setNotice(completedNotice[action]);
            return true;
        }
        catch {
            setNotice('error');
            return false;
        }
        finally {
            setBusy(false);
        }
    }
    const save = (patch) => act('config', patch);
    if (!state)
        return _jsxs("div", { className: css.page, role: "status", children: [t(unavailable ? 'unavailable' : 'loading'), unavailable && _jsx("button", { onClick: () => void refresh(), children: t('retry') })] });
    const { officialKernel, communityTelemetry, environment, network, dlp, ui } = state.effectivePolicy;
    return _jsxs("div", { className: css.page, "data-dsh-privacy-settings": "", children: [state.applicationRecoveryRequired
                ? _jsxs("div", { className: css.card, children: [_jsx("p", { role: "status", children: t('applicationRecoveryRequired') }), _jsx("p", { children: t('repairApplicationHelp') }), _jsx("button", { type: "button", disabled: busy, onClick: () => void act('repair-application'), children: t('repairApplication') })] })
                : state.recovered && _jsx("p", { role: "status", children: t('recovered') }), _jsxs("fieldset", { "aria-busy": busy, "aria-disabled": busy, "aria-label": t('title'), children: [_jsxs(Section, { title: t('kernel'), children: [_jsx("p", { children: t('impact') }), ['blockProductAnalytics', 'blockSessionLogUpload', 'blockPluginInventory', 'blockSessionTelemetryOtel'].map(k => _jsx(Flag, { label: t(k), value: officialKernel[k], change: v => void save({ officialKernel: { [k]: v } }) }, k)), _jsx(Choice, { t: t, label: "anonymousIdPolicy", value: officialKernel.anonymousIdPolicy, options: ['persisted', 'per-launch'], change: v => void save({ officialKernel: { anonymousIdPolicy: v } }) }), _jsx("button", { type: "button", onClick: () => void act('reset-anonymous-id'), children: t('reset') }), _jsx("h4", { children: t('community') }), _jsx("p", { children: t('communityHelp') }), _jsx(Flag, { label: t('community'), value: communityTelemetry.enabled && state.communityTelemetryAvailable, disabled: !state.communityTelemetryAvailable, change: enabled => void save({ communityTelemetry: { enabled } }) }), !state.communityTelemetryAvailable && _jsx("p", { children: t('buildOff') })] }), _jsxs(Section, { title: t('environment'), children: [_jsx(Choice, { t: t, label: "envFirewallMode", value: environment.envFirewallMode, options: ['core', 'strict', 'inherit'], change: envFirewallMode => void save({ environment: { envFirewallMode } }) }), _jsxs("p", { children: [t('preserved'), " \u00B7 ", state.envFirewall.preservedCoreCount] }), _jsxs("details", { className: css.details, children: [_jsxs("summary", { children: [t('hidden'), " (", state.envFirewall.hiddenKeyNames.length, ")"] }), _jsx("ul", { className: css.list, children: state.envFirewall.hiddenKeyNames.map(key => _jsxs("li", { children: [_jsx("code", { children: key }), desktopTransportKey.test(key) ? _jsx("span", { children: t('reserved') }) : _jsx("button", { type: "button", "aria-label": t('allow') + ' ' + key, onClick: () => void save({ environment: {
                                                            allowedEnvKeys: [...new Set([...environment.allowedEnvKeys, key])],
                                                        } }), children: t('allow') })] }, key)) })] }), ['allowedEnvKeys', 'extraBlockedEnvPatterns'].map(k => _jsx(EditableList, { t: t, label: k, values: environment[k], change: v => save({ environment: { [k]: v } }) }, k)), ['disableDevContextPrompt', 'disableTimeContextPrompt', 'disableTmuxContextPrompt'].map(k => _jsx(Flag, { label: t(k), value: officialKernel[k], change: v => void save({ officialKernel: { [k]: v } }) }, k)), ['foldUserHomeInPrompts', 'protectSensitivePaths'].map(k => _jsx(Flag, { label: t(k), value: environment[k], change: v => void save({ environment: { [k]: v } }) }, k)), _jsx("p", { children: t('sensitiveHelp') }), _jsx(Flag, { label: t('subprocessProxyEnabled'), value: network.subprocessProxyEnabled, change: subprocessProxyEnabled => void save({ network: { subprocessProxyEnabled } }) }), _jsx("p", { children: t('proxyHelp') }), _jsx(EditableList, { t: t, label: "subprocessAllowedHosts", values: network.subprocessAllowedHosts, change: subprocessAllowedHosts => save({ network: { subprocessAllowedHosts } }) })] }), _jsxs(Section, { title: t('dlp'), children: [_jsx(Choice, { t: t, label: "dlpMode", value: dlp.mode, options: ['warn-confirm', 'reversible-redact', 'off'], change: mode => void save({ dlp: { mode } }) }), ['apiKeys', 'privateKeys', 'connectionStrings', 'highEntropy', 'piiAndInternalNet'].map(k => _jsx(Flag, { label: t(k), value: dlp.rules[k], change: v => void save({ dlp: { rules: { [k]: v } } }) }, k)), _jsx(Flag, { label: t('bypassForLoopbackModels'), value: dlp.bypassForLoopbackModels, change: bypassForLoopbackModels => void save({ dlp: { bypassForLoopbackModels } }) })] }), _jsxs(Section, { title: t('network'), children: [['egressGuardEnabled', 'strictOfflineMode'].map(k => _jsx(Flag, { label: t(k), value: network[k], change: v => void save({ network: { [k]: v } }) }, k)), _jsx("p", { children: t('offlineHelp') }), ['allowedHosts', 'blockedHosts'].map(k => _jsx(EditableList, { label: k, t: t, values: network[k], change: v => save({ network: { [k]: v } }) }, k)), _jsx(Flag, { label: t('showDockBadge'), value: ui.showDockBadge, change: showDockBadge => void save({ ui: { showDockBadge } }) }), _jsxs("p", { children: [t('blocked'), " ", state.counters.blockedTotal, " \u00B7 ", t('scrubbed'), " ", state.counters.scrubbedEnvVarsTotal, " \u00B7 ", t('dlpWarnings'), " ", state.counters.dlpWarningsTotal] }), _jsxs("div", { className: css.actions, children: [_jsx(SelfCheckButton, { t: t }), _jsx("button", { type: "button", onClick: () => void act('clear-audit'), children: t('clear') })] }), _jsx(Audit, { state: state, t: t })] })] }), _jsx("div", { role: "status", className: css.notice, children: notice && t(notice) })] });
}
