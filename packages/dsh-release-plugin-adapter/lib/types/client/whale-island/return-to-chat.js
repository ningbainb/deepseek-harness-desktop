import { mainSessionId, sessionWorkspace } from "./session-signals.js";
const composer = '[data-composer-input]';
const scroller = '[data-conversation-scroll]';
const inputScroll = '[data-input-scroll]';
function chatRoot(sessionId) {
    if (!sessionId)
        return null;
    const selector = '[data-conversation-session="' + CSS.escape(sessionId) + '"]';
    const main = document.querySelector(selector + '[data-conversation-variant="main"]');
    if (main)
        return main;
    const legacy = document.querySelector(selector);
    return legacy?.dataset?.conversationVariant === 'embedded' ? null : legacy;
}
// Keep only positions in the local renderer. Chat text, chips and attachments stay with the SDK.
function position(root, node, offset) {
    if (!node || !root.contains(node))
        return;
    const path = [];
    while (node !== root) {
        const parent = node.parentNode;
        if (!parent)
            return;
        path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
        node = parent;
    }
    return { path, offset };
}
function resolvePosition(root, point) {
    if (!point)
        return;
    let node = root;
    for (const index of point.path) {
        node = node.childNodes[index];
        if (!node)
            return;
    }
    if (point.offset <= (node.nodeType === Node.TEXT_NODE ? node.nodeValue?.length ?? 0 : node.childNodes.length)) {
        return { node, offset: point.offset };
    }
}
function selection(root) {
    const range = window.getSelection();
    if (!range?.rangeCount)
        return;
    const anchor = position(root, range.anchorNode, range.anchorOffset);
    const focus = position(root, range.focusNode, range.focusOffset);
    return anchor && focus ? { anchor, focus, length: root.textContent?.length } : undefined;
}
function currentBinding(ctx) {
    const sessions = ctx.get('sessions', false);
    const catalog = sessions?.list.getSnapshot();
    if (!sessions || catalog?.phase !== 'ready')
        return;
    const id = mainSessionId(catalog);
    if (!id)
        return;
    const binding = sessions.binding(id);
    if (!binding || binding.sessionId !== id)
        return;
    const snapshot = binding.session.getSnapshot();
    if (snapshot.removed || snapshot.sessionId !== id)
        return;
    const registry = ctx.get('workspaces', false)?.list.getSnapshot();
    if (registry?.archivedSessionIds.includes(id))
        return;
    const owner = registry && sessionWorkspace(id, registry);
    if (registry && owner === undefined)
        return;
    // A shell without the workspace service and an explicitly ungrouped session
    // are distinct. Neither can silently inherit another workspace's capture.
    const workspaceId = registry ? owner?.workspaceId ?? null : undefined;
    return { binding, workspaceId };
}
export function trackComposer(ctx) {
    let disposed = false;
    let previous;
    function onLeave(event) {
        const input = event.target;
        if (input instanceof HTMLElement && input.matches(composer)) {
            previous = { input: new WeakRef(input), range: selection(input) };
        }
    }
    document.addEventListener('focusout', onLeave, true);
    // A detour to another chat can release the original binding. Remember just
    // geometry, never the binding, a DOM node, the draft or the session log.
    const bookmark = (sessionId) => {
        const root = chatRoot(sessionId);
        const input = root?.querySelector(composer);
        const scroll = root?.querySelector(scroller);
        const range = input ? selection(input) ?? (previous?.input.deref() === input ? previous.range : undefined) : undefined;
        const top = scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 3 ? scroll.scrollTop : null;
        const inputTop = root?.querySelector(inputScroll)?.scrollTop;
        previous = undefined;
        return { range, top, inputTop };
    };
    function restoreView(sessionId, view, signal, matches, appended = false) {
        const { range, top, inputTop } = view;
        if (signal.aborted)
            return;
        let attempts = 0;
        const focus = () => {
            if (disposed || signal.aborted)
                return;
            const panel = chatRoot(sessionId);
            const input = panel?.querySelector(composer);
            if (!input?.isContentEditable || (range && !appended && !input.textContent && range.length)) {
                if (++attempts < 30)
                    requestAnimationFrame(focus);
                return;
            }
            if (!matches())
                return;
            const active = document.activeElement;
            if (active && active !== document.body && active !== input && !active.closest('[data-dsh-whale-island],.dfy-menu-btn'))
                return;
            input.focus({ preventScroll: true });
            if (!appended && range && input.textContent?.length === range.length) {
                const a = resolvePosition(input, range.anchor);
                const f = resolvePosition(input, range.focus);
                if (a && f)
                    window.getSelection()?.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
            }
            if (!appended && inputTop !== undefined) {
                panel?.querySelector(inputScroll)?.scrollTo({ top: inputTop, behavior: 'instant' });
            }
            if (top !== null)
                panel?.querySelector(scroller)?.scrollTo({ top, behavior: 'instant' });
        };
        requestAnimationFrame(focus);
    }
    const capture = () => {
        const captured = disposed ? undefined : currentBinding(ctx);
        const binding = captured?.binding;
        const sessionId = binding?.sessionId;
        const view = bookmark(sessionId);
        let appended = false;
        const matches = () => {
            if (disposed || !captured)
                return false;
            // A conversation hidden under an overlay may have no mounted editor.
            const current = currentBinding(ctx);
            return current?.binding === captured.binding && current.workspaceId === captured.workspaceId;
        };
        return {
            sessionId,
            hasSelection: !!view.range,
            origin: sessionId && captured?.workspaceId ? { id: sessionId, workspaceId: captured.workspaceId, view } : undefined,
            append(text) {
                if (appended || !binding || !matches())
                    return false;
                const session = binding.session.getSnapshot();
                if (session.subagent && session.subagent.address.mode !== 'continuable')
                    return false;
                try {
                    appended = ctx.get('conversation')?.input.requestDraftInitialization(binding, {
                        prompt: text, whenDraftExists: 'append',
                    }) === 'applied';
                }
                catch {
                    return false;
                }
                return appended;
            },
            restore(signal) {
                if (matches())
                    restoreView(sessionId, view, signal, matches, appended);
            },
        };
    };
    return {
        capture,
        bookmark,
        resume(sessionId, workspaceId, view, signal) {
            restoreView(sessionId, view, signal, () => {
                if (disposed)
                    return false;
                const now = currentBinding(ctx);
                return now?.workspaceId === workspaceId && now.binding.sessionId === sessionId;
            });
        },
        dispose() {
            disposed = true;
            previous = undefined;
            document.removeEventListener('focusout', onLeave, true);
        },
    };
}
