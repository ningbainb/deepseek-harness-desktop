import { createHash } from 'node:crypto'
import { SaxesParser, type SaxesTagNS } from 'saxes'
import {
  EPUB_EVALUATION_MAX_CHAPTERS, expectedEpubEvaluationOutput, parseEpubEvaluationToolArguments, type EpubEvaluationBook,
} from '../core/skill-epub-evaluation.ts'

const MAX_EPUB_BYTES = 256 * 1024
const MAX_ENTRIES = 24
const MIME = 'application/epub+zip'
const CONTAINER = 'urn:oasis:names:tc:opendocument:xmlns:container'
const PACKAGE = 'http://www.idpf.org/2007/opf'
const METADATA = 'http://purl.org/dc/elements/1.1/'
const XHTML = 'http://www.w3.org/1999/xhtml'
const EPUB = 'http://www.idpf.org/2007/ops'
const decoder = new TextDecoder('utf-8', { fatal: true })

interface EpubEntry { path: string; bytes?: Uint8Array }

export interface SkillEvaluationEpubPreview {
  generate(book: EpubEvaluationBook, filename: string | undefined, signal: AbortSignal): Promise<Uint8Array>
  unpack(bytes: Uint8Array, signal: AbortSignal): Promise<readonly EpubEntry[]>
}

interface Element {
  tag: SaxesTagNS
  contents: (Element | string)[]
}

function readXml(bytes: Uint8Array | undefined, html = false): Element | undefined {
  if (!bytes?.byteLength) return undefined
  const parser = new SaxesParser({ xmlns: true })
  const stack: Element[] = []
  let root: Element | undefined
  let count = 0
  const invalid = () => { throw new Error('Invalid EPUB XML') }
  parser.on('doctype', value => { if (!html || value.trim() !== 'html') invalid() })
  parser.on('processinginstruction', invalid)
  parser.on('opentag', tag => {
    if (++count > 5000 || stack.length >= 16) invalid()
    const element: Element = { tag, contents: [] }
    if (stack.length) stack.at(-1)!.contents.push(element)
    else root = element
    stack.push(element)
  })
  parser.on('closetag', () => { stack.pop() })
  parser.on('text', value => { stack.at(-1)?.contents.push(value) })
  parser.on('cdata', invalid)
  parser.write(decoder.decode(bytes)).close()
  return root
}

function isElement(element: Element, uri: string, local: string): boolean {
  return element.tag.uri === uri && element.tag.local === local
}

function children(element: Element): Element[] {
  return element.contents.filter((value): value is Element => typeof value !== 'string')
}

function child(element: Element, uri: string, local: string): Element | undefined {
  const matches = children(element).filter(item => isElement(item, uri, local))
  return matches.length === 1 ? matches[0] : undefined
}

function text(element: Element | undefined): string | undefined {
  return element?.contents.every(value => typeof value === 'string') ? element.contents.join('') : undefined
}

function attribute(element: Element, local: string, uri = ''): string | undefined {
  return Object.values(element.tag.attributes).find(item => item.local === local && item.uri === uri)?.value
}

function safePath(path: string | undefined): path is string {
  return path !== undefined && path.length <= 240
    && path.split('/').every(part => /^[A-Za-z0-9_.-]+$/u.test(part) && part !== '.' && part !== '..')
}

function relativePath(from: string, href: string | undefined): string | undefined {
  return safePath(href) ? from.slice(0, from.lastIndexOf('/') + 1) + href : undefined
}

function paragraph(element: Element): string | undefined {
  if (!isElement(element, XHTML, 'p')) return undefined
  let result = ''
  for (const part of element.contents) {
    if (typeof part === 'string') result += part
    else if (isElement(part, XHTML, 'br') && part.contents.length === 0) result += '\n'
    else return undefined
  }
  return result
}

function htmlBody(document: Element | undefined): { title: string; body: Element } | undefined {
  if (!document || !isElement(document, XHTML, 'html') || children(document).length !== 2) return undefined
  const head = child(document, XHTML, 'head')
  const body = child(document, XHTML, 'body')
  if (!head || !body || children(head).some(item => item.tag.uri !== XHTML || !['title', 'meta', 'link'].includes(item.tag.local))) return undefined
  const title = text(child(head, XHTML, 'title'))
  return title ? { title, body } : undefined
}

function readChapter(document: Element | undefined): EpubEvaluationBook['chapters'][number] | undefined {
  const html = htmlBody(document)
  if (!html || html.body.contents.some(part => typeof part === 'string' && part.trim() !== '')) return undefined
  const [heading, ...paragraphs] = children(html.body)
  if (!heading || !isElement(heading, XHTML, 'h1') || text(heading) !== html.title || !paragraphs.length) return undefined
  const content = paragraphs.map(paragraph)
  if (content.some(value => value === undefined)) return undefined
  return { title: html.title, body: content.join('\n\n') }
}

function readNavigation(document: Element | undefined, path: string, title: string): { path: string; title: string }[] | undefined {
  const html = htmlBody(document)
  if (html?.title !== title) return undefined
  const nav = child(html.body, XHTML, 'nav')
  if (!nav || attribute(nav, 'type', EPUB) !== 'toc') return undefined
  const list = child(nav, XHTML, 'ol')
  if (!list) return undefined
  const links: { path: string; title: string }[] = []
  for (const row of children(list)) {
    const anchor = child(row, XHTML, 'a')
    if (!isElement(row, XHTML, 'li') || !anchor || children(row).length !== 1) return undefined
    const target = relativePath(path, attribute(anchor, 'href'))
    const label = text(anchor)?.trim()
    if (!target || !label) return undefined
    links.push({ path: target, title: label })
  }
  return links
}

