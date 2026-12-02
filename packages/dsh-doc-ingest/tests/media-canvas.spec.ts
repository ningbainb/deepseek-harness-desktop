import { PDFDocument } from '@cantoo/pdf-lib'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, it, vi } from 'vitest'
import { transformMedia } from '../src/host/media-dispatch.ts'

// Exercise the shipped fallback even on development machines with Sharp installed.
vi.mock('sharp', () => { throw new Error('Optional image codec unavailable') })

function patternedImage() {
  const canvas = createCanvas(144, 96)
  const ctx = canvas.getContext('2d')
  const pixels = ctx.createImageData(canvas.width, canvas.height)
  for (let i = 0; i < pixels.data.length; i += 4) {
    const pixel = i / 4
    pixels.data.set([pixel * 3 % 251, Math.floor(pixel / 5) % 256, pixel % 144 * 16 % 255, 255], i)
  }
  ctx.putImageData(pixels, 0, 0)
  return canvas
}

it.each(['jpeg', 'webp'] as const)('honors the requested %s quality without Sharp', async format => {
  const canvas = patternedImage()
  const input = { name: 'sample.png', format: 'png' as const, bytes: Uint8Array.from(canvas.toBuffer('image/png')) }
  for (const quality of [35, 90]) {
    const result = await transformMedia({ kind: 'image', inputs: [input], options: { format, quality } })
    expect(Buffer.from(result.products[0]!.data).equals(canvas.encodeSync(format, quality))).toBe(true)
  }
})

it('exports a PDF page at the default photo quality without Sharp', async () => {
  const canvas = patternedImage()
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([canvas.width, canvas.height])
  page.drawImage(await pdf.embedPng(canvas.toBuffer('image/png')), { x: 0, y: 0, width: canvas.width, height: canvas.height })
  const input = { name: 'sample.pdf', format: 'pdf' as const, bytes: Uint8Array.from(await pdf.save()) }
  const render = async (format: 'png' | 'jpeg') => (await transformMedia({ kind: 'pdf', inputs: [input],
    options: { operation: 'to-images', dpi: 72, format } })).products[0]!.data
  const reference = await loadImage(await render('png'))
  const raster = createCanvas(reference.width, reference.height)
  raster.getContext('2d').drawImage(reference, 0, 0)
  expect(Buffer.from(await render('jpeg')).equals(raster.encodeSync('jpeg', 90))).toBe(true)
})

it('converts and crops a portrait photo in its displayed orientation without Sharp', async () => {
  const { default: sharpFixture } = await vi.importActual<typeof import('sharp')>('sharp')
  const canvas = createCanvas(90, 40)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'red'
  ctx.fillRect(0, 0, 45, 40)
  ctx.fillStyle = 'blue'
  ctx.fillRect(45, 0, 45, 40)
  const bytes = await sharpFixture(canvas.toBuffer('image/png')).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const source = { name: 'portrait.jpg', format: 'jpeg' as const, bytes: Uint8Array.from(bytes) }
  const full = await transformMedia({ kind: 'image', inputs: [source], options: { format: 'png' } })
  expect(full.before[0]!.measure).toMatchObject({ width: 40, height: 90 })
  expect(full.products[0]!.measure).toMatchObject({ width: 40, height: 90 })
  const cropped = await transformMedia({ kind: 'image', inputs: [source], options: { format: 'png',
    crop: { left: 0, top: 50, width: 40, height: 40 } } })
  const image = await loadImage(cropped.products[0]!.data)
  const result = createCanvas(image.width, image.height).getContext('2d')
  result.drawImage(image, 0, 0)
  const [red, , blue] = result.getImageData(20, 20, 1, 1).data
  expect(blue).toBeGreaterThan(240)
  expect(red).toBeLessThan(15)
})
