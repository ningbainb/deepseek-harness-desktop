import { expect, it } from 'vitest'
import { targetEvidence } from '../src/ningbaiuse-targets.ts'

type ToolExecution = Parameters<ReturnType<typeof targetEvidence>['start']>[0]

function sessionCalls() {
  const agent = { session: {} }
  return (name: string, args = {}) => ({ name, agent, arguments: args, token: Symbol() }) as unknown as ToolExecution
}

it('a delayed duplicate observation cannot restore a consumed one-action target', () => {
  const targets = targetEvidence(), call = sessionCalls()
  const snapshot = call('mcp__playwright-mcp__browser_snapshot')
  const click = call('mcp__playwright-mcp__browser_click', { target: 'e12' })
  const evidence = { state: 'ready' as const, refs: ['e12'], selectors: [] }
  targets.start(snapshot, true)
  targets.finish(snapshot, evidence)
  expect(targets.check(click, true)).toBeUndefined()
  expect(targets.consumed(click)).toBe(true)
  targets.finish(snapshot, evidence)
  expect(targets.check(call(click.name, { target: 'e12' }))).toMatch(/expired/i)
})

it.each([['e123'], ['e123', 'e456']])('matches only complete displayed locators', (...refs) => {
  const targets = targetEvidence(), call = sessionCalls()
  const snapshot = call('mcp__playwright-mcp__browser_snapshot')
  const click = (target: string) => call('mcp__playwright-mcp__browser_click', { target })
  targets.start(snapshot, true)
  targets.finish(snapshot, { state: 'ready', refs, selectors: ['e9'] })
  for (const ref of refs) expect(targets.check(click(ref))).toBeUndefined()
  expect(targets.check(click('e12'))).toMatch(/not shown/i)
  expect(targets.check(click('e9'))).toMatch(/not shown/i)
})

it.each([
  { refs: ['e1', 'e2'], absent: ['e1\0e2', '1', ''] },
  { refs: ['\0e1'], absent: ['e1', '', '\0'] },
  { refs: ['e1\0e2', 'e3'], absent: ['e1', 'e2', 'e2\0e3'] },
])('preserves literal locator identity even across control characters', ({ refs, absent }) => {
  const targets = targetEvidence(), call = sessionCalls()
  const snapshot = call('mcp__playwright-mcp__browser_snapshot')
  const click = (target: string) => call('mcp__playwright-mcp__browser_click', { target })
  targets.start(snapshot, true)
  targets.finish(snapshot, { state: 'ready', refs, selectors: [] })
  for (const ref of refs) expect(targets.check(click(ref))).toBeUndefined()
  for (const ref of absent) expect(targets.check(click(ref))).toMatch(/not shown/i)
})
