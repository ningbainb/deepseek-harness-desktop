import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  MAX_MEMORY_QUERY_LENGTH,
} from './schema.ts'

/** Strip attachment references while preserving user-authored indentation. */
export function extractDirectUserText(message: UserMessage): string {
  if (message.source.kind !== 'user') return ''
  const blocks = message.content
  const text = blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  // Attachment notes are references, not user facts. Image/Office bytes are
  // represented by other blocks and are never traversed here.
  return text
    .replace(/\[(?:image|file|office) attachment\b[^\]]*\]/giu, '')
    .replace(/<attachment\b[^>]*>[\s\S]*?<\/attachment>/giu, '')
}

/** Read uncommitted direct-user input from the official pre-step admission batch. */
export function extractPendingUserQuery(header: SessionHeader, messages: readonly UserMessage[]): string {
  if (header.origin === 'subagent') return ''
  return messages.map(message => extractDirectUserText(message).trim()).filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
}

function* turnUserInputs(
  session: { header: SessionHeader; events: readonly SessionEvent[] }, endExclusive: number,
): IterableIterator<string> {
  if (session.header.origin === 'subagent') return
  const events = session.events
  let start = endExclusive - 1
  while (start >= 0 && events[start]?.type !== 'turn/start') start--
  if (start < 0) return
  for (let index = start + 1; index < endExclusive; index++) {
    const event = events[index]
    if (event.type !== 'user/message') continue
    const input = extractDirectUserText(event.data).trimEnd()
    if (input) yield input
  }
}

function extractTurnQuery(session: { header: SessionHeader; events: readonly SessionEvent[] }, endExclusive: number): string {
  let query = ''
  for (const input of turnUserInputs(session, endExclusive)) {
    query = [query, input.trimStart()].filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
    if (query.length >= MAX_MEMORY_QUERY_LENGTH) break
  }
  return query
}

/** Return only direct user text after the latest turn/start boundary. */
export function extractCurrentUserQuery(session: { header: SessionHeader; events: readonly SessionEvent[] }): string {
  return extractTurnQuery(session, session.events.length)
}

/** Propose one short, user-authored observation from the latest ended turn. */
export function proposeTurnMemory(
  snapshot: { header: SessionHeader; events: readonly SessionEvent[] }, passive: boolean, endIndex?: number,
): string | undefined {
  if (snapshot.header.origin === 'subagent') return undefined
  const end = endIndex ?? snapshot.events.findLastIndex(event => event.type === 'turn/end')
  if (snapshot.events[end]?.type !== 'turn/end') return undefined
  if (!passive) return proposeMemoryFromUserQuery(extractTurnQuery(snapshot, end + 1), false)
  const observation: PassiveMemoryObservation = { remaining: MAX_MEMORY_QUERY_LENGTH }
  for (const input of turnUserInputs(snapshot, end + 1)) {
    observeMemoryPreference(observation, input)
    if (observation.candidate !== undefined || observation.remaining === 0) break
  }
  return observation.candidate
}

export interface PassiveMemoryObservation {
  remaining: number
  candidate?: string
}

/** Each direct message has its own Markdown quoting and code boundaries. */
export function observeMemoryPreference(observation: PassiveMemoryObservation, input: string): void {
  if (observation.candidate !== undefined || observation.remaining === 0) return
  const text = input.slice(0, observation.remaining)
  observation.remaining -= text.length
  const candidate = proposeMemoryFromUserQuery(text, true)
  if (candidate !== undefined) observation.candidate = candidate
}

export function proposeMemoryFromUserQuery(text: string, passive: boolean): string | undefined {
  if (!text) return undefined
  const lines = text.split(/\r\n?|\n/u)
  const proposed = passive ? directPreference(lines) : manualObservation(lines)
  return proposed ? [...proposed].slice(0, 320).join('') : undefined
}

function manualObservation(lines: readonly string[]): string | undefined {
  const trimmed = lines.map(line => line.trim()).filter(Boolean)
  return trimmed.find(line => /(?:\b(?:prefer|remember|always use|default to)\b|记住|偏好|默认|以后(?:请|用)|始终)/iu.test(line)) ?? trimmed[0]
}

const ENGLISH_PREFERENCE = /^(?:(?:please\s+)?(?:remember|prefer|always\s+use|default\s+to)|i(?:\s+would|'d)?\s+(?:prefer|always\s+use)|my\s+(?:default|preference)\s+is)\b/iu
const CHINESE_PREFERENCE = /^(?:(?:请(?:帮我)?)?记住|(?:以后|今后)(?:请|使用|用)|(?:我的?|我更)(?:偏好|喜欢|习惯)|(?:请)?(?:默认|始终)(?:使用|用|选择|设为|保持|是))/u
const HTML_BLOCK_OPEN = /^ {0,3}<(pre|code|blockquote)(?=[\t />]|$)/iu
const HTML_BLOCK_TAG = /<(\/?)(pre|code|blockquote)(?=[\t />])[^>]*>/giu

function directPreference(lines: readonly string[]): string | undefined {
  let fence: string | undefined
  let htmlBlock: { tag: string; depth: number } | undefined
  let quote = false
  for (const raw of lines) {
    const text = raw.trim()
    if (htmlBlock === undefined && !fence) {
      const opened = HTML_BLOCK_OPEN.exec(raw)?.[1]
      if (opened) {
        htmlBlock = { tag: opened.toLowerCase(), depth: 0 }
        quote = false
      }
    }
    if (htmlBlock) {
      for (const [, closing, tag] of raw.matchAll(HTML_BLOCK_TAG)) {
        if (tag.toLowerCase() !== htmlBlock.tag) continue
        htmlBlock.depth += closing ? -1 : 1
        if (closing && htmlBlock.depth <= 0) {
          htmlBlock = undefined
          break
        }
      }
      if (htmlBlock && htmlBlock.depth === 0) htmlBlock.depth = 1
      continue
    }
    if (!fence && text.startsWith('>')) {
      quote = true
      continue
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(raw)
    if (marker) {
      const [, delimiter, suffix] = marker
      if (!fence) fence = delimiter
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && suffix.trim() === '') fence = undefined
      quote = false
      continue
    }
    if (!text) quote = false
    if (!fence && !quote && !/^(?: {4}| {0,3}\t)/u.test(raw)
      && (ENGLISH_PREFERENCE.test(text) || CHINESE_PREFERENCE.test(text))) return text
  }
  return undefined
}

