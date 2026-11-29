import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { registerSessionAsideCommands } from '../src/client/session-aside-commands.ts'

type Command = Parameters<Context['commandUi']['register']>[0]
type Source = Parameters<Context['inputTriggers']['registerSource']>[0]
const session = { sessionId: 'chat-a' } as Parameters<Command['available']>[0]
function install() {
  const commands = new Map<string, Command>()
  let source!: Source
  const notify = vi.fn()
  registerSessionAsideCommands({
    effect: (run: () => unknown) => run(),
    locale: { bind: () => (key: string) => key },
    commandUi: { register: (item: Command) => commands.set(item.name, item) },
    inputTriggers: { registerSource: (item: Source) => { source = item } },
    conversation: { input: { for: () => ({ notify }) } }, sessions: { scope: () => ({}) },
  } as unknown as Context)
  const match = (line: string, attachments = 0) => source.matchEnter!(session, line, new AbortController().signal, { attachments })
  return { commands, source, match, notify }
}

it('registers the two SDK commands for a selected session and reports a missing panel', () => {
  const { commands, notify } = install()
  expect([...commands.keys()]).toEqual(['side', 'btw'])
  for (const item of commands.values()) {
    expect(item.available({ sessionId: '' } as typeof session)).toBe(false)
    expect(item.available(session)).toBe(true)
    if (item.ui.kind !== 'action') throw new Error('Expected a client action')
    item.ui.run(session)
  }
  expect(notify.mock.calls).toEqual([['error', 'asideNeedsSession'], ['error', 'asideNeedsSession']])
})

it('routes an inline question to the same session only and preserves refused drafts', async () => {
  const { match } = install()
  expect(await match('/sidebar question')).toBeUndefined()
  expect(await match('/side')).toBeUndefined()
  await expect(match('/side question', 1)).rejects.toThrow('asideTextOnly')
  await expect(match('/btw ' + 'x'.repeat(2401))).rejects.toThrow('asideTextOnly')
  const outcome = await match('/btw private question')
  if (typeof outcome !== 'object' || !('claim' in outcome)) throw new Error('Expected a native claim')
  expect(await outcome.claim.submit('private question', {} as Context, [])).toEqual({ kind: 'error', text: 'asideNeedsSession' })
  let detail: unknown
  window.addEventListener('dsh:open-session-aside', event => {
    detail = (event as CustomEvent).detail
    event.preventDefault()
  }, { once: true })
  expect(await outcome.claim.submit('private question', {} as Context, [])).toEqual({ kind: 'success' })
  expect(detail).toEqual({ sessionId: 'chat-a', mode: 'btw', question: 'private question' })
})
