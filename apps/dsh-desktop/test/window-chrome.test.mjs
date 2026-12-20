import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import {
  applyWindowChrome,
  createWindowChromeScript,
  decorateDesktopRuntimeUrl,
  getWindowChromeTheme,
  installWindowChrome,
  markWindowChromeModalLayer,
  markWindowChromeViewportRoot,
  syncWindowChromeSkinInsets,
  WINDOW_CHROME_CSS,
  WINDOW_CHROME_HEIGHT,
  normalizeWindowChromeTheme,
  observeWindowChromeDocument,
  setWindowChromeTheme,
  windowChromeBrowserOptions,
} from '../src/window-chrome.mjs'

const require = createRequire(new URL('../../../packages/dsh-web-ui-settings/package.json', import.meta.url))
const { JSDOM } = require('jsdom')

test('Whale Island tools use the mounted workbench even without the pet and restore focus', t => {
  const dom = new JSDOM('<html lang="zh"><body></body></html>', {
    url: 'dsh-runtime://app/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  const actions = []
  window.dshDesktop = { toolAction: action => actions.push(action) }
  window.eval(createWindowChromeScript({ showToolsMenu: true }))
  const button = document.querySelector('.dsh-window-chrome-tools > button')
  button.click()
  const tools = [...document.querySelectorAll('[role="menuitem"]')]
  assert.equal(tools.length, 6)
  assert.ok(tools.slice(0, 3).every(item => !item.disabled))
  assert.ok(tools.slice(3).every(item => item.disabled))
  button.click()
  document.documentElement.dataset.dshWhaleIslandReady = 'true'
  document.documentElement.dataset.desktopDafeiyuVisible = 'false'
  for (const label of ['鲸屿捉虫', '图鉴与衣橱', '3D 工作室']) {
    button.click()
    tools.find(item => item.getAttribute('aria-label') === label).click()
    assert.equal(document.activeElement, button)
    assert.equal(button.getAttribute('aria-expanded'), 'false')
  }
  assert.deepEqual(actions, ['whale-game', 'whale-guide', 'whale-studio'])
  dom.reconfigure({ url: 'dsh-runtime://app/?desktop-dock-setting=plugins' })
  window.eval(createWindowChromeScript({ showToolsMenu: true }))
  assert.equal(document.querySelectorAll('[role="menuitem"]').length, 3)
})

test('What’s New keeps unread state on failed launch and ignores a stale response after the guide opens', async (t) => {
  for (const lang of ['zh', 'en']) {
    const dom = new JSDOM('<html lang="' + lang + '"><body></body></html>', {
      url: 'https://desktop.invalid', runScripts: 'outside-only', pretendToBeVisual: true,
    })
    t.after(() => dom.window.close())
    const { window } = dom
    let resolveState
    let attempts = 0
    window.dshDesktop = {
      helpAction: async () => { attempts++; throw new Error('unavailable') },
      getReleaseGuideState: () => new Promise(resolve => { resolveState = resolve }),
    }
    window.eval(createWindowChromeScript({ showHelpMenu: true }))
    const button = window.document.querySelector('[data-dsh-whats-new-button]')
    const seen = () => window.dispatchEvent(new window.CustomEvent('dsh-release-guide-seen'))
    assert.equal(button.getAttribute('aria-controls'), 'dsh-desktop-release-guide')
    assert.equal(button.getAttribute('aria-haspopup'), 'dialog')
    if (lang === 'en') seen()
    resolveState({ available: true, version: '6.0.0', unread: true })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(button.dataset.unread, String(lang === 'zh'))
    if (lang === 'zh') {
      assert.match(button.getAttribute('aria-label'), /未读/u)
      button.click()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(attempts, 1)
      assert.equal(button.dataset.unread, 'true')
      seen()
    }
    assert.equal(button.dataset.unread, 'false')
    assert.match(button.getAttribute('aria-label'), /6\.0\.0/u)
    assert.doesNotMatch(button.getAttribute('aria-label'), /未读|unread/iu)
  }
})

function viewportRootFixture(position, authoredTop = 0) {
  const classes = new Set()
  let mutations = 0
  const document = { body: {}, getElementById: () => root }
  const root = {
    parentElement: document.body,
    position,
    classList: {
      contains: name => classes.has(name),
      toggle(name, enabled) {
        if (classes.has(name) !== enabled) mutations++
        if (enabled) classes.add(name)
        else classes.delete(name)
      },
    },
    getBoundingClientRect: () => ({ top: classes.has('dsh-desktop-viewport-root') ? WINDOW_CHROME_HEIGHT : authoredTop }),
  }
  // Run the same self-contained function embedded in the renderer script.
  const mark = new Function(`return (${markWindowChromeViewportRoot.toString()})`)()
  return { root, document, classes, mutations: () => mutations,
    sync: () => mark({ document, getComputedStyle: element => ({ position: element.position }), chromeHeight: WINDOW_CHROME_HEIGHT }) }
}

test('modal stacking never promotes the application root or frame and clears a stale promotion', () => {
  const document = { body: {}, documentElement: {} }
  const makeElement = (parentElement, position, id = '', frame = false) => {
    const classes = new Set()
    return { parentElement, position, id, classes, hasAttribute: name => frame && name === 'data-dsh-frame',
      classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) } }
  }
  const mark = new Function(`return (${markWindowChromeModalLayer.toString()})`)()
  const root = makeElement(document.body, 'fixed', 'root')
  const frame = makeElement(root, 'fixed', '', true)
  for (const applicationContainer of [root, frame]) {
    applicationContainer.classes.add('dsh-desktop-modal-layer')
    const dialog = makeElement(applicationContainer, 'relative')
    assert.equal(mark({ dialog, document, getComputedStyle: element => ({ position: element.position }) }), false)
    assert.equal(applicationContainer.classes.has('dsh-desktop-modal-layer'), false)
  }
  const overlay = makeElement(frame, 'fixed')
  const dialog = makeElement(overlay, 'relative')
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal(mark({ dialog, document, getComputedStyle: element => ({ position: element.position }) }), true)
    assert.deepEqual([...overlay.classes], ['dsh-desktop-modal-layer'])
  }
  assert.equal(frame.classes.size, 0)
  assert.equal(root.classes.size, 0)
})

