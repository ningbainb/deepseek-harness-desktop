import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

assert.ok(process.argv[2], 'Pass the collected trace directory')
const directory = resolve(process.argv[2])
const previous = process.argv[3] === '--compare' ? resolve(process.argv[4]) : undefined
const routes = previous ? ['previous', 'compact', 'autoBefore', 'autoAfter', 'native'] : ['native', 'compact']
const mode = process.argv[previous ? 5 : 3]
if (mode) {
  assert.ok(routes.includes(mode) && typeof global.gc === 'function')
  const trace = JSON.parse(await readFile(resolve(directory, 'observation-traces.json'), 'utf8'))
  const sample = trace.rows.find(row => row.id === 'browser-target')
  const template = sample.source
  const old = mode === 'previous' || mode === 'autoBefore'
  const moduleDir = old ? pathToFileURL(resolve(previous, 'ningbaiuse-tool.ts'))
    : new URL('../../packages/dsh-desktop-compat/src/ningbaiuse-tool.ts', import.meta.url)
  const { projectObservation } = await import(new URL('ningbaiuse-observation.ts', moduleDir))
  const automatic = mode === 'autoBefore' || mode === 'autoAfter'
  const native = trace.schemas[sample.native]
  let host
  if (automatic) {
    const { modelView } = await import('./model-view.mjs')
    const { installNingbaiuse } = await import(moduleDir)
    host = modelView([native], { goal: '我想导出第 37 组（Team 37）的报告，该点哪个控件？', install: installNingbaiuse })
  }
  async function afterGc() {
    await setImmediate()
    global.gc()
    await setImmediate()
    global.gc()
    const { heapUsed, rss } = process.memoryUsage()
    return { heapUsed, rss }
  }
  async function frame(i) {
    // Give every control a fresh selector and flatten the snapshot in both routes.
    const input = Buffer.from(template.replaceAll('#team-', '#frame-' + i + '-team-')).toString()
    let output = input
    if (automatic) {
      const raw = { content: [{ type: 'text', text: input }] }
      output = (await host.render(native, raw, {})).text
    } else if (mode !== 'native') output = projectObservation(input, { query: '导出报告 Team 37' })
    return [Buffer.byteLength(input), Buffer.byteLength(output)]
  }
  for (let i = -200; i < 0; i++) await frame(i)
  const frames = 2000
  const times = new Float64Array(frames)
  const before = await afterGc()
  let inputBytes = 0, outputBytes = 0
  let sampledRss = before.rss
  for (let i = 0; i < frames; i++) {
    const start = performance.now()
    const [input, output] = await frame(i)
    times[i] = performance.now() - start
    inputBytes += input
    outputBytes += output
    if (i % 32 === 0) sampledRss = Math.max(sampledRss, process.memoryUsage.rss())
  }
  const after = await afterGc()
  times.sort()
  console.log(JSON.stringify({ mode, frames, inputBytes, outputBytes, before, after, sampledRss, p50Ms: times[frames/2],
    deltaHeap: after.heapUsed - before.heapUsed, deltaRss: after.rss - before.rss }))
} else {
  const samples = []
  for (let round = 0; round < 5; round++) {
    for (const route of round % 2 ? [...routes].reverse() : routes) {
      const args = ['--expose-gc', import.meta.filename, directory]
      if (previous) args.push('--compare', previous)
      samples.push(JSON.parse(execFileSync(process.execPath, [...args, route], { encoding: 'utf8' })))
    }
  }
  const range = values => [Math.min(...values), Math.max(...values)]
  const summary = Object.fromEntries(routes.map(route => {
    const runs = samples.filter(sample => sample.mode === route)
    return [route, { deltaHeapBytes: range(runs.map(r => r.deltaHeap)), deltaRssBytes: range(runs.map(r => r.deltaRss)),
      sampledRssBytes: range(runs.map(r => r.sampledRss)), peakGrowthBytes: range(runs.map(r => r.sampledRss - r.before.rss)),
      p50Ms: range(runs.map(r => r.p50Ms)), inputBytes: runs[0].inputBytes, outputBytes: runs[0].outputBytes }]
  }))
  if (previous) assert.equal(summary.previous.outputBytes, summary.compact.outputBytes, 'Compared exact queries must return the same total bytes')
  await writeFile(resolve(directory, previous ? 'memory-comparison.json' : 'memory-results.json'), JSON.stringify({ node: process.version, platform: process.platform,
    architecture: process.arch, samples, summary }, null, 2) + '\n')
  console.log(JSON.stringify(summary))
}
