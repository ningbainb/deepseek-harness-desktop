import { parentPort, threadId } from 'node:worker_threads'

parentPort.on('message', request => {
  if (request.html !== 'wait') parentPort.postMessage({
    ok: true,
    result: { metadata: { format: 'html', headings: [], sheets: [] }, markdown: String(threadId) },
  })
})
