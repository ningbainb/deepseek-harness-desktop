import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PDFDocument, PDFFont } from '@cantoo/pdf-lib'
import type { PDFiumDocument } from '@hyzyla/pdfium'
import { MAX_VISION_PAGES, type RenderedPdf } from '../core/types.ts'
import {
  MAX_IMAGE_PIXELS, MAX_MEDIA_FILES, MAX_MEDIA_OUTPUT_BYTES, MAX_MEDIA_PAGES,
  type ImageOutput, type MediaInput, type MediaJob, type MediaProduct, type MediaTransformation,
} from '../core/media-types.ts'
import { encodeCanvas, transformImage } from './media-image.ts'
import { splitPageSelection } from './normalize.ts'

type PdfJob = Extract<MediaJob, { kind: 'pdf' }>

function pdfProduct(filename: string, bytes: Uint8Array, pages: number): MediaProduct {
  return { filename, data: Uint8Array.from(bytes), measure: { bytes: bytes.byteLength, pages } }
}

function before(input: MediaInput, pages: number) {
  return { filename: input.name, measure: { bytes: input.bytes.byteLength, pages } }
}

function checkedPages(count: number): number {
  if (count < 1 || count > MAX_MEDIA_PAGES) throw new Error('The PDF page count is outside the supported range.')
  return count
}

function pageNumbers(selection: string | undefined, total: number): number[] {
  return selection
    ? [...splitPageSelection(selection, total) ?? []].sort((a, b) => a - b)
    : Array.from({ length: total }, (_, index) => index + 1)
}

function assertBatch(count: number): void {
  if (count < 1 || count > MAX_MEDIA_FILES) throw new Error('Select between 1 and 20 pages for this output.')
}

interface SystemFont {
  path: string
  postscriptName?: string
}

