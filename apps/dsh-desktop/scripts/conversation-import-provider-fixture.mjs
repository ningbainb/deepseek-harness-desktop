import assert from 'node:assert/strict'
import { createServer } from 'node:http'

const catalog = { object: 'list', data: [{ id: 'offline', object: 'model', owned_by: 'isolated-fixture' }] }
const balance = { is_available: true, balance_infos: [{ currency: 'USD', total_balance: '1.00', granted_balance: '1.00', topped_up_balance: '0.00' }] }
const subscription = { object: 'billing_subscription', hard_limit_usd: 1, soft_limit_usd: 1 }
const billingUsage = { object: 'list', total_usage: 0, data: [] }
// These are the metadata routes recognized by the model catalog and live-stats balance service.
const metadata = new Map([
  ['/models', catalog], ['/v1/models', catalog], ['/user/balance', balance],
  ['/v1/usage', { mode: 'unrestricted', isValid: true, unit: 'USD', balance: 1 }],
  ['/dashboard/billing/subscription', subscription], ['/v1/dashboard/billing/subscription', subscription],
  ['/dashboard/billing/usage', billingUsage], ['/v1/dashboard/billing/usage', billingUsage],
])
const safeNames = new Set([...metadata.keys(), ...['/chat/completions', '/completions', '/embeddings', '/responses', '/messages']
  .flatMap(path => [path, '/v1' + path])])

/** Records metadata only. Neither body bytes, header values, nor unrecognized URL text leave the handler. */
export function createImportProviderProbe(getPhase, texts) {
  const records = [], denied = []
  const needles = texts.flatMap(text => [text, encodeURIComponent(text), encodeURIComponent(text).replace(/%20/gu, '+')])
  const overlap = Math.max(...needles.map(text => text.length))
  const matches = value => needles.some(text => value.includes(text))
  const server = createServer(async (request, response) => {
    const phase = getPhase()
    const target = new URL(request.url, 'http://127.0.0.1')
    const path = target.pathname
    let containsSourceText = matches(request.url) || [...target.searchParams].some(([key, value]) => matches(key) || matches(value))
      || request.rawHeaders.some(header => matches(header))
    let carry = '', bytes = 0, complete = false
    try {
      for await (const chunk of request) {
        bytes += chunk.length
        const part = carry + chunk.toString('utf8')
        containsSourceText ||= matches(part)
        carry = part.slice(-overlap)
      }
      complete = true
    } catch {
      // An interrupted upload is rejected even when it used an allowed path.
    } finally {
      const record = { phase, method: request.method, path: safeNames.has(path) ? path : '<unrecognized path>', containsSourceText }
      records.push(record)
      const allowed = complete && request.method === 'GET' && metadata.has(path) && bytes === 0 && !containsSourceText
      if (!allowed) denied.push(record)
      response.writeHead(allowed ? 200 : 403, { 'content-type': 'application/json' })
        .end(JSON.stringify(allowed ? metadata.get(path) : { error: 'unexpected request to isolated import fixture' }))
    }
  })
  return { server, records, assertNoUnexpectedRequests() {
    assert.deepEqual(denied, [], 'Import sent a request outside the read-only metadata allowlist, or sent source text')
  } }
}
