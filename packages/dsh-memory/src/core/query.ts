import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  MAX_MEMORY_QUERY_LENGTH,
} from './schema.ts'

function textFromEvent(event: SessionEvent): string {
  if (event.type !== 'user/message' || event.data.source.kind !== 'user') return ''
  return directUserText(event.data)
}

function directUserText(message: UserMessage): string {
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
    .trim()
}

/** Read uncommitted direct-user input from the official pre-step admission batch. */
export function extractPendingUserQuery(header: SessionHeader, messages: readonly UserMessage[]): string {
  if (header.origin === 'subagent') return ''
  return messages.map(directUserText).filter(Boolean).join('\n').slice(0, MAX_MEMORY_QUERY_LENGTH)
}

function extractTurnQuery(session: { header: SessionHeader; events: readonly SessionEvent[] }, endExclusive: number): string {
  if (session.header.origin === 'subagent') return ''
  const events = session.events
  let start = endExclusive - 1
  while (start >= 0 && events[start]?.type !== 'turn/start') start--
  if (start < 0) return ''
  let query = ''
  for (let index = start + 1; index < endExclusive && query.length < MAX_MEMORY_QUERY_LENGTH; index++) {
    const text = textFromEvent(events[index])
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
  const text = extractTurnQuery(snapshot, end + 1)
  return proposeMemoryFromUserQuery(text, passive)
}

export function proposeMemoryFromUserQuery(text: string, passive: boolean): string | undefined {
  if (!text) return undefined
  const lines = text.split(/[\r\n]+/u).map(line => line.trim()).filter(Boolean)
  const observation = lines.find(line => /(?:\b(?:prefer|remember|always use|default to)\b|记住|偏好|默认|以后(?:请|用)|始终)/iu.test(line))
  const proposed = observation ?? (passive ? undefined : lines[0])
  return proposed ? [...proposed].slice(0, 320).join('') : undefined
}

