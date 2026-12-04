import { homedir } from 'node:os';
import { scanDlp, redactDlp } from "./core/dlp-scanner.js";
import { createOutboundAnswerDecoder, projectOutboundPrompt } from "./host/outbound-dlp.js";
export function foldHome(text, home) {
    if (!home || home === '/')
        return text;
    const variants = [home, home.replaceAll('\\', '/'), JSON.stringify(home).slice(1, -1)];
    const escaped = variants.map(value => value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&'));
    const prefix = new RegExp('(^|[\\s"\\x27(=:])(?:' + escaped.join('|') + ')(?=$|[\\\\/\\s"\\x27)])', home.includes('\\') ? 'gi' : 'g');
    return text.replace(prefix, '$1~');
}
export function loopback(ctx, selection) {
    if (!selection)
        return false;
    const provider = ctx.get('llm')?.listConfigurableProviders().find(p => p.provider === selection.provider);
    if (!provider)
        return false;
    const descriptor = ctx.get('settings')?.describe({ redactSecrets: true }).find(s => s.ns === provider.settingsNs);
    let profile = descriptor?.value;
    for (const key of provider.settingsPath) {
        profile = profile && typeof profile === 'object' ? Reflect.get(profile, key) : undefined;
    }
    const base = profile && typeof profile === 'object' ? Reflect.get(profile, 'baseURL') : undefined;
    const endpoint = base ?? (provider.baseURLEnv?.length ? undefined : provider.defaultBaseURL);
    if (typeof endpoint !== 'string')
        return false;
    try {
        const url = new URL(endpoint);
        return ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    }
    catch {
        return false;
    }
}
export function createOutboundPromptDlp(ctx) {
    const pending = new WeakMap();
    const external = new Map();
    return {
        async withExternalDelivery(sessionId, run) {
            external.set(sessionId, (external.get(sessionId) ?? 0) + 1);
            try {
                return await run();
            }
            finally {
                const remaining = (external.get(sessionId) ?? 1) - 1;
                if (remaining === 0)
                    external.delete(sessionId);
                else
                    external.set(sessionId, remaining);
            }
        },
        shouldRestore(sessionId) { return !external.has(sessionId); },
        async protectAcpPrompt(text, approve) {
            const shield = ctx.desktopPrivacyShield;
            const { mode, rules } = shield.getConfig().dlp;
            if (mode === 'off')
                return { text };
            const projected = projectOutboundPrompt({ provider: 'acp', model: 'interactive', messages: [], system: text }, rules);
            if (!projected.needsApproval)
                return { text };
            if (mode === 'reversible-redact' && !projected.unprojectable) {
                shield.record('dlp', 'scrubbed', 'acp-request', 'outbound-redacted');
                return { text: projected.request.system, decoder: createOutboundAnswerDecoder(projected.replacements) };
            }
            projected.replacements.clear();
            if (mode === 'warn-confirm' && approve) {
                shield.record('dlp', 'prompted', 'acp-request', 'outbound-confirmation');
                if (await approve())
                    return { text };
            }
            else if (mode === 'warn-confirm' && !projected.unprojectable) {
                shield.record('dlp', 'scrubbed', 'acp-request', 'outbound-background-redacted');
                return { text: projected.request.system };
            }
            shield.record('dlp', 'blocked-by-config', 'acp-request', 'outbound-denied');
            return undefined;
        },
        prepare(selection, texts, { unattended = false } = {}) {
            const shield = ctx.desktopPrivacyShield;
            const policy = shield.getConfig().dlp;
            if (policy.mode === 'off' || (policy.bypassForLoopbackModels && loopback(ctx, selection)))
                return texts;
            const findings = texts.map(text => scanDlp(text, policy.rules));
            if (findings.every(hits => hits.length === 0))
                return texts;
            // These requests have no reviewed original-send grant. The replacement
            // map is short-lived and never enters a request, UI response or audit.
            if (!unattended && policy.mode !== 'reversible-redact')
                return undefined;
            const replacements = new Map();
            const redacted = texts.map((text, index) => redactDlp(text, findings[index], replacements));
            for (const mark of replacements.keys()) {
                if (texts.some(text => text.includes(mark)))
                    replacements.delete(mark);
            }
            if (unattended)
                shield.record('dlp', 'scrubbed', 'model-request', 'outbound-background-redacted');
            else
                pending.set(redacted, replacements);
            return redacted;
        },
        restore(parts, answer) {
            const replacements = pending.get(parts);
            if (!replacements)
                return answer;
            pending.delete(parts);
            return answer.replace(/\{\{REDACTED_SECRET_\d+\}\}/gu, mark => replacements.get(mark) ?? mark);
        },
    };
}
export async function sessionLlmSelection(ctx, sessionId) {
    const controller = ctx.get('sessionController');
    return (await controller?.resolveAgent(sessionId))?.agent?.model.current();
}
export async function isSessionLoopback(ctx, sessionId) {
    return loopback(ctx, await sessionLlmSelection(ctx, sessionId));
}
export function installPromptPrivacy(ctx) {
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const result = await next();
        if (!ctx.desktopPrivacyShield.getConfig().environment.foldUserHomeInPrompts ||
            loopback(ctx, context.modelSelection ?? context.agent?.model.current()))
            return result;
        for (const entry of result.contexts)
            entry.text = foldHome(entry.text, homedir());
        return result;
    }, { prepend: true });
}
