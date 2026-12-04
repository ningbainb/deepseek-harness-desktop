import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import { inspect } from '@arshad-shah/qpdf-wasm'
import { createCanvas } from '@napi-rs/canvas'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import type { MediaInput } from '../src/core/media-types.ts'
import { transformMedia } from '../src/host/media-dispatch.ts'
import { MediaStore } from '../src/host/media-store.ts'
import { runParseWorker } from '../src/host/worker.ts'

async function pdf(count = 3): Promise<MediaInput> {
  const source = await PDFDocument.create()
  for (let index = 0; index < count; index++) {
    source.addPage([300 + index, 200]).drawText('Sample page ' + (index + 1), { x: 30, y: 55 })
  }
  return { name: 'original.pdf', format: 'pdf', bytes: Uint8Array.from(await source.save()) }
}

function photo(): MediaInput {
  const canvas = createCanvas(64, 48)
  const drawing = canvas.getContext('2d')
  drawing.fillStyle = '#4a7da6'
  drawing.fillRect(0, 0, 32, 48)
  drawing.fillStyle = '#cc8055'
  drawing.fillRect(32, 0, 32, 48)
  return { name: 'original.png', format: 'png', bytes: Uint8Array.from(canvas.toBuffer('image/png')) }
}

describe('local media worker', () => {
  it('preserves filled form text when rendering a PDF to an image', async () => {
    const source = await PDFDocument.create()
    const page = source.addPage([240, 100])
    const field = source.getForm().createTextField('name')
    field.addToPage(page, { x: 20, y: 25, width: 200, height: 50, borderWidth: 0 })
    field.setText('Sample Name')
    const input: MediaInput = { name: 'form.pdf', format: 'pdf', bytes: Uint8Array.from(await source.save()) }
    const result = await transformMedia({ kind: 'pdf', inputs: [input], options: { operation: 'to-images', format: 'png' } })
    const pixels = await sharp(result.products[0]!.data).greyscale().raw().toBuffer()
    expect(pixels.filter(pixel => pixel < 80).length).toBeGreaterThan(100)
  })

  it('edits ordered pages while preserving source bytes', async () => {
    const source = await pdf()
    const bytes = source.bytes.slice()
    const updated = await transformMedia({ kind: 'pdf', inputs: [source], options: { operation: 'rotate', pages: '2', degrees: 90 } })
    expect(updated.before[0]?.measure.pages).toBe(3)
    const rotated = await PDFDocument.load(updated.products[0]!.data)
    expect(rotated.getPages().map(page => page.getRotation().angle)).toEqual([0, 90, 0])

    const split = await transformMedia({ kind: 'pdf', inputs: [source], options: { operation: 'split', pages: '1,3' } })
    expect(split.products.map(file => file.measure.pages)).toEqual([1, 1])
    const deleted = await transformMedia({ kind: 'pdf', inputs: [source], options: { operation: 'delete-pages', pages: '2' } })
    const kept = await PDFDocument.load(deleted.products[0]!.data)
    expect(kept.getPages().map(page => page.getWidth())).toEqual([300, 302])
    const merged = await transformMedia({ kind: 'pdf', inputs: [source, await pdf(1)], options: { operation: 'merge' } })
    expect((await PDFDocument.load(merged.products[0]!.data)).getPageCount()).toBe(4)
    const numbered = await transformMedia({ kind: 'pdf', inputs: [source], options: { operation: 'page-numbers' } })
    expect(numbered.products[0]!.data).not.toEqual(source.bytes)
    expect(source.bytes).toEqual(bytes)
  })

  it('preserves source bytes while adding a Chinese watermark with a system font', async () => {
    const source = await pdf()
    const bytes = source.bytes.slice()
    const watermark = await transformMedia({ kind: 'pdf', inputs: [source], options: { operation: 'watermark', watermark: '仅供审阅' } })
    expect((await PDFDocument.load(watermark.products[0]!.data)).getPageCount()).toBe(3)
    expect(source.bytes).toEqual(bytes)
  }, 20_000)

  it('converts PDF pages to bitmap and converts images back in a worker', async () => {
    const source = await pdf()
    const rendered = await runParseWorker({ kind: 'media', job: {
      kind: 'pdf', options: { operation: 'to-images', pages: '2', dpi: 144 }, inputs: [source],
    } })
    expect(rendered.products[0]).toMatchObject({ filename: 'page-2.png', measure: { width: 602, height: 400 } })
    const [bitmap] = rendered.products
    const packed = await transformMedia({ kind: 'pdf', options: { operation: 'from-images' },
      inputs: [{ name: bitmap!.filename, format: 'png', bytes: bitmap!.data }] })
    expect((await PDFDocument.load(packed.products[0]!.data)).getPageCount()).toBe(1)
  }, 20_000)

  it('creates a true password-protected PDF and decrypts using the known password', async () => {
    const original = await pdf(1)
    const password = 'fixture-password'
    const encrypted = await transformMedia({ kind: 'pdf', inputs: [original], options: { operation: 'encrypt' }, password })
    const bytes = encrypted.products[0]!.data
    await expect(inspect(bytes)).resolves.toMatchObject({ encrypted: true, needsPassword: true })
    const file: MediaInput = { name: 'encrypted.pdf', format: 'pdf', bytes }
    await expect(transformMedia({ kind: 'pdf', inputs: [file], options: { operation: 'decrypt' }, password: 'other' }))
      .rejects.toThrow(/password/u)
    const decrypted = await transformMedia({ kind: 'pdf', inputs: [file], options: { operation: 'decrypt' }, password })
    await expect(inspect(decrypted.products[0]!.data)).resolves.toMatchObject({ encrypted: false, pageCount: 1 })
    const target = original.bytes.byteLength
    const compressed = await transformMedia({ kind: 'pdf', inputs: [original], options: { operation: 'compress', targetBytes: target } })
    expect(compressed.products[0]!.data.byteLength).toBeLessThanOrEqual(target)
  }, 20_000)

  it('converts, crops, resizes, watermarks and strips EXIF from real image bytes', async () => {
    const source = photo()
    const encoded = await sharp(source.bytes).withExif({ IFD0: { Artist: 'fixture' } }).jpeg().toBuffer()
    const image: MediaInput = { name: 'original.jpg', format: 'jpg', bytes: Uint8Array.from(encoded) }
    expect((await sharp(image.bytes).metadata()).exif).toBeDefined()
    const result = await transformMedia({ kind: 'image', inputs: [image], options: { format: 'webp',
      crop: { left: 0, top: 0, width: 32, height: 32 }, width: 16, watermark: '审阅' } })
    await expect(sharp(result.products[0]!.data).metadata()).resolves.toMatchObject({ format: 'webp', width: 16, height: 16 })
    expect((await sharp(result.products[0]!.data).metadata()).exif).toBeUndefined()
  })
})

