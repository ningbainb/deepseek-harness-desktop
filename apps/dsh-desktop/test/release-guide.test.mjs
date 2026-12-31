import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import {
  applyReleaseGuideSurface,
  createReleaseGuideSurfaceScript,
  getReleaseGuide,
  installReleaseGuideSurface,
  RELEASE_GUIDE_CSS,
  RELEASE_GUIDE_SURFACE_ID,
  RELEASE_GUIDE_VERSION,
  ReleaseGuideStore,
} from '../src/release-guide.mjs'
import { createApplicationMenuTemplate } from '../src/menu.mjs'
import { StarPromptStore } from '../src/star-prompt.mjs'

const require = createRequire(new URL('../../../packages/dsh-web-ui-settings/package.json', import.meta.url))
const { JSDOM } = require('jsdom')

test('the current guide explains how to find and resume work without promoting a provider', () => {
  const guide = getReleaseGuide(RELEASE_GUIDE_VERSION)
  for (const [lang, words] of [
    ['zh', ['草稿箱', '工作区', '闲置项目', '恢复上次工作', '创建分支']],
    ['en', ['Drafts', 'workspace', 'Inactive', 'Resume previous work', 'Branch from this message']],
  ]) {
    const current = guide[lang]
    assert.match(current.subtitle, /Ctrl\+K/u)
    assert.doesNotMatch(current.subtitle, /中转|bai|relay/iu)
    const entries = current.groups.flatMap(group => group.entries)
    const ids = ['search', 'desktop-drafts', 'project-activity', 'resume-work', 'branch-message']
    const added = entries.filter(entry => ids.includes(entry.id))
    assert.deepEqual(added.map(item => item.id).sort(), ids.sort())
    const text = added.map(item => item.title + ' ' + item.description).join(' ')
    for (const word of words) assert.ok(text.includes(word), word)
    assert.match(text, /30/u)
  }
})

test('both version prompts retain the latest 32 strings before deduplication and retry failed reads', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-prompt-history-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const Store of [ReleaseGuideStore, StarPromptStore]) {
    const path = join(directory, Store.name)
    const store = new Store({ path })
    const prepare = async (target) => {
      if (target instanceof StarPromptStore) {
        for (const turn of [0, 1, 2]) await target.recordSuccess('prompt-test', turn)
      }
    }
    const versions = Array.from({ length: 36 }, (_, index) => 'old-' + index)
    await writeFile(path, JSON.stringify({ shownVersions: [...versions, false, versions[35]] }))
    await prepare(store)
    assert.equal(await store.claim(RELEASE_GUIDE_VERSION), true)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      schemaVersion: 1,
      shownVersions: [...versions.slice(5), RELEASE_GUIDE_VERSION],
    })

    await rm(path)
    await mkdir(path)
    await assert.rejects(store.claim(RELEASE_GUIDE_VERSION), { code: 'EISDIR' })
    await rm(path, { recursive: true })
    await writeFile(path, '{invalid')
    if (store instanceof StarPromptStore) assert.equal(await store.claim(RELEASE_GUIDE_VERSION), false)
    await prepare(store)
    assert.equal(await store.claim(RELEASE_GUIDE_VERSION), true)
  }
})

test('release guide follows desktop package version and defines bilingual highlight cards', async () => {
  const desktopVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  assert.equal(RELEASE_GUIDE_VERSION, desktopVersion)
  const guide = getReleaseGuide(RELEASE_GUIDE_VERSION)
  assert.ok(guide, 'current desktop version must define a release guide entry')
  assert.equal(guide.zh.items.length, 4)
  assert.deepEqual(guide.en.items.map(item => item.id), guide.zh.items.map(item => item.id))
  assert.equal(getReleaseGuide('0.0.0-nonexistent'), undefined)
  assert.match(RELEASE_GUIDE_CSS, /prefers-reduced-motion: reduce/u)
})

