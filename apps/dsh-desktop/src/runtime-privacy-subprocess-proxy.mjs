import http from 'node:http'
import net from 'node:net'
import { matchesPrivacyHost } from './runtime-privacy-egress-guard.mjs'

const hopHeaders = ['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer']

function endTunnel(socket, code) {
  if (!socket.destroyed) socket.end(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function forwardHeaders(headers) {
  const result = { ...headers }
  const tokens = String(headers.connection ?? '').toLowerCase().split(',').map(token => token.trim())
  for (const name of [...hopHeaders, ...tokens]) delete result[name]
  return result
}

export function createSubprocessPrivacyProxy({ getConfig, audit }) {
  let server, port
  let transition = Promise.resolve()
  const sockets = new Map()
  const allowed = host => {
    const network = getConfig().network
    return network.subprocessProxyEnabled && matchesPrivacyHost(host, network.subprocessAllowedHosts)
  }
  const authorize = (url, socket) => {
    const host = url.hostname.toLowerCase().replace(/\.$/u, '')
    const permit = allowed(host)
    audit.record({ layer: 'subprocess-proxy', source: 'subprocess-proxy', target: host,
      action: permit ? 'allowed' : 'blocked-by-egress', detailCode: permit ? 'proxy-permitted' : 'proxy-denied' })
    if (permit) sockets.set(socket, host)
    return permit
  }
  function makeServer() {
    const listener = http.createServer((req, res) => {
      const url = URL.parse(req.url)
      if (!url || url.protocol !== 'http:' || url.username || url.password || url.hash) {
        res.writeHead(400).end()
        return
      }
      if (!authorize(url, req.socket)) {
        res.writeHead(403, { connection: 'close' }).end()
        return
      }
      const upstream = http.request(url, { method: req.method, headers: {
        ...forwardHeaders(req.headers), host: url.host,
      }, agent: false }, incoming => {
        res.writeHead(incoming.statusCode, forwardHeaders(incoming.headers))
        incoming.on('error', () => res.destroy())
        incoming.pipe(res)
      })
      res.on('close', () => upstream.destroy())
      req.on('error', () => upstream.destroy())
      upstream.on('error', () => {
        if (res.headersSent) res.destroy()
        else res.writeHead(502).end()
      })
      req.pipe(upstream)
    })
    listener.on('connect', (req, client, head) => {
      if (!/^(?:\[[0-9a-f:]+\]|[a-z0-9.\-]+):\d{1,5}$/iu.test(req.url)) return endTunnel(client, 400)
      const destination = URL.parse('http://' + req.url)
      if (!destination) return endTunnel(client, 400)
      const portNumber = Number(req.url.slice(req.url.lastIndexOf(':') + 1))
      if (portNumber < 1 || portNumber > 65535) return endTunnel(client, 400)
      if (!authorize(destination, client)) return endTunnel(client, 403)
      const upstream = net.connect({ host: destination.hostname.replace(/^\[|\]$/gu, ''), port: portNumber })
      let established = false
      client.on('error', () => upstream.destroy())
      client.on('close', () => upstream.destroy())
      upstream.on('error', () => established ? client.destroy() : endTunnel(client, 502))
      upstream.once('connect', () => {
        established = true
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream).pipe(client)
      })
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
      const url = 'http://127.0.0.1:' + port
      const bypass = 'localhost,127.0.0.1,[::1],::1'
      return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url,
        ALL_PROXY: url, all_proxy: url, NO_PROXY: bypass, no_proxy: bypass, NODE_USE_ENV_PROXY: '1' }
    },
    close: () => serialize(stop),
  }
}

