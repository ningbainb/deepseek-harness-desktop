import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'

// Execute the immutable community archive. Browser storage and React's hook
// boundary are controlled; preference setters and subscribers are vendor code.
const archive = readFileSync(new URL('../../../vendor/plugins-20261026/dsh-prompt-pilot-1.2.3.tgz', import.meta.url))
assert.equal(createHash('sha256').update(archive).digest('hex'), '9941974e4175a2854b54a09a6966bde1cd2c9557e407b70b2e66ba7274fb0d2a')
const tar = gunzipSync(archive)
const files = new Map()
for (let offset = 0; offset + 512 <= tar.length && tar[offset];) {
  const name = tar.subarray(offset, offset + 100).toString().replace(/\0.*$/s, '')
  const size = parseInt(tar.subarray(offset + 124, offset + 136).toString().replace(/\0.*$/s, '').trim(), 8) || 0
  files.set(name.replace(/^package\//, ''), tar.subarray(offset + 512, offset + 512 + size).toString())
  offset += 512 + Math.ceil(size / 512) * 512
}

// Strict unified-diff application in memory: no extraction, install or patching
// of node_modules. Every hunk must match the pinned archive at its stated line.
function patchedFiles(rawPatch = readFileSync(new URL('../../../patches/@local__dsh-prompt-pilot@1.2.3.patch', import.meta.url), 'utf8')) {
  const result = new Map(files)
  const patch = rawPatch.replace(/\r\n/g, '\n')
  let filename, delta = 0
  const lines = patch.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('+++ b/')) { filename = lines[i].slice(6); delta = 0 }
    const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/.exec(lines[i])
    if (!header) continue
    const before = [], after = []
    while (i + 1 < lines.length && /^[ +\-]/.test(lines[i + 1]) && !lines[i + 1].startsWith('--- ')) {
      const line = lines[++i]
      if (line[0] !== '+') before.push(line.slice(1))
      if (line[0] !== '-') after.push(line.slice(1))
    }
    assert.equal(before.length, Number(header[2]))
    assert.equal(after.length, Number(header[4]))
    const source = result.get(filename).split('\n')
    const start = Number(header[1]) - 1 + delta
    delta += after.length - before.length
    assert.deepEqual(source.slice(start, start + before.length), before, `patch context: ${filename}`)
    source.splice(start, before.length, ...after)
    result.set(filename, source.join('\n'))
  }
  return result
}

