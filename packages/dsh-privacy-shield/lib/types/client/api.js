import { useSyncExternalStore } from 'react';
import { privacyRoute } from "../core/types.js";
const listeners = new Set();
let state;
let unavailable = false;
let revision = 0;
let reading = false;
let timer;
function publish() { for (const notify of listeners)
    notify(); }
export async function privacyRequest(action, method = 'GET', body) {
    const response = await fetch(privacyRoute + '/' + action, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: { 'x-dsh-privacy-shield': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
        throw new Error('privacy-request-failed');
    return await response.json();
}
export async function refresh() {
    if (reading || document.hidden)
        return;
    reading = true;
    const expected = revision;
    try {
        const next = await privacyRequest('state');
        if (expected === revision) {
            state = next;
            unavailable = false;
            publish();
        }
    }
    catch {
        if (expected === revision) {
            unavailable = true;
            state = undefined;
            publish();
        }
    }
    finally {
        reading = false;
    }
}
function subscribe(fn) {
    listeners.add(fn);
    if (listeners.size === 1) {
        void refresh();
        timer = setInterval(() => { void refresh(); }, 3000);
        document.addEventListener('visibilitychange', refresh);
    }
    return () => {
        listeners.delete(fn);
        if (!listeners.size) {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        }
    };
}
export function usePrivacyState() {
    const current = useSyncExternalStore(subscribe, () => state);
    const failed = useSyncExternalStore(subscribe, () => unavailable);
    return { state: current, unavailable: failed };
}
let writeTail = Promise.resolve();
export function changePrivacy(action, patch) {
    const pending = writeTail.then(async () => {
        revision++;
        try {
            const next = await privacyRequest(action, action === 'config' ? 'PUT' : 'POST', patch);
            state = next;
            unavailable = false;
        }
        finally {
            revision++;
            publish();
        }
    });
    writeTail = pending.catch(() => { });
    return pending;
}
export function runSelfCheck() { return privacyRequest('self-check', 'POST'); }
