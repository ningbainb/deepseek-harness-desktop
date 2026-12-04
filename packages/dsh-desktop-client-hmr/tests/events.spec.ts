import { expect, test, vi } from 'vitest'
import { createSseDecoder, HMR_STREAM_OPTIONS, parseFrame } from '../src/core/events.ts'
import { readEventStream } from '../src/core/sse-stream.ts'

test.each([null, [], {}, { type: 'rebuilt', id: '', rev: 'one' }, { type: 'rebuilt', id: 'one', rev: 1 },
  { type: 'graph', graph: [] }, { type: 'graph', graph: null }].map(value => [value]))('rejects malformed known frames: %j', value => {
  expect(parseFrame(value)).toEqual({ kind: 'invalid' })
})

test('ignores unknown frame types but passes graph validation to the public controller', () => {
  expect(parseFrame({ type: 'future', private: true })).toEqual({ kind: 'unknown' })
  expect(parseFrame({ type: 'rebuilt', id: 'package', rev: 'revision' })).toEqual({ kind: 'frame',
    frame: { type: 'rebuilt', id: 'package', rev: 'revision' } })
  expect(parseFrame({ type: 'graph', graph: { release: 'future format' } })).toEqual({ kind: 'frame',
    frame: { type: 'graph', graph: { release: 'future format' } } })
})

test('decodes split CRLF, comments, multiple data lines and named events', async () => {
  const received: Array<[string, string]> = []
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode('\uFEFF: connected\r'))
    controller.enqueue(encoder.encode('\ndata: {"type":\r\ndata: "future"}\r\n\r'))
    controller.enqueue(encoder.encode('\nevent: custom\rdata: named\r\rdata: final\n\n'))
    controller.close()
  } })
  await readEventStream(body, (data, type) => received.push([data, type]))
  expect(received).toEqual([['{"type":\n"future"}', 'message'], ['named', 'custom'], ['final', 'message']])
  expect(body.locked).toBe(false)
})

test('rejects unbounded SSE input and cancels a body that stays open', async () => {
  const cancel = vi.fn()
  const receive = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: ' + 'x'.repeat(1_048_576))) }, cancel,
  })
  await expect(readEventStream(body, receive, HMR_STREAM_OPTIONS)).rejects.toThrow(/limit/u)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(receive).not.toHaveBeenCalled()
  expect(body.locked).toBe(false)
})

test('keeps the HMR text decoder entry point and its default-event selection', () => {
  const receive = vi.fn()
  const decoder = createSseDecoder(receive)
  decoder.push('\uFEFFdata: default\n\nevent: other\ndata: ignored\n\n')
  expect(receive.mock.calls).toEqual([['default']])
})
