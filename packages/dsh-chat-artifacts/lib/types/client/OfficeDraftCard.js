import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from 'react';
import { downloadDiagram } from "./diagram-export.js";
import { exportWorkbook, officeFilename, WORKBOOK_MIME } from "./office-export.js";
import { IconDownloadOutlineRegular } from "./sdk-adapter.js";
import css from './artifact.module.css';
export function OfficeDraftCard({ entry, t }) {
    const [failed, setFailed] = useState(false);
    const { draft } = entry;
    function download() {
        try {
            const blob = new Blob([exportWorkbook(draft)], { type: WORKBOOK_MIME });
            downloadDiagram(officeFilename(draft.title, 'xlsx'), blob);
            setFailed(false);
        }
        catch {
            setFailed(true);
        }
    }
    return _jsxs("div", { className: css.wordDocument, "data-office-artifact": "xlsx", children: [_jsx("div", { className: css.title, children: draft.title }), _jsxs("button", { type: "button", className: css.actionButton, onClick: download, children: [_jsx(IconDownloadOutlineRegular, {}), t('xlsx.download')] }), failed && _jsx("p", { className: css.errorText, role: "alert", children: t('office.failed') })] });
}
