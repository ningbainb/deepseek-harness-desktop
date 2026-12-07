import assert from 'node:assert/strict'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { expandSidebarTools } from './sidebar-tools-fixture.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { dismissFirstRunModelChooserWhenShown, visitDockDestination } from './dock-settings-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const screenshotArgument = process.argv.find((argument) => argument.toLowerCase().endsWith('.png'))
const screenshot = screenshotArgument ? resolve(screenshotArgument) : undefined
const packagedExecutable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const runtimeReadyTimeoutMs = 120_000
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-conversation-skills-e2e-'))
const dshHome = resolve(temporary, 'dsh-home')
const agentsHome = resolve(temporary, 'agents-home')
const workspacePath = resolve(temporary, 'conversation-skills-workspace')
const skillName = 'desktop-conversation-check'
const sharedSkillName = 'desktop-conversation-secondary'
const verifyImport = process.argv.includes('--verify-local-import')
let electronApp
let page
let verified = false

async function importFixtureSkill(app, dock) {
  const source = resolve(temporary, 'fixture-skill-import')
  const name = 'desktop-verified-local-import'
  const manifest = ['---', 'name: ' + name, 'description: Imported by the local directory fixture', '---', '', '# Instructions', ''].join('\n')
  await mkdir(source)
  await writeFile(resolve(source, 'SKILL.md'), manifest)
  await writeFile(resolve(source, 'reference.md'), 'Skill import retains supporting files.\n')
  await importFromPicker(app, dock, source, 'openDirectory', '#import-skill', name)
  const installed = resolve(dshHome, 'skills', name)
  assert.equal(await readFile(resolve(installed, 'SKILL.md'), 'utf8'), manifest)
  assert.equal(await readFile(resolve(installed, 'reference.md'), 'utf8'), 'Skill import retains supporting files.\n')
  return { name, description: 'Imported by the local directory fixture' }
}

async function importFixtureDraft(app, dock) {
  const { buildSkillDraftArchive } = await import('@ningbainb/dsh-utility-kit')
  const draft = { name: 'desktop-verified-draft-import', description: 'Imported from a standard skill draft ZIP',
    body: 'Check the fixture result before accepting it.',
  }
  const archive = resolve(temporary, 'fixture-skill-draft.zip')
  await writeFile(archive, buildSkillDraftArchive(draft))
  await importFromPicker(app, dock, archive, 'openFile', '#import-skill-draft', draft.name)
  const manifest = await readFile(resolve(dshHome, 'skills', draft.name, 'SKILL.md'), 'utf8')
  assert.equal(manifest, `---\nname: '${draft.name}'\ndescription: '${draft.description}'\n---\n\n${draft.body}\n`)
  return { name: draft.name, description: draft.description }
}

async function importFromPicker(app, dock, path, property, button, name) {
  await app.evaluate(({ dialog }, { path, property }) => {
    globalThis.originalLocalSkillDialog = dialog.showOpenDialog
    dialog.showOpenDialog = async (_window, options) => {
      if (options.properties?.length !== 1 || options.properties[0] !== property) throw new Error('unexpected skill picker')
      if (property === 'openFile' && options.filters?.[0]?.extensions?.[0] !== 'zip') throw new Error('missing ZIP filter')
      return { canceled: false, filePaths: [path] }
    }
  }, { path, property })
  try {
    await dock.locator(button).click()
    await dock.getByText(name, { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.originalLocalSkillDialog })
  }
}

