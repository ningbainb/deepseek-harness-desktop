import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectDocument, readDocument } from '../src/index.ts'
import { ParseWorkerPool, runParseWorker } from '../src/host/worker.ts'
import { pdfWithStreams, SCAN_IMAGE } from './pdf-fixture.ts'

function workbookWithSheets(sheets: Array<{ name: string; rows: string; hidden?: boolean }>): Uint8Array {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const packageNs = 'http://schemas.openxmlformats.org/package/2006'
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  const parts: Record<string, Uint8Array> = {}
  const sheetNames: string[] = [], relationships: string[] = [], contentTypes: string[] = []
  for (const [index, sheet] of sheets.entries()) {
    const id = index + 1, part = `worksheets/sheet${id}.xml`
    sheetNames.push(`<sheet name="${sheet.name}" sheetId="${id}" r:id="rId${id}"${sheet.hidden ? ' state="hidden"' : ''}/>`)
    relationships.push(`<Relationship Id="rId${id}" Type="${rel}/worksheet" Target="${part}"/>`)
    contentTypes.push(`<Override PartName="/xl/${part}" ContentType="${types}.worksheet+xml"/>`)
    parts['xl/' + part] = strToU8(`<worksheet xmlns="${ns}"><sheetData>${sheet.rows}</sheetData></worksheet>`)
  }
  // Worksheet data can legally precede the relationship index in the ZIP.
  parts['[Content_Types].xml'] = strToU8(`<Types xmlns="${packageNs}/content-types"><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/>${contentTypes.join('')}</Types>`)
  parts['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageNs}/relationships"><Relationship Id="doc" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  parts['xl/workbook.xml'] = strToU8(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheetNames.join('')}</sheets></workbook>`)
  parts['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships xmlns="${packageNs}/relationships">${relationships.join('')}</Relationships>`)
  return zipSync(parts, { level: 0 })
}

let workspace: string

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-doc-parser-')))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('document parser worker', () => {
  it('extracts a Word document with Chinese paragraphs and a table', async () => {
    await writeFile(join(workspace, 'report.docx'), zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>季度报告</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>收入</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>甲方</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'),
    }))
    const result = await readDocument(workspace, 'report.docx')
    expect(result.metadata.format).toBe('docx')
    expect(result.markdown).toMatch(/季度报告/)
    expect(result.markdown).toMatch(/\|.*甲方.*\|.*42.*\|/)
  }, 15_000)

  it('exposes workbook names and extracts the selected sheet only', async () => {
    const rows = (label: string) => `<row r="1"><c r="A1" t="inlineStr"><is><t>${label}</t></is></c><c r="B1"><f>40+2</f><v>42</v></c></row>`
    await writeFile(join(workspace, 'workbook.xlsx'), workbookWithSheets([
      { name: '第一季度', rows: rows('表一明细') }, { name: '第二季度', rows: rows('表二明细') },
    ]))
    const result = await readDocument(workspace, 'workbook.xlsx', { sheet: '第二季度' })
    expect(result.metadata.sheets).toEqual(['第一季度', '第二季度'])
    expect(result.markdown).toContain('表二明细')
    expect(result.markdown).toContain('42')
    expect(result.markdown).toContain('=40+2')
    expect(result.markdown).not.toContain('表一明细')
  }, 15_000)

  it('preserves significant whitespace inside spreadsheet formula strings', async () => {
    const invoice = '"ACME  West\tOps"'
    const multiline = 'IF(1,"two\nlines","")'
    await writeFile(join(workspace, 'invoice.xlsx'), workbookWithSheets([{
      name: 'Invoice', rows: '<row r="1"><c r="A1"><f>' + invoice + '</f><v>0</v></c><c r="B1"><f>' + multiline + '</f><v>0</v></c></row>',
    }]))
    const { markdown } = await readDocument(workspace, 'invoice.xlsx')
    expect(markdown).toContain('=' + invoice)
    expect(markdown.replace(/^  /gmu, '')).toContain('=' + multiline)
  })

  it('charges the formula limit only to selected, visible Excel sheets', async () => {
    const details = Array.from({ length: 5001 }, (_, n) =>
      `<row r="${n + 1}"><c r="A${n + 1}"><f>1+2</f><v>3</v></c></row>`).join('')
    const sheets = [
      { name: 'Details', rows: details, hidden: false },
      { name: 'Summary', rows: '<row r="1"><c r="A1"><f>20+22</f><v>42</v></c></row>' },
    ]
    await writeFile(join(workspace, 'monthly.xlsx'), workbookWithSheets(sheets))
    const summary = await readDocument(workspace, 'monthly.xlsx', { sheet: 'Summary' })
    expect(summary.markdown).toContain('=20+22')
    expect(summary.markdown).not.toContain('=1+2')
    await expect(readDocument(workspace, 'monthly.xlsx', { sheet: 'Details' })).rejects.toThrow(/formula data exceeds/i)
    sheets[0].hidden = true
    await writeFile(join(workspace, 'monthly.xlsx'), workbookWithSheets(sheets))
    const visible = await readDocument(workspace, 'monthly.xlsx')
    expect(visible.markdown).toContain('=20+22')
    expect(visible.markdown).not.toContain('=1+2')
  }, 20_000)

  it('ignores formula data from unselected OpenDocument sheets', async () => {
    const row = (formula: string) => `<table:table-row><table:table-cell table:formula="of:=${formula}" office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell></table:table-row>`
    const content = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet>
      <table:table table:name="Details">${row('1+2').repeat(5001)}</table:table>
      <table:table table:name="Summary">${row('2+1')}</table:table>
      </office:spreadsheet></office:body></office:document-content>`
    await writeFile(join(workspace, 'monthly.ods'), zipSync({
      mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'), 'content.xml': strToU8(content),
    }, { level: 0 }))
    const result = await readDocument(workspace, 'monthly.ods', { sheet: 'Summary' })
    expect(result.markdown).toContain('of:=2+1')
    expect(result.markdown).not.toContain('of:=1+2')
  }, 20_000)

  it('extracts RTF text and filters credential-like values', async () => {
    await writeFile(join(workspace, 'report.rtf'), '{\\rtf1\\ansi Authorized report.\\par token=sample-token-value}')
    const result = await readDocument(workspace, 'report.rtf')
    expect(result.markdown).toContain('Authorized report.')
    expect(result.markdown).toContain('[REDACTED]')
    expect(result.markdown).not.toContain('sample-token-value')
  })

  it('extracts text from an OpenDocument package', async () => {
    const mime = 'application/vnd.oasis.opendocument.text'
    await writeFile(join(workspace, 'brief.odt'), zipSync({
      mimetype: [strToU8(mime), { level: 0 }],
      'content.xml': strToU8('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:h text:outline-level="1">项目方案</text:h><text:p>这是一段本地文档文字。</text:p></office:text></office:body></office:document-content>'),
    }))
    const result = await readDocument(workspace, 'brief.odt')
    expect(result.metadata.headings).toContain('项目方案')
    expect(result.markdown).toContain('这是一段本地文档文字。')
  })

  it('includes the speaker notes associated with a slide', async () => {
    const content = (name: string, text: string) => `<p:${name} xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:${name}>`
    await writeFile(join(workspace, 'slides.pptx'), zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'),
      'ppt/presentation.xml': strToU8('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'),
      'ppt/_rels/presentation.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'),
      'ppt/slides/slide1.xml': strToU8(content('sld', 'Quarterly review slide')),
      'ppt/slides/_rels/slide1.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>'),
      'ppt/notesSlides/notesSlide1.xml': strToU8(content('notes', 'Discuss additional risks.')),
    }))
    const result = await readDocument(workspace, 'slides.pptx', { pages: '1' })
    expect(result.metadata.pages).toBe(1)
    expect(result.markdown).toContain('Quarterly review slide')
    expect(result.markdown).toContain('Discuss additional risks.')
  })

  it('selects the requested PDF page and reports the original page count', async () => {
    await writeFile(join(workspace, 'pages.pdf'), pdfWithStreams([
      'BT /F1 12 Tf 10 100 Td (First page) Tj ET',
      'BT /F1 12 Tf 10 100 Td (Second page) Tj ET',
    ]))
    const result = await readDocument(workspace, 'pages.pdf', { pages: '2' })
    expect(result.metadata).toMatchObject({ format: 'pdf', pages: 2, scannedPdf: false })
    expect(result.markdown).toContain('Second page')
    expect(result.markdown).not.toContain('First page')
  })

  it('reports the absence of a text layer for a PDF', async () => {
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams(['0 0 1 1 re f']))
    await expect(inspectDocument(workspace, 'scan.pdf')).resolves.toMatchObject({ format: 'pdf', pages: 1, scannedPdf: true })
  })

  it('reads the requested PDF page when an earlier page is missing', async () => {
    await writeFile(join(workspace, 'incomplete.pdf'), pdfWithStreams([
      SCAN_IMAGE, '', 'BT /F1 12 Tf 10 100 Td (Readable third page) Tj ET',
    ], { missingPage: 2 }))
    await expect(readDocument(workspace, 'incomplete.pdf', { pages: '2' })).rejects.toThrow()
    await expect(readDocument(workspace, 'incomplete.pdf', { pages: '1' })).resolves.toMatchObject({
      markdown: expect.stringMatching(/^## Page 1\n\n.*no extractable text/i),
    })
    await expect(readDocument(workspace, 'incomplete.pdf', { pages: '3' })).resolves.toMatchObject({
      metadata: { format: 'pdf', pages: 3, scannedPdf: false }, markdown: '## Page 3\n\nReadable third page',
    })
  })

  it('describes a textless PDF page without classifying unexamined pages', async () => {
    await writeFile(join(workspace, 'mixed.pdf'), pdfWithStreams([
      SCAN_IMAGE, 'BT /F1 12 Tf 10 100 Td (Searchable text) Tj ET',
    ]))
    const result = await readDocument(workspace, 'mixed.pdf', { pages: '1' })
    expect(result.markdown).toMatch(/^## Page 1\n\n.*no extractable text/i)
    expect(result.markdown).not.toContain('Searchable text')
    expect(result.metadata.pages).toBe(2)
    expect(result.metadata.scannedPdf).toBeUndefined()
    await expect(inspectDocument(workspace, 'mixed.pdf')).resolves.toMatchObject({ pages: 2, scannedPdf: false })
    await writeFile(join(workspace, 'image-only.pdf'), pdfWithStreams([SCAN_IMAGE, SCAN_IMAGE]))
    await expect(readDocument(workspace, 'image-only.pdf', { pages: '1-2' })).resolves.toMatchObject({
      metadata: { pages: 2, scannedPdf: true },
    })
  })

  it('renders only the requested scan pages to bounded JPEG images', async () => {
    const { pages, totalPages } = await runParseWorker({ kind: 'pdf-vision', bytes: new Uint8Array(pdfWithStreams(['', SCAN_IMAGE])), pages: '2' })
    expect(totalPages).toBe(2)
    expect(pages).toHaveLength(1)
    expect(pages[0].pageNumber).toBe(2)
    expect([...pages[0].jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
    expect(pages[0].jpeg.byteLength).toBeLessThanOrEqual(200 * 1024)
    const image = await loadImage(Buffer.from(pages[0].jpeg))
    expect(image.height).toBe(1280)
    expect(image.width).toBeLessThanOrEqual(1280)
    const context = createCanvas(2, 2).getContext('2d')
    context.imageSmoothingEnabled = false
    context.drawImage(image, 0, 0, 2, 2)
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
    expect(red).toBeGreaterThan(220)
    expect(green).toBeLessThan(30)
    expect(blue).toBeLessThan(30)
  }, 15_000)

  it('rejects selections of more than four pages before rendering', async () => {
    await expect(runParseWorker({ kind: 'pdf-vision', bytes: new Uint8Array(pdfWithStreams(['', '', '', '', ''])), pages: '1-5' }))
      .rejects.toThrow(/at most 4 pages/i)
  })

  it('resolves a Chinese font through the local CMap assets across PDF pages', async () => {
    await writeFile(join(workspace, 'chinese.pdf'), pdfWithStreams([
      'BT /F1 12 Tf 10 100 Td <D6D0CEC4> Tj ET',
      'BT /F1 12 Tf 10 100 Td <B1A8B8E6> Tj ET',
    ], { chinese: true }))
    const result = await readDocument(workspace, 'chinese.pdf')
    expect(result.metadata.pages).toBe(2)
    expect(result.markdown).toContain('中文')
    expect(result.markdown).toContain('报告')
  })

  it('rejects a malformed PDF', async () => {
    await writeFile(join(workspace, 'broken.pdf'), '%PDF-1.4\nmalformed')
    await expect(readDocument(workspace, 'broken.pdf')).rejects.toThrow(/parse/i)
  })

  it('reports a protected PDF as unreadable without prompting for a password', async () => {
    await writeFile(join(workspace, 'protected.pdf'), pdfWithStreams([''], { encrypted: true }))
    await expect(readDocument(workspace, 'protected.pdf')).rejects.toThrow(/encrypted/i)
  })

  it('extracts webpage text while retaining code and stripping active content', async () => {
    const html = '<html><head><title>Parsing test</title></head><body><main><article><h1>Parsing test</h1><p>A descriptive main article paragraph about extracting public content. It is long enough to identify the main article.</p><pre><code class="language-js">const total = 1;</code></pre><script>notArticleContent()</script></article></main></body></html>'
    const result = await runParseWorker({ kind: 'web', html, url: 'https://example.com/article' })
    expect(result.markdown).toMatch(/```js\s+const total = 1;\s+```/u)
    expect(result.markdown).not.toContain('notArticleContent')
    expect(result.metadata).toMatchObject({ format: 'html', domain: 'example.com' })
  })

  it('does not start a parse after cancellation', async () => {
    const controller = new AbortController()
    controller.abort(new Error('caller cancelled'))
    await expect(runParseWorker({ kind: 'web', html: '<p>test</p>', url: 'https://example.com/' }, { signal: controller.signal })).rejects.toThrow('caller cancelled')
  })

  it('terminates a worker that did not respond before its deadline', async () => {
    // A warmed-up parser can legitimately finish this tiny input in under 1 ms.
    const pool = new ParseWorkerPool(new URL('../src/host/parse-worker.ts', import.meta.url))
    try {
      await expect(pool.run(
        { kind: 'web', html: '<p>test</p>', url: 'https://example.com/' },
        { timeoutMs: 1 },
      )).rejects.toThrow(/time limit/i)
      const recovered = await pool.run({ kind: 'web', html: '<article><p>Next request</p></article>', url: 'https://example.com/' })
      expect(recovered).toMatchObject({ markdown: expect.stringContaining('Next request') })
    } finally { await pool.close() }
  })
})
