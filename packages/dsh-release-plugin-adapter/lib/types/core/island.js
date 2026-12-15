/** Small, serializable boundary shared by the desktop companion and the isolated scenes. */
export const ASSET_PATH = '/api/desktop-whale-island/asset';
export const RECORD_PATH = '/api/desktop-whale-island/record';
export const RECORD_FORMAT = 'dsh.whale-island.v1';
export const RECORD_LIMIT = 8192;
export const OUTFITS = ['maid', 'raincoat', 'hanfu', 'sailor', 'winter', 'pajamas', 'witch'];
export const UNLOCKS = {
    maid: 0, raincoat: 0, hanfu: 0, sailor: 40, winter: 90, pajamas: 150, witch: 260,
};
export function newRecord() {
    return { counts: [0, 0, 0, 0, 0, 0], score: 0, best: 0, combo: 0, hour: 0, eco: true, sound: false, outfit: 'maid' };
}
export const isOutfit = (value) => typeof value === 'string' && Object.hasOwn(UNLOCKS, value);
export const isCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
export const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
/** Never return the input object. Unknown fields must not reach storage or another scene. */
export function parseRecord(value) {
    if (!isObject(value))
        return null;
    const { counts, score, best, combo, hour, eco, sound, outfit } = value;
    if (!Array.isArray(counts) || counts.length !== 6 || !Array.from(counts).every(isCount)
        || !isCount(score) || !isCount(best) || !isCount(combo) || !isCount(hour) || hour > 2
        || typeof eco !== 'boolean' || typeof sound !== 'boolean' || !isOutfit(outfit) || score < UNLOCKS[outfit])
        return null;
    return { counts: [...counts], score, best, combo, hour, eco, sound, outfit };
}
export function parseBackup(value) {
    if (!isObject(value))
        return null;
    // An unwrapped record is the complete save from the original offline game.
    if ('format' in value || 'version' in value || 'record' in value) {
        return value.format === RECORD_FORMAT && value.version === 1 ? parseRecord(value.record) : null;
    }
    return parseRecord(value);
}
export function serializeBackup(record) {
    return JSON.stringify({ format: RECORD_FORMAT, version: 1, record }, null, 2);
}
export function retainsProgress(before, after) {
    return after.score >= before.score && after.best >= before.best && after.combo >= before.combo
        && before.counts.every((n, i) => after.counts[i] >= n);
}
export function sameRecord(a, b) {
    return a.score === b.score && a.best === b.best && a.combo === b.combo && a.hour === b.hour &&
        a.sound === b.sound && a.eco === b.eco && a.outfit === b.outfit && a.counts.every((n, i) => b.counts[i] === n);
}
/** Shared with terrain generation so the host and the game agree on the shoreline. */
export function islandCoast(x, z) {
    const a = Math.atan2(z, x);
    return 50 + Math.sin(a * 5 + .3) * 3 + Math.cos(a * 8 + 1) * 2.3 + Math.sin(a * 13) * 1.3 - Math.sqrt(x * x + z * z);
}
function within(value, min, max) {
    return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
export function parseIslandLocation(value) {
    if (!isObject(value))
        return null;
    const { x, z, yaw, tilt, zoom, facing } = value;
    if (!within(x, -60, 60) || !within(z, -60, 60) || !within(yaw, -Math.PI, Math.PI)
        || !within(tilt, .025, 1.05) || !within(zoom, 4.35, 10.6) || !within(facing, -Math.PI, Math.PI))
        return null;
    // Movement stops 2.85 units inland. Leave a small tolerance for the gradient correction.
    if (islandCoast(x, z) < 2.8)
        return null;
    return { x, z, yaw, tilt, zoom, facing };
}
