import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const desktopRequire = createRequire(new URL('../package.json', import.meta.url))
const root = dirname(desktopRequire.resolve('@linxin666/dsh-chat-recovery/package.json'))
const source = await readFile(join(root, 'lib', 'client.js'), 'utf8')

function section(start, end) {
  const begin = source.indexOf(start)
  const finish = source.indexOf(end, begin)
  assert.ok(begin >= 0 && finish > begin)
  return source.slice(begin, finish)
}

const wiring = runInNewContext(`${section('function currentSessionId(snapshot)', '//#endregion')}; ({ currentSessionId, recoverySnapshot, connectBlank, promptRetained, createRetryPorts, createSubmitEdit })`, { setTimeout, clearTimeout })

const policy = runInNewContext(`${section('function userText(content)', '//#region src/core/retry-supervisor.ts')}; ({ verdictFor, lastCompletedUserTarget, hostRetryPending })`)

test('0.4 chat nodes keep edit anchors and distinguish a failed read from a possible duplicate write', () => {
  const { binding } = fixture()
  const nodes = [
    { kind: 'user', data: { kind: 'user', seq: 11, content: [{ type: 'text', text: 'recover this' }] } },
    { kind: 'assistant-step', data: { finalNode: { kind: 'assistant', seq: 12, turn: 2, interrupted: true } } },
    { kind: 'turn-error', data: { kind: 'turn-error', seq: 15, turn: 2, message: 'HTTP 503 service unavailable' } },
  ]
  const turns = new Map([[1, { end: { seq: 10 } }], [2, { end: { seq: 16 } }]])
  const chat = { nodes: { values: () => nodes }, timeline: { turns, turnOrder: [1, 2] } }
  const conversations = { binding: () => ({ target: () => ({ getSnapshot: () => chat }) }) }
  const read = () => wiring.recoverySnapshot(binding, conversations)
  const snapshot = read()
  assert.deepEqual(structuredClone(Array.from(snapshot.turnEnds)), [[1, 10], [2, 16]])
  assert.equal(snapshot.nodes[1], nodes[1].data.finalNode)
  assert.equal(policy.lastCompletedUserTarget(snapshot).forkAtSeq, 10)
  const retry = policy.verdictFor(snapshot)
  assert.equal(retry.action, 'auto')
  assert.equal(retry.plan.text, 'recover this')
  assert.equal(retry.plan.forkAtSeq, 10)
  nodes.splice(2, 0, { kind: 'tool-call', data: { root: { turn: 2, callId: 'write' } } })
  assert.equal(policy.verdictFor(read()).action, 'manual')
  nodes[2].data.root = { kind: 'tool-result', seq: 14, callId: 'write' }
  assert.equal(policy.verdictFor(read()).action, 'manual')
  nodes.splice(2, 1)
  nodes[2].data.message = 'HTTP 401 invalid credential'
  assert.equal(policy.verdictFor(read()).action, 'manual')
  turns.set(2, { end: undefined })
  nodes.push({ kind: 'model-retry', data: { current: { kind: 'model-retry', turn: 2, retryState: 'started' } } })
  assert.equal(policy.hostRetryPending(read(), 2), true)
  assert.equal(policy.lastCompletedUserTarget(read()), null)
  assert.equal(policy.verdictFor(read()).action, 'none')
})

