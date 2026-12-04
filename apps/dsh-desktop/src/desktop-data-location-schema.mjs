import { isAbsolute, relative } from 'node:path'

export const DESKTOP_DATA_LOCATION_FILE = 'desktop-data-location.json'
export const DESKTOP_DATA_LOCATION_OWNER = 'deepseek-harness-community-desktop'

export function isHomePathString(path) {
  return typeof path === 'string' && path !== '' && !path.includes('\0')
}

function readLocationDocument(contents) {
  try { return JSON.parse(contents) } catch { return undefined }
}

function readLocationEnvelope(contents) {
  const saved = readLocationDocument(contents)
  return saved?.owner === DESKTOP_DATA_LOCATION_OWNER && isHomePathString(saved.home) ? saved : undefined
}

export function isMalformedDesktopDataLocation(contents) {
  return readLocationDocument(contents) === undefined
}

export function parseDesktopDataLocation(contents) {
  const saved = readLocationEnvelope(contents)
  if (saved?.schemaVersion !== 1) {
    throw Error('Invalid persisted Desktop data location metadata')
  }
  return saved
}
/** A migration can own the saved location even when its schema cannot boot. */
export function isDesktopMigrationLocation(contents, target, transactionId) {
  const saved = readLocationEnvelope(contents)
  return Boolean(saved && isAbsolute(saved.home) && relative(saved.home, target) === '' && saved.migration?.id === transactionId)
}