test('compact fixed dialogs keep their native placement while full viewport overlays are promoted', () => {
  const document = { body: {}, documentElement: {}, defaultView: { innerWidth: 1000, innerHeight: 800 } }
  const classes = new Set(['dsh-desktop-modal-layer'])
  let removals = 0
  let bounds = { width: 600, height: 700 }
  const dialog = {
    parentElement: document.body,
    getBoundingClientRect: () => bounds,
    classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => { removals++; classes.delete(name) } },
  }
  const mark = () => markWindowChromeModalLayer({ dialog, document, getComputedStyle: () => ({ position: 'fixed' }) })
  assert.equal(mark(), false)
  assert.equal(classes.size, 0)
  for (let attempt = 0; attempt < 20; attempt++) assert.equal(mark(), false)
  assert.equal(removals, 1, 'an absent modal class must not be rewritten and trigger another observer pass')
  bounds = { width: 900, height: 400 }
  assert.equal(mark(), false)
  assert.equal(classes.size, 0)
  assert.equal(removals, 1)
  bounds = { width: 1000, height: 800 }
  assert.equal(mark(), true)
  assert.deepEqual([...classes], ['dsh-desktop-modal-layer'])
})

test('active settings gestures retain modal classification without observer layout reads', () => {
  const document = { body: {}, documentElement: {}, defaultView: { innerWidth: 1000, innerHeight: 800 } }
  const classes = new Set(['dsh-desktop-modal-layer'])
  let dragging = true
  let reads = 0
  const layer = {
    parentElement: document.body,
    hasAttribute: () => false,
    classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) },
    getBoundingClientRect: () => { reads++; return { width: 1000, height: 800 } },
  }
  const dialog = { parentElement: layer, hasAttribute: name => name === 'data-dsh-settings-dragging' && dragging }
  const mark = () => markWindowChromeModalLayer({ dialog, document, getComputedStyle: element => ({ position: element === layer ? 'fixed' : 'relative' }) })
  for (let attempt = 0; attempt < 120; attempt++) assert.equal(mark(), true)
  assert.equal(reads, 0)
  assert.deepEqual([...classes], ['dsh-desktop-modal-layer'])
  dragging = false
  assert.equal(mark(), true)
  assert.equal(reads, 1, 'normal geometry classification resumes when the gesture ends')
})

