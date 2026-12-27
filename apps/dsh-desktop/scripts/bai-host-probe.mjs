import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { RELAY_BASE_URL, RELAY_CREDENTIAL_REF } from '@ningbainb/dsh-client-ui-web-ui-settings'

const sdkRequire = createRequire(import.meta.resolve('@ningbainb/dsh-client-ui-web-ui-settings'))
const { credentialRef } = await import(pathToFileURL(sdkRequire.resolve('@deepseek-ai/dsh-credentials')).href)
const proxyRequire = createRequire(import.meta.resolve('@deepseek-ai/dsh-http-proxy'))
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = proxyRequire('undici')

export const inject = ['webServer']

export async function apply(ctx, config) {
  assert.equal(await realpath(process.env.DSH_HOME), await realpath(config.expectedHome))
  let modelRequests = 0
  let inferenceRequests = 0
  let interruptionRequests = 0
  const attempts = { retry: [], quota: [], token: [] }
  const requestPaths = {}
  const inferenceCalls = []
  const logicalCalls = []
  ctx.on('llm/stream', function (options, next) {
    const runtime = this
    return (async function *() {
      const call = { purpose: options.purpose ?? 'conversation', model: options.model, maxTokens: options.maxTokens }
      if (options.maxTokens === undefined) {
        try {
          const resolved = await runtime.resolveModelInfo(options.provider, options.model, options.signal)
          call.maxTokens = resolved.defaultMaxTokens
        } catch {
          call.resolutionFailed = true
        }
      }
      logicalCalls.push(call)
      yield *next()
    })()
  })
  const previousDispatcher = getGlobalDispatcher()
  const dispatcher = new MockAgent()
  dispatcher.disableNetConnect()
  dispatcher.enableNetConnect(host => /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(host))
  dispatcher.get(new URL(RELAY_BASE_URL).origin).intercept({
    path: '/v1/models', method: 'GET', headers: { authorization: /^Bearer synthetic-bai-/u },
  }).reply(async () => {
    modelRequests++
    requestPaths['/v1/models'] = (requestPaths['/v1/models'] ?? 0) + 1
    const fixture = JSON.parse(await readFile(config.catalogPath, 'utf8'))
    return { statusCode: fixture.status ?? 200, data: JSON.stringify(fixture.body), responseOptions: { headers: { 'content-type': 'application/json' } } }
  }).persist()
  setGlobalDispatcher(dispatcher)
  ctx.effect(() => async () => {
    if (getGlobalDispatcher() === dispatcher) setGlobalDispatcher(previousDispatcher)
    await dispatcher.close()
  })
  const originalFetch = globalThis.fetch
  const guardedFetch = async (input, options) => {
    const target = new URL(input instanceof Request ? input.url : String(input))
    if (target.origin === new URL(RELAY_BASE_URL).origin) {
      requestPaths[target.pathname] = (requestPaths[target.pathname] ?? 0) + 1
      if (target.pathname === '/v1/models') {
        assert.equal(options?.method, 'GET')
        assert.equal(options?.redirect, 'error')
        assert.match(options?.headers?.authorization, /^Bearer synthetic-bai-/u)
        modelRequests++
        const fixture = JSON.parse(await readFile(config.catalogPath, 'utf8'))
        return new Response(JSON.stringify(fixture.body), { status: fixture.status ?? 200 })
      }
      if (['/v1/chat/completions', '/v1/responses'].includes(target.pathname)) {
        inferenceRequests++
        const body = typeof options?.body === 'string' ? JSON.parse(options.body) : {}
        inferenceCalls.push({ model: body.model, maxTokens: body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens })
        const lastUser = JSON.stringify(body.messages?.findLast(message => message.role === 'user')?.content ?? '')
        const scenario = /bai-verified-(retry|quota|token)-fixture/u.exec(lastUser)?.[1]
        if (scenario && body.tools?.length) {
          const trace = new Headers(options?.headers).get('x-client-request-id')
          attempts[scenario].push(trace)
          const rejection = (status, code, message) => Response.json({ error: {
            code, type: 'new_api_error', message: message + ' (request id: 20261227101812345678AbcDef)',
          } }, { status })
          if (scenario === 'quota') return rejection(403, 'insufficient_user_quota', 'Insufficient user quota')
          if (scenario === 'token') return rejection(500, 'insufficient_token_quota', 'Insufficient token quota')
          if (attempts.retry.length === 1) return rejection(429, 'rate_limit', 'Rate limited')
        }
        if (scenario || body.messages?.some(message => message.role === 'user'
          && JSON.stringify(message.content)?.includes('bai-interrupted-response-fixture'))) {
          const conversation = !!body.tools?.length
          if (conversation && !scenario) interruptionRequests++
          const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
            id: 'synthetic-stream', object: 'chat.completion.chunk', model: body.model, created: 0,
            choices: [{ index: 0, delta, finish_reason }],
          }) + '\n\n'
          // Close the first stream without a final choice. Only an explicit
          // retry should issue the second request and finish successfully.
          const interrupted = conversation && !scenario && interruptionRequests === 1
          const complete = scenario ? 'Recovered after rate limit' : 'Explicit retry completed'
          const output = interrupted
            ? frame({ role: 'assistant', content: 'Partial reply before disconnect' })
            : frame({ role: 'assistant', content: conversation ? complete : 'Fixture title' }) + frame({}, 'stop')
          return new Response(output + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
        }
      }
      return new Response(JSON.stringify({ error: { message: 'Invalid API key', type: 'invalid_api_key', code: 'invalid_api_key' } }),
        { status: 401, headers: { 'content-type': 'application/json' } })
    }
    return originalFetch(input, options)
  }
  globalThis.fetch = guardedFetch
  ctx.effect(() => () => { if (globalThis.fetch === guardedFetch) globalThis.fetch = originalFetch })
  ctx.inject(['credentials', 'agentDefaultModel'], probeCtx => {
    probeCtx.effect(() => probeCtx.webServer.register({ kind: 'prefix', path: '/api/isolated-bai',
      handler: async (request, response) => {
        if (request.url === '/api/isolated-bai/metrics') {
          response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ modelRequests, inferenceRequests, interruptionRequests, attempts, inferenceCalls, logicalCalls, requestPaths, default: probeCtx.agentDefaultModel.currentSelection() }))
          return
        }
        if (request.url === '/api/isolated-bai/revoke') {
          await probeCtx.credentials.unset(credentialRef(RELAY_CREDENTIAL_REF))
          response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: true }))
          return
        }
        response.writeHead(404)
        response.end()
      },
    }))
  })
}
