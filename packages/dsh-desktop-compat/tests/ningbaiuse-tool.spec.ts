import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { installNingbaiuse } from '../src/ningbaiuse-tool.ts'
import { addWindowSnapshotId } from '../src/ningbaiuse-window.ts'

const browser = 'mcp__playwright-mcp__browser_snapshot'
const computer = 'cua_driver_native__get_window_state'
const rows = ['### Snapshot', ...Array.from({ length: 30 }, (_, i) => `- button "Action ${i}" [ref=e${i}]`)].join('\n')
const text = { type: 'text', text: rows }
const accept = { kind: 'accept' }
const windowText = 'window_id=42 pid=37 elements=1\r\n\r\n- Window "Editor"\r\n  - [18] Button "Save"'
const snapshot = { window_id: 42, pid: 37, snapshot_id: 's00000001' }

function fixture() {
  const ctx = new Context()
  const agent = { id: 'agent' }, sibling = { id: 'sibling' }
  const admitted = {}
  const signal = new AbortController().signal
  const defs = [
    { name: browser, parameters: { properties: {} } },
    { name: computer, parameters: { required: ['window_id'], properties: { query: {}, include_screenshot: {}, max_elements: {} } } },
  ]
  const register = vi.fn()
  const definitions = vi.fn((owner, step) => owner === agent && (!step || step === admitted) ? defs : [])
  Object.assign(ctx, { tools: { register, definitions } })
  installNingbaiuse(ctx)
  const [definition, activation] = register.mock.calls[0]!
  const invocation = (name = browser, owner = agent, live = signal) => ({ name, agent: owner, toolSet: admitted, token: Symbol(), signal: live })
  const arm = (args = {}, exec = invocation('ningbaiuse')) => definition.execute({ surface: 'browser', query: 'Action 12', ...args }, exec)
  const run = (exec: ReturnType<typeof invocation>) => ctx.waterfall(ctx, 'tools/execute', exec as never, async () => ({ content: [text], isError: false }) as never)
  const post = (exec: ReturnType<typeof invocation>, result: unknown = { isError: false, content: [text] }, decision: unknown = accept) =>
    ctx.waterfall(ctx, 'tools/post-execute', exec as never, result as never, async () => decision as never)
  return { ctx, agent, sibling, invocation, arm, run, post, activation, definition, definitions, signal }
}

afterEach(() => { vi.useRealTimers() })

it('advertises direct native shortcuts and verifies actions using fresh references', () => {
  const { description } = fixture().definition
  expect(description).toMatch(/small pages use the native snapshot directly/)
  expect(description).toMatch(/CUA use get_window_state with query and include_screenshot=false directly/)
  expect(description).toMatch(/Refresh after actions or window changes and use the new refs/)
})

it('binds the native text index to the same public snapshot ID without changing its header, rows or typed result', async () => {
  const f = fixture()
  const value = { structuredContent: { ...snapshot, privateField: 'never disclose', elements: [{ element_token: 'private' }] } }
  const result = { isError: false, value, content: [{ type: 'text', text: windowText }] }
  const expected = windowText.replace('elements=1', 'elements=1\r\nsnapshot_id=s00000001')
  for (const name of [computer, 'mcp__cua-driver-mcp__get_window_state']) {
    const direct = await f.post(f.invocation(name), result)
    expect(direct.content).toEqual([{ type: 'text', text: expected }])
    expect(direct).not.toHaveProperty('value')
  }
  expect(addWindowSnapshotId(expected, value)).toBe(expected)
  await f.arm({ surface: 'computer', query: 'Save' })
  const prepared = f.invocation(computer)
  await f.run(prepared)
  const projected = await f.post(prepared, result)
  expect(projected.content[0].text).toContain('snapshot_id=s00000001')
  expect(projected.content[0].text).toContain('[18] Button "Save"')
  expect(projected.content[0].text).not.toContain('private')
  expect(result.content[0].text).toBe(windowText)
})