function epubPackage(entries: Map<string, Uint8Array>) {
  const container = readXml(entries.get('META-INF/container.xml'))
  if (!container || !isElement(container, CONTAINER, 'container') || attribute(container, 'version') !== '1.0') return undefined
  const files = child(container, CONTAINER, 'rootfiles')
  const file = files && child(files, CONTAINER, 'rootfile')
  if (!file || attribute(file, 'media-type') !== 'application/oebps-package+xml') return undefined
  const path = attribute(file, 'full-path')
  const pkg = safePath(path) ? readXml(entries.get(path)) : undefined
  if (!path || !pkg || !isElement(pkg, PACKAGE, 'package') || attribute(pkg, 'version') !== '3.0') return undefined
  return { path, pkg }
}

function projectEpub(entries: Map<string, Uint8Array>): string | undefined {
  const publication = epubPackage(entries)
  if (!publication) return undefined
  const { path, pkg } = publication
  const metadata = child(pkg, PACKAGE, 'metadata')
  const manifest = child(pkg, PACKAGE, 'manifest')
  const spine = child(pkg, PACKAGE, 'spine')
  if (!metadata || !manifest || !spine) return undefined
  const title = text(child(metadata, METADATA, 'title'))
  const author = text(child(metadata, METADATA, 'creator'))
  const language = text(child(metadata, METADATA, 'language'))
  if (!title?.trim() || !author?.trim() || !language?.trim()) return undefined

  const resources = new Map<string, string>()
  const content = new Set<string>()
  let navigation: string | undefined
  for (const item of children(manifest)) {
    const id = attribute(item, 'id')
    const source = relativePath(path, attribute(item, 'href'))
    if (!isElement(item, PACKAGE, 'item') || !id || !source || resources.has(id) || !entries.has(source)) return undefined
    resources.set(id, source)
    const xhtml = attribute(item, 'media-type') === 'application/xhtml+xml'
    if (attribute(item, 'properties')?.split(/\s+/u).includes('nav')) {
      if (navigation !== undefined || !xhtml) return undefined
      navigation = source
    } else if (xhtml) {
      if (content.has(source)) return undefined
      content.add(source)
    }
  }
  if (!navigation || content.has(navigation) || content.size < 1 || content.size > EPUB_EVALUATION_MAX_CHAPTERS) return undefined
  const navigationItems = readNavigation(readXml(entries.get(navigation), true), navigation, title)
  if (!navigationItems || navigationItems.length !== content.size) return undefined
  const chapters: EpubEvaluationBook['chapters'] = []
  const references = children(spine)
  for (const [index, reference] of references.entries()) {
    const href = resources.get(attribute(reference, 'idref') ?? '')
    if (!isElement(reference, PACKAGE, 'itemref') || !href) return undefined
    if (href === navigation && index === 0) continue
    if (attribute(reference, 'linear') === 'no' || !content.delete(href)) return undefined
    const chapter = readChapter(readXml(entries.get(href), true))
    const link = navigationItems[chapters.length]
    if (!chapter || link?.path !== href || link.title !== chapter.title.trim()) return undefined
    chapters.push(chapter)
  }
  return content.size === 0 ? expectedEpubEvaluationOutput({ title, author, language, chapters }) : undefined
}

function hasEpubMimetype(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 38 + MIME.length || bytes.byteLength > MAX_EPUB_BYTES) return false
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return header.getUint32(0, true) === 0x04034b50 && header.getUint16(8, true) === 0
    && header.getUint16(26, true) === 8 && header.getUint16(28, true) === 0
    && decoder.decode(bytes.subarray(30, 38 + MIME.length)) === `mimetype${MIME}`
}

export function readEpubEvaluationOutput(files: readonly EpubEntry[]): string | undefined {
  if (!files.length || files.length > MAX_ENTRIES) return undefined
  const entries = new Map<string, Uint8Array>()
  let size = 0
  try {
    for (const { path, bytes } of files) {
      if (!safePath(path)) return undefined
      if (!bytes) continue
      if (entries.has(path) || (size += bytes.byteLength) > MAX_EPUB_BYTES) return undefined
      entries.set(path, bytes)
    }
    const mimetype = entries.get('mimetype')
    if (!mimetype || decoder.decode(mimetype) !== MIME) return undefined
    return projectEpub(entries)
  } catch { return undefined }
}

export async function gradeEpub(args: string | undefined, preview: SkillEvaluationEpubPreview | undefined,
  signal: AbortSignal, allowed: () => boolean): Promise<{ output: string; artifactDigest: string } | undefined> {
  if (args === undefined || !preview || signal.aborted || !allowed()) return undefined
  const input = parseEpubEvaluationToolArguments(args)
  if (!input) return undefined
  try {
    const bytes = await preview.generate(input.book, input.filename, signal)
    if (signal.aborted || !allowed() || !hasEpubMimetype(bytes)) return undefined
    const artifactDigest = createHash('sha256').update(bytes).digest('hex')
    const entries = await preview.unpack(bytes, signal)
    if (signal.aborted || !allowed()) return undefined
    const output = readEpubEvaluationOutput(entries)
    return output === undefined ? undefined : { output, artifactDigest }
  } catch { return undefined }
}
