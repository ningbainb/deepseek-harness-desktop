export const UTILITY_FILE_TOOL = 'utility_kit';
export const UTILITY_DOWNLOAD_PATH = '/api/dsh-utility-file';
export const UTILITY_DOWNLOAD_HEADER = 'x-dsh-utility-file';
export const MAX_UTILITY_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_UTILITY_FILES = 40;
function plainFile(value) {
    if (!value || typeof value !== 'object')
        return false;
    const { attachmentId, name, bytes } = value;
    return typeof attachmentId === 'string' && /^sha256:[a-f0-9]{64}$/u.test(attachmentId)
        && typeof name === 'string' && name.length >= 1 && name.length <= 240 && name.isWellFormed()
        && !/[\\/:*?"<>|\u0000-\u001f\u007f]/u.test(name) && !/[. ]$/u.test(name)
        && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_UTILITY_FILE_BYTES;
}
export function readUtilityDelivery(value) {
    if (!value || typeof value !== 'object')
        return;
    const { version, proof, files } = value;
    if (version !== 1 || typeof proof !== 'string' || !/^[0-9a-f]{64}$/u.test(proof)
        || !Array.isArray(files) || files.length < 1 || files.length > MAX_UTILITY_FILES || !files.every(plainFile))
        return;
    return { version, proof, files };
}
