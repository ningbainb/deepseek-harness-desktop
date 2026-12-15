import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const provider = 'island-fixture'
const question = '选择鲸屿本地测试路线'
const answer = '已完成鲸屿本地测试回合。'

/** A loopback-only OpenAI-compatible provider. Never proxy prompts, log request bodies or approve actions. */
export async function startWhaleSessionFixture() {
  const first = 'island-check-' + randomUUID()
  const second = 'island-question-' + randomUUID()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const failure = Promise.withResolvers()
  let checking = false, requests = 0, closed = false
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    try {
      assert.ok(req.headers.authorization === 'Bearer offline-only', 'Expected the isolated island fixture key')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(body.model, provider)
      const meta = { id: randomUUID(), model: provider }
      const reply = text => writeFixtureCompletion(res, meta, { role: 'assistant', content: text }, 'stop')
      // Title-generation requests can include the same synthetic user text but do not carry tools.
      if (!body.tools?.length) return reply('整理花田观察手记')
      assert.ok(checking, 'The game must never dispatch a model request by itself')
      // The runtime may append contextual user entries after the actual prompt.
      const tagged = body.messages.findLast(message => message.role === 'user' &&
        [first, second].some(marker => JSON.stringify(message.content ?? '').includes(marker)))
      const user = JSON.stringify(tagged?.content ?? '')
      if (++requests === 1) {
        assert.ok(user.includes(first), 'Unexpected first fixture prompt')
        started.resolve()
        await release.promise
        if (!closed && !res.destroyed) reply(answer)
        return
      }
      assert.equal(requests, 2, 'No third model call or automatic answer is expected')
      assert.ok(user.includes(second), 'Unexpected second fixture prompt')
      const name = 'ask_user_question'
      assert.ok(body.tools.some(tool => tool.function?.name === name), 'Session must expose the native question tool')
      const args = { questions: [{ id: 'route', question, options: [{ label: '花田' }, { label: '海岸' }] }] }
      writeFixtureCompletion(res, meta, {
        role: 'assistant',
        tool_calls: [{ index: 0, id: 'island-route', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      }, 'tool_calls')
    } catch (error) {
      failure.resolve(error)
      if (!res.headersSent && !res.destroyed) res.writeHead(400).end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  async function check({ page, game, sessionId, report, capture }) {
    assert.ok(!checking && !closed, 'A fixture is bound to one isolated run')
    checking = true
    const signals = report.sessionSignals = { provider: 'loopback', transitions: [] }
    const watch = operation => Promise.race([operation, failure.promise.then(error => { throw error })])
    const send = async text => {
      const result = await rpc(page, 'session/prompt', {
        sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }],
      })
      assert.equal(result.accepted, true)
    }
    const state = async value => {
      await watch(Promise.all([
        page.locator('[data-island-workbench][data-state="' + value + '"]').waitFor(),
        game.locator('#link-dock[data-work-state="' + value + '"]').waitFor({ state: 'attached' }),
      ]))
      signals.transitions.push(value)
    }
    const timer = setTimeout(() => failure.resolve(new Error('Timed out waiting for the loopback session turn')), 45_000)
    try {
      await watch(rpc(page, 'session/selectModel', { sessionId, provider, model: provider }))
      await watch(Promise.all([send(first), started.promise, state('running')]))
      release.resolve()
      await state('completed')
      const letter = game.locator('#island-mail')
      assert.ok(await letter.isHidden())
      await watch(send(second))
      await state('waiting')
      await letter.waitFor({ state: 'visible' })
      await page.waitForTimeout(790) // Include the whole in-engine arrival in the screenshot.
      await capture('waiting-on-island')
      const dock = await game.locator('#link-dock').evaluate(node => node.outerHTML)
      for (const privateValue of [sessionId, first, second, question, answer]) {
        assert.ok(!dock.includes(privateValue), 'The sandboxed dock must not disclose session details')
      }
      await letter.click()
      const review = page.locator('[data-island-session="waiting"][data-current="true"]')
      await review.waitFor()
      await page.locator('[data-work-close]').click()
      await game.locator('#stage').press('r')
      await review.waitFor()
      await page.locator('[data-work-close]').click()
      assert.equal(requests, 2)
      signals.letterAndKeyboard = true
      await page.locator('[data-island-workbench]').click()
      await page.locator('[data-work-tab="sessions"]').click()
      await capture('waiting-at-station')
      await page.locator('[data-island-session="waiting"][data-current="true"]').click()
      const conversation = page.locator('[data-conversation-session="' + sessionId + '"]')
      await watch(conversation.locator('[data-question-key]').filter({ hasText: question }).waitFor())
      await page.locator('[data-dsh-whale-island]').waitFor({ state: 'hidden' })
      assert.equal(requests, 2)
      signals.openedExactSession = true
      signals.modelRequests = requests
      // The fixture owns this isolated turn. Cancel it without choosing either answer.
      const result = await watch(rpc(page, 'session/cancel', { sessionId }))
      assert.equal(result.accepted, true)
      signals.cancelledWithoutAnswer = true
    } finally {
      clearTimeout(timer)
      release.resolve()
    }
  }
  async function close() {
    if (closed) return
    closed = true
    release.resolve()
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    })
  }
  return { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', check, close }
}