test('strict patch parsing accepts both checkout line endings and still rejects changed context', () => {
  const lf = readFileSync(new URL('../../../patches/@local__dsh-prompt-pilot@1.2.3.patch', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.deepEqual(patchedFiles(lf), patchedFiles(lf.replace(/\n/g, '\r\n')))
  assert.throws(() => patchedFiles(lf.replace(/^ ([^\n]+)$/m, ' X$1')), /patch context/)
})

const key = 'dsh-prompt-pilot-v1'
const candidate = process.env.PROMPT_PILOT_TEST_ORIGINAL === '1' ? files : patchedFiles()
// Match the archive's build.mjs composition without writing generated files.
const rebuiltClient = candidate.get('client-source.js').replace("    const NS = 'prompt-pilot';",
  candidate.get('client-logic.js').replace(/^export /gm, '') + "\n    const NS = 'prompt-pilot';")

function storageHub() {
  const values = new Map(), documents = [], queued = []
  let writes = 0
  return {
    values,
    get writes() { return writes },
    flush() { for (const notify of queued.splice(0)) notify() },
    connect() {
      const listeners = new Set()
      let denied = false
      const storage = {
        getItem(name) { if (denied) throw Error('storage denied'); return values.get(name) ?? null },
        setItem(name, value) {
          if (denied) throw Error('storage denied')
          writes++
          const oldValue = values.get(name) ?? null
          values.set(name, value)
          for (const other of documents) if (other.storage !== storage) {
            queued.push(() => other.emit({ key: name, oldValue, newValue: value }))
          }
        },
      }
      const document = {
        storage, listeners,
        deny(value) { denied = value },
        emit(event) { for (const fn of [...listeners]) fn({ storageArea: storage, ...event }) },
      }
      documents.push(document)
      return document
    },
  }
}

function mount(source, page) {
  const entries = new Map(), cleanups = [], subscriptions = [], effects = [], timers = new Map()
  const refs = [], requests = [], states = [], responses = new Map()
  let stateIndex, sessionKey, overlay
  let refIndex = 0, watchEffect, watchCleanup
  let plugin, changes = 0, timerId = 0, pendingSignal
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useSyncExternalStore(subscribe, snapshot) {
      subscriptions.push(subscribe(() => { changes++ }))
      return snapshot()
    },
    useState(value) {
      if (stateIndex === undefined) return [value, () => {}]
      const i = stateIndex++
      if (!(i in states)) states[i] = value
      return [states[i], next => { states[i] = next }]
    },
    useRef: value => refs[refIndex++] ??= { current: value },
    useEffect: (run, dependencies) => { effects.push({ run, dependencies }) },
  }
  const window = {
    localStorage: page.storage,
    location: { reload() { throw Error('must not reload') } },
    addEventListener(type, fn) { assert.equal(type, 'storage'); page.listeners.add(fn) },
    removeEventListener(type, fn) { assert.equal(type, 'storage'); page.listeners.delete(fn) },
    __ModuleLoader__: { load({ id, factory }) { assert.equal(id, '@local/dsh-prompt-pilot'); plugin = factory(() => React) } },
  }
  const context = createContext({
    window, localStorage: page.storage, AbortController, URL,
    document: { baseURI: 'http://localhost/' },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id },
    clearTimeout(id) { timers.delete(id) },
    fetch(_url, options) {
      const body = JSON.parse(options.body)
      requests.push(body)
      if (body.request.action === 'observe') return Promise.resolve({ ok: true, json: async () => ({ observedAt: 'test-token' }) })
      pendingSignal = options.signal
      return new Promise(resolve => responses.set(body.sessionId, suggestion => resolve({ ok: true, json: async () => ({ suggestion }) })))
    },
  })
  runInContext(source, context)
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject'])
  const ctx = {
    effect(fn) { const cleanup = fn(); if (cleanup) cleanups.push(cleanup) },
    locale: { register: () => () => {}, bind: () => name => name, getSnapshot: () => ({ active: 'en' }), subscribe: () => () => {} },
    slots: { inject: (_name, fn) => fn(), register: (options, component) => { entries.set(options.id, component); return () => {} } },
  }
  plugin.apply(ctx)
  function controls() {
    const flatten = node => node && typeof node === 'object'
      ? [node, ...(node.children ?? []).flat(Infinity).flatMap(flatten)] : []
    return flatten(entries.get('prompt-pilot')()).filter(node => node.type === 'input' || node.type === 'select')
  }
  return {
    controls, timers, requests,
    get changes() { return changes },
    get pendingSignal() { return pendingSignal },
    finish(id, suggestion) { assert.ok(responses.has(id)); responses.get(id)(suggestion); responses.delete(id) },
    get overlay() { return overlay },
    preference() { const [enabled, route, budget] = controls(); return { enabled: enabled.props.checked, route: route.props.value, budget: budget.props.value } },
    set(index, value) { controls()[index].props.onChange({ target: index === 0 ? { checked: value } : { value } }) },
    predictionEffect(draft = '', { sessionId = 'existing-session', boundary = 1, running = false } = {}) {
      effects.length = 0
      refIndex = 0
      const props = {
        sessionId,
        useInput: select => select({ draft, phase: 'plain', attachmentIds: [] }),
        useSession: select => select({ running, blank: false }),
        useProjection: (name, select) => select(name === 'promptPilotContext' ? (boundary == null ? undefined : { completedSeq: boundary }) : { next: { provider: 'p', model: 'm' } }),
        useSessionStatus: select => select(new Map()),
        inputActions: { captureInsertion() { throw Error('must not change draft') }, insertText() { throw Error('must not change draft') } },
      }
      const entry = entries.get('prompt-pilot-inline')(props)
      if (sessionKey !== sessionId) { refs.length = states.length = 0; sessionKey = sessionId }
      stateIndex = 0
      try { overlay = entry.type(entry.props) } finally { stateIndex = undefined }
      if (effects.length === 3) return effects[0] // Original archive has no observation effect.
      const [watch, prediction] = effects
      if (!watchEffect || watch.dependencies.some((item, i) => item !== watchEffect.dependencies[i])) {
        watchCleanup?.()
        watchCleanup = watch.run()
        watchEffect = watch
      }
      return prediction
    },
    dispose() { watchCleanup?.(); for (const fn of subscriptions.splice(0)) fn(); for (const fn of cleanups.splice(0).reverse()) fn() },
    reapply() { plugin.apply(ctx) },
  }
}

