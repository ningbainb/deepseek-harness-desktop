import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { McpAppError } from "../core/mcp-apps.js";
import { SqliteWorkerClient, SqliteWorkerError } from "./sqlite-worker.js";
const newId = () => 'app_' + randomUUID().replaceAll('-', '');
const noApp = 'app_' + '0'.repeat(32);
const IDLE_MS = 12_000;
export function privateAppOwner(ctx) {
    const desktop = ctx.userScope.desktopScope();
    const scope = ctx.userScope.currentScope() ?? desktop;
    if (ctx.userScope.availabilityState() !== 'ready' || scope?.source !== 'desktop' || scope.principalId !== desktop?.principalId) {
        throw new McpAppError(-32001, 'Private apps are available in the owner Desktop profile');
    }
    return String(scope.principalId);
}
export class PrivateAppStore {
    path;
    worker;
    idle;
    active = 0;
    constructor(path = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'private-apps', 'apps.v1.sqlite')) {
        this.path = path;
    }
    open() {
        if (this.worker)
            return this.worker;
        const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
        return this.worker = new SqliteWorkerClient(new URL('./sqlite-worker-runtime' + ext, import.meta.url), new URL('./private-app-endpoint' + ext, import.meta.url), { path: this.path });
    }
    async call(name, ...args) {
        clearTimeout(this.idle);
        this.active += 1;
        try {
            return await this.open().call(name, ...args);
        }
        catch (error) {
            const code = error instanceof SqliteWorkerError ? error.code : 'unavailable';
            if (code === 'not-found')
                throw new McpAppError(-32004, 'Private app is unavailable');
            if (code === 'quota' || code === 'app-limit')
                throw new McpAppError(-32005, 'Private app storage is full');
            if (code === 'revision-conflict' || code === 'kind-conflict')
                throw new McpAppError(-32009, 'Private app changed or its original kind differs');
            if (code === 'value-too-large' || code === 'invalid')
                throw new McpAppError(-32602, 'Invalid or oversized app data');
            if (code === 'busy')
                throw new McpAppError(-32029, 'Private app storage is busy');
            throw new McpAppError(-32000, 'Private app storage is unavailable');
        }
        finally {
            this.active -= 1;
            if (!this.active) {
                this.idle = setTimeout(() => void this.close().catch(() => { }), IDLE_MS);
                this.idle.unref();
            }
        }
    }
    describe(principal, app) {
        return this.call('describe', principal, app);
    }
    create(principal, definition) {
        return this.call('create', principal, newId(), definition);
    }
    revise(principal, app, definition, revision) {
        return this.call('revise', principal, app, definition, revision);
    }
    pin(principal, app, pinned) {
        return this.call('pin', principal, app, pinned);
    }
    pinned(principal) {
        return this.call('list-pinned', principal, noApp);
    }
    unpinned(principal) {
        return this.call('list-unpinned', principal, noApp);
    }
    tableRows(principal, app) {
        return this.call('table-rows', principal, app);
    }
    tableBatch(principal, app, revision, batch) {
        return this.call('table-batch', principal, app, revision, batch);
    }
    exportApp(principal, app, withData) {
        return this.call('export', principal, app, withData);
    }
    importApp(principal, bundle) {
        return this.call('import', principal, newId(), bundle);
    }
    exportSync(principal) {
        return this.call('sync-export', principal, noApp);
    }
    restoreSync(principal, records) {
        return this.call('sync-restore', principal, noApp, records);
    }
    storage(principal, app, operation, data) {
        return this.call('storage', principal, app, operation, data);
    }
    reviewFlashcard(principal, app, review) {
        return this.call('review-flashcard', principal, app, review);
    }
    mcpStorage(principal, app, operation, data) {
        return this.call('mcp-storage', principal, app, operation, data);
    }
    async close() {
        clearTimeout(this.idle);
        const worker = this.worker;
        this.worker = undefined;
        await worker?.close();
    }
}
