import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { TextDecoder } from 'node:util'
import { MAX_HTML_BYTES, publicWatchUrl } from './web-change-watch-content.ts'
import type { PublicWebWatchFetch } from './web-change-watch-rules.ts'

const nonPublic = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(address, bits, 'ipv4')
for (const [address, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(address, bits, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export function publicWatchAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !nonPublic.check(address, 'ipv4')
  return family === 6 && globalV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6')
}

type ResolveDns = (hostname: string) => Promise<readonly { address: string; family: number }[]>

export function createWebChangeTransport(
  resolveDns: ResolveDns = hostname => lookup(hostname, { all: true }),
  openRequest: typeof request = request,
): PublicWebWatchFetch {
  return {
    async fetch(source, signal) {
      const url = publicWatchUrl(source)
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      deadline.throwIfAborted()
      const addresses = await new Promise<Awaited<ReturnType<ResolveDns>>>((resolve, reject) => {
        const cancel = () => reject(deadline.reason)
        deadline.addEventListener('abort', cancel, { once: true })
        if (deadline.aborted) cancel()
        else void resolveDns(url.hostname).then(resolve, reject).finally(() => deadline.removeEventListener('abort', cancel))
      })
      const pinned = addresses[0]
      if (!pinned || addresses.length > 32 || addresses.some(entry => entry.family !== isIP(entry.address) || !publicWatchAddress(entry.address))) {
        throw new Error('The webpage did not resolve to a public address.')
      }
      deadline.throwIfAborted()
      const html = await new Promise<string>((resolve, reject) => {
        const pending = openRequest(url, {
          method: 'GET', agent: false, signal: deadline, family: pinned.family,
          rejectUnauthorized: true, maxHeaderSize: 16 * 1024,
          lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
          headers: { accept: 'text/html, application/xhtml+xml, text/plain', 'accept-encoding': 'identity' },
        }, response => {
          const contentType = response.headers['content-type'] ?? ''
          const type = contentType.split(';', 1)[0].trim().toLowerCase()
          const encoding = (response.headers['content-encoding'] ?? 'identity').toLowerCase()
          if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300
            || !['text/html', 'application/xhtml+xml', 'text/plain'].includes(type)
            || encoding !== 'identity' || Number(response.headers['content-length'] ?? 0) > MAX_HTML_BYTES) {
            reject(new Error('The public webpage returned an unsupported response.'))
            response.destroy()
            return
          }
          const chunks: Buffer[] = []
          let bytes = 0
          response.on('data', (chunk: Buffer) => {
            bytes += chunk.length
            if (bytes > MAX_HTML_BYTES) response.destroy(new Error('The webpage exceeds the watch size limit.'))
            else chunks.push(chunk)
          })
          response.once('end', () => {
            const charset = /(?:^|;)\s*charset\s*=\s*["']?([\w-]+)/iu.exec(contentType)?.[1]
            let decoder: TextDecoder
            try { decoder = new TextDecoder(charset ?? 'utf-8') } catch { decoder = new TextDecoder() }
            resolve(decoder.decode(Buffer.concat(chunks, bytes)))
          })
          response.once('error', reject)
          response.once('aborted', () => reject(new Error('The webpage response ended early.')))
        })
        pending.once('error', reject)
        pending.end()
      })
      return { html, url: url.href }
    },
  }
}

export function subscribeWebWatchTick(callback: () => void): () => void {
  let active = true
  const timer = setInterval(callback, 60_000)
  timer.unref()
  queueMicrotask(() => { if (active) callback() })
  return () => {
    active = false
    clearInterval(timer)
  }
}
