import { MAX_MEDIA_FILES, MAX_MEDIA_OUTPUT_BYTES, type MediaJob, type MediaTransformation } from '../core/media-types.ts'
import { transformImage } from './media-image.ts'
import { transformPdf } from './media-pdf.ts'

export async function transformMedia(job: MediaJob): Promise<MediaTransformation> {
  if (job.inputs.length < 1 || job.inputs.length > MAX_MEDIA_FILES) throw new Error('Media files exceed the allowed batch size.')
  const result: MediaTransformation = { before: [], products: [] }
  if (job.kind === 'pdf') {
    const pdf = await transformPdf(job)
    if (pdf.products.reduce((total, product) => total + product.data.byteLength, 0) > MAX_MEDIA_OUTPUT_BYTES) {
      throw new Error('The processed output exceeds the total size limit.')
    }
    return pdf
  }

  let bytes = 0
  for (const [index, input] of job.inputs.entries()) {
    const image = await transformImage(input, job.options)
    bytes += image.data.byteLength
    if (bytes > MAX_MEDIA_OUTPUT_BYTES) throw new Error('The processed images exceed the total output size limit.')
    result.before.push({ filename: input.name, measure: image.before })
    result.products.push({ filename: 'image-' + (index + 1) + '.' + image.format, data: image.data, measure: image.after })
  }
  return result
}