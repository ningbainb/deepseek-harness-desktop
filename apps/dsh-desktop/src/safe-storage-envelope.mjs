import { runOrderedFileTransaction, writePrivateJson } from './atomic-write-adapter.mjs'

const VERSION = 1

/** Keep private store results after the callback has completed under the lock. */
export function runSafeStorageTransaction(path, perform) {
  return runOrderedFileTransaction(path, perform, { dirMode: 0o700, isCommitted: () => true })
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