test('unpatched archive reproduces stale main-document preferences', () => {
  const hub = storageHub(), main = mount(files.get('client.js'), hub.connect()), dock = mount(files.get('client.js'), hub.connect())
  dock.set(0, false); hub.flush()
  assert.equal(dock.preference().enabled, false)
  assert.equal(main.preference().enabled, true)
  main.dispose(); dock.dispose()
})

for (const entry of ['client-source.js', 'client.js', 'client-inline.js']) {
  test(`${entry}: predicts by default without overwriting a saved disable, model or budget on remount`, () => {
    const source = entry === 'client-source.js' ? rebuiltClient : candidate.get(entry)
    const hub = storageHub(), initial = mount(source, hub.connect())
    assert.deepEqual(initial.preference(), { enabled: true, route: '', budget: 'eco' })
    assert.equal(hub.writes, 0, 'reading defaults must not create a saved preference')
    initial.set(0, false)
    initial.set(1, '{"provider":"saved","model":"saved-model"}')
    initial.set(2, 'balanced')
    const saved = hub.values.get(key), writes = hub.writes
    initial.dispose()
    const reopened = mount(source, hub.connect())
    assert.deepEqual(reopened.preference(), { enabled: false, route: '{"provider":"saved","model":"saved-model"}', budget: 'balanced' })
    assert.equal(hub.values.get(key), saved)
    assert.equal(hub.writes, writes, 'mounting a new document must preserve an explicit disable')
    reopened.dispose()
  })

  test(`${entry}: propagates enabled, model and budget in both directions without echo writes`, () => {
    const source = entry === 'client-source.js' ? rebuiltClient : candidate.get(entry)
    const hub = storageHub(), main = mount(source, hub.connect()), dock = mount(source, hub.connect())
    main.preference()
    const before = main.changes
    dock.set(0, false); dock.set(1, '{"provider":"custom","model":"small"}'); dock.set(2, 'balanced'); hub.flush()
    assert.deepEqual(main.preference(), { enabled: false, route: '{"provider":"custom","model":"small"}', budget: 'balanced' })
    assert.ok(main.changes > before, 'notify existing useSyncExternalStore consumers')
    assert.equal(hub.writes, 3, 'receiving a storage event must not write it back')
    main.set(0, true); hub.flush()
    assert.equal(dock.preference().enabled, true)
    assert.equal(hub.writes, 4)
    main.dispose(); dock.dispose()
  })
}

test('the source rebuild preserves the shipped and legacy patched clients', () => {
  assert.equal(rebuiltClient, candidate.get('client.js'))
  assert.equal(rebuiltClient, candidate.get('client-inline.js'))
})

test('ignores unrelated storage, identical values and malformed or denied reads', () => {
  const hub = storageHub(), page = hub.connect(), main = mount(candidate.get('client.js'), page)
  main.set(0, false)
  const before = main.changes
  hub.values.set(key, '{"enabled":true}')
  page.emit({ key: 'unrelated' }); page.emit({ key, storageArea: {} })
  hub.values.set(key, '{"enabled":false}')
  page.emit({ key })
  hub.values.set(key, '{bad json'); page.emit({ key })
  page.deny(true); page.emit({ key }); page.deny(false)
  assert.equal(main.preference().enabled, false)
  assert.equal(main.changes, before)
  main.dispose()
})

test('reads current storage instead of reverting a newer local choice with a queued event', () => {
  const hub = storageHub(), main = mount(candidate.get('client.js'), hub.connect()), dock = mount(candidate.get('client.js'), hub.connect())
  dock.set(2, 'balanced')
  main.set(0, false)
  hub.flush()
  assert.deepEqual(main.preference(), { enabled: false, route: '', budget: 'eco' })
  assert.equal(dock.preference().enabled, false)
  main.dispose(); dock.dispose()
})

