import { tracingChannel } from 'node:diagnostics_channel'
import { privateDesktopEnvKey } from './runtime-privacy-policy.mjs'

const systemKeys = new Set((
  'PATH HOME SHELL USER LOGNAME LANG LC_ALL LC_CTYPE TERM COLORTERM TMPDIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME '
  + 'SYSTEMROOT COMSPEC SYSTEMDRIVE WINDIR TEMP TMP PATHEXT USERPROFILE APPDATA LOCALAPPDATA PROGRAMFILES PROGRAMFILES(X86) '
  + 'PROGRAMW6432 COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 PSMODULEPATH NUMBER_OF_PROCESSORS OS '
  + 'PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 HOMEDRIVE HOMEPATH'
).split(' '))
const sensitive = /KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|^AWS_|^AZURE_|^GCP_|^OPENAI_|^ANTHROPIC_|^DEEPSEEK_|^PYPI_|^DOCKER_|^CLOUDFLARE_/iu
const mcpMarker = 'DSH_DESKTOP_PRIVACY_MCP_ENV'
function proxyHasCredentials(key, value) {
  if (!/^(?:HTTP|HTTPS|ALL)_PROXY$/iu.test(key) || !value) return false
  try { const url = new URL(value); return Boolean(url.username || url.password) }
  catch { return value.includes('@') }
}

function keyMatcher(glob) {
  return new RegExp('^' + [...glob].map(char => char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.*+?^\${}()|[\]\\]/gu, '\\$&')).join('') + '$', 'iu')
}

export function filterChildEnvironment(parent, config, explicit = {}, platform = process.platform) {
  const { envFirewallMode: mode, allowedEnvKeys, extraBlockedEnvPatterns } = config.environment
  const normalize = name => platform === 'win32' ? name.toUpperCase() : name
  const allow = new Set(allowedEnvKeys.map(normalize))
  const blocked = extraBlockedEnvPatterns.map(keyMatcher)
  const hidden = new Set()
  const env = Object.create(null)
  let preservedCoreCount = 0
  let whitelistedCount = 0
  const seen = new Map()
  const put = (key, value) => {
    const prior = seen.get(normalize(key))
    if (prior) delete env[prior]
    seen.set(normalize(key), key)
    if (value !== undefined) env[key] = value
  }
  for (const [key, value] of Object.entries(parent)) {
    const upper = key.toUpperCase()
    const core = systemKeys.has(platform === 'win32' ? upper : key) || /^LC_[A-Z_]+$/u.test(key)
    const whitelist = allow.has(normalize(key))
    // The SDK reserves the DSH namespace. Only explicit provider facts and
    // whitelisted non-private facts may enter a child, including in inherit.
    if (privateDesktopEnvKey.test(key) || (upper.startsWith('DSH_') && !whitelist)
      || (!core && !whitelist && mode !== 'inherit'
        && (mode === 'strict' || sensitive.test(key) || proxyHasCredentials(key, value) || blocked.some(rule => rule.test(key))))) {
      hidden.add(key)
    } else {
      put(key, value)
      if (core) preservedCoreCount++
      if (whitelist) whitelistedCount++
    }
  }
  // An MCP or ACP server may have explicitly configured credential templates.
  // Those credentials belong to that server, as distinct from ambient secrets.
  for (const [key, value] of Object.entries(explicit)) {
    if (!privateDesktopEnvKey.test(key)) {
      put(key, value)
      if (value !== undefined) hidden.delete(key)
    }
  }
  for (const key of ['DO_NOT_TRACK', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']) put(key, '1')
  return { env, preview: { mode, hiddenKeyNames: [...hidden].sort(), preservedCoreCount, whitelistedCount } }
}

// Mark only stdio transports. This hook runs for runtime-added MCP plugins as
// well as startup entries. No environment values are embedded in the marker.
export function installChildPrivacyBoundaries(ctx, policy, getProviderEnvironment = () => process.env) {
  function markStdio(config) {
    if (!config || (config.transport ?? 'stdio') !== 'stdio') return config
    const keys = Object.keys(config.env ?? {}).filter(key => key !== mcpMarker)
    return { ...config, env: { ...config.env, [mcpMarker]: JSON.stringify(keys) } }
  }
  ctx.on('loader/patch-context', (entry, next) => {
    const { name, config } = entry.options
    if (name === '@deepseek-ai/dsh-mcp-client' || name?.endsWith('/@deepseek-ai/dsh-mcp-client/lib/index.js')) entry.options.config = markStdio(config)
    return next()
  })
  // Manager-created clients and probes bypass Loader. Subscribe at provision
  // time, before the managing plugin reconciles its first stdio server list.
  const managed = new WeakSet()
  ctx.on('internal/service', (name, host) => {
    if (name !== 'mcpClientHost' || !host || managed.has(host)) return
    managed.add(host)
    for (const method of ['mount', 'probe']) {
      const original = host[method]
      if (typeof original !== 'function') continue
      Object.defineProperty(host, method, { configurable: true, writable: true, value(config, ...args) {
        return original.call(this, markStdio(config), ...args)
      } })
    }
  }, { global: true })
  ctx.inject(['subprocess'], scope => {
    const subprocess = scope.reflect._getImpl('subprocess').value
    const originals = new Map()
    for (const method of ['spawn', 'spawnTerminal']) {
      const original = subprocess[method]
      if (typeof original !== 'function') continue
      originals.set(method, Object.getOwnPropertyDescriptor(subprocess, method))
      subprocess[method] = function (spec) {
        const parent = getProviderEnvironment()
        const filtered = policy.childEnvironment(spec.env, parent)
        // The provider builds its own ambient base. Tombstones remove entries
        // from that base while preserving the provider's normal spawn protocol.
        const env = { ...Object.fromEntries(Object.keys(parent).map(key => [key, undefined])), ...filtered }
        return original.call(this, { ...spec, env })
      }
    }
    scope.effect(() => () => {
      for (const [method, descriptor] of originals) {
        if (descriptor) Object.defineProperty(subprocess, method, descriptor)
        else delete subprocess[method]
      }
    }, 'Desktop subprocess privacy')
  })

  // Node 24 publishes normalized envPairs immediately before the OS spawn.
  // The MCP SDK spawns directly and cannot be intercepted at ctx.subprocess.
  const start = tracingChannel('child_process.spawn').start
  const filterMcp = ({ options }) => {
    const pairs = options?.envPairs
    if (!Array.isArray(pairs)) return
    const marker = pairs.find(pair => pair.startsWith(mcpMarker + '='))
    if (marker === undefined) return
    const provided = Object.create(null)
    for (const pair of pairs) {
      const index = pair.indexOf('=')
      if (index > 0) provided[pair.slice(0, index)] = pair.slice(index + 1)
    }
    let explicitKeys = []
    try { const keys = JSON.parse(provided[mcpMarker]); if (Array.isArray(keys)) explicitKeys = keys } catch {}
    const explicit = Object.fromEntries(explicitKeys.filter(key => typeof key === 'string' && Object.hasOwn(provided, key)).map(key => [key, provided[key]]))
    // The SDK already scrubbed original credentials and applied its proxy.
    // Recover only those original variables the current policy allows.
    const env = policy.childEnvironment(explicit, { ...process.env, ...provided })
    options.envPairs = Object.entries(env).map(([k, v]) => k + '=' + v)
  }
  start.subscribe(filterMcp)
  ctx.effect(() => () => start.unsubscribe(filterMcp), 'Desktop MCP privacy')
}