test('positioned roots retain their caption inset through consecutive document mutations', () => {
  for (const position of ['fixed', 'absolute']) {
    const f = viewportRootFixture(position)
    for (let i = 0; i < 20; i++) {
      f.sync()
      assert.equal(f.root.getBoundingClientRect().top, WINDOW_CHROME_HEIGHT)
    }
    assert.equal(f.mutations(), 1, 'the correction settles after one mutation instead of toggling between 0 and 32')
  }
})

test('caption inset ownership ends in normal flow and preserves existing positioned offsets', () => {
  const f = viewportRootFixture('absolute')
  f.sync()
  f.root.position = 'static'
  f.sync()
  assert.equal(f.classes.size, 0, 'body padding supplies the normal-flow inset')
  f.sync()
  assert.equal(f.mutations(), 2)
  for (const position of ['static', 'relative', 'fixed', 'absolute']) {
    const alreadyBelow = viewportRootFixture(position, 48)
    alreadyBelow.sync()
    assert.equal(alreadyBelow.root.getBoundingClientRect().top, 48)
    assert.equal(alreadyBelow.mutations(), 0, 'an existing caption margin is preserved')
  }
})

function chromeObserverFixture() {
  let callback, queries = 0, disconnected = false
  let frameId = 0
  const frames = new Map()
  const flushFrame = () => { const batch = [...frames.values()]; frames.clear(); for (const run of batch) run() }
  const listeners = new Map(), marked = [], themeCalls = [], rootCalls = []
  const document = { documentElement: {}, candidates: [], querySelectorAll() { queries++; return this.candidates } }
  const chrome = { isConnected: true }
  const window = {
    MutationObserver: class {
      constructor(next) { callback = next }
      observe(_target, options) {
        for (const attribute of ['class', 'style', 'hidden', 'data-open', 'role', 'aria-modal', 'open', 'data-dsh-desktop-theme']) {
          assert.ok(options.attributeFilter.includes(attribute))
        }
      }
      disconnect() { disconnected = true }
    },
    addEventListener: (key, fn) => listeners.set(key, fn),
    removeEventListener: key => listeners.delete(key),
    requestAnimationFrame: run => { const id = ++frameId; frames.set(id, run); return id },
    cancelAnimationFrame: id => frames.delete(id),
  }
  const node = (matches = true, children = []) => ({ nodeType: 1, isConnected: true, ownerDocument: document, matched: matches,
    firstElementChild: children[0], matches() { return this.matched }, querySelectorAll: () => children.filter(child => child.matched) })
  // Exercise the exact serialized function, without closures from its module.
  const install = new Function(`return (${observeWindowChromeDocument.toString()})`)()
  const start = () => install({ document, window, chrome, syncTheme: () => themeCalls.push(1),
    markViewportRoot: () => rootCalls.push(1), markModalLayer: element => marked.push(element) })
  return { document, chrome, listeners, marked, themeCalls, rootCalls, node, start,
    mutate: (records, { flush = true } = {}) => { callback(records); if (flush) flushFrame() },
    flushFrame, state: () => ({ queries, disconnected, pendingFrames: frames.size }) }
}