test('ReleaseGuideStore claims only once per version, handles concurrency, and triggers again on upgrade', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-guide-'))
  const path = join(directory, 'state.json')
  try {
    const store = new ReleaseGuideStore({ path })
    assert.equal(await store.claim('0.0.0-old'), false)
    assert.deepEqual(
      await Promise.all([store.claim(RELEASE_GUIDE_VERSION), store.claim(RELEASE_GUIDE_VERSION)]),
      [true, false],
    )
    assert.equal(await store.claim(RELEASE_GUIDE_VERSION), false)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      schemaVersion: 1,
      shownVersions: [RELEASE_GUIDE_VERSION],
    })

    // Simulate profile upgraded from an earlier version.
    await writeFile(path, JSON.stringify({ schemaVersion: 1, shownVersions: ['5.3.0'] }), 'utf8')
    assert.equal(await new ReleaseGuideStore({ path }).claim(RELEASE_GUIDE_VERSION), true)
    assert.equal(await new ReleaseGuideStore({ path }).claim(RELEASE_GUIDE_VERSION), false)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).shownVersions, ['5.3.0', RELEASE_GUIDE_VERSION])

    // Simulate pre-seeded star-prompt profile without pending release-guide claim, then explicit markPending().
    const suppressedPath = join(directory, 'suppressed.json')
    const suppressedStore = new ReleaseGuideStore({ path: suppressedPath })
    assert.equal(await suppressedStore.isUnread(RELEASE_GUIDE_VERSION), true)
    assert.equal(await suppressedStore.isUnread('0.0.0-old'), false)
    assert.equal(await suppressedStore.claim(RELEASE_GUIDE_VERSION, { suppressIfUnmarked: true }), false)
    assert.equal(await suppressedStore.isUnread(RELEASE_GUIDE_VERSION), true)
    assert.equal(await suppressedStore.markPending(RELEASE_GUIDE_VERSION), true)
    assert.equal(await suppressedStore.claim(RELEASE_GUIDE_VERSION, { suppressIfUnmarked: true }), true)
    assert.equal(await suppressedStore.isUnread(RELEASE_GUIDE_VERSION), false)
    assert.equal(await suppressedStore.claim(RELEASE_GUIDE_VERSION, { suppressIfUnmarked: true }), false)
    const finalSuppressedState = JSON.parse(await readFile(suppressedPath, 'utf8'))
    assert.deepEqual(finalSuppressedState, { schemaVersion: 1, shownVersions: [RELEASE_GUIDE_VERSION] })

    // Direct markSeen() clears unread state and clears any pending version cleanly.
    const seenPath = join(directory, 'seen.json')
    const seenStore = new ReleaseGuideStore({ path: seenPath })
    assert.equal(await seenStore.isUnread(RELEASE_GUIDE_VERSION), true)
    assert.equal(await seenStore.markSeen(RELEASE_GUIDE_VERSION), true)
    assert.equal(await seenStore.isUnread(RELEASE_GUIDE_VERSION), false)
    assert.equal(await seenStore.markSeen(RELEASE_GUIDE_VERSION), false)
    assert.equal(await seenStore.markSeen('0.0.0-old'), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('release guide stores share one claim and retain the pending notice for a different release', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-guide-concurrent-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'state.json')
  const first = new ReleaseGuideStore({ path })
  const second = new ReleaseGuideStore({ path })
  assert.deepEqual(await Promise.all([first.claim(RELEASE_GUIDE_VERSION), second.claim(RELEASE_GUIDE_VERSION)]), [true, false])

  const otherVersion = RELEASE_GUIDE_VERSION === '6.0.0' ? '6.1.0' : '6.0.0'
  const otherRelease = { pendingVersion: otherVersion, progressVersion: otherVersion, completedTurns: ['a'.repeat(64)] }
  await writeFile(path, JSON.stringify({ schemaVersion: 1, shownVersions: [], ...otherRelease }))
  assert.equal(await second.markSeen(RELEASE_GUIDE_VERSION), true)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
    schemaVersion: 1, shownVersions: [RELEASE_GUIDE_VERSION], ...otherRelease,
  })
})

