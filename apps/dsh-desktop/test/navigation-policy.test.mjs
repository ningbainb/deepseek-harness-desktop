import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyNavigation, installNavigationPolicy, isOAuthPopupBootstrap, isOfficialAccountAuthorization } from '../src/navigation-policy.mjs'

test('a fresh Runtime navigation discards shell history and preserves same-runtime routes', () => {
  const handlers = new Map()
  const runtime = 'dsh-runtime://app'
  let previous = 'file:///startup.html'
  let cleared = 0
  installNavigationPolicy({ webContents: {
    on: (type, callback) => handlers.set(type, callback), setWindowOpenHandler() {},
    navigationHistory: { getActiveIndex: () => 1, getEntryAtIndex: () => ({ url: previous }), clear: () => cleared++ },
  }, getRuntimeOrigin: () => runtime })
  const navigated = handlers.get('did-navigate')
  navigated({}, 'file:///startup.html')
  assert.equal(cleared, 0)
  navigated({}, runtime + '/')
  assert.equal(cleared, 1)
  previous = runtime + '/session/first'
  navigated({}, runtime + '/session/next')
  assert.equal(cleared, 1)
})

test('official login opens only the exact HTTPS authorization origin and path', async () => {
  const valid = 'https://platform.deepseek.com/dsh/authorize?authorize_id=fixture&theme=dark'
  assert.equal(isOfficialAccountAuthorization(valid), true)
  for (const url of ['http://platform.deepseek.com/dsh/authorize', 'https://platform.deepseek.com.evil.test/dsh/authorize',
    'https://evil.test/dsh/authorize', 'https://user:secret@platform.deepseek.com/dsh/authorize',
    'https://platform.deepseek.com:444/dsh/authorize', 'https://platform.deepseek.com/other',
    'https://platform.deepseek.com/dsh/authorize#other', 'javascript:alert(1)']) {
    assert.equal(isOfficialAccountAuthorization(url), false, url)
  }
  let open
  const opened = []
  installNavigationPolicy({ webContents: { on() {}, setWindowOpenHandler: handler => { open = handler } },
    getRuntimeOrigin: () => 'dsh-runtime://app', openExternal: url => { opened.push(url) } })
  assert.deepEqual(open({ url: valid }), { action: 'deny' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(opened, [valid])
  assert.deepEqual(open({ url: 'https://platform.deepseek.com/other' }), { action: 'deny' })
  assert.deepEqual(opened, [valid])
})

test('navigation policy keeps the renderer on the active DSH origin', () => {
  const runtimeOrigin = 'http://127.0.0.1:43125'
  assert.equal(classifyNavigation('http://127.0.0.1:43125/session/1', runtimeOrigin), 'allow')
  assert.equal(classifyNavigation('https://github.com/example/repo', runtimeOrigin), 'external')
  assert.equal(classifyNavigation('http://127.0.0.1:43126', runtimeOrigin), 'deny')
  assert.equal(classifyNavigation('file:///C:/Windows/System32/calc.exe', runtimeOrigin), 'deny')
  assert.equal(classifyNavigation('javascript:alert(1)', runtimeOrigin), 'deny')
  assert.equal(classifyNavigation('not a url', runtimeOrigin), 'deny')
  assert.equal(classifyNavigation('dsh-runtime://app/session/1', 'dsh-runtime://app'), 'allow')
  assert.equal(classifyNavigation('dsh-runtime://other/session/1', 'dsh-runtime://app'), 'deny')
  assert.equal(classifyNavigation('javascript:alert(1)', 'invalid-runtime-origin'), 'deny')
})

test('loopback Runtime navigation stays inside Electron and never opens the system browser', () => {
  const handlers = new Map()
  const opened = []
  let windowOpenHandler
  const webContents = {
    on: (event, handler) => handlers.set(event, handler),
    setWindowOpenHandler: (handler) => { windowOpenHandler = handler },
  }
  installNavigationPolicy({
    webContents,
    getRuntimeOrigin: () => 'http://127.0.0.1:43125',
    openExternal: (url) => { opened.push(url) },
  })

  const sameOrigin = { prevented: false, preventDefault() { this.prevented = true } }
  handlers.get('will-navigate')(sameOrigin, 'http://127.0.0.1:43125/session/1')
  assert.equal(sameOrigin.prevented, false)
  assert.deepEqual(windowOpenHandler({ url: 'http://127.0.0.1:43125/' }), { action: 'deny' })
  assert.deepEqual(windowOpenHandler({ url: 'http://127.0.0.1:43126/' }), { action: 'deny' })
  assert.deepEqual(opened, [])
})

test('the Desktop lets a srcdoc frame refresh its document while blocking navigation out of it', () => {
  const handlers = new Map()
  installNavigationPolicy({
    webContents: { on: (name, fn) => handlers.set(name, fn), setWindowOpenHandler() {} },
    getRuntimeOrigin: () => 'dsh-runtime://app',
    openExternal: () => assert.fail('a frame never opens an external browser'),
  })
  const createDetails = (url, current, initiator) => ({
    url, isMainFrame: false, frame: { url: current }, initiator: { url: initiator },
    prevented: false, preventDefault() { this.prevented = true },
  })
  for (const [url, current, initiator, prevented] of [
    ['about:srcdoc', 'about:blank', 'dsh-runtime://app/', false],
    ['about:srcdoc', 'about:srcdoc', 'dsh-runtime://app/', false],
    ['https://example.test/help', 'about:srcdoc#section', 'about:srcdoc', true],
    ['https://example.test/help', 'about:blank', 'about:srcdoc', true],
    ['dsh-runtime://app/settings', 'about:srcdoc', 'about:srcdoc', true],
    ['https://example.test/help', 'https://example.test/', 'https://example.test/', false],
  ]) {
    const details = createDetails(url, current, initiator)
    handlers.get('will-frame-navigate')(details)
    assert.equal(details.prevented, prevented, url)
  }
})

test('renderer-owned HTTPS navigation and popups are denied without opening the system browser', () => {
  const handlers = new Map()
  const opened = []
  let windowOpenHandler
  const webContents = {
    on: (event, handler) => handlers.set(event, handler),
    setWindowOpenHandler: (handler) => { windowOpenHandler = handler },
  }
  installNavigationPolicy({
    webContents,
    getRuntimeOrigin: () => 'http://127.0.0.1:43125',
    openExternal: (url) => { opened.push(url) },
  })

  const navigation = { prevented: false, preventDefault() { this.prevented = true } }
  handlers.get('will-navigate')(navigation, 'https://example.com/web')
  assert.equal(navigation.prevented, true)
  assert.deepEqual(windowOpenHandler({ url: 'https://example.com/popup' }), { action: 'deny' })
  assert.deepEqual(opened, [])
})

test('navigation policy hands the Codex OAuth bootstrap to the system browser', async () => {
  const handlers = new Map()
  let windowOpenHandler
  const opened = []
  const webContents = {
    on: (event, handler) => handlers.set(event, handler),
    setWindowOpenHandler: (handler) => { windowOpenHandler = handler },
  }
  installNavigationPolicy({
    webContents,
    getRuntimeOrigin: () => 'http://127.0.0.1:43125',
    openExternal: (url) => { opened.push(url) },
  })

  assert.equal(isOAuthPopupBootstrap('about:blank'), true)
  assert.equal(isOAuthPopupBootstrap('javascript:about:blank'), false)
  assert.deepEqual(windowOpenHandler({ url: 'about:blank' }), {
    action: 'allow',
    overrideBrowserWindowOptions: {
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    },
  })

  const popupHandlers = new Map()
  let popupOpenHandler
  let closed = false
  const popup = {
    close: () => { closed = true },
    isDestroyed: () => false,
    webContents: {
      on: (event, handler) => popupHandlers.set(event, handler),
      setWindowOpenHandler: (handler) => { popupOpenHandler = handler },
    },
  }
  handlers.get('did-create-window')(popup, { url: 'about:blank' })
  const event = { prevented: false, preventDefault() { this.prevented = true } }
  popupHandlers.get('will-navigate')(event, 'https://auth.openai.com/oauth/authorize')
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(event.prevented, true)
  assert.deepEqual(opened, ['https://auth.openai.com/oauth/authorize'])
  assert.equal(closed, true)
  assert.deepEqual(popupOpenHandler({ url: 'javascript:alert(1)' }), { action: 'deny' })
})

test('navigation policy does not call the external browser for ordinary renderer popups', async () => {
  const errors = []
  let windowOpenHandler
  const webContents = {
    on: () => {},
    setWindowOpenHandler: (handler) => { windowOpenHandler = handler },
  }
  installNavigationPolicy({
    webContents,
    getRuntimeOrigin: () => undefined,
    openExternal: async () => { throw new Error('browser unavailable') },
    onError: (error) => errors.push(error.message),
  })

  assert.deepEqual(windowOpenHandler({ url: 'https://example.com' }), { action: 'deny' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(errors, [])
})
