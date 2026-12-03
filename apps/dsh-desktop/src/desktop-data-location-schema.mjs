export const DESKTOP_DATA_LOCATION_FILE = 'desktop-data-location.json'
export const DESKTOP_DATA_LOCATION_OWNER = 'deepseek-harness-community-desktop'

export function isHomePathString(path) {
  return typeof path === 'string' && path !== '' && !path.includes('\0')
}

export function parseDesktopDataLocation(contents) {
  let saved
  try { saved = JSON.parse(contents) } catch { /* Report invalid metadata consistently. */ }
  if (saved?.schemaVersion !== 1 || saved.owner !== DESKTOP_DATA_LOCATION_OWNER || !isHomePathString(saved.home)) {
    throw Error('Invalid persisted Desktop data location metadata')
  }
  return saved
}
