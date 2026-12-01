import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from 'react';
import { UTILITY_DOWNLOAD_HEADER, UTILITY_DOWNLOAD_PATH } from "../core/utility-download.js";
import { downloadDiagram } from "./diagram-export.js";
import { IconDownloadOutlineRegular } from "./sdk-adapter.js";
import css from './artifact.module.css';
export function UtilityAttachmentCard({ sessionId, seq, index, file, t }) {
    const [state, setState] = useState('ready');
    async function download() {
        setState('working');
        try {
            const query = new URLSearchParams({ sessionId, seq: String(seq), file: String(index) });
            const response = await fetch(UTILITY_DOWNLOAD_PATH + '?' + query, {
                headers: { [UTILITY_DOWNLOAD_HEADER]: '1' },
                credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30_000),
            });
            if (!response.ok)
                throw new Error('Utility attachment unavailable');
            const bytes = await response.blob();
            if (bytes.size !== file.bytes)
                throw new Error('Utility attachment size mismatch');
            downloadDiagram(file.name, bytes);
            setState('ready');
        }
        catch {
            setState('failed');
        }
    }
    return _jsxs("div", { className: css.wordDocument, "data-utility-attachment": true, "data-utility-seq": seq, children: [_jsx("div", { className: css.title, children: file.name }), _jsxs("button", { type: "button", className: css.actionButton, disabled: state === 'working', onClick: download, children: [_jsx(IconDownloadOutlineRegular, {}), t('utility.download')] }), state === 'failed' && _jsx("p", { className: css.errorText, role: "alert", children: t('utility.downloadFailed') })] });
}
