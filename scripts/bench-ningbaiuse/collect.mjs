import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { projectObservation } from '../../packages/dsh-desktop-compat/src/ningbaiuse-observation.ts'
import { modelView } from './model-view.mjs'

assert.ok(process.argv[2], 'Pass the directory containing the WinForms captures')
const directory = resolve(process.argv[2])
const load = async name => JSON.parse(await readFile(resolve(directory, name), 'utf8'))
const app = createRequire(new URL('../../apps/dsh-desktop/package.json', import.meta.url))
const browserPlugin = await import(pathToFileURL(app.resolve('dsh-builtin-browser/tool-browser')))
const registered = new Map()
const ctx = { effect() {}, systemPrompt: { section() {} }, tools: { register(tool) { registered.set(tool.name, tool) } } }
browserPlugin.apply(ctx)
const browser = registered.get('dsh_browser_snapshot')
assert.ok(browser?.output?.render)
const winSchema = await load('window-schema.json')
const windows = { name: 'cua_driver_native__' + winSchema.name, description: winSchema.description, parameters: winSchema.inputSchema }
const { helper, render } = modelView([windows, browser])
const before = await load('window-before.json')
const after = await load('window-after.json')
const filtered = await load('window-filtered.json')
for (const capture of [before, after, filtered]) {
  assert.deepEqual(capture.content.map(part => part.type), ['text'])
}
const winArgs = { pid: before.structuredContent.pid, window_id: before.structuredContent.window_id, include_screenshot: false }
function structuredMetrics(response) {
  let value
  const times = []
  for (let i = 0; i < 250; i++) {
    const start = performance.now()
    value = JSON.stringify(response.structuredContent)
    if (i >= 50) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  return { utf8Bytes: Buffer.byteLength(value), serializationP50Ms: times[99], serializationP95Ms: times[189] }
}
function renderBrowser(elements) {
  return browser.output.render({}, { title: 'Test workspace', url: 'https://fixture.invalid/teams', elements })[0].text
}
const names = ['Open', '查看成员', 'Billing', '导出报告']
const large = Array.from({ length: 160 }, (_, i) => {
  const team = Math.floor(i / names.length) + 1
  return { ref: i + 1, kind: 'button', label: names[i % names.length] + ' Team ' + team,
    selector: '#team-' + team + ' button[data-action="a' + (i % names.length) + '"]', x: i, y: 20 }
})
const largeBrowser = renderBrowser(large)
const smallBrowser = renderBrowser(large.slice(0, 2))
const rows = []
async function measure(id, prompt, surface, source, options, nativeArgs, verify) {
  const tool = surface === 'browser' ? browser : windows
  const args = { surface, ...options }
  const response = surface === 'browser' ? { content: [{ type: 'text', text: source }] } : (nativeArgs.query ? filtered : before)
  const direct = await render(tool, response, nativeArgs)
  const { hint, text: output } = await render(tool, response, nativeArgs, args)
  const times = []
  for (let iteration = 0; iteration < 250; iteration++) {
    const start = performance.now()
    projectObservation(source, options)
    if (iteration >= 50) times.push(performance.now() - start)
  }
  verify(output)
  times.sort((a, b) => a - b)
  rows.push({ id, prompt, native: tool.name, nativeArgs, helperArgs: args, hint, source, direct: direct.text, output,
    nativeBytes: Buffer.byteLength(source), directBytes: Buffer.byteLength(direct.text), outputBytes: Buffer.byteLength(output),
    projectionMs: { samples: times.length, p50: times[99], p95: times[189] } })
}
const refs = text => [...text.matchAll(/^\[(\d+)\] button:/gm)].map(match => Number(match[1]))
await measure('browser-overview', 'Show the first twelve available controls.', 'browser', largeBrowser, {}, {},
  text => assert.deepEqual(refs(text), large.slice(0, 12).map(row => row.ref)))
await measure('browser-target', 'Find the export control for Team 37.', 'browser', largeBrowser, { query: '导出报告 Team 37' }, {},
  text => { assert.deepEqual(refs(text), [148]); assert.ok(text.includes(large[147].selector)) })
await measure('browser-team', 'Find all four controls for Team 12.', 'browser', largeBrowser, { query: 'Team 12' }, {},
  text => assert.deepEqual(refs(text), [45, 46, 47, 48]))
await measure('browser-missing', 'Find the archiving control.', 'browser', largeBrowser, { query: 'Archive' }, {},
  text => { assert.deepEqual(refs(text), []); assert.match(text, /0\/0/) })
await measure('browser-short', 'What does this toolbar offer?', 'browser', smallBrowser, {}, {},
  text => assert.equal(text, smallBrowser))
await measure('window-overview', 'Show the first twelve available controls.', 'computer', before.content[0].text, {}, winArgs,
  text => { assert.ok(text.includes('Personal') && text.includes('Project')); assert.match(text, /\[11\] CheckBox/) })
await measure('window-native-search', 'Find both Save buttons and their groups.', 'computer', filtered.content[0].text,
  { query: 'Save' }, { ...winArgs, query: 'Save' }, text => {
    assert.match(text, /Personal[\s\S]*\[0\] Button "Save"[\s\S]*Project[\s\S]*\[1\] Button "Save"/)
  })
// Independent correctness cross-check on the full returned tree, including read-only status text.
assert.ok(!before.structuredContent.tree_markdown.includes('"Changes applied"'))
assert.match(projectObservation(after.content[0].text, { query: 'Changes applied' }), /Text "Changes applied"/)
const fresh = await render(windows, after, winArgs)
assert.match(fresh.text, /Text "Changes applied"/)
assert.ok(fresh.text.includes('snapshot_id=' + after.structuredContent.snapshot_id))
assert.notEqual(after.structuredContent.snapshot_id, before.structuredContent.snapshot_id)
const schemas = Object.fromEntries([browser, windows, helper].map(({ name, description, parameters }) => [name, { name, description, parameters }]))
const nativeWindows = { full: structuredMetrics(before), filtered: structuredMetrics(filtered) }
await writeFile(resolve(directory, 'observation-traces.json'), JSON.stringify({ schemas, rows, nativeWindows }, null, 2) + '\n')
console.log('Verified native references, duplicate labels, click outcome and short-result compatibility in ' + rows.length + ' workloads.')