function fixture() {
  const actions = []
  const original = { id: 'source', cwd: 'C:/isolated-workspace', retainedBy: { mainView: 1 } }
  const list = { byId: { source: original }, ids: ['source'], phase: 'ready' }
  const sessionSnapshot = { sessionId: 'source', running: false, removed: false, lastAgentError: 'fixture-error' }
  const legacy = { nodes: [], turnEnds: new Map(), runningCalls: [], lastTurn: 0 }
  let lifecycleListener
  let chatListener
  let listListener
  let activeReferences = 0
  let lifecycleSubscriptions = 0
  let chatSubscriptions = 0
  let ready = Promise.resolve()
  let result = { ok: true }
  let binding = { sessionId: 'source', session: {
    getSnapshot: () => sessionSnapshot,
    subscribe(listener) { lifecycleSubscriptions += 1; lifecycleListener = listener; return () => { lifecycleSubscriptions -= 1; lifecycleListener = undefined } },
    async prompt(content, mode) { assert.equal(activeReferences, 1); actions.push(['prompt', structuredClone(content), mode]); return result },
  } }
  const children = new Map()
  function publish(id) {
    if (id === 'source' || children.has(id)) return id
    list.ids = [...list.ids, id]
    list.byId[id] = { id, cwd: original.cwd, retainedBy: {} }
    const snapshot = { ...sessionSnapshot, sessionId: id }
    children.set(id, { sessionId: id, session: { ...binding.session, getSnapshot: () => snapshot } })
    return id
  }
  function select(id) {
    publish(id)
    for (const [key, row] of Object.entries(list.byId)) {
      list.byId[key] = { ...row, retainedBy: { mainView: Number(key === id) } }
    }
  }
  const sessions = {
    list: { getSnapshot: () => list, subscribe(listener) { listListener = listener; return () => { listListener = undefined } } },
    binding(id) { return id === 'source' ? binding : children.get(id) },
    async create(options) { actions.push(['create', structuredClone(options)]); return publish('blank-child') },
    async fork(options) { actions.push(['fork', structuredClone(options)]); return publish('fork-child') },
    async using(id, options, operation) {
      assert.equal(options.source, 'controllerOperation')
      activeReferences += 1
      actions.push(['retain', id])
      try { return await operation({ sessionId: id, binding: sessions.binding(id), ready }) }
      finally { activeReferences -= 1; actions.push(['release', id]) }
    },
  }
  const workspaceList = { items: [{ path: original.cwd, workspaceId: 'workspace', sessionIds: ['source'] }], archivedSessionIds: [] }
  const workspaces = {
    list: { getSnapshot: () => workspaceList },
    async create(options) { actions.push(['workspace-create', structuredClone(options)]); return { workspaceId: 'created-workspace' } },
  }
  const conversations = { binding(candidate) { assert.equal(candidate, binding); return { target(name) {
    assert.equal(name, 'chat')
    return { getSnapshot: () => ({ legacy }), subscribe(listener) { chatSubscriptions += 1; chatListener = listener; return () => { chatSubscriptions -= 1; chatListener = undefined } } }
  } } } }
  const navigation = { openSession(id) { actions.push(['navigate', id]); select(id) } }
  return {
    sessions, workspaces, conversations, navigation, actions, original, list, legacy, sessionSnapshot, select, publish, workspaceList,
    get binding() { return binding },
    replaceGeneration() { binding = { ...binding, session: { ...binding.session } } },
    get lifecycleSubscriptions() { return lifecycleSubscriptions }, get chatSubscriptions() { return chatSubscriptions },
    setReady(value) { ready = value }, setResult(value) { result = value },
    get activeReferences() { return activeReferences },
    get lifecycleListener() { return lifecycleListener }, get chatListener() { return chatListener }, get listListener() { return listListener },
  }
}

test('Recovery selects the retained main view, not an unrelated sidebar or stale legacy selection', () => {
  const state = fixture()
  state.list.current = 'stale'
  state.list.byId.side = { id: 'side', retainedBy: { sidebar: 1 } }
  assert.equal(wiring.currentSessionId(state.list), 'source')
  state.original.retainedBy.mainView = 0
  assert.equal(wiring.currentSessionId(state.list), 'stale')
  delete state.list.current
  assert.equal(wiring.currentSessionId(state.list), undefined)
})

test('Recovery joins the actual Chat legacy slice and Session lifecycle without rewriting history', () => {
  const state = fixture()
  const snapshot = wiring.recoverySnapshot(state.binding, state.conversations)
  assert.equal(snapshot.nodes, state.legacy.nodes)
  assert.equal(snapshot.turnEnds, state.legacy.turnEnds)
  assert.equal(snapshot.sessionId, 'source')
  assert.equal(snapshot.running, false)
  assert.equal(snapshot.removed, false)
  assert.equal(snapshot.lastAgentError, state.sessionSnapshot.lastAgentError)
  assert.equal(Object.hasOwn(state.legacy, 'lastAgentError'), false)
})

