import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { expect, test } from 'vitest'
import { proposeMemoryFromUserQuery, proposeTurnMemory } from '../src/core/query.ts'

function user(text: string, source = 'user') {
  return { type: 'user/message', data: { source: { kind: source }, content: [{ type: 'text', text }] } } as SessionEvent
}

test('proposes only bounded direct user observations from the last completed turn', () => {
  const header = {} as SessionHeader
  const events = [
    { type: 'turn/start' } as SessionEvent,
    user('Ordinary task question'),
    user('Prefer a background instruction', 'injection'),
    user('以后请使用常规 TypeScript'),
    { type: 'turn/end' } as SessionEvent,
    { type: 'turn/start' } as SessionEvent,
    user('Remember a turn that has not ended'),
  ]
  expect(proposeTurnMemory({ header, events }, true)).toBe('以后请使用常规 TypeScript')
  expect(proposeTurnMemory({ header, events: events.slice(0, 4) }, false)).toBeUndefined()
  expect(proposeTurnMemory({ header: { ...header, origin: 'subagent' }, events }, false)).toBeUndefined()
})

test('an explicit request can propose ordinary user text after the turn', () => {
  const header = {} as SessionHeader
  const end = { type: 'turn/end' } as SessionEvent
  const events = [{ type: 'turn/start' } as SessionEvent, user('Check this report'), end]
  expect(proposeTurnMemory({ header, events }, false)).toBe('Check this report')
  expect(proposeTurnMemory({ header, events }, true)).toBeUndefined()
})

test.each([
  'What does "I prefer short headings" mean here?',
  '请解释“以后请用短标题”这句话。',
  'Summarize this quote.\n> Please remember the old style guide.',
  'Summarize this example.\n```text\nPlease remember the old style guide.\n```',
  'Summarize this example.\n~~~~text\n```\nI prefer the old style guide.\n~~~~',
])('does not infer a passive user preference from material under discussion (%s)', text => {
  expect(proposeMemoryFromUserQuery(text, true)).toBeUndefined()
  expect(proposeMemoryFromUserQuery(text, false)).toBeDefined()
})

test('keeps the direct preference after discarding the quoted text and code', () => {
  const text = '> Please remember the legacy checklist.\n```md\nI prefer its old formatting.\n```\nMy preference is numbered sections.'
  expect(proposeMemoryFromUserQuery(text, true)).toBe('My preference is numbered sections.')
  expect(proposeMemoryFromUserQuery('请记住我喜欢无衬线字体。', true)).toBe('请记住我喜欢无衬线字体。')
})

test.each(['    ', '\t', ' \t'])('preserves a leading Markdown code indent when extracting an ended turn (%j)', indent => {
  const header = {} as SessionHeader
  const events = [
    { type: 'turn/start' } as SessionEvent,
    user(`${indent}Please remember this formatting example.`),
    { type: 'turn/end' } as SessionEvent,
  ]
  expect(proposeTurnMemory({ header, events }, true)).toBeUndefined()
  expect(proposeTurnMemory({ header, events }, false)).toBe('Please remember this formatting example.')
})

test.each([
  '<pre>\nRemember to keep this sample.\n</pre>',
  '<CODE class="example">\nRemember to keep this sample.\n</CODE>',
  '<blockquote><blockquote>\nRemember to keep this sample.\n</blockquote>\nRemember to keep the outer quotation.\n</blockquote>',
])('omits HTML literals and resumes after their closing tag (%j)', literal => {
  expect(proposeMemoryFromUserQuery(literal, true)).toBeUndefined()
  expect(proposeMemoryFromUserQuery(literal + '\nMy preference is a thin border.', true)).toBe('My preference is a thin border.')
})

test('a pending quote or fence in one user message does not mark the next message as a literal', () => {
  const header = {} as SessionHeader
  for (const sample of ['> Remember the old fixture.', '```text\nRemember the old fixture.']) {
    const events = [
      { type: 'turn/start' } as SessionEvent,
      user(sample), user('I prefer numbered subsections.'),
      { type: 'turn/end' } as SessionEvent,
    ]
    expect(proposeTurnMemory({ header, events }, true)).toBe('I prefer numbered subsections.')
  }
})