test('streaming mutation bursts share one geometry sync before the next frame', () => {
  const f = chromeObserverFixture(), dispose = f.start()
  for (let index = 0; index < 100; index++) {
    f.mutate([{ type: 'childList', addedNodes: [{ nodeType: 3 }] }], { flush: false })
  }
  assert.equal(f.rootCalls.length, 1, 'streaming mutations do not synchronously force document layout')
  assert.equal(f.themeCalls.length, 1)
  assert.equal(f.state().pendingFrames, 1, 'a mutation burst queues exactly one pre-paint sync')
  f.flushFrame()
  assert.equal(f.rootCalls.length, 2)
  assert.equal(f.themeCalls.length, 2)
  assert.equal(f.state().pendingFrames, 0)
  f.mutate([{ type: 'attributes', attributeName: 'style', target: f.node(false) }])
  assert.equal(f.rootCalls.length, 3, 'a later frame still applies current style and caption geometry')
  dispose()
})


test('streamed reply markup avoids caption layout while real inline dialogs still receive it', () => {
  const f = chromeObserverFixture(), dispose = f.start()
  const flow = { closest: selector => selector === '[data-chat-flow]' ? flow : null }
  const conversation = { closest: selector => selector === '[data-pane="conversation"]' ? conversation : null }
  for (let index = 0; index < 10; index++) {
    f.mutate([{ type: 'childList', target: flow, addedNodes: [f.node(false)], removedNodes: [] }])
    f.mutate([{ type: 'childList', target: conversation, addedNodes: [f.node(false)], removedNodes: [] }])
  }
  assert.equal(f.rootCalls.length, 1)
  const dialog = f.node()
  f.mutate([{ type: 'childList', target: flow, addedNodes: [f.node(false, [dialog])], removedNodes: [] }])
  assert.equal(f.rootCalls.length, 2)
  assert.deepEqual(f.marked, [dialog])
  dialog.isConnected = false
  f.mutate([{ type: 'childList', target: flow, addedNodes: [], removedNodes: [dialog] }])
  assert.equal(f.rootCalls.length, 3)
  assert.deepEqual(f.marked, [dialog])
  dispose()
})

test('session counters inside the shell avoid layout but nested modal insertion still syncs', () => {
  const f = chromeObserverFixture(), dispose = f.start()
  const target = { parentElement: { closest: selector => selector === '#root' } }
  f.mutate([{ type: 'childList', target, addedNodes: [{ nodeType: 3 }] }])
  assert.equal(f.rootCalls.length, 1)
  const dialog = f.node()
  f.mutate([{ type: 'childList', target, addedNodes: [f.node(false, [dialog])] }])
  assert.equal(f.rootCalls.length, 2)
  assert.deepEqual(f.marked, [dialog])
  dispose()
})

test('nested stylesheet insertion inside the shell schedules layout sync', () => {
  const f = chromeObserverFixture(), dispose = f.start()
  const target = { parentElement: { closest: selector => selector === '#root' } }
  const wrapper = {
    nodeType: 1,
    isConnected: true,
    ownerDocument: f.document,
    firstElementChild: {},
    matches: () => false,
    querySelector: selector => selector === 'style, link[rel="stylesheet"]' ? {} : null,
    querySelectorAll: () => [],
  }
  f.mutate([{ type: 'childList', target, addedNodes: [wrapper], removedNodes: [] }])
  assert.equal(f.rootCalls.length, 2)
  dispose()
})

test('disposing a document cancels its queued geometry sync', () => {
  const f = chromeObserverFixture(), dispose = f.start()
  f.mutate([{ type: 'childList', addedNodes: [f.node()] }], { flush: false })
  assert.equal(f.state().pendingFrames, 1)
  dispose()
  assert.equal(f.state().pendingFrames, 0)
  f.flushFrame()
  assert.equal(f.rootCalls.length, 1)
  assert.deepEqual(f.marked, [], 'a disposed document never receives deferred modal changes')
})