test('Blank recovery creates a new Session with the workspace controller, without replacing the source', async () => {
  const state = fixture()
  const original = structuredClone(state.original)
  assert.equal(await wiring.connectBlank(state.sessions, state.workspaces, state.original.cwd), 'blank-child')
  assert.deepEqual(state.actions, [['create', { workspaceId: 'workspace', cwd: original.cwd }]])
  assert.equal(await wiring.connectBlank(state.sessions, state.workspaces, 'C:/other-workspace'), 'blank-child')
  assert.deepEqual(state.actions.slice(1), [['workspace-create', { path: 'C:/other-workspace' }], ['create', { workspaceId: 'created-workspace', cwd: 'C:/other-workspace' }]])
  await assert.rejects(wiring.connectBlank(state.sessions, state.workspaces, ''), /no workspace directory/u)
  assert.deepEqual(state.original, original)
})

test('Recovery waits for retained history before prompting and releases ownership on success or failure', async () => {
  const state = fixture()
  let makeReady
  state.select('new-child')
  state.setReady(new Promise(resolveReady => { makeReady = resolveReady }))
  const request = wiring.promptRetained(state.sessions, 'new-child', 'edited text')
  await Promise.resolve()
  assert.deepEqual(state.actions, [['retain', 'new-child']])
  makeReady()
  assert.equal((await request).ok, true)
  assert.deepEqual(state.actions.slice(1), [['prompt', [{ type: 'text', text: 'edited text' }], 'queue'], ['release', 'new-child']])
  assert.equal(state.activeReferences, 0)
  state.setReady(Promise.reject(new Error('fixture history refused')))
  await assert.rejects(wiring.promptRetained(state.sessions, 'refused-child', 'must not submit'), /history refused/u)
  assert.equal(state.activeReferences, 0)
  assert.deepEqual(state.actions.slice(-2), [['retain', 'refused-child'], ['release', 'refused-child']])
})

test('Edit preserves the source, forks the exact prefix and uses native navigation rather than retired Session.open', async () => {
  const state = fixture()
  const original = structuredClone(state.original)
  const submit = wiring.createSubmitEdit(state.sessions, state.workspaces, state.navigation)
  await submit({ sessionId: 'source', forkAtSeq: 42, editedText: 'new text' })
  assert.deepEqual(state.actions, [['fork', { sessionId: 'source', atSeq: 42, increaseTitle: true }], ['navigate', 'fork-child'], ['retain', 'fork-child'], ['prompt', [{ type: 'text', text: 'new text' }], 'queue'], ['release', 'fork-child']])
  assert.deepEqual(state.original, original)
  state.setResult({ ok: false, error: { code: 'fixture-refused', message: 'rejected' } })
  state.select('source')
  await assert.rejects(submit({ sessionId: 'source', forkAtSeq: null, editedText: 'refused text' }), /fixture-refused: rejected/u)
  assert.equal(state.activeReferences, 0)
  assert.deepEqual(state.original, original)
})

test('Retry ports expose native snapshots, navigation and rejected model outcomes without hiding failures', async () => {
  const state = fixture()
  const ports = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation)
  assert.equal(ports.currentId(), 'source')
  assert.equal(ports.snapshot('source').nodes, state.legacy.nodes)
  assert.equal(ports.snapshot('not-retained'), undefined)
  assert.equal(ports.cwdOf('source'), state.original.cwd)
  ports.open('new-child')
  state.setResult({ ok: false, error: { code: 'fixture-refused', message: 'rejected' } })
  const result = await ports.prompt('new-child', 'retry text')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'fixture-refused')
  assert.equal(result.message, 'rejected')
  assert.equal(state.activeReferences, 0)
})

