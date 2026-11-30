import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { modelView } from './model-view.mjs'

// Locked tasks. These labels and expected IDs belong to the benchmark only.
const tasks = [
  ['browser-zh-export', 'browser-target', '我想导出第 37 组（Team 37）的报告，该点哪个控件？', 148],
  ['browser-zh-members', 'browser-target', '要看 Team 12 的成员，选哪个按钮？', 46],
  ['browser-missing', 'browser-target', 'Choose the control labeled Archive for Team 11.', -1],
  ['window-project-save', 'window-overview', 'I want to save the Project settings. Which Save button belongs to the Project group?', 1],
  ['window-personal-save', 'window-overview', '保存 Personal 分组的设置，请选这个分组的 Save 按钮。', 0],
  ['window-apply', 'window-overview', 'I have finished editing the preferences. Which control applies the changes?', 18],
  ['browser-short', 'browser-short', '这个小工具栏有哪个控件能查看成员？', 2],
  ['held-browser-billing', 'browser-target', 'Which control lets me manage billing for Team 29?', 115],
]
const [captureDirectory, output, installerPath, lookupTask] = process.argv.slice(2)
assert.ok(captureDirectory && output, 'Pass the capture directory and output JSON path; optionally a prior Host installer module.')
const json = async name => JSON.parse(await readFile(resolve(captureDirectory, name), 'utf8'))
const trace = await json('observation-traces.json')
const window = await json('window-before.json')
const install = installerPath && installerPath !== '-' ? (await import(pathToFileURL(resolve(installerPath)))).installNingbaiuse : undefined
const results = []
const genericShort = trace.rows.find(row => row.id === 'browser-short')
for (const [id, source, goal, expected] of [...tasks, ['short-overview', 'browser-short', genericShort.prompt, null]]) {
  if (lookupTask && id !== lookupTask) continue
  const sample = trace.rows.find(row => row.id === source)
  const native = trace.schemas[sample.native]
  // One installed provider on this device. Resolve registration conditions before and after its observation.
  const host = modelView([native], { goal, install })
  const payload = source === 'window-overview' ? window : { content: [{ type: 'text', text: sample.source }] }
  if (lookupTask) {
    assert.equal(output, '--lookup')
    const input = []
    for await (const bytes of process.stdin) input.push(bytes)
    const query = JSON.parse(Buffer.concat(input).toString('utf8'))
    const surface = source === 'window-overview' ? 'computer' : 'browser'
    const view = await host.render(native, payload, sample.nativeArgs, { surface, query })
    process.stdout.write(JSON.stringify(view.text))
    break
  }
  const view = await host.render(native, payload, sample.nativeArgs)
  results.push({ id, goal, expected, native: native.name, args: sample.nativeArgs, full: sample.direct, view: view.text,
    initialTools: host.initialTools, finalTools: host.visibleTools() })
}
if (!lookupTask) await writeFile(resolve(output), JSON.stringify(results, null, 2) + '\n')