test('6.2.0 guide renders its four cards, triggers dock and privacy actions, and closes on Escape', async () => {
  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body></body></html>', { url: 'https://desktop.invalid' })
  const { window } = dom
  const { document } = window
  const dockCalls = []
  window.dshDesktop = {
    claimReleaseGuide: async () => true,
    openExtensionDock: async (options) => {
      dockCalls.push(options ?? null)
      return true
    },
  }
  const seenEvents = []
  window.addEventListener('dsh-release-guide-seen', (event) => seenEvents.push(event.detail))
  const version = '6.2.0'
  const script = createReleaseGuideSurfaceScript({ version, forceVisible: true, showDelayMs: 0 })
  const context = vm.createContext({
    document,
    window,
    location: window.location,
    requestAnimationFrame: (cb) => cb(),
    setTimeout: (cb) => { cb(); return 0 },
    clearTimeout: () => {},
    HTMLElement: window.HTMLElement,
  })
  assert.equal(vm.runInContext(script, context), true)

  const root = document.getElementById(RELEASE_GUIDE_SURFACE_ID)
  assert.ok(root)
  assert.equal(root.hidden, false)
  assert.equal(root.querySelectorAll('[role="dialog"][aria-modal="true"]').length, 1)
  assert.equal(root.querySelectorAll('.dsh-rg-card').length, 4)
  assert.ok(root.querySelector('.dsh-rg-badge-dot'))
  assert.ok(root.textContent.includes(`v${version}`))
  assert.equal(seenEvents.length, 1)
  assert.equal(seenEvents[0].version, version)

  const actionButtons = [...root.querySelectorAll('.dsh-rg-action')]
  assert.equal(actionButtons.length, 4)
  assert.ok(root.querySelectorAll('.dsh-rg-tag').length >= 12)
  actionButtons[0].click()
  assert.equal(root.querySelector('[role="dialog"][aria-modal="true"]'), null)
  assert.deepEqual(JSON.parse(JSON.stringify(dockCalls)), [{ setting: 'models' }])

  // Reopen & verify privacy action dispatches native settings event
  let privacyOpened = 0
  window.addEventListener('dsh-privacy-shield:open-settings', () => { privacyOpened++ })
  assert.equal(vm.runInContext(script, context), true)
  const privacyReopened = document.getElementById(RELEASE_GUIDE_SURFACE_ID)
  privacyReopened.querySelectorAll('.dsh-rg-action')[3].click()
  assert.equal(privacyOpened, 1)

  // Reopen & test Escape dismissal
  assert.equal(vm.runInContext(script, context), true)
  const reopened = document.getElementById(RELEASE_GUIDE_SURFACE_ID)
  assert.equal(reopened.hidden, false)
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(reopened.hidden, true)
  dom.window.close()
})

