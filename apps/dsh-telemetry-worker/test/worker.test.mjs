import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { readWorkerUploadModules } from '../scripts/worker-upload-modules.mjs'
import worker, { __test as workerTest } from '../src/index.mjs'
import { __test as dashboardTest } from '../src/admin-dashboard.mjs'
import { ProductTelemetryClient } from '../../dsh-desktop/src/telemetry-client.mjs'
import { ProductMetricsRecorder } from '../../dsh-desktop/src/product-metrics.mjs'
import { createProductEvent, normalizeProductContext } from '../../dsh-desktop/src/telemetry-events.mjs'
import { updateDiagnostic } from '../../dsh-desktop/src/update-diagnostics.mjs'

const VALID_EVENT = Object.freeze({
  name: 'runtime_start_result',
  appVersion: '2.5.0',
  channel: 'stable',
  os: 'windows-11',
  language: 'zh',
  dailyActor: 'a'.repeat(64),
  monthlyActor: 'b'.repeat(64),
  outcome: 'ready',
  detail: 'none',
  bucket: '2-5s',
})

const VALID_VALUE_MODE_CALL = Object.freeze({
  name: 'value_mode_call',
  appVersion: '3.1.0',
  channel: 'stable',
  os: 'windows-11',
  language: 'zh',
  dailyActor: 'a'.repeat(64),
  monthlyActor: 'b'.repeat(64),
  outcome: 'started',
  detail: 'controller',
  bucket: 'none',
})

const VALID_SCHEMA_3_LAUNCH = Object.freeze({
  name: 'app_launch',
  appVersion: '3.0.2',
  channel: 'stable',
  os: 'windows-11',
  language: 'zh',
  dailyActor: 'a'.repeat(64),
  monthlyActor: 'b'.repeat(64),
  installationActor: 'c'.repeat(64),
  outcome: 'started',
  detail: 'normal',
  bucket: 'none',
})

const OFFICIAL_WEBSITE_ORIGIN = 'https://ningbainb.github.io'
const VALID_DOWNLOAD_CLICK = Object.freeze({
  schema: '1',
  version: '2.5.0',
  source: 'hero',
})
const ADMIN_PASSWORD = 'correct-horse-battery-staple'
const ADMIN_PASSWORD_SHA256 = 'h8vr_uvAX3xUrJM2xLS77IMSJ6ZBlRpL3n7dVgIPhZA'
const ADMIN_SESSION_SECRET = 'A'.repeat(43)

class FakeStatement {
  constructor(database, sql) {
    this.database = database
    this.sql = sql
    this.values = []
  }

  bind(...values) {
    this.values = values
    return this
  }

  async run() {
    this.database.runs.push({ sql: this.sql, values: this.values })
    if (this.database.fail) throw new Error('private database failure')
    return { success: true, meta: { rows_written: 0 } }
  }

  async all() {
    this.database.queries.push({ sql: this.sql, values: this.values })
    if (this.database.fail) throw new Error('private database failure')
    return this.database.queryResults.shift() ?? { results: [] }
  }
}

class FakeDatabase {
  constructor({ fail = false, queryResults = [] } = {}) {
    this.fail = fail
    this.batches = []
    this.queries = []
    this.queryResults = [...queryResults]
    this.runs = []
    this.points = []
  }

  prepare(sql) {
    return new FakeStatement(this, sql)
  }

  async batch(statements) {
    if (this.fail) throw new Error('private database failure')
    this.batches.push(statements.map(statement => ({ sql: statement.sql, values: statement.values })))
    return statements.map(() => ({ success: true }))
  }
}

function requestFor(body, init = {}) {
  return new Request('https://telemetry.example/v1/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...init.headers },
    body: JSON.stringify(body),
    ...init,
  })
}

function downloadClickRequest(body = VALID_DOWNLOAD_CLICK, init = {}) {
  const { headers = {}, ...requestInit } = init
  return new Request('https://telemetry.example/v1/download-clicks', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      origin: OFFICIAL_WEBSITE_ORIGIN,
      ...headers,
    },
    body: new URLSearchParams(body).toString(),
    ...requestInit,
  })
}

function enabledEnvironment(database = new FakeDatabase()) {
  return { INGEST_ENABLED: '1', METRICS: database, ANALYTICS: { writeDataPoint: p => database.points.push(p) } }
}

function adminEnvironment(database = new FakeDatabase()) {
  return {
    ...enabledEnvironment(database),
    ADMIN_PASSWORD_SHA256,
    ADMIN_SESSION_SECRET,
  }
}

function adminRequest(path = '/admin', init = {}) {
  return new Request(`https://telemetry.example${path}`, init)
}

function loginRequest(password) {
  return adminRequest('/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password }).toString(),
  })
}

function cookiePair(setCookie) {
  return setCookie.split(';', 1)[0]
}

async function authenticatedCookie(environment, now = new Date('2026-08-19T08:00:00.000Z')) {
  const result = await worker.fetch(
    loginRequest(ADMIN_PASSWORD),
    environment,
    { now: () => now },
  )
  assert.equal(result.status, 303)
  return cookiePair(result.headers.get('set-cookie'))
}

test('rejects unsupported methods and browser-origin submissions', async () => {
  const method = await worker.fetch(new Request('https://telemetry.example/v1/events'), enabledEnvironment())
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('allow'), 'POST')

  const browser = await worker.fetch(requestFor({ schema: 2, events: [VALID_EVENT] }, {
    headers: { origin: 'https://attacker.example' },
  }), enabledEnvironment())
  assert.equal(browser.status, 403)
})

