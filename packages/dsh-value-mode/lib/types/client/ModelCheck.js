import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
import { resolveResolvedConfig } from "../core/config.js";
import { catalogAdvice, failureAdvice, refreshCatalog, sameRoute } from "./catalog-recovery.js";
import { currentValueModeDictionary } from "./locales.js";
import { formatValueModeModelLabel } from "./model-label.js";
import styles from './value-mode.module.css';
import picker from './value-mode-picker.module.css';
/** User-initiated, metadata-only check. A repair writes just the affected role. */
export function ModelCheck(props) {
    const labels = currentValueModeDictionary();
    const [catalog, setCatalog] = useState();
    const [change, setChange] = useState();
    const [notice, setNotice] = useState();
    const [busy, setBusy] = useState(false);
    const generation = useRef(0);
    const latest = useRef(props);
    latest.current = props;
    useEffect(() => () => { generation.current++; }, []);
    const current = resolveResolvedConfig(props.config, props.defaultExpert);
    function read() {
        const { settingsScope, config, defaultExpert } = latest.current;
        const snapshot = settingsScope?.getSnapshot();
        return {
            resolved: resolveResolvedConfig(snapshot?.value ?? config, defaultExpert),
            user: snapshot ? snapshot.user : config,
        };
    }
    async function check(role, candidate) {
        if (busy)
            return;
        const id = ++generation.current;
        setBusy(true);
        setNotice(undefined);
        let writing = false;
        try {
            const result = await refreshCatalog(props.fetchModels);
            if (id !== generation.current)
                return;
            setCatalog(result);
            if (!role || !candidate)
                return;
            const { resolved, user } = read();
            if (!sameRoute(current[role], resolved[role]) || !sameRoute(candidate, catalogAdvice(resolved[role], result).candidate)) {
                setNotice('selectionStale');
                return;
            }
            const before = user?.[role];
            writing = true;
            await props.onChange({ [role]: candidate });
            if (id === generation.current)
                setChange({ role, before, after: candidate });
        }
        catch (error) {
            if (id !== generation.current)
                return;
            if (!writing)
                setCatalog(undefined);
            setNotice(writing ? 'settingsSaveFailed' : failureAdvice(error));
        }
        finally {
            if (id === generation.current)
                setBusy(false);
        }
    }
    async function undo() {
        if (!change || busy)
            return;
        const { role, before, after } = change;
        const { resolved, user } = read();
        if (!sameRoute(resolved[role], after) || !sameRoute(user?.[role], after)) {
            setNotice('selectionStale');
            setChange(undefined);
            return;
        }
        setBusy(true);
        try {
            await props.onChange({ [role]: before });
            setChange(undefined);
            setNotice('modelRestored');
        }
        catch {
            setNotice('settingsSaveFailed');
        }
        finally {
            setBusy(false);
        }
    }
    return _jsxs("div", { className: picker.check, "data-dsh-model-check": "", children: [_jsxs("div", { className: picker.checkLine, children: [_jsx("button", { type: "button", className: styles.button, disabled: busy, onClick: () => void check(), children: busy ? labels.checkingModels : catalog ? labels.refreshModels : labels.checkModels }), _jsx("span", { children: labels.checkScope })] }), _jsxs("div", { role: "status", children: [notice && _jsx("div", { children: labels[notice] }), change && sameRoute(current[change.role], change.after) && _jsxs("div", { className: picker.checkLine, children: [_jsxs("span", { children: [labels.modelChanged, " \u00B7 ", formatValueModeModelLabel(change.after)] }), _jsx("button", { type: "button", className: styles.button, disabled: busy, onClick: () => void undo(), children: labels.undoModel })] }), catalog && ['expert', 'executor'].map(role => {
                        const { message, candidate } = catalogAdvice(current[role], catalog);
                        return _jsxs("div", { className: picker.checkLine, "data-dsh-model-check-role": role, children: [_jsxs("span", { children: [_jsx("strong", { children: labels[role === 'expert' ? 'expertModel' : 'executorModel'] }), " \u00B7 ", labels[message]] }), candidate && _jsx("button", { type: "button", className: styles.button, disabled: busy, onClick: () => void check(role, candidate), children: message === 'missingEffort' ? labels.useAutomatic : `${labels.useCandidate} ${formatValueModeModelLabel(candidate)}` })] }, role);
                    })] })] });
}
