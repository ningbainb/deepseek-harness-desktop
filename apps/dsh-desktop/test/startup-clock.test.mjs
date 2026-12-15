import test from 'node:test'
import assert from 'node:assert/strict'
import { createFrameClock } from '../src/ui/voyage/clock.mjs'
import { passFrame } from '../src/ui/voyage/crossing.mjs'

test('the same timeline drives the foreground and the sky across refresh rates', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const sample = createFrameClock()
    const front = [], sky = []
    for (let i=0; i<hz*3; i++) {
      const time = 532.7 + i*1000/hz
      const due = sample(time)
      if (due) front.push(time)
      if (due === 2) sky.push(time)
    }
    assert.equal(front.length, 180, `foreground at ${hz} Hz`)
    assert.equal(sky.length, 90, `sky at ${hz} Hz`)
    for (const [times, rate] of [[front,60],[sky,30]]) {
      const maxGap = Math.ceil(hz/rate)*1000/hz + .01
      assert.ok(times.slice(1).every((t,i) => t-times[i] <= maxGap))
    }
  }
})

test('the near whale reaches all 42 poses once before the cover, even partway through a display cycle', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const clock = createFrameClock()
    const frames = []
    let start
    for (let i=0; i<hz*2 && frames.length<43; i++) {
      if (!clock(627.3 + i*1000/hz) || i < 17) continue
      start ??= clock.time
      frames.push(passFrame((clock.time-start)/1000))
    }
    assert.deepEqual(frames, Array.from({ length: 43 }, (_, i) => i), 'display '+hz+' Hz')
  }
  assert.equal(passFrame(.617), 37)
  assert.equal(passFrame(1.1), 42)
})

test('a delayed frame skips obsolete work and does not create a catch-up burst', () => {
  const sample = createFrameClock()
  assert.deepEqual([0,8,16.66,25,33.3,4012,4013,4016.6,4033].map(sample), [2,0,1,0,2,2,0,1,2])
  assert.deepEqual([5000,5000,5017,5033].map(sample), [2,0,1,2])
})

test('waiting uses a 15 Hz budget across refresh rates and a wake keeps the original timeline', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const sample = createFrameClock()
    const frames = []
    for (let i = 0; i < hz * 4; i++) {
      const due = sample(20 + i * 1000 / hz, true)
      if (due) frames.push(due)
    }
    assert.deepEqual(frames, Array(60).fill(2))
    assert.ok(sample(4020))
    assert.ok(sample(4037))
    assert.equal(sample(4038), 0)
    assert.equal(sample(4040, true), 0)
    assert.equal(sample(12020, true), 2)
    assert.equal(sample(12021, true), 0)
  }
})
