import type { WebRoute } from '../host-sdk-adapter.ts'
import { writeJson } from '../json-response.ts'
import { isTrustedApiRequest, readJsonBody } from '../routes.ts'
import { HostRegistrationError, type DshHostRegistry } from './registry.ts'

export function hostCatalogRoute(registry: DshHostRegistry): WebRoute {
  return { kind: 'exact', path: '/api/remote/dsh-hosts', async handler(req, res) {
    res.setHeader('cache-control', 'no-store')
    if (!isTrustedApiRequest(req, [])) return writeJson(res, 403, { code: 'forbidden' })
    try {
      if (req.method === 'GET') return writeJson(res, 200, registry.list())
      if (req.method !== 'POST') return writeJson(res, 405, { code: 'method' })
      if (!/^application\/json\b/iu.test(String(req.headers['content-type']))) return writeJson(res, 415, { code: 'invalid' })
      const body = await readJsonBody(req)
      if (body?.action === 'register') return writeJson(res, 200, registry.register(body.name, body.endpoint))
      if (body?.action === 'remove') return writeJson(res, 200, registry.remove(body.id))
      if (body?.action === 'select') { registry.connect(body.id); return writeJson(res, 200, registry.list()) }
      return writeJson(res, 400, { code: 'invalid' })
    } catch (error) {
      if (error instanceof HostRegistrationError) return writeJson(res, error.code === 'missing' ? 404 : error.code === 'invalid' ? 400 : 409, { code: error.code })
      return writeJson(res, 500, { code: 'unavailable' })
    }
  } }
}