test('returns no-content without touching D1 when ingestion is disabled', async () => {
  const database = new FakeDatabase()
  const response = await worker.fetch(requestFor({ schema: 2, events: [VALID_EVENT] }), {
    INGEST_ENABLED: '0',
    METRICS: database,
  })
  assert.equal(response.status, 204)
  assert.deepEqual(database.batches, [])
})

test('throttles public ingest before touching either storage backend and keeps download CORS', async () => {
  const database = new FakeDatabase()
  const calls = []
  const environment = {
    ...enabledEnvironment(database),
    INGEST_VISITOR_LIMIT: { async limit({ key }) { calls.push(key); return { success: !key.startsWith('download/') } } },
    INGEST_ROUTE_LIMIT: { async limit({ key }) { calls.push(key); return { success: false } } },
  }
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.2' }
  const product = await worker.fetch(requestFor({ schema: 2, events: [VALID_EVENT] }, { headers }), environment)
  assert.equal(product.status, 429)
  assert.equal(product.headers.get('retry-after'), '60')
  const download = await worker.fetch(downloadClickRequest(VALID_DOWNLOAD_CLICK, { headers }), environment)
  assert.equal(download.status, 429)
  assert.equal(download.headers.get('access-control-allow-origin'), OFFICIAL_WEBSITE_ORIGIN)
  assert.deepEqual(calls, ['product/192.0.2.1', 'product', 'download/192.0.2.1'])
  assert.deepEqual(database.batches, [])
  assert.deepEqual(database.points, [])
})

test('production ingest requires working limiters while disabled ingest stays inert', async () => {
  const database = new FakeDatabase()
  const environment = enabledEnvironment(database)
  const request = new Request(`https://${workerTest.ADMIN_HOSTNAME}/v1/events`, {
    method: 'POST', body: 'must not be parsed',
  })
  assert.equal((await worker.fetch(request, environment)).status, 503)
  const broken = {
    ...environment,
    INGEST_VISITOR_LIMIT: { async limit() { throw new Error('binding unavailable') } },
    INGEST_ROUTE_LIMIT: { async limit() { return { success: true } } },
  }
  assert.equal((await worker.fetch(request, broken)).status, 503)
  assert.equal((await worker.fetch(request, { ...broken, INGEST_ENABLED: '0' })).status, 204)
  assert.deepEqual(database.batches, [])
  assert.deepEqual(database.points, [])
})

test('rejects oversized, malformed, and unknown input', async () => {
  const environment = enabledEnvironment()
  const oversized = await worker.fetch(requestFor({ schema: 2, events: [VALID_EVENT] }, {
    headers: { 'content-length': '16385' },
  }), environment)
  assert.equal(oversized.status, 413)

  const wrongSchema = await worker.fetch(requestFor({ schema: 1, events: [VALID_EVENT] }), environment)
  assert.equal(wrongSchema.status, 400)

  const unknownBody = await worker.fetch(requestFor({ schema: 2, events: [VALID_EVENT], userId: 'forbidden' }), environment)
  assert.equal(unknownBody.status, 400)

  const unknownEventField = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_EVENT, prompt: 'forbidden' }],
  }), environment)
  assert.equal(unknownEventField.status, 400)

  const invalidEnum = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_EVENT, detail: 'C:\\Users\\secret\\project' }],
  }), environment)
  assert.equal(invalidEnum.status, 400)

  const invalidActor = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_EVENT, dailyActor: 'stable-installation-id' }],
  }), environment)
  assert.equal(invalidActor.status, 400)

  const invalidInstallationActor = await worker.fetch(requestFor({
    schema: 3,
    events: [{ ...VALID_SCHEMA_3_LAUNCH, installationActor: 'device-id' }],
  }), environment)
  assert.equal(invalidInstallationActor.status, 400)
})

test('accepts the macos operating system family and still rejects unknown ones', async () => {
  const database = new FakeDatabase()
  // The merged ingestion line only accepts schema 2/3, so the macos
  // acceptance contract is exercised against the current schema instead of
  // the retired schema 1 this test originally targeted.
  const accepted = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_EVENT, os: 'macos' }],
  }), enabledEnvironment(database))
  assert.equal(accepted.status, 204)
  assert.equal(database.batches.length, 0)
  assert.ok(database.points[0].blobs.includes('macos'))

  const rejected = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_EVENT, os: 'macos-27' }],
  }), enabledEnvironment())
  assert.equal(rejected.status, 400)
})

test('native platform telemetry reaches ingestion without leaking kernel details', async () => {
  for (const [platform, osRelease, expected] of [['win32', '10.0.22631', 'windows-11'], ['darwin', '24.6.0', 'macos'], ['linux', '6.8.0-private-host', 'linux']]) {
    const database = new FakeDatabase()
    const payloads = []
    const client = new ProductTelemetryClient({
      endpoint: 'https://telemetry.example/v1/events',
      context: normalizeProductContext({ version: '5.0.0', platform, osRelease, locale: 'en-US' }),
      actorProvider: () => ({ installationActor: 'c'.repeat(64), dailyActor: 'a'.repeat(64), monthlyActor: 'b'.repeat(64) }),
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(init.body)
        payloads.push(payload)
        return worker.fetch(requestFor(payload), enabledEnvironment(database))
      },
    })
    try {
      assert.equal(client.record('app_launch', { outcome: 'started', detail: 'normal', bucket: 'none' }), true)
      assert.equal(await client.flush(), true)
      assert.equal(client.record('cost_mode_enter', { params: { config_status: 'configured', source: 'settings' } }), true)
      assert.equal(await client.flush(), true)
      assert.deepEqual(payloads.map(payload => payload.schema), [4, 5])
      assert.ok(payloads.every(payload => payload.events[0].os === expected))
      assert.ok(database.points.every(point => point.blobs.includes(expected)))
      assert.equal(database.points.length, 2)
      assert.equal(JSON.stringify(payloads).includes(osRelease), false)
      assert.equal(JSON.stringify(database.points).includes(osRelease), false)
    } finally {
      await client.shutdown()
    }
  }
  for (const os of ['linux-private-host', 'ubuntu-22.04', 'linux-6.8.0']) {
    const rejected = await worker.fetch(requestFor({ schema: 4, events: [{ ...VALID_SCHEMA_3_LAUNCH, os }] }), enabledEnvironment())
    assert.equal(rejected.status, 400)
  }
})

