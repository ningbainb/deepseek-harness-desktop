import { decorateMethod } from "../core/service-method.js";
import { scanDlp, redactDlp, defaultRules } from "../core/dlp-scanner.js";
import { privacyRequest } from "./api.js";
import styles from './privacy-composer.module.css';
function button(text, action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.onclick = action;
    return b;
}
function confirmFindings(text, findings, signal, label) {
    if (signal.aborted)
        return Promise.resolve('cancelled');
    const dialog = document.createElement('dialog');
    dialog.className = styles.dialog;
    dialog.setAttribute('aria-label', label('title'));
    const heading = document.createElement('h3');
    heading.textContent = label('title');
    dialog.append(heading);
    const list = document.createElement('ul');
    for (const [index, hit] of findings.slice(0, 30).entries()) {
        const item = document.createElement('li');
        const masked = document.createElement('mark');
        masked.textContent = '[••••]';
        const before = text.slice(Math.max(hit.start - 12, findings[index - 1]?.end ?? 0), hit.start);
        const after = text.slice(hit.end, Math.min(hit.end + 12, findings[index + 1]?.start ?? text.length));
        item.append(label(hit.rule) + ' · ' + before, masked, after);
        list.append(item);
    }
    dialog.append(list);
    return new Promise(resolve => {
        const cancel = () => finish('cancelled');
        function finish(decision) {
            signal.removeEventListener('abort', cancel);
            dialog.close();
            dialog.remove();
            resolve(decision);
        }
        const back = button(label('cancel'), cancel);
        dialog.append(button(label('redact'), () => finish('redacted')), button(label('original'), () => finish('sent-original')), back);
        dialog.oncancel = event => { event.preventDefault(); cancel(); };
        signal.addEventListener('abort', cancel, { once: true });
        document.body.append(dialog);
        dialog.showModal();
        back.focus();
    });
}
async function authorizeOriginal(sessionId, text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    await privacyRequest('authorize-prompt', 'POST', { sessionId, digest: hex });
}
function showNotice(label, text, mappings) {
    const notice = document.createElement('aside');
    notice.className = styles.notice;
    notice.setAttribute('role', 'status');
    notice.append(text);
    const dismiss = () => { clearTimeout(timer); notice.remove(); mappings?.clear(); };
    const timer = setTimeout(dismiss, mappings ? 120000 : 6000);
    if (mappings)
        notice.append(button(label('reveal'), () => {
            const list = document.createElement('pre');
            list.textContent = [...mappings].map(([token, value]) => token + ' = ' + value).join('\n');
            notice.replaceChildren(list, button(label('close'), dismiss));
        }));
    notice.append(button(label('close'), dismiss));
    document.body.append(notice);
    return dismiss;
}
export function installPrivacyComposer(ctx) {
    const label = key => ctx.locale.bind('privacy-shield')(`dlpDialog.${key}`);
    const context = ctx;
    context.inject(['conversation'], child => {
        const conversation = child.get('conversation');
        let dismiss;
        const lifetime = new AbortController();
        child.effect(() => {
            const restore = decorateMethod(conversation, 'sendSession', original => async function (session, text, ids, mode, callerSignal, accept) {
                const signal = callerSignal ? AbortSignal.any([callerSignal, lifetime.signal]) : lifetime.signal;
                const record = (decision) => { void privacyRequest('dlp-event', 'POST', { decision }).catch(() => { }); };
                // Ordinary messages need neither a profile read nor a connection to the management route.
                if (!scanDlp(text, { ...defaultRules, highEntropy: true, piiAndInternalNet: true }).length)
                    return original.call(this, session, text, ids, mode, callerSignal, accept);
                const policy = await privacyRequest('send-policy?sessionId=' + encodeURIComponent(session.sessionId))
                    .catch(() => ({ dlp: { rules: defaultRules, mode: 'warn-confirm', bypassForLoopbackModels: false }, loopback: false, hostProjection: false }));
                if (signal.aborted)
                    return { kind: 'error' };
                const hits = policy.dlp.mode === 'off' ? [] : scanDlp(text, policy.dlp.rules);
                if (hits.length && policy.loopback && policy.dlp.bypassForLoopbackModels) {
                    dismiss?.();
                    dismiss = showNotice(label, label('local'));
                    record('loopback-bypass');
                }
                else if (hits.length) {
                    const decision = policy.dlp.mode === 'reversible-redact' ? 'redacted' : await confirmFindings(text, hits, signal, label);
                    record(decision);
                    if (decision === 'cancelled' || signal.aborted)
                        return { kind: 'error' };
                    if (decision === 'sent-original' && policy.hostProjection) {
                        await authorizeOriginal(session.sessionId, text).catch(() => { });
                        if (signal.aborted)
                            return { kind: 'error' };
                    }
                    else if (decision === 'redacted') {
                        dismiss?.();
                        if (policy.hostProjection && policy.dlp.mode === 'reversible-redact') {
                            dismiss = showNotice(label, label('masked'));
                            return original.call(this, session, text, ids, mode, callerSignal, accept);
                        }
                        const mapping = new Map();
                        text = redactDlp(text, hits, mapping);
                        dismiss = showNotice(label, label('masked'), mapping);
                    }
                }
                return original.call(this, session, text, ids, mode, callerSignal, accept);
            });
            return () => { lifetime.abort(); dismiss?.(); restore(); };
        });
    });
}
