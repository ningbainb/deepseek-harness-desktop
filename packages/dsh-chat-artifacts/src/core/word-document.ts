export const WORD_DOCUMENT_TITLE_LIMIT = 160
export const WORD_DOCUMENT_BODY_BYTE_LIMIT = 64 * 1024
const WORD_DOCUMENT_LINE_LIMIT = 1000
const WORD_REVIEW_SECTION_LIMIT = 120
const INVALID_XML_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u

export interface WordDocumentDraft {
  title: string
  body: string
  review?: boolean
}

function validXmlText(text: string): boolean {
  return text.isWellFormed() && !INVALID_XML_TEXT.test(text)
}

function validTitle(title: string): boolean {
  return title.length > 0 && title.length <= WORD_DOCUMENT_TITLE_LIMIT * 2
    && Array.from(title).length <= WORD_DOCUMENT_TITLE_LIMIT && !/[\r\n\t]/u.test(title) && validXmlText(title)
}

function validBody(body: string): boolean {
  return body.length <= WORD_DOCUMENT_BODY_BYTE_LIMIT && body.trim().length > 0
    && new TextEncoder().encode(body).byteLength <= WORD_DOCUMENT_BODY_BYTE_LIMIT
    && !body.includes('\r') && body.split('\n', WORD_DOCUMENT_LINE_LIMIT + 1).length <= WORD_DOCUMENT_LINE_LIMIT
    && validXmlText(body)
}

export function normalizeWordDocumentDraft(draft: WordDocumentDraft): WordDocumentDraft {
  const title = draft.title.trim()
  if (!validTitle(title)) throw new Error(`The Word document title must contain 1 to ${WORD_DOCUMENT_TITLE_LIMIT} characters on one line.`)
  if (draft.body.length > WORD_DOCUMENT_BODY_BYTE_LIMIT) throw new Error('The Word document body exceeds 64 KiB.')
  const body = draft.body.replace(/\r\n?/gu, '\n')
  if (!validBody(body)) throw new Error(`The Word document body requires 1 to ${WORD_DOCUMENT_LINE_LIMIT} lines of valid text within 64 KiB.`)
  if (draft.review && splitWordDocumentSections(body).length > WORD_REVIEW_SECTION_LIMIT) {
    throw new Error('Use at most ' + WORD_REVIEW_SECTION_LIMIT + ' sections in a reviewable Word document.')
  }
  return draft.review ? { title, body, review: true } : { title, body }
}

export function isWordDocumentDraft(value: unknown): value is WordDocumentDraft {
  if (typeof value !== 'object' || value === null) return false
  const draft = value as Partial<WordDocumentDraft>
  return typeof draft.title === 'string' && validTitle(draft.title)
    && typeof draft.body === 'string' && validBody(draft.body)
    && (draft.review === undefined || (draft.review === true && splitWordDocumentSections(draft.body).length <= WORD_REVIEW_SECTION_LIMIT))
}

export function parseWordDocumentHeading(line: string): { level: number; label: string } | undefined {
  const match = /^(#{1,3})[\t\p{Zs}]+(.*)$/u.exec(line)
  const label = match?.[2].trim()
  return match && label ? { level: match[1].length, label } : undefined
}

export function splitWordDocumentSections(body: string): string[] {
  const lines = body.split('\n').filter(line => line.trim())
  if (!lines.some(line => parseWordDocumentHeading(line))) return lines

  const sections: string[][] = []
  for (const line of lines) {
    if (!sections.length || parseWordDocumentHeading(line)) sections.push([])
    sections.at(-1)!.push(line)
  }
  return sections.map(section => section.join('\n'))
}

export function selectWordDocumentSections(draft: WordDocumentDraft, accepted: readonly (boolean | undefined)[]): WordDocumentDraft {
  const sections = splitWordDocumentSections(draft.body)
  if (accepted.length !== sections.length || accepted.some(value => typeof value !== 'boolean')) {
    throw new Error('Review every Word section before downloading.')
  }
  const body = sections.filter((_, index) => accepted[index]).join('\n')
  if (!body) throw new Error('Accept at least one Word section before downloading.')
  return normalizeWordDocumentDraft({ title: draft.title, body })
}

