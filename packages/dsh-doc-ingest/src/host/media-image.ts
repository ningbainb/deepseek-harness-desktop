import { MAX_IMAGE_PIXELS, type ImageCrop, type ImageInput, type ImageOutput, type ImageTransform, type MediaInput, type MediaMeasure } from '../core/media-types.ts'

type CanvasModule = typeof import('@napi-rs/canvas')
type Size = { width: number; height: number }

const MAX_IMAGE_EDGE = 8192

function verifySize(width: number, height: number): Size {
  if (width < 1 || height < 1 || width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE || width * height > MAX_IMAGE_PIXELS) {
    throw new Error('Image dimensions exceed the supported pixel limit.')
  }
  return { width, height }
}

function jpegSize(bytes: Buffer): Size | undefined {
  if (bytes.readUInt16BE(0) !== 0xffd8) return
  let offset = 2
  while (offset + 4 < bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]!
    if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) break
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) break
    if (length >= 8 && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return verifySize(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))
    }
    offset += length
  }
}

function webpSize(bytes: Buffer): Size | undefined {
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8X':
      if (bytes[20]! & 0x02) throw new Error('Animated images are not supported.')
      return verifySize(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1)
    case 'VP8 ':
      if (bytes.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))) {
        return verifySize(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
      }
      break
    case 'VP8L': {
      if (bytes[20] !== 0x2f) break
      const dimensions = bytes.readUInt32LE(21)
      return verifySize((dimensions & 0x3fff) + 1, ((dimensions >> 14) & 0x3fff) + 1)
    }
  }
}

function pngSize(bytes: Buffer): Size | undefined {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const tag = bytes.toString('ascii', offset + 4, offset + 8)
    if (tag === 'acTL') throw new Error('Animated images are not supported.')
    if (tag === 'IDAT') break
    offset += 12 + bytes.readUInt32BE(offset)
  }
  return verifySize(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
}

export function imageSize(input: MediaInput): Size {
  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength)
  if (bytes.length >= 4) {
    const size = input.format === 'png' ? pngSize(bytes)
      : input.format === 'webp' ? webpSize(bytes)
        : input.format === 'jpeg' || input.format === 'jpg' ? jpegSize(bytes) : undefined
    if (size) return size
  }
  throw new Error('The file content does not match a supported image format.')
}

function outputFormat(input: ImageInput): ImageOutput { return input === 'jpg' ? 'jpeg' : input }

function cropBox(source: Size, crop: ImageCrop | undefined): ImageCrop {
  if (!crop) return { left: 0, top: 0, ...source }
  if (crop.left + crop.width > source.width || crop.top + crop.height > source.height) {
    throw new Error('The crop is outside the image.')
  }
  return crop
}

function outputSize(source: Size, width?: number, height?: number): Size {
  if (width === undefined && height === undefined) return source
  const scale = Math.min(width === undefined ? Infinity : width / source.width, height === undefined ? Infinity : height / source.height)
  return verifySize(Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)))
}

export function drawImageWatermark(canvas: CanvasModule, size: Size, text: string): Buffer {
  const surface = canvas.createCanvas(size.width, size.height)
  const drawing = surface.getContext('2d')
  const fontSize = Math.max(8, Math.min(96, Math.round(Math.min(size.width, size.height) / 18)))
  const margin = Math.max(2, Math.round(fontSize / 2))
  drawing.font = fontSize + 'px sans-serif'
  drawing.textAlign = 'right'
  drawing.textBaseline = 'bottom'
  drawing.lineWidth = Math.max(1, fontSize / 8)
  drawing.strokeStyle = 'rgba(0, 0, 0, 0.7)'
  drawing.fillStyle = 'rgba(255, 255, 255, 0.85)'
  const width = Math.max(1, size.width - 2 * margin)
  drawing.strokeText(text, size.width - margin, size.height - margin, width)
  drawing.fillText(text, size.width - margin, size.height - margin, width)
  return surface.toBuffer('image/png')
}

export function encodeCanvas(surface: import('@napi-rs/canvas').Canvas, format: ImageOutput, quality: number): Buffer {
  return format === 'png' ? surface.encodeSync('png') : surface.encodeSync(format, quality)
}

async function canvasTransform(engine: CanvasModule, image: import('@napi-rs/canvas').Image,
  crop: ImageCrop, resultSize: Size, format: ImageOutput, options: ImageTransform): Promise<Buffer> {
  const surface = engine.createCanvas(resultSize.width, resultSize.height)
  const drawing = surface.getContext('2d')
  if (format === 'jpeg') {
    drawing.fillStyle = '#ffffff'
    drawing.fillRect(0, 0, resultSize.width, resultSize.height)
  }
  drawing.drawImage(image, crop.left, crop.top, crop.width, crop.height, 0, 0, resultSize.width, resultSize.height)
  if (options.watermark) drawing.drawImage(await engine.loadImage(drawImageWatermark(engine, resultSize, options.watermark)), 0, 0)
  return encodeCanvas(surface, format, options.quality ?? 88)
}

async function openImage(input: MediaInput) {
  const header = imageSize(input)
  const engine = await import('sharp').then(module => module.default, () => undefined)
  if (engine) {
    const image = engine(input.bytes, { animated: false, failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS })
    const metadata = await image.metadata()
    if (metadata.pages !== undefined && metadata.pages > 1) throw new Error('Animated images are not supported.')
    const source = (metadata.orientation ?? 1) >= 5 ? { width: header.height, height: header.width } : header
    return { backend: 'sharp' as const, image, source }
  }
  const canvas = await import('@napi-rs/canvas')
  const image = await canvas.loadImage(input.bytes)
  // Canvas has already applied EXIF orientation before exposing the pixel grid.
  const source = verifySize(image.width, image.height)
  return { backend: 'canvas' as const, canvas, image, source }
}

export async function transformImage(input: MediaInput, options: ImageTransform) {
  const decoded = await openImage(input)
  const { source } = decoded
  const format = options.format ?? outputFormat(input.format as ImageInput)
  const crop = cropBox(source, options.crop)
  const rendered = outputSize(crop, options.width, options.height)
  let output: Buffer
  if (decoded.backend === 'sharp') {
    let pipeline = decoded.image.autoOrient()
    if (options.crop) pipeline = pipeline.extract(crop)
    if (options.width || options.height) pipeline = pipeline.resize(rendered.width, rendered.height, { fit: 'fill' })
    // Sharp composites after the affine operations of the first pipeline.
    if (options.watermark) {
      const canvas = await import('@napi-rs/canvas')
      pipeline = pipeline.composite([{ input: drawImageWatermark(canvas, rendered, options.watermark) }])
    }
    const quality = options.quality ?? 88
    output = await (format === 'png' ? pipeline.png() : format === 'jpeg'
      ? pipeline.flatten({ background: '#ffffff' }).jpeg({ quality }) : pipeline.webp({ quality })).toBuffer()
  } else {
    output = await canvasTransform(decoded.canvas, decoded.image, crop, rendered, format, options)
  }
  const before: MediaMeasure = { bytes: input.bytes.byteLength, ...source }
  const after: MediaMeasure = { bytes: output.byteLength, ...rendered }
  return { format, data: Uint8Array.from(output), before, after }
}
