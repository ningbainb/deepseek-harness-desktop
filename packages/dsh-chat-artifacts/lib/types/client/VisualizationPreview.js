import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
import { readChartSpec, readDiagramSpec, VISUALIZATION_RUNTIME } from "../core/visualization.js";
import css from './artifact.module.css';
const requests = new Map();
function loadRenderer(kind) {
    const pending = requests.get(kind);
    if (pending)
        return pending;
    return fetch(VISUALIZATION_RUNTIME[kind], {
        credentials: 'same-origin',
        headers: { 'x-dsh-artifact-runtime': '1' },
        signal: AbortSignal.timeout(5000),
    }).then(response => {
        if (!response.ok)
            throw new Error('Local visualization renderer unavailable');
        return response.text();
    });
}
function renderDocument(kind, runtime, config) {
    const data = JSON.stringify(config).replace(/</gu, '\\u003c');
    const safeScript = runtime.replace(/<\/script/giu, '<\\/script');
    return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${config.token}'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
html,body,#dsh-visualization { width: 100%; height: 100%; margin: 0; overflow: hidden }
body { font: 14px system-ui,sans-serif; color: #252b34 }
body[data-dark] { color: #f2f4f7 }
#dsh-visualization { position: relative }
#dsh-visualization > svg { display: block; width: 100%; height: 100%; touch-action: none }
nav { position: absolute; inset: 8px 8px auto auto; display: flex; gap: 4px }
nav button { background: Canvas; color: CanvasText; border: 1px solid #8290a3; border-radius: 4px; padding: 3px 7px; font: inherit; cursor: pointer }
body[data-dark] { color-scheme: dark }
</style>
<body${config.dark ? ' data-dark' : ''}><div id="dsh-visualization"></div>
<script type="application/json" id="dsh-visualization-data" nonce="${config.token}">${data}</script>
<script${kind === 'excalidraw' ? ' type="module"' : ''} nonce="${config.token}">${safeScript}</script>`;
}
export function VisualizationPreview({ source, kind, t, fallback }) {
    const [opened, setOpened] = useState(false);
    const [srcDoc, setSrcDoc] = useState();
    const [status, setStatus] = useState('loading');
    const frame = useRef(null);
    const title = t(kind === 'echarts' ? 'visual.chart' : 'visual.diagram');
    const fit = t('visual.fit');
    const zoomIn = t('visual.zoomIn');
    const zoomOut = t('visual.zoomOut');
    const valid = Boolean(kind === 'echarts' ? readChartSpec(source) : readDiagramSpec(source));
    useEffect(() => {
        if (!opened || !valid)
            return;
        let active = true;
        setStatus('loading');
        setSrcDoc(undefined);
        const token = crypto.randomUUID();
        const dark = document.body.hasAttribute('data-ds-dark-theme');
        const timeout = setTimeout(() => setStatus('failed'), 9000);
        const onMessage = (event) => {
            if (event.origin !== 'null' || event.source !== frame.current?.contentWindow || event.data?.token !== token
                || typeof event.data.ready !== 'boolean')
                return;
            clearTimeout(timeout);
            setStatus(event.data.ready ? 'ready' : 'failed');
        };
        window.addEventListener('message', onMessage);
        const runtime = loadRenderer(kind);
        requests.set(kind, runtime);
        void runtime.then(script => {
            if (active)
                setSrcDoc(renderDocument(kind, script, { source, token, title, fit, zoomIn, zoomOut, dark }));
        }).catch(() => {
            if (!active)
                return;
            clearTimeout(timeout);
            setStatus('failed');
        }).finally(() => {
            if (requests.get(kind) === runtime)
                requests.delete(kind);
        });
        return () => {
            active = false;
            clearTimeout(timeout);
            window.removeEventListener('message', onMessage);
        };
    }, [opened, valid, kind, source, title, fit, zoomIn, zoomOut]);
    const text = fallback ?? _jsx("pre", { className: css.source, children: _jsx("code", { children: source }) });
    if (!valid)
        return _jsx(_Fragment, { children: text });
    const failed = status === 'failed';
    return _jsxs("div", { "data-interactive-visualization": kind, children: [_jsx("button", { type: "button", className: css.actionButton, "aria-expanded": opened, onClick: () => {
                    setSrcDoc(undefined);
                    setStatus('loading');
                    setOpened(!opened);
                }, children: opened ? t('card.hidePreview') : title }), opened && status !== 'ready' && _jsx("p", { className: css.copyStatus, role: "status", children: t(failed ? 'visual.failed' : 'visual.loading') }), opened && srcDoc && !failed && _jsx("div", { className: css.frameViewport, style: { height: 380 }, children: _jsx("iframe", { className: css.frame, title: title, ref: frame, srcDoc: srcDoc, sandbox: "allow-scripts", referrerPolicy: "no-referrer" }) }), (!opened || failed) && text] });
}