test('window chrome indexes initial and added dialogs without full history queries on style updates', () => {
  const f = chromeObserverFixture(), initial = f.node()
  f.document.candidates.push(initial)
  const dispose = f.start()
  assert.deepEqual(f.marked, [initial])
  for (let i = 0; i < 100; i++) f.mutate([{ type: 'attributes', attributeName: 'class', target: f.node(false) }])
  assert.equal(f.state().queries, 1)
  assert.equal(f.themeCalls.length, 101)
  assert.equal(f.rootCalls.length, 101)
  const nested = f.node(), direct = f.node(), parent = f.node(false, [nested])
  f.mutate([{ type: 'childList', addedNodes: [parent, direct, { nodeType: 3 }] }])
  assert.deepEqual(f.marked.slice(-3), [initial, nested, direct])
  assert.equal(f.state().queries, 1)
  const markedBeforeReveal = f.marked.length
  f.mutate([{ type: 'attributes', attributeName: 'hidden', target: f.node(false) }])
  f.mutate([{ type: 'attributes', attributeName: 'data-open', target: f.node(false) }])
  assert.equal(f.marked.length, markedBeforeReveal + 6, 'revealed dialog layers are rechecked')
  assert.equal(f.state().queries, 1, 'revealing a dialog does not rescan the document')
  dispose()
})

test('window chrome tracks dynamic modal attributes and drops removed or adopted dialogs', () => {
  const f = chromeObserverFixture(), candidate = f.node(false)
  const dispose = f.start()
  f.mutate([{ type: 'childList', addedNodes: [candidate] }])
  assert.equal(f.marked.length, 0)
  for (const attributeName of ['role', 'aria-modal', 'open']) {
    candidate.matched = true
    f.mutate([{ type: 'attributes', attributeName, target: candidate }])
    assert.equal(f.marked.at(-1), candidate)
    candidate.matched = false
    const count = f.marked.length
    f.mutate([{ type: 'attributes', attributeName, target: candidate }])
    assert.equal(f.marked.length, count)
  }
  candidate.matched = true
  f.mutate([{ type: 'childList', addedNodes: [candidate] }])
  candidate.isConnected = false
  let count = f.marked.length
  f.mutate([{ type: 'childList', addedNodes: [] }])
  assert.equal(f.marked.length, count)
  candidate.isConnected = true
  f.mutate([{ type: 'childList', addedNodes: [candidate] }])
  candidate.ownerDocument = {}
  count = f.marked.length
  f.mutate([{ type: 'childList', addedNodes: [] }])
  assert.equal(f.marked.length, count)
  dispose()
})

test('window chrome observer releases replaced roots and final navigation, but survives page cache suspension', () => {
  for (const reason of ['removed', 'navigation', 'dispose']) {
    const f = chromeObserverFixture(), dispose = f.start()
    f.listeners.get('pagehide')({ persisted: true })
    assert.equal(f.state().disconnected, false)
    if (reason === 'removed') { f.chrome.isConnected = false; f.mutate([]) }
    if (reason === 'navigation') f.listeners.get('pagehide')({ persisted: false })
    if (reason === 'dispose') dispose()
    const count = f.themeCalls.length
    f.mutate([{ type: 'childList', addedNodes: [f.node()] }])
    assert.equal(f.themeCalls.length, count)
    assert.equal(f.state().disconnected, true)
    assert.equal(f.listeners.size, 0)
    dispose()
  }
})

