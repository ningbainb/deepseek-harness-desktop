import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const file = await readFile(new URL('../src/ui/voyage/maid.bin', import.meta.url))
const base = 4 + file.readUInt32LE(0)
const model = JSON.parse(file.toString('utf8', 4, base))
const { joints, body, face, clips } = model

function block(Type, offset, count) {
  assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset % 4 === 0)
  assert.ok(Number.isSafeInteger(count) && count > 0)
  assert.ok(base + offset + count * Type.BYTES_PER_ELEMENT <= file.length)
  return new Type(file.buffer, file.byteOffset + base + offset, count)
}

test('the V3 rig uses its elbow, knee, hair tip and tie joints on both sides', () => {
  assert.equal(model.studioVersion, 3)
  assert.equal(joints.length, 41)
  for (const [index, joint] of joints.entries()) {
    assert.ok(Number.isInteger(joint.parent) && joint.parent >= -1 && joint.parent < index, joint.name)
    assert.equal(joint.inverseBindMatrix.length, 16)
    assert.ok(joint.inverseBindMatrix.every(Number.isFinite))
  }
  const weighted = new Set()
  for (const mesh of [body, face]) {
    const ids = block(Uint8Array, mesh.joints, mesh.vertexCount * 4)
    const weights = block(Uint8Array, mesh.weights, ids.length)
    for (let i = 0; i < ids.length; i += 4) {
      let sum = 0
      for (let k = i; k < i + 4; k++) {
        assert.ok(ids[k] < joints.length)
        if (weights[k]) weighted.add(joints[ids[k]].name)
        sum += weights[k]
      }
      assert.equal(sum, 255)
    }
  }
  for (const name of ['Elbow', 'Knee', 'HairTip', 'Tie']) {
    for (const side of ['L', 'R']) assert.ok(weighted.has(name + '_' + side), name + '_' + side)
  }
})

test('packed geometry, facial offsets and four animation clips decode without gaps or overlaps', () => {
  let cursor = 0
  function read(Type, offset, count) {
    assert.equal(offset, cursor)
    const values = block(Type, offset, count)
    cursor += Math.ceil(values.byteLength / 4) * 4
    return values
  }
  assert.equal(face.morphs.length, 4)
  for (const mesh of [body, face]) {
    const xyz = mesh.vertexCount * 3
    const position = read(Int16Array, mesh.position, xyz)
    if (mesh === body) assert.ok(position.some((v, i) => i % 3 === 1 && v / 16384 > 1.8))
    read(Int8Array, mesh.normal, xyz)
    read(Uint8Array, mesh.color, xyz)
    read(Uint8Array, mesh.joints, mesh.vertexCount * 4)
    read(Uint8Array, mesh.weights, mesh.vertexCount * 4)
    assert.equal(mesh.indexCount % 3, 0)
    assert.ok(read(Uint16Array, mesh.indices, mesh.indexCount).every(i => i < mesh.vertexCount))
    for (const offset of mesh.morphs) assert.ok(read(Int16Array, offset, xyz).some(v => v !== 0))
  }
  assert.deepEqual(Object.keys(clips).sort(), ['Idle', 'Jump', 'Run', 'Wave'])
  for (const { frames, duration, rotations, hips } of Object.values(clips)) {
    assert.ok(Number.isInteger(frames) && frames > 1 && duration > 0)
    const q = read(Int16Array, rotations, frames * joints.length * 4)
    for (let i = 0; i < q.length; i += 4) {
      assert.ok(Math.abs(Math.hypot(q[i], q[i + 1], q[i + 2], q[i + 3]) / 32767 - 1) < .0001)
    }
    assert.ok(read(Float32Array, hips, frames * 3).every(Number.isFinite))
  }
  assert.equal(base + cursor, file.length)
})