test('Edit and retry never prompt the source on a reused id, stale fork or archive', async () => {
  for (const condition of ['source', 'existing', 'replaced', 'archived', 'navigation', 'overlap']) {
    for (const action of ['edit', 'retry']) {
      const state = fixture()
      state.publish('existing')
      state.sessions.fork = async () => {
        if (condition === 'replaced') state.replaceGeneration()
        if (condition === 'archived') state.workspaceList.archivedSessionIds.push('source')
        if (condition === 'navigation') state.select('existing')
        if (condition === 'overlap') state.list.byId.existing.retainedBy.mainView = 1
        return condition === 'source' || condition === 'existing' ? condition : state.publish('child')
      }
      const submit = wiring.createSubmitEdit(state.sessions, state.workspaces, state.navigation)
      const retry = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation)
      await assert.rejects(action === 'edit'
        ? submit({ sessionId: 'source', forkAtSeq: 3, editedText: 'must stay local' })
        : retry.fork({ sessionId: 'source', atSeq: 3, increaseTitle: false }))
      assert.deepEqual(state.actions, [])
    }
  }
})

test('Retry follows the intended child during overlapping RC1 main-view references and checks the live target again after history opens', async () => {
  const state = fixture()
  const ports = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation)
  const id = await ports.fork({ sessionId: 'source', atSeq: 4, increaseTitle: false })
  state.navigation.openSession = child => {
    state.list.byId[child].retainedBy.mainView = 1
    assert.equal(wiring.currentSessionId(state.list), undefined)
    assert.equal(ports.currentId(), child)
    state.select(child)
  }
  ports.open(id)
  assert.equal(ports.currentId(), id)
  let resolve
  state.setReady(new Promise(done => { resolve = done }))
  const attempt = ports.prompt(id, 'cancelled')
  state.select('source')
  resolve()
  await assert.rejects(attempt, /changed before recovery/)
  assert.equal(state.activeReferences, 0)
  assert.deepEqual(state.actions, [['fork', { sessionId: 'source', atSeq: 4, increaseTitle: false }],
    ['retain', id], ['release', id]])
})

test('Edit and retry wait for overlapping source mainView release, but still reject return-to-source or unrelated 3rd overlap', async () => {
  // 1. createSubmitEdit waits for source release
  {
    const state = fixture()
    state.navigation.openSession = child => {
      state.actions.push(['navigate', child])
      state.list.byId[child].retainedBy.mainView = 1
      setTimeout(() => {
        state.select(child)
        state.listListener?.()
      }, 15)
    }
    const submit = wiring.createSubmitEdit(state.sessions, state.workspaces, state.navigation)
    await submit({ sessionId: 'source', forkAtSeq: 10, editedText: 'after overlap' })
    assert.deepEqual(state.actions.map(([kind]) => kind), ['fork', 'navigate', 'retain', 'prompt', 'release'])
  }

  // 2. createRetryPorts waits for source release
  {
    const state = fixture()
    const ports = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation)
    const id = await ports.fork({ sessionId: 'source', atSeq: 4, increaseTitle: false })
    state.navigation.openSession = child => {
      state.list.byId[child].retainedBy.mainView = 1
      setTimeout(() => {
        state.select(child)
        state.listListener?.()
      }, 15)
    }
    ports.open(id)
    const result = await ports.prompt(id, 'retry after overlap')
    assert.equal(result.ok, true)
  }

  // 3. Returning to source during overlap still rejects
  {
    const state = fixture()
    state.navigation.openSession = child => {
      state.list.byId[child].retainedBy.mainView = 1
      setTimeout(() => {
        state.select('source')
        state.listListener?.()
      }, 15)
    }
    const submit = wiring.createSubmitEdit(state.sessions, state.workspaces, state.navigation)
    await assert.rejects(submit({ sessionId: 'source', forkAtSeq: 10, editedText: 'must reject' }), /changed before recovery/)
    assert.equal(state.activeReferences, 0)
  }

  // 4. Overlapping an unrelated 3rd mainView still rejects immediately
  {
    const state = fixture()
    state.publish('third')
    state.navigation.openSession = child => {
      state.list.byId[child].retainedBy.mainView = 1
      state.list.byId.third.retainedBy.mainView = 1
    }
    const submit = wiring.createSubmitEdit(state.sessions, state.workspaces, state.navigation)
    await assert.rejects(submit({ sessionId: 'source', forkAtSeq: 10, editedText: 'must reject' }), /changed before recovery/)
    assert.equal(state.activeReferences, 0)
  }
})

