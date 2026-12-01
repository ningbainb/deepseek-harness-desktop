import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

export const MAX_QR_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_PIXELS = 12_000_000
const requiredPngHeader = 0x89504e470d0a1a0an
const jpegFrameTags = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])

function dimensions(bytes: Uint8Array): { width: number; height: number } {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength >= 24 && data.getBigUint64(0) === requiredPngHeader
    && data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452) {
    return { width: data.getUint32(16), height: data.getUint32(20) }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 3 < bytes.byteLength && bytes[offset++] === 0xff) {
      while (bytes[offset] === 0xff) offset++
      if (offset + 2 >= bytes.byteLength) break
      const marker = bytes[offset++]!
      if (marker === 0xda || marker === 0xd9 || marker === 0x00) break
      const size = data.getUint16(offset)
      if (size < 2 || offset + size > bytes.byteLength) break
      if (jpegFrameTags.has(marker) && size >= 8) {
        return { height: data.getUint16(offset + 3), width: data.getUint16(offset + 5) }
      }
      offset += size
    }
  }
  throw new Error('QR recognition requires a valid PNG or JPEG image.')
}

export async function generateQr(text: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!text || Buffer.byteLength(text) > 1024) throw new Error('QR text must contain 1 to 1024 UTF-8 bytes.')
  const { default: qr } = await import('qrcode')
  return Uint8Array.from(await qr.toBuffer(text, { type: 'png', errorCorrectionLevel: 'M', margin: 4, scale: 6 }))
}

let decoder: Promise<typeof import('zxing-wasm/reader')> | undefined

function qrDecoder() {
  decoder ??= (async () => {
    const reader = await import('zxing-wasm/reader')
    const wasmFile = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm')
    const wasmBinary = Uint8Array.from(await readFile(wasmFile)).buffer
    await reader.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true })
    return reader
  })().catch(error => {
    decoder = undefined
    throw error
  })
  return decoder
}

export async function recognizeQr(bytes: Uint8Array<ArrayBuffer>): Promise<string[]> {
  if (bytes.byteLength > MAX_QR_IMAGE_BYTES) throw new Error('QR image exceeds 8 MiB.')
  const { width, height } = dimensions(bytes)
  if (!width || !height || width > 8192 || height > 8192 || width * height > MAX_PIXELS) {
    throw new Error('QR image dimensions exceed the limit.')
  }
  const reader = await qrDecoder()
  const results = await reader.readBarcodes(bytes, { formats: ['QRCode'], textMode: 'Plain', tryHarder: true, maxNumberOfSymbols: 8 })
  return results.map(result => result.text)
}