test('settings recovery telemetry and neighboring launch events are accepted in the same Desktop batch', async () => {
  const database = new FakeDatabase()
  const payloads = []
  const client = new ProductTelemetryClient({
    endpoint: 'https://telemetry.example/v1/events',
    context: normalizeProductContext({ version: '6.0.0', platform: 'win32', osRelease: '10.0.22631', locale: 'zh-CN' }),
    actorProvider: () => ({ installationActor: 'c'.repeat(64), dailyActor: 'a'.repeat(64), monthlyActor: 'b'.repeat(64) }),
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(init.body)
      payloads.push(payload)
      return worker.fetch(requestFor(payload), enabledEnvironment(database))
    },
  })
  const metrics = new ProductMetricsRecorder({ client })
  try {
    assert.equal(metrics.recordLaunch('normal'), true)
    assert.equal(metrics.recordBuiltinsFallbackReady({ detail: 'settings-recovery-required', durationMs: 3200 }), true)
    assert.equal(await client.flush(), true)
    assert.equal(payloads[0].schema, 4)
    assert.deepEqual(payloads[0].events.map(({ name, detail }) => [name, detail]), [
      ['app_launch', 'normal'], ['builtins_fallback_ready', 'settings-recovery-required'],
    ])
    assert.equal(database.points.length, 2)
    assert.ok(database.points.some(point => point.blobs.includes('settings-recovery-required')))
    assert.ok(database.batches.flat().some(statement => statement.values.includes('app_launch')))
  } finally {
    await client.shutdown()
  }
})

test('Desktop sends exact-limit batches and splits larger diagnostics before Worker ingestion', async () => {
  const version = '9999.9999.9999-preview.123456789012'
  const context = normalizeProductContext({ version, platform: 'win32', osRelease: '10.0.1', locale: 'other' })
  const { installationActor, dailyActor, monthlyActor } = VALID_SCHEMA_3_LAUNCH
  const diagnostic = (index, targetVersion) => ({
    outcome: 'error', detail: 'automatic', bucket: 'none',
    update: updateDiagnostic({
      attemptId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      stage: 'download', sourceVersion: version, targetVersion, source: 'configured_mirror',
      sourceAttempt: 100, error: { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' },
      timestamp: '2026-12-03T12:00:00.000Z',
    }),
  })
  const cases = [
    { lastTarget: '9999.9999.9999-a', diagnostics: 20, expectedCounts: [20], exactLimit: true },
    { lastTarget: version, diagnostics: 20, expectedCounts: [19, 1] },
    { lastTarget: version, diagnostics: 18, expectedCounts: [20], mixed: true },
  ]
  for (const { lastTarget, diagnostics, expectedCounts, exactLimit, mixed } of cases) {
    const database = new FakeDatabase()
    const bodies = []
    const client = new ProductTelemetryClient({
      endpoint: 'https://telemetry.example/v1/events', context,
      actorProvider: () => ({ installationActor, dailyActor, monthlyActor }),
      fetchImpl: async (url, init) => {
        bodies.push(init.body)
        return worker.fetch(new Request(url, init), enabledEnvironment(database))
      },
    })
    for (let index = 0; index < diagnostics; index++) {
      assert.equal(client.record('update_error', diagnostic(index, index === diagnostics - 1 ? lastTarget : version)), true)
    }
    if (mixed) {
      assert.equal(client.record('app_launch', { outcome: 'started', detail: 'normal', bucket: 'none' }), true)
      assert.equal(client.record('cost_mode_route', {
        params: { role: 'subagent', result: 'failure', strategy: 'stronger', model: 'custom-' + 'm'.repeat(89), error_type: 'invalid_request' },
        timestamp: '2026-12-03T12:00:00.000Z', eventId: '00000000-0000-4000-8000-000000000020',
      }), true)
    }
    assert.equal(await client.shutdown({ deadlineMs: 1_000 }), true)
    const decoded = bodies.map(body => JSON.parse(body))
    assert.deepEqual(decoded.map(batch => batch.events.length), expectedCounts)
    assert.ok(decoded.every(batch => batch.schema === 6))
    assert.ok(bodies.every(body => Buffer.byteLength(body) <= workerTest.MAX_REQUEST_BYTES))
    if (exactLimit) assert.equal(Buffer.byteLength(bodies[0]), workerTest.MAX_REQUEST_BYTES)
    const events = decoded.flatMap(batch => batch.events)
    assert.deepEqual(events.filter(event => event.update).map(event => event.update.attempt_id),
      Array.from({ length: diagnostics }, (_, index) => diagnostic(diagnostics - 1 - index, version).update.attempt_id))
    if (mixed) {
      assert.equal(events[0].name, 'cost_mode_route')
      assert.equal(events.at(-1).name, 'app_launch')
    }
    assert.equal(database.points.length, 20)
  }
})

test('modern feature dimensions are accepted without widening the schema 2 and 3 rules', async () => {
  const examples = [
    ['feature_dock_setting', 'opened', 'control-center'],
    ['feature_bai_connect', 'started', 'browser'],
    ['feature_chatgpt_login', 'continued', 'device-code'],
    ['feature_browser_use', 'succeeded', 'probe'],
    ['feature_computer_use', 'failed', 'enable'],
    ['feature_control_provider', 'tested', 'playwright'],
    ['feature_control_permission', 'opened', 'computer'],
  ]
  const events = examples.map(([name, outcome, detail]) => ({ ...VALID_SCHEMA_3_LAUNCH, name, outcome, detail }))
  for (const schema of [4, 5, 6]) {
    const database = new FakeDatabase()
    const response = await worker.fetch(requestFor({ schema, events }), enabledEnvironment(database))
    assert.equal(response.status, 204)
    assert.equal(database.points.length, events.length)
  }
  for (const event of events) {
    const { installationActor, ...legacy } = event
    assert.equal(workerTest.validEvent(legacy, 2), false)
    assert.equal(workerTest.validEvent(event, 3), false)
  }
  const fallback = { ...VALID_SCHEMA_3_LAUNCH, name: 'builtins_fallback_ready', outcome: 'ready', detail: 'settings-recovery-required', bucket: '2-5s' }
  assert.equal(workerTest.validEvent(fallback, 3), false)
  assert.equal(workerTest.validEvent({ ...fallback, detail: 'no-model' }, 3), true)
  assert.equal(workerTest.validEvent({ ...fallback, detail: 'rollback-failed' }, 4), false)
})

test('current ingestion schemas accept every declared Desktop product dimension', () => {
  const context = normalizeProductContext({ version: '6.0.0', platform: 'win32', osRelease: '10.0.22631', locale: 'zh-CN' })
  const actors = {
    installationActor: VALID_SCHEMA_3_LAUNCH.installationActor,
    dailyActor: VALID_SCHEMA_3_LAUNCH.dailyActor,
    monthlyActor: VALID_SCHEMA_3_LAUNCH.monthlyActor,
  }
  for (const [name, policy] of Object.entries(workerTest.EVENT_POLICY)) {
    for (const outcome of policy.outcomes) for (const detail of policy.details) for (const bucket of policy.buckets) {
      const event = createProductEvent(context, actors, name, { outcome, detail, bucket })
      for (const schema of [4, 5, 6]) assert.ok(workerTest.validEvent(event, schema), `${schema} ${name} ${outcome} ${detail} ${bucket}`)
    }
  }
})

test('flat Cloudflare upload modules load the same shared telemetry policy locally', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-telemetry-upload-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const modules = await readWorkerUploadModules()
  assert.equal(new Set(modules.map(module => module.file)).size, modules.length)
  await Promise.all(modules.map(({ file, source }) => writeFile(join(root, file), source)))
  const { default: uploadedWorker } = await import(pathToFileURL(join(root, 'index.mjs')).href)
  const database = new FakeDatabase()
  const response = await uploadedWorker.fetch(requestFor({ schema: 4, events: [{
    ...VALID_SCHEMA_3_LAUNCH,
    name: 'builtins_fallback_ready',
    outcome: 'ready',
    detail: 'settings-recovery-required',
    bucket: '2-5s',
  }] }), enabledEnvironment(database))
  assert.equal(response.status, 204)
  assert.ok(database.points[0].blobs.includes('settings-recovery-required'))
})