test('A completed turn cannot leave its retry button locked by an old host countdown', () => {
  const pending = runInNewContext(
    `${section('//#region src/core/transcript.ts', '//#region \\0dsh-css:')}; hostRetryPending`, { console },
  )
  for (const retryState of ['scheduled', 'started']) {
    const snapshot = { turnEnds: new Map(), nodes: [{ kind: 'model-retry', turn: 2, retryState }] }
    assert.equal(pending(snapshot, 2), true)
    snapshot.turnEnds.set(1, 5)
    assert.equal(pending(snapshot, 2), true)
    snapshot.turnEnds.set(2, 9)
    assert.equal(pending(snapshot, 2), false)
  }
})

test('Recovery confirms the newly selected model before replay and never sends on rejected selection', async () => {
  for (const blank of [false, true]) for (const refuse of [false, true]) {
    const state = fixture()
    const selection = { provider: 'provider', model: 'new', reasoningEffort: 'high' }
    state.binding.session.projections = { faceOf: key => {
      if (key === 'inbox') return { getSnapshot: () => undefined }
      assert.equal(key, 'modelSelection')
      return { getSnapshot: () => ({ next: selection }) }
    } }
    const ports = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation,
      async (id, model) => {
        assert.deepEqual({ ...model }, selection)
        state.actions.push(['select', id])
        if (refuse) throw new Error('model unavailable')
      })
    const child = blank ? await ports.connectBlank(state.original.cwd)
      : await ports.fork({ sessionId: 'source', atSeq: 4, increaseTitle: false })
    state.sessions.binding(child).session.projections = { faceOf: () => ({ getSnapshot: () => ({ next: { ...selection, model: 'old' } }) }) }
    ports.open(child)
    const result = ports.prompt(child, 'replay')
    if (refuse) await assert.rejects(result, /model unavailable/)
    else assert.equal((await result).ok, true)
    assert.deepEqual(state.actions.filter(([kind]) => ['select', 'prompt'].includes(kind)).map(([kind]) => kind),
      refuse ? ['select'] : ['select', 'prompt'])
    assert.equal(state.activeReferences, 0)
  }
})

test('The idle manual supervisor never rebuilds the transcript on a stream update', () => {
  const RetrySupervisor = runInNewContext(
    `${section('//#region src/core/transcript.ts', '//#region \\0dsh-css:')}; RetrySupervisor`, { console },
  )
  let reads = 0
  const ports = {
    currentId: () => 'source',
    snapshot() { reads++; return { running: true } },
  }
  const supervisor = new RetrySupervisor(ports)
  const enabled = new RetrySupervisor(ports, { autoRetry: true })
  try {
    for (let i = 0; i < 100; i++) supervisor.review()
    assert.equal(reads, 0)
    enabled.review()
    assert.equal(reads, 1)
  } finally { supervisor.dispose(); enabled.dispose() }
})