function systemFonts(): SystemFont[] {
  if (process.platform === 'win32') {
    const windows = process.env.SystemRoot || 'C:/Windows'
    const paths = ['simhei.ttf', 'simfang.ttf', 'simkai.ttf', 'simsun.ttf', 'malgun.ttf', 'meiryo.ttf']
      .map(name => ({ path: join(windows, 'Fonts', name) }))
    return [...paths,
      { path: join(windows, 'Fonts', 'msyh.ttc'), postscriptName: 'MicrosoftYaHei' },
      { path: join(windows, 'Fonts', 'simsun.ttc'), postscriptName: 'SimSun' }]
  }
  if (process.platform === 'darwin') {
    return [
      { path: '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' },
      { path: '/System/Library/Fonts/PingFang.ttc', postscriptName: 'PingFangSC-Regular' },
      { path: '/Library/Fonts/Arial Unicode.ttf' },
    ]
  }
  return [
    { path: '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', postscriptName: 'WenQuanYiZenHei' },
    { path: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', postscriptName: 'NotoSansCJKsc-Regular' },
    { path: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf' },
  ]
}

async function watermarkFont(document: PDFDocument, text: string): Promise<PDFFont | undefined> {
  const { StandardFonts } = await import('@cantoo/pdf-lib')
  if (/^[\x20-\x7e]+$/u.test(text)) return document.embedFont(StandardFonts.HelveticaBold)
  const engine = (await import('@pdf-lib/fontkit')).default
  document.registerFontkit({
    create(bytes, postscriptName) {
      const font = engine.create(bytes, postscriptName)
      const original = font.createSubset.bind(font)
      // Legacy Fontkit exposes both an internal encode(stream) and the
      // public streaming encoder. Expose only the documented contract.
      font.createSubset = () => {
        const subset = original()
        return {
          includeGlyph: subset.includeGlyph.bind(subset),
          encodeStream: subset.encodeStream.bind(subset),
          cff: (subset as { cff?: unknown }).cff,
        }
      }
      return font
    },
  })
  const glyphs = [...new Set(Array.from(text, character => character.codePointAt(0)!))]
  for (const { path, postscriptName } of systemFonts()) {
    try {
      const bytes = await readFile(path)
      const nativeFont = engine.create(bytes, postscriptName)
      if (!glyphs.every(glyph => nativeFont.characterSet.includes(glyph))) continue
      return await document.embedFont(bytes, { subset: true, postscriptName })
    } catch { /* Try the next installed font. */ }
  }
}

async function applyPageMark(document: PDFDocument, selected: readonly number[], text?: string): Promise<void> {
  const { degrees, rgb, StandardFonts } = await import('@cantoo/pdf-lib')
  const font = text === undefined ? await document.embedFont(StandardFonts.Helvetica) : await watermarkFont(document, text)
  let tile
  if (text !== undefined && !font) {
    // System font fallback keeps the watermark readable on hosts that only
    // provide bundled font collections unsupported by the subsetter.
    const { createCanvas } = await import('@napi-rs/canvas')
    const surface = createCanvas(840, 72)
    const drawing = surface.getContext('2d')
    drawing.font = '42px sans-serif'
    drawing.fillStyle = 'rgba(45, 45, 45, 1)'
    drawing.fillText(text, 2, 53, 836)
    const usedWidth = Math.max(4, Math.min(840, Math.ceil(drawing.measureText(text).width) + 4))
    const tight = createCanvas(usedWidth, 72)
    tight.getContext('2d').drawImage(surface, 0, 0)
    tile = await document.embedPng(tight.toBuffer('image/png'))
  }
  for (const number of selected) {
    const page = document.getPage(number - 1)
    const media = page.getMediaBox()
    const crop = page.getCropBox()
    const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y)
    const right = Math.min(media.x + media.width, crop.x + crop.width)
    const top = Math.min(media.y + media.height, crop.y + crop.height)
    if (right <= left || top <= bottom) throw new Error('PDF page has no visible area.')
    const angle = (page.getRotation().angle % 360 + 360) % 360
    const sideways = angle === 90 || angle === 270
    const width = sideways ? top - bottom : right - left
    const height = sideways ? right - left : top - bottom
    // Place marks in upright, bottom-left display coordinates, then map back
    // to PDF user space. /Rotate acts clockwise when the viewer paints it.
    const position = (x: number, y: number) => {
      if (angle === 90) return { x: right - y, y: bottom + x }
      if (angle === 180) return { x: right - x, y: top - y }
      if (angle === 270) return { x: left + y, y: top - x }
      return { x: left + x, y: bottom + y }
    }
    if (text === undefined) {
      const label = String(number)
      const size = Math.min(11, width / 6, height / 4)
      page.drawText(label, { font, size, rotate: degrees(angle),
        ...position((width - font!.widthOfTextAtSize(label, size)) / 2, Math.min(18, height / 4)) })
      continue
    }
    const size = Math.min(26, width / 26, height / 20)
    const labelWidth = font?.widthOfTextAtSize(text, size) ?? (tile!.width / tile!.height) * size * 1.65
    const actualSize = size * Math.min(1, width * 0.62 / labelWidth)
    const step = Math.ceil(Math.max(width / 3, labelWidth * (actualSize / size) + actualSize * 2))
    for (let row = 0; row < 5; row++) {
      const y = height / 13 + row * height / 6
      for (let x = width / 20 - (row % 2) * step / 4; x < width - step / 3; x += step) {
        const placement = { ...position(x, y), rotate: degrees(angle + 27), opacity: 0.18 }
        if (font) page.drawText(text, { ...placement, font, size: actualSize, color: rgb(0.23, 0.23, 0.23) })
        else page.drawImage(tile!, { ...placement, width: labelWidth * actualSize / size, height: actualSize * 1.65 })
      }
    }
  }
}

async function renderPage(document: PDFiumDocument, number: number, dpi: number, format: ImageOutput, quality = 90, edge = 7200) {
  const page = document.getPage(number - 1)
  try {
    const { originalWidth: width, originalHeight: height } = page.getOriginalSize()
    const scale = Math.min(dpi / 72, edge / Math.max(width, height), Math.sqrt(MAX_IMAGE_PIXELS / (width * height)))
    if (!Number.isFinite(scale) || scale <= 0 || Math.floor(Math.min(width, height)) * scale < 1) {
      throw new Error('PDF page has invalid dimensions.')
    }
    const image = await page.render({ scale, renderFormFields: true, render: async ({ data, width, height }) => {
      const sharp = await import('sharp').then(module => module.default, () => undefined)
      if (sharp) {
        const pipeline = sharp(data, { raw: { width, height, channels: 4 } })
        return (format === 'png' ? pipeline.png() : format === 'jpeg' ? pipeline.jpeg({ quality }) : pipeline.webp({ quality })).toBuffer()
      }
      const { createCanvas, ImageData } = await import('@napi-rs/canvas')
      const canvas = createCanvas(width, height)
      canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(data), width, height), 0, 0)
      return encodeCanvas(canvas, format, quality)
    } })
    return { data: Uint8Array.from(image.data), width: image.width, height: image.height,
      points: [width, height] as [number, number] }
  } finally {
    page.close()
  }
}

