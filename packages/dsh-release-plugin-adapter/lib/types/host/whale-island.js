import { randomUUID, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ASSET_PATH, RECORD_PATH, RECORD_LIMIT, RECORD_FORMAT, OUTFITS, isObject, parseRecord, newRecord, retainsProgress, sameRecord, } from "../core/island.js";
const files = new Map([
    ['game.html', 'text/plain; charset=utf-8'],
    ['studio.html', 'text/plain; charset=utf-8'],
]);
for (const id of OUTFITS) {
    files.set(id + '.glb', 'application/octet-stream');
    files.set(id + '.png', 'image/png');
}
for (let n = 0; n < 6; n++)
    files.set('guide-' + n + '.svg', 'image/svg+xml');
function unavailable(status) {
    return new Response(null, { status, headers: { 'cache-control': 'no-store' } });
}
function appRequest(req) {
    return req.headers.get('x-dsh-island') === '1' && req.headers.get('sec-fetch-site') !== 'cross-site';
}
export function makeIslandAssetRoute(root = new URL('./whale-island/', import.meta.url)) {
    return {
        path: ASSET_PATH, methods: ['GET'], requestBody: 'buffered',
        async fetch(request) {
            if (request.method !== 'GET')
                return unavailable(405);
            const file = new URL(request.url).searchParams.get('file') ?? '';
            const type = files.get(file);
            if (!type)
                return unavailable(404);
            const image = type.startsWith('image/');
            if (request.headers.get('sec-fetch-site') === 'cross-site' || (!image && !appRequest(request)))
                return unavailable(403);
            try {
                const bytes = await readFile(new URL(file, root), { signal: request.signal });
                // The host never executes a scene. Only the explicit, sandboxed client may render one.
                return new Response(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), { headers: {
                        'content-type': type, 'x-content-type-options': 'nosniff',
                        'content-security-policy': "default-src 'none'; sandbox",
                        'cache-control': image ? 'private, max-age=3600' : 'private, no-store',
                    } });
            }
            catch {
                return unavailable(503);
            }
        },
    };
}
function json(body, status = 200) {
    return Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
}
function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
async function atomicWrite(directory, file, content) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = join(directory, randomUUID() + '.tmp');
    const copying = typeof content !== 'string';
    // Copy the original bytes, including invalid UTF-8 or oversized files.
    // A full disk or failed rename must leave the current save untouched.
    if (copying)
        await copyFile(content.copyFrom, temp, constants.COPYFILE_EXCL);
    try {
        if (copying)
            await chmod(temp, 0o600);
        const handle = await open(temp, copying ? 'r+' : 'wx', 0o600);
        try {
            if (!copying)
                await handle.writeFile(content, 'utf8');
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        if (copying && (await readSave(content.copyFrom)).revision !== content.revision)
            return false;
        await rename(temp, join(directory, file));
        return true;
    }
    finally {
        await rm(temp, { force: true }).catch(() => { });
    }
}
async function readSave(file) {
    let bytes;
    try {
        const handle = await open(file, 'r');
        try {
            const stat = await handle.stat({ bigint: true });
            if (stat.size > RECORD_LIMIT) {
                const revision = digest(['oversized', stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'));
                return { record: null, revision };
            }
            bytes = await handle.readFile();
        }
        finally {
            await handle.close();
        }
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { record: newRecord(), revision: 'empty' };
        throw error;
    }
    let data;
    try {
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
    catch {
        data = undefined;
    }
    const record = isObject(data) && data.format === RECORD_FORMAT && data.version === 1 ? parseRecord(data.record) : null;
    return { record, revision: digest(bytes) };
}
/** One store per running DSH home. Serialize replacements and reject stale windows. */
export function makeIslandRecordRoute(directory = resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'state', 'whale-island')) {
    const name = 'save.v1.json';
    const backup = 'before-import.json';
    let queue = Promise.resolve();
    // Overlapping autosaves share an opaque ID until the last acknowledgement.
    // A write from another window or an import ends this short-lived chain.
    let batch;
    async function handle(request) {
        if (request.method !== 'GET' && request.method !== 'POST')
            return unavailable(405);
        if (!appRequest(request))
            return unavailable(403);
        const query = new URL(request.url).searchParams;
        const previous = query.has('previous');
        if (previous && request.method !== 'GET')
            return unavailable(405);
        if (previous && (query.size !== 1 || query.get('previous') !== '1'))
            return unavailable(400);
        const { record, revision } = await readSave(join(directory, previous ? backup : name));
        if (request.method === 'GET') {
            if (previous && revision === 'empty')
                return json({ error: 'missing' }, 404);
            return record ? json({ revision, record }) : json({ revision, error: 'invalid' }, 422);
        }
        if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json')
            return unavailable(415);
        const body = await request.text();
        if (Buffer.byteLength(body) > RECORD_LIMIT)
            return unavailable(413);
        let data;
        try {
            data = JSON.parse(body);
        }
        catch {
            return unavailable(400);
        }
        if (!isObject(data))
            return unavailable(400);
        const incoming = parseRecord(data.record);
        if (!incoming)
            return unavailable(400);
        const pending = data.replace !== true && typeof data.batch === 'string' && /^[\da-f-]{36}$/u.test(data.batch)
            && typeof data.revision === 'string' && typeof data.index === 'number' && Number.isSafeInteger(data.index) && data.index > 0
            ? { id: data.batch, base: data.revision, index: data.index } : undefined;
        const follows = batch && pending && batch.id === pending.id && batch.base === pending.base &&
            batch.revision === revision && batch.index < pending.index;
        if (revision !== data.revision && !follows)
            return json({ error: 'conflict' }, 409);
        // If the final update returned to the initial outfit, also invalidate any older in-flight request.
        if (revision !== 'empty' && record && sameRecord(record, incoming) && (!pending || pending.index === 1)) {
            return json({ revision, record });
        }
        if (data.replace === true) {
            if (revision !== 'empty' && !await atomicWrite(directory, backup, { copyFrom: join(directory, name), revision })) {
                return json({ error: 'conflict' }, 409);
            }
        }
        else if (!record || !retainsProgress(record, incoming))
            return json({ error: 'conflict' }, 409);
        // Restoring the same progress must not revive a stale window's revision.
        // The write ID stays in the v1 envelope, outside the portable game record.
        const next = JSON.stringify({ format: RECORD_FORMAT, version: 1, writeId: randomUUID(), record: incoming }) + '\n';
        await atomicWrite(directory, name, next);
        const nextRevision = digest(next);
        batch = pending && { ...pending, revision: nextRevision };
        return json({ revision: nextRevision, record: incoming });
    }
    return {
        path: RECORD_PATH, methods: ['GET', 'POST'], requestBody: 'buffered',
        drain: () => queue,
        fetch(request) {
            const result = queue.then(() => handle(request)).catch(() => unavailable(503));
            queue = result.then(() => { });
            return result;
        },
    };
}