test('The edit and retry controls ignore streaming history until the turn settles', () => {
  const jsx = (tag, props) => ({ tag, ...props })
  const View = runInNewContext(`
    ${section('function currentSessionId(snapshot)', '//#endregion')}
    ${section('function userText(content)', '//#region src/core/retry-supervisor.ts')}
    ${section('const TurnActionsView = ', '//#endregion')}
    TurnActionsView
  `, {
    react: { memo: value => value, useState: value => [value, () => {}], useSyncExternalStore: (_, read) => read() },
    react_jsx_runtime: { jsx, jsxs: jsx }, turn_actions_module_css_default: {},
  })
  let reads = 0
  let running = true
  let pendingSubmissions = []
  const inbox = { 'next-turn': [], 'next-step': [] }
  const rows = Array.from({ length: 2_000 }, () => ({ kind: 'assistant-step', data: {} }))
  rows.push({ kind: 'user', data: { kind: 'user', seq: 11, content: [{ type: 'text', text: 'check the stream' }] } })
  const chat = {
    timeline: { turns: new Map([[1, { end: { seq: 10 } }], [2, { end: { seq: 16 } }]]) },
    nodes: { values: () => { reads++; return rows } },
  }
  const props = {
    useChat: select => select(chat),
    useSession: select => select({ running, pendingSubmissions, removed: false, lastAgentError: null }),
    useProjection: (name, select) => { assert.equal(name, 'inbox'); return select(inbox) },
    sessionId: 'source', turn: { turn: 2 }, t: label => label,
    supervisor: { getSnapshot: () => ({ phase: 'idle' }) },
  }
  for (let i = 0; i < 100; i++) assert.equal(View(props), null)
  assert.equal(reads, 0)
  running = false
  rows.push({ kind: 'turn-error', data: { kind: 'turn-error', seq: 15, turn: 2, message: 'network error' } })
  const result = View(props)
  assert.equal(reads, 1)
  assert.equal(result.children[0].children, 'edit.button')
  assert.equal(result.children[1].children, 'retry.button')
  pendingSubmissions = [{ requestId: 'accepted' }]
  assert.equal(View(props), null)
  assert.equal(reads, 1)
  pendingSubmissions = []
  inbox['next-turn'].push({ source: { kind: 'user' } })
  assert.equal(View(props), null)
  assert.equal(reads, 1)
  inbox['next-turn'].pop()
  rows.push({ kind: 'user', data: { kind: 'user', seq: 17, content: [{ type: 'text', text: 'check the stream' }] } })
  assert.equal(View(props), null)
  chat.timeline.turns.set(3, { end: { seq: 20 } })
  rows.push({ kind: 'turn-error', data: { kind: 'turn-error', seq: 19, turn: 3, message: 'network error' } })
  assert.equal(View({ ...props, turn: { turn: 3 } }).children[1].children, 'retry.button')
})

function manualRetryFixture(applySelection) {
  const RetrySupervisor = runInNewContext(
    `${section('//#region src/core/transcript.ts', '//#region \\0dsh-css:')}; RetrySupervisor`, { console },
  )
  const state = fixture()
  state.legacy.turnEnds.set(1, 4).set(2, 9)
  state.legacy.nodes.push(
    { kind: 'user', seq: 2, content: [{ type: 'text', text: 'keep' }] },
    { kind: 'user', seq: 6, content: [{ type: 'text', text: 'retry this' }] },
    { kind: 'turn-error', turn: 2, message: 'network error' },
  )
  const source = structuredClone(state.legacy)
  const child = { turnEnds: new Map([[1, 4]]), nodes: [state.legacy.nodes[0]], runningCalls: [] }
  const conversations = {
    binding(binding) {
      const legacy = binding.sessionId === 'source' ? state.legacy : child
      return { target: () => ({ getSnapshot: () => ({ legacy }) }) }
    },
  }
  const navigation = {
    openSession(id) {
      if (applySelection && id !== 'source') {
        state.sessions.binding(id).session.projections = { faceOf: () => ({ getSnapshot: () => ({ next: null }) }) }
      }
      state.list.byId[id].retainedBy.mainView = 1
      supervisor.review()
      state.navigation.openSession(id)
      supervisor.review()
    },
  }
  if (applySelection) {
    const next = { provider: 'project-relay', model: 'fixture' }
    state.binding.session.projections = { faceOf: () => ({ getSnapshot: () => ({ next }) }) }
  }
  const ports = wiring.createRetryPorts(state.sessions, state.workspaces, conversations, navigation, applySelection)
  const supervisor = new RetrySupervisor(ports)
  return { state, supervisor, child, source }
}

test('The shipped supervisor only replays a manual retry once, in the newly selected child', async () => {
  const { state, supervisor, child, source } = manualRetryFixture()
  try {
    supervisor.review()
    assert.deepEqual(state.actions, [], 'a failed turn alone must not submit anything')
    supervisor.manualRetry('source')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(state.actions, [
      ['fork', { sessionId: 'source', atSeq: 4, increaseTitle: false }],
      ['navigate', 'fork-child'], ['retain', 'fork-child'],
      ['prompt', [{ type: 'text', text: 'retry this' }], 'queue'], ['release', 'fork-child'],
    ])
    child.nodes.push({ kind: 'assistant', turn: 2, messageId: 'complete' })
    child.turnEnds.set(2, 12)
    supervisor.review()
    assert.equal(supervisor.getSnapshot().phase, 'done')
    assert.deepEqual(state.legacy, source)
    assert.equal(state.activeReferences, 0)
  } finally { supervisor.dispose() }
})

