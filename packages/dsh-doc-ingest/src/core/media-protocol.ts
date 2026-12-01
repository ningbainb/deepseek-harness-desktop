import { MAX_MEDIA_FILES, MAX_MEDIA_INPUT_BYTES, PDF_OPERATIONS, type MediaMeasure, type MediaTransformation, type PdfOperation } from './media-types.ts'

export const MEDIA_API = '/api/dsh-doc-media'
export const MEDIA_HEADER = 'x-dsh-doc-media'
export const MEDIA_PDF_TOOL = 'pdf_process'
export const MEDIA_IMAGE_TOOL = 'image_process'

export const MEDIA_FILENAME = /^[a-z0-9][a-z0-9.-]{0,79}\.(?:pdf|png|jpeg|webp)$/u
export const MEDIA_FOLDER = /^dsh-media-[0-9]{8}-[0-9]{6}-[a-f\d-]{36}$/u
const JOB_ID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u

export type MediaOperation = PdfOperation | 'image'
export interface MediaReceipt {
  id: string
  operation: MediaOperation
  folder: string
  before: MediaTransformation['before']
  after: Array<{ filename: string; measure: MediaMeasure }>
  undone?: true
}

export interface MediaPasswordRequest {
  id: string
  operation: 'encrypt' | 'decrypt'
  needsPassword: true
  filename: string
}

export function validMediaJobId(value: unknown): value is string {
  return typeof value === 'string' && JOB_ID.test(value)
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function measures(value: unknown, output: boolean): boolean {
  return Array.isArray(value) && value.length >= 1 && value.length <= MAX_MEDIA_FILES
    && value.every(entry => object(entry) && typeof entry.filename === 'string' && entry.filename.length >= 1 && entry.filename.length <= 255
      && (!output || MEDIA_FILENAME.test(entry.filename)) && object(entry.measure)
      && typeof entry.measure.bytes === 'number' && Number.isSafeInteger(entry.measure.bytes) && entry.measure.bytes > 0 && entry.measure.bytes <= MAX_MEDIA_INPUT_BYTES
      && [entry.measure.pages, entry.measure.width, entry.measure.height].every(value =>
        value === undefined || typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8192))
}

export function readMediaReceipt(value: unknown): MediaReceipt | undefined {
  if (!object(value) || !validMediaJobId(value.id)
    || ![...PDF_OPERATIONS, 'image'].some(operation => operation === value.operation)
    || typeof value.folder !== 'string' || !MEDIA_FOLDER.test(value.folder)
    || !measures(value.before, false) || !measures(value.after, true)
    || (value.undone !== undefined && value.undone !== true)) return
  return value as unknown as MediaReceipt
}

export function readMediaPasswordRequest(value: unknown): MediaPasswordRequest | undefined {
  if (!object(value) || !validMediaJobId(value.id) || (value.operation !== 'encrypt' && value.operation !== 'decrypt')
    || value.needsPassword !== true || typeof value.filename !== 'string' || value.filename.length < 1 || value.filename.length > 255) return
  return value as unknown as MediaPasswordRequest
}