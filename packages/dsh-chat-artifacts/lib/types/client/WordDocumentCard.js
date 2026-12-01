import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo, useState } from 'react';
import { selectWordDocumentSections, splitWordDocumentSections } from "../core/word-document.js";
import { downloadDiagram } from "./diagram-export.js";
import { IconDownloadOutlineRegular } from "./sdk-adapter.js";
import { exportWordDocument, WORD_DOCUMENT_MIME, wordDocumentFilename } from "./word-export.js";
import css from './artifact.module.css';
export function WordDocumentCard({ draft, t }) {
    const [failed, setFailed] = useState(false);
    const [decisions, setDecisions] = useState({});
    const sections = useMemo(() => draft.review ? splitWordDocumentSections(draft.body) : [], [draft.body, draft.review]);
    const remaining = sections.length - Object.keys(decisions).length;
    const hasAccepted = Object.values(decisions).includes(true);
    function decide(index, accepted) {
        setDecisions(previous => ({ ...previous, [index]: accepted }));
    }
    function acceptRemaining() {
        setDecisions(previous => Object.fromEntries(sections.map((_, index) => [index, previous[index] ?? true])));
    }
    function download() {
        try {
            const selected = draft.review ? selectWordDocumentSections(draft, sections.map((_, index) => decisions[index])) : draft;
            const blob = new Blob([exportWordDocument(selected)], { type: WORD_DOCUMENT_MIME });
            downloadDiagram(wordDocumentFilename(draft.title), blob);
            setFailed(false);
        }
        catch {
            setFailed(true);
        }
    }
    return _jsxs("div", { className: css.wordDocument, "data-docx-artifact": "", children: [_jsx("div", { className: css.title, children: draft.title }), draft.review && _jsxs("details", { className: css.officeOutline, open: true, children: [_jsx("summary", { children: t('docx.review', { count: sections.length }) }), _jsx("ol", { children: sections.map((section, index) => _jsxs("li", { children: [_jsx("div", { className: css.wordReviewText, children: section }), _jsxs("div", { className: css.wordReviewButtons, children: [_jsx("button", { type: "button", className: css.actionButton, "aria-pressed": decisions[index] === true, onClick: () => decide(index, true), children: t('docx.accept') }), _jsx("button", { type: "button", className: css.actionButton, "aria-pressed": decisions[index] === false, onClick: () => decide(index, false), children: t('docx.reject') })] })] }, index)) }), _jsxs("div", { className: css.wordReviewButtons, children: [_jsx("span", { role: "status", children: remaining > 0 ? t('docx.remaining', { count: remaining }) : hasAccepted ? t('docx.reviewed') : t('docx.noneAccepted') }), remaining > 0 && _jsx("button", { type: "button", className: css.actionButton, onClick: acceptRemaining, children: t('docx.acceptRemaining') })] })] }), _jsxs("button", { type: "button", className: css.actionButton, disabled: draft.review && (remaining > 0 || !hasAccepted), onClick: download, children: [_jsx(IconDownloadOutlineRegular, {}), t('docx.download')] }), failed && _jsx("p", { className: css.errorText, role: "alert", children: t('docx.failed') })] });
}
