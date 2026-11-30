import { join } from 'node:path';
import { SETTINGS_FILE, defaultSettings, normalizeSettings, } from "../core/settings.js";
import { readPrivateSettingsOrDefault, resolveSettingsHome as resolveDshHome, updatePrivateSettings } from "./private-settings-file.js";
export { resolveDshHome };
export function settingsFilePath(home = resolveDshHome()) {
    return join(home, SETTINGS_FILE);
}
export async function readSettings(home = resolveDshHome()) {
    return readPrivateSettingsOrDefault(() => settingsFilePath(home), normalizeSettings, defaultSettings);
}
export async function writeSettingsAtomic(input, home = resolveDshHome(), platform = process.platform) {
    return updatePrivateSettings(settingsFilePath(home), platform, () => normalizeSettings(input));
}
