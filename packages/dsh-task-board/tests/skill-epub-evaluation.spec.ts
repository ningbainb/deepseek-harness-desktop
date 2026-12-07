import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { expectedEpubEvaluationOutput, parseEpubEvaluationBook, parseEpubEvaluationToolArguments } from '../src/core/skill-epub-evaluation.ts'
import { gradeEpub, readEpubEvaluationOutput } from '../src/host/skill-epub-evaluation.ts'
import { realEpubPreview } from './fixtures/utility-epub.ts'

const book = { title: 'Field notes & 研究', author: 'Ada <Editor>', language: 'en-GB', chapters: [
  { title: 'Contents & context', body: 'Leave <tag> & symbols.\r\nKeep newline.\r\n\r\n\r\nPreserve paragraphs.' },
  { title: "Second 'entry'", body: '  Keep spaces.  ' },
] }
const expected = JSON.stringify({ title: 'Field notes & 研究', author: 'Ada <Editor>', language: 'en-GB', chapters: [
  { title: 'Contents & context', body: 'Leave <tag> & symbols.\nKeep newline.\n\nPreserve paragraphs.' },
  { title: "Second 'entry'", body: '  Keep spaces.  ' },
] })
const args = JSON.stringify({ operation: 'epub', filename: '研究.epub', book })

describe('EPUB grading from Utility Kit files', () => {
  const signal = AbortSignal.timeout(30_000)
  let codec: ReturnType<typeof realEpubPreview>
  let bytes: Uint8Array
  let files: Awaited<ReturnType<typeof codec.unpack>>

  beforeAll(async () => {
    codec = realEpubPreview()
    bytes = await codec.generate(book, undefined, signal)
    files = await codec.unpack(bytes, signal)
  })
  afterAll(async () => { await codec?.dispose() })

  it('reads metadata, spine order and literal chapter text from real XHTML and compares it to the independent reference', async () => {
    const reference = parseEpubEvaluationBook(JSON.stringify({ book }))
    expect(expectedEpubEvaluationOutput(reference!)).toBe(expected)
    expect(await gradeEpub(args, { ...codec, generate: async () => bytes }, signal, () => true))
      .toEqual({ output: expected, artifactDigest: createHash('sha256').update(bytes).digest('hex') })
  })

  it('uses the file contents when accepted tool arguments describe the correct book', async () => {
    const edited = { ...book, chapters: [{ title: 'Contents & context', body: 'Abridged.' }, book.chapters[1]!] }
    const abridged = await codec.generate(edited, undefined, signal)
    const result = await gradeEpub(args, { ...codec, generate: async () => abridged }, signal, () => true)
    expect(JSON.parse(result!.output).chapters).toEqual([
      { title: 'Contents & context', body: 'Abridged.' },
      { title: "Second 'entry'", body: '  Keep spaces.  ' },
    ])
    expect(result!.output).not.toBe(expected)
  })

  it('keeps chapter order as part of the verdict even when the package and navigation agree', async () => {
    const reversed = await codec.generate({ ...book, chapters: [...book.chapters].reverse() }, undefined, signal)
    const result = await gradeEpub(args, { ...codec, generate: async () => reversed }, signal, () => true)
    expect(JSON.parse(result!.output).chapters.map((chapter: { title: string }) => chapter.title))
      .toEqual(["Second 'entry'", 'Contents & context'])
    expect(result!.output).not.toBe(expected)
  })

  it.each([
    ['package root outside the archive', 'META-INF/container.xml', 'OEBPS/content.opf', '../content.opf'],
    ['missing manifest content', 'OEBPS/content.opf', 'chapter-2.xhtml', 'chapter-missing.xhtml'],
    ['duplicate reading-order reference', 'OEBPS/content.opf', 'idref="content_1_item_1"', 'idref="content_0_item_0"'],
    ['nav order inconsistent with the spine', 'OEBPS/toc.xhtml', 'href="chapter-1.xhtml"', 'href="chapter-2.xhtml"'],
    ['external nav target', 'OEBPS/toc.xhtml', 'href="chapter-1.xhtml"', 'href="https://invalid.example/chapter.xhtml"'],
    ['active content in a chapter', 'OEBPS/chapter-1.xhtml', '</body>', '<script>void 0</script></body>'],
    ['external doctype in a chapter', 'OEBPS/chapter-1.xhtml', '<!DOCTYPE html>', '<!DOCTYPE html SYSTEM "about:blank">'],
  ])('rejects %s in otherwise genuine book entries', (_label, path, from, to) => {
    const edited = files.map(entry => {
      if (entry.path !== path) return entry
      const source = new TextDecoder().decode(entry.bytes)
      expect(source).toContain(from)
      return { path, bytes: new TextEncoder().encode(source.replace(from, to)) }
    })
    expect(readEpubEvaluationOutput(edited)).toBeUndefined()
  })

  it('requires the uncompressed mimetype in the initial ZIP member before expanding entries', async () => {
    const corrupt = bytes.slice()
    new DataView(corrupt.buffer, corrupt.byteOffset, corrupt.byteLength).setUint16(8, 8, true)
    const unpack = vi.fn(codec.unpack)
    expect(await gradeEpub(args, { generate: async () => corrupt, unpack }, signal, () => true)).toBeUndefined()
    expect(unpack).not.toHaveBeenCalled()
  })

  it('drops output after the owner becomes unavailable during EPUB generation', async () => {
    let allowed = true
    const unpack = vi.fn(codec.unpack)
    const generate = async () => {
      allowed = false
      return bytes
    }
    expect(await gradeEpub(args, { generate, unpack }, signal, () => allowed)).toBeUndefined()
    expect(unpack).not.toHaveBeenCalled()
  })
})

it.each([
  { operation: 'zip', paths: ['data'] },
  { operation: 'epub', book, destination: 'unexpected' },
  { operation: 'epub', book, filename: '../notes.epub' },
  { operation: 'epub', book, filename: 'NUL.epub' },
  { operation: 'epub', book: { ...book, chapters: [...book.chapters, ...book.chapters, book.chapters[0]] } },
  { operation: 'epub', book: { ...book, language: 'en_GB' } },
  { operation: 'epub', book: { ...book, chapters: [{ title: 'Empty', body: ' ' }] } },
  { operation: 'epub', book: { ...book, chapters: [{ title: 'Large', body: '所'.repeat(4097) }] } },
])('rejects EPUB tool arguments outside the in-memory format (%#)', value => {
  expect(parseEpubEvaluationToolArguments(JSON.stringify(value))).toBeUndefined()
})