test('removeItem and clear restore vendor defaults and notify consumers', () => {
  for (const eventKey of [key, null]) {
    const hub = storageHub(), page = hub.connect(), main = mount(candidate.get('client.js'), page)
    main.set(0, false); main.set(2, 'balanced')
    hub.values.delete(key); page.emit({ key: eventKey, newValue: null })
    assert.deepEqual(main.preference(), { enabled: true, route: '', budget: 'eco' })
    main.dispose()
  }
})

test('unload removes storage listeners and reapply installs exactly one listener', () => {
  const hub = storageHub(), page = hub.connect(), main = mount(candidate.get('client.js'), page)
  assert.equal(page.listeners.size, 1)
  main.dispose(); assert.equal(page.listeners.size, 0)
  main.reapply(); assert.equal(page.listeners.size, 1)
  main.dispose(); assert.equal(page.listeners.size, 0)
})

test('a remote disable reaches the real prediction effect without reload or draft writes', async () => {
  const hub = storageHub(), main = mount(candidate.get('client.js'), hub.connect()), dock = mount(candidate.get('client.js'), hub.connect())
  main.predictionEffect('', { boundary: -1 }).run()
  const active = main.predictionEffect()
  const cancel = active.run()
  assert.equal(main.timers.size, 1)
  const pending = main.timers.values().next().value()
  await pending
  assert.equal(main.pendingSignal.aborted, false)
  dock.set(0, false); hub.flush()
  const disabled = main.predictionEffect('keep this draft')
  assert.notDeepEqual(disabled.dependencies, active.dependencies)
  // React performs this cleanup when the subscribed preference dependencies
  // change. Execute the original effect cleanup at that boundary explicitly.
  cancel()
  assert.equal(main.pendingSignal.aborted, true)
  assert.equal(main.timers.size, 0)
  assert.equal(disabled.run(), undefined)
  void pending
  main.dispose(); dock.dispose()
})
test('displaying a completed conversation does not schedule automatic prediction', () => {
  const hub = storageHub(), main = mount(candidate.get('client.js'), hub.connect())
  main.predictionEffect().run()
  assert.equal(main.timers.size, 0)
  main.dispose()
})
test('hydration, preferences and switching do not send a prediction, fresh turns do', async () => {
  const hub = storageHub(), page = mount(candidate.get('client.js'), hub.connect())
  let cleanup
  function render(sessionId, boundary, running = false) {
    cleanup?.()
    cleanup = page.predictionEffect('', { sessionId, boundary, running }).run()
  }
  async function tick() { for (const [id, run] of page.timers) { page.timers.delete(id); await run() } }
  const sent = () => page.requests.filter(row => row.request.action === 'predict')
  render('A', null); render('A', 42)
  page.set(0, false); render('A', 42); page.set(0, true); render('A', 42)
  page.set(2, 'balanced'); render('A', 42)
  render('B', 13); render('A', 42); await tick()
  assert.deepEqual(sent(), [])
  render('A', 42, true); render('A', 49); await tick()
  render('A', 49, true); render('A', 56); await tick()
  assert.deepEqual(sent().map(r => [r.sessionId, r.completedSeq]), [['A', 49], ['A', 56]])
  render('B', 13); render('A', 56); await tick()
  assert.equal(sent().length, 2, 'switching back may reuse only an existing prediction')
  cleanup?.(); page.dispose()
})

