import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SETTINGS_FILE, defaultSettings, normalizeSettings, } from "../core/settings.js";
import { resolveSettingsHome as resolveDshHome, updatePrivateSettings, withSettingsFile } from "./private-settings-file.js";
export { resolveDshHome };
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
    return withSettingsFile(settingsFilePath(home), readStoredSettings);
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
    return updatePrivateSettings(settingsFilePath(home), platform, async (target) => normalizeSettings(input, await readStoredSettings(target)));
}