test('accepts Value Mode lifecycle and route events without model identity', async () => {
  const database = new FakeDatabase()
  const response = await worker.fetch(requestFor({
    schema: 2,
    events: [VALID_VALUE_MODE_CALL, {
      ...VALID_VALUE_MODE_CALL,
      name: 'value_mode_onboarding',
      outcome: 'completed',
      detail: 'header',
    }],
  }), enabledEnvironment(database), { now: () => new Date('2026-08-19T23:59:59.000Z') })

  assert.equal(response.status, 204)
  assert.equal(database.batches.length, 0)
  assert.equal(database.points.length, 2)
  assert.deepEqual(database.points[0].blobs.slice(0,11), [
    '2026-08-19', 'cost_mode_route', '3.1.0', 'stable', 'windows-11', 'zh', 'started', 'main', 'unknown', 'unknown', 'none',
  ])
  assert.equal(database.points[1].blobs[1], 'cost_mode_guide')
  assert.equal(database.points[1].blobs[6], 'completed')
  assert.equal(database.points[1].blobs[7], 'header')

  const rejected = await worker.fetch(requestFor({
    schema: 2,
    events: [{ ...VALID_VALUE_MODE_CALL, detail: 'gpt-5-secret-model' }],
  }), enabledEnvironment())
  assert.equal(rejected.status, 400)
})

test('routes repeated counters to Analytics Engine without per-event D1 writes', async () => {
  const database = new FakeDatabase()
  const now = new Date('2026-08-19T23:59:59.000Z')
  const response = await worker.fetch(requestFor({
    schema: 2,
    events: [VALID_EVENT, VALID_EVENT, { ...VALID_EVENT, language: 'en' }],
  }), enabledEnvironment(database), { now: () => now, country: () => 'CN' })

  assert.equal(response.status, 204)
  assert.equal(database.batches.length, 0)
  assert.equal(database.points.length, 3)
  assert.equal(database.points.reduce((sum,p) => sum + p.doubles[0], 0), 3)
  assert.deepEqual(database.points[0].blobs.slice(0,9), ['2026-08-19','runtime_start_result','2.5.0','stable','windows-11','zh','ready','none','2-5s'])
  assert.equal(database.points[2].blobs[5], 'en')
  assert.equal(database.points[0].blobs[11], 'CN')
  assert.deepEqual(Object.keys(database.points[0]).sort(), ['blobs','doubles','indexes'])

})