describe('workspace media receipts', () => {
  it('creates separate outputs and restores only untouched outputs for their conversation', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-media-fixture-')))
    const home = join(directory, 'home')
    const root = join(directory, 'workspace')
    await Promise.all([mkdir(home), mkdir(root)])
    try {
      const original = photo()
      await writeFile(join(root, original.name), original.bytes)
      const store = new MediaStore(home)
      const owner = { root, principalId: 'owner', sessionId: 'session', workspaceId: 'workspace' }
      const result = await transformMedia({ kind: 'image', options: { format: 'jpeg' }, inputs: [original] })
      const id = randomUUID()
      const receipt = await store.save(owner, id, 'image', result, () => {})
      const saved = join(root, receipt.folder, receipt.after[0]!.filename)
      await expect(readFile(saved)).resolves.toEqual(Buffer.from(result.products[0]!.data))
      const reopened = new MediaStore(home)
      await expect(reopened.undo({ ...owner, sessionId: 'another' }, id, () => {})).rejects.toThrow(/unavailable/u)
      const another = join(root, receipt.folder, 'other.txt')
      await writeFile(another, 'user file')
      await expect(reopened.undo(owner, id, () => {})).rejects.toThrow(/other files/u)
      await rm(another)
      await reopened.undo(owner, id, () => {})
      await expect(readFile(saved)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(join(root, original.name))).resolves.toEqual(Buffer.from(original.bytes))
      await expect(reopened.status(owner, id)).resolves.toMatchObject({ undone: true })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
