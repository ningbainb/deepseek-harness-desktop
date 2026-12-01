import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import type { RequestOptions, request } from 'node:https'
import { describe, expect, it, vi } from 'vitest'
import { MAX_HTML_BYTES } from '../src/web-change-watch-content.ts'
import { createWebChangeTransport } from '../src/web-change-watch-transport.ts'

const url = 'https://status.example.test/current'
const publicAddress = { address: '93.184.216.34', family: 4 }
const signal = () => new AbortController().signal

function syntheticResponse(statusCode: number, headers: Record<string, string>, chunks: Buffer[] = []) {
  const res = Object.assign(new EventEmitter(), {
    statusCode, headers, destroyed: false,
    destroy(error?: Error) {
      this.destroyed = true
      if (error) this.emit('error', error)
    },
  })
  const open = vi.fn((_url: URL, _options: RequestOptions, receive: (res: IncomingMessage) => void) =>
    Object.assign(new EventEmitter(), {
      end() {
        receive(res as unknown as IncomingMessage)
        for (const chunk of chunks) if (!res.destroyed) res.emit('data', chunk)
        if (!res.destroyed) res.emit('end')
      },
    }))
  const resolve = vi.fn(async () => [publicAddress])
  const transport = createWebChangeTransport(resolve, open as unknown as typeof request)
  return { res, open, resolve, transport }
}

describe('public HTTPS watch transport', () => {
  it('rejects any nonpublic DNS answer and stops before opening a connection', async () => {
    const { open, resolve, transport } = syntheticResponse(200, {})
    for (const address of ['10.0.0.2', '127.0.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fc00::1', '::ffff:127.0.0.1', '2001:db8::1']) {
      resolve.mockResolvedValueOnce([publicAddress, { address, family: address.includes(':') ? 6 : 4 }])
      await expect(transport.fetch(url, signal())).rejects.toThrow('public address')
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('pins the public address while preserving the authorized TLS hostname and sending no cookies', async () => {
    const { open, resolve, transport } = syntheticResponse(200, { 'content-type': 'text/html ; charset=windows-1252' }, [Buffer.from([0x63, 0x61, 0x66, 0xe9])])
    await expect(transport.fetch(url, signal())).resolves.toEqual({ html: 'café', url })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('status.example.test')
    const [endpoint, options] = open.mock.calls[0]!
    expect(endpoint.href).toBe(url)
    expect(options).toMatchObject({ method: 'GET', agent: false, rejectUnauthorized: true, family: 4 })
    expect(Object.keys(options.headers ?? {}).sort()).toEqual(['accept', 'accept-encoding'])
    const address = vi.fn()
    options.lookup?.('status.example.test', {}, address)
    expect(address).toHaveBeenCalledExactlyOnceWith(null, publicAddress.address, 4)
  })

  it('cancels a pending DNS lookup before opening an HTTPS request', async () => {
    const { open, resolve, transport } = syntheticResponse(200, {})
    let finish!: (addresses: Array<typeof publicAddress>) => void
    resolve.mockReturnValueOnce(new Promise(res => { finish = res }))
    const controller = new AbortController()
    const fetching = transport.fetch(url, controller.signal)
    controller.abort(new Error('watch removed'))
    await expect(fetching).rejects.toThrow('watch removed')
    finish([publicAddress])
    await Promise.resolve()
    expect(open).not.toHaveBeenCalled()
  })

  it('rejects redirects without DNS resolution or a second connection to the destination', async () => {
    const { open, resolve, res, transport } = syntheticResponse(302, { location: 'https://elsewhere.example.test/' })
    await expect(transport.fetch(url, signal())).rejects.toThrow('unsupported response')
    expect(open).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledExactlyOnceWith('status.example.test')
    expect(res.destroyed).toBe(true)
  })

  it('bounds responses both before and while reading a body', async () => {
    const declared = syntheticResponse(200, { 'content-type': 'text/html', 'content-length': String(MAX_HTML_BYTES + 1) })
    await expect(declared.transport.fetch(url, signal())).rejects.toThrow('unsupported response')
    expect(declared.res.destroyed).toBe(true)
    const streamed = syntheticResponse(200, { 'content-type': 'text/html' }, [Buffer.alloc(MAX_HTML_BYTES), Buffer.from('extra')])
    await expect(streamed.transport.fetch(url, signal())).rejects.toThrow('size limit')
    expect(streamed.res.destroyed).toBe(true)
  })
})
