export function writeFixtureCompletion(response, { id, model }, delta, finishReason, usage) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [part, reason] of [[delta, null], [{}, finishReason]]) {
    const chunk = {
      id, object: 'chat.completion.chunk', created: 0, model,
      choices: [{ index: 0, delta: part, finish_reason: reason }],
    }
    response.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  if (usage) {
    response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model, choices: [], usage })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}
