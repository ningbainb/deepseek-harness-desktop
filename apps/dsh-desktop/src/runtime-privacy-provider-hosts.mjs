const providerSnapshotUrl = new URL('http://dsh-shell.internal/privacy/provider-hosts')
const hostPattern = /^(?:[a-z0-9_][a-z0-9._-]{0,252}|\[[a-f0-9:]+\])$/iu

/** Resolve only registered model routes from the Runtime's live settings. */
export function activeModelProviderHosts(llm, settings) {
  if (!llm || typeof settings?.get !== 'function') return []
  const registered = new Set(llm.listProviders().map(row => row.id))
  const providers = llm.listConfigurableProviders().filter(row => registered.has(row.provider))
  if (providers.length === 0) return []
  const sections = new Map()
  const hosts = new Set()
  for (const provider of providers) {
    if (!sections.has(provider.settingsNs)) sections.set(provider.settingsNs, settings.get(provider.settingsNs))
    let profile = sections.get(provider.settingsNs)
    for (const key of provider.settingsPath) profile = profile && typeof profile === 'object' && Object.hasOwn(profile, key) ? profile[key] : undefined
    const candidate = profile?.baseURL ?? profile?.baseUrl
    const endpoint = typeof candidate === 'string' ? URL.parse(candidate) : undefined
    const host = endpoint?.hostname.replace(/\.$/u, '')
    if (host && hostPattern.test(host) && (endpoint.protocol === 'http:' || endpoint.protocol === 'https:')) hosts.add(host)
  }
  return [...hosts]
}

/** This exchange stays on the authenticated shell-to-Runtime pipe. */
export function desktopProviderSnapshotResponse(request, getProviderHosts) {
  if (new URL(request.url).origin !== providerSnapshotUrl.origin) return undefined
  if (request.method !== 'GET' || request.url !== providerSnapshotUrl.href) return new Response(null, { status: 404 })
  return Response.json(getProviderHosts(), { headers: { 'cache-control': 'no-store' } })
}

export function createDesktopProviderHostReader(getProvider) {
  let queued
  let tail = Promise.resolve([])
  return () => {
    const provider = getProvider()
    const status = provider?.status
    if (status?.state !== 'ready') return Promise.resolve([])
    if (queued?.provider === provider && queued.status === status) return queued.result
    const read = { provider, status }
    queued = read
    const isCurrent = () => getProvider() === provider && provider.status === status
    read.result = tail.then(async () => {
      if (queued === read) queued = undefined
      try {
        if (!isCurrent()) return []
        const response = await provider.fetch(new Request(providerSnapshotUrl, { signal: AbortSignal.timeout(1_000) }))
        if (!response.ok) {
          await response.body?.cancel()
          return []
        }
        const hosts = await response.json()
        if (!isCurrent() || !Array.isArray(hosts)) return []
        return hosts.filter(host => typeof host === 'string' && hostPattern.test(host))
      } catch {
        return []
      }
    })
    tail = read.result
    return read.result
  }
}
