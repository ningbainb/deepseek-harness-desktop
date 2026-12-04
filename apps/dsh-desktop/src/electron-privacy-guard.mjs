import { readFileSync, watchFile, unwatchFile } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { defaultPrivacyPolicy, readAppliedPrivacyPolicy } from './runtime-privacy-policy.mjs'
import { createPrivacyAudit, mergePrivacyAudit, privacyNetworkStatus, providerHostsFromPatches } from './runtime-privacy-egress-guard.mjs'

const POLICY_RETRY_MS = 1000

export async function watchDesktopNetworkPolicy(home, communityAvailable = false, onConsentChange) {
  const lifetime = new AbortController()
  let config = defaultPrivacyPolicy(false)
  config.network.strictOfflineMode = true
  let pending
  let dirty = false
  let ready = false
  let hasPolicyFile = false
  let retryTimer
  const policyFile = join(home, 'privacy-shield.json')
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
        while (dirty && !lifetime.signal.aborted) {
          dirty = false
          const next = await readAppliedPrivacyPolicy(home, communityAvailable, lifetime.signal)
          if (lifetime.signal.aborted) return false
          if (next.recovered || (next.missing && hasPolicyFile)) return retry()
          hasPolicyFile ||= !next.missing
          publish(next.config)
        }
        return !lifetime.signal.aborted
      } catch {
        return retry()
      } finally {
        pending = undefined
      }
    })()
    return pending
  }
  const patchFiles = [join(home, 'cordis.patch.yml'), join(home, 'profiles', 'desktop', 'cordis.patch.yml')]
  let hosts = []
  const reloadHosts = () => {
    hosts = patchFiles.flatMap(path => {
      try { return providerHostsFromPatches(parse(readFileSync(path, 'utf8')) ?? []) } catch { return [] }
    })
  }
  reloadHosts()
  watchFile(policyFile, { persistent: false, interval: POLICY_RETRY_MS }, reloadPolicy)
  for (const path of patchFiles) watchFile(path, { persistent: false, interval: 1000 }, reloadHosts)
  await reloadPolicy()
  ready = true
  return {
    getConfig: () => config, getProviderHosts: () => hosts, reloadPolicy,
    close() {
      lifetime.abort()
      clearTimeout(retryTimer)
      unwatchFile(policyFile, reloadPolicy)
      for (const path of patchFiles) unwatchFile(path, reloadHosts)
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
      const url = new URL(details.url)
      const status = privacyNetworkStatus({ getConfig, getProviderHosts, audit }, 'electron-webrequest', url.hostname)
      if (status === undefined) return reply({})
      reply({ redirectURL: 'dsh-privacy://response/' + status })
    })
    registered.add(session)
  }
  for (const session of sessions) attach(session)
  return {
    attach,
    async mergeResponse(request, response) {
      const path = new URL(request.url).pathname
      if (!response.ok || !/^\/api\/dsh-privacy-shield\/(?:state|config|clear-audit|reset-anonymous-id)$/u.test(path)) return response
      if (path.endsWith('/clear-audit')) audit.clear()
      if (path.endsWith('/config') && await reloadPolicy?.() === false) {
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

