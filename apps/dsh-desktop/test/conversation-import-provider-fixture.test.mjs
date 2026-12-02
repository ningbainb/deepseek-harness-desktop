import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createImportProviderProbe, hasPromptPilotInstruction } from '../scripts/conversation-import-provider-fixture.mjs'

const text = 'Synthetic original conversation message'
async function withProbe(run, options) {
  const probe = createImportProviderProbe(() => 'confirm codex', [text], options)
  await new Promise((ready, reject) => { probe.server.once('error', reject); probe.server.listen(0, '127.0.0.1', ready) })
  try { await run(probe, 'http://127.0.0.1:' + probe.server.address().port) }
  finally { await new Promise(resolve => probe.server.close(resolve)) }
}

test('only read-only catalog and known balance/usage metadata get a provider-compatible response', () => withProbe(async (probe, origin) => {
  for (const path of ['/models', '/v1/models', '/user/balance', '/v1/usage', '/dashboard/billing/subscription',
    '/dashboard/billing/usage', '/v1/dashboard/billing/subscription', '/v1/dashboard/billing/usage']) {
    const response = await fetch(origin + path, { headers: { authorization: 'Bearer example-never-log' } })
    assert.equal(response.status, 200)
    const data = await response.json()
    if (path.endsWith('/models')) assert.equal(data.data[0].id, 'offline')
    else if (path === '/user/balance') assert.equal(data.balance_infos[0].currency, 'USD')
    else if (path === '/v1/usage') assert.equal(data.mode, 'unrestricted')
    else if (path.endsWith('/subscription')) assert.equal(data.object, 'billing_subscription')
    else assert.equal(data.total_usage, 0)
    assert.deepEqual(probe.records.at(-1), { phase: 'confirm codex', method: 'GET', path, containsSourceText: false })
  }
  probe.assertNoUnexpectedRequests()
}))

test('generation, embeddings, unknown requests, and source content fail without disclosing inputs', () => withProbe(async (probe, origin) => {
  for (const [path, options, containsSourceText] of [
    ['/v1/chat/completions', { method: 'POST', body: JSON.stringify({ text }) }, true],
    ['/v1/embeddings', { method: 'POST' }, false], ['/models', { method: 'POST' }, false],
    ['/private-test-path?token=never-log', { method: 'POST' }, false], ['/unknown-read', {}, false],
    ['/models?text=' + encodeURIComponent(text), {}, true], ['/user/balance', { headers: { 'x-fixture': text } }, true],
  ]) {
    assert.equal((await fetch(origin + path, options)).status, 403)
    assert.equal(probe.records.at(-1).containsSourceText, containsSourceText)
    assert.throws(() => probe.assertNoUnexpectedRequests())
  }
  assert.doesNotMatch(JSON.stringify(probe.records), /never-log|Synthetic original|private-test-path/u)
}))

test('optional classification emits only fixed labels and never allows a model request', () => withProbe(async (probe, origin) => {
  const body = { purpose: 'request-specific-never-log', messages: [
    { role: 'system', content: 'Generate a title for this conversation. Hidden instruction marker.' },
    { role: 'user', content: [{ type: 'text', text }] },
  ], tools: [{ name: 'private-tool-name' }], max_tokens: 1 }
  const response = await fetch(origin + '/chat/completions', { method: 'POST', body: JSON.stringify(body) })
  assert.equal(response.status, 403)
  assert.deepEqual(probe.records[0].classification, { shape: 'json', purpose: 'other', promptPilotInstruction: false, instructionHints: ['title'],
    roles: ['system', 'user'], sourceRoles: ['user'], verbatimSourceRoles: ['user'], tools: 'one', tokenCap: 'one', stream: false })
  assert.doesNotMatch(JSON.stringify(probe.records), /never-log|private-tool|Hidden instruction|Synthetic original/u)
  assert.throws(() => probe.assertNoUnexpectedRequests())
}, { classify: true }))

test('exact Prompt Pilot system instruction is recognized without echoing or trusting user content', async () => {
  const source = await readFile(new URL('../node_modules/@local/dsh-prompt-pilot/core.js', import.meta.url), 'utf8')
  const instruction = /const SYSTEM = `([\s\S]*?)`;/u.exec(source)?.[1]
  assert.ok(instruction, 'the pinned package must supply its fixed instruction')
  assert.equal(hasPromptPilotInstruction({ messages: [{ role: 'system', content: instruction }] }), true)
  assert.equal(hasPromptPilotInstruction({ messages: [{ role: 'user', content: instruction }] }), false)
  assert.equal(hasPromptPilotInstruction({ system: instruction + ' changed' }), false)
})
