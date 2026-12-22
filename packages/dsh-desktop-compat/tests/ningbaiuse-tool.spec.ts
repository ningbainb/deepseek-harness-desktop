import { Context } from '@deepseek-ai/cordis'
import { ToolStep, type ToolRunContext } from '../src/ningbaiuse-registry.ts'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installNingbaiuse } from '../src/ningbaiuse-tool.ts'
import { addWindowSnapshotId } from '../src/ningbaiuse-window.ts'
import { installControlToolApproval } from '../src/control-tool-approval.ts'

const browser = 'mcp__playwright-mcp__browser_snapshot'
const computer = 'cua_driver_native__get_window_state'
const rows = ['### Snapshot', ...Array.from({ length: 30 }, (_, i) => `- button "Action ${i}" [ref=e${i}]`)].join('\n')
const text = { type: 'text', text: rows }
const accept = { kind: 'accept' }
const windowText = 'window_id=42 pid=37 elements=1\r\n\r\n- Window "Editor"\r\n  - [18] Button "Save"'
const snapshot = { window_id: 42, pid: 37, snapshot_id: 's00000001' }

function fixture(playRoot?: string) {
  const ctx = new Context()
  const agent = { id: 'agent', session: { id: 'session', header: { cwd: playRoot } } }, sibling = { id: 'sibling', session: {} }
  const signal = new AbortController().signal
  const defs = [
    { name: browser, parameters: { properties: {} } },
    { name: computer, parameters: { required: ['window_id'], properties: { query: {}, include_screenshot: {}, max_elements: {} } } },
  ]
  const include = vi.fn()
  const guard = vi.fn()
  let ptc = false
  const getAll = (owner: unknown) => ptc ? [{ name: 'run_code' }] : [
    ...owner === agent ? defs : [],
    ...include.mock.calls.flatMap(([entries]) => entries.getAll(owner)),
  ]
  const get = (name: string, owner: unknown) => getAll(owner).find(tool => tool.name === name)
  const checkGuards = (exec: unknown) => {
    const reason = guard.mock.calls[0]![0](exec)
    return reason ? { reason } : undefined
  }
  Object.assign(ctx, { tools: { include, getAll, get, guard, checkGuards } })
  ctx.provide('agents' as never, { list: () => [agent, sibling] } as never)
  let workspaceAccess = true
  if (playRoot) {
    const owner = { principalId: 'owner', source: 'desktop' }
    ctx.provide('userScope' as never, { availabilityState: () => 'ready', localPrincipal: () => ({ id: 'owner' }),
      currentScope: () => owner, canAccess: (_scope: unknown, resource: { kind: string }) => ({ allowed: resource.kind !== 'workspace' || workspaceAccess }) } as never)
    ctx.provide('workspaceRegistry' as never, { archivedSessionIds: [],
      list: () => [{ id: 'workspace', path: playRoot, sessionIds: [agent.session.id] }] } as never)
  }
  installNingbaiuse(ctx, playRoot)
  const [registry] = include.mock.calls[0]!
  const definition = registry.get('ningbaiuse')
  const available = (owner: object = agent) => !!registry.get('ningbaiuse', owner)
  const invocation = (name = browser, owner: object = agent, live = signal) => ({
    name, agent: owner, toolStep: ToolStep.capture(ctx.tools, owner as never), token: Symbol(), signal: live,
  })
  const arm = (args = {}, exec = invocation('ningbaiuse')) => definition.execute({ surface: 'browser', query: 'Action 12', ...args }, exec)
  const run = (exec: ReturnType<typeof invocation>) => ctx.waterfall(ctx, 'tools/execute', exec as never, async () => ({ content: [text], isError: false }) as never)
  const post = (exec: ReturnType<typeof invocation>, result: unknown = { isError: false, content: [text] }, decision: unknown = accept) =>
    ctx.waterfall(ctx, 'tools/post-execute', exec as never, result as never, async () => decision as never)
  const user = (question: string, kind = 'user') => ctx.emit(ctx, 'session/event', agent.session as never, {
    type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text: question }] },
  } as never)
  const action = (name: string, args: unknown) => ({ ...invocation(name), arguments: args })
  const check = (call: ReturnType<typeof action>) => guard.mock.calls[0]![0](call)
  return { ctx, agent, sibling, invocation, arm, run, post, available, definition, signal, user, action, check, defs,
    setProgramRoot: (value: boolean) => { ptc = value; ctx.emit('tools/change') },
    setWorkspaceAccess: (allowed: boolean) => { workspaceAccess = allowed } }
}

