import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const maxBytes = 24 * 1024
const file = 'wide-field.txt'
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex')

// Place a four-byte character near a page boundary and include JSON escapes.
export const wideField = {
  path: file,
  text: 'x'.repeat(maxBytes - 3) + '\u{20000} "引文"\\\n' + 'y'.repeat(44 * 1024) + '\t完',
}

/** Drive tool calls from the replies already visible to the fixture provider. */
export function nextFieldCalls(toolResult) {
  const batch = toolResult('call_field_batch')
  if (!batch) return [{
    id: 'call_field_batch', name: 'fast_read_files', args: { files: [{ path: 'sample.ts' }, { path: file }] },
  }]
  assert.equal(batch.spilled, true)
  const refId = batch.ref?.refId
  assert.ok(typeof refId === 'string' && refId.startsWith('ref://'))

  const projection = toolResult('call_field_projection')
  if (!projection) return [
    { id: 'call_field_projection', name: 'fast_result', args: { action: 'page', refId, fields: ['path'] } },
    { id: 'call_field_overflow', name: 'fast_result', args: { action: 'page', refId, equals: { path: file }, maxBytes: 65536 } },
  ]
  assert.equal(projection.complete, true)
  assert.deepEqual(projection.items.map(row => Object.keys(row)), [['path'], ['path']])
  assert.deepEqual(projection.items.map(row => row.path), ['sample.ts', file])
  const overflow = toolResult('call_field_overflow')
  assert.equal(overflow.error, 'row-exceeds-max-bytes')
  assert.equal(overflow.rowIndex, 1, 'recovery must identify the unfiltered row')

  let start = 0
  const chunks = []
  for (let index = 0; index < 4; index++) {
    const id = 'call_field_part_' + index
    const part = toolResult(id)
    if (!part) return [{ id, name: 'fast_result', args: {
      action: 'field', refId, rowIndex: overflow.rowIndex, field: 'content', maxBytes,
      ...(index === 0 ? {} : { start }),
    } }]
    assert.equal(part.ok, true)
    assert.equal(part.encoding, 'text')
    assert.ok(typeof part.text === 'string' && part.text.length > 0 && part.text.isWellFormed())
    assert.ok(Buffer.byteLength(JSON.stringify(part.text)) <= maxBytes, 'encoded text must fit the requested page')
    chunks.push(part.text)
    start += part.text.length
    if (part.complete) {
      assert.equal(part.nextStart, null)
      assert.ok(chunks.length > 1, 'the 64 KiB field was read across multiple tool calls')
      assert.equal(hash(chunks.join('')), hash(wideField.text), 'field chunks must reproduce the complete UTF-8 file')
      return []
    }
    assert.equal(part.nextStart, start, 'the next cursor must advance by the delivered UTF-16 units')
  }
  throw new Error('The fixture field did not finish within four pages')
}
