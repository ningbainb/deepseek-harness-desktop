import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { resolveTelemetryEndpoint, TELEMETRY_CONFIG_FILE_NAME } from '../src/telemetry-config.mjs'

const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..')
const releaseWriter = 'apps/dsh-desktop/scripts/write-telemetry-config.mjs'

test('source builds ship an inert telemetry resource', async () => {
  const [configuration, packaging] = await Promise.all([
    readFile(resolve(import.meta.dirname, '..', 'build', 'telemetry-config.json'), 'utf8'),
    readFile(resolve(import.meta.dirname, '..', 'electron-builder.yml'), 'utf8'),
  ])

  assert.deepEqual(JSON.parse(configuration), { endpoint: '', officialBuild: false })
  assert.match(packaging, /from: build\/telemetry-config\.json[\s\S]*to: telemetry-config\.json/u)
})

test('the six official packaging jobs invoke the same telemetry writer before packaging', async () => {
  for (const [workflowFile, expectedJobs] of [
    ['desktop-release.yml', ['build']],
    ['desktop-three-platform-release.yml', ['windows-build', 'macos', 'linux']],
    ['macos-preview.yml', ['build']],
    ['linux-preview.yml', ['build']],
  ]) {
    const { jobs } = parse(await readFile(join(repositoryRoot, '.github', 'workflows', workflowFile), 'utf8'))
    const configuredJobs = []
    for (const [name, job] of Object.entries(jobs)) {
      const steps = job.steps ?? []
      const writers = steps.filter(step => step.env?.DSH_TELEMETRY_ENDPOINT !== undefined)
      if (!writers.length) continue
      assert.equal(writers.length, 1, `${workflowFile} ${name}`)
      const [writer] = writers
      configuredJobs.push(name)
      assert.equal(writer.run.trim(), `node ${releaseWriter}`)
      assert.equal(writer.env.DSH_TELEMETRY_ENDPOINT, '${{ vars.DSH_TELEMETRY_ENDPOINT }}')
      const install = steps.findIndex(step => /^pnpm install\b/u.test(step.run ?? ''))
      assert.ok(install >= 0 && install < steps.indexOf(writer), workflowFile + ' ' + name + ' must install before configuring')
      const packaging = steps.findIndex(step => /\bpack:(?:dir|win|mac|linux)\b/u.test(step.run ?? ''))
      assert.ok(packaging > steps.indexOf(writer), `${workflowFile} ${name} must configure before packaging`)
    }
    assert.deepEqual(configuredJobs.sort(), expectedJobs.sort())
  }
})

test('packaging verification uses the runtime resource shape and endpoint validation', async () => {
  const verifier = await readFile(new URL('../scripts/verify-package.mjs', import.meta.url), 'utf8')
  assert.match(verifier, /from '\.\.\/src\/telemetry-config\.mjs'/u)
  assert.match(verifier, /join\(resources, TELEMETRY_CONFIG_FILE_NAME\)/u)
  assert.match(verifier, /if \(!isTelemetryConfiguration\(telemetryConfiguration\)\)/u)
  assert.match(verifier, /if \(!parseTelemetryEndpoint\(telemetryConfiguration\.endpoint\)\)/u)
})

test('release writer produces the official resource the runtime reads, and refuses bad input without replacing it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-telemetry-release-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const resource = join(directory, TELEMETRY_CONFIG_FILE_NAME)
  const run = endpoint => spawnSync(process.execPath, [join(repositoryRoot, releaseWriter), '--output', resource], {
    cwd: repositoryRoot, encoding: 'utf8', windowsHide: true, env: { ...process.env, DSH_TELEMETRY_ENDPOINT: endpoint },
  })
  const expected = 'https://metrics.example.test/v1/events'
  const success = run('  HTTPS://metrics.example.test/v1/events  ')
  assert.equal(success.status, 0, success.stderr)
  const original = await readFile(resource, 'utf8')
  assert.deepEqual(JSON.parse(original), { endpoint: expected, officialBuild: true })
  assert.equal(await resolveTelemetryEndpoint({ isPackaged: true, resourcesPath: directory }), expected)
  assert.equal(await resolveTelemetryEndpoint({ isPackaged: true, resourcesPath: directory, automatedRun: true }), undefined)

  for (const endpoint of ['', 'https:metrics.example.test/v1/events', 'http://metrics.example.test/v1/events',
    'https://metrics.example.test/v1/events?', 'https://metrics.example.test/v1/events#',
    'https://metrics.example.test/v1/events?fixture=1', 'https://metrics.example.test/elsewhere',
    'https://fixture-user:fixture-password@metrics.example.test/v1/events']) {
    const rejected = run(endpoint)
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /DSH_TELEMETRY_ENDPOINT/u)
    assert.doesNotMatch(rejected.stdout + rejected.stderr, /fixture-password/u)
    assert.equal(await readFile(resource, 'utf8'), original)
  }
})
