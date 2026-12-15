import test from 'node:test'
import assert from 'node:assert/strict'

test('the armillary reprojects full bands without repeating trigonometry for each vertex', async t => {
  let calls = 0
  for (const key of ['sin', 'cos']) {
    const original = Math[key]
    t.mock.method(Math, key, value => {
      calls++
      return original(value)
    })
  }
  const { createArmillary } = await import('../src/ui/voyage/armillary.mjs?projection')
  const path = []
  const gradient = { addColorStop() {} }
  const ctx = {
    globalAlpha:1,
    createLinearGradient:() => gradient, createRadialGradient:() => gradient,
    setTransform() {}, clearRect() {}, save() {}, restore() {}, scale() {}, translate() {},
    rotate() {}, beginPath() {}, closePath() {}, moveTo() {}, fill() {}, fillRect() {},
    stroke() {}, drawImage() {},
    lineTo(x,y) { path.push(x,y) },
  }
  const previous = globalThis.document
  globalThis.document = { createElement:() => ({ getContext:() => ctx }) }
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  const render = createArmillary()
  function frame(time, progress, yaw) {
    path.length = 0
    calls = 0
    render(ctx,510,410,62,{ time, progress, yaw, pitch:.14, pulse:.3, arrival:-1 })
    assert.ok(path.length > 3200 && path.every(Number.isFinite))
    assert.ok(calls < 500, 'reuse fixed directions on both edges and all inlays')
    return path.slice()
  }
  const initial = frame(0,.08,0)
  const moved = frame(1,.72,.28)
  assert.equal(moved.length,initial.length)
  assert.notDeepEqual(moved,initial)
  assert.deepEqual(frame(0,.08,0),initial)
})
