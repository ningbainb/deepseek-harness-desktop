import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync, unzipSync } from 'fflate'
import { UtilityWorker } from '../src/worker.ts'

const encode = text => new TextEncoder().encode(text)
const decode = bytes => new TextDecoder().decode(bytes)

function parser(t) {
  const worker = new UtilityWorker()
  t.after(() => worker.dispose())
  return work => worker.run(work, new AbortController().signal)
}

test('ZIP Worker round-trips Chinese file names, regular files and empty directories', async t => {
  const run = parser(t)
  const packed = await run({ kind: 'zip', name: '归档.zip', files: [
    { path: '一层' }, { path: '一层/文件.txt', bytes: encode('你好') }, { path: '一层/空目录' },
    { path: '零字节.txt', bytes: new Uint8Array() }, { path: '__proto__', bytes: encode('legitimate filename') },
  ] })
  const result = await run({ kind: 'unzip', bytes: packed.files[0].bytes, encoding: 'auto' })
  const entries = new Map(result.files.map(file => [file.path, file.bytes]))
  assert.equal(entries.size, 5)
  assert.equal(decode(entries.get('一层/文件.txt')), '你好')
  assert.equal(entries.get('一层/空目录'), undefined)
  assert.equal(entries.get('零字节.txt').length, 0)
  assert.equal(decode(entries.get('__proto__')), 'legitimate filename')
})

test('ZIP Worker supports unflagged GB18030 names and rejects unsafe entries', async t => {
  const run = parser(t)
  const legacy = zipSync({ 'xxxx.txt': encode('content') })
  const dummy = encode('xxxx.txt')
  const chinese = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4, 0x2e, 0x74, 0x78, 0x74])
  let replaced = 0
  for (let i = 0; i < legacy.length - dummy.length; i++) {
    if (!dummy.every((byte, j) => legacy[i + j] === byte)) continue
    legacy.set(chinese, i)
    replaced++
  }
  assert.equal(replaced, 2)
  for (const encoding of ['auto', 'gb18030']) {
    const result = await run({ kind: 'unzip', bytes: Uint8Array.from(legacy), encoding })
    assert.deepEqual(result.files.map(file => file.path), ['中文.txt'])
  }
  const timestampOnly = zipSync({ 'old.txt': [encode('text'), { extra: { 0x000d: new Uint8Array(12) } }] })
  const withUnixTimes = await run({ kind: 'unzip', bytes: Uint8Array.from(timestampOnly), encoding: 'auto' })
  assert.equal(decode(withUnixTimes.files[0].bytes), 'text')
  const invalid = [
    { '../escape.txt': encode('escape') },
    { 'C:\\escape.txt': encode('drive') },
    { 'x/NUL.txt': encode('device') },
    { 'Name.txt': encode('one'), 'name.txt': encode('two') },
    { folder: encode('file'), 'folder/child': encode('conflict') },
    { link: [encode('target.txt'), { os: 3, attrs: 0o120777 << 16 }] },
    { link: [encode('placeholder'), { extra: { 0x000d: new Uint8Array(25) } }] },
  ]
  for (const files of invalid) {
    const bytes = Uint8Array.from(zipSync(files))
    await assert.rejects(run({ kind: 'unzip', bytes, encoding: 'auto' }), /filename|Unsafe|Conflicting|special/iu)
  }
  const damaged = Uint8Array.from(zipSync({ a: encode('original') }, { level: 0 }))
  damaged[31] ^= 1
  await assert.rejects(run({ kind: 'unzip', bytes: damaged, encoding: 'auto' }), /CRC|signature/iu)
})

test('EPUB has editable chapter XHTML and treats user markup as literal text', async t => {
  const run = parser(t)
  const { files } = await run({ kind: 'epub', name: '电子书.epub', book: {
    title: '中文电子书', author: '作者', language: 'zh-CN', chapters: [
      { title: '第一章 & 内容', body: '正文\n\n<img src="https://invalid.example/image"> & 内容。' },
      { title: '第二章', body: '结束。' },
    ],
  } })
  const bytes = files[0].bytes
  const first = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(first.getUint32(0, true), 0x04034b50)
  assert.equal(first.getUint16(8, true), 0)
  assert.equal(decode(bytes.subarray(30, 38)), 'mimetype')
  const entries = unzipSync(bytes)
  assert.equal(decode(entries.mimetype), 'application/epub+zip')
  assert.match(decode(entries['META-INF/container.xml']), /rootfile/u)
  assert.match(decode(entries['OEBPS/content.opf']), /中文电子书/u)
  const chapter = decode(entries['OEBPS/chapter-1.xhtml'])
  const unicode = chapter.replace(/&#x([0-9a-f]+);/giu, (_character, hex) => String.fromCodePoint(parseInt(hex, 16)))
  assert.match(unicode, /<p>正文<\/p>/u)
  assert.match(chapter, /&lt;img /u)
  assert.doesNotMatch(chapter, /<img /u)
})

test('QR reader reuses the local WASM and returns only literal decoded data', async t => {
  const run = parser(t)
  const text = '二维码 https://invalid.example/unknown'
  const generated = await run({ kind: 'qr-generate', text, name: '二维码.png' })
  const signature = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]
  assert.deepEqual([...generated.files[0].bytes.subarray(0, 8)], signature)
  const image = generated.files[0].bytes
  const oversized = image.slice()
  new DataView(oversized.buffer).setUint32(16, 9000)
  await assert.rejects(run({ kind: 'qr-recognize', bytes: oversized }), /dimensions/u)
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await run({ kind: 'qr-recognize', bytes: image.slice() })
    assert.deepEqual(result, { files: [], decoded: [text] })
  }
})