test('schema 3 records one stable installation cohort and daily presence for duplicate launches', async () => {
  const database = new FakeDatabase()
  const response = await worker.fetch(requestFor({
    schema: 3,
    events: [VALID_SCHEMA_3_LAUNCH, VALID_SCHEMA_3_LAUNCH],
  }), enabledEnvironment(database), {
    now: () => new Date('2026-08-23T10:00:00.000Z'),
    country: () => 'CN',
  })

  assert.equal(response.status, 204)
  assert.equal(database.batches.length, 1)
  const firstSeen = database.batches[0].filter(statement => /product_installation_first_seen/iu.test(statement.sql))
  const daily = database.batches[0].filter(statement => /product_installation_daily/iu.test(statement.sql))
  assert.equal(firstSeen.length, 1)
  assert.equal(daily.length, 1)
  assert.deepEqual(firstSeen[0].values, ['c'.repeat(64), '2026-08-23', '3.0.2'])
  assert.deepEqual(daily[0].values, ['2026-08-23', 'c'.repeat(64)])
  assert.doesNotMatch(firstSeen[0].sql, /account|hardware|ip|user.?agent|raw/iu)
})

test('contains D1 failures without exposing internal details', async () => {
  const response = await worker.fetch(
    requestFor({ schema: 2, events: [VALID_EVENT] }),
    enabledEnvironment(new FakeDatabase({ fail: true })),
  )
  assert.equal(response.status, 204)
  assert.equal(await response.text(), '')
})

test('accepts an official website download beacon and writes only a country aggregate', async () => {
  const database = new FakeDatabase()
  const response = await worker.fetch(
    downloadClickRequest(),
    enabledEnvironment(database),
    {
      now: () => new Date('2026-08-19T23:59:59.000Z'),
      country: () => 'CN',
    },
  )

  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), OFFICIAL_WEBSITE_ORIGIN)
  assert.equal(database.runs.length, 0)
  assert.equal(database.points.length, 1)
  assert.deepEqual(database.points[0], { indexes: ['CN'], blobs: ['2026-08-19','download_click','2.5.0','','','','clicked','hero','none','','','CN','','','',''], doubles: [1] })

})

test('accepts only the official GitHub Pages and custom-domain download origins', async () => {
  for (const origin of [
    OFFICIAL_WEBSITE_ORIGIN,
    'https://1521003.xyz',
    'https://www.1521003.xyz',
  ]) {
    const response = await worker.fetch(downloadClickRequest(VALID_DOWNLOAD_CLICK, {
      headers: { origin },
    }), enabledEnvironment(), { country: () => 'CN' })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('access-control-allow-origin'), origin)
  }

  const deceptive = await worker.fetch(downloadClickRequest(VALID_DOWNLOAD_CLICK, {
    headers: { origin: 'https://1521003.xyz.attacker.example' },
  }), enabledEnvironment())
  assert.equal(deceptive.status, 403)
})

test('download beacon rejects untrusted origins, unknown fields, and invalid enums', async () => {
  const environment = enabledEnvironment()
  const attacker = await worker.fetch(downloadClickRequest(VALID_DOWNLOAD_CLICK, {
    headers: { origin: 'https://attacker.example' },
  }), environment)
  assert.equal(attacker.status, 403)

  const unknownField = await worker.fetch(downloadClickRequest({
    ...VALID_DOWNLOAD_CLICK,
    project: 'forbidden',
  }), environment)
  assert.equal(unknownField.status, 400)

  const invalidSource = await worker.fetch(downloadClickRequest({
    ...VALID_DOWNLOAD_CLICK,
    source: 'arbitrary-button-text',
  }), environment)
  assert.equal(invalidSource.status, 400)

  const wrongType = await worker.fetch(downloadClickRequest(VALID_DOWNLOAD_CLICK, {
    headers: { 'content-type': 'application/json' },
  }), environment)
  assert.equal(wrongType.status, 400)
})

test('download beacon fails closed without touching D1 when ingestion is disabled', async () => {
  const database = new FakeDatabase()
  const response = await worker.fetch(downloadClickRequest(), {
    INGEST_ENABLED: '0',
    METRICS: database,
  })
  assert.equal(response.status, 204)
  assert.deepEqual(database.runs, [])
})

test('scheduled retention keeps aggregate trends and retention cohorts on bounded windows', async () => {
  const database = new FakeDatabase()
  await worker.scheduled({}, { METRICS: database }, {})
  assert.equal(database.runs.length, 9)
  for (const [table,window] of Object.entries({metric_daily:'-400 days',download_click_daily:'-400 days',product_actor_daily:'-35 days',product_actor_monthly:'-13 months',product_installation_first_seen:'-400 days',product_installation_daily:'-400 days',product_release_daily:'-89 days',analytics_failure:'-30 days',analytics_daily:'-400 days'})) {
    const statement = database.runs.find(run => run.sql.startsWith('DELETE FROM ' + table + ' '))
    assert.ok(statement, table)
    assert.ok(statement.sql.includes(window), table + ' retention window')
    if (table === 'analytics_failure') assert.match(statement.sql, /LIMIT 250/u)
    else if (table !== 'analytics_daily') assert.match(statement.sql, /LIMIT 150/u)
  }

})

test('management custom domain root redirects to the admin surface only', async () => {
  const managementRoot = await worker.fetch(
    new Request('https://guanli.1521003.xyz/'),
    enabledEnvironment(),
  )
  assert.equal(managementRoot.status, 302)
  assert.equal(managementRoot.headers.get('location'), '/admin')
  assert.equal(managementRoot.headers.get('cache-control'), 'no-store')

  const workerRoot = await worker.fetch(
    new Request('https://telemetry.example/'),
    enabledEnvironment(),
  )
  assert.equal(workerRoot.status, 404)
})

