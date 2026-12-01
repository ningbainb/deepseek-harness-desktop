import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup as resolveDns } from 'node:dns/promises'
import { decisionForPrivacyHost, matchesPrivacyHost } from './runtime-privacy-egress-guard.mjs'

const hopHeaders = ['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer']
const CHALLENGE = 'Basic realm="DSH subprocess proxy"'
const CONNECT_TIMEOUT = 10_000
// This transport makes its own target decision before dialing either the
// pinned origin or the explicitly configured intermediary.
const requestHttp = http.request.bind(http)
const requestHttps = https.request.bind(https)
const specialAddresses = new net.BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) specialAddresses.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  specialAddresses.addSubnet(address, prefix, 'ipv6')
}
const globalIpv6 = new net.BlockList()
globalIpv6.addSubnet('2000::', 3, 'ipv6')
const bracketless = host => host.replace(/^\[|\]$/gu, '')

function endTunnel(socket, code) {
  const challenge = code === 407 ? `Proxy-Authenticate: ${CHALLENGE}\r\n` : ''
  if (!socket.destroyed) socket.end(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\n${challenge}Connection: close\r\nContent-Length: 0\r\n\r\n`)
}

function forwardHeaders(headers) {
  const result = { ...headers }
  const tokens = String(headers.connection ?? '').toLowerCase().split(',').map(token => token.trim())
  for (const name of [...hopHeaders, ...tokens]) delete result[name]
  return result
}

function publicAddress(address) {
  const family = net.isIP(address)
  if (family === 4) return !specialAddresses.check(address, 'ipv4')
  return family === 6 && globalIpv6.check(address, 'ipv6') && !specialAddresses.check(address, 'ipv6')
}

function withDeadline(operation) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Subprocess proxy connection timed out')), CONNECT_TIMEOUT)
    timer.unref()
  })
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer))
}

function connectUpstream(proxy, target, port, signal) {
  const endpoint = new URL(proxy)
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Unsupported subprocess upstream proxy')
  const authority = target.family === 6 ? `[${target.address}]:${port}` : `${target.address}:${port}`
  const headers = { host: authority }
  if (endpoint.username || endpoint.password) {
    const credentials = decodeURIComponent(endpoint.username) + ':' + decodeURIComponent(endpoint.password)
    headers['proxy-authorization'] = 'Basic ' + Buffer.from(credentials).toString('base64')
  }
  const request = endpoint.protocol === 'https:' ? requestHttps : requestHttp
  return new Promise((resolve, reject) => {
    const connection = request({
      hostname: bracketless(endpoint.hostname), port: endpoint.port || undefined, path: authority,
      method: 'CONNECT', headers, agent: false, signal,
    })
    connection.setTimeout(CONNECT_TIMEOUT, () => connection.destroy(new Error('Subprocess upstream proxy timed out')))
    connection.once('error', reject)
    connection.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error('Subprocess upstream proxy refused the tunnel'))
        return
      }
      socket.setTimeout(0)
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    connection.end()
  })
}

export function createSubprocessPrivacyProxy({
  getConfig, audit, getProviderHosts = () => [], proxyFor = () => undefined,
  lookup = hostname => resolveDns(hostname, { all: true }),
}) {
  let server, port, password, expectedAuthorization
  let transition = Promise.resolve()
  const sockets = new Map()
  const allowed = host => {
    const network = getConfig().network
    return network.subprocessProxyEnabled && matchesPrivacyHost(host, network.subprocessAllowedHosts)
      && !decisionForPrivacyHost(host, getConfig(), getProviderHosts()).blocked
  }
  const record = (host, permit, detailCode) => audit.record({
    layer: 'subprocess-proxy', source: 'subprocess-proxy', target: host,
    action: permit ? 'allowed' : 'blocked-by-egress', detailCode,
  })
  const authenticated = header => {
    const actual = typeof header === 'string' ? Buffer.from(header) : Buffer.alloc(0)
    return expectedAuthorization && actual.length === expectedAuthorization.length
      && timingSafeEqual(actual, expectedAuthorization)
  }
  const authorize = async (url, socket) => {
    const host = url.hostname.toLowerCase().replace(/\.$/u, '')
    if (!allowed(host)) {
      record(host, false, 'proxy-denied')
      return undefined
    }
    const literal = bracketless(host)
    const family = net.isIP(literal)
    const addresses = family ? [{ address: literal, family }] : await withDeadline(lookup(host))
    // The existing explicit loopback-literal rule is retained for local tools.
    // Hostnames, including a DNS name that resolves to loopback, receive no exception.
    const explicitLoopback = (literal.startsWith('127.') || literal === '::1') && family !== 0
      && getConfig().network.subprocessAllowedHosts.some(pattern => pattern.toLowerCase().replace(/\.$/u, '') === host)
    if (!addresses.length || !addresses.every(({ address, family }) =>
      net.isIP(address) === family && (publicAddress(address) || explicitLoopback && address === literal))
      || !allowed(host) || socket.destroyed) {
      record(host, false, 'proxy-address-denied')
      return undefined
    }
    sockets.set(socket, host)
    record(host, true, 'proxy-permitted')
    return addresses.find(address => address.family === 4) ?? addresses[0]
  }

  function pinnedLookup(target) {
    return (_hostname, options, done) => {
      if (options?.all) done(null, [target])
      else done(null, target.address, target.family)
    }
  }

  function makeServer() {
    const listener = http.createServer({ headersTimeout: CONNECT_TIMEOUT }, async (req, res) => {
      res.shouldKeepAlive = false
      if (!authenticated(req.headers['proxy-authorization'])) {
        res.writeHead(407, { 'proxy-authenticate': CHALLENGE, connection: 'close' }).end()
        return
      }
      const url = URL.parse(req.url)
      if (!url || url.protocol !== 'http:' || url.username || url.password || url.hash) {
        res.writeHead(400).end()
        return
      }
      const fail = () => {
        if (res.headersSent) res.destroy()
        else if (!res.destroyed) res.writeHead(502, { connection: 'close' }).end()
      }
      const lifetime = new AbortController()
      res.once('close', () => lifetime.abort())
      req.once('error', () => lifetime.abort())
      try {
        const target = await authorize(url, req.socket)
        if (!target) {
          if (!res.destroyed) res.writeHead(403, { connection: 'close' }).end()
          return
        }
        const route = proxyFor(url)
        const tunnel = route ? await connectUpstream(route, target, Number(url.port || 80), lifetime.signal) : undefined
        if (res.destroyed) { tunnel?.destroy(); return }
        const upstream = requestHttp(url, {
          method: req.method, headers: { ...forwardHeaders(req.headers), host: url.host },
          ...(tunnel ? { createConnection: () => tunnel } : { agent: false, lookup: pinnedLookup(target) }),
          signal: lifetime.signal,
        }, incoming => {
          res.writeHead(incoming.statusCode, { ...forwardHeaders(incoming.headers), connection: 'close' })
          incoming.on('error', () => res.destroy())
          incoming.pipe(res)
        })
        upstream.on('error', fail)
        req.pipe(upstream)
      } catch { fail() }
    })
    listener.on('connect', async (req, client, head) => {
      if (!authenticated(req.headers['proxy-authorization'])) return endTunnel(client, 407)
      if (!/^(?:\[[0-9a-f:]+\]|[a-z0-9.\-]+):\d{1,5}$/iu.test(req.url)) return endTunnel(client, 400)
      const destination = URL.parse('https://' + req.url)
      if (!destination) return endTunnel(client, 400)
      const portNumber = Number(req.url.slice(req.url.lastIndexOf(':') + 1))
      if (portNumber < 1 || portNumber > 65535) return endTunnel(client, 400)
      const lifetime = new AbortController()
      client.once('close', () => lifetime.abort())
      client.on('error', () => client.destroy())
      try {
        const target = await authorize(destination, client)
        if (!target) return endTunnel(client, 403)
        const route = proxyFor(destination)
        const upstream = route
          ? await connectUpstream(route, target, portNumber, lifetime.signal)
          : await new Promise((resolve, reject) => {
            const socket = net.connect({ host: target.address, family: target.family, port: portNumber, signal: lifetime.signal })
            socket.setTimeout(CONNECT_TIMEOUT, () => socket.destroy(new Error('Subprocess proxy connection timed out')))
            socket.once('error', reject)
            socket.once('connect', () => { socket.setTimeout(0); resolve(socket) })
          })
        if (client.destroyed) { upstream.destroy(); return }
        client.once('close', () => upstream.destroy())
        upstream.on('error', () => client.destroy())
        upstream.once('close', () => client.end())
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream).pipe(client)
      } catch { endTunnel(client, 502) }
    })
    listener.on('connection', socket => {
      sockets.set(socket, undefined)
      socket.once('close', () => sockets.delete(socket))
    })
    return listener
  }
  async function stop() {
    const listener = server
    server = port = undefined
    password = expectedAuthorization = undefined
    for (const socket of sockets.keys()) socket.destroy()
    if (listener?.listening) await new Promise(resolve => listener.close(resolve))
  }
  const serialize = op => {
    const result = transition.then(op)
    transition = result.catch(() => {})
    return result
  }
  return {
    refresh: () => serialize(async () => {
      if (!getConfig().network.subprocessProxyEnabled) return stop()
      for (const [socket, host] of sockets) if (host && !allowed(host)) socket.destroy()
      if (port) return
      password = randomBytes(32).toString('hex')
      expectedAuthorization = Buffer.from('Basic ' + Buffer.from('dsh:' + password).toString('base64'))
      const listener = makeServer()
      await new Promise((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(0, '127.0.0.1', () => { listener.off('error', reject); resolve() })
      })
      server = listener
      port = listener.address().port
      listener.unref()
    }),
    environment() {
      if (!getConfig().network.subprocessProxyEnabled) return {}
      if (!port) throw new Error('Subprocess privacy proxy is unavailable')
      const url = 'http://dsh:' + password + '@127.0.0.1:' + port
      const bypass = 'localhost,127.0.0.1,[::1],::1'
      return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url,
        ALL_PROXY: url, all_proxy: url, NO_PROXY: bypass, no_proxy: bypass, NODE_USE_ENV_PROXY: '1' }
    },
    close: () => serialize(stop),
  }
}

