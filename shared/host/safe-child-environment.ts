const systemKeys = new Set((
  'PATH HOME SHELL USER LOGNAME LANG TERM COLORTERM TMPDIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME '
  + 'SYSTEMROOT COMSPEC SYSTEMDRIVE WINDIR TEMP TMP PATHEXT USERPROFILE APPDATA LOCALAPPDATA PROGRAMFILES PROGRAMFILES(X86) '
  + 'PROGRAMW6432 COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 PSMODULEPATH NUMBER_OF_PROCESSORS OS '
  + 'PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 HOMEDRIVE HOMEPATH'
).split(' '))

function isUnauthenticatedProxy(value: string): boolean {
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

/** Minimal standalone child environment when the host has no privacy service. */
export function safeChildEnvironment(explicit: NodeJS.ProcessEnv = {}, parent = process.env): NodeJS.ProcessEnv {
  const ambient = Object.fromEntries(Object.entries(parent).filter(([key, value]) => {
    if (value === undefined) return false
    const upper = key.toUpperCase()
    const systemKey = process.platform === 'win32' ? upper : key
    return systemKeys.has(systemKey) || /^LC_[A-Z_]+$/u.test(systemKey)
      || upper === 'NO_PROXY' || (/^(?:HTTP|HTTPS|ALL)_PROXY$/u.test(upper) && isUnauthenticatedProxy(value))
  }))
  return { ...ambient, ...explicit }
}