test('admin surface fails closed when production secrets are not configured', async () => {
  for (const path of ['/admin', '/admin/login', '/admin/api/summary', '/admin/dashboard.js']) {
    const response = await worker.fetch(adminRequest(path), enabledEnvironment())
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
})

test('admin surface rejects legacy plaintext and malformed cryptographic secrets', async () => {
  const invalidEnvironments = [
    {
      ...enabledEnvironment(),
      ADMIN_PASSWORD,
      ADMIN_SESSION_SECRET,
    },
    {
      ...enabledEnvironment(),
      ADMIN_PASSWORD_SHA256: 'not-a-sha256-verifier',
      ADMIN_SESSION_SECRET,
    },
    {
      ...enabledEnvironment(),
      ADMIN_PASSWORD_SHA256,
      ADMIN_SESSION_SECRET: 'not-256-bits',
    },
  ]
  for (const environment of invalidEnvironments) {
    const response = await worker.fetch(adminRequest('/admin'), environment)
    assert.equal(response.status, 404)
  }
})

test('admin login rejects a wrong password and issues a hardened session for the right password', async () => {
  const environment = adminEnvironment()
  const wrong = await worker.fetch(loginRequest('wrong-password'), environment)
  assert.equal(wrong.status, 401)
  assert.equal(wrong.headers.get('set-cookie'), null)
  assert.doesNotMatch(await wrong.text(), /correct-horse|session-secret/iu)

  const right = await worker.fetch(
    loginRequest(ADMIN_PASSWORD),
    environment,
    { now: () => new Date('2026-08-19T08:00:00.000Z') },
  )
  assert.equal(right.status, 303)
  assert.equal(right.headers.get('location'), '/admin')
  const setCookie = right.headers.get('set-cookie')
  assert.match(setCookie, /^__Secure-dsh_admin_session=v1\.\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43};/u)
  assert.match(setCookie, /HttpOnly/iu)
  assert.match(setCookie, /Secure/iu)
  assert.match(setCookie, /SameSite=Strict/iu)
  assert.match(setCookie, /Path=\/admin/iu)
  assert.match(setCookie, /Max-Age=28800/iu)
  assert.doesNotMatch(setCookie, /correct-horse|h8vr_uv|session-secret/iu)

  const second = await worker.fetch(
    loginRequest(ADMIN_PASSWORD),
    environment,
    { now: () => new Date('2026-08-19T08:00:00.000Z') },
  )
  assert.equal(second.status, 303)
  assert.notEqual(second.headers.get('set-cookie'), setCookie)
})

test('authenticated admin page is dependency-free and protected by strict browser headers', async () => {
  const environment = adminEnvironment()
  const cookie = await authenticatedCookie(environment)
  const response = await worker.fetch(adminRequest('/admin', {
    headers: { cookie },
  }), environment, { now: () => new Date('2026-08-19T08:01:00.000Z') })

  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/html/iu)
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/iu)
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/iu)
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/iu)
  assert.equal(response.headers.get('x-frame-options'), 'DENY')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  const body = await response.text()
  assert.match(body, /产品数据看板/u)
  assert.match(body, /下载按钮点击/u)
  assert.match(body, /日活跃实例/u)
  assert.match(body, /周活跃实例/u)
  assert.match(body, /月活跃实例/u)
  assert.match(body, /累计安装实例/u)
  assert.match(body, /最近 400 个 UTC 日/u)
  assert.match(body, /滚动 30 日 MAU 趋势/u)
  assert.match(body, /DAU \/ MAU 粘性/u)
  assert.match(body, /应用内更新漏斗/u)
  assert.match(body, /拓展坞漏斗/u)
  assert.match(body, /D1 留存率/u)
  assert.match(body, /D7 留存率/u)
  assert.match(body, /D30 留存率/u)
  assert.match(body, /用户使用时长/u)
  assert.match(body, /性价比模式使用/u)
  assert.match(body, /4\.0 功能健康/u)
  assert.match(body, /Agent Team 开启成功/u)
  assert.match(body, /局域网访问开启成功/u)
  assert.match(body, /\/admin\/dashboard\.js/u)
  assert.doesNotMatch(body, /https:\/\/(?:cdn|fonts|unpkg|jsdelivr)\./iu)
  assert.doesNotMatch(body, /correct-horse|session-secret/iu)
})

