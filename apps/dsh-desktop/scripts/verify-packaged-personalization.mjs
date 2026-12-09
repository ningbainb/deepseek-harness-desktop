import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { _electron as electron } from 'playwright'
import electronPath from 'electron'

import { dismissKnownStartupNotices } from './dismiss-onboarding-fixture.mjs'
import { openDockSetting, useChineseFixtureLocale } from './dock-settings-fixture.mjs'

import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { createSettingsRpcRequest, settingsNamespace } from './verify-runtime-settings-reload.mjs'

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const sourceMode = process.env.DSH_DESKTOP_E2E_SOURCE === '1'
const verifyMemoryExpiry = process.argv.includes('--verify-memory-expiry')
const verifyGrowthShortcut = process.argv.includes('--verify-growth-shortcut')
const expiryFixture = { future: '2099-06-15T16:24', past: '2001-06-15T16:24' }
const appPath = sourceMode ? electronPath : resolve(process.env.DSH_DESKTOP_E2E_EXECUTABLE
  ?? join(appDir, 'dist', 'win-unpacked', 'DeepSeek Harness Desktop.exe'))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-packaged-personalization-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const documentsDirectory = join(temporary, 'documents')
let app

async function launch() {
  await seedPrimaryRuntimePermissionForTest({ userData })
  const instance = await electron.launch({
    executablePath: appPath,
    args: [...(sourceMode ? [resolve(appDir, 'src/main.mjs')] : []), '--force-renderer-accessibility'],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_DESKTOP_USER_DATA: userData,
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_HOME: dshHome,
      DSH_AGENTS_HOME: join(userData, 'agents'),
    },
  })
  await useChineseFixtureLocale(instance)
  const page = await instance.firstWindow()
  const errors = []
  const diagnostics = []
  let phase = 'running'
  const record = event => {
    diagnostics.push({ phase, time: Date.now(), ...event })
    if (diagnostics.length > 64) diagnostics.shift()
  }
  page.on('requestfailed', request => {
    const url = new URL(request.url())
    const route = url.protocol === 'dsh-runtime:' && url.hostname === 'app' ? url.pathname : undefined
    record({ type: 'requestfailed', route, method: request.method(), resourceType: request.resourceType(),
      failure: request.failure() })
  })
  page.on('pageerror', error => {
    errors.push(`pageerror:${error.message}`)
    record({ type: 'pageerror', message: error.message })
  })
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (/style-src 'self'/u.test(message.text())) return
    errors.push(`console:${message.text()}`)
    const { lineNumber, columnNumber } = message.location()
    record({ type: 'console', message: message.text(), lineNumber, columnNumber })
  })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await page.waitForSelector('#dsh-desktop-window-chrome', { timeout: 120_000 })
  await dismissKnownStartupNotices(page)
  return { instance, page, errors, diagnostics, beginClose: () => { phase = 'closing-app' } }
}

async function openSettings(page) {
  const { dock, settings } = await openDockSetting(app, page, 'memory')
  const memory = settings.locator('[data-memory-card="true"]')
  await memory.waitFor({ state: 'visible', timeout: 30_000 })
  await openDockSetting(app, page, 'personal-prompt')
  const prompt = settings.locator('[data-personal-prompt-card="true"]')
  await prompt.waitFor({ state: 'visible', timeout: 30_000 })
  const restored = prompt.getByRole('listitem').filter({ hasText: 'Packaged Prompt' })
  if (await restored.count()) await restored.click()
  return { dock, settings, prompt, memory }
}

async function closeSettings(settings) {
  await (await app.browserWindow(settings)).evaluate(window => window.close())
}

