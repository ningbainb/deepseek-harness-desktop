import assert from 'node:assert/strict'
import test from 'node:test'
import { decisionForPrivacyHost } from '../src/runtime-privacy-egress-guard.mjs'
import { defaultPrivacyPolicy } from '../src/runtime-privacy-policy.mjs'

test('default privacy permits model, update, and plugin destinations while suppressing telemetry', () => {
  const config = defaultPrivacyPolicy()
  for (const host of ['api.deepseek.com', 'gateway.example.test', 'github.com', 'release-assets.githubusercontent.com', 'registry.npmjs.org', 'registry.npmmirror.com']) {
    assert.deepEqual(decisionForPrivacyHost(host, config), { blocked: false, detailCode: 'permitted' }, host)
  }
  assert.deepEqual(decisionForPrivacyHost('dsh-otel-collector.deepseeksvc.com', config),
    { blocked: true, detailCode: 'telemetry-host' })
  assert.equal(config.network.subprocessProxyEnabled, false)
})

test('privacy decisions identify the same host with or without an authority port', () => {
  const config = defaultPrivacyPolicy()
  config.network.blockedHosts = ['*.metrics.invalid']
  assert.deepEqual(decisionForPrivacyHost('Collector.Metrics.Invalid.:8443', config),
    { blocked: true, detailCode: 'telemetry-host' })
  config.network.strictOfflineMode = true
  assert.equal(decisionForPrivacyHost('[::1]:43123', config).blocked, false)
  assert.equal(decisionForPrivacyHost('::1', config).blocked, false)
  assert.equal(decisionForPrivacyHost('example.invalid:443', config).blocked, true)
})

test('offline decisions consult provider hosts only when no rule has already decided', () => {
  const config = defaultPrivacyPolicy()
  let reads = 0
  const hosts = () => { reads++; return ['live-model.invalid'] }
  assert.equal(decisionForPrivacyHost('unlisted.invalid', config, hosts).blocked, false)
  config.network.strictOfflineMode = true
  assert.equal(decisionForPrivacyHost('127.0.0.1', config, hosts).blocked, false)
  assert.equal(decisionForPrivacyHost('sdk.sentry.io', config, hosts).blocked, true)
  assert.equal(reads, 0)
  assert.equal(decisionForPrivacyHost('live-model.invalid', config, hosts).blocked, false)
  assert.equal(reads, 1)
})
