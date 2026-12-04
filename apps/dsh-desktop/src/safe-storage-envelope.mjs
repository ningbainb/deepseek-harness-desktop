import { runOrderedFileTransaction, writePrivateJson } from './atomic-write-adapter.mjs'

const VERSION = 1

/** Return the committed result even if the SDK cannot remove its lock afterward. */
export async function runSafeStorageTransaction(path, perform) {
  let result
  let committed = false
  try {
    return await runOrderedFileTransaction(path, async lockedPath => {
      result = await perform(lockedPath)
      committed = true
      return result
    }, { dirMode: 0o700 })
  } catch (error) {
    if (!committed) throw error
    return result
  }
}

export function decryptSafeStorageEnvelope(safeStorage, content) {
  const envelope = JSON.parse(content)
  if (envelope?.version !== VERSION || typeof envelope.payload !== 'string' || !envelope.payload) {
    throw new Error('Unsupported credential envelope')
  }
  return safeStorage.decryptString(Buffer.from(envelope.payload, 'base64'))
}

export function writeSafeStorageEnvelope(path, safeStorage, plaintext) {
  let payload
  try {
    payload = safeStorage.encryptString(plaintext).toString('base64')
  } catch {
    throw new Error('Operating-system credential encryption failed')
  }
  return writePrivateJson(path, { version: VERSION, payload })
}
