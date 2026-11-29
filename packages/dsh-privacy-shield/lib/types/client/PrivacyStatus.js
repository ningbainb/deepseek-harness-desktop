import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from 'react';
import { runSelfCheck } from "./api.js";
import { en } from "./locales.js";
import css from './privacy.module.css';
const paths = {
    shield: 'M12 2.5 20 6v5.2c0 5.1-3.4 8.3-8 10.3-4.6-2-8-5.2-8-10.3V6l8-3.5Z',
    shieldCheck: 'M12 2.5 20 6v5.2c0 5.1-3.4 8.3-8 10.3-4.6-2-8-5.2-8-10.3V6l8-3.5Z M8.5 11.6l2.3 2.4 4.8-5',
    settings: 'M4 7h4m4 0h8M4 17h8m4 0h4 M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z M16 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
    chevron: 'm7 10 5 5 5-5',
    arrow: 'M4 12h15m-6-6 6 6-6 6',
    tick: 'm5 12 4.5 4.5L19 7',
    dash: 'M6 12h12',
    scan: 'M8 4H5a1 1 0 0 0-1 1v3m12-4h3a1 1 0 0 1 1 1v3M4 16v3a1 1 0 0 0 1 1h3m8 0h3a1 1 0 0 0 1-1v-3M4 12h16',
};
export function PrivacyIcon({ name, size = 16 }) {
    return _jsx("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("path", { d: paths[name] }) });
}
export function SelfCheckButton({ t, compact = false }) {
    const [report, setReport] = useState();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    return _jsxs("div", { className: compact ? css.checkAction : undefined, children: [_jsxs("button", { type: "button", className: compact ? css.checkButton : undefined, "aria-label": t('check'), "aria-busy": busy, "aria-disabled": busy, onClick: async () => {
                    if (busy)
                        return;
                    setBusy(true);
                    setError(false);
                    setReport(undefined);
                    try {
                        setReport(await runSelfCheck());
                    }
                    catch {
                        setError(true);
                    }
                    finally {
                        setBusy(false);
                    }
                }, children: [compact && _jsx(PrivacyIcon, { name: "scan", size: 14 }), _jsx("span", { children: t(busy ? 'checking' : compact ? 'quickCheck' : 'check') }), compact && _jsx(PrivacyIcon, { name: "arrow", size: 14 })] }), _jsxs("div", { role: "status", className: compact ? css.checkResult : undefined, children: [error && t('error'), report && _jsx("ul", { "aria-label": t('checks'), className: css.report, children: report.checks.map(({ id, passed }) => _jsxs("li", { "data-active": passed, children: [Object.hasOwn(en, id) ? t(id) : id, " \u00B7 ", t(passed ? 'passed' : 'failed')] }, id)) })] })] });
}
export function LiveChecks({ state, t }) {
    const c = state.officialChecks;
    const items = [
        ['liveProduct', 'liveProductOff', c.productAnalyticsDisabled],
        ['liveSession', 'liveSessionOff', c.sessionLogUploadDisabled],
        ['liveInventory', 'liveInventoryOff', c.pluginInventoryDisabled],
        ['liveEnvironment', 'liveEnvironmentOff', state.envFirewall.mode !== 'inherit'],
    ];
    return _jsx("ul", { className: css.checks, "aria-label": t('protections'), children: items.map(([key, offKey, active]) => {
            const label = t(active ? key : offKey);
            const detail = key === 'liveEnvironment' && active
                ? t('hidden') + ' ' + state.envFirewall.hiddenKeyNames.length
                : undefined;
            return _jsxs("li", { "data-privacy-check": "", "data-active": active, "data-tone": active ? 'healthy' : 'partial', "aria-label": detail ? label + ' · ' + detail : label, title: detail, children: [_jsx("span", { className: css.checkDot, children: _jsx(PrivacyIcon, { name: active ? 'tick' : 'dash', size: 12 }) }), _jsx("span", { children: label })] }, key);
        }) });
}
