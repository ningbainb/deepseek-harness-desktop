import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

import {
  applyConversationSkills,
  buildSkillTrigger,
  CONVERSATION_SKILLS_CSS,
  CONVERSATION_SKILLS_SCRIPT,
  filterConversationSkills,
  groupConversationSkills,
  insertSkillTrigger,
  installConversationSkills,
  normalizeConversationSkills,
  normalizeSkillDiagnostics,
} from '../src/conversation-skills.mjs'

const { JSDOM } = createRequire(new URL('../../../packages/dsh-web-ui-settings/package.json', import.meta.url))('jsdom')

for (const label of ['指令', '命令', 'Commands', '添加文件或调用指令', 'Add files or run commands']) {
  test(`skills mount next to ${label} and rebind to the current rich editor`, async () => {
    const dom = new JSDOM('<main data-composer-card="true"><div class="toolbar"><button></button></div><div role="textbox" contenteditable="true"></div></main>', { runScripts: 'outside-only', url: 'https://dsh.internal/' })
    try {
      const document = dom.window.document
      const composer = document.querySelector('main')
      const command = composer.querySelector('button')
      command.setAttribute('aria-label', label)
      composer.getClientRects = () => [{ width: 400, height: 200 }]
      dom.window.dshDesktop = { listSkills: async () => ({ skills: [] }) }
      dom.window.eval(CONVERSATION_SKILLS_SCRIPT)
      await new Promise(resolve => setImmediate(resolve))
      let skills = composer.querySelector('button[aria-label="技能库"]')
      assert.ok(skills)
      assert.equal(skills.parentElement.previousElementSibling, command)
      assert.equal(command.getAttribute('aria-label'), label)
      skills.click()
      assert.equal(skills.getAttribute('aria-expanded'), 'true')
      const previousEditor = composer.querySelector('[role="textbox"]')
      const nextEditor = previousEditor.cloneNode()
      previousEditor.replaceWith(nextEditor)
      await new Promise(resolve => setImmediate(resolve))
      skills = composer.querySelector('button[aria-label="技能库"]')
      assert.equal(composer.querySelectorAll('button[aria-label="技能库"]').length, 1)
      assert.equal(skills.getAttribute('aria-expanded'), 'false')
      assert.equal(dom.window.__dshDesktopConversationSkillsV1.textarea, nextEditor)
      dom.window.__dshDesktopConversationSkillsV1.refresh()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(composer.querySelector('button[aria-label="技能库"]'), skills)
    } finally {
      dom.window.__dshDesktopConversationSkillsV1?.dispose()
      dom.window.close()
    }
  })
}


