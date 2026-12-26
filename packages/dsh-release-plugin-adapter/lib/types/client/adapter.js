import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useSyncExternalStore } from 'react';
import { STATUS_PATH } from "../core/contracts.js";
import { NS, zh, en } from "./locales.js";
import { VISIBILITY_KEY, readVisible, writeVisible, installVisibility, companionVisibleInDocument, notifyCompanionLifecycle } from "./visibility.js";
import { openPluginSettings } from "./settings-navigation.js";
import { installDafeiyuClearance } from "./dafeiyu-clearance.js";
import { bindNativeFeatureSwitches } from "./native-feature-switches.js";
import { installIsland } from "./whale-island/install.js";
import css from './adapter.module.css';
/** The existing suggestion marker controls CSS visibility within this session. */
function PredictionShortcut({ t }) {
    return _jsx("span", { className: css.predictionHint, "data-dsh-prompt-shortcut": "", role: "note", children: t('predictionShortcut') });
}
export function ReleasePluginsPanel({ t, preference }) {
    const visible = useSyncExternalStore(preference.subscribe, preference.getSnapshot);
    const [savingError, setSavingError] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    const open = async (owner) => {
        try {
            await openPluginSettings(owner, window);
            setUnavailable(false);
        }
        catch {
            setUnavailable(true);
        }
    };
    return _jsxs("div", { className: css.panel, children: [_jsxs("div", { className: css.actions, children: [_jsx("button", { type: "button", onClick: () => { void open('@local/dsh-prompt-pilot'); }, children: t('prompt') }), _jsx("button", { type: "button", onClick: () => { void open('dsh-builtin-browser'); }, children: t('browser') })] }), _jsx("p", { className: css.notice, children: t('predictionHelp') }), unavailable && _jsx("p", { role: "alert", children: t('unavailable') }), _jsxs("section", { className: css.section, children: [_jsx("h3", { children: t('fish') }), _jsxs("label", { className: css.control, children: [_jsx("input", { type: "checkbox", checked: visible, onChange: event => setSavingError(!preference.set(event.currentTarget.checked)) }), t('visible')] }), _jsx("p", { className: css.notice, children: t('displayHelp') }), _jsx("p", { className: css.notice, children: t('hiddenHelp') }), savingError && _jsx("p", { role: "alert", children: t('storageError') })] })] });
}
export const inject = ['slots', 'locale'];
const DAFEIYU_PACKAGE = 'dsh-dafeiyu-pet';
const DAFEIYU_WIDGET_SRC = '/dafeiyu-pet/widget.js';
export function apply(ctx) {
    const inventory = globalThis.__DSH_TRANSPORT__?.workbenchFeatures;
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'release plugins: dictionaries');
    ctx.effect(() => installDafeiyuClearance(window, document), 'release plugins: companion composer clearance');
    const storage = {
        getItem: (key) => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
    };
    const dafeiyuWindow = window;
    const isDockSettingsDoc = new URLSearchParams(window.location.search).has('desktop-dock-setting');
    const hasBootWidget = Boolean(dafeiyuWindow.DafeiyuDesktopLifecycle
        || document.querySelector(`script[src^="${DAFEIYU_WIDGET_SRC}"]`));
    let visible = readVisible(storage);
    // Only assert dafeiyu visibility (which suppresses the Q-version whale pet) when
    // dsh-dafeiyu-pet is actually loaded/active on the host. Otherwise keep the
    // attribute false so the Q-version pet is never hidden while dafeiyu is disabled.
    let hostActive = hasBootWidget;
    const effectiveVisible = () => hostActive && companionVisibleInDocument(visible, window.location.search);
    const display = installVisibility(document.documentElement, effectiveVisible());
    notifyCompanionLifecycle(window, effectiveVisible());
    const listeners = new Set();
    let islandActive = false;
    let island;
    const syncDisplay = () => {
        const active = effectiveVisible();
        // The original pet interprets a "false" lifecycle event as permission to start.
        // Reserve the floating layer for the whole visit, suspending the full-body widget separately.
        const reserve = active || islandActive;
        document.documentElement.toggleAttribute('data-dsh-whale-island-active', islandActive);
        display.set(reserve);
        island?.showCompanion(active && !islandActive);
        notifyCompanionLifecycle(window, reserve);
    };
    if (!isDockSettingsDoc) {
        island = installIsland(ctx, active => {
            islandActive = active;
            syncDisplay();
        });
        island.showCompanion(effectiveVisible());
    }
    const update = (next) => {
        visible = next;
        syncDisplay();
        for (const listener of listeners)
            listener();
    };
    const preference = {
        getSnapshot: () => visible,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        set(next) { update(next); return writeVisible(storage, next); },
    };
    ctx.effect(() => {
        const onStorage = (event) => { if (event.key === VISIBILITY_KEY || event.key === null)
            update(readVisible(storage)); };
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener('storage', onStorage);
            document.documentElement.removeAttribute('data-dsh-whale-island-active');
            notifyCompanionLifecycle(window, false);
            display.dispose();
            listeners.clear();
        };
    }, 'release plugins: companion display');
    let notifyPackageSnapshot;
    if (!isDockSettingsDoc) {
        ctx.effect(() => {
            let disposed = false;
            let loading = false;
            let retryTimer;
            let previousEnabled = hostActive;
            const clearRetry = () => {
                if (retryTimer !== undefined) {
                    clearTimeout(retryTimer);
                    retryTimer = undefined;
                }
            };
            const ensureWidgetLoaded = async (attempt = 0) => {
                if (disposed || loading || !hostActive || dafeiyuWindow.DafeiyuDesktopLifecycle)
                    return;
                loading = true;
                try {
                    // STATUS_PATH already verified the capability. Load the script once without fetching another copy first.
                    const parent = document.body ?? document.head ?? document.documentElement;
                    if (!parent || disposed || !hostActive || dafeiyuWindow.DafeiyuDesktopLifecycle)
                        return;
                    for (const stale of document.querySelectorAll('script[data-dsh-dafeiyu-hotload]'))
                        stale.remove();
                    const script = document.createElement('script');
                    script.src = `${DAFEIYU_WIDGET_SRC}?t=${Date.now()}`;
                    script.dataset.dshDafeiyuHotload = '1';
                    await new Promise((resolve, reject) => {
                        script.onload = () => resolve();
                        script.onerror = () => reject(new Error('Widget unavailable'));
                        parent.appendChild(script);
                    });
                    if (!disposed)
                        syncDisplay();
                }
                catch {
                    if (!disposed && hostActive && attempt < 10) {
                        clearRetry();
                        retryTimer = setTimeout(() => { void ensureWidgetLoaded(attempt + 1); }, Math.min(2000, 400 * (attempt + 1)));
                    }
                }
                finally {
                    loading = false;
                }
            };
            const applyHostActive = (nextActive, explicitToggle = false) => {
                if (disposed)
                    return;
                const risingEdge = explicitToggle && previousEnabled === false && nextActive;
                previousEnabled = nextActive;
                hostActive = nextActive;
                if (nextActive) {
                    if (risingEdge && !visible)
                        preference.set(true);
                    syncDisplay();
                    if (!dafeiyuWindow.DafeiyuDesktopLifecycle) {
                        clearRetry();
                        retryTimer = setTimeout(() => { void ensureWidgetLoaded(0); }, explicitToggle ? 150 : 300);
                    }
                }
                else {
                    clearRetry();
                    if (dafeiyuWindow.DafeiyuDesktopLifecycle) {
                        try {
                            dafeiyuWindow.DafeiyuDesktopLifecycle.dispose?.();
                        }
                        catch { }
                    }
                    syncDisplay();
                }
            };
            const probeHostActive = async (explicitToggle = false, attempt = 0) => {
                if (disposed)
                    return;
                try {
                    const statusRes = await fetch(STATUS_PATH, { cache: 'no-store' });
                    if (disposed)
                        return;
                    if (statusRes.ok) {
                        const payload = await statusRes.json();
                        if (typeof payload?.active?.['dafeiyu-pet'] === 'boolean') {
                            const live = payload.active['dafeiyu-pet'];
                            if (explicitToggle && !live && attempt < 6) {
                                clearRetry();
                                retryTimer = setTimeout(() => { void probeHostActive(true, attempt + 1); }, 300);
                                return;
                            }
                            applyHostActive(live, explicitToggle);
                            return;
                        }
                    }
                }
                catch { }
                try {
                    const widgetRes = await fetch(DAFEIYU_WIDGET_SRC, { method: 'GET', cache: 'no-store' });
                    if (!disposed)
                        applyHostActive(widgetRes.ok, explicitToggle);
                }
                catch {
                    if (!disposed)
                        applyHostActive(false, false);
                }
            };
            notifyPackageSnapshot = (packages) => {
                const dafeiyuPkg = packages.find(pkg => pkg.name === DAFEIYU_PACKAGE);
                if (!dafeiyuPkg)
                    return;
                if (!dafeiyuPkg.enabled) {
                    if (previousEnabled !== false)
                        applyHostActive(false, true);
                    return;
                }
                // Always verify with the Host before asserting hostActive = true so an
                // unmapped/stale package-level card state never falsely hides Q-version pet.
                if (previousEnabled !== true) {
                    void probeHostActive(true, 0);
                }
            };
            const unsubInventory = inventory?.has(DAFEIYU_PACKAGE)
                ? inventory.subscribe(() => {
                    const row = inventory.getSnapshot()[DAFEIYU_PACKAGE];
                    if (!row)
                        return;
                    if (!row.enabled) {
                        if (previousEnabled !== false)
                            applyHostActive(false, true);
                    }
                    else if (previousEnabled !== true) {
                        void probeHostActive(true, 0);
                    }
                })
                : undefined;
            void probeHostActive(false, 0);
            return () => {
                disposed = true;
                notifyPackageSnapshot = undefined;
                unsubInventory?.();
                clearRetry();
            };
        }, 'release plugins: dafeiyu hot lifecycle');
    }
    if (inventory) {
        ctx.effect(() => bindNativeFeatureSwitches(ctx.slots, inventory, {
            document,
            onPackagesSnapshot: packages => notifyPackageSnapshot?.(packages),
        }), 'release plugins: native feature switches');
    }
    ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'release-plugin-adapter', order: 63, locale: NS,
        label: () => ctx.locale.bind(NS)('title'), inject: () => ({ preference }),
    }, ReleasePluginsPanel));
    ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
        name: 'conversation.composer.dock', id: 'release-prediction-shortcut', order: 90, locale: NS,
    }, PredictionShortcut));
}
