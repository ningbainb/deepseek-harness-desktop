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

function extractTurnQuery(
  session: { header: SessionHeader; events: readonly SessionEvent[] }, endExclusive: number, preserveIndentation = false,
): string {
  if (session.header.origin === 'subagent') return ''
  const events = session.events
  let start = endExclusive - 1
  while (start >= 0 && events[start]?.type !== 'turn/start') start--
  if (start < 0) return ''
  let query = ''
  for (let index = start + 1; index < endExclusive && query.length < MAX_MEMORY_QUERY_LENGTH; index++) {
    const event = events[index]
    if (event.type !== 'user/message') continue
    const input = extractDirectUserText(event.data)
    const text = preserveIndentation ? input.trimEnd() : input.trim()
    if (text) query = [query, text].filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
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
  const text = extractTurnQuery(snapshot, end + 1, passive)
  return proposeMemoryFromUserQuery(text, passive)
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

function directPreference(lines: readonly string[]): string | undefined {
  let fence: string | undefined
  let quote = false
  for (const raw of lines) {
    const text = raw.trim()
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