it('leaves other windows, invalid identifiers, refusals, replacements and images untouched', async () => {
  const f = fixture()
  const exec = f.invocation(computer)
  for (const invalid of [
    { pid: '37' }, { pid: 38 }, { window_id: 43 }, { window_id: Infinity }, { snapshot_id: 123 },
    { snapshot_id: 's00000001\n' }, { snapshot_id: 's0000000/' }, { snapshot_id: 'ok'.repeat(100) },
  ]) expect(addWindowSnapshotId(windowText, { structuredContent: { ...snapshot, ...invalid } })).toBe(windowText)
  const result = { isError: false, value: { structuredContent: snapshot }, content: [{ type: 'text', text: windowText }] }
  const ambiguous = windowText + '\nwindow_id=99 pid=195 elements=1'
  expect(addWindowSnapshotId(ambiguous, result.value)).toBe(ambiguous)
  const mixed = { ...result.value, content: [{ type: 'text', text: windowText }, { type: 'image' }] }
  expect(addWindowSnapshotId(windowText, mixed)).toBe(windowText)
  for (const name of [browser, 'other__get_window_state', 'cua_driver_native__window_state']) {
    expect(await f.post(f.invocation(name), result)).toBe(accept)
  }
  for (const decision of [{ kind: 'block', feedback: [] }, { kind: 'accept', content: [] }, { kind: 'accept', value: null }]) {
    expect(await f.post(exec, result, decision)).toBe(decision)
  }
  expect(await f.post(exec, { ...result, isError: true })).toBe(accept)
  expect(await f.post(exec, { ...result, content: [...result.content, { type: 'image' }] })).toBe(accept)
  expect(await f.post(f.invocation(computer, f.agent, AbortSignal.abort()), result)).toBe(accept)
  const differentResult = { ...result, content: [{ type: 'text', text: 'Policy redacted the state.' }] }
  expect(await f.post(exec, differentResult)).toBe(accept)
})

it('offers only currently scoped tools, checks step admission and never runs the capture itself', async () => {
  const f = fixture()
  expect(f.activation.when({ agent: f.sibling, signal: f.signal })).toBe(false)
  expect(f.activation.when({ agent: f.agent, signal: f.signal })).toBe(true)
  expect(f.activation.when({ agent: f.agent, signal: AbortSignal.abort() })).toBe(false)
  await expect(f.arm({}, { ...f.invocation('ningbaiuse'), toolSet: {} })).rejects.toThrow(/No matching/)
  await expect(f.arm({ tool: 'mcp__playwright-mcp__browser_click' })).rejects.toThrow(/No matching/)
  await expect(f.arm({ surface: 'computer', query: 'Save', limit: 8 })).resolves.toContain('Next call ' + computer)
  const hint = await f.arm({ surface: 'computer', query: 'Save' })
  expect(hint).toContain('"include_screenshot":false')
  expect(hint).toContain('"query":"Save"')
  expect(hint).toMatch(/max_elements/)
  expect(hint).toMatch(/window_id/)
  const grouped = await f.arm({ surface: 'computer', query: 'Project Save' })
  expect(grouped).not.toMatch(/"query"|max_elements/)
  await expect(f.arm({ limit: 200 })).rejects.toThrow(/limit/)
})

it('binds the projection to one started observation and one Agent even when calls settle out of order', async () => {
  const f = fixture()
  expect(await f.arm()).toContain(browser)
  const first = f.invocation(), parallel = f.invocation(), other = f.invocation(browser, f.sibling)
  await f.run(first)
  await f.run(parallel)
  await f.run(other)
  expect(await f.post(parallel)).toBe(accept)
  expect(await f.post(other)).toBe(accept)
  const result = await f.post(first)
  expect(result.content[0].text).toContain('Action 12')
  expect(result.content[0].text).toContain('[ref=e12]')
  expect(result.content[0].text).not.toContain('Action 13')
  expect(await f.post(first)).toBe(accept)
  const ordinary = f.invocation()
  await f.run(ordinary)
  expect(await f.post(ordinary)).toBe(accept)
})

it('preserves privacy policy replacements, native failures and images exactly', async () => {
  const f = fixture()
  for (const decision of [{ kind: 'block', feedback: [{ type: 'text', text: 'denied' }] },
    { kind: 'accept', content: [{ type: 'text', text: 'redacted' }] }, { kind: 'accept', value: 'sanitized' }]) {
    await f.arm()
    const read = f.invocation()
    await f.run(read)
    expect(await f.post(read, undefined, decision)).toBe(decision)
  }
  for (const result of [{ isError: true, content: [text] }, { isError: false, content: [text, { type: 'image' }] }]) {
    await f.arm()
    const read = f.invocation()
    await f.run(read)
    expect(await f.post(read, result)).toBe(accept)
  }
})

it('disarms after a native pre-dispatch rejection or cancellation, and expires unused options', async () => {
  const f = fixture()
  await f.arm()
  f.ctx.emit(f.ctx, 'tools/result', f.invocation() as never, { isError: true } as never)
  const next = f.invocation()
  await f.run(next)
  expect(await f.post(next)).toBe(accept)
  await f.arm()
  const controller = new AbortController(), interrupted = f.invocation(browser, f.agent, controller.signal)
  await f.run(interrupted)
  controller.abort()
  expect(await f.post(interrupted)).toBe(accept)
  await expect(f.arm({}, f.invocation('ningbaiuse', f.agent, controller.signal))).rejects.toThrow()
  vi.useFakeTimers()
  await f.arm()
  vi.advanceTimersByTime(5 * 60_000 + 1)
  const expired = f.invocation()
  await f.run(expired)
  expect(await f.post(expired)).toBe(accept)
})
