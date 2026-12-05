import { join } from 'node:path'

export const MANAGED_DESKTOP_PROFILE_NAMES = Object.freeze({
  full: 'desktop',
  builtins: 'desktop-builtins',
  repair: 'desktop-repair',
})

export const DESKTOP_PROFILE_NAME = MANAGED_DESKTOP_PROFILE_NAMES.full

/** @param {string} home @param {string} [name] */
export function desktopProfileDirectory(home, name = DESKTOP_PROFILE_NAME) {
  return join(home, 'profiles', name)
}

/** @param {string} fingerprint */
export function desktopCandidateProfileName(fingerprint) {
  const suffix = fingerprint.slice(0, 16)
  if (!/^[a-f0-9]{16}$/u.test(suffix)) {
    throw new Error('candidate profile name is invalid')
  }
  return `desktop-candidate-${suffix}`
}

/** @param {unknown} name */
export function isDesktopProfileName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(name)
}