function replayTransport(f: ReturnType<typeof fixture>, handle: (name: string, args: Record<string, unknown>) => {
  isError: boolean; content: { type: string; text: string }[]; value?: object
}) {
  const approvals: string[] = []
  let denied: string | undefined
  installControlToolApproval(f.ctx)
  function authorize(toolName: string) {
    approvals.push(toolName)
    return toolName === denied ? 'rejected' : 'allowed-once'
  }
  f.ctx.provide('approval' as never, { request: async ({ toolName }: { toolName: string }) => authorize(toolName) } as never)
  for (const definition of f.defs) Object.assign(definition, {
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args: unknown, value: { content: unknown }) => value.content },
    execute: async (args: Record<string, unknown>, exec: ToolRunContext) => {
      expect(typeof exec.parent?.token).toBe('symbol')
      expect(exec.parent).toHaveProperty('host', undefined)
      expect(exec.definition).toBe(definition)
      expect(exec.toolStep?.declares(exec.definition!)).toBe(true)
      const { value, content } = handle(definition.name, args)
      return { ...value, content }
    },
  })
  async function native(name: string, args: Record<string, unknown> = {}, callId?: string, signal = f.signal) {
    const exec = { ...f.action(name, args), callId, signal }
    const accepted = f.check(exec)
    if (accepted) return { isError: true, content: [{ type: 'text', text: accepted }] }
    const policy = await f.ctx.waterfall(f.ctx, 'tools/pre-execute', exec as never, async () => ({ kind: 'allow' }) as never)
    if (policy.kind === 'deny' || policy.kind === 'cancel' || (policy.kind === 'ask' && authorize(name) === 'rejected')) {
      const failure = { isError: true, content: [{ type: 'text', text: 'Denied by fixture' }] }
      f.ctx.emit(f.ctx, 'tools/result', exec as never, failure as never)
      return failure
    }
    const result = await f.ctx.waterfall(f.ctx, 'tools/execute', exec as never, async () => handle(name, args) as never)
    const decision = await f.post(exec, result)
    const final = { ...result, content: decision.content ?? result.content }
    f.ctx.emit(f.ctx, 'tools/result', exec as never, final as never)
    return final
  }
  return { native, approvals, refuse: (name: string) => { denied = name } }
}

