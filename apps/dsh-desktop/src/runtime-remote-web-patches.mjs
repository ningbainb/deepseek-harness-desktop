import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { canonicalDesktopPackage } from './desktop-package-identity.mjs'
import { DESKTOP_PROFILE_NAME } from './desktop-profile-identity.mjs'

export { composeEntries }

const rowId = 'web-ui-remote-web-ui'
const wrapper = '@linxin666/dsh-web-all/remote-web-ui'
const family = '@ningbainb/dsh-remote-web-ui'

/** Keep the original profile row, enable switch and options. The SDK discovers
 * the native browser half only for a Loader entry that names the family package. */
export function adaptDesktopRemoteWebPatches(patches, profile) {
  if (profile !== DESKTOP_PROFILE_NAME) return patches
  const flat = entries => entries.flatMap(row => row.group && Array.isArray(row.config) ? [row, ...flat(row.config)] : [row])
  const entries = flat(composeEntries(patches, () => {}))
  const remote = entries.find(row => row.id === rowId)
  if (remote?.name !== wrapper || canonicalDesktopPackage(remote.config?.plugin) !== family || entries.some(row => row.name === family)) return patches
  const adapt = row => {
    const next = row.id === rowId && row.name === wrapper ? { ...row, name: family } : row
    if (Array.isArray(row.insert)) return { ...next, insert: row.insert.map(adapt) }
    if (row.group && Array.isArray(row.config)) return { ...next, config: row.config.map(adapt) }
    return next
  }
  return patches.map(adapt)
}