test('window chrome uses a native overlay with a compact caption area', () => {
  assert.equal(WINDOW_CHROME_HEIGHT, 32)
  assert.deepEqual(windowChromeBrowserOptions(), {
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#071117',
      symbolColor: '#d9edf4',
      height: 32,
    },
  })
  assert.match(WINDOW_CHROME_CSS, /-webkit-app-region: drag/)
  assert.match(WINDOW_CHROME_CSS, /box-sizing: border-box/)
  assert.match(WINDOW_CHROME_CSS, /body:has\(> #dsh-desktop-window-chrome\)/)
  assert.match(WINDOW_CHROME_CSS, /padding-top: var\(--dsh-desktop-content-top\)/)
  assert.match(WINDOW_CHROME_CSS, /--dsh-desktop-content-top: calc\(var\(--dsh-desktop-window-chrome-height\) \+ var\(--dsh-desktop-skin-top-inset\)\)/)
  assert.match(WINDOW_CHROME_CSS, /body > #root/)
  assert.match(WINDOW_CHROME_CSS, /height: calc\(100vh - var\(--dsh-desktop-window-chrome-height\)\)/)
  assert.match(WINDOW_CHROME_CSS, /data-dsh-frame/)
  assert.match(WINDOW_CHROME_CSS, /data-skin-chrome="titlebar"/)
  assert.match(WINDOW_CHROME_CSS, /height: var\(--dsh-desktop-content-height\)/)
  assert.match(WINDOW_CHROME_CSS, /--dsh-desktop-content-height: calc\(100vh - var\(--dsh-desktop-content-top\) - var\(--dsh-desktop-skin-bottom-inset\)\)/)
  assert.match(WINDOW_CHROME_CSS, /data-dsh-desktop-chrome-theme="light"/)
  assert.match(WINDOW_CHROME_CSS, /--dsh-desktop-chrome-bg: #071117/)
  assert.match(WINDOW_CHROME_CSS, /--dsh-desktop-chrome-bg: #f7f8fa/)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /--dsh-desktop-chrome-bg: rgba\(/)
  assert.match(WINDOW_CHROME_CSS, /dsh-desktop-modal-layer/)
  assert.match(WINDOW_CHROME_CSS, /z-index: 2147483646 !important/)
  assert.match(WINDOW_CHROME_CSS, /\[class\*="_toggleCluster"\]/)
  assert.match(WINDOW_CHROME_CSS, /\[data-sidebar-right-panel\] \[data-dockkit-strip-chrome\] \{/u)
  assert.match(WINDOW_CHROME_CSS, /\[data-sidebar-right-panel\] \[data-dockkit-strip-chrome\] > button:focus-visible/u)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /\[data-dockkit-strip-chrome\][^{]*\{[^}]*display:\s*none/su)
  assert.match(WINDOW_CHROME_CSS, /--dsh-desktop-layout-cluster-bg/)
  assert.match(WINDOW_CHROME_CSS, /button:focus-visible/)
  assert.match(WINDOW_CHROME_CSS, /height: 28px !important/)
  assert.match(WINDOW_CHROME_CSS, /align-items: center !important/)
  assert.match(WINDOW_CHROME_CSS, /transform: none !important/)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /\[class\*="_toggleCluster"\][^{]*\{[^}]*display:\s*none/su)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /backdrop-filter: blur\(26px\)/)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /dsh-desktop-window-chrome::before/)
  assert.doesNotMatch(WINDOW_CHROME_CSS, /dsh-window-chrome-icon/)
  assert.match(WINDOW_CHROME_CSS, /dsh-window-chrome-menus/)
  assert.match(WINDOW_CHROME_CSS, /dsh-window-chrome-whats-new-button/)
  assert.match(WINDOW_CHROME_CSS, /dsh-window-chrome-unread-dot/)
  assert.match(WINDOW_CHROME_CSS, /-webkit-app-region: no-drag/)
})

test('native push sidebar fits its reserved track without constraining the closed animation or floating panels', () => {
  const rule = WINDOW_CHROME_CSS.match(/html\[data-dsh-desktop-window-chrome="true"\] \[data-sidebar-right-panel="push"\]\[data-sidebar-right-open\] \{([^}]+)\}/u)?.[1]
  assert.ok(rule)
  assert.match(rule, /max-width:\s*100% !important/u)
  assert.doesNotMatch(rule, /(?:^|[;\n])\s*(?:width|min-width|transform|visibility|position):/u)
})

test('native sidebar fullscreen reserves the caption without rewriting docked tab geometry', () => {
  const rule = WINDOW_CHROME_CSS.match(/html\[data-dsh-desktop-window-chrome="true"\] \[data-sidebar-right-panel="fullscreen"\] \{([^}]+)\}/u)?.[1]
  assert.ok(rule)
  assert.match(rule, /top: var\(--dsh-desktop-window-chrome-height\) !important/u)
  assert.match(rule, /height: calc\(100vh - var\(--dsh-desktop-window-chrome-height\)\) !important/u)
  assert.doesNotMatch(rule, /transform|z-index|pointer-events/u)
})

test('native portalled menus and listboxes stay clickable above adapted dialogs without changing placement', () => {
  const rule = WINDOW_CHROME_CSS.match(/html\[data-dsh-desktop-window-chrome="true"\] body > \[role="menu"\],\s*html\[data-dsh-desktop-window-chrome="true"\] body > \[role="listbox"\] \{([^}]+)\}/u)?.[1]
  assert.ok(rule)
  assert.match(rule, /z-index: 2147483647 !important/u)
  assert.doesNotMatch(rule, /top:|left:|height:|width:|transform:|pointer-events:/u)
})

