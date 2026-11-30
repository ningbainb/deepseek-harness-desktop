import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { modelView } from './model-view.mjs'

assert.ok(global.gc, 'Run node --expose-gc')
const previous = process.argv[2]
const install = previous ? (await import(pathToFileURL(resolve(previous)))).installNingbaiuse : undefined
const native = { name: 'dsh_browser_snapshot', parameters: { type: 'object', properties: {} } }
const filler = Array.from({ length: 2000 }, (_, i) =>
  '[' + (i + 15) + '] button: Other field ' + i + ' {#' + 'x'.repeat(470) + i + '}').join('\n')
async function memory() {
  await setImmediate()
  global.gc()
  await setImmediate()
  global.gc()
  const { heapUsed, rss } = process.memoryUsage()
  return { heapUsed, rss }
}
async function result(page) {
  const wanted = '[14] button: Publish {#publish-' + page + '}'
  // Flatten 32 distinct source strings. Only the model-facing single row survives each call.
  const pageText = Buffer.from('URL: https://fixture.invalid/' + page + '\nTitle: Nominal form\n' + wanted + '\n' + filler).toString()
  const host = modelView([native], { goal: 'Click the button named Publish.', install })
  const { text: view } = await host.render(native, { content: [{ type: 'text', text: pageText }] }, {})
  if (previous) assert.equal(view, pageText, 'The original direct observer presented the entire native page')
  else assert.equal(view, wanted)
  return { view, chars: pageText.length }
}
for (let i = -5; i < 0; i++) await result(i)
const before = await memory()
const held = []
let inputChars = 0
for (let i = 0; i < 32; i++) {
  const { view, chars } = await result(i)
  held.push(view)
  inputChars += chars
}
const after = await memory()
const retainedHeap = after.heapUsed - before.heapUsed
console.log(JSON.stringify({ count: held.length, inputChars, outputChars: held.join('').length, before, after,
  retainedHeap, retainedRss: after.rss - before.rss }))
if (!previous) assert.ok(retainedHeap < inputChars / 4, 'A retained target row keeps the discarded native page text alive')