it.each([false, true])('records a verified browser workflow and replays fresh, healed locators (explicit record: %s)', async explicit => {
  const root = await mkdtemp(join(tmpdir(), 'dshplay-test-'))
  try {
    const f = fixture(root)
    const type = 'mcp__playwright-mcp__browser_type'
    const click = 'mcp__playwright-mcp__browser_click'
    f.defs.push({ name: type, parameters: { properties: {} } }, { name: click, parameters: { properties: {} } })
    const calls: { name: string; args: unknown }[] = []
    let saving = false, completed = 0, ambiguous = false, verify = true, healedRef = 'e9'
    let page = 'https://notes.example.test/board?customer=private'
    let visibleNote = 'existing private note'
    let interruptOnType = false
    const read = () => ({ isError: false, content: [{ type: 'text', text: [
      '### Page', `- Page URL: ${page}`, '### Snapshot', '```yaml',
      '- region "Personal notes"', `  - textbox "Note" [ref=e1]: ${visibleNote}`, `  - button "Save" [ref=${completed < 2 ? 'e2' : healedRef}]`,
      ...(ambiguous ? ['  - button "Save" [ref=e999]'] : []),
      ...(saving && verify ? ['  - status: Saved successfully'] : []), '```',
    ].join('\n') }] })
    const { native, approvals, refuse } = replayTransport(f, (name, args) => {
      calls.push({ name, args })
      if (name === type) { saving = false; visibleNote = String(args.text) }
      if (name === type && interruptOnType) f.user('Stop this workflow.')
      if (name === click) { completed++; saving = true }
      return name === browser ? read() : { isError: false, content: [] }
    })
    const workflow = 'Type "private customer note" into the "Note" field, then click "Save", then verify "Saved successfully".'
    f.user((explicit ? '/dshplay record\n' : '') + workflow)
    await native(browser)
    expect((await native(type, { target: 'e1', text: 'private customer note' })).isError).toBe(false)
    await native(browser)
    expect((await native(click, { target: 'e2' })).isError).toBe(false)
    const verified = await native(browser)
    const id = /Replay ID: ([a-f0-9]{32})/u.exec(verified.content[0].text)?.[1]
    expect(id).toBeDefined()
    const replay = () => f.definition.execute({ surface: 'browser', play: id }, f.invocation('ningbaiuse'))
    await expect(replay()).rejects.toThrow(/authorized/u)
    f.user(`/dshplay replay ${id}\n[["plugin request"]]`, 'plugin')
    await expect(replay()).rejects.toThrow(/authorized/u)
    saving = false
    f.user(`/dshplay replay ${id}\n[["row one"],["row two"]]`)
    expect((await native(click, { target: 'e2' })).isError).toBe(true)
    expect(await replay()).toMatch(/2\/2.*1 healed/u)
    expect(calls.filter(call => call.name === type).map(call => call.args)).toEqual([
      { target: 'e1', text: 'private customer note' }, { target: 'e1', text: 'row one' }, { target: 'e1', text: 'row two' },
    ])
    expect(calls.filter(call => call.name === click).map(call => call.args)).toEqual([{ target: 'e2' }, { target: 'e2' }, { target: 'e9' }])
    expect(approvals).toEqual([type, click, type, click, type, click])
    await expect(replay()).rejects.toThrow(/authorized/u)
    const files = await readdir(root, { recursive: true })
    const playFile = files.find(file => file.endsWith('.dshplay'))!
    const document = await readFile(join(root, playFile), 'utf8')
    expect(document).toMatch(/^---\r?\n/u)
    for (const privateText of ['existing private note', 'private customer note', 'row one', 'row two', 'customer=private', 'Personal notes', 'Saved successfully']) {
      expect(document).not.toContain(privateText)
    }
    saving = false
    f.user(`/dshplay replay ${id}\n[["row three"]]`)
    expect(await replay()).toMatch(/1\/1.*0 healed/u)
    ambiguous = true
    f.user(`/dshplay replay ${id}\n[["ambiguous row"]]`)
    expect(await replay()).toMatch(/0\/1.*Stopped before row 1, step 2/u)
    expect(completed).toBe(4)
    ambiguous = false
    f.setWorkspaceAccess(false)
    f.user(`/dshplay replay ${id}\n[["out of scope"]]`)
    await expect(replay()).rejects.toThrow(/authorization expired/u)
    f.setWorkspaceAccess(true)
    refuse(click)
    f.user(`/dshplay replay ${id}\n[["approval denied"]]`)
    expect(await replay()).toMatch(/0\/1.*native action did not confirm success/u)
    expect(completed).toBe(4)
    refuse('')
    verify = false
    healedRef = 'e18'
    f.user(`/dshplay replay ${id}\n[["verification failed"]]`)
    expect(await replay()).toMatch(/0\/1.*0 healed.*result verification unavailable/u)
    expect(completed).toBe(5)
    expect(await readFile(join(root, playFile), 'utf8')).toBe(document)
    page = 'https://other.example.test/board'
    const before = calls.length
    f.user(`/dshplay replay ${id}\n[["different surface"]]`)
    expect(await replay()).toMatch(/0\/1.*Stopped before row 1, step 1/u)
    expect(calls.slice(before).map(call => call.name)).toEqual([browser])

    page = 'https://notes.example.test/board?customer=other'
    f.user(`/dshplay replay ${id}\n[["different customer"]]`)
    expect(await replay()).toMatch(/0\/1.*Stopped before row 1, step 1/u)
    expect(calls.slice(before).map(call => call.name)).toEqual([browser, browser])

    page = 'https://notes.example.test/board?customer=private'
    verify = true
    const parameters = ['  备忘 "A"  ', '']
    const start = calls.length
    f.user(`/dshplay replay ${id}\n[["valid"],["too","many"]]`)
    await expect(replay()).rejects.toThrow(/do not match/u)
    expect(calls).toHaveLength(start)
    f.user(`/dshplay replay ${id}\n` + JSON.stringify(parameters.map(value => [value])))
    expect(await replay()).toMatch(/2\/2 rows verified/u)
    expect(calls.slice(start).filter(call => call.name === type).map(call => call.args))
      .toEqual(parameters.map(text => ({ target: 'e1', text })))

    const beforeWithdrawal = calls.length
    f.user(`/dshplay replay ${id}\n[["replaced"]]`)
    const stale = f.invocation('ningbaiuse')
    const slot = f.defs.findIndex(def => def.name === click)
    const original = f.defs[slot]!
    f.defs[slot] = { ...original }
    await expect(f.definition.execute({ surface: 'browser', play: id }, stale)).rejects.toThrow(/unavailable in this step/)
    f.defs[slot] = original
    f.user(`/dshplay replay ${id}\n[["private binding"]]`)
    const direct = f.invocation('ningbaiuse')
    f.setProgramRoot(true)
    await expect(f.definition.execute({ surface: 'browser', play: id }, direct)).rejects.toThrow(/unavailable in this step/)
    f.setProgramRoot(false)
    expect(calls).toHaveLength(beforeWithdrawal)

    interruptOnType = true
    const stop = calls.length
    f.user(`/dshplay replay ${id}\n[["interrupted"],["never dispatched"]]`)
    expect(await replay()).toMatch(/0\/2.*Stopped/u)
    expect(calls.slice(stop).map(call => call.name)).toEqual([browser, type])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('replays a verified desktop action through the same window and a fresh snapshot index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dshplay-window-test-'))
  try {
    const f = fixture(root)
    const click = 'cua_driver_native__click'
    f.defs.push({ name: click, parameters: { properties: {} } })
    const window = { window_id: 42, pid: 37 }
    const observe = { ...window, include_screenshot: false }
    let saved = false, index = 18, count = 0
    const snapshotSequence: string[] = []
    const actions: Record<string, unknown>[] = []
    const { native } = replayTransport(f, (name, args) => {
      if (name === click) { actions.push(args); saved = true; return { isError: false, content: [] } }
      const snapshotId = snapshotSequence.shift() ?? 's' + String(++count).padStart(8, '0')
      const text = `window_id=42 pid=37 elements=1\n- Window "Editor"\n  - [${index}] Button "Save"`
        + (saved ? '\n  - Text "Saved successfully"' : '')
      if (snapshotSequence.length) saved = false
      return { isError: false, content: [{ type: 'text', text }], value: { structuredContent: { ...window, snapshot_id: snapshotId,
        elements: [{ element_index: index, enabled: true }] } } }
    })
    f.user('Click "Save", then verify "Saved successfully".')
    await native(computer, observe)
    await native(click, { ...window, element_index: 18, snapshot_id: 's00000001', delivery_mode: 'background' })
    const verified = await native(computer, observe)
    const id = /Replay ID: ([a-f0-9]{32})/u.exec(verified.content[0].text)?.[1]
    expect(id).toBeDefined()

    const replay = () => f.definition.execute({ surface: 'computer', play: id }, f.invocation('ningbaiuse'))
    f.user(`/dshplay replay ${id} window 99:37\n[[]]`)
    expect(await replay()).toContain('0/1 rows verified')
    expect(actions).toHaveLength(1)

    saved = false
    index = 25
    f.user(`/dshplay replay ${id} window 42:37\n[[]]`)
    expect(await replay()).toMatch(/1\/1.*1 healed/u)
    expect(actions[1]).toEqual({ ...window, snapshot_id: 's00000004', element_index: 25, delivery_mode: 'background' })

    // A stale successful result must not verify a later row or allow row three.
    saved = false
    snapshotSequence.push('s00000010', 's00000011', 's00000012', 's00000011')
    f.user(`/dshplay replay ${id} window 42:37\n[[],[],[]]`)
    expect(await replay()).toMatch(/1\/3.*Stopped at row 2: result verification unavailable/u)
    expect(actions).toHaveLength(4)

    saved = false
    snapshotSequence.push('s00000020', 's00000021', 's00000021')
    f.user(`/dshplay replay ${id} window 42:37\n[[],[]]`)
    expect(await replay()).toMatch(/1\/2.*Stopped before row 2, step 1/u)
    expect(actions).toHaveLength(5)

    // Identical content on consecutive rows is valid with fresh observations.
    snapshotSequence.push('s00000030', 's00000031', 's00000032', 's00000033')
    f.user(`/dshplay replay ${id} window 42:37\n[[],[]]`)
    expect(await replay()).toMatch(/2\/2 rows verified/u)
    expect(actions).toHaveLength(7)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([
  'Click "Open", then type "Ada" into "Name", then click "Apply".',
  '先点击“Open”，然后在“Name”输入框中输入“Ada”，最后点击“Apply”。',
])('binds each ordered action to its latest native observation and successful result: %s', async goal => {
  const f = fixture()
  const tree = '### Snapshot\n- button "Open" [ref=e1]\n- textbox "Name" [ref=e2]\n- button "Apply" [ref=e3]'
  const result = { isError: false, content: [{ type: 'text', text: tree }] }
  const observe = async () => { const read = f.invocation(); await f.run(read); return f.post(read, result) }
  const click = (ref: string) => f.action('mcp__playwright-mcp__browser_click', { target: ref })
  const finish = (call: ReturnType<typeof click>, failed = false) => f.ctx.emit(f.ctx, 'tools/result', call as never, { isError: failed } as never)
  f.user(goal)
  expect(f.check(click('e1'))).toBeTruthy()
  expect((await observe()).content[0].text).toContain('[ref=e1]')
  const first = click('e1')
  expect(f.check(first)).toBeUndefined()
  expect(f.check(f.action('mcp__playwright-mcp__browser_type', { target: 'e1', text: 'other' }))).toBeTruthy()
  await f.run(first)
  await observe()
  expect(f.check(click('e1'))).toBeTruthy()
  finish(first, true)
  expect((await observe()).content[0].text).toContain('[ref=e1]')
  const retry = click('e1')
  await f.run(retry)
  finish(first)
  expect(f.check(click('e1'))).toBeTruthy()
  finish(retry)
  expect((await observe()).content[0].text).toContain('[ref=e2]')
  const type = f.action('mcp__playwright-mcp__browser_type', { target: 'e2', text: 'Ada' })
  expect(f.check(type)).toBeUndefined()
  expect(f.check(f.action(type.name, { target: 'e2', text: 'other' }))).toBeTruthy()
  await f.run(type)
  finish(type)
  expect((await observe()).content[0].text).toContain('[ref=e3]')
  const last = click('e3')
  await f.run(last)
  finish(last)
  await observe()
  expect(f.check(click('e3'))).toBeTruthy()
  expect(f.check(click('e999'))).toBeTruthy()
})

it('resolves authority from admission when the claimed request changes or arrives again', async () => {
  const f = fixture()
  const initial = 'Click "Action 2", then click "Action 3".'
  const replacement = 'Click "Action 6", then click "Action 7".'
  const claim = () => f.ctx.emit(f.ctx, 'agent/inbox/claimed', { agent: f.agent,
    message: { source: { kind: 'user' }, content: [{ type: 'text', text: initial }] } } as never)
  const observe = async () => { const read = f.invocation(); await f.run(read); return (await f.post(read)).content[0].text }
  const click = (target: string) => f.action('mcp__playwright-mcp__browser_click', { target })
  claim()
  f.user(replacement)
  expect(await observe()).toContain('[ref=e6]')
  expect(f.check(click('e2'))).toBeTruthy()
  claim()
  f.user(initial)
  expect(await observe()).toContain('[ref=e2]')
  const first = click('e2')
  await f.run(first)
  f.ctx.emit(f.ctx, 'tools/result', first as never, { isError: false } as never)
  expect(await observe()).toContain('[ref=e3]')
  f.user(initial)
  expect(await observe()).toContain('[ref=e2]')
  expect(f.check(click('e3'))).toBeTruthy()
})

it('treats a requested checkbox as a mutation and a conditional missing-target stop as a guard', async () => {
  const f = fixture()
  const result = { isError: false, content: [{ type: 'text', text: '### Snapshot\n- button "Open" [ref=e1]' }] }
  const observe = async () => { const read = f.invocation(); await f.run(read); return f.post(read, result) }
  f.user('Click "Open", then check the "Remember me" checkbox. If it is missing, do not click anything.')
  expect((await observe()).content[0].text).toContain('[ref=e1]')
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'e1' })
  await f.run(click)
  f.ctx.emit(f.ctx, 'tools/result', click as never, { isError: false } as never)
  expect((await observe()).content[0].text).toContain('ref=NONE')
  expect(f.check(f.action(click.name, { target: 'e999' }))).toBeTruthy()
})

it('ignores aborted, incomplete and late receipts, and invalidates sibling evidence during an ordered step', async () => {
  const f = fixture()
  const other = { ...f.sibling, session: f.agent.session }
  const observe = async (owner = f.agent) => { const read = f.invocation(browser, owner); await f.run(read); return f.post(read) }
  const click = (ref: string) => f.action('mcp__playwright-mcp__browser_click', { target: ref })
  const finish = (call: ReturnType<typeof click>, result: object) => f.ctx.emit(f.ctx, 'tools/result', call as never, result as never)
  f.user('Click "Action 2", then click "Action 3".')
  await observe()
  await observe(other)
  const abort = new AbortController()
  const action = { ...click('e2'), signal: abort.signal }
  await f.run(action)
  expect(f.check({ ...click('e2'), agent: other })).toBeTruthy()
  abort.abort()
  finish(action, { isError: false })
  expect((await observe()).content[0].text).toContain('[ref=e2]')
  const retry = click('e2')
  await f.run(retry)
  finish(retry, {})
  expect((await observe()).content[0].text).toContain('[ref=e2]')
  const late = click('e2')
  await f.run(late)
  f.user('Click "Action 5", then click "Action 6".')
  finish(late, { isError: false })
  expect((await observe()).content[0].text).toContain('[ref=e5]')
})

it.each([
  'Click "Action 2". Never click "Action 2".',
  'Only click "Action 2" if "Ready" is visible.',
  'Click "Action 2", but only if "Ready" is visible.',
  'Click "Action 2" or "Action 3", whichever is available.',
])('keeps conflicting or unverified explicit prerequisites read-only: %s', async goal => {
  const f = fixture()
  f.user(goal)
  const read = f.invocation()
  await f.run(read)
  await f.post(read)
  expect(f.check(f.action('mcp__playwright-mcp__browser_click', { target: 'e2' }))).toBeTruthy()
  expect(f.check(f.action('mcp__playwright-mcp__browser_click', { target: 'e24' }))).toBeTruthy()
})

it('checks explicitly requested visible status in the next authorized snapshot after a successful action', async () => {
  const f = fixture()
  f.user('Click "Action 12", then verify "Changes saved" is visible.')
  const read = f.invocation()
  await f.run(read)
  const match = await f.post(read)
  expect(match.content[0].text).toContain('[ref=e12]')
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'e12' })
  expect(f.check(click)).toBeUndefined()
  await f.run(click)
  f.ctx.emit(f.ctx, 'tools/result', click as never, { isError: false } as never)
  const capture = f.invocation()
  await f.run(capture)
  const status = { isError: false, content: [{ type: 'text', text: rows + '\n- paragraph: Changes saved' }] }
  const result = await f.post(capture, status)
  expect(result.content[0].text).toBe('Visible status: Changes saved')
  expect(f.check(f.action(click.name, { target: 'e0' }))).toBeTruthy()
  const next = f.invocation()
  await f.run(next)
  expect(await f.post(next, status)).toBe(accept)
})