async function withPdfium<T>(bytes: Uint8Array, action: (document: PDFiumDocument) => Promise<T>): Promise<T> {
  const { PDFiumLibrary } = await import('@hyzyla/pdfium')
  const library = await PDFiumLibrary.init()
  try {
    const document = await library.loadDocument(bytes)
    try { return await action(document) } finally { document.destroy() }
  } finally {
    library.destroy()
  }
}

export async function renderVisionPages(bytes: Uint8Array, selection: string): Promise<RenderedPdf> {
  return withPdfium(bytes, async document => {
    const totalPages = document.getPageCount()
    if (totalPages < 1 || totalPages > 1000) throw new Error('The PDF page count is outside the supported range.')
    const selected = pageNumbers(selection, totalPages)
    if (!selected.length || selected.length > MAX_VISION_PAGES) throw new Error('Select at most four pages for PDF vision.')
    const pages: RenderedPdf['pages'] = []
    for (const pageNumber of selected) {
      let image
      for (const [edge, quality] of [[1280, 86], [1080, 76], [900, 64], [700, 55], [530, 45]] as const) {
        image = await renderPage(document, pageNumber, 216, 'jpeg', quality, edge)
        if (image.data.byteLength > 0 && image.data.byteLength <= 200 * 1024) break
      }
      if (!image || image.data.byteLength < 1 || image.data.byteLength > 200 * 1024 || image.width > 1280 || image.height > 1280) {
        throw new Error('The rendered PDF page exceeds the vision image limit.')
      }
      pages.push({ pageNumber, jpeg: image.data })
    }
    return { totalPages, pages }
  })
}

async function fromImages(job: PdfJob): Promise<MediaTransformation> {
  const { PDFDocument } = await import('@cantoo/pdf-lib')
  const document = await PDFDocument.create()
  const sources: MediaTransformation['before'] = []
  for (const input of job.inputs) {
    const image = await transformImage(input, { format: 'png' })
    const embedded = await document.embedPng(image.data)
    const shrink = Math.min(1, 1_440 / Math.max(embedded.width, embedded.height))
    const width = embedded.width * shrink
    const height = embedded.height * shrink
    document.addPage([width, height]).drawImage(embedded, { x: 0, y: 0, width, height })
    sources.push({ filename: input.name, measure: image.before })
  }
  return { before: sources, products: [pdfProduct('images.pdf', await document.save(), document.getPageCount())] }
}

async function toImages(input: MediaInput, { options }: PdfJob): Promise<MediaTransformation> {
  return withPdfium(input.bytes, async document => {
    const count = checkedPages(document.getPageCount())
    const selected = pageNumbers(options.pages, count)
    assertBatch(selected.length)
    const format = options.format ?? 'png'
    const products: MediaProduct[] = []
    let outputBytes = 0
    for (const number of selected) {
      const { data, width, height } = await renderPage(document, number, options.dpi ?? 216, format)
      outputBytes += data.byteLength
      if (outputBytes > MAX_MEDIA_OUTPUT_BYTES) throw new Error('Rendered images exceed the total output size limit.')
      products.push({ filename: 'page-' + number + '.' + format, data, measure: { bytes: data.byteLength, width, height } })
    }
    return { before: [before(input, count)], products }
  })
}

async function rasterCompressed(bytes: Uint8Array, target: number): Promise<Uint8Array | undefined> {
  const { PDFDocument } = await import('@cantoo/pdf-lib')
  return withPdfium(bytes, async source => {
    const count = checkedPages(source.getPageCount())
    if (count > 40) throw new Error('Raster compression supports at most 40 PDF pages.')
    for (const [dpi, quality] of [[150, 82], [110, 70], [85, 55], [65, 40]] as const) {
      const document = await PDFDocument.create()
      let subtotal = 0
      for (let number = 1; number <= count; number++) {
        const { data, points } = await renderPage(source, number, dpi, 'jpeg', quality)
        subtotal += data.byteLength
        if (subtotal > target) break
        const image = await document.embedJpg(data)
        document.addPage(points).drawImage(image, { x: 0, y: 0, width: points[0], height: points[1] })
      }
      if (document.getPageCount() === count) {
        const candidate = await document.save()
        if (candidate.byteLength <= target) return candidate
      }
    }
  })
}

