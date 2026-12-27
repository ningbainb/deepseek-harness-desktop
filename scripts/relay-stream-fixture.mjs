import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFixtureCompletion } from '../apps/dsh-desktop/scripts/chat-completion-fixture.mjs'
import { toolName } from './evolution-network-effect-fixture.mjs'

export const testKey = 'synthetic-loopback-only'
export const marker = id => '[relay-test:' + id + ']'
export const partial = 'Received a partial reply'
export const burst = Array.from({ length: 4096 }, (_, i) => 'word' + i + ' ')
const promptText = message => typeof message.content === 'string' ? message.content
  : message.content?.map(part => part.text ?? '').join('\n') ?? ''

const gatewayErrors = {
  'inband-gateway': '504 Gateway Timeout',
  'inband-bracket': '[502] Bad Gateway',
  'inband-html': '<title>524 A Timeout Occurred</title>',
  'inband-cn': '上游响应超时，状态码：504',
  'inband-eof': '500 Internal Server Error: unexpected EOF from upstream stream',
  'inband-wrapped': '500 upstream status code 504',
  'inband-read': '500 read response body failed: unexpected EOF',
  'inband-delay': '503 service unavailable, retry in 504 ms',
  'inband-bytes': 'worker returned 524 bytes',
}

/** Count requests only after reading the entire POST. Keep digests, never prompts or headers. */
export async function createRelayFixture(model) {
  const calls = []
  const errors = []
  const cases = new Map()
  const auxiliary = { catalog: 0, desktop: 0, titles: 0 }

  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/models') {
        auxiliary.catalog++
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: model, name: 'DeepSeek Flash' }] }))
        return
      }
      if (req.method === 'GET' && req.url.startsWith('/v1/desktop/')) {
        auxiliary.desktop++
        res.writeHead(404).end()
        return
      }
      assert.equal(req.method, 'POST')
      assert.equal(req.url, '/v1/chat/completions')
      assert.ok(req.headers.authorization === 'Bearer ' + testKey, 'Only the synthetic key may reach the fixture')
      const bytes = Buffer.concat(await Array.fromAsync(req))
      const body = JSON.parse(bytes.toString('utf8'))
      const info = { id: 'reply-' + (calls.length + 1), model }
      const finish = content => writeFixtureCompletion(res, info, { role: 'assistant', content }, 'stop',
        { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 })
      if (!body.tools?.length) {
        auxiliary.titles++
        return finish('Fixture title')
      }
      assert.equal(body.model, model)
      assert.equal(body.stream, true)
      const prompts = body.messages.filter(message => message.role === 'user').map(promptText)
      const id = prompts.findLast(text => text.includes('[relay-test:'))?.match(/\[relay-test:([\w-]+)\]/u)?.[1]
      const active = cases.get(id)
      assert.ok(active, 'Unrecognized test prompt')
      const attempt = {
        id, number: ++active.attempts, bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex'),
        firstTurn: prompts.some(text => text.includes(marker('seed-0'))),
        copies: prompts.filter(text => text.includes(marker(id))).length,
        toolResult: body.messages.some(message => message.tool_call_id === 'write-' + id),
      }
      calls.push(attempt)
      res.once('close', () => {
        attempt.closedEarly = !res.writableEnded
        active.closed.resolve()
      })
      const { kind } = active
      const sse = () => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.flushHeaders()
      }
      const frame = (delta, reason = null) => 'data: ' + JSON.stringify({
        ...info, object: 'chat.completion.chunk', created: 0, choices: [{ index: 0, delta, finish_reason: reason }],
      }) + '\n\n'
      const delta = content => frame({ role: 'assistant', content })
      const usage = output => 'data: ' + JSON.stringify({
        ...info, object: 'chat.completion.chunk', created: 0, choices: [],
        usage: { prompt_tokens: 20, completion_tokens: output, total_tokens: 20 + output },
      }) + '\n\n'
      const end = () => res.end(frame({}, 'stop') + 'data: [DONE]\n\n')
      const tool = { index: 0, id: 'write-' + id, type: 'function', function: { name: toolName, arguments: '{}' } }
      active.received.resolve()
      // If an unexpected replay occurs, terminate it promptly. The exact
      // count and final state checks must still fail, even after recovery.
      if (kind === 'after-write' && attempt.number === 2) {
        sse()
        res.write(delta(partial))
        await delay(200)
        return res.destroy()
      }
      if (kind === 'tool-replay' && attempt.number <= 2) {
        return writeFixtureCompletion(res, { ...info, id: 'replayed-' + id }, { role: 'assistant', tool_calls: [tool] }, 'tool_calls')
      }
      if (attempt.number > 1 || kind === 'normal') return finish('Completed ' + id)
      if (kind === 'cancel-backoff') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5' })
        return res.end(JSON.stringify({ error: { message: 'Wait before another request' } }))
      }
      if (/^http-\d{3}$/u.test(kind) || kind === 'http-wrapped') {
        const wrapped = kind === 'http-wrapped'
        res.writeHead(wrapped ? 500 : Number(kind.slice(5)), { 'content-type': 'application/json' })
        const message = wrapped ? 'upstream HTTP 502 Bad Gateway' : 'Synthetic response'
        return res.end(JSON.stringify({ error: { message } }))
      }
      if (kind === 'before-headers' || kind === 'cancel-pending') return
      if (kind === 'drop') return req.socket.destroy()
      if (kind === 'after-write') {
        assert.ok(body.tools.some(entry => entry.function?.name === toolName))
        return writeFixtureCompletion(res, info, { role: 'assistant', tool_calls: [tool] }, 'tool_calls')
      }
      sse()
      if (Object.hasOwn(gatewayErrors, kind)) {
        return res.end('data: ' + JSON.stringify({ error: { message: gatewayErrors[kind] } }) + '\n\n')
      }
      switch (kind) {
        case 'tool-no-id':
        case 'tool-mixed': {
          const broken = { ...tool, index: 1, id: '' }
          const calls = kind === 'tool-mixed' ? [tool, broken] : [broken]
          res.write(delta(partial))
          return res.end(frame({ tool_calls: calls }) + frame({}, 'tool_calls') + 'data: [DONE]\n\n')
        }
        case 'thought-text':
        case 'reason-stop':
          res.write(frame({ role: 'assistant', reasoning_content: 'Synthetic reasoning' }))
          if (kind === 'thought-text') res.write(delta('Completed ' + id))
          return end()
        case 'space-stop':
          res.write(delta(' \n '))
          return end()
        case 'cap-text':
        case 'cap-reasoning':
        case 'cap-tool':
        case 'cap-usage':
          if (kind === 'cap-text') res.write(delta(partial))
          if (kind === 'cap-reasoning') res.write(frame({ role: 'assistant', reasoning_content: 'Synthetic reasoning' }))
          if (kind === 'cap-tool') res.write(frame({ role: 'assistant', tool_calls: [tool] }))
          if (kind === 'cap-usage') res.write(usage(7))
          return res.end(frame({}, 'length') + 'data: [DONE]\n\n')
        case 'usage-only':
        case 'usage-zero':
        case 'usage-rate-limit': {
          res.write(usage(kind === 'usage-zero' ? 0 : 7))
          if (kind === 'usage-rate-limit') return res.end('data: {"error":{"message":"429 Rate limit reached."}}\n\n')
          return end()
        }
        case 'tool-missing':
        case 'tool-tail':
          if (kind === 'tool-tail') res.write(delta(partial))
          return res.end(frame({}, 'tool_calls') + 'data: [DONE]\n\n')
        case 'headers-only': return
        case 'empty': return end()
        case 'heartbeat':
          while (!res.destroyed) {
            res.write(': heartbeat\n\n')
            await delay(250)
          }
          return
        case 'reasoning':
          res.write(frame({ role: 'assistant', reasoning_content: 'Synthetic reasoning' }))
          return
        case 'tool-args':
          res.write(frame({ role: 'assistant', tool_calls: [tool] }))
          await delay(200)
          return res.destroy()
        case 'slow':
          for (let i = 0; i < 12 && !res.destroyed; i++) {
            res.write(delta('连续片段 ' + i + '\n'))
            await delay(active.interval)
          }
          if (!res.destroyed) end()
          return
        case 'burst':
        case 'burst-eof':
          for (let i = 0; i < burst.length && !res.destroyed; i++) {
            res.write(delta(burst[i]))
            if (i % 128 === 127) await delay(8)
          }
          if (res.destroyed) return
          return kind === 'burst-eof' ? res.end() : end()
        case 'same-id':
          res.write(delta('One user message'))
          await delay(350)
          return end()
        case 'segmented': {
          const bytes = Buffer.from(delta('分段传输'))
          const boundary = bytes.indexOf('分') + 1
          res.write(bytes.subarray(0, boundary))
          await delay(60)
          res.write(bytes.subarray(boundary))
          return end()
        }
      }
      res.write(delta(partial))
      if (kind === 'stall' || kind === 'cancel-stream') return
      if (kind === 'missing-done') {
        res.write(frame({}, 'stop'))
        return
      }
      await delay(200)
      if (kind === 'reset') return res.destroy()
      if (kind === 'eof') return res.end()
      if (kind === 'done-only') return res.end('data: [DONE]\n\n')
      if (kind === 'malformed') return res.end('data: {"broken":\n\n')
      throw new Error('Unrecognized fixture case')
    } catch (error) {
      errors.push(error.message.slice(0, 140))
      if (!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    calls, errors, auxiliary,
    prepare(id, kind, interval) {
      assert.ok(!cases.has(id))
      const active = { kind, interval, attempts: 0, received: Promise.withResolvers(), closed: Promise.withResolvers() }
      cases.set(id, active)
      return active
    },
    async close() {
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
    },
  }
}