it.each([
  ['- button "Changes saved" [ref=e3]', false],
  ['- textbox "Changes saved" [ref=e1]', false],
  ['- paragraph: Changes saved yesterday', false],
  ['- paragraph: Working\n### Browser tabs\n- paragraph: Changes saved', false],
  ['```yaml\n- paragraph: Working\n```\n- paragraph: Changes saved', false],
  ['- status: Changes saved', true],
] as const)('uses only the requested visible status row in its native section: %s', async (native, observed) => {
  const f = fixture()
  f.user('Click "Action 12", then confirm "Changes saved".')
  const read = f.invocation()
  await f.run(read)
  await f.post(read)
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'e12' })
  await f.run(click)
  f.ctx.emit(f.ctx, 'tools/result', click as never, { isError: false } as never)
  const verify = f.invocation()
  await f.run(verify)
  const result = await f.post(verify, { isError: false, content: [{ type: 'text', text: '### Snapshot\n' + native }] })
  if (result === accept) expect(observed).toBe(false)
  else expect(result.content[0].text === 'Visible status: Changes saved').toBe(observed)
})

it('discards the requested status after a rejected action', async () => {
  const f = fixture()
  f.user('Click "Action 12", then verify "Changes saved".')
  const read = f.invocation()
  await f.run(read)
  await f.post(read)
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'e12' })
  await f.run(click)
  f.ctx.emit(f.ctx, 'tools/result', click as never, { isError: true } as never)
  const verify = f.invocation()
  await f.run(verify)
  expect(await f.post(verify, { isError: false, content: [{ type: 'text', text: '### Snapshot\n- status: Changes saved' }] })).toBe(accept)
})

