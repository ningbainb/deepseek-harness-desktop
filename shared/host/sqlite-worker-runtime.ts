import { isMainThread, parentPort } from 'node:worker_threads'

interface Endpoint {
  dispatch(operation: string, args: readonly unknown[]): unknown
  close(): unknown
}

interface Request {
  id: number
  channel: string
  endpoint: string
  options: unknown
  operation: string
  args: readonly unknown[]
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const endpoints = new Map<string, Endpoint>()
  let queue = Promise.resolve()

  port.on('message', (request: Request) => {
    queue = queue.then(async () => {
      try {
        let endpoint = endpoints.get(request.channel)
        if (request.operation === '$close') {
          await endpoint?.close()
          endpoints.delete(request.channel)
          port.postMessage({ id: request.id, ok: true })
          return
        }
        if (!endpoint) {
          // Only in-process, first-party package code chooses a compiled endpoint.
          const create = (await import(request.endpoint)).openSqliteEndpoint as (options: unknown) => Endpoint
          endpoint = create(request.options)
          endpoints.set(request.channel, endpoint)
        }
        const result = await endpoint.dispatch(request.operation, request.args)
        port.postMessage({ id: request.id, ok: true, result })
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        port.postMessage({ id: request.id, ok: false, code: typeof code === 'string' && /^[a-z0-9-]{1,48}$/i.test(code) ? code : undefined })
      }
    })
  })
}
