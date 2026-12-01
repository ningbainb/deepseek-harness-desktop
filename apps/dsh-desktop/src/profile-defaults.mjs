export const LEGACY_MINIMAL_DEFAULTS = 'minimal-v1'
const CURRENT_MINIMAL_DEFAULTS = 'minimal-v2'

export const MINIMAL_PET_OVERRIDES = '- id: pet\n  disabled: true\n- id: dafeiyu-pet\n  disabled: true\n'
const legacyStatsOverride = '- id: live-stats\n  disabled: true'

export function usesMinimalDesktopDefaults(marker) {
  return marker === LEGACY_MINIMAL_DEFAULTS || marker === CURRENT_MINIMAL_DEFAULTS
}

export function nextDesktopDefaults(marker, isNewInstallation) {
  if (marker === LEGACY_MINIMAL_DEFAULTS) return CURRENT_MINIMAL_DEFAULTS
  return marker ?? (isNewInstallation ? CURRENT_MINIMAL_DEFAULTS : 'legacy-preserved')
}

/** Other rows may be explicit opt-outs, even inside the managed section after an SDK save. */
export function retireLegacyMinimalStatsDefault(managedSection) {
  const footer = managedSection.replaceAll('\r\n', '\n').trimEnd()
  if (!footer.endsWith(`\n${MINIMAL_PET_OVERRIDES}${legacyStatsOverride}`)) return managedSection
  return managedSection.slice(0, managedSection.lastIndexOf('- id: live-stats'))
}
