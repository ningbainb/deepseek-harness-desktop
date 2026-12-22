import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BAI_PROVIDER_ID, isPendingBaiModel } from "../core/config.js";
import { currentValueModeDictionary } from "./locales.js";
import { CODEX_MODEL_CATALOG_CHANGED, ModelCatalogChangedError } from "./model-catalog.js";
import { catalogAdvice, failureAdvice, refreshCatalog } from "./catalog-recovery.js";
import { formatValueModeModelLabel } from "./model-label.js";
import styles from './value-mode.module.css';
import layout from './value-mode-polish.module.css';
import picker from './value-mode-picker.module.css';
export { BAI_PROVIDER_ID };
/** Keep the Desktop-recommended bai provider first without disturbing the catalog's remaining order. */
export function sortValueModeProviderGroups(groups) {
    return groups
        .map((group, index) => ({ group, index }))
        .sort((left, right) => Number(right.group.id === BAI_PROVIDER_ID) - Number(left.group.id === BAI_PROVIDER_ID) || left.index - right.index)
        .map(item => item.group);
}
function errorText(reason) {
    if (reason instanceof Error && reason.message.trim())
        return reason.message.trim();
    if (typeof reason === 'string' && reason.trim())
        return reason.trim();
    return currentValueModeDictionary().catalogLoadFailed;
}
export const ModelPicker = ({ title, current, onSelect, onClose, fetchModels, onCatalog }) => {
    const [groups, setGroups] = useState([]);
    const [failures, setFailures] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [reloadToken, setReloadToken] = useState(0);
    const manualRetry = useRef(false);
    const deadline = useRef(null);
    const callbacks = useRef({ onCatalog, onClose });
    callbacks.current = { onCatalog, onClose };
    const recovered = useRef(false);
    const labels = currentValueModeDictionary();
    const dialogRef = useRef(null);
    useEffect(() => {
        // A relay update may arrive via both the local event and the channel.
        let scheduled;
        const refresh = () => {
            if (scheduled !== undefined || (deadline.current !== null && Date.now() >= deadline.current))
                return;
            setReloadToken(value => value + 1);
            scheduled = setTimeout(() => { scheduled = undefined; }, 80);
        };
        window.addEventListener('dsh-relay-models-updated', refresh);
        window.addEventListener(CODEX_MODEL_CATALOG_CHANGED, refresh);
        const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-model-selection-confirmed-v1') : undefined;
        if (channel)
            channel.onmessage = event => {
                if (typeof event.data === 'object' && event.data !== null && event.data.provider === BAI_PROVIDER_ID)
                    refresh();
            };
        return () => {
            window.removeEventListener('dsh-relay-models-updated', refresh);
            window.removeEventListener(CODEX_MODEL_CATALOG_CHANGED, refresh);
            clearTimeout(scheduled);
            channel?.close();
        };
    }, []);
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        dialogRef.current?.querySelector('button:not([disabled]), [tabindex]:not([tabindex="-1"])')?.focus();
        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                callbacks.current.onClose();
            }
            if (event.key !== 'Tab')
                return;
            const controls = [...(dialogRef.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]') ?? [])];
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            }
            else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            document.removeEventListener('keydown', onKeyDown, true);
            if (previous?.isConnected)
                previous.focus();
        };
    }, []);
    useEffect(() => {
        let active = true;
        const retry = manualRetry.current;
        manualRetry.current = false;
        setLoading(true);
        setError(null);
        if (retry || deadline.current === null)
            deadline.current = Date.now() + 12_000;
        if (!fetchModels) {
            setError(currentValueModeDictionary().catalogUnavailable);
            setLoading(false);
            return () => { active = false; };
        }
        // Also bound third-party loaders supplied through this public component API.
        const timer = setTimeout(() => {
            if (!active)
                return;
            active = false;
            setError(currentValueModeDictionary().catalogTimeout);
            setLoading(false);
        }, Math.max(0, deadline.current - Date.now()));
        void Promise.resolve().then(async () => {
            for (let refresh = 0; active; refresh += 1) {
                try {
                    return await (retry && refresh === 0 ? refreshCatalog(fetchModels) : fetchModels());
                }
                catch (reason) {
                    if (!(reason instanceof ModelCatalogChangedError) || refresh >= 2 || !active)
                        throw reason;
                }
            }
        }).then((result) => {
            clearTimeout(timer);
            if (!active)
                return;
            if (!result)
                throw new Error(currentValueModeDictionary().catalogUnavailable);
            deadline.current = null;
            const groups = (result.groups ?? []).map(group => group.id === BAI_PROVIDER_ID
                ? { ...group, models: group.models.filter(model => !isPendingBaiModel({ provider: group.id, model: model.id })) }
                : group).filter(group => group.models.length > 0);
            setGroups(sortValueModeProviderGroups(groups));
            setFailures(result.failures ?? []);
            callbacks.current.onCatalog?.(result);
            setLoading(false);
        }).catch((reason) => {
            clearTimeout(timer);
            if (!active)
                return;
            deadline.current = null;
            setError(errorText(reason));
            setLoading(false);
        });
        return () => { active = false; clearTimeout(timer); };
    }, [fetchModels, reloadToken]);
    // At most one automatic refresh per open picker. Keep reachable providers selectable.
    const retryCatalog = () => {
        manualRetry.current = true;
        recovered.current = true;
        setReloadToken(value => value + 1);
    };
    const recoverable = !loading && !recovered.current && (error
        ? failureAdvice(error) === 'checkNetwork'
        : failures.length > 0 && failures.every(item => failureAdvice(item.message) === 'checkNetwork'));
    useEffect(() => {
        if (!recoverable)
            return;
        const timeout = setTimeout(retryCatalog, 1_200);
        return () => clearTimeout(timeout);
    }, [recoverable]);
    const choiceCount = groups.reduce((count, group) => count + group.models.length, 0);
    const hasFailures = failures.length > 0;
    const advice = !loading && !error && current && !failures.some(item => item.id === current.provider)
        ? catalogAdvice(current, { groups, failures }) : undefined;
    const errorKey = failureAdvice(error);
    const pickerContent = (_jsx("div", { className: `${styles.modalBackdrop} ${layout.modalBackdrop}`, role: "presentation", "data-value-mode-model-picker": "true", onClick: onClose, children: _jsxs("div", { ref: dialogRef, className: `${styles.modalContent} ${layout.modalContent}`, role: "dialog", "aria-modal": "true", "aria-label": title, onClick: (event) => event.stopPropagation(), children: [_jsxs("div", { className: styles.header, children: [_jsxs("div", { className: styles.titleArea, children: [_jsx("div", { className: styles.title, children: title }), _jsx("div", { className: `${styles.desc} ${picker.subtitle}`, children: "\u4EC5\u663E\u793A\u5DF2\u914D\u7F6E\u5E76\u53EF\u8BBF\u95EE\u7684\u4F9B\u5E94\u5546\u6A21\u578B\uFF0C\u4E0D\u4F1A\u8BFB\u53D6\u6216\u586B\u5199 API Key\u3002" })] }), _jsx("button", { type: "button", className: styles.button, "aria-label": "\u5173\u95ED\u6A21\u578B\u9009\u62E9\u5668", onClick: onClose, children: "\u00D7" })] }), document.querySelector('[data-dsh-relay-access-root]') && _jsx("button", { type: "button", className: styles.button, "data-dsh-relay-connect": "true", children: currentValueModeDictionary().baiAccess }), loading && !choiceCount && _jsx("div", { className: styles.desc, role: "status", children: "\u52A0\u8F7D\u5DF2\u914D\u7F6E\u6A21\u578B\u5217\u8868\u4E2D..." }), error && (_jsxs("div", { className: picker.errorPanel, role: "alert", children: [_jsx("div", { className: picker.errorMessage, children: recoverable ? labels.catalogRecovering : errorKey === 'unknownCatalog' ? error : labels[errorKey] }), _jsx("button", { type: "button", className: styles.button, onClick: retryCatalog, children: labels.retryCatalog })] })), !loading && !error && hasFailures && (_jsxs("div", { className: picker.failurePanel, role: "status", children: [_jsxs("div", { className: picker.failureTitle, children: [recoverable ? labels.catalogRecovering : choiceCount > 0 ? labels.partialCatalog : labels.missingCatalog, _jsx("button", { type: "button", className: styles.button, onClick: retryCatalog, children: labels.retryCatalog })] }), failures.map((failure) => (_jsxs("div", { className: picker.failureItem, children: [_jsx("span", { className: picker.failureProvider, children: failure.name || failure.id }), _jsx("span", { children: labels[failureAdvice(failure.message)] })] }, failure.id)))] })), advice && advice.message !== 'listedModel' && advice.message !== 'notSelected' && (_jsxs("div", { className: picker.check, role: "status", "data-dsh-route-advice": "", children: [_jsx("strong", { children: formatValueModeModelLabel(current) }), " \u00B7 ", labels[advice.message], _jsxs("div", { className: picker.checkLine, children: [advice.candidate && _jsx("button", { type: "button", className: styles.button, onClick: () => {
                                        if (advice.candidate) {
                                            onSelect(advice.candidate);
                                            onClose();
                                        }
                                    }, children: advice.message === 'missingEffort' ? labels.useAutomatic : `${labels.useCandidate} ${formatValueModeModelLabel(advice.candidate)}` }), !hasFailures && _jsx("button", { type: "button", className: styles.button, onClick: retryCatalog, children: labels.refreshModels })] })] })), !loading && groups.length === 0 && !error && !hasFailures && (_jsx("div", { className: styles.desc, role: "status", children: "\u6682\u65E0\u5DF2\u914D\u7F6E\u7684\u6A21\u578B\u3002\u8BF7\u5148\u5728 DeepSeek Harness \u8BBE\u7F6E\u4E2D\u6DFB\u52A0\u5E76\u542F\u7528\u4F9B\u5E94\u5546\u3002" })), _jsx("div", { className: `${styles.modelList} ${layout.modelList}`, children: groups.map((group) => (_jsxs("div", { children: [_jsxs("div", { className: `${styles.providerGroup} ${picker.providerLabel}`, children: [_jsx("span", { children: group.name || group.id }), _jsxs("span", { className: picker.providerCount, children: [group.models.length, " \u4E2A\u6A21\u578B"] })] }), group.models.map((model) => {
                                const selected = current?.provider === group.id && current?.model === model.id;
                                const pinned = selected && model.reasoning?.efforts.find(effort => effort.id === current?.reasoningEffort);
                                return (_jsxs("button", { type: "button", className: `${styles.modelOption} ${picker.optionButton} ${selected ? styles.modelOptionSelected : ''}`, disabled: loading || error !== null, "aria-pressed": selected, "data-model-provider": group.id, "data-dsh-relay-model-entry": "true", "data-dsh-relay-provider": group.id, "data-model-id": model.id, "data-testid": `value-mode-model-${model.id}`, onClick: () => {
                                        onSelect({
                                            provider: group.id,
                                            model: model.id,
                                            ...(pinned ? { reasoningEffort: pinned.id } : {}),
                                        });
                                        onClose();
                                    }, children: [_jsxs("span", { className: picker.modelLine, children: [_jsx("span", { className: picker.modelName, children: model.name || model.id }), selected && _jsx("span", { className: picker.selectedBadge, children: "\u5F53\u524D" })] }), _jsxs("span", { className: picker.modelId, children: [group.id, " / ", model.id] }), model.reasoning?.efforts.length ? (_jsxs("span", { className: picker.reasoning, title: model.reasoning.efforts.map(item => item.name).join(' / '), children: [pinned ? pinned.name : labels.autoReasoning, " \u00B7 ", model.reasoning.efforts.length] })) : null, model.description && _jsx("span", { className: picker.modelDescription, children: model.description })] }, `${group.id}:${model.id}`));
                            })] }, group.id))) }), _jsxs("div", { className: picker.footer, children: [_jsx("span", { className: picker.footerHint, children: choiceCount > 0 ? `${choiceCount} 个可用模型` : '模型来自当前运行时目录' }), _jsx("button", { type: "button", className: styles.button, onClick: onClose, children: "\u5173\u95ED" })] })] }) }));
    // The Dock owns a separate scroll/stacking context; keep its picker with
    // the form so it inherits theme tokens and hides when the user changes tabs.
    return typeof document === 'undefined' || document.querySelector('[data-dsh-dock-settings]')
        ? pickerContent
        : createPortal(pickerContent, document.body);
};
