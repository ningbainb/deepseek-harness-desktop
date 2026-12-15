export function buildSkillTrigger(name) {
  const normalized = typeof name === 'string' ? name.trim() : ''
  if (normalized === '') throw new TypeError('skill name is required')
  return `使用 ${normalized} 技能：`
}

export function normalizeConversationSkills(value, recentNames = []) {
  if (!Array.isArray(value)) return []
  const recentOrder = new Map(recentNames.map((name, index) => [String(name).toLocaleLowerCase(), index]))
  const winners = new Map()
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object' || candidate.shadowed === true) continue
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    if (name === '') continue
    const key = name.toLocaleLowerCase()
    if (winners.has(key)) continue
    winners.set(key, {
      name,
      description: typeof candidate.description === 'string' ? candidate.description.trim() : '',
      source: typeof candidate.source === 'string' ? candidate.source : '',
      recent: recentOrder.has(key),
    })
  }
  return [...winners.values()].toSorted((left, right) => {
    const leftRecent = recentOrder.get(left.name.toLocaleLowerCase())
    const rightRecent = recentOrder.get(right.name.toLocaleLowerCase())
    if (leftRecent !== undefined || rightRecent !== undefined) {
      if (leftRecent === undefined) return 1
      if (rightRecent === undefined) return -1
      return leftRecent - rightRecent
    }
    return left.name.localeCompare(right.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
  })
}

export function filterConversationSkills(skills, query) {
  const needle = String(query ?? '').trim().toLocaleLowerCase()
  if (needle === '') return skills
  return skills.filter((skill) => `${skill.name}\n${skill.description}\n${skill.source}`.toLocaleLowerCase().includes(needle))
}

export function groupConversationSkills(skills) {
  const recent = skills.filter((skill) => skill.recent)
  if (recent.length === 0) return [{ label: '技能', skills }]
  return [
    { label: '最近使用', skills: recent },
    { label: '全部技能', skills },
  ]
}

export function normalizeSkillDiagnostics(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => typeof item?.error === 'string' ? item.error.trim() : '')
    .filter((message, index, messages) => message !== '' && messages.indexOf(message) === index)
    .slice(0, 20)
}

function setNativeInputValue(element, value) {
  const prototype = Object.getPrototypeOf(element)
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter) setter.call(element, value)
  else element.value = value
}