const loadSource = (sources, path) => import('data:text/javascript;base64,' + Buffer.from(sources.get(path)).toString('base64'))
test('both Prompt Pilot catalog entry points prefer the models service and support older hosts', async () => {
  const core = await loadSource(candidate, 'core.js')
  const transport = await loadSource(candidate, 'transport.js')
  const catalog = { groups: [{ id: 'mock', models: [] }], failures: [] }
  const calls = []
  let models = { async catalog() { calls.push('models'); return catalog } }
  const ctx = {
    get: name => name === 'modelController' ? models : undefined,
    sessionController: { async modelCatalog() { calls.push('legacy'); return catalog } },
  }
  const operations = core.createOperations(ctx)
  const route = transport.createCatalogRoute(ctx)
  const tool = () => operations.run({ action: 'catalog' }, { id: 'fixture', session: {} })
  try {
    assert.deepEqual(await tool(), catalog)
    assert.deepEqual(await (await route.fetch()).json(), catalog)
    models = { async catalog() { throw new Error('refused') } }
    assert.equal((await tool()).ok, false)
    assert.equal((await route.fetch()).status, 500)
    assert.deepEqual(calls, ['models', 'models'])
    models = undefined
    assert.deepEqual(await tool(), catalog)
    assert.deepEqual(await (await route.fetch()).json(), catalog)
    assert.deepEqual(calls, ['models', 'models', 'legacy', 'legacy'])
  } finally {
    operations.dispose()
  }
})

