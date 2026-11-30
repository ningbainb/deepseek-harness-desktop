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
        return await withSettingsFile(settingsFilePath(home), async (target) => {
            const raw = await readFile(target, 'utf8');
            return normalizeSettings(JSON.parse(raw)).settings;
        });
    }
    catch {
        return defaultSettings();
    }
}
export async function writeSettingsAtomic(input, home = resolveDshHome(), platform = process.platform) {
    return updatePrivateSettings(settingsFilePath(home), platform, () => normalizeSettings(input));
}