test('admin summary returns only bounded aggregate queries for a signed session', async () => {
  const database = new FakeDatabase({
    queryResults: [
      { results: [{ total: 42 }] },
      { results: [{ day: '2026-08-19', count: 9 }] },
      { results: [{ countryCode: 'CN', count: 21 }] },
      { results: [{ source: 'hero', count: 20 }] },
      { results: [{ version: '2.5.0', count: 42 }] },
      { results: [{ total: 16 }] },
      { results: [{ surface: 'settings', count: 7 }] },
       { results: [{ event: 'app_launch', count: 16 }] },
       { results: [{ event: 'value_mode_call', outcome: 'started', detail: 'controller', count: 4 }] },
       { results: [{ dau: 8, previousDau: 4, wau: 17, previousWau: 10, mau: 31, previousMau: 25, totalInstallations: 45, activityStartedDay: '2026-08-01' }] },
      { results: [
        { day: '2026-08-18', count: 9 },
        { day: '2026-08-19', count: 0 },
      ] },
      { results: [
        { day: '2026-08-18', count: 29 },
        { day: '2026-08-19', count: 31 },
      ] },
      { results: [{ countryCode: 'CN', count: 21 }] },
      { results: [{ version: '3.0.2', count: 25 }] },
      { results: [{ event: 'update_completed', count: 9 }] },
      { results: [{ event: 'dock_opened', count: 12 }] },
      { results: [
        { cohortDay: '2026-08-18', cohortUsers: 10, retainedD1: 6, retainedD7: null, retainedD30: null },
        { cohortDay: '2026-08-10', cohortUsers: 20, retainedD1: 10, retainedD7: 5, retainedD30: null },
      ] },
      { results: [{ bucket: '5-30m', count: 8 }] },
    ],
  })
  const environment = adminEnvironment(database)
  const now = new Date('2026-08-19T08:00:00.000Z')
  const cookie = await authenticatedCookie(environment, now)
  const response = await worker.fetch(adminRequest('/admin/api/summary?days=30', {
    headers: { cookie },
  }), environment, { now: () => new Date('2026-08-19T08:02:00.000Z') })

  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^application\/json/iu)
  assert.deepEqual(await response.json(), {
     schema: 6,
    rangeDays: 30,
    generatedAt: '2026-08-19T08:02:00.000Z',
    analytics: { snapshotAt: null, sampleInterval: 1, mode: 'hourly-weighted-aggregate' },
    downloads: {
      totalClicks: 42,
      trend: [{ day: '2026-08-19', count: 9 }],
      countries: [{ countryCode: 'CN', count: 21 }],
      sources: [{ source: 'hero', count: 20 }],
      versions: [{ version: '2.5.0', count: 42 }],
    },
    desktop: {
      launches: 16,
      surfaces: [{ surface: 'settings', count: 7 }],
      events: [{ event: 'app_launch', count: 16 }],
    },
    valueMode: {
      usage: [{ event: 'value_mode_call', outcome: 'started', detail: 'controller', count: 4 }],
      summary: {
        main: { started: 0, success: 0, failure: 0, cancelled: 0 }, subagent: { started: 0, success: 0, failure: 0, cancelled: 0 },
        strategies: { saving: 0, balanced: 0, stronger: 0, unknown: 0 }, guide: { shown: 0, completed: 0, dismissed: 0, failed: 0 },
        legacyStarted: 0, failureRate: null, guideCompletionRate: null,
        definition: 'Failure / (success + failure); cancellations and unfinished or legacy starts excluded. Guide completion is completed/shown event counts, not a user cohort.',
      },
    },
    active: {
      asOfDay: '2026-08-19',
      definition: 'app_launch',
      windows: { dauDays: 1, wauDays: 7, mauDays: 30, timezone: 'UTC', currentDayPartial: true },
      dau: 8,
      wau: 17,
      mau: 31,
      previous: { dau: 4, wau: 10, mau: 25 },
      stickiness: { dauToMau: 25.81, wauToMau: 54.84 },
      coverage: { from: '2026-08-01', to: '2026-08-19', days: 19 },
      totalInstallations: 45,
      totalInstallationsWindowDays: 400,
      dailyTrend: [
        { day: '2026-08-18', count: 9 },
        { day: '2026-08-19', count: 0 },
      ],
      mauTrend: [
        { day: '2026-08-18', count: 29 },
        { day: '2026-08-19', count: 31 },
      ],
      countries: [{ countryCode: 'CN', count: 21 }],
      versions: [{ version: '3.0.2', count: 25 }],
    },
    funnels: {
      updates: [{ event: 'update_completed', count: 9 }],
      dock: [{ event: 'dock_opened', count: 12 }],
    },
    retention: {
      d1: { cohortUsers: 30, retainedUsers: 16, rate: 53.33 },
      d7: { cohortUsers: 20, retainedUsers: 5, rate: 25 },
      d30: { cohortUsers: 0, retainedUsers: 0, rate: null },
      cohorts: [
        { cohortDay: '2026-08-18', cohortUsers: 10, retainedD1: 6, retainedD7: null, retainedD30: null },
        { cohortDay: '2026-08-10', cohortUsers: 20, retainedD1: 10, retainedD7: 5, retainedD30: null },
      ],
    },
    usage: {
      sessionDurations: [{ bucket: '5-30m', count: 8 }],
    },
  })
  assert.equal(database.queries.length, 20)
  assert.deepEqual(database.queries.slice(0, 9).map(query => query.values), Array.from({ length: 9 }, () => ['-29 days']))
  assert.deepEqual(database.queries[9].values, ['2026-08-19'])
  assert.deepEqual(database.queries[10].values, ['2026-08-19', '-29 days', '2026-08-19'])
  assert.deepEqual(database.queries[11].values, ['2026-08-19', '-29 days', '2026-08-19'])
  assert.deepEqual(database.queries.slice(12, 19).map(query => query.values), Array.from({ length: 7 }, () => ['-29 days']))
  assert.deepEqual(database.queries[19].values, [])
  for (const query of database.queries) {
    assert.doesNotMatch(query.sql, /ip|city|user.?agent|referrer|raw/iu)
  }
})

