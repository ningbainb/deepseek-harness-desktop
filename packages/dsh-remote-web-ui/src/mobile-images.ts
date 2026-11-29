import type { PromptContentPart } from './host-sdk-adapter.ts'

export type MobileImage = Extract<PromptContentPart, { type: 'image' }>
export const imageBytes = 2 * 1024 * 1024
export const imageCount = 3
export const isImageType = (value: string): value is MobileImage['mediaType'] =>
  ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(value)

/** Only identified image prompts qualify for the larger mobile request budget. */
export function isImageEnvelope(value: unknown): boolean {
  const payload = (value as { payload?: { content?: unknown } } | null)?.payload
  const content = payload?.content
  if (!Array.isArray(content) || content.length > imageCount + 1) return false
  let images = 0
  let bytes = 0
  let textChars = 0
  for (const part of content) {
    if (!part || typeof part !== 'object') return false
    if (part.type === 'text' && typeof part.text === 'string') textChars += part.text.length
    else if (part.type === 'image' && isImageType(part.mediaType) && typeof part.data === 'string'
      && part.data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(part.data)
      && (part.name === undefined || (typeof part.name === 'string' && part.name.length <= 255))) {
      images++
      bytes += part.data.length * 3 / 4 - (part.data.endsWith('==') ? 2 : part.data.endsWith('=') ? 1 : 0)
    } else return false
  }
  return images > 0 && images <= imageCount && bytes <= imageBytes && textChars <= 16_384
}
