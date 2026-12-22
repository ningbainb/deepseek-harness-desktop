import { isCount, isObject, serializeBackup } from "../../core/island.js";
async function read(url, signal) {
    try {
        const response = await fetch(url, { cache: 'no-store', signal });
        if (response.ok) {
            const value = await response.json();
            if (isObject(value) && value.ok === true)
                return value;
        }
    }
    catch { /* Optional signal source. Missing plugins must not fabricate a value. */ }
}
async function summary(cancel) {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(4000)]);
    const [pet, usage] = await Promise.all([
        read('/dafeiyu-pet/pet-state.json', signal), read('/api/live-stats/stats?view=latest', signal),
    ]);
    const value = {};
    let refreshAfter;
    if (pet && typeof pet.state === 'string' && ['idle', 'running', 'waiting', 'failed', 'jumping'].includes(pet.state)
        && isCount(pet.workingCount) && isCount(pet.waitingCount)) {
        value.pet = { state: pet.state, workingCount: pet.workingCount, waitingCount: pet.waitingCount };
        if (pet.state === 'jumping' || pet.state === 'failed') {
            // The pet clears turn-end notices after 3.5 seconds without emitting a session event.
            const at = isObject(pet.notice) && typeof pet.notice.at === 'number' ? pet.notice.at : Date.now();
            refreshAfter = Math.max(0, Math.min(3500, at + 3500 - Date.now()));
        }
    }
    const day = usage?.day;
    if (isObject(day) && typeof day.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(day.date)) {
        value.date = day.date;
        for (const key of ['turns', 'totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens']) {
            const n = day[key];
            if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
                value[key] = n;
        }
    }
    if (usage || pet)
        value.updatedAt = Date.now();
    return { value, refreshAfter };
}
/** Subscribe to local state transitions only while the contact station is visible. */
export function watchStation(ctx, send) {
    let request;
    let timer;
    let expiry;
    let again = false;
    let disposed = false;
    function schedule() {
        if (disposed || timer !== undefined)
            return;
        if (request) {
            again = true;
            return;
        }
        window.clearTimeout(expiry);
        timer = window.setTimeout(refresh, 500);
    }
    function refresh(checkExpiry = false) {
        timer = undefined;
        request = new AbortController();
        void summary(request.signal).then(({ value, refreshAfter }) => {
            if (disposed)
                return;
            if (!checkExpiry && refreshAfter !== undefined)
                expiry = window.setTimeout(() => refresh(true), refreshAfter);
            send(value);
        }).finally(() => {
            request = undefined;
            if (again) {
                again = false;
                schedule();
            }
        });
    }
    const offPending = ctx.get('uiSession', false)?.pendingInteractions.subscribe(schedule);
    const sessions = ctx.get('sessions', false);
    let activeId;
    let activeBinding;
    let running;
    let offTurn;
    const bindCurrentSession = (notifyOnChange) => {
        const current = sessions && Object.values(sessions.list.getSnapshot().byId).find(s => (s.retainedBy.mainView ?? 0) > 0);
        const nextId = current?.id;
        const nextBinding = nextId !== undefined ? sessions?.binding(nextId) : undefined;
        if (nextId === activeId && nextBinding === activeBinding)
            return;
        offTurn?.();
        activeId = nextId;
        activeBinding = nextBinding;
        running = nextBinding?.session.getSnapshot().running;
        offTurn = nextBinding?.session.subscribe(() => {
            const next = nextBinding.session.getSnapshot().running;
            if (running !== next) {
                running = next;
                schedule();
            }
        });
        if (notifyOnChange)
            schedule();
    };
    bindCurrentSession(false);
    const offList = sessions?.list.subscribe(() => bindCurrentSession(true));
    refresh();
    return () => {
        disposed = true;
        offPending?.();
        offList?.();
        offTurn?.();
        request?.abort();
        window.clearTimeout(timer);
        window.clearTimeout(expiry);
    };
}
function save(blob, file) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = file;
    try {
        link.click();
    }
    finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '-');
export function exportSave(record) {
    save(new Blob([serializeBackup(record)], { type: 'application/json' }), 'whale-island-' + stamp() + '.json');
}
/** No caller-provided URL, filename, path or MIME type. The desktop owns the Save As dialog. */
export function exportScene(kind, content) {
    if (!(content instanceof ArrayBuffer) || content.byteLength < 16 || content.byteLength > 12 * 1024 * 1024)
        return false;
    const bytes = new DataView(content);
    if (kind === 'photo' && bytes.getUint32(0) === 0x89504E47 && bytes.getUint32(4) === 0x0D0A1A0A) {
        save(new Blob([content], { type: 'image/png' }), 'whale-island-' + stamp() + '.png');
    }
    else if (kind === 'model' && bytes.getUint32(0, true) === 0x46546C67 && bytes.getUint32(4, true) === 2
        && bytes.getUint32(8, true) === content.byteLength) {
        save(new Blob([content], { type: 'model/gltf-binary' }), 'dafeiyu-' + stamp() + '.glb');
    }
    else if (kind === 'collection' && content.byteLength <= 16384) {
        const data = JSON.parse(new TextDecoder().decode(content));
        if (!isObject(data) || data.format !== 'dshapp' || data.version !== 1 || !isObject(data.definition)
            || data.definition.kind !== 'checklist' || !Array.isArray(data.entries) || data.entries.length !== 1
            || data.entries[0]?.key !== 'private-app-state')
            return false;
        save(new Blob([content], { type: 'application/octet-stream' }), 'whale-guide-' + stamp() + '.dshapp');
    }
    else
        return false;
    return true;
}