try {
  const skillRoot = resolve(dshHome, 'skills', skillName)
  const sharedSkillRoot = resolve(agentsHome, 'skills', sharedSkillName)
  await mkdir(skillRoot, { recursive: true })
  await mkdir(sharedSkillRoot, { recursive: true })
  await mkdir(workspacePath, { recursive: true })
  await writeFile(resolve(skillRoot, 'SKILL.md'), `---\nname: ${skillName}\ndescription: Conversation skill menu release check\n---\n\n# Instructions\n`, 'utf8')
  await writeFile(resolve(sharedSkillRoot, 'SKILL.md'), `---\nname: ${sharedSkillName}\ndescription: Isolated shared skill menu release check\n---\n\n# Instructions\n`, 'utf8')
  const userData = resolve(temporary, 'user-data')
  await mkdir(userData, { recursive: true })
  await writeFile(resolve(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }), 'utf8')
  electronApp = await electron.launch({
    executablePath: packagedExecutable || electronPath,
    args: packagedExecutable ? [] : [resolve(appDir, 'src', 'main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_USER_DATA: userData,
      DSH_HOME: dshHome,
      DSH_AGENTS_HOME: agentsHome,
    },
  })
  electronApp.process().stdout?.on('data', (chunk) => process.stdout.write(chunk))
  electronApp.process().stderr?.on('data', (chunk) => process.stderr.write(chunk))
  const fixtureLocale = process.env.DSH_DESKTOP_E2E_SKILLS_LOCALE
  if (fixtureLocale) {
    assert.ok(['zh-CN', 'en-US'].includes(fixtureLocale))
    await electronApp.context().addInitScript(locale => {
      Object.defineProperty(navigator, 'language', { configurable: true, get: () => locale })
      Object.defineProperty(navigator, 'languages', { configurable: true, get: () => [locale] })
    }, fixtureLocale)
  }
  page = await electronApp.firstWindow()
  await dismissFirstRunModelChooserWhenShown(page)
  try {
    await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: runtimeReadyTimeoutMs })
  } catch (error) {
    const runtimeLog = await readFile(resolve(temporary, 'user-data', 'logs', 'runtime.log'), 'utf8').catch(() => '')
    console.error(runtimeLog.slice(-4_000))
    throw error
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  const continueButton = page.getByRole('button', { name: /^(?:继续|Continue)$/u })
  const dismissIntro = async (timeout) => {
    await continueButton.waitFor({ state: 'visible', timeout }).catch(() => {})
    if (!await continueButton.isVisible().catch(() => false)) return
    await continueButton.click({ force: true })
    await continueButton.waitFor({ state: 'hidden', timeout: 10_000 })
  }
  await dismissIntro(5_000)
  const workspaceId = await createFixtureWorkspace(page, workspacePath)
  const newSession = page.locator('button[aria-label*="中新建会话"], button[aria-label^="New session in"]').first()
  await newSession.waitFor({ state: 'attached', timeout: 20_000 })
  await newSession.dispatchEvent('click')
  await page.locator('[data-composer-card="true"] [role="textbox"][contenteditable]:not([contenteditable="false"])').waitFor({ state: 'visible' })
  const commandButton = page.getByRole('button', { name: /^(?:指令|命令|Commands|添加文件或调用指令|Add files or invoke commands|添加文件或运行命令|Add files or run commands)$/u })
  const skillsButton = page.getByRole('button', { name: '技能库' })
  await skillsButton.waitFor({ state: 'visible' })
  const starPrompt = page.locator('#dsh-desktop-star-prompt[data-open="true"]')
  await starPrompt.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {})
  if (await starPrompt.isVisible().catch(() => false)) {
    await starPrompt.getByRole('button', { name: '先继续使用', exact: true }).click({ force: true })
    await starPrompt.waitFor({ state: 'hidden' })
  }
  // The upstream first-run dialog can mount after workspace creation on a
  // slower runner. It must be gone before validating pointer interaction.
  await dismissIntro(2_000)
  await expandSidebarTools(page)
  await commandButton.click()
  const nativeSuggestions = page.locator('[data-trigger-menu] [role="listbox"]')
  await nativeSuggestions.waitFor({ state: 'visible' })
  assert.ok(await nativeSuggestions.getByRole('option').count() >= 2, 'native commands remain available beside the skills action')
  await nativeSuggestions.getByRole('option').filter({ has: page.getByText(/^(?:技能库|Skill library)$/u) }).click()
  const plusSkills = page.getByRole('dialog', { name: '技能库' })
  await plusSkills.waitFor({ state: 'visible' })
  await plusSkills.getByText(skillName, { exact: true }).waitFor({ state: 'visible' })
  await plusSkills.getByText(sharedSkillName, { exact: true }).waitFor({ state: 'visible' })
  await nativeSuggestions.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await plusSkills.waitFor({ state: 'hidden' })
  const nativeEditor = page.locator('[data-composer-card="true"] [role="textbox"][contenteditable]:not([contenteditable="false"])')
  await nativeEditor.fill('/')
  await nativeSuggestions.waitFor({ state: 'visible' })
  const nativeSkillOptions = nativeSuggestions.locator('button[role="option"][id^="dsh-slash-option-skill-"]')
  await nativeSkillOptions.getByText(skillName, { exact: true }).waitFor({ state: 'visible' })
  await nativeSkillOptions.getByText(sharedSkillName, { exact: true }).waitFor({ state: 'visible' })
  await nativeSkillOptions.filter({ has: page.getByText(skillName, { exact: true }) }).click()
  await nativeSuggestions.waitFor({ state: 'hidden' })
  assert.ok((await nativeEditor.textContent()).startsWith(`/${skillName} `), 'native skill selection inserts the SDK slash gesture')
  await nativeEditor.fill('')
  const [commandBounds, skillsBounds] = await Promise.all([commandButton.boundingBox(), skillsButton.boundingBox()])
  assert.ok(commandBounds && skillsBounds)
  assert.ok(skillsBounds.x > commandBounds.x)
  assert.ok(Math.abs(skillsBounds.y - commandBounds.y) <= 1)
  assert.ok(Math.abs(skillsBounds.height - commandBounds.height) <= 1)

  await skillsButton.hover()
  await page.getByRole('tooltip', { name: '技能库' }).waitFor({ state: 'visible' })
  await skillsButton.click()
  assert.equal(await skillsButton.getAttribute('aria-expanded'), 'true')
  const menu = page.getByRole('dialog', { name: '技能库' })
  const listbox = page.getByRole('listbox', { name: '已安装技能' })
  await menu.waitFor({ state: 'visible' })
  await listbox.getByRole('option').first().waitFor({ state: 'visible', timeout: 20_000 })
  await listbox.getByText(skillName, { exact: true }).waitFor({ state: 'visible' })
  await listbox.getByText(sharedSkillName, { exact: true }).waitFor({ state: 'visible' })
  await page.getByText(/^(?:重新连接中|Reconnecting)(?:\.{1,3}|…)?$/u).waitFor({ state: 'hidden', timeout: 15_000 })
  const [menuBounds, openSkillsBounds] = await Promise.all([menu.boundingBox(), skillsButton.boundingBox()])
  assert.ok(menuBounds && openSkillsBounds)
  assert.ok(menuBounds.height <= 321, JSON.stringify(menuBounds))
  assert.ok(menuBounds.y + menuBounds.height <= openSkillsBounds.y)

  const firstName = (await listbox.getByRole('option').first().locator('strong').textContent())?.trim()
  assert.ok(firstName)
  const search = page.getByRole('searchbox', { name: '搜索技能' })
  await search.fill(firstName)
  assert.ok(await listbox.getByRole('option').count() >= 1)
  await page.keyboard.press('Escape')
  assert.equal(await skillsButton.getAttribute('aria-expanded'), 'false')
  await menu.waitFor({ state: 'hidden' })

  await skillsButton.click()
  await search.fill('')
  const optionCount = await listbox.getByRole('option').count()
  assert.ok(optionCount >= 1)
  const keyboardSelection = optionCount > 1 ? 1 : 0
  await page.keyboard.press('ArrowDown')
  assert.equal(await listbox.getByRole('option').nth(keyboardSelection).getAttribute('aria-selected'), 'true')
  const selectedName = (await listbox.getByRole('option').nth(keyboardSelection).locator('strong').textContent())?.trim()
  assert.ok(selectedName)
  await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  const composerInput = page.locator('[data-composer-card="true"] textarea, [data-composer-card="true"] [role="textbox"][contenteditable]:not([contenteditable="false"])')
  await composerInput.waitFor({ state: 'visible' })
  assert.match(await composerInput.textContent().catch(async () => await composerInput.inputValue()), new RegExp(`使用 ${selectedName} 技能：`, 'u'))

  await skillsButton.click()
  await page.evaluate(() => {
    globalThis.__skillNavigationEvents = []
    const identities = new WeakMap()
    let serial = 0
    const identify = node => {
      if (!node) return null
      if (!identities.has(node)) identities.set(node, ++serial)
      return { id: identities.get(node), connected: node.isConnected }
    }
    const record = (type, previous) => {
      const button = document.querySelector('#dsh-desktop-skills-button')
        ?? [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === '技能库')
      globalThis.__skillNavigationEvents.push({ type, at: performance.now(), previous,
        selected: document.querySelector('[data-row-key^="session:"][aria-selected="true"]')?.getAttribute('data-row-key'),
        composer: identify(document.querySelector('[data-composer-card="true"]')),
        editor: identify(document.querySelector('[data-composer-card="true"] [contenteditable="true"]')),
        button: identify(button), expanded: button?.getAttribute('aria-expanded'),
        hidden: document.querySelector('#dsh-desktop-skills-menu')?.hidden,
      })
      if (globalThis.__skillNavigationEvents.length > 500) globalThis.__skillNavigationEvents.shift()
    }
    for (const type of ['pointerdown', 'click']) window.addEventListener(type, event => {
      globalThis.__skillNavigationEvents.push({ type, target: event.target?.outerHTML?.slice(0, 350), x: event.clientX, y: event.clientY })
      record(type)
    }, true)
    window.addEventListener('focusin', () => record('focusin'), true)
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') record(mutation.attributeName, mutation.oldValue)
      }
      if (mutations.some(mutation => mutation.type === 'childList')) record('childList')
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeOldValue: true, attributeFilter: ['hidden', 'aria-expanded', 'aria-selected'] })
    record('start')
  })
  const sessionTimeline = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/session/create') sessionTimeline.push({ event: 'request', at: performance.now() })
  })
  page.on('response', async response => {
    if (new URL(response.url()).pathname !== '/api/session/create') return
    const body = await response.json().catch(() => undefined)
    sessionTimeline.push({ event: 'response', at: performance.now(), ok: body?.result?.ok, sessionId: body?.result?.value?.sessionId })
  })
  globalThis.skillSessionTimeline = sessionTimeline
  await page.getByRole('button', { name: /^(?:新建会话|New session)$/u }).filter({ hasText: /新会话|New Session/u }).click()
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await skillsButton.getAttribute('aria-expanded'), 'false')
  assert.ok(await page.evaluate(() => globalThis.__skillNavigationEvents.some(event => event.type === 'click' && !event.target?.includes('dsh-desktop-skills'))), 'ordinary native navigation must receive its pointer click')
  await skillsButton.click()
  await menu.waitFor({ state: 'visible' })
  await page.getByText(/^(?:探索未至之境|Into the Unknown)$/u).dispatchEvent('click')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await skillsButton.getAttribute('aria-expanded'), 'false')
  await skillsButton.click()
  await menu.waitFor({ state: 'visible' })
  const recentGrouping = await listbox.evaluate((root, recentName) => {
    const children = [...root.children]
    const recentLabel = children.findIndex((child) => child.textContent?.trim() === '最近使用')
    const allLabel = children.findIndex((child) => child.textContent?.trim() === '全部技能')
    const matchingOptions = children.filter((child) =>
      child.getAttribute('role') === 'option'
      && child.querySelector('strong')?.textContent?.trim() === recentName)
    return { recentLabel, allLabel, matchingOptions: matchingOptions.length }
  }, selectedName)
  assert.ok(recentGrouping.recentLabel >= 0, JSON.stringify(recentGrouping))
  assert.ok(recentGrouping.allLabel > recentGrouping.recentLabel, JSON.stringify(recentGrouping))
  assert.equal(recentGrouping.matchingOptions, 2, JSON.stringify(recentGrouping))
  if (screenshot) {
    await page.screenshot({ path: screenshot })
  }
  // Use the visible sidebar navigation rather than force-clicking the
  // welcome title behind the menu, which can hit a menu option instead.
  const skillManagementTrigger = page.getByRole('button', { name: /^(?:技能中心|Skill Center)$/u })
  await skillManagementTrigger.waitFor({ state: 'visible' })
  assert.equal(await skillManagementTrigger.getAttribute('data-dsh-desktop-management-entry'), 'skills')
  const dockWindowPromise = electronApp.waitForEvent('window', {
    predicate: candidate => candidate.url().includes('extensions.html'),
    timeout: 20_000,
  }).catch(() => electronApp.windows().find(candidate => candidate.url().includes('extensions.html')))
  await skillManagementTrigger.click()
  await menu.waitFor({ state: 'hidden' })
  const dockWindow = await dockWindowPromise
  assert.ok(dockWindow, 'Skill Center navigation must open Extension Dock')
  await dockWindow.locator('#skills-tab').waitFor({ state: 'visible' })
  await dockWindow.locator('#skills[role="tabpanel"]').waitFor({ state: 'visible' })
  assert.equal(await dockWindow.locator('#skills-tab').getAttribute('aria-selected'), 'true')
  if (verifyImport) {
    await visitDockDestination(dockWindow, 'skills-local-tab')
    const importedSkills = [await importFixtureSkill(electronApp, dockWindow), await importFixtureDraft(electronApp, dockWindow)]
    const installed = await waitForAsyncPageFunction(page, async names => {
      const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]')
      const sessionId = row?.getAttribute('data-row-key')?.slice('session:'.length)
      if (!sessionId) return undefined
      const response = await fetch('/api/skills/list', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request', method: 'skills/list', rpcId: crypto.randomUUID(),
          payload: { args: { request: { sessionId } } },
        }),
      })
      if (!response.ok) return undefined
      const { result } = await response.json()
      if (!result?.ok) return undefined
      const hits = names.map(name => result.value.skills.find(skill => skill.name === name))
      return hits.every(Boolean) ? hits.map(({ name, description }) => ({ name, description })) : undefined
    }, importedSkills.map(skill => skill.name), { timeout: 30_000, polling: 250 })
    assert.deepEqual(installed, importedSkills)
    console.log('Verified local directory and skill draft ZIP import and SDK discovery in the running session')
  }
  console.log(`verified conversation Skills menu at ${page.url()}`)
  verified = true
} catch (error) {
  console.error('Skills failure time', JSON.stringify({ at: performance.now(), sessionTimeline: globalThis.skillSessionTimeline }))
  const diagnostics = page ? await page.evaluate(() => ({
    url: location.href,
    buttons: [...document.querySelectorAll('button')].map((button) => ({
      label: button.getAttribute('aria-label'),
      title: button.getAttribute('title'),
      text: button.textContent?.trim().slice(0, 80),
    })).slice(0, 80),
    composers: document.querySelectorAll('[data-composer-card="true"]').length,
    composerButtons: [...document.querySelectorAll('[data-composer-card="true"] button')].map((button) => ({
      label: button.getAttribute('aria-label'),
      title: button.getAttribute('title'),
      text: button.textContent?.trim().slice(0, 80),
    })),
    composerTextareas: document.querySelectorAll('[data-composer-card="true"] textarea').length,
    composerFields: [...document.querySelectorAll('[data-composer-card="true"] [role="textbox"], [data-composer-card="true"] [contenteditable]')].map((field) => ({
      tag: field.tagName,
      role: field.getAttribute('role'),
      contenteditable: field.getAttribute('contenteditable'),
      ariaLabel: field.getAttribute('aria-label'),
      dataPlaceholder: field.getAttribute('data-placeholder'),
    })),
    skillController: Boolean(globalThis.__dshDesktopConversationSkillsV1),
    skillMenuHidden: document.querySelector('#dsh-desktop-skills-menu')?.hidden,
    skillMenuOpen: globalThis.__dshDesktopConversationSkillsV1?.open,
    navigationEvents: globalThis.__skillNavigationEvents,
    focusedElement: document.activeElement?.outerHTML?.slice(0, 500),
  })).catch(() => undefined) : undefined
  if (page) await page.screenshot({ path: screenshot ?? resolve(temporary, 'failure.png') }).catch(() => {})
  if (diagnostics) console.error(`Conversation Skills evidence: ${JSON.stringify(diagnostics)}`)
  console.error((await readFile(resolve(temporary, 'user-data', 'logs', 'desktop.log'), 'utf8').catch(() => '')).slice(-8_000))
  throw error
} finally {
  await electronApp?.close()
  if (verified) await rm(temporary, { recursive: true, force: true })
  else console.error(`Failed isolated Skills fixture retained at ${temporary}`)
}