test('window chrome script keeps child-window caption areas visually quiet', () => {
  const script = createWindowChromeScript({
    iconDataUrl: 'data:image/png;base64,application-icon',
  })
  assert.match(script, /"showHelpMenu":false/)
  assert.match(script, /"showToolsMenu":false/)
  assert.doesNotMatch(script, /document\.createElement\('img'\)/)
  assert.doesNotMatch(script, /dsh-window-chrome-icon/)
  assert.match(script, /MutationObserver/)
  assert.match(script, /setWindowChromeTheme/)
  assert.match(script, /Promise\.resolve[\s\S]*?\.catch\(\(\) => \{\}\)/u)
  assert.match(script, /dsh-desktop-modal-layer/)
  assert.match(script, /bounds\.width < viewport\.innerWidth \* 0\.7/u)
  assert.match(script, /bounds\.height < viewport\.innerHeight \* 0\.7/u)
  assert.doesNotMatch(script, /LOCAL SURFACE|dsh-window-chrome-title|dsh-window-chrome-context/)
})

test('main window chrome exposes accessible Tools and Help dropdowns with fixed actions', () => {
  const script = createWindowChromeScript({ showHelpMenu: true, showToolsMenu: true })
  assert.match(script, /"showHelpMenu":true/)
  assert.match(script, /"showToolsMenu":true/)
  assert.match(script, /label: '工具'/)
  assert.match(script, /label: '扩展坞'/)
  assert.match(script, /action: 'extensions'/)
  assert.match(script, /label: '内置终端'/)
  assert.match(script, /action: 'terminal'/)
  assert.match(script, /Ctrl\+Alt\+T/)
  assert.match(script, /window\.dshDesktop\.toolAction/)
  assert.match(script, /label: '帮助'/)
  for (const [label, action] of [
    ['加入社群', 'community'],
    ['提交建议', 'feedback'],
    ['GitHub 项目', 'project'],
    ['隐私政策', 'privacy'],
    ['导出诊断日志', 'export-diagnostics'],
    ['检查更新', 'updates'],
  ]) {
    assert.match(script, new RegExp(label))
    assert.match(script, new RegExp(`action: '${action}'`))
  }
  assert.match(script, /window\.dshDesktop\.helpAction/)
  assert.match(script, /dsh-window-chrome-whats-new-button/)
  assert.match(script, /getReleaseGuideState/)
  assert.match(script, /helpAction\?\.\('release-guide'\)/)
  assert.match(script, /dsh-release-guide-seen/)
  assert.match(script, /event\.key === 'Escape'/)
  assert.match(script, /document\.addEventListener\('pointerdown'/)
})

test('window chrome theme validation and native overlay are bounded', () => {
  assert.equal(normalizeWindowChromeTheme('light'), 'light')
  assert.equal(normalizeWindowChromeTheme('dark'), 'dark')
  assert.throws(() => normalizeWindowChromeTheme('transparent'), /window chrome theme/)
  const calls = []
  const browserWindow = { setTitleBarOverlay: (options) => calls.push(options) }
  assert.equal(setWindowChromeTheme(browserWindow, 'light'), 'light')
  assert.deepEqual(calls, [{ color: '#f7f8fa', symbolColor: '#1f2937', height: 32 }])
})

test('window chrome applies CSS before mounting the main-window Help surface', async () => {
  const calls = []
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async (css, options) => calls.push(['css', css, options]),
    executeJavaScript: async (script, userGesture) => {
      calls.push(['script', script, userGesture])
      return true
    },
  }
  assert.equal(await applyWindowChrome({
    webContents,
    iconDataUrl: 'data:image/png;base64,icon',
    showHelpMenu: true,
    showToolsMenu: true,
  }), true)
  assert.equal(calls[0][0], 'css')
  assert.deepEqual(calls[0][2], { cssOrigin: 'author' })
  assert.match(calls[0][1], /@layer dsh-base, dsh-skin, dsh-plugin-layout, dsh-desktop-invariants;/u)
  assert.equal(calls[1][0], 'css')
  assert.deepEqual(calls[1][2], { cssOrigin: 'user' })
  assert.match(calls[1][1], /@layer dsh-desktop-invariants.*height: var\(--dsh-desktop-content-height\) !important;/su)
  assert.equal(calls[2][0], 'script')
  assert.equal(calls[2][2], true)
  assert.match(calls[2][1], /"showHelpMenu":true/)
  assert.match(calls[2][1], /"showToolsMenu":true/)
})