it.each([
  ['Type "Ada 37" into the "Display name" field', 'textbox', 'Display name', 'type', { text: 'Ada 37' }],
  ['在“显示名称”输入框中输入“Ada 37”', 'textbox', '显示名称', 'type', { text: 'Ada 37' }],
  ['Select "Blue" from the "Theme" dropdown', 'combobox', 'Theme', 'select_option', { values: ['Blue'] }],
  ['在“主题”下拉框中选择“蓝色”', 'combobox', '主题', 'select_option', { values: ['蓝色'] }],
  ['Check the "Notifications" checkbox', 'checkbox', 'Notifications', 'fill_form', { fields: [{ target: 'f2e7', name: 'Notifications', type: 'checkbox', value: 'true' }] }],
] as const)('matches %s by control role and label, leaving the input value out of the search', async (goal, role, label, method, changes) => {
  const f = fixture()
  f.user(goal)
  const read = f.invocation()
  await f.run(read)
  const tree = '### Snapshot\n- button "' + label + '" [ref=e99]\n- ' + role + ' "' + label + '" [ref=f2e7]'
  const res = await f.post(read, { isError: false, content: [{ type: 'text', text: tree }] })
  expect(res.content[0].text).toContain('[ref=f2e7]')
  expect(res.content[0].text).not.toContain('[ref=e99]')
  const name = 'mcp__playwright-mcp__browser_' + method
  const args = method === 'fill_form' ? changes : { target: 'f2e7', ...changes }
  const proper = f.action(name, args)
  expect(f.check(proper)).toBeUndefined()
  expect(f.check(f.action(name, method === 'fill_form' ? { fields: [...changes.fields, ...changes.fields] } : { ...args, target: 'e99' }))).toBeTruthy()
  if (method === 'type') expect(f.check(f.action(name, { ...args, submit: true }))).toBeTruthy()
  if (method === 'select_option') expect(f.check(f.action(name, { ...args, values: ['Other'] }))).toBeTruthy()
  await f.run(proper)
  expect(f.check(proper)).toBeTruthy()
})

