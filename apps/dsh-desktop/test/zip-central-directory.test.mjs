import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { inspectManagedGitZip } from '../src/managed-git.mjs'
import { inspectPresetZip } from '../src/presets/preset-archive.mjs'
import { readZipCentralEntries, readZipChunks, zipCentralEntries } from '../src/zip-central-directory.mjs'

const testFormat = {
  label: 'fixture ZIP', missingDirectory: 'missing fixture directory',
  unsupportedZip64: 'ZIP64 fixture', unsupportedEncoding: 'unsupported fixture encoding', forbiddenFlags: 0x0001,
}

test('an end record signature inside a ZIP comment does not hide the real directory', () => {
  const archive = Buffer.from(zipSync({ 'readme.txt': strToU8('Read me.') }))
  const comment = Buffer.alloc(27)
  comment.writeUInt32LE(0x06054b50, 1)
  archive.writeUInt16LE(comment.length, archive.length - 2)
  const entries = [...zipCentralEntries(Buffer.concat([archive, comment]), 10, testFormat)]
  assert.deepEqual(entries.map(entry => entry.rawName.toString('utf8')), ['readme.txt'])
})

test('file-backed directory reading handles short reads and preserves absolute entry offsets', async () => {
  const files = Object.fromEntries(Array.from({ length: 1_400 }, (_, i) => [`root/file-${i}.txt`, new Uint8Array([1])]))
  const archive = Buffer.from(zipSync(files, { level: 0 }))
  const reads = []
  const handle = {
    async read(buffer, offset, length, position) {
      reads.push(position)
      const bytesRead = Math.min(length, 4096)
      return { bytesRead: archive.copy(buffer, offset, position, position + bytesRead) }
    },
  }
  const expected = [...zipCentralEntries(archive, 2_000, testFormat)]
  const actual = [...await readZipCentralEntries(handle, archive.length, 2_000, testFormat, { maxDirectoryBytes: 1024 * 1024 })]
  assert.deepEqual(actual, expected)
  assert.ok(actual[0].centralOffset < archive.length - 65_557)
  assert.ok(Math.min(...reads) >= actual[0].centralOffset)
  await assert.rejects(readZipCentralEntries(handle, archive.length, 2_000, testFormat, {
    maxDirectoryBytes: 64,
  }), /directory exceeds its size limit/u)
})

test('managed releases accept explicit directory records while presets require file records', () => {
  const archive = zipSync({
    'docs/': [new Uint8Array(), { attrs: 0x10, level: 0 }],
    'docs/readme.txt': strToU8('Read me.'),
  })
  assert.deepEqual(inspectManagedGitZip(archive).map(({ name, directory }) => ({ name, directory })), [
    { name: 'docs/', directory: true },
    { name: 'docs/readme.txt', directory: false },
  ])
  assert.throws(() => inspectPresetZip(archive), { name: 'TypeError', message: 'preset archive path traversal is not allowed: docs/' })
})

test('payload chunks continue from short reads without passing the end of the requested range', async () => {
  const bytes = Buffer.from('prefix payload suffix')
  const reads = []
  const handle = {
    async read(buffer, offset, length, position) {
      reads.push([position, length])
      return { bytesRead: bytes.copy(buffer, offset, position, position + Math.min(2, length)) }
    },
  }
  const chunks = []
  for await (const chunk of readZipChunks(handle, { start: 7, length: 7, chunkBytes: 3 })) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(), 'payload')
  assert.deepEqual(reads, [[7, 3], [9, 3], [11, 3], [13, 1]])
})

test('payload chunks do not yield bytes after cancellation during a pending file read', async () => {
  const controller = new AbortController()
  const reason = new Error('fixture cancelled')
  const handle = {
    async read() {
      controller.abort(reason)
      return { bytesRead: 1 }
    },
  }
  const chunks = readZipChunks(handle, { length: 2, signal: controller.signal })
  await assert.rejects(chunks.next(), reason)
})

test('an incomplete archive reports the error of the selected reader', () => {
  const shortInput = Buffer.from('incomplete')
  assert.throws(() => inspectManagedGitZip(shortInput), { name: 'TypeError', message: 'managed Git ZIP is missing a central directory' })
  assert.throws(() => inspectPresetZip(shortInput), { name: 'TypeError', message: 'preset archive is missing a ZIP central directory' })
})