test('guide keeps focus through repeated opens and yields it to the destination once an action runs', (t) => {
  const dom = new JSDOM('<html lang="en"><body><button id="opener">Updates</button><button id="destination">Models</button></body></html>', {
    url: 'https://desktop.invalid', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  const pending = new Map()
  let timer = 0
  window.setTimeout = (callback, delay) => {
    pending.set(++timer, { callback, delay })
    return timer
  }
  window.clearTimeout = id => pending.delete(id)
  function advance(maxDelay = Infinity) {
    for (const [id, { callback, delay }] of [...pending]) {
      if (delay > maxDelay) continue
      pending.delete(id)
      callback()
    }
  }
  const key = (key, shiftKey = false) => {
    const event = new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
    document.activeElement.dispatchEvent(event)
    return event.defaultPrevented
  }
  const opener = document.querySelector('#opener')
  const destination = document.querySelector('#destination')
  window.dshDesktop = { openExtensionDock: async () => destination.focus() }
  const script = createReleaseGuideSurfaceScript({ forceVisible: true, showDelayMs: 0 })
  const open = () => { window.eval(script); advance(0); return document.getElementById(RELEASE_GUIDE_SURFACE_ID) }

  opener.focus()
  const root = open()
  const panel = root.querySelector('[role="dialog"]')
  assert.equal(document.activeElement, panel)
  assert.equal(document.getElementById(panel.getAttribute('aria-describedby')).textContent, getReleaseGuide(RELEASE_GUIDE_VERSION).en.subtitle)
  const cards = [...panel.querySelectorAll('article')]
  const items = getReleaseGuide(RELEASE_GUIDE_VERSION).en.items
  assert.deepEqual(cards.map(card => card.querySelector('h3').textContent), items.map(item => item.title))
  for (const article of cards) {
    assert.equal(article.querySelector('h3'), document.getElementById(article.getAttribute('aria-labelledby')))
  }
  assert.equal(open(), root, 'opening a visible guide retains the original opener')
  assert.equal(key('Tab', true), true)
  assert.equal(document.activeElement, root.querySelector('.dsh-rg-primary'))
  assert.equal(key('Tab'), true)
  assert.equal(document.activeElement, root.querySelector('.dsh-rg-close'))
  assert.equal(key('Escape'), true)
  assert.equal(document.activeElement, opener)
  assert.equal(key('Tab'), false, 'keyboard navigation resumes during the closing transition')

  const reopened = open()
  const button = reopened.querySelector('.dsh-rg-action')
  assert.equal(button.textContent, getReleaseGuide(RELEASE_GUIDE_VERSION).en.items[0].actionLabel)
  assert.ok(button.querySelector('svg[aria-hidden="true"]'))
  button.click()
  assert.equal(document.activeElement, destination)
  advance()
  assert.equal(document.activeElement, destination, 'closing animation must not steal focus back')
  assert.equal(reopened.hidden, true)
  assert.equal(document.querySelectorAll('#' + RELEASE_GUIDE_SURFACE_ID).length, 1)
})

test('applyReleaseGuideSurface and installReleaseGuideSurface inject CSS and execute script safely', async () => {
  const inserted = []
  const executed = []
  const listeners = new Map()
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async (css) => inserted.push(css),
    executeJavaScript: async (code) => { executed.push(code); return true },
    on: (ev, fn) => listeners.set(ev, fn),
    removeListener: (ev, fn) => { if (listeners.get(ev) === fn) listeners.delete(ev) },
  }
  const dispose = installReleaseGuideSurface({ browserWindow: { webContents }, forceVisible: true })
  assert.ok(listeners.has('did-finish-load'))
  assert.equal(await applyReleaseGuideSurface({ webContents, forceVisible: true }), true)
  assert.equal(inserted.length, 1)
  assert.equal(executed.length, 1)
  dispose()
  assert.equal(listeners.size, 0)
})

for (const lang of ['zh', 'en']) {
  test(`6.0 guide opens all updates, jumps by topic and restores keyboard focus in ${lang}`, t => {
    const dom = new JSDOM(`<html lang="${lang}"><body><button id="opener">Guide</button></body></html>`, {
      url: 'https://desktop.invalid', runScripts: 'outside-only',
    })
    t.after(() => dom.window.close())
    const { window } = dom
    const { document } = window
    window.setTimeout = fn => { fn(); return 0 }
    const opener = document.querySelector('#opener')
    opener.focus()
    const open = version => window.eval(createReleaseGuideSurfaceScript({ version, forceVisible: true, showDelayMs: 0 }))
    const key = (key, shiftKey = false) => document.activeElement.dispatchEvent(
      new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
    )
    open('6.0.0')
    const root = document.getElementById(RELEASE_GUIDE_SURFACE_ID)
    const toggle = root.querySelector('.dsh-rg-all-toggle')
    assert.ok(toggle, 'all updates must be reachable from the four highlights')
    const groups = getReleaseGuide('6.0.0')[lang].groups
    const entries = groups.flatMap(group => group.entries)
    assert.equal(toggle.textContent, lang === 'zh' ? `全部更新（${entries.length}）` : `All updates (${entries.length})`)
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    toggle.click()
    assert.equal(toggle.textContent, lang === 'zh' ? '返回亮点' : 'Back to highlights')
    assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    const changes = document.getElementById(toggle.getAttribute('aria-controls'))
    assert.ok(changes.classList.contains('dsh-rg-changes'))
    assert.equal(changes.hidden, false)
    assert.equal(root.querySelector('.dsh-rg-grid').hidden, true)
    const jump = root.querySelector('select.dsh-rg-jump')
    assert.equal(document.activeElement, jump)
    assert.equal(jump.getAttribute('aria-label'), lang === 'zh' ? '跳转到主题' : 'Jump to topic')
    assert.deepEqual([...jump.options].map(option => [option.value, option.textContent]), groups.map(g => [g.id, g.title]))
    const sections = [...changes.querySelectorAll('section[data-topic]')]
    assert.deepEqual(sections.map(section => section.dataset.topic), groups.map(g => g.id))
    sections.forEach((section, index) => {
      assert.equal(section.querySelector(':scope > h3').textContent, groups[index].title)
      const rows = [...section.querySelectorAll(':scope > ul > li')]
      assert.equal(rows.length, groups[index].entries.length)
      for (const [i, row] of rows.entries()) {
        const item = groups[index].entries[i]
        assert.ok(row.textContent.includes(item.title) && row.textContent.includes(item.description))
      }
    })
    const last = sections.at(-1)
    let scrolled = false
    last.scrollIntoView = () => { scrolled = true }
    jump.value = last.dataset.topic
    jump.dispatchEvent(new window.Event('change', { bubbles: true }))
    assert.ok(scrolled)
    assert.equal(document.activeElement, jump)
    key('Tab')
    assert.equal(document.activeElement, changes, 'the scroll region is keyboard reachable')
    key('Tab', true)
    assert.equal(document.activeElement, jump)
    key('Tab', true)
    assert.equal(document.activeElement, toggle)
    toggle.click()
    assert.equal(changes.hidden, true)
    assert.equal(document.activeElement, toggle)
    key('Tab')
    assert.equal(document.activeElement, root.querySelector('.dsh-rg-action'))
    toggle.click()
    key('Escape')
    assert.equal(document.activeElement, opener)
    open('5.7.0')
    assert.equal(document.querySelector('.dsh-rg-all-toggle'), null)
    assert.equal(document.querySelectorAll('.dsh-rg-card').length, 4)
  })
}

test('Help menu exposes What’s New entry when openReleaseGuide is wired', () => {
  const calls = []
  const template = createApplicationMenuTemplate({
    app: { getVersion: () => RELEASE_GUIDE_VERSION },
    shell: { openExternal: () => {} },
    controller: { restart: () => {} },
    openCommunity: () => {},
    openFeedback: () => {},
    openExtensions: () => {},
    openLogs: () => {},
    openReleaseGuide: () => calls.push('opened'),
    checkForUpdates: () => {},
  })
  const help = template.find((entry) => entry.label === '帮助')
  const whatsNew = help.submenu.find((entry) => entry.label === '本版本新功能')
  assert.ok(whatsNew)
  whatsNew.click()
  assert.deepEqual(calls, ['opened'])
})

test('cumulative feature catalog preserves all core desktop pillars for ongoing upgrades', () => {
  const guide = getReleaseGuide(RELEASE_GUIDE_VERSION)
  assert.ok(guide)
  const topicIds = guide.zh.groups.map(group => group.id)
  assert.deepEqual(topicIds, ['desktop-9-1-0', 'desktop-9-0-0', 'desktop-8-0-0', 'desktop-7-0-0', 'desktop-6-2-3', 'desktop-6-2-2', 'desktop-6-2-1', 'desktop-6-2', 'workbench', 'devices', 'knowledge', 'nbfast', 'ningbaiuse', 'privacy', 'desktop', 'local-workflows'])
  assert.deepEqual(guide.zh.groups[0].entries.map(entry => entry.id), guide.zh.items.map(item => item.id))
  const entryIds = new Set(guide.zh.groups.flatMap(group => group.entries.map(entry => entry.id)))
  for (const required of ['agents', 'relay', 'sidebar-pro-ui', 'activity', 'mobile', 'search', 'checkpoint', 'private-apps', 'find-follow', 'browser', 'audit', 'screenshot', 'skins-and-terminal', 'ssh-trust', 'council', 'organizer-undo', 'encrypted-backup']) {
    assert.ok(entryIds.has(required), `cumulative catalog must preserve ${required}`)
  }
  assert.equal(guide.zh.groups.flatMap(g => g.entries).length, guide.en.groups.flatMap(g => g.entries).length)
})