export function insertSkillTrigger(textarea, name) {
  if (!textarea || textarea.readOnly || textarea.disabled) return { inserted: false }
  const trigger = buildSkillTrigger(name)
  if (textarea.isContentEditable) {
    textarea.focus?.()
    const selection = window.getSelection?.()
    if (!selection || selection.rangeCount === 0 || !textarea.contains(selection.anchorNode)) {
      const range = document.createRange()
      range.selectNodeContents(textarea)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    const current = String(textarea.textContent ?? '')
    const insertion = `${current !== '' && !/\s$/u.test(current) ? '\n' : ''}${trigger}`
    const inserted = document.execCommand?.('insertText', false, insertion) === true
    return { inserted, value: String(textarea.textContent ?? '') }
  }
  const value = String(textarea.value ?? '')
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start
  const before = value.slice(0, start)
  const after = value.slice(end)
  const prefix = before !== '' && !/\s$/u.test(before) ? '\n' : ''
  const suffix = after !== '' && !/^\s/u.test(after) ? '\n' : ''
  const insertion = `${prefix}${trigger}${suffix}`
  const next = `${before}${insertion}${after}`
  const caret = before.length + insertion.length
  setNativeInputValue(textarea, next)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  textarea.setSelectionRange?.(caret, caret)
  textarea.focus?.()
  return { inserted: true, value: next, caret }
}

function installConversationSkillsPage() {
  const globalKey = '__dshDesktopConversationSkillsV1'
  const existing = window[globalKey]
  if (existing?.refresh) {
    existing.refresh()
    return true
  }

  const state = {
    composer: null,
    textarea: null,
    commandButton: null,
    anchor: null,
    button: null,
    menu: null,
    search: null,
    list: null,
    status: null,
    skills: [],
    diagnostics: [],
    filtered: [],
    activeIndex: -1,
    loadedAt: 0,
    open: false,
    scheduled: false,
  }

  function recentNames() {
    try {
      const parsed = JSON.parse(localStorage.getItem('dsh-desktop:recent-skills') ?? '[]')
      return Array.isArray(parsed) ? parsed.filter((name) => typeof name === 'string').slice(0, 5) : []
    } catch {
      return []
    }
  }

  function remember(name) {
    const next = [name, ...recentNames().filter((item) => item !== name)].slice(0, 5)
    try { localStorage.setItem('dsh-desktop:recent-skills', JSON.stringify(next)) } catch { /* storage can be disabled */ }
    state.skills = normalizeConversationSkills(state.skills, next)
  }

  function showToast(message) {
    document.querySelector('#dsh-desktop-skills-toast')?.remove()
    const toast = document.createElement('div')
    toast.id = 'dsh-desktop-skills-toast'
    toast.setAttribute('role', 'status')
    toast.textContent = message
    document.body.append(toast)
    window.setTimeout(() => toast.remove(), 2600)
  }

  function recordSkillFeature(outcome, detail) {
    try {
      const pending = window.dshDesktop?.recordFeatureEvent?.({ feature: 'skill', outcome, detail })
      if (typeof pending?.catch === 'function') void pending.catch(() => {})
    } catch { /* anonymous product metrics must never interrupt the composer */ }
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!state.menu) return
    state.open = false
    state.menu.hidden = true
    state.button?.setAttribute('aria-expanded', 'false')
    state.button?.removeAttribute('data-active')
    if (restoreFocus) state.button?.focus()
  }

  function positionMenu() {
    if (!state.open || !state.button || !state.menu) return
    const buttonBounds = state.button.getBoundingClientRect()
    const width = Math.min(360, Math.max(280, window.innerWidth - 24))
    state.menu.style.setProperty('width', `${width}px`, 'important')
    state.menu.style.setProperty('left', `${Math.min(Math.max(12, buttonBounds.left), window.innerWidth - width - 12)}px`, 'important')
    state.menu.style.visibility = 'hidden'
    state.menu.hidden = false
    const menuHeight = state.menu.getBoundingClientRect().height
    const above = buttonBounds.top - menuHeight - 8
    state.menu.style.setProperty('top', `${above >= 12 ? above : Math.min(window.innerHeight - menuHeight - 12, buttonBounds.bottom + 8)}px`, 'important')
    state.menu.style.visibility = ''
  }

  function setActive(index, focus = false) {
    const options = [...state.list.querySelectorAll('[role="option"]')]
    if (options.length === 0) {
      state.activeIndex = -1
      return
    }
    state.activeIndex = (index + options.length) % options.length
    for (const [optionIndex, option] of options.entries()) {
      const active = optionIndex === state.activeIndex
      option.setAttribute('aria-selected', String(active))
      option.toggleAttribute('data-active', active)
      option.tabIndex = active ? 0 : -1
    }
    const active = options[state.activeIndex]
    active.scrollIntoView({ block: 'nearest' })
    if (focus) active.focus()
  }

  function sourceLabel(source) {
    if (source === 'project-dsh' || source === 'project-agents') return '项目'
    if (source === 'user-dsh' || source === 'user-agents') return '用户'
    if (source === 'custom') return '自定义'
    return '技能'
  }

  function selectSkill(skill) {
    remember(skill.name)
    const result = insertSkillTrigger(state.textarea, skill.name)
    recordSkillFeature(result.inserted ? 'succeeded' : 'failed', 'conversation-insert')
    closeMenu()
    if (!result.inserted) showToast('请先选择工作区，再使用技能')
  }

  function groupLabel(text) {
    const label = document.createElement('div')
    label.className = 'dsh-desktop-skills-group'
    label.textContent = text
    return label
  }

  function render() {
    if (!state.list) return
    state.list.replaceChildren()
    state.filtered = filterConversationSkills(state.skills, state.search?.value)
    if (state.filtered.length === 0) {
      state.status.hidden = false
      state.status.textContent = state.skills.length === 0 && state.diagnostics.length > 0
        ? `有 ${state.diagnostics.length} 个技能未载入：${state.diagnostics[0]}`
        : state.skills.length === 0 ? '尚未发现已安装技能' : '没有匹配的技能'
      state.activeIndex = -1
      positionMenu()
      return
    }
    state.status.hidden = state.diagnostics.length === 0
    if (state.diagnostics.length > 0) {
      state.status.textContent = `有 ${state.diagnostics.length} 个技能未载入：${state.diagnostics[0]}`
    }
    let optionIndex = 0
    for (const group of groupConversationSkills(state.filtered)) {
      state.list.append(groupLabel(group.label))
      for (const skill of group.skills) {
        const currentIndex = optionIndex++
        const option = document.createElement('button')
        option.type = 'button'
        option.className = 'dsh-desktop-skills-option'
        option.id = `dsh-desktop-skill-option-${currentIndex}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', 'false')
        option.tabIndex = -1
        const copy = document.createElement('span')
        copy.className = 'dsh-desktop-skills-copy'
        const name = document.createElement('strong')
        name.textContent = skill.name
        copy.append(name)
        if (skill.description) {
          const description = document.createElement('small')
          description.textContent = skill.description
          copy.append(description)
        }
        const source = document.createElement('span')
        source.className = 'dsh-desktop-skills-source'
        source.textContent = sourceLabel(skill.source)
        option.append(copy, source)
        option.addEventListener('pointermove', () => setActive(currentIndex))
        option.addEventListener('click', () => selectSkill(skill))
        state.list.append(option)
      }
    }
    setActive(0)
    positionMenu()
  }

  async function loadSkills({ force = false } = {}) {
    if (!force && state.skills.length > 0 && Date.now() - state.loadedAt < 30_000) {
      render()
      return
    }
    state.status.hidden = false
    state.status.textContent = '正在读取技能库…'
    state.list.replaceChildren()
    try {
      if (typeof window.dshDesktop?.listSkills !== 'function') throw new Error('desktop skill inventory is unavailable')
      const inventory = await window.dshDesktop.listSkills()
      state.skills = normalizeConversationSkills(inventory?.skills, recentNames())
      state.diagnostics = normalizeSkillDiagnostics(inventory?.diagnostics)
      state.loadedAt = Date.now()
      render()
    } catch (error) {
      state.status.hidden = false
      state.status.replaceChildren()
      const message = document.createElement('span')
      message.textContent = '技能库读取失败'
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.textContent = '重试'
      retry.addEventListener('click', () => { void loadSkills({ force: true }) })
      state.status.append(message, retry)
      positionMenu()
      console.warn('[desktop-skills] failed to load skills:', error)
    }
  }

  function openMenu() {
    if (!state.menu || !state.button) return
    recordSkillFeature('opened', 'conversation-menu')
    state.open = true
    state.menu.hidden = false
    state.button.setAttribute('aria-expanded', 'true')
    state.button.setAttribute('data-active', '')
    state.search.value = ''
    positionMenu()
    void loadSkills().then(() => {
      if (!state.open) return
      state.search.focus()
      positionMenu()
    })
  }

  function toggleMenu() {
    if (state.open) closeMenu({ restoreFocus: true })
    else openMenu()
  }

  function createMenu() {
    const menu = document.createElement('section')
    menu.id = 'dsh-desktop-skills-menu'
    menu.hidden = true
    menu.setAttribute('role', 'dialog')
    menu.setAttribute('aria-label', '技能库')
    const header = document.createElement('div')
    header.className = 'dsh-desktop-skills-search-wrap'
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'dsh-desktop-skills-search'
    search.placeholder = '搜索技能'
    search.setAttribute('aria-label', '搜索技能')
    search.autocomplete = 'off'
    const count = document.createElement('span')
    count.className = 'dsh-desktop-skills-count'
    count.textContent = 'Skills'
    header.append(search, count)
    const list = document.createElement('div')
    list.className = 'dsh-desktop-skills-list'
    list.id = 'dsh-desktop-skills-listbox'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', '已安装技能')
    const status = document.createElement('div')
    status.className = 'dsh-desktop-skills-status'
    status.setAttribute('role', 'status')
    menu.append(header, list, status)
    search.addEventListener('input', render)
    document.body.append(menu)
    state.menu = menu
    state.search = search
    state.list = list
    state.status = status
  }

  function createButton(commandButton) {
    const anchor = document.createElement('span')
    anchor.className = 'dsh-desktop-skills-anchor'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `${commandButton.className} dsh-desktop-skills-button`
    button.setAttribute('aria-label', '技能库')
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-controls', 'dsh-desktop-skills-menu')
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('width', '14')
    icon.setAttribute('height', '14')
    icon.setAttribute('viewBox', '0 0 16 16')
    icon.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M8 1.4 9.55 5.05 13.2 6.6 9.55 8.15 8 11.8 6.45 8.15 2.8 6.6 6.45 5.05 8 1.4Zm4.3 8.2.75 1.75 1.75.75-1.75.75-.75 1.75-.75-1.75-1.75-.75 1.75-.75.75-1.75Z')
    path.setAttribute('fill', 'currentColor')
    icon.append(path)
    const tooltip = document.createElement('span')
    tooltip.className = 'dsh-desktop-skills-tooltip'
    tooltip.setAttribute('role', 'tooltip')
    tooltip.textContent = '技能库'
    button.append(icon)
    anchor.append(button, tooltip)
    commandButton.after(anchor)
    button.addEventListener('pointerdown', (event) => event.stopPropagation())
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      toggleMenu()
    })
    state.anchor = anchor
    state.button = button
  }

  const composerSelector = '[data-composer-card="true"]'
  const commandSelector = [
    'button[aria-label="指令"]',
    'button[aria-label="命令"]',
    'button[aria-label="Commands"]',
    'button[aria-label="添加文件或调用指令"]',
    'button[aria-label="Add files or invoke commands"]',
    'button[aria-label="添加文件或运行命令"]',
    'button[aria-label="Add files or run commands"]',
  ].join(',')
  const editorSelector = 'textarea, [role="textbox"][contenteditable]:not([contenteditable="false"])'

  function visibleComposer() {
    const composers = [...document.querySelectorAll(composerSelector)]
    // Streaming toggles aria-label and contenteditable on the same toolbar.
    // With no competing composer and no replacement controls, even a hidden
    // card keeps its existing anchor. Don't force a layout to rediscover it.
    if (composers.length === 1 && state.composer === composers[0] && state.anchor?.isConnected
      && state.commandButton === state.composer.querySelector(commandSelector)
      && state.textarea === state.composer.querySelector(editorSelector)) return state.composer
    return composers.findLast((element) => element.getClientRects().length > 0) ?? null
  }

  function mount() {
    state.scheduled = false
    const composer = visibleComposer()
    const commandButton = composer?.querySelector(commandSelector)
    const textarea = composer?.querySelector(editorSelector)
    if (!composer || !commandButton || !textarea) {
      if (state.composer && !state.composer.isConnected) closeMenu()
      return false
    }
    if (state.composer === composer && state.commandButton === commandButton && state.textarea === textarea && state.anchor?.isConnected) return true
    closeMenu()
    state.anchor?.remove()
    state.composer = composer
    state.commandButton = commandButton
    state.textarea = textarea
    createButton(commandButton)
    return true
  }

  function scheduleMount() {
    if (state.scheduled) return
    state.scheduled = true
    queueMicrotask(mount)
  }

  createMenu()
  mount()
  const hasMatch = (node, selector) => node.matches?.(selector) || node.querySelector?.(selector)
  const controlsSelector = [composerSelector, commandSelector, editorSelector].join(',')
  const observer = new MutationObserver(records => {
    const affected = records.some(record => {
      const composer = record.target.closest?.(composerSelector)
      if (record.type === 'attributes') {
        if (record.attributeName === 'data-composer-card') return true
        if (record.attributeName === 'hidden' || record.attributeName === 'aria-hidden') {
          return composer || hasMatch(record.target, composerSelector)
        }
        return composer && (record.target === state.commandButton || record.target === state.textarea
          || hasMatch(record.target, controlsSelector))
      }
      if (composer === state.composer && state.anchor && !state.anchor.isConnected) return true
      const selector = composer ? controlsSelector : composerSelector
      return [...record.addedNodes, ...record.removedNodes].some(node => hasMatch(node, selector))
    })
    if (affected) scheduleMount()
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-composer-card', 'aria-label', 'contenteditable', 'hidden', 'aria-hidden'] })
  const onOutsideInteraction = (event) => {
    if (!state.open) return
    if (state.menu.contains(event.target) || state.button.contains(event.target)) return
    closeMenu()
  }
  const onKeyDown = (event) => {
    if (!state.open) return
    if (['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) event.stopImmediatePropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMenu({ restoreFocus: true })
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive(state.activeIndex + 1, true)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(state.activeIndex - 1, true)
    } else if (event.key === 'Enter' && state.activeIndex >= 0) {
      event.preventDefault()
      const option = state.list.querySelectorAll('[role="option"]')[state.activeIndex]
      option?.click()
    }
  }
  const onFocusIn = (event) => {
    if (!state.open) return
    if (state.menu.contains(event.target) || state.button.contains(event.target) || state.composer.contains(event.target)) return
    closeMenu()
  }
  const onResize = () => positionMenu()
  window.addEventListener('pointerdown', onOutsideInteraction, true)
  window.addEventListener('click', onOutsideInteraction, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('focusin', onFocusIn, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('scroll', onResize, true)
  state.refresh = scheduleMount
  state.dispose = () => {
    observer.disconnect()
    window.removeEventListener('pointerdown', onOutsideInteraction, true)
    window.removeEventListener('click', onOutsideInteraction, true)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('focusin', onFocusIn, true)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('scroll', onResize, true)
    state.anchor?.remove()
    state.menu?.remove()
    delete window[globalKey]
  }
  window[globalKey] = state
  return true
}

export const CONVERSATION_SKILLS_CSS = `
.dsh-desktop-skills-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.dsh-desktop-skills-button {
  transition: background-color 120ms ease, color 120ms ease, transform 80ms ease;
}

.dsh-desktop-skills-button:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
  transform: scale(0.95);
}

.dsh-desktop-skills-button[data-active] {
  color: var(--dsw-alias-label-primary) !important;
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover-solid)) !important;
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
}

.dsh-desktop-skills-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8)) !important;
  outline-offset: 2px;
}