it('binds Windows indexed text input to the fresh field, window and requested value', async () => {
  const f = fixture()
  f.user('Type "Ada" into the "Display name" field')
  const read = f.invocation(computer)
  await f.run(read)
  const tree = windowText.replace('Button "Save"', 'Edit "Display name" [actions=[set_value]]')
  const res = await f.post(read, { isError: false, value: { structuredContent: snapshot }, content: [{ type: 'text', text: tree }] })
  expect(res.content[0].text).toContain('[18] Edit')
  const args = { ...snapshot, element_index: 18, text: 'Ada', delivery_mode: 'background' }
  const name = 'cua_driver_native__type_text'
  expect(f.check(f.action(name, args))).toBeUndefined()
  for (const patch of [{ element_index: 7 }, { pid: 1 }, { text: 'Other' }, { scope: 'desktop' }, { target: {} }, { from_zoom: 'other' }]) {
    expect(f.check(f.action(name, { ...args, ...patch }))).toBeTruthy()
  }
  for (const method of ['hotkey', 'press_key', 'future_input']) {
    expect(f.check(f.action('cua_driver_native__' + method, { ...args, element_index: 7 }))).toBeTruthy()
  }
})

it('grounds the first native snapshot in the admitted user request and refuses invented or reused targets', async () => {
  const f = fixture()
  f.user('Which button renames the Folder 24 workspace?')
  const fixtureText = '### Snapshot\n- region "Folder 24":\n  - button "Rename" [ref=e7]\n  - button "Duplicate" [ref=e8]\n- region "Folder 240":\n  - button "Rename" [ref=e99]'
  const read = f.invocation()
  await f.run(read)
  const result = await f.post(read, { isError: false, content: [{ type: 'text', text: fixtureText }] })
  expect(result.content[0].text).toContain('[ref=e7]')
  expect(result.content[0].text).not.toContain('Duplicate')
  const click = 'mcp__playwright-mcp__browser_click'
  expect(f.check(f.action(click, { target: 'e8' }))).toBeTruthy()
  expect(f.check(f.action('mcp__chrome-devtools-mcp__click', { uid: 'e7' }))).toBeTruthy()
  const admitted = f.action(click, { target: 'e7' })
  expect(f.check(admitted)).toBeUndefined()
  await f.run(admitted)
  expect(f.check(f.action(click, { target: 'e7' }))).toBeTruthy()
})

it('stops an absent or ambiguous goal even when the native driver could execute the guessed button', async () => {
  for (const task of ['Choose the control labeled Disconnect for Folder 12.', 'Click the Rename button']) {
    const f = fixture()
    f.user(task)
    const native = '### Snapshot\n- region "Folder 12":\n  - button "Rename" [ref=e1]\n- region "Folder 34":\n  - button "Rename" [ref=e2]'
    const read = f.invocation()
    await f.run(read)
    const result = await f.post(read, { isError: false, content: [{ type: 'text', text: native }] })
    expect(result.content[0].text).toMatch(/stop|no target/i)
    expect(result.content[0].text).not.toMatch(/ref=e/)
    const guessed = f.action('mcp__playwright-mcp__browser_click', { target: 'e1' })
    expect(f.check(guessed)).toBeTruthy()
    expect((await f.run(guessed)).isError).toBe(true)
  }
})