test('window chrome follows page navigations and can be detached', () => {
  const listeners = new Map()
  const webContents = {
    getURL: () => 'file:///startup.html',
    on: (name, listener) => listeners.set(name, listener),
    removeListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name)
    },
  }
  const dispose = installWindowChrome({
    browserWindow: { webContents },
    iconDataUrl: 'data:image/png;base64,icon',
  })
  assert.equal(typeof listeners.get('did-finish-load'), 'function')
  dispose()
  assert.equal(listeners.has('did-finish-load'), false)
})

test('window chrome browser options accept an initial theme for light-only windows', () => {
  assert.deepEqual(windowChromeBrowserOptions('light'), {
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#f7f8fa',
      symbolColor: '#1f2937',
      height: 32,
    },
  })
  assert.throws(() => windowChromeBrowserOptions('transparent'), /window chrome theme/)
})

test('desktop runtime URLs carry the hidden-title-bar geometry contract', () => {
  const decorated = decorateDesktopRuntimeUrl(
    'http://127.0.0.1:43125/?preview=1&dsh-desktop-mode=compatibility#session',
    { platform: 'WIN32' },
  )
  const url = new URL(decorated)
  assert.equal(url.searchParams.get('preview'), '1')
  assert.equal(url.searchParams.get('dsh-desktop-mode'), 'advanced')
  assert.equal(url.searchParams.get('dsh-desktop-platform'), 'win32')
  assert.equal(url.hash, '#session')
  assert.throws(() => decorateDesktopRuntimeUrl(''), /runtime URL/)
  assert.throws(() => decorateDesktopRuntimeUrl('http://127.0.0.1:43125', { platform: '' }), /platform/)
})

test('window chrome script respects a page-declared theme hint', () => {
  const script = createWindowChromeScript({})
  assert.match(script, /dataset\.dshDesktopTheme/)
})

test('window chrome re-applies the tracked overlay theme after a restore', () => {
  const overlays = []
  const listeners = new Map()
  const browserWindow = {
    isDestroyed: () => false,
    setTitleBarOverlay: (options) => overlays.push(options),
    on: (name, listener) => listeners.set(name, listener),
    removeListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name)
    },
    webContents: {
      on: () => {},
      removeListener: () => {},
    },
  }
  assert.equal(getWindowChromeTheme(browserWindow), 'dark')
  setWindowChromeTheme(browserWindow, 'light')
  assert.equal(getWindowChromeTheme(browserWindow), 'light')
  const dispose = installWindowChrome({ browserWindow, iconDataUrl: 'data:image/png;base64,icon' })
  assert.equal(typeof listeners.get('restore'), 'function')
  overlays.length = 0
  listeners.get('restore')()
  assert.deepEqual(overlays, [{ color: '#f7f8fa', symbolColor: '#1f2937', height: 32 }])
  dispose()
  assert.equal(listeners.has('restore'), false)
})