.dsh-desktop-skills-tooltip {
  position: absolute;
  z-index: 2147483647;
  bottom: calc(100% + 7px);
  left: 50%;
  width: max-content;
  padding: 3px 7px;
  border-radius: var(--dsw-radius-sm, 8px);
  color: var(--dsw-alias-tooltip-label, #ffffff);
  background: var(--dsw-alias-tooltip-bg, rgba(15, 17, 21, 0.92));
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, 2px);
  transition: opacity 120ms ease, transform 120ms ease;
}

.dsh-desktop-skills-anchor:hover .dsh-desktop-skills-tooltip,
.dsh-desktop-skills-button:focus-visible + .dsh-desktop-skills-tooltip {
  opacity: 1;
  transform: translate(-50%, 0);
}

.dsh-desktop-skills-button[aria-expanded="true"] + .dsh-desktop-skills-tooltip {
  opacity: 0 !important;
}

#dsh-desktop-skills-menu {
  position: fixed;
  z-index: 2147483600;
  right: auto !important;
  bottom: auto !important;
  box-sizing: border-box;
  height: auto !important;
  min-height: 0 !important;
  max-height: 320px !important;
  padding: 0 !important;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
  border-radius: var(--dsw-radius-md, 12px);
  color: var(--dsw-alias-label-primary, #0f1115);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  box-shadow: var(--dsw-shadow-lv3, 0 12px 32px rgba(0, 0, 0, 0.16));
  color-scheme: light dark;
  font: 13px/1.45 var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
}

