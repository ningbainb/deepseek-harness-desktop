import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { projectObservation } from '../../packages/dsh-desktop-compat/src/ningbaiuse-observation.ts'

assert.ok(process.argv[2], 'Pass the collected trace directory')
const directory = resolve(process.argv[2])
const mode = process.argv[3]
if (mode) {
  assert.ok((mode === 'native' || mode === 'compact') && typeof global.gc === 'function')
  const trace = JSON.parse(await readFile(resolve(directory, 'observation-traces.json'), 'utf8'))
  const template = trace.rows.find(row => row.id === 'browser-target').source
  async function afterGc() {
    await setImmediate()
    global.gc()
    await setImmediate()
    global.gc()
    const { heapUsed, rss } = process.memoryUsage()
    return { heapUsed, rss }
  }
  function frame(i) {
    // Give every control a fresh selector and flatten the snapshot in both routes.
    const input = Buffer.from(template.replaceAll('#team-', '#frame-' + i + '-team-')).toString()
    const output = mode === 'native' ? input : projectObservation(input, { query: '导出报告 Team 37' })
    return [Buffer.byteLength(input), Buffer.byteLength(output)]
  }
  for (let i = -200; i < 0; i++) frame(i)
  const before = await afterGc()
  let inputBytes = 0, outputBytes = 0
  let sampledRss = before.rss
  const frames = 2000
  for (let i = 0; i < frames; i++) {
    const [input, output] = frame(i)
    inputBytes += input
    outputBytes += output
    if (i % 32 === 0) sampledRss = Math.max(sampledRss, process.memoryUsage.rss())
  }
  const after = await afterGc()
  console.log(JSON.stringify({ mode, frames, inputBytes, outputBytes, before, after, sampledRss,
    deltaHeap: after.heapUsed - before.heapUsed, deltaRss: after.rss - before.rss }))
} else {
  const samples = []
  for (let round = 0; round < 5; round++) {
    for (const route of round % 2 ? ['compact', 'native'] : ['native', 'compact']) {
      samples.push(JSON.parse(execFileSync(process.execPath, ['--expose-gc', import.meta.filename, directory, route], { encoding: 'utf8' })))
    }
  }
  const range = values => [Math.min(...values), Math.max(...values)]
  const summary = Object.fromEntries(['native', 'compact'].map(route => {
    const runs = samples.filter(sample => sample.mode === route)
    return [route, { deltaHeapBytes: range(runs.map(r => r.deltaHeap)), deltaRssBytes: range(runs.map(r => r.deltaRss)),
      sampledRssBytes: range(runs.map(r => r.sampledRss)), inputBytes: runs[0].inputBytes, outputBytes: runs[0].outputBytes }]
  }))
  await writeFile(resolve(directory, 'memory-results.json'), JSON.stringify({ node: process.version, platform: process.platform,
    architecture: process.arch, samples, summary }, null, 2) + '\n')
  console.log(JSON.stringify(summary))
}