async function transformSpecial(input: MediaInput, job: PdfJob): Promise<MediaTransformation> {
  const qpdf = await import('@arshad-shah/qpdf-wasm')
  const { operation, targetBytes, allowRasterization } = job.options
  const password = job.password
  if (operation === 'encrypt' || operation === 'decrypt') {
    if (!password) throw new Error('Enter the PDF password in the local conversation card.')
    try {
      const source = await qpdf.inspect(input.bytes, operation === 'decrypt' ? password : undefined)
      if (operation === 'encrypt' && source.encrypted) throw new Error('The source PDF is already encrypted.')
      if (operation === 'decrypt' && !source.encrypted) throw new Error('The source PDF is already unencrypted.')
      const pages = checkedPages(source.pageCount ?? 0)
      const result = operation === 'encrypt' ? await qpdf.encrypt(input.bytes, {
        userPassword: password, ownerPassword: randomBytes(32).toString('base64url'),
      }) : await qpdf.decrypt(input.bytes, password)
      return { before: [before(input, pages)], products: [pdfProduct(operation + '.pdf', result.bytes, pages)] }
    } catch {
      throw new Error(operation === 'decrypt'
        ? 'PDF decryption failed. Check that the file is encrypted and the password is correct.'
        : 'PDF encryption failed. Check that the source PDF is readable and unencrypted.')
    }
  }
  const source = await qpdf.inspect(input.bytes)
  if (source.encrypted) throw new Error('Decrypt the PDF before compressing it.')
  const pages = checkedPages(source.pageCount ?? 0)
  const optimized = await qpdf.optimize(input.bytes, { objectStreams: 'generate', recompressFlate: true, compressStreams: true })
  let result = optimized.bytes.byteLength < input.bytes.byteLength ? optimized.bytes : input.bytes
  if (targetBytes && result.byteLength > targetBytes) {
    const recompressed = await qpdf.run(['input.pdf', '--optimize-images', '--jpeg-quality=65', 'output.pdf'], { 'input.pdf': result })
    const smaller = recompressed.files['output.pdf']
    if (smaller && smaller.byteLength < result.byteLength && [0, 3].includes(recompressed.exitCode)) result = smaller
  }
  if (targetBytes && result.byteLength > targetBytes && allowRasterization) {
    result = await rasterCompressed(result, targetBytes) ?? result
  }
  if (targetBytes && result.byteLength > targetBytes) throw new Error('The target PDF size could not be met. Choose a higher target or permit rasterization.')
  return { before: [before(input, pages)], products: [pdfProduct('compressed.pdf', result, pages)] }
}

export async function transformPdf(job: PdfJob): Promise<MediaTransformation> {
  const { operation, pages, degrees: rotation, watermark } = job.options
  if (operation === 'from-images') return fromImages(job)
  const input = job.inputs[0]!
  if (operation === 'to-images') return toImages(input, job)
  if (operation === 'compress' || operation === 'encrypt' || operation === 'decrypt') return transformSpecial(input, job)
  const { PDFDocument, degrees } = await import('@cantoo/pdf-lib')
  const documents: Array<{ input: MediaInput; document: PDFDocument; count: number }> = []
  let pagesInJob = 0
  for (const source of job.inputs) {
    const document = await PDFDocument.load(source.bytes, { updateMetadata: false })
    const count = checkedPages(document.getPageCount())
    pagesInJob += count
    checkedPages(pagesInJob)
    documents.push({ input: source, document, count })
  }
  const sources = documents.map(item => before(item.input, item.count))
  if (operation === 'merge') {
    const output = await PDFDocument.create()
    for (const { document } of documents) {
      for (const page of await output.copyPages(document, document.getPageIndices())) output.addPage(page)
    }
    return { before: sources, products: [pdfProduct('merged.pdf', await output.save(), pagesInJob)] }
  }

  const { document, count } = documents[0]!
  const selected = pageNumbers(pages, count)
  if (operation === 'split') {
    assertBatch(selected.length)
    const products: MediaProduct[] = []
    for (const number of selected) {
      const output = await PDFDocument.create()
      output.addPage((await output.copyPages(document, [number - 1]))[0]!)
      products.push(pdfProduct('page-' + number + '.pdf', await output.save(), 1))
    }
    return { before: sources, products }
  }
  if (operation === 'delete-pages') {
    if (selected.length >= count) throw new Error('A PDF must keep at least one page.')
    for (const number of selected.toReversed()) document.removePage(number - 1)
  } else if (operation === 'rotate') {
    for (const number of selected) {
      const page = document.getPage(number - 1)
      page.setRotation(degrees((page.getRotation().angle + rotation!) % 360))
    }
  } else {
    await applyPageMark(document, selected, operation === 'watermark' ? watermark : undefined)
  }
  return { before: sources, products: [pdfProduct(operation + '.pdf', await document.save(), document.getPageCount())] }
}