#dsh-desktop-skills-menu[hidden] { display: none !important; }

.dsh-desktop-skills-search-wrap {
  position: sticky;
  z-index: 2;
  top: 0;
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.12));
  background: inherit;
}

.dsh-desktop-skills-search {
  box-sizing: border-box;
  min-width: 0;
  height: 32px;
  flex: 1;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
  border-radius: var(--dsw-radius-sm, 8px);
  outline: none;
  color: inherit;
  background: var(--dsw-alias-bg-layer-2, transparent);
  font: inherit;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.dsh-desktop-skills-search:focus {
  border-color: var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8)) 18%, transparent);
}

.dsh-desktop-skills-count {
  flex: none;
  color: var(--dsw-alias-label-caption, #6b7280);
  font-size: 11px;
  font-weight: 500;
}

.dsh-desktop-skills-list {
  max-height: 260px;
  padding: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-color: var(--dsw-alias-scrollbar-bg-l2, rgba(128, 128, 128, 0.28)) transparent;
  scrollbar-width: thin;
}

.dsh-desktop-skills-group {
  padding: 6px 8px 4px;
  color: var(--dsw-alias-label-tertiary, #81858c);
  font-size: 11px;
  font-weight: 500;
}

.dsh-desktop-skills-option {
  display: flex;
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  outline: none;
  color: inherit;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 100ms ease;
}

.dsh-desktop-skills-option:hover,
.dsh-desktop-skills-option[data-active] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}

.dsh-desktop-skills-option:focus-visible {
  box-shadow: inset 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d78e8));
}