test('streamed replies leave the skill launcher attached without measuring the composer', async () => {
  const dom = new JSDOM('<aside data-pane="sidebar"></aside><article data-chat-flow></article><main data-composer-card="true"><button aria-label="Commands"></button><div role="textbox" contenteditable="true"></div></main>',
    { runScripts: 'outside-only', url: 'https://dsh.internal/' })
  try {
    const { document } = dom.window
    const composer = document.querySelector('main')
    let measured = 0
    composer.getClientRects = () => { measured++; return [{ width: 400, height: 200 }] }
    dom.window.dshDesktop = { listSkills: async () => ({ skills: [] }) }
    dom.window.eval(CONVERSATION_SKILLS_SCRIPT)
    await new Promise(resolve => setImmediate(resolve))
    const originalButton = composer.querySelector('button[aria-label="技能库"]')
    assert.ok(originalButton)
    const beforeStreaming = measured
    for (let index = 0; index < 8; index++) {
      const row = document.createElement('p')
      row.textContent = 'stream ' + index
      composer.querySelector('[role="textbox"]').setAttribute('aria-label', 'Streaming ' + index)
      document.querySelector('[data-chat-flow]').append(row)
      document.querySelector('[data-pane=sidebar]').append(document.createElement('span'))
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal(measured, beforeStreaming)
    assert.equal(composer.querySelector('button[aria-label="技能库"]'), originalButton)
  } finally {
    dom.window.__dshDesktopConversationSkillsV1?.dispose()
    dom.window.close()
  }
})

test('skill inventory hides shadowed entries, deduplicates names, and pins recent use', () => {
  const skills = normalizeConversationSkills([
    { name: 'playwright', description: 'Browser automation', source: 'user-agents', shadowed: false },
    { name: 'code', description: 'Coding workflow', source: 'user-agents', shadowed: false },
    { name: 'playwright', description: 'Shadow copy', source: 'project-agents', shadowed: true },
    { name: '', description: 'invalid', source: 'unknown', shadowed: false },
  ], ['code'])

  assert.deepEqual(skills.map((skill) => skill.name), ['code', 'playwright'])
  assert.equal(skills[0].recent, true)
  assert.equal(skills[1].recent, false)
  assert.deepEqual(filterConversationSkills(skills, 'browser').map((skill) => skill.name), ['playwright'])
  assert.deepEqual(filterConversationSkills(skills, 'CODE').map((skill) => skill.name), ['code'])
})

test('outside navigation closes skills even when the native document consumes pointer events and keeps its composer', async () => {
  const dom = new JSDOM('<button id="navigate">Navigate</button><main data-composer-card="true"><button aria-label="指令"></button><div role="textbox" contenteditable="true"></div></main>', { runScripts: 'outside-only', url: 'https://dsh.internal/' })
  try {
    const document = dom.window.document
    const composer = document.querySelector('main')
    composer.getClientRects = () => [{ width: 400, height: 200 }]
    const navigation = document.querySelector('#navigate')
    const blockNativeEvent = event => { if (event.target === navigation) event.stopImmediatePropagation() }
    document.addEventListener('pointerdown', blockNativeEvent, true)
    document.addEventListener('click', blockNativeEvent, true)
    dom.window.dshDesktop = { listSkills: async () => ({ skills: [] }) }
    dom.window.eval(CONVERSATION_SKILLS_SCRIPT)
    await new Promise(resolve => setImmediate(resolve))
    const skills = composer.querySelector('button[aria-label="技能库"]')
    const menu = document.querySelector('#dsh-desktop-skills-menu')
    skills.click()
    assert.equal(menu.hidden, false)
    navigation.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    assert.equal(menu.hidden, true)
    assert.equal(skills.getAttribute('aria-expanded'), 'false')
    skills.click()
    assert.equal(menu.hidden, false)
    navigation.click()
    assert.equal(menu.hidden, true, 'keyboard and programmatic navigation must also close a live menu')
    assert.equal(skills.getAttribute('aria-expanded'), 'false')
    assert.equal(dom.window.__dshDesktopConversationSkillsV1.composer, composer)
  } finally {
    dom.window.__dshDesktopConversationSkillsV1?.dispose()
    dom.window.close()
  }
})

test('recent skills stay duplicated in the complete skills group', () => {
  const skills = normalizeConversationSkills([
    { name: 'playwright', source: 'user-agents' },
    { name: 'code', source: 'user-dsh' },
  ], ['code'])
  const groups = groupConversationSkills(skills)
  assert.deepEqual(groups.map((group) => group.label), ['最近使用', '全部技能'])
  assert.deepEqual(groups[0].skills.map((skill) => skill.name), ['code'])
  assert.deepEqual(groups[1].skills.map((skill) => skill.name), ['code', 'playwright'])
})

test('skill trigger uses a stable natural-language invocation', () => {
  assert.equal(buildSkillTrigger('playwright'), '使用 playwright 技能：')
  assert.throws(() => buildSkillTrigger('  '), /skill name/u)
})

test('skill diagnostics are bounded, deduplicated, and renderer-safe', () => {
  assert.deepEqual(normalizeSkillDiagnostics([
    { error: 'missing SKILL.md' },
    { error: ' missing SKILL.md ' },
    { error: 'symbolic link ignored' },
    { path: 'private/path' },
  ]), ['missing SKILL.md', 'symbolic link ignored'])
  assert.equal(normalizeSkillDiagnostics(Array.from({ length: 30 }, (_, index) => ({ error: `error-${index}` }))).length, 20)
})

test('skill trigger inserts at the current selection and emits a native input event', () => {
  const events = []
  const textarea = {
    value: '先分析后执行',
    readOnly: false,
    disabled: false,
    selectionStart: 3,
    selectionEnd: 3,
    dispatchEvent: (event) => events.push(event.type),
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
    focus() { this.focused = true },
  }
  const result = insertSkillTrigger(textarea, 'code')
  assert.equal(result.inserted, true)
  assert.equal(textarea.value, '先分析\n使用 code 技能：\n后执行')
  assert.deepEqual(events, ['input'])
  assert.equal(textarea.focused, true)
  assert.equal(textarea.selectionStart, '先分析\n使用 code 技能：\n'.length)
})

test('skill trigger uses the native contenteditable insertion path used by DSH 4', () => {
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const selection = { rangeCount: 1, anchorNode: {}, removeAllRanges() {}, addRange() {} }
  globalThis.window = { getSelection: () => selection }
  globalThis.document = { execCommand(command, _showUi, value) {
    assert.equal(command, 'insertText')
    editor.textContent += value
    return true
  } }
  const editor = {
    isContentEditable: true,
    textContent: '已有内容',
    contains: () => true,
    focus() { this.focused = true },
  }
  try {
    assert.deepEqual(insertSkillTrigger(editor, 'code'), {
      inserted: true,
      value: '已有内容\n使用 code 技能：',
    })
    assert.equal(editor.focused, true)
  } finally {
    globalThis.window = previousWindow
    globalThis.document = previousDocument
  }
})

test('skills surface exposes accessible menu, search, keyboard, and theme rules', () => {
  assert.match(CONVERSATION_SKILLS_CSS, /max-height: 320px/u)
  assert.match(CONVERSATION_SKILLS_CSS, /overflow-y: auto/u)
  assert.match(CONVERSATION_SKILLS_CSS, /prefers-color-scheme: dark/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label.*技能库/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /role.*listbox/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /ArrowDown/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /ArrowUp/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /Escape/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /MutationObserver/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /window\.addEventListener\('click', onOutsideInteraction, true\)/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /window\.removeEventListener\('click', onOutsideInteraction, true\)/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /listSkills/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label="指令"/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label="命令"/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label="Commands"/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label="添加文件或运行命令"/u)
  assert.match(CONVERSATION_SKILLS_SCRIPT, /aria-label="Add files or run commands"/u)
  assert.doesNotMatch(CONVERSATION_SKILLS_SCRIPT, /innerHTML\s*=/u)
})

test('conversation skills injects author CSS and an idempotent page controller after navigation', async () => {
  const calls = []
  const listeners = new Map()
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async (css, options) => calls.push(['css', css, options]),
    executeJavaScript: async (script) => calls.push(['script', script]),
    on: (name, listener) => listeners.set(name, listener),
    removeListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name)
    },
  }

  assert.equal(await applyConversationSkills(webContents), true)
  assert.deepEqual(calls, [
    ['css', CONVERSATION_SKILLS_CSS, { cssOrigin: 'author' }],
    ['script', CONVERSATION_SKILLS_SCRIPT],
  ])

  const dispose = installConversationSkills({ browserWindow: { webContents } })
  assert.equal(typeof listeners.get('did-finish-load'), 'function')
  dispose()
  assert.equal(listeners.has('did-finish-load'), false)
})
