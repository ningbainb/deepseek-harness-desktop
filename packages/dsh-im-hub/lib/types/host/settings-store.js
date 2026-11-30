import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { SETTINGS_FILE, defaultSettings, normalizeSettings, } from "../core/settings.js";
import { ConversationQueue } from "./core/conversation-queue.js";
const settingsOperations = new ConversationQueue(Number.POSITIVE_INFINITY);
function withSettingsFile(home, operation) {
    const target = resolve(settingsFilePath(home));
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    return settingsOperations.enqueue(key, () => operation(target));
}
export function resolveDshHome(env = process.env) {
    const fromEnv = String(env.DSH_HOME ?? '').trim();
    return fromEnv === '' ? join(homedir(), '.dsh') : fromEnv;
}
export function settingsFilePath(home = resolveDshHome()) {
    return join(home, SETTINGS_FILE);
}
export async function readSettings(home = resolveDshHome()) {
    try {
        return await loadSettings(home);
    }
    catch {
        return defaultSettings();
    }
}
export function loadSettings(home) {
    return withSettingsFile(home, readStoredSettings);
}
async function readStoredSettings(target) {
    let raw;
    try {
        raw = await readFile(target, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return defaultSettings();
        throw error;
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        // A JSON parse error may include the connector secret next to the invalid byte.
        throw new Error('Invalid IM Hub settings file');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid IM Hub settings file');
    }
    return normalizeSettings(parsed).settings;
}
export async function writeSettingsAtomic(input, home = resolveDshHome(), platform = process.platform) {
    return withSettingsFile(home, (target) => writeStoredSettings(input, target, platform));
}
async function writeStoredSettings(input, target, platform) {
    const existing = await readStoredSettings(target);
    const normalized = normalizeSettings(input, existing);
    await mkdir(dirname(target), { recursive: true });
    const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tmpPath = `${target}.tmp-${suffix}`;
    const backupPath = `${target}.backup-${suffix}`;
    const content = `${JSON.stringify(normalized.settings, null, 2)}\n`;
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    let backedUp = false;
    try {
        try {
            await rename(target, backupPath);
            backedUp = true;
        }
        catch (error) {
            if (error?.code !== 'ENOENT' && platform !== 'win32')
                throw error;
        }
        await rename(tmpPath, target).catch(async (error) => {
            if (platform !== 'win32' || error?.code !== 'EEXIST')
                throw error;
            if (!backedUp) {
                await rename(target, backupPath);
                backedUp = true;
            }
            await rename(tmpPath, target);
        });
        if (backedUp)
            await rm(backupPath, { force: true });
    }
    catch (error) {
        await rm(tmpPath, { force: true }).catch(() => { });
        if (backedUp)
            await rename(backupPath, target).catch(() => { });
        throw error;
    }
    return normalized;
}