.dsh-desktop-skills-copy {
  display: grid;
  min-width: 0;
  gap: 1px;
}

.dsh-desktop-skills-copy strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-desktop-skills-copy small {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-desktop-skills-source {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16));
  border-radius: 999px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  font-size: 10px;
  line-height: 16px;
}

.dsh-desktop-skills-status {
  display: flex;
  min-height: 70px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  text-align: center;
}

.dsh-desktop-skills-status[hidden] { display: none; }
.dsh-desktop-skills-status button {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  border-radius: var(--dsw-radius-sm, 8px);
  color: inherit;
  background: transparent;
  cursor: pointer;
}

#dsh-desktop-skills-toast {
  position: fixed;
  z-index: 2147483647;
  right: 24px;
  bottom: 24px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  border-radius: 10px;
  color: var(--dsw-alias-label-primary, #0f1115);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  box-shadow: var(--dsw-shadow-lv3, 0 10px 28px rgba(0, 0, 0, 0.14));
  font: 12px/1.4 var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif);
}

@media (prefers-color-scheme: dark) {
  #dsh-desktop-skills-menu {
    color: var(--dsw-alias-label-primary, #f3f4f6);
    background: var(--dsw-alias-bg-layer-1, #17191d);
    box-shadow: var(--dsw-shadow-lv3, 0 0 1px rgba(255, 255, 255, 0.12), 0 16px 36px rgba(0, 0, 0, 0.4));
  }
}

@media (prefers-reduced-motion: reduce) {
  .dsh-desktop-skills-button,
  .dsh-desktop-skills-tooltip { transition: none; }
  .dsh-desktop-skills-button:active:not(:disabled) { transform: none; }
}
`

export const CONVERSATION_SKILLS_SCRIPT = `(() => {
${buildSkillTrigger.toString()}
${normalizeConversationSkills.toString()}
${filterConversationSkills.toString()}
${groupConversationSkills.toString()}
${normalizeSkillDiagnostics.toString()}
${setNativeInputValue.toString()}
${insertSkillTrigger.toString()}
return (${installConversationSkillsPage.toString()})()
})()
//# sourceURL=dsh-desktop/conversation-skills.js`

export async function applyConversationSkills(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return false
  await webContents.insertCSS(CONVERSATION_SKILLS_CSS, { cssOrigin: 'author' })
  await webContents.executeJavaScript(CONVERSATION_SKILLS_SCRIPT)
  return true
}

export function installConversationSkills({ browserWindow, onError = () => {} }) {
  const { webContents } = browserWindow
  const apply = () => {
    void applyConversationSkills(webContents).catch(onError)
  }
  webContents.on('did-finish-load', apply)
  return () => webContents.removeListener('did-finish-load', apply)
}