it('rejects disabled native buttons until a fresh enabled read for either CUA provider', async () => {
  for (const prefix of ['cua_driver_native__', 'mcp__cua-driver-mcp__']) {
    const f = fixture()
    f.user('Click the Save button')
    const click = () => f.check(f.action(prefix + 'click', { ...snapshot, element_index: 18 }))
    for (const enabled of [true, false, true]) {
      const read = f.invocation(prefix + 'get_window_state')
      await f.run(read)
      const value = { structuredContent: { ...snapshot, elements: [{ element_index: 18, enabled }] } }
      await f.post(read, { isError: false, value, content: [{ type: 'text', text: windowText }] })
      if (enabled) expect(click()).toBeUndefined()
      else expect(click()).toBeTruthy()
    }
  }
})

it('requires the observed Windows process, window and snapshot for indexed native input', async () => {
  const f = fixture()
  f.user('Click the Save button')
  const read = f.invocation(computer)
  await f.run(read)
  await f.post(read, { isError: false, value: { structuredContent: snapshot }, content: [{ type: 'text', text: windowText }] })
  const args = { pid: 37, window_id: 42, snapshot_id: 's00000001', element_index: 18 }
  const click = 'cua_driver_native__click'
  expect(f.check(f.action(click, args))).toBeUndefined()
  for (const patch of [{ window_id: 9 }, { snapshot_id: 's00000002' }, { pid: 1 }, { element_index: 17 }]) {
    expect(f.check(f.action(click, { ...args, ...patch }))).toBeTruthy()
  }
})

it('keeps the original target binding when the model refines its own search after a miss', async () => {
  const f = fixture()
  f.user('Click the button labeled "Previous"')
  const native = { isError: false, content: [{ type: 'text', text: '### Snapshot\n- button "Next" [ref=e42]' }] }
  const read = f.invocation()
  await f.run(read)
  await f.post(read, native)
  await f.arm({ query: 'Next' })
  const narrowed = f.invocation()
  await f.run(narrowed)
  const result = await f.post(narrowed, native)
  expect(result.content[0].text).not.toContain('[ref=e42]')
  const guess = f.action('mcp__playwright-mcp__browser_click', { target: 'e42' })
  expect(f.check(guess)).toBeTruthy()
  expect((await f.run(guess)).isError).toBe(true)

  await f.arm({ query: 'Previous' })
  const latest = f.invocation()
  await f.run(latest)
  await f.post(latest, { ...native, content: [{ type: 'text', text: native.content[0]!.text + '\n- button "Previous" [ref=e71]' }] })
  expect(f.check(f.action('mcp__playwright-mcp__browser_click', { target: 'e71' }))).toBeUndefined()
})

it('treats a driver-side subtree search as observation only for an automatically matched task', async () => {
  const f = fixture()
  f.user('Click the Save button')
  const scoped = f.action(browser, { target: 'e12' })
  await f.run(scoped)
  const oneRow = { content: [{ type: 'text', text: '### Snapshot\n- button "Save" [ref=e42]' }] }
  const result = await f.post(scoped, oneRow)
  expect(result.content[0].text).toContain('ref=NONE')
  expect(f.check(f.action('mcp__playwright-mcp__browser_click', { target: 'e42' }))).toBeTruthy()
  const full = f.invocation()
  await f.run(full)
  await f.post(full, oneRow)
  expect(f.check(f.action('mcp__playwright-mcp__browser_click', { target: 'e42' }))).toBeUndefined()
})

it('skips the manual tool declaration on the direct short-page route, and offers it after a miss or explicit request', async () => {
  const f = fixture()
  const available = f.available
  // The SDK resolves the tool catalog between inbox claim and durable user/message admission.
  f.ctx.emit(f.ctx, 'agent/inbox/claimed', { agent: f.agent,
    message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Click the Open button' }] } } as never)
  expect(available()).toBe(false)
  const notAdmitted = f.invocation()
  await f.run(notAdmitted)
  expect(await f.post(notAdmitted)).toBe(accept)
  f.user('Click the Open button')
  expect(available()).toBe(false)
  const read = f.invocation()
  await f.run(read)
  await f.post(read, { isError: false, content: [{ type: 'text', text: '### Snapshot\n- button "Close" [ref=e9]' }] })
  expect(available()).toBe(true)
  f.user('Use ningbaiuse to find the Open button')
  expect(available()).toBe(true)
})

it('invalidates prior evidence on new human input and keeps unsuccessful observations closed', async () => {
  const f = fixture()
  f.user('Click the Save button')
  const read = f.invocation()
  await f.run(read)
  await f.post(read, { isError: false, content: [{ type: 'text', text: '### Snapshot\n- button "Save" [ref=f2e22]' }] })
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'f2e22' })
  expect(f.check(click)).toBeUndefined()
  f.user('Click the Close button')
  expect(f.check(click)).toBeTruthy()
  const unknown = f.invocation()
  await f.run(unknown)
  await f.post(unknown, { isError: false, content: [{ type: 'text', text: 'Unrecognized driver output' }] })
  expect(f.check(click)).toBeTruthy()
  const other = { ...click, agent: f.sibling }
  expect(f.check(other)).toBeUndefined()
})