async function predictionHost(sources) {
  const core = await loadSource(sources, 'core.js'), transport = await loadSource(sources, 'transport.js')
  let state = core.initialState(), seq = 0, resolves = 0
  const payloads = [], agent = { id: 'example', session: { firstLiveSeq: 0 }, options: { provider: 'local', model: 'mock' }, status: 'idle' }
  const ctx = {
    agents: { get: id => id === agent.id ? agent : undefined },
    sessionController: { resolveAgent: async () => { resolves++; return { agent } } },
    sessionProjections: { stateOf: () => state },
    llm: { resolveModelInfo: async () => ({}), async *stream(row) {
      payloads.push(row.messages[0].content[0].text)
      yield { type: 'text-delta', text: 'Suggestion' }; yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }
  const ops = core.createOperations(ctx), route = transport.createPredictionRoute(ctx, ops)
  const send = async (request, meta = {}, sessionId = agent.id) => (await route.fetch(new Request('http://localhost/api/prompt-pilot', {
    method: 'POST', body: JSON.stringify({ sessionId, request, ...meta }),
  }))).json()
  const predict = { action: 'predict', budget: 'eco' }
  function append(type, data, live = false) {
    const event = { seq: seq++, type, data }
    state = core.foldContext(state, event)
    if (live) ops.observeEvent(agent.session, event)
  }
  function turn(text, live = false, source = 'user', reason = 'completed') {
    const turn = seq
    append('turn/start', { turn }, live)
    append('user/message', { role: 'user', source: { kind: source }, content: [{ type: 'text', text }] }, live)
    append('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'Reply ' + text }] } }, live)
    append('turn/end', { turn, reason: { kind: reason } }, live)
  }
  return { send, append, turn, ops, agent, predict, payloads, get resolves() { return resolves }, get boundary() { return state.completedSeq } }
}
test('original transport forwards seeded text on cold open without observing a turn', async () => {
  const host = await predictionHost(files)
  host.turn('seed-private')
  host.append('session/end-seed', { inherited: true })
  assert.equal((await host.send(host.predict)).ok, true)
  assert.match(host.payloads[0], /seed-private/)
  host.ops.dispose()
})
test('automatic transport requires an observed live direct user turn, explicit tool keeps historical context', async () => {
  const h = await predictionHost(candidate)
  const stamp = async (id) => (await h.send({ action: 'observe' }, {}, id)).observedAt
  const token = await stamp(), other = await stamp('another-session')
  const auto = (observedAt = token, completedSeq = h.boundary) => h.send(h.predict, { observedAt, completedSeq })
  h.turn('seed-private')
  h.append('session/end-seed', { inherited: true }); h.append('session/end-seed', {})
  assert.equal((await auto()).ok, false)
  assert.equal((await h.send(h.predict)).ok, false, 'old client transport fails closed')
  assert.equal((await h.send(h.predict, { observedAt: other, completedSeq: h.boundary }, 'another-session')).ok, false)
  assert.equal(h.resolves, 0, 'opening or requesting a dormant session must not resolve it')
  assert.deepEqual(h.payloads, [])
  assert.equal((await h.ops.run(h.predict, h.agent)).ok, true, 'the original explicit tool can request a historical suggestion')
  assert.match(h.payloads.pop(), /seed-private/)
  h.agent.session.firstLiveSeq = h.boundary + 3
  h.turn('live-one', true)
  assert.equal((await auto(other)).ok, false, 'observation belongs to the mounted conversation')
  assert.equal((await auto(await stamp())).ok, false, 'remounting after a completed turn cannot replay it')
  assert.equal((await auto(token, h.boundary - 1)).ok, false)
  assert.equal((await auto()).ok, true)
  assert.match(h.payloads[0], /live-one/)
  assert.doesNotMatch(h.payloads[0], /seed-private/)
  h.turn('live-two', true); assert.equal((await auto()).ok, true)
  assert.match(h.payloads[1], /live-two/)
  h.turn('system-only', true, 'scheduled'); assert.equal((await auto()).ok, false)
  h.turn('failed-user', true, 'user', 'failed'); assert.equal((await auto()).ok, false)
  h.turn('live-three', true)
  assert.equal((await auto()).ok, true)
  assert.doesNotMatch(h.payloads[2], /system-only|failed-user|seed-private/)
  h.append('session/end-seed', {}, true)
  assert.equal((await auto()).ok, false, 'repeated seed boundaries invalidate eligibility')
  h.turn('live-four', true); h.agent.session = { firstLiveSeq: h.boundary + 1 }
  assert.equal((await auto()).ok, false, 'a newly resolved Session object must not inherit eligibility')
  assert.equal(h.payloads.length, 3)
  h.ops.dispose()
})
test('published patch hash matches the lockfile pin and both package resolutions', () => {
  const patch = readFileSync(new URL('../../../patches/@local__dsh-prompt-pilot@1.2.3.patch', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const hash = createHash('sha256').update(patch).digest('hex')
  const lock = readFileSync(new URL('../../../pnpm-lock.yaml', import.meta.url), 'utf8')
  assert.ok(lock.includes(`'@local/dsh-prompt-pilot@1.2.3': ${hash}`))
  assert.equal(lock.split(`dsh-prompt-pilot-1.2.3.tgz(patch_hash=${hash})`).length - 1, 2)
})
test('completed suggestion survives preference changes in another session without generating again', async () => {
  const hub = storageHub(), main = mount(candidate.get('client.js'), hub.connect()), dock = mount(candidate.get('client.js'), hub.connect())
  let cleanup
  async function render(id, boundary, draft = '') {
    cleanup?.()
    const props = { sessionId: id, boundary }
    cleanup = main.predictionEffect(draft, props).run()
    for (const [timer, run] of main.timers) { main.timers.delete(timer); await run() }
    await new Promise(resolve => setImmediate(resolve))
    main.predictionEffect(draft, props)
    return main.overlay
  }
  function change(control, value) { dock.set(control, value); hub.flush() }
  const predictions = () => main.requests.filter(r => r.request.action === 'predict').map(r => r.sessionId)
  const cssSuggestion = text => Array.from(text, ch => '\\' + ch.codePointAt(0).toString(16) + ' ').join('')
  await render('A', -1); await render('A', 5)
  await render('B', -1); await render('B', 8)
  main.finish('B', 'Bravo'); main.finish('A', 'Alpha')
  await new Promise(resolve => setImmediate(resolve))
  const first = await render('A', 5)
  assert.ok(first.children.some(child => child.type === 'style' && child.children[0].includes(cssSuggestion('Alpha'))))
  await render('B', 8, 'unsent')
  change(0, false); assert.equal(await render('A', 5), null)
  change(2, 'balanced'); change(0, true); assert.equal(await render('A', 5), null)
  change(1, '{"provider":"other","model":"different"}'); change(2, 'eco')
  assert.equal(await render('A', 5), null)
  await render('B', 8, 'unsent')
  change(1, '')
  const restored = await render('A', 5)
  assert.ok(restored, 'restore the completed A suggestion for the original model and budget')
  assert.ok(restored.children.some(child => child.type === 'style' && child.children[0].includes(cssSuggestion('Alpha'))))
  assert.equal(await render('B', 8, 'unsent'), null)
  assert.deepEqual(predictions(), ['A', 'B'])
  cleanup?.(); main.dispose(); dock.dispose()
})
