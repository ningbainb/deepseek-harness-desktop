import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AskAboutSelection } from '../src/client/AskAboutSelection.tsx'

afterEach(() => { document.getSelection()?.removeAllRanges(); cleanup() })

function chat(sessionId: string, content: string, ask: (text: string) => boolean) {
  return render(<div data-conversation-content="" data-conversation-session={sessionId}>
    <div dangerouslySetInnerHTML={{ __html: content }} />
    <div data-text-interaction-surface="" aria-hidden="true" />
    <AskAboutSelection sessionId={sessionId} label={'Ask ' + sessionId} onAsk={ask} />
  </div>)
}
const assistant = (body: string) => '<div data-chat-flow-kind="assistant-step"><div data-text-interaction-source>' + body + '</div></div>'
const user = '<div data-chat-flow-kind="user"><div data-message-bubble data-text-interaction-source><span><span id="user">hello</span></span><pre id="extra">extra data</pre></div></div>'

function select(start: string, end = start) {
  const from = document.querySelector(start)!.firstChild!
  const to = document.querySelector(end)!.firstChild!
  const range = document.createRange()
  range.setStart(from, 0)
  range.setEnd(to, to.textContent!.length)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
}

it('offers one explicit action for the owning pane and keeps the native Quote action', async () => {
  const askFirst = vi.fn(() => true), askSecond = vi.fn(() => true)
  const first = chat('first', assistant('<p id="answer">Visible response</p>'), askFirst)
  chat('second', user, askSecond)
  select('#answer')
  const surface = first.container.querySelector('[data-text-interaction-surface]')!
  await act(async () => {
    surface.innerHTML = '<button>Quote</button>'
    surface.setAttribute('aria-hidden', 'false')
  })
  expect(surface.contains(screen.getByRole('button', { name: 'Ask first' }))).toBe(true)
  expect(screen.getByRole('button', { name: 'Quote' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Ask second' })).toBeNull()
  expect(askFirst).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Ask first' }))
  expect(askFirst.mock.calls).toEqual([['Visible response']])
  expect(document.getSelection()?.isCollapsed).toBe(true)
  select('#user')
  fireEvent.click(screen.getByRole('button', { name: 'Ask second' }))
  expect(askSecond.mock.calls).toEqual([['hello']])
})

it('rejects cross-source, cross-session, reasoning, tool, controls and hidden text', () => {
  chat('test', [
    assistant('<p id="a">first</p><span hidden id="secret">private</span><p id="b">last</p>'),
    assistant('<p id="next">second message</p><span contenteditable="true" id="edit">draft</span>'),
    '<div data-chat-flow-kind="assistant-step"><div data-variant="think"><span data-text-interaction-source id="thought">thinking</span></div></div>',
    '<div data-chat-flow-kind="tool"><span data-text-interaction-source id="tool">output</span></div>',
    user,
  ].join(''), vi.fn(() => true))
  chat('other', assistant('<p id="other">other pane</p>'), vi.fn(() => true))
  for (const [start, end] of [
    ['#a', '#b'], ['#a', '#next'], ['#a', '#other'], ['#thought', '#thought'], ['#secret', '#secret'],
    ['#tool', '#tool'], ['#edit', '#edit'], ['#extra', '#extra'],
  ] as const) {
    select(start, end)
    expect(screen.queryAllByRole('button')).toEqual([])
  }
})

it('limits UTF-16 length, rechecks on click, and preserves selection when the aside is busy', () => {
  const text = '字'.repeat(798) + '\u{20000}'
  const ask = vi.fn(() => false)
  chat('s', assistant('<span id="limit">' + text + '</span><span id="plus">x</span>'), ask)
  select('#limit', '#plus')
  expect(screen.queryByRole('button')).toBeNull()
  select('#limit')
  const button = screen.getByRole('button', { name: 'Ask s' })
  fireEvent.click(button)
  expect(ask.mock.calls).toEqual([[text]])
  expect(document.getSelection()?.toString()).toBe(text)
  document.getSelection()?.removeAllRanges()
  fireEvent.click(button)
  expect(ask).toHaveBeenCalledTimes(1)
})