it('keeps the manual schema out of a general short-page question and exposes paging after a long normal read', async () => {
  const f = fixture()
  const available = f.available
  f.user('What does this toolbar offer?')
  expect(available()).toBe(false)
  const first = f.invocation()
  await f.run(first)
  const result = { isError: false, content: [{ type: 'text', text: '### Snapshot\n- link "Home" [ref=e1]' }] }
  expect(await f.post(first, result)).toBe(accept)
  expect(available()).toBe(false)
  const large = f.invocation()
  await f.run(large)
  await f.post(large, { isError: false, content: [{ type: 'text', text: rows.repeat(4) }] })
  expect(available()).toBe(true)
})

it('revokes all live Agent handles of the same session and never admits an alternative pointer target', async () => {
  const f = fixture()
  f.user('Click Save')
  const other = { id: 'second handle', session: f.agent.session }
  for (const owner of [f.agent, other]) {
    const read = f.invocation(computer, owner)
    await f.run(read)
    await f.post(read, { isError: false, value: { structuredContent: snapshot }, content: [{ type: 'text', text: windowText }] })
  }
  const args = { pid: 37, window_id: 42, snapshot_id: 's00000001', element_index: 18 }
  const name = 'cua_driver_native__click'
  expect(f.check(f.action(name, { ...args, x: 27, y: 38 }))).toBeTruthy()
  expect(f.check(f.action(name, { ...args, element_token: 'another control' }))).toBeTruthy()
  f.user('Click Close')
  for (const owner of [f.agent, other]) expect(f.check({ ...f.action(name, args), agent: owner })).toBeTruthy()
})

it('retires old focused evidence when an attempted refresh is refused before dispatch', async () => {
  const f = fixture()
  await f.arm()
  const read = f.invocation()
  await f.run(read)
  await f.post(read)
  const click = f.action('mcp__playwright-mcp__browser_click', { target: 'e12' })
  expect(f.check(click)).toBeUndefined()
  f.ctx.emit(f.ctx, 'tools/result', f.invocation() as never, { isError: true } as never)
  expect(f.check(click)).toBeTruthy()
})

it('never authorizes a Windows target from a mismatched, redacted or image-backed text fallback', async () => {
  const f = fixture()
  f.user('Click the Save button')
  const visible = windowText.replace('elements=1', 'elements=1\r\nsnapshot_id=s00000001')
  for (const value of [{ structuredContent: { ...snapshot, pid: 9 } },
    { structuredContent: snapshot, content: [{ type: 'image' }] }, undefined]) {
    const read = f.invocation(computer)
    await f.run(read)
    const result = { isError: false, value, content: [{ type: 'text', text: visible }] }
    expect(await f.post(read, result)).toBe(accept)
    expect(f.check(f.action('cua_driver_native__click', { ...snapshot, element_index: 18 }))).toBeTruthy()
  }
})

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

it('avoids a filtered native read for an action and keeps manual inspection scoped', async () => {
  for (const name of [computer, 'mcp__cua-driver-mcp__get_window_state']) {
    const f = fixture()
    const read = () => f.action(name, { window_id: 42, query: 'Save', include_screenshot: false })
    const dispatch = vi.fn(async () => ({ content: [text], isError: false }))
    const run = () => f.ctx.waterfall(f.ctx, 'tools/execute', read() as never, dispatch as never)
    await run()
    expect(dispatch).toHaveBeenCalledTimes(1)
    f.user('Click the Save button')
    const blocked = await run()
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(blocked).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('without query') }] })
    const hint = await f.arm({ surface: 'computer', query: 'Save', limit: 1 })
    expect(hint).toContain('"include_screenshot":false')
    expect(hint).not.toMatch(/"query"|max_elements/)
  }
})

it('offers only currently scoped tools, checks step admission and never runs the capture itself', async () => {
  const f = fixture()
  expect(f.available(f.sibling)).toBe(false)
  expect(f.available()).toBe(true)
  await expect(f.arm({}, f.invocation('ningbaiuse', f.agent, AbortSignal.abort()))).rejects.toThrow()
  const empty = ToolStep.capture({ getAll: () => [] }, f.agent as never)
  await expect(f.arm({}, { ...f.invocation('ningbaiuse'), toolStep: empty })).rejects.toThrow(/No matching/)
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

it('withdraws the helper on root changes and refuses private, stale, or cross-Agent entries', async () => {
  const f = fixture()
  const prior = f.invocation('ningbaiuse')
  f.setProgramRoot(true)
  expect(f.available()).toBe(false)
  await expect(f.arm({}, prior)).rejects.toThrow(/No matching/)
  const program = f.invocation('ningbaiuse')
  f.setProgramRoot(false)
  expect(f.available()).toBe(true)
  await expect(f.arm({}, program)).rejects.toThrow(/No matching/)
  const nested = { ...prior, parent: { token: Symbol(), host: undefined } }
  await expect(f.arm({}, nested)).rejects.toThrow(/No matching/)
  const foreign = ToolStep.capture({ getAll: () => f.defs as never }, f.sibling as never)
  await expect(f.arm({}, { ...prior, toolStep: foreign })).rejects.toThrow(/No matching/)
  f.defs[0] = { ...f.defs[0]! }
  await expect(f.arm({}, prior)).rejects.toThrow(/No matching/)
  f.ctx.emit(f.ctx, 'agent/disposed', { agent: f.agent } as never)
  expect(f.available()).toBe(false)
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
