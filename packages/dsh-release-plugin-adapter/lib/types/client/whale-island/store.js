import { RECORD_PATH, newRecord, parseRecord, isObject, sameRecord, retainsProgress, UNLOCKS, } from "../../core/island.js";
export const islandHeaders = { 'x-dsh-island': '1' };
/** Only durable progress crosses scenes. Dispatch discrete changes before a possible reload. */
export class IslandStore {
    snapshot = { record: newRecord(), phase: 'initial', companion: false, view: 'guide', generation: 0 };
    revision = '';
    batch = '';
    index = 0;
    batchRevision;
    batchConfirmedIndex = 0;
    listeners = new Set();
    pending;
    idle;
    disposed = false;
    getSnapshot = () => this.snapshot;
    subscribe = (fn) => {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    };
    patch(values) {
        if (this.disposed)
            return;
        this.snapshot = { ...this.snapshot, ...values };
        for (const fn of this.listeners)
            fn();
    }
    showCompanion = (companion) => {
        if (this.snapshot.companion === companion)
            return;
        this.patch({ companion });
        if (companion && this.snapshot.phase === 'initial') {
            this.idle = window.requestIdleCallback(() => { void this.load(); }, { timeout: 2500 });
        }
        else if (!companion && this.idle !== undefined)
            window.cancelIdleCallback(this.idle);
    };
    show = (view) => {
        if (view !== this.snapshot.view)
            this.patch({ view });
        void this.load();
    };
    /** A corrupt or stale file can only be replaced by an explicit, previewed import. */
    load = async (reload = false) => {
        const { phase } = this.snapshot;
        if (this.disposed || phase === 'loading' || phase === 'saving' || phase === 'replacing')
            return;
        if (!reload && phase !== 'initial' && phase !== 'offline')
            return;
        const controller = this.pending = new AbortController();
        this.patch({ phase: 'loading' });
        try {
            const response = await fetch(RECORD_PATH, { cache: 'no-store', headers: islandHeaders,
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
            const data = await response.json();
            if (!isObject(data) || typeof data.revision !== 'string')
                throw new Error('Invalid revision');
            this.revision = data.revision;
            this.batchRevision = undefined;
            this.batchConfirmedIndex = 0;
            if (response.status === 422) {
                this.patch({ phase: 'invalid' });
                return;
            }
            const record = response.ok && parseRecord(data.record);
            if (!record)
                throw new Error('No current save');
            this.patch({ record, phase: 'ready', generation: this.snapshot.generation + 1 });
        }
        catch {
            this.patch({ phase: 'offline' });
        }
        finally {
            this.pending = undefined;
        }
    };
    update = (value) => {
        const { record, phase } = this.snapshot;
        if (phase !== 'ready' && phase !== 'saving' && phase !== 'unsaved' && phase !== 'conflict')
            return false;
        const next = parseRecord(value);
        if (!next || !retainsProgress(record, next))
            return false;
        if (sameRecord(record, next))
            return true;
        this.patch({ record: next });
        if (phase === 'ready' || phase === 'saving')
            void this.persist();
        return true;
    };
    wear = (outfit) => {
        const { record } = this.snapshot;
        return record.score >= UNLOCKS[outfit] && this.update({ ...record, outfit });
    };
    retry = () => { if (this.snapshot.phase === 'unsaved')
        void this.persist(); };
    previous = async (signal) => {
        const response = await fetch(RECORD_PATH + '?previous=1', {
            cache: 'no-store', headers: islandHeaders, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok)
            return null;
        const data = await response.json();
        return isObject(data) ? parseRecord(data.record) : null;
    };
    restore = async (record) => {
        if (!['ready', 'invalid'].includes(this.snapshot.phase) || !parseRecord(record))
            return false;
        return this.persist(record);
    };
    async persist(replacement) {
        const before = this.snapshot.phase;
        const record = replacement ?? this.snapshot.record;
        if (before !== 'saving') {
            this.batch = crypto.randomUUID();
            this.index = 0;
            this.batchRevision = undefined;
            this.batchConfirmedIndex = 0;
        }
        const index = ++this.index, batch = this.batch;
        const latest = () => !this.disposed && batch === this.batch && index === this.index;
        const inCurrentBatch = () => !this.disposed && batch === this.batch && this.snapshot.phase === 'saving';
        this.patch({ phase: replacement ? 'replacing' : 'saving' });
        const commit = (revision) => {
            this.revision = revision;
            this.batchRevision = undefined;
            this.batchConfirmedIndex = 0;
            this.patch(replacement ? { record, phase: 'ready', generation: this.snapshot.generation + 1 } : { phase: 'ready' });
            return true;
        };
        try {
            const response = await fetch(RECORD_PATH, {
                method: 'POST', headers: { ...islandHeaders, 'content-type': 'application/json' },
                body: JSON.stringify({ record, revision: this.revision, replace: !!replacement, batch, index }),
                cache: 'no-store', keepalive: true, signal: AbortSignal.timeout(8000),
            });
            if (!latest()) {
                if (response.ok && inCurrentBatch()) {
                    const data = await response.json();
                    if (isObject(data) && typeof data.revision === 'string' && inCurrentBatch() && index > this.batchConfirmedIndex) {
                        this.batchConfirmedIndex = index;
                        this.batchRevision = data.revision;
                    }
                }
                return false;
            }
            if (response.status === 409) {
                this.patch({ phase: 'conflict' });
                return false;
            }
            const data = await response.json();
            if (!response.ok || !isObject(data) || typeof data.revision !== 'string')
                throw new Error('Write failed');
            return latest() && commit(data.revision);
        }
        catch {
            if (!latest())
                return false;
            // A lost acknowledgement does not imply a failed rename. Read after the
            // host's serialized writes before reporting the result or allowing retry.
            try {
                const check = await fetch(RECORD_PATH, { cache: 'no-store', headers: islandHeaders, signal: AbortSignal.timeout(8000) });
                const data = await check.json();
                if (!latest())
                    return false;
                if (!isObject(data) || typeof data.revision !== 'string')
                    throw new Error('Unknown save state');
                const saved = check.ok && parseRecord(data.record);
                if (saved && sameRecord(saved, record))
                    return commit(data.revision);
                if (data.revision === this.batchRevision) {
                    this.revision = data.revision;
                    this.batchRevision = undefined;
                    this.batchConfirmedIndex = 0;
                    this.patch({ phase: replacement ? before : 'unsaved' });
                    return false;
                }
                if (data.revision !== this.revision) {
                    this.patch({ phase: 'conflict' });
                    return false;
                }
                this.patch({ phase: replacement ? before : 'unsaved' });
            }
            catch {
                if (latest())
                    this.patch({ phase: replacement ? 'offline' : 'unsaved' });
            }
            return false;
        }
    }
    dispose = () => {
        this.disposed = true;
        if (this.idle !== undefined)
            window.cancelIdleCallback(this.idle);
        this.pending?.abort();
        this.listeners.clear();
    };
}
