import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFixtureCompletion } from '../scripts/chat-completion-fixture.mjs'

const cases = [
  {
    delta: { role: 'assistant', content: 'line\n二' },
    encodedDelta: '{"role":"assistant","content":"line\\n二"}',
    finish: 'stop',
  },
  {
    delta: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '{"q":"abc"}' } }] },
    encodedDelta: '{"tool_calls":[{"index":0,"function":{"name":"lookup","arguments":"{\\"q\\":\\"abc\\"}"}}]}',
    finish: 'tool_calls',
  },
]

for (const { delta, encodedDelta, finish } of cases) {
  test(`fixture completion sends the two SSE events and terminator for ${finish}`, () => {
    const calls = []
    const response = {
      writeHead(status, headers) { calls.push(['head', status, headers]) },
      write(data) {
        calls.push(['write', data])
        return false
      },
      end(data) { calls.push(['end', data]) },
    }
    writeFixtureCompletion(response, { id: 'reply', model: 'example' }, delta, finish)
    const prefix = 'data: {"id":"reply","object":"chat.completion.chunk","created":0,"model":"example","choices":[{"index":0,"delta":'
    assert.deepEqual(calls, [
      ['head', 200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }],
      ['write', prefix + encodedDelta + ',"finish_reason":null}]}\n\n'],
      ['write', prefix + '{},"finish_reason":"' + finish + '"}]}\n\n'],
      ['end', 'data: [DONE]\n\n'],
    ])
  })
}