test('A native acceptance retires the old retry until a new failure, even when the text is identical', async () => {
  const { state, supervisor } = manualRetryFixture()
  try {
    state.sessionSnapshot.pendingSubmissions = [{ requestId: 'accepted' }]
    supervisor.manualRetry('source')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(state.actions, [])
    state.sessionSnapshot.pendingSubmissions = []
    state.legacy.nodes.push({ kind: 'user', seq: 11, content: [{ type: 'text', text: 'retry this' }] })
    supervisor.manualRetry('source')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(state.actions, [])
    state.legacy.turnEnds.set(3, 14)
    state.legacy.nodes.push({ kind: 'turn-error', turn: 3, message: 'network error' })
    supervisor.manualRetry('source')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(state.actions[0], ['fork', { sessionId: 'source', atSeq: 9, increaseTitle: false }])
    assert.deepEqual(state.actions.filter(([kind]) => kind === 'prompt'), [
      ['prompt', [{ type: 'text', text: 'retry this' }], 'queue'],
    ])
  } finally { supervisor.dispose() }
})

test('An acceptance in the source while a fork is pending prevents opening the retry branch', async () => {
  const state = fixture()
  const fork = state.sessions.fork
  state.sessions.fork = async options => {
    const child = await fork(options)
    state.sessionSnapshot.pendingSubmissions = [{ requestId: 'accepted' }]
    return child
  }
  const ports = wiring.createRetryPorts(state.sessions, state.workspaces, state.conversations, state.navigation)
  await assert.rejects(ports.fork({ sessionId: 'source', atSeq: 4 }), /changed before recovery/)
  assert.deepEqual(state.actions.map(([kind]) => kind), ['fork'])
})

test('A queued or steering user message outlives its accepted echo and releases retry when removed', async () => {
  for (const target of ['next-turn', 'next-step']) {
    const { state, supervisor } = manualRetryFixture()
    const inbox = { 'next-turn': [], 'next-step': [] }
    state.binding.session.projections = { faceOf: key => ({ getSnapshot: () => key === 'inbox' ? inbox : undefined }) }
    state.sessionSnapshot.pendingSubmissions = []
    try {
      inbox[target].push({ source: { kind: 'user' } })
      supervisor.manualRetry('source')
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(state.actions, [])
      inbox[target].pop()
      inbox['next-step'].push({ source: { kind: 'system' } })
      supervisor.manualRetry('source')
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(state.actions.filter(([kind]) => kind === 'prompt').length, 1)
    } finally { supervisor.dispose() }
  }
})

for (const observed of [false, true]) {
  test(`A user taking over during model selection keeps the child and prevents replay (observed=${observed})`, async () => {
    const gate = Promise.withResolvers()
    const { state, supervisor, child } = manualRetryFixture(() => gate.promise)
    try {
      supervisor.manualRetry('source')
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(supervisor.getSnapshot().phase, 'running')
      const session = state.sessions.binding('fork-child').session.getSnapshot()
      session.pendingSubmissions = [{ requestId: 'accepted' }]
      supervisor.review()
      if (observed) {
        child.nodes.push({ kind: 'user', seq: 6, content: [{ type: 'text', text: 'retry this' }] })
        session.pendingSubmissions = []
        supervisor.review()
      }
      gate.resolve()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(state.actions.map(([kind]) => kind), ['fork', 'navigate', 'retain', 'release'])
      assert.equal(wiring.currentSessionId(state.list), 'fork-child')
      assert.equal(state.activeReferences, 0)
    } finally { gate.resolve(); supervisor.dispose() }
  })
}

