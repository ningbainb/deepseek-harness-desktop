import { isDeepStrictEqual } from 'node:util'
import http from 'node:http'
import { applyPrivacyLaunchEnvironment, resetAnonymousId, restorePrivacyPolicy, runPrivacyPolicyApply, storePrivacyPolicy } from './runtime-privacy-policy.mjs'
import { filterChildEnvironment } from './runtime-privacy-environment.mjs'
import { createPrivacyAudit, decisionForPrivacyHost, installNodePrivacyGuard, providerHostsFromPatches } from './runtime-privacy-egress-guard.mjs'
import { createSubprocessPrivacyProxy } from './runtime-privacy-subprocess-proxy.mjs'

export async function createDesktopPrivacyService(home, initial, communityTelemetryAvailable, launchBaseline, proxyFor) {
  let config = initial.config
  let recovered = initial.recovered
  let anonymousId
  let providerHosts = []
  let loader
  let reload
  const audit = createPrivacyAudit()
  const getConfig = () => config
  const proxy = createSubprocessPrivacyProxy({ getConfig, audit, proxyFor, getProviderHosts: () => providerHosts })
  await proxy.refresh()
  const disposeNode = installNodePrivacyGuard({ getConfig, audit, getProviderHosts: () => providerHosts, getAnonymousId: () => anonymousId })
  if (config.officialKernel.anonymousIdPolicy === 'per-launch') anonymousId = await resetAnonymousId(home)
  const record = (layer, action, target, detailCode) => audit.record({ layer, action, source: layer, target, detailCode })

  function officialChecks() {
    const entries = new Map()
    for (const entry of loader?.()?.entries() ?? []) {
      const opts = entry.options
      if (typeof opts?.id === 'string') entries.set(opts.id, entry)
    }
    const setting = (id, key, value) => {
      const entry = entries.get(id)
      return entry?.fiber?.state === 2 && entry.options.config?.[key] === value
    }
    return {
      productAnalyticsDisabled: setting('product-analytics', 'enabled', false),
      sessionTelemetryDisabled: setting('session-telemetry-otel', 'mode', 'DISABLED'),
      sessionLogUploadDisabled: setting('session-log-deepseek', 'enabled', false),
      pluginInventoryDisabled: setting('plugin-package-inventory-deepseek', 'enabled', false),
      devContextDisabled: entries.get('harness-dev-context')?.disabled === true,
      launchEnvGuardActive: process.env.DSH_TELEMETRY_DISABLED === '1' && process.env.DSH_TELEMETRY_MODE === 'DISABLED' && process.env.DO_NOT_TRACK === '1',
    }
  }
  function state() {
    return { effectivePolicy: structuredClone(config), officialChecks: officialChecks(),
      envFirewall: filterChildEnvironment(process.env, config).preview,
      recovered, communityTelemetryAvailable, ...audit.snapshot() }
  }
  function childEnvironment(explicit, parent = process.env) {
    const { env, preview } = filterChildEnvironment(parent, config, explicit)
    for (const key of preview.hiddenKeyNames) record('env-firewall', 'scrubbed', key, 'ambient-variable')
    const overlay = proxy.environment()
    if (Object.keys(overlay).length) {
      for (const key of Object.keys(env)) if (/^(?:https?|all|no)_proxy$/iu.test(key)) delete env[key]
    }
    return { ...env, ...overlay }
  }

  async function update(change) {
    const previous = config
    const next = await storePrivacyPolicy(home, change, communityTelemetryAvailable)
    recovered ||= next.recovered
    if (isDeepStrictEqual(config, next.config)) return
    config = next.config
    try {
      applyPrivacyLaunchEnvironment(process.env, config, launchBaseline)
      await proxy.refresh()
      if (!isDeepStrictEqual(previous.officialKernel, config.officialKernel)) await reload?.()
    } catch (error) {
      config = previous
      applyPrivacyLaunchEnvironment(process.env, previous, launchBaseline)
      const restored = await restorePrivacyPolicy(home, next, communityTelemetryAvailable)
      recovered ||= restored.recovered
      config = restored.config
      applyPrivacyLaunchEnvironment(process.env, config, launchBaseline)
      await proxy.refresh()
      await reload?.()
      throw error
    }
  }

  const api = {
    state, record, getConfig, childEnvironment,
    update(change) {
      return runPrivacyPolicyApply(home, () => update(change))
    },
    async resetAnonymousId() { anonymousId = await resetAnonymousId(home) },
    clearAudit: () => audit.clear(),
    async selfCheck() {
      const current = officialChecks()
      const probe = filterChildEnvironment({ PATH: 'system', PRIVACY_SELF_CHECK_TOKEN: 'fixture' }, config)
      const collector = 'dsh-otel-collector.deepseeksvc.com'
      const egress = decisionForPrivacyHost(collector, config, providerHosts).blocked && await new Promise(resolve => {
        // If the guard is missing, even a broken self-check cannot resolve a
        // name or connect to the network. Only the local synthetic reply passes.
        const request = http.get({ hostname: collector, agent: false, signal: AbortSignal.timeout(1000),
          lookup: (_host, _options, done) => done(new Error('Local self-check')) }, response => {
          response.resume()
          resolve(response.statusCode === 200 || response.statusCode === 204)
        })
        request.once('error', () => resolve(false))
      })
      const checks = [
        ['productAnalytics', current.productAnalyticsDisabled], ['sessionTelemetry', current.sessionTelemetryDisabled],
        ['sessionLog', current.sessionLogUploadDisabled], ['pluginInventory', current.pluginInventoryDisabled],
        ['envFirewall', config.environment.envFirewallMode !== 'inherit' && !('PRIVACY_SELF_CHECK_TOKEN' in probe.env) && probe.env.PATH === 'system'],
        ['egress', egress],
      ].map(([id, passed]) => ({ id, passed }))
      return { checks, passed: checks.every(check => check.passed) }
    },
  }
  return {
    api, getConfig,
    setProviderRows(rows) { providerHosts = providerHostsFromPatches(rows) },
    attach(getLoader, reloadPatches) { loader = getLoader; reload = reloadPatches },
    async close() { await disposeNode(); await proxy.close() },
  }
}