test('activity SQL uses stable installation actors and exact rolling windows', () => {
  const database = new DatabaseSync(':memory:')
  try {
    database.exec("CREATE TABLE product_installation_first_seen (installation_actor TEXT PRIMARY KEY, first_seen_day TEXT NOT NULL, first_version TEXT NOT NULL) WITHOUT ROWID; CREATE TABLE product_installation_daily (day TEXT NOT NULL, installation_actor TEXT NOT NULL, PRIMARY KEY (day, installation_actor)) WITHOUT ROWID;")
    const firstSeen = database.prepare('INSERT INTO product_installation_first_seen VALUES (?, ?, ?)')
    for (const [actor, day] of [
      ['actor-a', '2026-08-13'],
      ['actor-b', '2026-08-13'],
      ['actor-c', '2026-08-16'],
      ['actor-d', '2026-08-19'],
      ['actor-old', '2026-08-12'],
      ['actor-ancient', '2025-07-01'],
    ]) firstSeen.run(actor, day, '3.0.2')
    const daily = database.prepare('INSERT INTO product_installation_daily VALUES (?, ?)')
    for (const [day, actor] of [
      ['2026-08-12', 'actor-old'],
      ['2026-08-13', 'actor-a'],
      ['2026-08-13', 'actor-b'],
      ['2026-08-14', 'actor-a'],
      ['2026-08-16', 'actor-c'],
      ['2026-08-19', 'actor-a'],
      ['2026-08-19', 'actor-d'],
    ]) daily.run(day, actor)

    const headline = database.prepare(dashboardTest.ACTIVE_HEADLINE_SQL).get('2026-08-19')
    assert.deepEqual({
      dau: Number(headline.dau),
      wau: Number(headline.wau),
      mau: Number(headline.mau),
      totalInstallations: Number(headline.totalInstallations),
    }, { dau: 2, wau: 4, mau: 5, totalInstallations: 5 })
    assert.equal(Number(headline.previousDau), 0)
    assert.equal(Number(headline.previousWau), 1)
    assert.equal(Number(headline.previousMau), 0)
    assert.equal(headline.activityStartedDay, '2026-08-12')

    const bindings = ['2026-08-19', '-6 days', '2026-08-19']
    const dailyTrend = database.prepare(dashboardTest.ACTIVE_DAILY_TREND_SQL).all(...bindings)
    assert.deepEqual(dailyTrend.map(row => [row.day, Number(row.count)]), [
      ['2026-08-13', 2],
      ['2026-08-14', 1],
      ['2026-08-15', 0],
      ['2026-08-16', 1],
      ['2026-08-17', 0],
      ['2026-08-18', 0],
      ['2026-08-19', 2],
    ])

    const mauTrend = database.prepare(dashboardTest.ACTIVE_MAU_TREND_SQL).all(...bindings)
    assert.deepEqual(mauTrend.map(row => [row.day, Number(row.count)]), [
      ['2026-08-13', 3],
      ['2026-08-14', 3],
      ['2026-08-15', 3],
      ['2026-08-16', 4],
      ['2026-08-17', 4],
      ['2026-08-18', 4],
      ['2026-08-19', 5],
    ])
  } finally {
    database.close()
  }
})
test('retention cohort SQL distinguishes mature zero retention from immature cohorts', () => {
  const database = new DatabaseSync(':memory:')
  try {
    database.exec(`
      CREATE TABLE product_installation_first_seen (
        installation_actor TEXT PRIMARY KEY,
        first_seen_day TEXT NOT NULL,
        first_version TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE product_installation_daily (
        day TEXT NOT NULL,
        installation_actor TEXT NOT NULL,
        PRIMARY KEY (day, installation_actor)
      ) WITHOUT ROWID;
      INSERT INTO product_installation_first_seen VALUES
        ('actor-a', date('now', '-31 days'), '3.0.2'),
        ('actor-b', date('now', '-31 days'), '3.0.2'),
        ('actor-c', date('now', '-8 days'), '3.0.2'),
        ('actor-d', date('now', '-1 day'), '3.0.2');
      INSERT INTO product_installation_daily VALUES
        (date('now', '-30 days'), 'actor-a'),
        (date('now', '-24 days'), 'actor-a'),
        (date('now', '-1 day'), 'actor-a'),
        (date('now', '-7 days'), 'actor-c');
    `)
    const rows = database.prepare(dashboardTest.RETENTION_COHORTS_SQL).all('-89 days')
    assert.deepEqual(rows.map(({ cohortUsers, retainedD1, retainedD7, retainedD30 }) => ({
      cohortUsers: Number(cohortUsers),
      retainedD1: retainedD1 === null ? null : Number(retainedD1),
      retainedD7: retainedD7 === null ? null : Number(retainedD7),
      retainedD30: retainedD30 === null ? null : Number(retainedD30),
    })), [
      { cohortUsers: 1, retainedD1: null, retainedD7: null, retainedD30: null },
      { cohortUsers: 1, retainedD1: 1, retainedD7: 0, retainedD30: null },
      { cohortUsers: 2, retainedD1: 1, retainedD7: 1, retainedD30: 1 },
    ])
  } finally {
    database.close()
  }
})

test('admin API rejects invalid ranges and expired or tampered sessions', async () => {
  const environment = adminEnvironment()
  const issuedAt = new Date('2026-08-19T08:00:00.000Z')
  const cookie = await authenticatedCookie(environment, issuedAt)

  const invalidRange = await worker.fetch(adminRequest('/admin/api/summary?days=31', {
    headers: { cookie },
  }), environment, { now: () => new Date('2026-08-19T08:01:00.000Z') })
  assert.equal(invalidRange.status, 400)

  const tampered = await worker.fetch(adminRequest('/admin/api/summary?days=30', {
    headers: { cookie: `${cookie}x` },
  }), environment, { now: () => new Date('2026-08-19T08:01:00.000Z') })
  assert.equal(tampered.status, 401)

  const expired = await worker.fetch(adminRequest('/admin/api/summary?days=30', {
    headers: { cookie },
  }), environment, { now: () => new Date('2026-08-20T08:01:00.000Z') })
  assert.equal(expired.status, 401)
})

test('admin logout clears the scoped session cookie', async () => {
  const environment = adminEnvironment()
  const cookie = await authenticatedCookie(environment)
  const response = await worker.fetch(adminRequest('/admin/logout', {
    method: 'POST',
    headers: { cookie },
  }), environment)
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/admin')
  assert.match(response.headers.get('set-cookie'), /__Secure-dsh_admin_session=;/u)
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/iu)
})
