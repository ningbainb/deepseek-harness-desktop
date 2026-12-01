import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

export const MAX_HTML_BYTES = 1024 * 1024
export const MAX_TEXT_BYTES = 128 * 1024
export const MAX_EXCERPT_LENGTH = 240

const ignored = new Set(['head', 'iframe', 'noscript', 'script', 'style', 'svg', 'template'])
const boundaries = new Set([
  'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol',
  'p', 'pre', 'section', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
])
const entities = new Map([
  ['amp', '&'], ['apos', "'"], ['gt', '>'], ['lt', '<'], ['quot', '"'], ['nbsp', ' '],
  ['ndash', '\u2013'], ['mdash', '\u2014'], ['hellip', '\u2026'], ['rsquo', '\u2019'],
  ['lsquo', '\u2018'], ['ldquo', '\u201c'], ['rdquo', '\u201d'], ['copy', '\u00a9'], ['reg', '\u00ae'],
])

export function publicWatchUrl(value: string): URL {
  const url = value.length <= 4096 && !/[\u0000-\u0020\u007f\\]/u.test(value) ? URL.parse(value) : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || isIP(url.hostname.replace(/^\[|\]$/gu, '')) || !url.hostname.replace(/\.$/u, '').includes('.')
    || /(?:^|\.)(?:localhost|local|internal|home\.arpa)\.?$/iu.test(url.hostname)
    || [...url.searchParams.keys()].some(name => /(?:api.?key|token|password|secret|signature|credential|authorization|^auth$|^session$|^x-amz-)/iu.test(name))) {
    throw new Error('Choose a public HTTPS webpage on the standard port, without credentials.')
  }
  url.hash = ''
  if (url.href.length > 4096) throw new Error('The webpage URL is too long.')
  return url
}

function tagEnd(html: string, start: number): number {
  let quote = ''
  for (let index = start; index < html.length; index++) {
    const character = html[index]
    if (quote) {
      if (character === quote) quote = ''
    } else if (character === '"' || character === "'") quote = character
    else if (character === '>') return index + 1
  }
  return html.length
}

function decodeEntities(text: string): string {
  return text.replace(/&(#(?:x[\da-f]{1,6}|\d{1,7})|[a-z]{2,12});/giu, (match, entity: string) => {
    if (entity[0] !== '#') return entities.get(entity.toLowerCase()) ?? match
    const hex = entity[1].toLowerCase() === 'x'
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : '\ufffd'
  })
}

export function normalizeWatchPage(html: string): string {
  if (Buffer.byteLength(html) > MAX_HTML_BYTES) throw new Error('The webpage exceeds the watch size limit.')
  const tags = /<(!--|\/?[A-Za-z][\w:-]*|[!?])/gu
  const parts: string[] = []
  let offset = 0
  for (let tag = tags.exec(html); tag !== null; tag = tags.exec(html)) {
    if (tag.index > offset) parts.push(decodeEntities(html.slice(offset, tag.index)))
    const name = tag[1].toLowerCase()
    if (name === '!--') {
      const close = html.indexOf('-->', tags.lastIndex)
      offset = close < 0 ? html.length : close + 3
    } else {
      offset = tagEnd(html, tags.lastIndex)
      if (ignored.has(name) && !(name === 'svg' && html[offset - 2] === '/')) {
        const closing = name === 'head' ? /<\/head\s*>|(?=<body(?:\s|>))/giu : new RegExp(`</${name}\\s*>`, 'giu')
        closing.lastIndex = offset
        offset = closing.exec(html) === null ? html.length : closing.lastIndex
      } else if (boundaries.has(name.replace(/^\//u, ''))) {
        parts.push(' ')
      }
    }
    tags.lastIndex = offset
  }
  parts.push(decodeEntities(html.slice(offset)))
  const text = parts.join('').replace(/[\s\u0000-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim().normalize('NFC')
  if (!text) throw new Error('The webpage has no readable static text.')
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error('The webpage text exceeds the watch size limit.')
  return text
}

export function watchContentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export interface WatchDifference {
  offset: number
  removedLength: number
  addedLength: number
  removed: string
  added: string
}

export function diffWatchText(previous: string, current: string): WatchDifference {
  const before = [...previous]
  const after = [...current]
  const common = Math.min(before.length, after.length)
  let offset = 0
  while (offset < common && before[offset] === after[offset]) offset++
  let suffix = 0
  while (suffix < common - offset && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  const removedLength = before.length - offset - suffix
  const addedLength = after.length - offset - suffix
  return {
    offset, removedLength, addedLength,
    removed: before.slice(offset, offset + Math.min(removedLength, MAX_EXCERPT_LENGTH)).join(''),
    added: after.slice(offset, offset + Math.min(addedLength, MAX_EXCERPT_LENGTH)).join(''),
  }
}
