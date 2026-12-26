import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'

const engineEntry = '@ningbainb/dsh-desktop-compat/workflow-ptc'
const ralphEntry = '@ningbainb/dsh-desktop-compat/tool-ralph'
const schema = { type: 'object', properties: { answer: { type: 'integer' } }, required: ['answer'], additionalProperties: false }

async function runWorkflow(t, output, stopReason = 'completed', structured = true) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const { default: Engine } = await import(engineEntry)
  let sent
  let disposed = 0
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'read-only' }) })
  ctx.provide('subagents', {
    getProvider: () => ({ capabilities: {}, inheritsParentContext: false }),
    startActivation: async request => {
      sent = request
      return { childId: 'test-child', result: Promise.resolve({ stopReason, output }), dispose: async () => { disposed++ } }
    },
  })
  // Drive the public host bindings of the published workflow engine. Only
  // the PTC child process and model output are replaced by this fixture.
  ctx.provide('ptcRuntime', {
    language: 'typescript', programFormat: 'function-body', sandboxMode: 'managed',
    resolve: input => input,
    async run(input) {
      assert.equal(input.sandboxPolicy.mode, 'read-only')
      const host = input.bindings[0].functions
      const child = await host.startChild({ prompt: 'Report the answer.', ...(structured ? { schema } : {}) })
      const value = await host.childResult(child)
      return { value: { stopReason: 'completed', agentsStarted: 1, value } }
    },
  })
  new Engine(ctx, { provider: 'spawn', maxConcurrentAgents: 1, maxTotalAgents: 2, maxItemsPerCall: 16, syncTimeoutMs: 1000 })
  // Access through Cordis just like the actual workflow tool. A direct
  // instance call misses the caller-scoped service proxy.
  const run = ctx.workflowEngine.start({ parent: { session: {} }, meta: { name: 'check', description: 'Check the result' }, script: 'return 1' })
  const result = await run.result
  assert.equal(result.stopReason, 'completed', result.error)
  assert.equal(disposed, 1)
  assert.equal(sent.delivery, 'caller')
  assert.equal(sent.provider, 'spawn')
  assert.ok(!Object.hasOwn(sent, 'outputSchema'))
  assert.equal(sent.signal.aborted, true)
  return { sent, result: result.value }
}

test('workflow child output uses the 0.4 final reply with the requested schema and the original sandbox', async t => {
  const { sent, result } = await runWorkflow(t, [{ type: 'text', text: '{"answer":42}' }])
  assert.equal(sent.prompt[0].text, 'Report the answer.')
  assert.ok(sent.prompt.at(-1).text.includes(JSON.stringify(schema)))
  assert.deepEqual(result.structured, { answer: 42 })
})

test('invalid, incomplete and interrupted replies cannot become a successful workflow report', async t => {
  for (const [text, reason] of [['{"answer":"wrong"}', 'completed'], ['{"answer":', 'completed'], ['{"answer":42}', 'error']]) {
    const { result } = await runWorkflow(t, [{ type: 'text', text }], reason)
    assert.equal(result.structured, undefined)
  }
})

test('plain workflow delegation keeps its original prompt and text output', async t => {
  const output = [{ type: 'text', text: 'plain answer' }]
  const { sent, result } = await runWorkflow(t, output, 'completed', false)
  assert.deepEqual(sent.prompt, [{ type: 'text', text: 'Report the answer.' }])
  assert.deepEqual(result.output, output)
  assert.equal(result.structured, undefined)
})

test('Ralph retains an explicit fresh-child route without granting capabilities to other plugins', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const { apply } = await import(ralphEntry)
  const provider = { capabilities: {}, inheritsParentContext: false }
  let tool, order
  const report = { status: 'complete', summary: 'Done', evidence: ['Verified'], nextSteps: [], blocker: '' }
  apply({
    systemPrompt: { section: row => { order = row.order }, getSectionOrder: name => name === 'TOOL_SUBAGENT' ? 2800 : undefined },
    tools: { register: item => { tool = item } },
    subagents: { getProvider: () => provider },
    workflowEngine: { start: request => {
      assert.equal(request.subagentProvider, 'spawn')
      assert.equal(request.maxTotalAgents, 1)
      return { id: 'run', dispose: async () => {}, result: Promise.resolve({
        agentsStarted: 1, stopReason: 'completed', value: { status: 'complete', roundsStarted: 1, report },
      }) }
    } },
  }, {})
  const exec = { agent: {}, signal: new AbortController().signal }
  const args = { objective: 'Check', maxRounds: 1 }
  const result = await tool.execute(args, exec)
  assert.deepEqual(result.result.report, report)
  assert.ok(Number.isFinite(order))
  assert.deepEqual(provider.capabilities, {})
  provider.inheritsParentContext = true
  await assert.rejects(tool.execute(args, exec), /fresh provider/)
})
