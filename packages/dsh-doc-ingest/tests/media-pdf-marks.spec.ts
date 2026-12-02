import { degrees, PDFDocument } from '@cantoo/pdf-lib'
import { PDFiumLibrary } from '@hyzyla/pdfium'
import { expect, it } from 'vitest'
import { transformPdf } from '../src/host/media-pdf.ts'

const visible = { width: 300, height: 220 }

async function pageBytes(rotation: number, cropped: boolean, overhang = false) {
  const doc = await PDFDocument.create()
  const page = doc.addPage(cropped ? [650, 700] : [visible.width, visible.height])
  if (cropped) {
    page.setMediaBox(20, 40, 650, 700)
    const swap = rotation % 180 !== 0
    const w = swap ? visible.height : visible.width, h = swap ? visible.width : visible.height
    if (overhang) page.setCropBox(10, 25, w + 10, h + 15)
    else page.setCropBox(110, 150, w, h)
    page.setRotation(degrees(rotation))
  }
  return doc.save()
}

async function mark(bytes: Uint8Array, operation: 'page-numbers' | 'watermark') {
  const result = await transformPdf({ kind: 'pdf', inputs: [{ name: 'blank.pdf', format: 'pdf', bytes }],
    options: { operation, ...(operation === 'watermark' ? { watermark: 'SAMPLE' } : {}) } })
  return result.products[0]!.data
}

async function ink(bytes: Uint8Array) {
  const lib = await PDFiumLibrary.init()
  try {
    const pdf = await lib.loadDocument(bytes)
    try {
      const page = pdf.getPage(0)
      try {
        const image = await page.render({ scale: 2, render: async ({ data }) => Buffer.from(data) })
        expect([image.width, image.height]).toEqual([visible.width * 2, visible.height * 2])
        const pixels = new Set<number>()
        for (let i = 0; i < image.width * image.height; i++) {
          if (image.data[i * 4]! < 235) pixels.add(i)
        }
        return pixels
      } finally { page.close() }
    } finally { pdf.destroy() }
  } finally { lib.destroy() }
}

it.each(['page-numbers', 'watermark'] as const)('renders %s in upright visible-page coordinates', async operation => {
  const reference = await ink(await mark(await pageBytes(0, false), operation))
  expect(reference.size).toBeGreaterThan(40)
  if (operation === 'page-numbers') {
    for (const i of reference) {
      expect(i % 600).toBeGreaterThan(285)
      expect(i % 600).toBeLessThan(315)
      expect(Math.floor(i / 600)).toBeGreaterThan(375)
      expect(Math.floor(i / 600)).toBeLessThan(416)
    }
  }
  for (const [angle, overhang] of [[90, false], [180, false], [270, false], [0, false], [90, true]] as const) {
    const input = await pageBytes(angle, true, overhang)
    const saved = await mark(input, operation)
    const originalPage = (await PDFDocument.load(input)).getPage(0)
    const resultPage = (await PDFDocument.load(saved)).getPage(0)
    expect(resultPage.getMediaBox()).toEqual(originalPage.getMediaBox())
    expect(resultPage.getCropBox()).toEqual(originalPage.getCropBox())
    expect(resultPage.getRotation().angle).toBe(angle)
    const actual = await ink(saved)
    const common = [...reference].filter(pixel => actual.has(pixel)).length
    // Compare rendered glyphs and their orientation, allowing raster rounding at the edges.
    expect(common / (reference.size + actual.size - common), 'rotation ' + angle).toBeGreaterThan(0.90)
  }
})
