export const UTILITY_FILE_TOOL = 'utility_kit'
export const UTILITY_DOWNLOAD_PATH = '/api/dsh-utility-file'
export const UTILITY_DOWNLOAD_HEADER = 'x-dsh-utility-file'
export const MAX_UTILITY_FILE_BYTES = 40 * 1024 * 1024
export const MAX_UTILITY_FILES = 40

export interface UtilityFile {
  attachmentId: string
  name: string
  bytes: number
}

export interface UtilityDelivery {
  version: 1
  proof: string
  files: UtilityFile[]
}

function plainFile(value: unknown): value is UtilityFile {
  if (!value || typeof value !== 'object') return false
  const { attachmentId, name, bytes } = value as UtilityFile
  return typeof attachmentId === 'string' && /^sha256:[a-f0-9]{64}$/u.test(attachmentId)
    && typeof name === 'string' && name.length >= 1 && name.length <= 240 && name.isWellFormed()
    && !/[\\/:*?"<>|\u0000-\u001f\u007f]/u.test(name) && !/[. ]$/u.test(name)
    && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_UTILITY_FILE_BYTES
}

export function readUtilityDelivery(value: unknown): UtilityDelivery | undefined {
  if (!value || typeof value !== 'object') return
  const { version, proof, files } = value as UtilityDelivery
  if (version !== 1 || typeof proof !== 'string' || !/^[0-9a-f]{64}$/u.test(proof)
    || !Array.isArray(files) || files.length < 1 || files.length > MAX_UTILITY_FILES || !files.every(plainFile)) return
  return { version, proof, files }
}
