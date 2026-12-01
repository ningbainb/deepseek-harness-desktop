import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
import { MINDMAP_RUNTIME_PATH, validMindmapSource } from "../core/mindmap.js";
import css from './artifact.module.css';
let runtimeRequest;
function loadRuntime() {
    runtimeRequest ??= fetch(MINDMAP_RUNTIME_PATH, {
        credentials: 'same-origin', headers: { 'x-dsh-artifact-runtime': '1' }, signal: AbortSignal.timeout(5000),
    }).then(response => {
        if (!response.ok)
            throw new Error('Local mind map renderer unavailable');
        return response.text();
    }).catch(error => { runtimeRequest = undefined; throw error; });
    return runtimeRequest;
}
export function decodeMindmapMarkup(markup) {
    const decoder = document.createElement('textarea');
    decoder.innerHTML = markup;
    return decoder.value;
}
function mindmapDocument(runtime, source, token, title, fitLabel) {
    const config = JSON.stringify({ source, token, title, fitLabel,
        dark: document.body.hasAttribute('data-ds-dark-theme') }).replace(/</gu, '\\u003c');
    return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${token}'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
html,body { margin: 0; width: 100%; height: 100%; overflow: hidden; font: 14px system-ui,sans-serif; color: #252b34 }
body.markmap-dark { color: #eceef4 }
svg { display: block; width: 100%; height: 100%; touch-action: none }
button { position: absolute; inset: 8px 8px auto auto; border: 1px solid #8590a4; border-radius: 5px; padding: 3px 7px; font: inherit; color: inherit; background: transparent; cursor: pointer }
.markmap-node > circle:focus-visible { outline: none; stroke-width: 4px }
</style><body>
<svg role="group"></svg><button type="button"></button>
<script type="application/json" id="mindmap-config" nonce="${token}">${config}</script>
<script nonce="${token}">${runtime.replace(/<\/script/giu, '<\\/script')}</script>`;
}
export function MindmapPreview({ source, title, height, t, fallback }) {
    const [opened, setOpened] = useState(false);
    const [srcDoc, setSrcDoc] = useState();
    const [status, setStatus] = useState('loading');
    const frame = useRef(null);
    const fitLabel = t('mindmap.fit');
    const valid = validMindmapSource(source);
    useEffect(() => {
        if (!opened || !valid)
            return;
        let active = true;
        setStatus('loading');
        setSrcDoc(undefined);
        const token = crypto.randomUUID();
        const timeout = setTimeout(() => setStatus('failed'), 8000);
        const onMessage = (event) => {
            if (event.origin !== 'null' || event.source !== frame.current?.contentWindow || event.data?.token !== token
                || typeof event.data.ok !== 'boolean')
                return;
            clearTimeout(timeout);
            setStatus(event.data.ok ? 'ready' : 'failed');
        };
        window.addEventListener('message', onMessage);
        void loadRuntime().then(runtime => {
            if (active)
                setSrcDoc(mindmapDocument(runtime, source, token, title, fitLabel));
        }).catch(() => {
            if (!active)
                return;
            clearTimeout(timeout);
            setStatus('failed');
        });
        return () => {
            active = false;
            clearTimeout(timeout);
            window.removeEventListener('message', onMessage);
        };
    }, [opened, source, title, fitLabel, valid]);
    const text = fallback ?? _jsx("pre", { className: css.source, children: _jsx("code", { children: source }) });
    if (!valid)
        return _jsx(_Fragment, { children: text });
    const failed = opened && status === 'failed';
    return _jsxs("div", { "data-mindmap-preview": "", children: [_jsx("button", { type: "button", className: css.actionButton, "aria-expanded": opened, onClick: () => {
                    setSrcDoc(undefined);
                    setStatus('loading');
                    setOpened(!opened);
                }, children: t(opened ? 'card.hidePreview' : 'mindmap.render') }), opened && (status === 'loading' || failed) && _jsx("p", { className: css.copyStatus, role: "status", children: t(failed ? 'mindmap.failed' : 'mindmap.loading') }), opened && srcDoc && !failed && _jsx("div", { className: css.frameViewport, style: { height }, children: _jsx("iframe", { className: css.frame, "data-mindmap-frame": "", title: title, ref: frame, srcDoc: srcDoc, sandbox: "allow-scripts", referrerPolicy: "no-referrer" }) }), (!opened || failed) && text] });
}
