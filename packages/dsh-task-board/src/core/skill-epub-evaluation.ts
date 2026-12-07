const MAX_ARGUMENT_BYTES = 16 * 1024
export const EPUB_EVALUATION_MAX_CHAPTERS = 4

export interface EpubEvaluationBook {
  title: string
  author?: string
  language?: string
  chapters: { title: string; body: string }[]
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function textField(value: unknown, limit: number, multiline = false): value is string {
  const invalid = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff\p{Cs}]/u : /[\x00-\x1f\x7f\ufffe\uffff\p{Cs}]/u
  return typeof value === 'string' && value.length <= limit && value.trim() !== '' && !invalid.test(value)
}

function parseObject(value: string) {
  if (value.length > MAX_ARGUMENT_BYTES || new TextEncoder().encode(value).byteLength > MAX_ARGUMENT_BYTES) return undefined
  try { return object(JSON.parse(value)) } catch { return undefined }
}

function parseBook(value: unknown): EpubEvaluationBook | undefined {
  const book = object(value)
  if (!book || Object.keys(book).some(key => key !== 'title' && key !== 'author' && key !== 'language' && key !== 'chapters')) return undefined
  const { title, author, language, chapters } = book
  if (!textField(title, 512) || (author !== undefined && !textField(author, 512))
    || (language !== undefined && (!textField(language, 48) || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/iu.test(language)))
    || !Array.isArray(chapters) || chapters.length < 1 || chapters.length > EPUB_EVALUATION_MAX_CHAPTERS) return undefined
  const parsed: EpubEvaluationBook['chapters'] = []
  for (const value of chapters as unknown[]) {
    const chapter = object(value)
    if (!chapter || Object.keys(chapter).length !== 2 || !textField(chapter.title, 512) || !textField(chapter.body, 4096, true)) return undefined
    parsed.push({ title: chapter.title, body: chapter.body })
  }
  return { title, author, language, chapters: parsed }
}

export function parseEpubEvaluationBook(value: string): EpubEvaluationBook | undefined {
  const expected = parseObject(value)
  return expected && Object.keys(expected).length === 1 ? parseBook(expected.book) : undefined
}

export function parseEpubEvaluationToolArguments(value: string): { book: EpubEvaluationBook; filename?: string } | undefined {
  const args = parseObject(value)
  if (!args || args.operation !== 'epub' || Object.keys(args).some(key => key !== 'operation' && key !== 'book' && key !== 'filename')) return undefined
  const { filename } = args
  if (filename !== undefined && (!textField(filename, 240) || new TextEncoder().encode(filename).byteLength > 240
    || !filename.toLowerCase().endsWith('.epub') || /[\\/<>:"|?*\ufffd]/u.test(filename)
    || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?: *\.|$)/iu.test(filename))) return undefined
  const book = parseBook(args.book)
  return book && { book, filename }
}

export function expectedEpubEvaluationOutput(book: EpubEvaluationBook): string {
  return JSON.stringify({
    title: book.title, author: book.author ?? 'Anonymous', language: book.language ?? 'zh-CN',
    chapters: book.chapters.map(({ title, body }) => ({ title, body: body.replace(/\r\n?/gu, '\n').replace(/\n{2,}/gu, '\n\n') })),
  })
}
