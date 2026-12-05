export const DESKTOP_PROFILE_NAME = 'desktop'

/** @param {unknown} name */
export function isDesktopProfileName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(name)
}
