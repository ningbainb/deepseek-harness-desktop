import assert from 'node:assert/strict'
import test from 'node:test'
import { decisionForPrivacyHost } from '../src/runtime-privacy-egress-guard.mjs'
import { defaultPrivacyPolicy } from '../src/runtime-privacy-policy.mjs'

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