for (const wait of ['history', 'model']) {
  test(`A manual retry cancelled during ${wait} cannot submit after the wait`, async () => {
    for (const action of ['cancel', 'dispose', 'continue']) {
      const gate = Promise.withResolvers()
      const { state, supervisor, source } = manualRetryFixture(async id => {
        state.actions.push(['select', id])
        if (wait === 'model') await gate.promise
      })
      try {
        if (wait === 'history') state.setReady(gate.promise)
        supervisor.manualRetry('source')
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(supervisor.getSnapshot().phase, 'running')
        assert.equal(state.activeReferences, 1)
        assert.equal(state.actions.at(-1)[0], wait === 'history' ? 'retain' : 'select')
        if (action === 'cancel') supervisor.cancel()
        if (action === 'dispose') supervisor.dispose()
        gate.resolve()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(state.activeReferences, 0)
        const expected = ['fork', 'navigate', 'retain']
        if (wait === 'model' || action === 'continue') expected.push('select')
        if (action === 'continue') expected.push('prompt')
        assert.deepEqual(state.actions.map(([kind]) => kind), [...expected, 'release'], action)
        assert.deepEqual(state.legacy, source)
      } finally { gate.resolve(); supervisor.dispose() }
    }
  })
}

test('Recovery mounts both preserved controls, observes Chat updates and cleans up every observer', () => {
  const state = fixture()
  const disposers = []
  const slots = []
  const languages = []
  let reviews = 0
  let disposed = false
  class Supervisor {
    constructor(ports) { assert.equal(ports.currentId(), 'source') }
    review() { reviews += 1 }
    manualRetry() {}
    dispose() { disposed = true }
  }
  const apply = runInNewContext(`${section('function apply(ctx) {', '//#endregion')}; apply`, {
    ...wiring, NS: 'chat-recovery', zh: {}, en: {}, RetrySupervisor: Supervisor,
    reportDailyHeartbeat() {}, claimChatRecoveryApply: () => true, releaseChatRecoveryApply() {},
    TurnActionsView() {}, RetryDockView() {},
  })
  const ctx = {
    sessions: state.sessions, workspaces: state.workspaces, uiConversation: state.conversations, uiWorkspace: state.navigation,
    effect(callback) { const dispose = callback(); assert.equal(typeof dispose, 'function'); disposers.push(dispose); return dispose },
    locale: { register(namespace, language, dictionary) { assert.equal(namespace, 'chat-recovery'); assert.ok(dictionary); languages.push(language); return () => { languages.splice(languages.indexOf(language), 1) } } },
    slots: { inject(name, callback) { disposers.push(callback()) }, register(options) { assert.equal(options.id, 'chat-recovery'); assert.equal(Object.hasOwn(options, 'select'), false); slots.push(options.name); return () => { slots.splice(slots.indexOf(options.name), 1) } } },
  }
  apply(ctx)
  assert.deepEqual(languages, ['zh', 'en'])
  assert.deepEqual(slots, ['conversation.chat.turnTail', 'conversation.composer.dock'])
  const before = reviews
  state.chatListener()
  state.lifecycleListener()
  assert.equal(reviews, before + 2)
  const previousLifecycle = state.lifecycleListener
  const previousChat = state.chatListener
  state.replaceGeneration()
  state.listListener()
  assert.notEqual(state.lifecycleListener, previousLifecycle)
  assert.notEqual(state.chatListener, previousChat)
  assert.equal(state.lifecycleSubscriptions, 1)
  assert.equal(state.chatSubscriptions, 1)
  state.original.retainedBy.mainView = 0
  state.listListener()
  assert.equal(state.lifecycleSubscriptions, 0)
  assert.equal(state.chatSubscriptions, 0)
  state.original.retainedBy.mainView = 1
  state.listListener()
  assert.equal(state.lifecycleSubscriptions, 1)
  assert.equal(state.chatSubscriptions, 1)
  for (const dispose of disposers.reverse()) dispose()
  assert.equal(disposed, true)
  assert.equal(state.listListener, undefined)
  assert.equal(state.lifecycleListener, undefined)
  assert.equal(state.chatListener, undefined)
  assert.equal(state.lifecycleSubscriptions, 0)
  assert.equal(state.chatSubscriptions, 0)
  assert.deepEqual(languages, [])
  assert.deepEqual(slots, [])
})
