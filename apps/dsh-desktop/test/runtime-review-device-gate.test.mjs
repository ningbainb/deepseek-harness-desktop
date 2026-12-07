import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  consumeRuntimeReviewDeviceGate, createDesktopReviewDeviceGate, RUNTIME_REVIEW_DEVICE_GATE_ENV,
} from '../src/runtime-review-device-gate.mjs'

function consume(value) {
  const environment = { [RUNTIME_REVIEW_DEVICE_GATE_ENV]: value, OTHER: 'preserved' }
  const canReview = consumeRuntimeReviewDeviceGate(environment)
  assert.deepEqual(environment, { OTHER: 'preserved' })
  return canReview
}

test('the device gate reads fresh idle and power state from Desktop main through a private socket', async t => {
  let battery = false
  let idleState = 'active'
  let idleReads = 0
  const gate = await createDesktopReviewDeviceGate({
    isOnBatteryPower: () => battery,
    getSystemIdleState(seconds) {
      assert.equal(seconds, 15)
      idleReads++
      return idleState
    },
  })
  t.after(() => gate.close())
  const canReview = consume(gate.value)

  assert.equal(await canReview(), false)
  idleState = 'idle'
  battery = true
  assert.equal(await canReview(), false)
  assert.equal(idleReads, 1)
  battery = false
  assert.equal(await canReview(), true)
  idleState = 'locked'
  assert.equal(await canReview(), true)
  idleState = 'unknown'
  assert.equal(await canReview(), false)
  await gate.close()
  assert.equal(await canReview(), false)
})

test('untrusted or unavailable device state defers review without reading native input for invalid tickets', async t => {
  let powerReads = 0
  const gate = await createDesktopReviewDeviceGate({
    isOnBatteryPower() { powerReads++; throw new Error('State unavailable') },
  })
  t.after(() => gate.close())
  const capability = JSON.parse(gate.value)
  capability.token = (capability.token.startsWith('0') ? '1' : '0') + capability.token.slice(1)
  for (const value of [undefined, '{', JSON.stringify(capability), JSON.stringify({ ...capability, address: 'untrusted' })]) {
    assert.equal(await consume(value)(), false)
  }
  assert.equal(powerReads, 0)
  assert.equal(await consume(gate.value)(), false)
  assert.equal(powerReads, 1)
})
