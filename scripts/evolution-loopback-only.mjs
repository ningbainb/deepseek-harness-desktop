import { appendFileSync } from 'node:fs'
import { Socket } from 'node:net'

// Loaded only in the test Host. Unix sockets, Windows named pipes and loopback
// TCP remain available to the real SDK. Do not resolve any external hostname.
const audit = process.env.DSH_NETWORK_BENCH_AUDIT
if (!audit) throw new Error('Missing loopback guard audit path')
appendFileSync(audit, JSON.stringify({ type: 'loaded', pid: process.pid }) + '\n')
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const [destination, second] = Array.isArray(args[0]) ? args[0] : args
  let host
  if (destination !== null && typeof destination === 'object' && !destination.path) {
    host = destination.host ?? 'localhost'
  } else if (typeof destination === 'number' || typeof destination === 'string' && /^\d+$/u.test(destination)) {
    host = typeof second === 'string' ? second : 'localhost'
  }
  if (host !== undefined && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    appendFileSync(audit, JSON.stringify({ type: 'rejected', host: String(host) }) + '\n')
    throw new Error('The network benchmark allows only loopback destinations')
  }
  return connect.apply(this, args)
}
