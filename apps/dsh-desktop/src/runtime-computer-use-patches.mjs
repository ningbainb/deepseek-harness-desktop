const registry = '@deepseek-ai/dsh-computer-use'
const desktopProviders = new Set([
  '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
  '@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp',
])

// Only transform the final, preflighted profile. Never persist arbitration:
// disabling native CUA should restore the explicitly selected Desktop driver.
export function adaptComputerUseEntries(entries, report = message => process.stderr.write(message + '\n')) {
  const group = entries.find(row => row.id === 'cua-runtime' && row.name === '@deepseek-ai/dsh-cua/runtime-group')
  if (group?.group !== true || group.disabled === true || !Array.isArray(group.config)) return entries
  const shared = entries.find(row => row.id === 'desktop-computer-use' && row.name === registry)
  const duplicate = shared && shared.disabled !== true && group.config.find(row => row.id === 'cua-provider-registry' && row.name === registry)
  const preference = entries.find(row => row.id === 'ui-cua' && row.name === '@deepseek-ai/dsh-cua')
  const driver = entries.find(row => row.id === 'desktop-computer-provider' && desktopProviders.has(row.name))
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : undefined
  const native = platform && group.config.find(row => row.id === 'cua-' + platform
    && row.name === '@deepseek-ai/dsh-cua-' + platform && row.disabled !== true)
  const enabled = preference?.config?.enabled
  // Don't evaluate user expressions. Reserve the exclusive slot if a dynamic
  // preference could enable the native provider.
  const pause = driver && driver.disabled !== true && native && preference && preference.disabled !== true
    && (enabled === true || typeof enabled?.__jsExpr === 'string')
  if (pause) report('[computer-use] Native CUA has priority. The Desktop driver preference is retained until native CUA is off.')
  if (!pause && (!duplicate || duplicate.disabled === true)) return entries
  return entries.map(row => {
    if (pause && row === driver) return { ...row, disabled: true }
    // Both drivers inject the same exclusive computerUse service. Keep a
    // single stable registry while the SDK starts and stops its native group.
    if (row === group && duplicate && duplicate.disabled !== true) {
      return { ...row, config: row.config.map(child => child === duplicate ? { ...child, disabled: true } : child) }
    }
    return row
  })
}

// Group.update starts sibling changes concurrently. A driver retains its
// exclusive slot until its asynchronous native/MCP cleanup has finished.
// Intercept only the prepared root Include, after Desktop composition.
export function installComputerUseHandoff(ctx, rootUrl) {
  return ctx.on('loader/patch-context', (entry, next) => {
    const { name, config } = entry.options
    if (name !== 'cordis:include' || config?.path !== rootUrl || !entry.subgroup?.tree) return next()
    const rows = config.patches?.[0]?.insert
    if (!Array.isArray(rows) || !rows.some(row => row.id === 'cua-runtime' && row.name === '@deepseek-ai/dsh-cua/runtime-group')) return next()
    const driver = rows.find(row => row.id === 'desktop-computer-provider' && desktopProviders.has(row.name))
    if (!driver) return next()
    const outgoing = [...ctx.loader.entries()].find(row => {
      if (row.parent.tree !== entry.subgroup.tree || !row.fiber?.uid) return false
      const options = row.options
      if (driver.disabled === true) return options.id === driver.id && desktopProviders.has(options.name)
      return (options.id === 'cua-windows' || options.id === 'cua-macos') && options.name === '@deepseek-ai/dsh-' + options.id
    })
    if (!outgoing) return next()
    if (driver.disabled !== true) {
      // Let the SDK's own volatile preference retire all nested native rows.
      // Disposing one child directly can race the Group's next update.
      const ui = [...ctx.loader.entries()].find(row => row.parent.tree === entry.subgroup.tree
        && row.options.id === 'ui-cua' && row.options.name === '@deepseek-ai/dsh-cua')
      if (ui) {
        const previous = outgoing.fiber
        return ui.update({ ...ui.options, config: { ...ui.options.config, enabled: false } }, true)
          .then(() => previous.await()).then(() => next())
      }
    }
    // The Loader treats a disabled row's disposal as its own. Use replacement
    // options so neither the original group array nor the user file is edited.
    return outgoing.update({ ...outgoing.options, disabled: true }, true).then(() => next())
  })
}
