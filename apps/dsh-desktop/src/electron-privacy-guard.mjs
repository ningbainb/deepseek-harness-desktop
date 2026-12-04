import { watchFile, unwatchFile } from 'node:fs'
import { privacyPolicyWatchPaths, readAppliedPrivacyPolicy, unverifiedPrivacyPolicy } from './runtime-privacy-policy.mjs'
import { createPrivacyAudit, decisionForPrivacyHost, mergePrivacyAudit, privacyNetworkStatus } from './runtime-privacy-egress-guard.mjs'

const POLICY_RETRY_MS = 1000

export async function watchDesktopNetworkPolicy(home, communityAvailable = false, onConsentChange) {
  const lifetime = new AbortController()
  let config = unverifiedPrivacyPolicy()
  let pending
  let dirty = false
  let ready = false
  let hasPolicyFile = false
  let lastAppliedBlockedHosts = config.network.blockedHosts
  let retryTimer
  const policyFiles = privacyPolicyWatchPaths(home)
  const publish = next => {
    const changed = config.communityTelemetry.enabled !== next.communityTelemetry.enabled
    config = next
    if (ready && changed) onConsentChange?.()
  }
  const retry = () => {
    if (!lifetime.signal.aborted) {
      if (config.communityTelemetry.enabled) publish({ ...config, communityTelemetry: { enabled: false } })
      retryTimer = setTimeout(reloadPolicy, POLICY_RETRY_MS)
      retryTimer.unref()
    }
    return false
  }
  const reloadPolicy = () => {
    if (lifetime.signal.aborted) return Promise.resolve(false)
    dirty = true
    clearTimeout(retryTimer)
    pending ??= (async () => {
      try {
        let verified = false
        while (dirty && !lifetime.signal.aborted) {
          dirty = false
          const next = await readAppliedPrivacyPolicy(home, communityAvailable, lifetime.signal)
          if (lifetime.signal.aborted) return false
          hasPolicyFile ||= !next.missing
          if (dirty) continue
          if (next.applicationRecoveryRequired) {
            const blockedHosts = [...new Set([...lastAppliedBlockedHosts, ...next.config.network.blockedHosts])]
            publish({ ...next.config, network: { ...next.config.network, blockedHosts } })
            verified = false
            continue
          }
          if (next.recovered || (next.missing && hasPolicyFile)) return retry()
          lastAppliedBlockedHosts = next.config.network.blockedHosts
          publish(next.config)
          verified = true
        }
        return verified && !lifetime.signal.aborted
      } catch {
        return retry()
      } finally {
        pending = undefined
      }
    })()
    return pending
  }
  for (const path of policyFiles) watchFile(path, { persistent: false, interval: POLICY_RETRY_MS }, reloadPolicy)
  await reloadPolicy()
  ready = true
  return {
    getConfig: () => config, reloadPolicy,
    close() {
      lifetime.abort()
      clearTimeout(retryTimer)
      for (const path of policyFiles) unwatchFile(path, reloadPolicy)
    },
  }
}

// Redirect into this session's memory-only protocol so even a configured network
// proxy cannot receive the original URL, headers or upload.
export function installElectronPrivacyGuard(sessions, { getConfig, getProviderHosts, reloadPolicy }) {
  const audit = createPrivacyAudit()
  const registered = new Set()
  const attach = session => {
    if (registered.has(session)) return
    session.protocol.handle('dsh-privacy', request => {
      const status = new URL(request.url).pathname === '/200' && request.method !== 'OPTIONS' ? 200 : 204
      return new Response(status === 200 ? '{}' : null, {
        status,
        headers: {
          'content-type': 'application/json', 'cache-control': 'no-store',
          'access-control-allow-origin': request.headers.get('origin') ?? '*',
          'access-control-allow-credentials': 'true',
          'access-control-allow-methods': request.headers.get('access-control-request-method') ?? 'GET, POST, OPTIONS',
          'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '*',
        },
      })
    })
    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, reply) => {
      const { hostname } = new URL(details.url)
      const finish = (providers = []) => {
        if (!registered.has(session)) return reply({ cancel: true })
        const status = privacyNetworkStatus({ getConfig, getProviderHosts: () => providers, audit }, 'electron-webrequest', hostname)
        return reply(status === undefined ? {} : { redirectURL: 'dsh-privacy://response/' + status })
      }
      const config = getConfig()
      if (getProviderHosts && config.network.strictOfflineMode && decisionForPrivacyHost(hostname, config).detailCode === 'offline-policy') {
        void Promise.resolve().then(getProviderHosts).then(finish, () => finish())
        return
      }
      finish()
    })
    registered.add(session)
  }
  for (const session of sessions) attach(session)
  return {
    attach,
    async mergeResponse(request, response) {
      const path = new URL(request.url).pathname
      if (!response.ok || !/^\/api\/dsh-privacy-shield\/(?:state|config|repair-application|clear-audit|reset-anonymous-id)$/u.test(path)) return response
      if (path.endsWith('/clear-audit')) audit.clear()
      if ((path.endsWith('/config') || path.endsWith('/repair-application')) && await reloadPolicy?.() === false) {
        await response.body?.cancel().catch(() => {})
        return Response.json({ error: 'policy-reload-pending' }, { status: 503, headers: { 'cache-control': 'no-store' } })
      }
      const state = await response.json()
      const headers = new Headers(response.headers)
      headers.delete('content-length')
      headers.set('cache-control', 'no-store')
      return Response.json(mergePrivacyAudit(state, audit.snapshot()), { status: response.status, headers })
    },
    close() {
      for (const session of registered) {
        session.webRequest.onBeforeRequest(null)
        session.protocol.unhandle('dsh-privacy')
      }
      registered.clear()
    },
  }
}

