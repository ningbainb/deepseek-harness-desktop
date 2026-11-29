import { readFileSync, watchFile, unwatchFile } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { readPrivacyPolicy } from './runtime-privacy-policy.mjs'
import { createPrivacyAudit, mergePrivacyAudit, privacyNetworkStatus, providerHostsFromPatches } from './runtime-privacy-egress-guard.mjs'

export function watchDesktopNetworkPolicy(home, communityAvailable = false, onPolicyChange) {
  let config = readPrivacyPolicy(home, communityAvailable).config
  const policyFile = join(home, 'privacy-shield.json')
  const reloadPolicy = () => {
    config = readPrivacyPolicy(home, communityAvailable).config
    onPolicyChange?.()
  }
  const patchFiles = [join(home, 'cordis.patch.yml'), join(home, 'profiles', 'desktop', 'cordis.patch.yml')]
  let hosts = []
  const reloadHosts = () => {
    hosts = patchFiles.flatMap(path => {
      try { return providerHostsFromPatches(parse(readFileSync(path, 'utf8')) ?? []) } catch { return [] }
    })
  }
  reloadHosts()
  watchFile(policyFile, { persistent: false, interval: 1000 }, reloadPolicy)
  for (const path of patchFiles) watchFile(path, { persistent: false, interval: 1000 }, reloadHosts)
  return {
    getConfig: () => config, getProviderHosts: () => hosts, reloadPolicy,
    close() {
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
      if (path.endsWith('/config')) reloadPolicy?.()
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