async function savePrompt(prompt) {
  const create = prompt.getByRole('button', { name: '新建偏好', exact: true })
  const content = prompt.locator('textarea[placeholder="写下你希望模型长期遵循的工作偏好…"]')
  const savedText = 'Prefer concise Chinese explanations.'
  await create.click()
  await prompt.locator('input[placeholder="例如：简洁代码审查"]').fill('Packaged Prompt')
  await content.fill(savedText)
  const enabled = prompt.locator('input[type="checkbox"]').first()
  if (!await enabled.isChecked()) await enabled.click()
  await prompt.getByRole('button', { name: '保存', exact: true }).last().click()
  await prompt.getByText('Packaged Prompt', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  await prompt.getByText('已保存', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  const preview = prompt.locator('pre').last()
  assert.equal(await preview.isVisible(), false, 'technical preview starts collapsed')
  await prompt.locator('[data-preference-preview] > summary').click()
  await preview.waitFor({ state: 'visible', timeout: 15_000 })
  const previewWrapped = /<user_preferences>[\s\S]*Prefer concise Chinese explanations\.[\s\S]*<\/user_preferences>/u.test(await preview.textContent() || '')
  const profile = prompt.getByRole('listitem').filter({ hasText: 'Packaged Prompt' })
  const reload = prompt.getByRole('button', { name: '重新加载', exact: true })
  const discardMessage = '放弃未保存的偏好修改？'
  await content.fill('Unsaved preference change.')
  await profile.click()
  assert.equal(await content.inputValue(), 'Unsaved preference change.', 'reselecting a profile must preserve its draft')
  await respondToDiscardPrompt(reload, false, discardMessage)
  assert.equal(await content.inputValue(), 'Unsaved preference change.', 'cancelling Reload must preserve the profile draft')
  await respondToDiscardPrompt(create, false, discardMessage)
  assert.equal(await content.inputValue(), 'Unsaved preference change.', 'cancelling New must preserve the profile draft')
  await respondToDiscardPrompt(create, true, discardMessage)
  assert.equal(await content.inputValue(), '', 'confirming New opens a blank profile')
  await content.fill('Unsaved new preference.')
  await respondToDiscardPrompt(profile, false, discardMessage)
  assert.equal(await content.inputValue(), 'Unsaved new preference.')
  await respondToDiscardPrompt(profile, true, discardMessage)
  assert.equal(await content.inputValue(), savedText)
  await verifyPreferenceRevision(prompt, content, reload, savedText, discardMessage)
  return {
    profileListed: true,
    enabled: await enabled.isChecked(),
    previewWrapped,
    draftSwitching: true,
    concurrentUpdateProtected: true,
  }
}

async function verifyPreferenceRevision(prompt, content, reload, savedText, discardMessage) {
  const page = prompt.page()
  const read = async (method, args) => {
    const request = createSettingsRpcRequest(method, args)
    const response = await page.evaluate(async request => {
      const reply = await fetch('/api/' + request.method, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
      return { status: reply.status, result: (await reply.json()).result }
    }, request)
    assert.equal(response.status, 200)
    assert.equal(response.result.ok, true, JSON.stringify(response.result))
    return response.result.value
  }
  const namespace = 'personal-prompt'
  const before = settingsNamespace(await read('settings/describe'), namespace)
  const profile = before.value.profiles.find(item => item.name === 'Packaged Prompt')
  assert.ok(profile)
  const newer = 'Preference saved by another settings client.'
  const draft = 'Unsaved wording based on the earlier revision.'
  await content.fill(draft)
  const updated = await read('settings/update', { ns: namespace, expectedRevision: before.revision,
    patch: { profiles: before.value.profiles.map(item => item.id === profile.id ? { ...item, content: newer } : item) } })
  assert.ok(updated.revision > before.revision)
  const conflict = prompt.getByRole('alert').filter({ hasText: '设置在其他窗口发生变化，请重新加载后再编辑。' })
  await conflict.waitFor()
  const save = prompt.getByRole('button', { name: '保存', exact: true }).last()
  assert.equal(await save.isEnabled(), false, 'an old draft must not write the newer settings revision')
  assert.equal(await content.inputValue(), draft)
  const latest = settingsNamespace(await read('settings/describe'), namespace)
  assert.equal(latest.value.profiles.find(item => item.id === profile.id)?.content, newer)
  await respondToDiscardPrompt(reload, true, discardMessage)
  assert.equal(await content.inputValue(), newer)
  await content.fill(savedText)
  await save.click()
  await prompt.getByText('已保存', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
}

async function saveMemory(memory) {
  const enabled = memory.locator('input[type="checkbox"]').first()
  const savedSection = memory.locator('section').first()
  if (!await enabled.isChecked()) await enabled.click()
  const create = memory.getByRole('button', { name: '新建', exact: true })
  const content = memory.locator('textarea[placeholder="只保存你愿意长期保留的事实或偏好…"]')
  const stored = 'Packaged memory survives restart.'
  const item = memory.getByRole('listitem').filter({ hasText: stored }).getByRole('button')
  await create.click()
  await content.fill(stored)
  if (verifyMemoryExpiry) await (await openMemoryExpiry(memory)).fill(expiryFixture.future)
  await memory.getByRole('button', { name: '保存', exact: true }).click()
  await item.waitFor({ state: 'visible', timeout: 15_000 })
  await savedSection.getByText('1 条', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  await content.fill('Unsaved edit to the selected memory.')
  await item.click()
  assert.equal(await content.inputValue(), 'Unsaved edit to the selected memory.', 'reselecting a memory must preserve its draft')
  await respondToDiscardPrompt(create, false)
  assert.equal(await content.inputValue(), 'Unsaved edit to the selected memory.', 'cancelling New must preserve the edit')
  await respondToDiscardPrompt(create, true)
  assert.equal(await content.inputValue(), '', 'confirming New opens a blank editor')
  await content.fill('Unsaved new memory.')
  await respondToDiscardPrompt(item, false)
  assert.equal(await content.inputValue(), 'Unsaved new memory.', 'cancelling selection must preserve the new draft')
  await respondToDiscardPrompt(item, true)
  assert.equal(await content.inputValue(), stored, 'confirming selection opens the stored memory')
  return { enabled: await enabled.isChecked(), itemVisible: true, countOne: true, draftSwitching: true }
}

async function openMemoryExpiry(memory) {
  const advanced = memory.locator('details[data-memory-advanced="true"]')
  if (!await advanced.evaluate(element => element.open)) await advanced.locator(':scope > summary').click()
  const expiry = advanced.locator('input[type="datetime-local"]')
  await expiry.waitFor({ state: 'visible' })
  return expiry
}

async function verifyRestoredMemoryExpiry(memory, row) {
  await row.getByRole('button').click()
  const expiry = await openMemoryExpiry(memory)
  assert.equal(await expiry.inputValue(), expiryFixture.future, 'the saved local expiry survives restart')
  await row.filter({ hasText: '过期于' }).waitFor({ state: 'visible' })

  const save = memory.getByRole('button', { name: '保存', exact: true })
  const expired = row.filter({ hasText: '已过期，不参与引用' })
  await expiry.fill(expiryFixture.past)
  await save.click()
  await expired.waitFor({ state: 'visible' })
  assert.equal(await row.count(), 1, 'expiry must leave the memory editable')

  await openMemoryExpiry(memory)
  await memory.getByRole('button', { name: '取消过期时间', exact: true }).click()
  await save.click()
  await expired.waitFor({ state: 'detached' })
  assert.equal(await (await openMemoryExpiry(memory)).inputValue(), '')
  assert.equal(await row.count(), 1)
  return { restoredLocalTime: true, expiredRemainsEditable: true, cleared: true }
}

async function pinGrowthShortcut(settings, page) {
  const shortcut = page.locator('[data-dsh-growth-shortcut]')
  const unpinned = settings.getByRole('button', { name: '将成长中心固定到侧栏', exact: true })
  await unpinned.waitFor({ state: 'visible', timeout: 20_000 })
  assert.equal(await shortcut.count(), 0, 'the default does not pin the shortcut')
  await unpinned.click()
  await settings.getByRole('button', { name: '从侧栏取消固定成长中心', exact: true }).waitFor({ state: 'visible' })
  await shortcut.waitFor({ state: 'visible' })
}

async function verifyRestoredGrowthShortcut(page) {
  const shortcut = page.getByRole('button', { name: '成长中心', exact: true }).filter({ visible: true })
  await shortcut.waitFor({ state: 'visible', timeout: 20_000 })
  assert.equal(await shortcut.isEnabled(), true)
  await shortcut.press('Enter')
  const settings = page.locator('[data-shortcut-modal="settings"]')
  await settings.waitFor({ state: 'visible' })
  const personal = settings.locator('[data-dsh-native-settings="personal"]')
  const growth = personal.locator('[data-dsh-local-growth]')
  await growth.waitFor({ state: 'visible' })
  await page.waitForFunction(() => {
    const current = document.querySelector('[data-shortcut-modal="settings"] [data-dsh-native-settings="personal"] [data-dsh-local-growth]')
    return current?.open === true && current.querySelector(':scope > summary') === document.activeElement
  })
  await personal.getByRole('button', { name: '从侧栏取消固定成长中心', exact: true }).click()
  await page.locator('[data-dsh-growth-shortcut]').waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  return { restoredPin: true, openedExistingGrowth: true, focusedSummary: true, unpinned: true }
}

async function respondToDiscardPrompt(control, accept, message = '放弃未保存的记忆修改？') {
  const dialogs = []
  const page = control.page()
  const respond = async dialog => {
    dialogs.push([dialog.type(), dialog.message()])
    await (accept ? dialog.accept() : dialog.dismiss())
  }
  page.on('dialog', respond)
  try {
    await control.click()
  } finally {
    page.off('dialog', respond)
  }
  assert.deepEqual(dialogs, [['confirm', message]])
}

async function taskLedger(page, write = false) {
  return page.evaluate(async write => {
    const route = '/api/dsh-task-board/v3'
    let response = await fetch(route)
    if (!response.ok) throw new Error(`Task Board read failed with ${response.status}`)
    const document = await response.json()
    if (!write) return document
    document.tasks.push({
      id: 'sqlite-fixture-task', title: 'Restart check', description: '', prompt: 'Local fixture',
      status: 'todo', createdAt: 1, updatedAt: 1, executions: [],
    })
    response = await fetch(route, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(document),
    })
    if (!response.ok) throw new Error(`Task Board write failed with ${response.status}`)
    return response.json()
  }, write)
}

async function findFiles(directory) {
  const result = []
  let entries
  try { entries = await readdir(directory, { withFileTypes: true }) } catch { return result }
  for (const entry of entries) {
    const filename = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await findFiles(filename))
    else if (entry.name === 'memories.v1.sqlite' || entry.name === 'memories.json') result.push(filename)
  }
  return result
}

try {
  const profile = join(dshHome, 'profiles', 'desktop')
  await mkdir(profile, { recursive: true })
  await mkdir(documentsDirectory, { recursive: true })
  await writeFile(join(profile, 'cordis.patch.yml'), [
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${JSON.stringify(documentsDirectory)}`,
    '',
  ].join('\n'), 'utf8')
  const first = await launch()
  app = first.instance
  const firstSettings = await openSettings(first.page)
  const promptPass = await savePrompt(firstSettings.prompt)
  if (verifyGrowthShortcut) await pinGrowthShortcut(firstSettings.settings, first.page)
  await openDockSetting(app, first.page, 'memory')
  const memoryPass = await saveMemory(firstSettings.memory)
  const writtenTasks = await taskLedger(first.page, true)
  assert.equal(writtenTasks.tasks.find(task => task.id === 'sqlite-fixture-task')?.title, 'Restart check')
  await closeSettings(firstSettings.dock)
  first.beginClose()
  await app.close()
  app = undefined

  const second = await launch()
  app = second.instance
  const growthShortcut = verifyGrowthShortcut ? await verifyRestoredGrowthShortcut(second.page) : undefined
  const restoredTasks = await taskLedger(second.page)
  assert.equal(restoredTasks.revision, writtenTasks.revision)
  assert.equal(restoredTasks.tasks.find(task => task.id === 'sqlite-fixture-task')?.title, 'Restart check')
  const secondSettings = await openSettings(second.page)
  const promptEnabled = secondSettings.prompt.locator('input[type="checkbox"]').first()
  const promptContent = secondSettings.prompt.locator('textarea[placeholder="写下你希望模型长期遵循的工作偏好…"]')
  const memoryContent = secondSettings.memory.getByRole('listitem').filter({ hasText: 'Packaged memory survives restart.' })
  const restoredPrompt = secondSettings.prompt.getByRole('listitem').filter({ hasText: 'Packaged Prompt' })
  const restoreDeadline = Date.now() + 15_000
  const restoreTimeout = () => {
    const timeout = restoreDeadline - Date.now()
    if (timeout <= 0) throw new Error('saved prompt restoration exceeded the 15-second fixture budget')
    return timeout
  }
  try {
    await restoredPrompt.waitFor({ state: 'visible', timeout: restoreTimeout() })
    await restoredPrompt.click({ timeout: restoreTimeout() })
    await promptContent.waitFor({ state: 'visible', timeout: restoreTimeout() })
  } catch (error) {
    console.error('personalization restore diagnostics', JSON.stringify({
      syntheticPromptRowCount: await restoredPrompt.count(),
      editorCount: await promptContent.count(),
      syntheticContentMatches: await promptContent.inputValue().then(value => value === 'Prefer concise Chinese explanations.').catch(() => false),
    }))
    throw error
  }
  assert.equal(await secondSettings.prompt.getByRole('listitem').filter({ hasText: 'Packaged Prompt' }).count(), 1)
  assert.equal(await promptEnabled.isChecked(), true)
  assert.equal(await promptContent.inputValue(), 'Prefer concise Chinese explanations.')
  await openDockSetting(app, second.page, 'memory')
  await memoryContent.waitFor({ state: 'visible', timeout: 15_000 })
  assert.equal(await memoryContent.count(), 1)
  const savedMemorySection = secondSettings.memory.locator('section').first()
  assert.equal(await savedMemorySection.getByText('1 条', { exact: true }).count(), 1)
  const restartPass = { promptRestored: true, memoryRestored: true, taskRestored: true, memoryEnabled: await secondSettings.memory.locator('input[type="checkbox"]').first().isChecked() }
  if (verifyMemoryExpiry) restartPass.expiry = await verifyRestoredMemoryExpiry(secondSettings.memory, memoryContent)
  await secondSettings.memory.getByRole('button', { name: '清空当前结果', exact: true }).click()
  await secondSettings.memory.getByRole('button', { name: '确认删除', exact: true }).click()
  await savedMemorySection.getByText('0 条', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  await savedMemorySection.getByText('还没有已保存的记忆。可以新建一条，或确认模型建议。', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  const clearPass = { countZero: true, empty: true }
  await closeSettings(secondSettings.dock)
  second.beginClose()
  await app.close()
  app = undefined

  const memoryFiles = await findFiles(join(dshHome, 'memory'))
  assert.equal(memoryFiles.length, 1, JSON.stringify(memoryFiles))
  assert.equal(basename(memoryFiles[0]), 'memories.v1.sqlite', 'the current Desktop profile persists memory in the Worker database')
  const invalidMemory = '{"version":1,"items":['
  await writeFile(memoryFiles[0], invalidMemory, 'utf8')

  const third = await launch()
  app = third.instance
  const thirdSettings = await openSettings(third.page)
  if (growthShortcut) {
    await thirdSettings.settings.getByRole('button', { name: '将成长中心固定到侧栏', exact: true }).waitFor({ state: 'visible' })
    assert.equal(await third.page.locator('[data-dsh-growth-shortcut]').count(), 0, 'the unpinned state survives restart')
    growthShortcut.persistedUnpin = true
  }
  await openDockSetting(app, third.page, 'memory')
  const thirdSavedSection = thirdSettings.memory.locator('section').first()
  await thirdSavedSection.getByRole('alert').filter({ hasText: '暂时无法读取记忆。请重新加载。' }).waitFor({ state: 'visible', timeout: 15_000 })
  assert.equal(await thirdSavedSection.getByText('0 条', { exact: true }).count(), 0)
  assert.equal(await thirdSettings.memory.getByRole('button', { name: '新建', exact: true }).isDisabled(), true)
  assert.equal(await thirdSettings.memory.getByRole('button', { name: '重新加载', exact: true }).isEnabled(), true)
  assert.equal(await readFile(memoryFiles[0], 'utf8'), invalidMemory)
  const corruptPass = { startupAvailable: true, memoryErrorVisible: true, corruptDataPreserved: true }
  const expectedCorruptErrors = third.errors.filter(error => /Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)/u.test(error))
  const unexpectedThirdErrors = third.errors.filter(error => !/Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)/u.test(error))
  console.log('personalization lifecycle diagnostics', JSON.stringify({
    first: first.diagnostics, second: second.diagnostics, third: third.diagnostics,
  }))
  assert.deepEqual(unexpectedThirdErrors, [], JSON.stringify(third.errors))
  assert.deepEqual(second.errors, [], JSON.stringify(second.errors))
  assert.deepEqual(first.errors, [], JSON.stringify(first.errors))
  console.log(JSON.stringify({ mode: sourceMode ? 'source-electron' : 'packaged-electron', prompt: promptPass, memory: memoryPass, restart: restartPass, growthShortcut, clear: clearPass, corrupt: { ...corruptPass, expectedUnavailableResponses: expectedCorruptErrors.length }, pageErrorCount: first.errors.length + second.errors.length + unexpectedThirdErrors.length }, null, 2))
} finally {
  await app?.close()
  if (process.env.DSH_DESKTOP_KEEP_E2E === '1') console.error(`preserved E2E state: ${temporary}`)
  else await rm(temporary, { recursive: true, force: true })
}
