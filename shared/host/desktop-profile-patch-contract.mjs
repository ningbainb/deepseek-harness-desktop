import { createHash } from 'node:crypto'
import { isPlainRecord } from './plain-record.mjs'

// Persisted filenames shared by the Desktop publication owner and the Runtime guard.
export const PROFILE_PATCH_FILENAME = 'cordis.patch.yml'
export const HOME_PATCH_PUBLICATION_FILENAME = '.dsh-desktop-patch-publication.json'
export const SKIN_CENTER_ACTIVE_FILENAME = 'skin-center-active.json'

/** @param {unknown} name */
export function isDesktopProfileName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(name)
}

/** @param {string | Uint8Array | undefined} bytes */
export function profilePatchDigest(bytes) {
  return bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex')
}

/** @param {Buffer | undefined} bytes */
export function parseSkinCenterSelection(bytes) {
  try {
    const state = bytes === undefined ? {} : JSON.parse(bytes.toString('utf8'))
    return isPlainRecord(state) ? state : undefined
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/** @param {Record<string, unknown> | undefined} state */
export function isSkinCenterStockSelection(state) {
  return state?.active === null && state?.initialized === true
}
