import { BRIDGE_SYNC_PENDING } from "../core/settings.js";
export class BridgeSyncPendingError extends Error {
    saved;
    linkedProfile;
    backupFile;
    constructor(saved, linkedProfile, backupFile) {
        super(BRIDGE_SYNC_PENDING);
        this.saved = saved;
        this.linkedProfile = linkedProfile;
        this.backupFile = backupFile;
    }
}
const HEADERS = {
    'content-type': 'application/json',
    'x-dsh-win-control': '1',
};
async function callApi(path, init) {
    const response = await fetch(`/api/dsh-win-control${path}`, {
        cache: 'no-store',
        ...init,
        headers: {
            ...HEADERS,
            ...(init?.headers ?? {}),
        },
    });
    if (!response.ok) {
        if (path === '/settings' && response.status === 500) {
            const receipt = await response.json().catch(() => null);
            if (receipt?.error === BRIDGE_SYNC_PENDING && receipt.settings?.bridge && receipt.settings?.plugin && Array.isArray(receipt.problems)) {
                const backupFile = receipt.reason === 'profile-backup-retained' && typeof receipt.backupFile === 'string' ? receipt.backupFile : undefined;
                throw new BridgeSyncPendingError({ settings: receipt.settings, problems: receipt.problems }, receipt.reason === 'profile-link-unavailable', backupFile);
            }
        }
        throw new Error(`win-control request failed (${response.status})`);
    }
    return response.json();
}
export function fetchWinControlState(sessionId) {
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return callApi(`/state${query}`, { method: 'GET' });
}
export function setSessionWinControlGrant(sessionId, enabled) {
    return callApi('/grant', {
        method: 'POST',
        body: JSON.stringify({ sessionId, enabled }),
    });
}
export function saveWinControlSettings(settings) {
    return callApi('/settings', {
        method: 'POST',
        body: JSON.stringify(settings),
    });
}
export function probeWinControlMirrors() {
    return callApi('/mirrors/probe', { method: 'POST', body: '{}' });
}
export function startWinControlInstall() {
    return callApi('/install', { method: 'POST', body: '{}' });
}
export function cancelWinControlInstall() {
    return callApi('/install/cancel', { method: 'POST', body: '{}' });
}
export function runWinControlDoctor() {
    return callApi('/doctor', { method: 'POST', body: '{}' });
}
