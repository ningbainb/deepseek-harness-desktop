import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { CouncilCard } from "./CouncilCard.js";
import { recentCouncils } from "./council-history.js";
import styles from './council.module.css';
export function CouncilDock({ source, t }) {
    return source ? _jsx(SessionCouncilDock, { source: source, t: t }) : null;
}
function SessionCouncilDock({ source, t }) {
    const subscribe = useCallback((notify) => source.subscribe(notify), [source]);
    const read = useCallback(() => source.getSnapshot(), [source]);
    const snapshot = useSyncExternalStore(subscribe, read);
    const [latest, ...earlier] = useMemo(() => recentCouncils(snapshot.entries), [snapshot]);
    if (!latest)
        return null;
    return _jsxs("div", { "data-dsh-council-dock": true, children: [_jsx(CouncilCard, { outcome: latest.outcome, t: t }, latest.id), earlier.length > 0 && _jsxs("details", { className: styles.history, children: [_jsx("summary", { children: t('history') }), earlier.map(row => _jsx(CouncilCard, { outcome: row.outcome, t: t }, row.id))] })] });
}
