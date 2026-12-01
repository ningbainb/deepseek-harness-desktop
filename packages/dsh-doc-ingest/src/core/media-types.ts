export const IMAGE_INPUTS = ['png', 'jpg', 'jpeg', 'webp'] as const
export const IMAGE_OUTPUTS = ['png', 'jpeg', 'webp'] as const
export const PDF_OPERATIONS = ['merge', 'split', 'delete-pages', 'rotate', 'page-numbers', 'watermark', 'compress', 'encrypt', 'decrypt', 'to-images', 'from-images'] as const

export type ImageInput = typeof IMAGE_INPUTS[number]
export type ImageOutput = typeof IMAGE_OUTPUTS[number]
export type PdfOperation = typeof PDF_OPERATIONS[number]
export const MAX_MEDIA_FILES = 20
export const MAX_MEDIA_INPUT_BYTES = 64 * 1024 * 1024
export const MAX_MEDIA_OUTPUT_BYTES = 64 * 1024 * 1024
export const MAX_IMAGE_PIXELS = 24_000_000
export const MAX_MEDIA_PAGES = 300

export interface ImageCrop {
  left: number
  top: number
  width: number
  height: number
}

export interface ImageTransform {
  format?: ImageOutput
  width?: number
  height?: number
  crop?: ImageCrop
  watermark?: string
  quality?: number
}

export interface PdfTransform {
  operation: PdfOperation
  pages?: string
  degrees?: 90 | 180 | 270
  watermark?: string
  targetBytes?: number
  format?: ImageOutput
  dpi?: number
  allowRasterization?: boolean
}

export interface MediaInput {
  name: string
  format: ImageInput | 'pdf'
  bytes: Uint8Array<ArrayBuffer>
}

export type MediaJob =
  | { kind: 'image'; options: ImageTransform; inputs: MediaInput[] }
  | { kind: 'pdf'; options: PdfTransform; inputs: MediaInput[]; password?: string }

export interface MediaMeasure {
  bytes: number
  pages?: number
  width?: number
  height?: number
}

export interface MediaProduct {
  filename: string
  data: Uint8Array<ArrayBuffer>
  measure: MediaMeasure
}

export interface MediaTransformation {
  before: Array<{ filename: string; measure: MediaMeasure }>
  products: MediaProduct[]
}