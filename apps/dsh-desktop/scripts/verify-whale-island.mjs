import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissKnownStartupNotices } from './dismiss-onboarding-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { assertNativeFixtureStorage } from './native-fixture-storage.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { startWhaleSessionFixture } from './whale-session-fixture.mjs'

// Source Electron only. Use a throwaway profile and redirect all exports to its temporary folder.
assert.equal(process.platform, 'win32')
assert.equal(process.env.DSH_DESKTOP_E2E_EXECUTABLE, undefined)
const output = resolve(process.env.DSH_DESKTOP_ISLAND_OUTPUT || 'D:/dshshequ/.desktop-build/artifacts/dsh800-island')
await assertNativeFixtureStorage({ outputDirectory: output })
await mkdir(output, { recursive: true })
await assertNativeFixtureStorage({ outputDirectory: output })
const root = await mkdtemp(join(tmpdir(), 'dsh-whale-island-'))
const appDir = join(import.meta.dirname, '..')
const home = join(root, 'home'), userData = join(root, 'user-data'), workspace = join(root, 'workspace')
const profile = join(root, 'profile'), roaming = join(profile, 'AppData/Roaming'), local = join(profile, 'AppData/Local')
const report = { mode: 'windows-source-electron', passed: false, assets: [], renders: {}, screenshots: [], errors: [] }
const heavy = () => [...new Set(report.assets.filter(file => /\.(?:html|glb)$/u.test(file)))].sort()
const panel = view => page.locator(`[data-dsh-whale-island="${view}"]`)
let app, page, fixture, stage = 'isolated launch', prompts = 0

async function launch() {
  fixture = await startWhaleSessionFixture()
  await Promise.all([home, userData, workspace, roaming, local].map(dir => mkdir(dir, { recursive: true })))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    locale: { preference: 'zh' }, 'ui-onboarding': { welcomeNoticeVersion: '2026-08-13.1' },
    'agent-default-model': { provider: 'island-fixture', model: 'island-fixture' },
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_ISLAND_FIXTURE_KEY' },
    'llm-pi-ai': { providers: { 'island-fixture': {
      baseURL: fixture.baseURL, api: 'openai-completions', apiKeyEnv: 'DSH_ISLAND_FIXTURE_KEY',
      models: [{ id: 'island-fixture', name: 'Whale Island Fixture' }],
    } } },
  }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|OPENAI|DEEPSEEK|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS|NODE_PATH)/iu.test(key)
    && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|_PROXY$)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs'), '--user-data-dir=' + userData], cwd: appDir, timeout: 600_000,
    env: { ...env, NODE_ENV: 'test', HOME: profile, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local,
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_ISLAND_FIXTURE_KEY: 'offline-only', DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1' },
  })
  app.context().on('request', request => {
    const url = request.url()
    if (url.includes('/api/desktop-whale-island/asset?')) report.assets.push(new URL(url).searchParams.get('file'))
    if (url.endsWith('/api/session/prompt')) prompts++
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow({ timeout: 600_000 })
  page.on('pageerror', error => report.errors.push(error.message.slice(0, 300)))
  page.setDefaultTimeout(30_000)
  // Observe the first real workbench without forcing the launch artwork to stay.
  await page.addInitScript(() => {
    if (window !== window.top || location.protocol !== 'dsh-runtime:') return
    const info = window.islandArrival = { firstFrame: null, sweep: null, removed: null }
    const handoff = new MutationObserver(() => {
      const clip = document.querySelector('[data-dsh-approach]')
      if (!clip) return
      handoff.disconnect()
      const cells = clip.querySelector('canvas')?.getAnimations()[0]?.effect
      const path = clip.getAnimations()[0]?.effect
      info.continued = {
        first: Number(clip.dataset.dshApproach),
        transparentToInput: getComputedStyle(clip).pointerEvents === 'none',
        path: path?.getKeyframes().length,
        cells: cells?.getKeyframes().length,
        duration: cells?.getTiming().duration,
      }
    })
    handoff.observe(document, { childList: true, subtree: true })
    setTimeout(() => handoff.disconnect(), 6000)
    const observer = new MutationObserver(() => {
      const layer = document.querySelector('canvas[data-dsh-arrival]')
      if (!layer) return
      observer.disconnect()
      info.mounted = Math.round(performance.now())
      info.transparentToInput = getComputedStyle(layer).pointerEvents === 'none'
      const light = document.querySelector('[data-dsh-wake-light]')
      info.movingLight = Boolean(light?.querySelector('canvas')?.getAnimations().length)
      info.lightClickThrough = light && getComputedStyle(light).pointerEvents === 'none'
      function note(time) {
        if (!layer.isConnected) { info.removed = Math.round(time); return }
        info.firstFrame ??= Math.round(time)
        const animation = layer.getAnimations()[0]
        if (animation && animation.effect.getTiming().duration < 500) {
          info.sweep ??= Math.round(time)
          info.onlyTransform = animation.effect.getKeyframes().every(frame => typeof frame.transform === 'string')
        }
        requestAnimationFrame(note)
      }
      requestAnimationFrame(note)
    })
    observer.observe(document, { childList: true, subtree: true })
    setTimeout(() => observer.disconnect(), 6000)
  })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
  const paths = await app.evaluate(({ app }) => [app.isPackaged, app.getPath('userData'), app.getPath('sessionData'), process.getBuiltinModule('node:os').homedir()])
  assert.equal(paths[0], false)
  const canonical = values => Promise.all(values.map(path => realpath(path)))
  assert.deepEqual(await canonical(paths.slice(1)), await canonical([userData, userData, profile]))
  await dismissFirstRunModelChooserWhenShown(page)
  await dismissKnownStartupNotices(page)
  await page.locator('html[data-dsh-whale-island-ready=true]').waitFor()
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  await page.bringToFront()
  await page.locator('[data-dsh-arrival]').waitFor({ state: 'detached' })
  report.arrival = await page.evaluate(() => window.islandArrival)
  if (report.arrival?.mounted !== undefined) {
    assert.equal(report.arrival.transparentToInput, true)
    assert.equal(report.arrival.lightClickThrough, true)
    assert.equal(report.arrival.movingLight, true)
  }
  if (report.arrival?.continued) {
    const { first, cells, path, duration, transparentToInput } = report.arrival.continued
    assert.ok(first >= 0 && first < 41)
    assert.equal(cells, 43 - first)
    assert.equal(path, cells)
    assert.ok(Math.abs(duration - (42 - first) * 1000 / 60) < .1)
    assert.equal(transparentToInput, true)
  }
  assert.equal(await page.locator('[data-dsh-approach], [data-dsh-wake-light]').count(), 0)
  if (report.arrival?.sweep != null) assert.equal(report.arrival.onlyTransform, true)
}

async function capture(name) {
  // Capture the resting layout, including the final title and corners of the native dialog.
  await page.evaluate(() => Promise.all(document.querySelector('dialog[open][data-island-work]')?.getAnimations()
    .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    .map(animation => animation.finished.catch(() => {})) ?? []))
  const path = join(output, name + '.png')
  await page.screenshot({ path, scale: 'css' })
  report.screenshots.push(path)
}

async function exported(extension, click) {
  const filePath = join(root, 'fixture.' + extension)
  const id = await (await app.browserWindow(page)).evaluate(win => win.id)
  await app.evaluate(({ BrowserWindow, dialog }, { id, filePath }) => {
    const session = BrowserWindow.fromId(id).webContents.session
    const original = dialog.showSaveDialog
    const state = globalThis.islandDownload = {}
    dialog.showSaveDialog = async (_win, options) => {
      dialog.showSaveDialog = original
      state.name = options.defaultPath
      return { canceled: false, filePath }
    }
    session.once('will-download', (_event, item) => {
      item.once('done', (_done, result) => { state.result = result })
    })
  }, { id, filePath })
  await click()
  const deadline = Date.now() + 12000
  let state
  do {
    state = await app.evaluate(() => globalThis.islandDownload)
    if (state.result) break
    await page.waitForTimeout(70)
  } while (Date.now() < deadline)
  assert.equal(state.result, 'completed', 'Native Save As must write the .' + extension + ' file')
  assert.ok(state.name.endsWith('.' + extension))
  const bytes = await readFile(filePath)
  report.exports ??= {}
  report.exports[extension] = bytes.length
  return bytes
}

async function scene(view) {
  const iframe = panel(view).locator(`iframe[data-island-scene="${view}"][data-ready="true"]`)
  await iframe.waitFor()
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts')
  const frame = iframe.contentFrame()
  const canvas = frame.locator(view === 'game' ? 'canvas#stage' : '#stage canvas')
  const render = await canvas.evaluate(node => {
    const gl = node.getContext('webgl2')
    return { width: node.width, height: node.height, linked: !!gl && !gl.isContextLost() && !!gl.getParameter(gl.CURRENT_PROGRAM) }
  })
  report.renders[view] = render
  assert.ok(render.width > 0 && render.height > 0 && render.linked, view + ' must draw with a live WebGL program')
  return frame
}

const work = () => page.locator('dialog[open][data-island-work]')
const todoTitle = '校对本周的自然观察手记'
const todoPrompt = '整理草稿中的观察记录，找出遗漏的时间和天气。'
const handoffNote = '先对照照片时间，补上风车花田那一页。'
async function readBoard(name = todoTitle) {
  return page.evaluate(async title => {
    const response = await fetch('/api/dsh-task-board/v3', { cache: 'no-store' })
    if (!response.ok) throw new Error('Task board unavailable')
    return (await response.json()).tasks.filter(row => row.title === title)
  }, name)
}

async function chooseTask(game, workspaceId) {
  stage = 'review a local to-do without executing'
  await game.locator('#stage').press('g')
  await game.locator('#agent-data .line').waitFor()
  await game.locator('#draft').fill(todoPrompt)
  await game.locator('[data-link=task]').click()
  await work().locator('[data-work-title]').fill(todoTitle)
  assert.equal(await work().locator('[data-work-content]').inputValue(), todoPrompt)
  assert.deepEqual(await readBoard(), [])
  await capture('work-new-task')
  await page.keyboard.press('Escape')
  await work().waitFor({ state: 'hidden' })
  assert.deepEqual(await readBoard(), [], 'Cancelling must not save a card')
  assert.equal(await game.locator('#draft').inputValue(), todoPrompt)
  await game.locator('[data-link=task]').click()
  await work().locator('[data-work-title]').fill(todoTitle)
  await work().locator('[data-work-create]').click()
  await work().locator('[data-island-take]').waitFor()
  const tasks = await readBoard()
  assert.equal(tasks.length, 1)
  const task = tasks[0]
  assert.ok(!task.hasJournalContext)
  assert.equal(task.status, 'todo')
  assert.equal(task.prompt, todoPrompt)
  assert.equal(task.pinnedWorkspace, workspaceId)
  assert.equal(task.executions.length, 0)
  assert.ok(!task.schedule && !task.workflow)
  assert.equal(prompts, 0)
  stage = 'bring the to-do to the windmill'
  await work().locator('[data-island-take]').click()
  await work().locator('[data-island-start]:enabled').waitFor()
  assert.equal(await work().locator('[data-island-pick]').inputValue(), task.id)
  await work().locator('[data-island-target="1"]').click()
  await work().locator('[data-island-target="0"]').click()
  await capture('work-companion')
  await work().locator('[data-island-start]').click()
  await game.locator('#link-dock[data-focus=active][data-species="0"]').waitFor()
  await game.locator('#panel.agent').waitFor({ state: 'hidden' })
  await game.locator('#stage').press('m')
  await game.locator('[data-act=warp-0][data-focus=target]').waitFor()
  await capture('work-map')
  await page.keyboard.press('Escape')
  await game.locator('#lock-label').filter({ hasText: '记忆蝶' }).waitFor()
  await capture('work-route')
}

async function handoff(game, workspaceId) {
  stage = 'capture provides a prompt, not a task completion'
  await game.locator('#link-dock[data-focus=ready]').waitFor()
  const pending = (await readBoard())[0]
  assert.equal(pending.status, 'todo')
  assert.equal(pending.journal?.length ?? 0, 0)
  await game.locator('#stage').press('g')
  await game.locator('#work-panel [data-link=focus]').click()
  await work().locator('[data-island-trip=ready]').waitFor()
  await work().locator('[data-island-note]').fill(handoffNote)
  await work().locator('[data-island-idea]').click()
  const hint = await work().locator('[data-island-prompt]').inputValue()
  assert.ok(hint.includes(handoffNote) && hint.includes(todoTitle))
  await page.keyboard.press('Escape')
  assert.equal(await work().locator('[data-island-note]').inputValue(), handoffNote)
  await capture('work-handoff')
  stage = 'a concurrent task update keeps the unsaved note for review'
  const description = '晴天和雨天的照片已分好组。'
  await page.evaluate(async ({id, description}) => {
    // Emulate another client of the same isolated profile, via the real revision-checked Host.
    const url = '/api/dsh-task-board/v3'
    const state = await (await fetch(url, {cache:'no-store'})).json()
    const other = state.tasks.find(task => task.id === id)
    other.description = description
    other.updatedAt = Math.max(other.updatedAt + 1, Date.now())
    const result = await fetch(url, { method:'PUT', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(state) })
    if (!result.ok) throw new Error('The isolated concurrent update was rejected')
  }, { id: pending.id, description })
  await work().locator('[data-island-refresh]').waitFor()
  assert.ok(await work().locator('[data-island-handoff]').isDisabled())
  assert.equal(await work().locator('[data-island-note]').inputValue(), handoffNote)
  await capture('work-review')
  await work().locator('[data-island-refresh]').click()
  assert.equal(await work().locator('[data-island-note]').inputValue(), handoffNote)
  await work().locator('[data-island-handoff]:enabled').waitFor()
  await work().locator('[data-island-handoff]').click()
  await work().locator('[data-work-done]').waitFor()
  await capture('work-saved')
  const tasks = await readBoard()
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].status, 'todo')
  assert.equal(tasks[0].prompt, todoPrompt)
  assert.equal(tasks[0].description, description)
  assert.equal(tasks[0].executions.length, 0)
  const notes = tasks[0].journal
  assert.equal(notes.length, 1)
  assert.equal(notes[0].kind, 'next')
  assert.equal(notes[0].text, handoffNote)
  assert.equal(notes[0].workspaceId, workspaceId)
  await work().locator('[data-work-done]').click()
  const messages = await game.locator('#stage').evaluate(() => window.islandWorkMessages)
  assert.ok(messages.length >= 3)
  for (const msg of messages) {
    assert.ok(Object.keys(msg).every(k => ['state', 'running', 'waiting', 'focus', 'board'].includes(k)))
    if (msg.focus) assert.deepEqual(Object.keys(msg.focus).sort(), ['species', 'state'])
    for (const privateValue of [todoTitle, todoPrompt, handoffNote, workspaceId, pending.id]) {
      assert.ok(!JSON.stringify(msg).includes(privateValue), 'Only anonymous activity can reach the game')
    }
  }
  assert.equal(prompts, 0)
  report.taskTrip = { stored: true, next: true, runs: 0, signalCount: messages.length }
  // The station retains the user's text, including across an excursion. Restore the original
  // empty fixture before the separate typing/keyboard capture scenario.
  assert.equal(await game.locator('#draft').inputValue(), todoPrompt)
  await game.locator('#draft').fill('')
  await page.keyboard.press('Escape')
}

async function scopedBoardTask(workspaceId) {
  stage = 'opt in to the current workspace when creating an ordinary board task'
  const board = page.locator('[data-dsh-taskboard-board]')
  const title = '整理海岸的日落照片'
  await board.getByRole('button', { name: /新建任务/u }).click()
  const form = board.getByRole('dialog', { name: '新建任务' })
  const attach = form.locator('input[data-dsh-current-workspace]')
  await form.getByRole('textbox', { name: '标题', exact: true }).fill(title)
  await form.getByRole('textbox', { name: '执行指令', exact: true }).fill('按拍摄时间整理照片，先列出建议分组。')
  assert.ok(!await attach.isChecked(), 'Workspace association requires a deliberate choice')
  await attach.check()
  await capture('board-assignment')
  await form.getByRole('button', { name: '创建', exact: true }).click()
  await board.getByRole('button', { name: new RegExp(title, 'u') }).click()
  const take = board.locator('[data-dsh-whale-companion-task]:enabled')
  await take.waitFor()
  const [task] = await readBoard(title)
  assert.equal(task.pinnedWorkspace, workspaceId)
  assert.equal(task.status, 'todo')
  assert.ok(!task.schedule && !task.workflow && !task.executions.length)
  const start = report.assets.length
  await take.click()
  await work().locator('[data-island-start]:enabled').waitFor()
  assert.equal(await work().locator('[data-island-pick]').inputValue(), task.id)
  await capture('board-first')
  assert.ok(report.assets.slice(start).every(file => !/\.(?:html|glb)$/u.test(file)))
  await work().locator('[data-island-board]').click()
  await board.waitFor()
  const preserved = board.getByRole('dialog').filter({ hasText: title })
  await preserved.getByRole('button', { name: '关闭', exact: true }).click()
  await preserved.waitFor({ state: 'hidden' })
  report.boardWorkspaceOptIn = true
}

async function verify() {
  await launch()
  stage = 'unsent draft'
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId } = await rpc(page, 'session/create', { workspaceId })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const selector = `[data-conversation-session="${sessionId}"] [data-composer-input][contenteditable=true]`
  const editor = page.locator(selector).filter({ visible: true })
  const draft = '明天整理鲸屿资料'
  await editor.fill(draft)
  await editor.press('End')
  await editor.press('Shift+ArrowLeft')
  await editor.press('Shift+ArrowLeft')
  const verifyDraft = () => page.waitForFunction(({ selector, draft }) => {
    const input = document.activeElement, selection = window.getSelection()
    return input?.matches(selector) && input.textContent === draft && input.contains(selection.anchorNode)
      && selection.toString() === '资料' && selection.anchorOffset > selection.focusOffset
  }, { selector, draft })
  await verifyDraft()

  stage = 'companion entry and lightweight guide'
  const sprite = page.locator('.dfy-root[data-dafeiyu-sprite=true] .dfy-img[data-sprite-cell]')
  await sprite.waitFor()
  const box = await sprite.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.locator('.dfy-menu-btn-visible').click()
  const menu = page.locator('[data-dsh-island-menu]')
  const names = ['鲸屿捉虫', '图鉴与衣橱', '3D 工作室']
  await menu.waitFor()
  assert.deepEqual((await menu.getByRole('button').allTextContents()).map(text => text.trim()), names)
  const menuBox = await page.locator('.dfy-menu.dfy-menu-open').boundingBox()
  const topBar = await page.locator('#dsh-desktop-window-chrome').boundingBox()
  assert.ok(menuBox && topBar && menuBox.y >= topBar.y + topBar.height, 'Companion menu clears window controls')
  await capture('companion')
  await page.locator('[data-dsh-companion-work]').click()
  const quickWork = page.locator('dialog[data-island-work][open]')
  await quickWork.waitFor()
  assert.deepEqual(heavy(), [])
  await page.keyboard.press('Escape')
  await quickWork.waitFor({ state: 'hidden' })
  await verifyDraft()
  await sprite.hover()
  await page.locator('.dfy-menu-btn-visible').click()
  await menu.waitFor()
  await menu.getByRole('button', { name: names[1] }).click()
  const guide = panel('guide').locator('[data-dsh-island-guide]')
  await panel('guide').locator('[data-island-view=guide][aria-pressed=true]').waitFor()
  await guide.locator('[data-island-item="5"]').click()
  assert.equal(await guide.locator('[data-island-item]').count(), 6)
  await guide.getByRole('heading', { name: '星光蝶' }).waitFor()
  await guide.locator('[data-island-skill="5"]').click()
  assert.match(await work().locator('[data-island-prompt]').inputValue(), /验收方法/u)
  await page.keyboard.press('Escape')
  await work().waitFor({ state: 'hidden' })
  await guide.getByRole('button', { name: '轻量衣橱' }).click()
  await guide.locator('[data-island-item=raincoat]').click()
  await guide.getByRole('button', { name: '穿上这套' }).click()
  await guide.getByRole('button', { name: '穿戴中', exact: true }).waitFor()
  assert.deepEqual(heavy(), [], 'No 3D page or model before a scene is opened')
  await capture('wardrobe')
  await panel('guide').locator('[data-island-back]').click()
  await verifyDraft()
  await page.locator('[data-dsh-island-outfit=raincoat][data-ready=true]').waitFor({ state: 'attached' })

  // Count actual framebuffer clears in this fixture only. No game-side debug flag or timer.
  await page.addInitScript(() => {
    if (window === window.top || !window.WebGL2RenderingContext) return
    const proto = WebGL2RenderingContext.prototype
    const clear = proto.clear
    window.islandWorkMessages = []
    window.addEventListener('message', event => {
      if (event.source === parent && event.data?.type === 'dfy:work') window.islandWorkMessages.push(event.data.value)
    })
    window.islandDraws = 0
    proto.clear = function (bits) {
      if (bits & this.COLOR_BUFFER_BIT) window.islandDraws++
      return clear.call(this, bits)
    }
  })
  stage = 'tools entry and studio'
  const tools = page.locator('.dsh-window-chrome-tools')
  await tools.locator(':scope > button').click()
  for (const name of names) assert.ok(await tools.getByRole('menuitem', { name, exact: true }).isEnabled())
  await tools.getByRole('menuitem', { name: names[2], exact: true }).click()
  const studio = await scene('studio')
  await studio.locator('[data-style=raincoat][aria-pressed=true]').waitFor()
  assert.deepEqual(heavy(), ['raincoat.glb', 'studio.html'])
  await studio.locator('[data-style=hanfu]').click()
  await studio.locator('[data-style=hanfu][aria-pressed=true]').waitFor()
  await studio.locator('[data-clip=Wave]').click()
  await studio.locator('[data-clip=Wave][aria-pressed=true]').waitFor()
  const colors = await panel('studio').locator('[data-island-embark]').evaluate(button => {
    const style = getComputedStyle(button)
    return [style.color, style.backgroundColor]
  })
  assert.notEqual(colors[0], colors[1], 'Embark label is legible')
  assert.equal(await page.locator('.dfy-root:visible,[data-dsh-pet-root] [role=button]:visible').count(), 0)
  await capture('studio')
  stage = 'native character export'
  const model = await exported('glb', () => studio.locator('#save').click())
  assert.equal(model.toString('ascii', 0, 4), 'glTF')
  assert.equal(model.readUInt32LE(8), model.length)
  const meta = JSON.parse(model.toString('utf8', 20, 20 + model.readUInt32LE(12)))
  assert.ok(meta.skins.some(skin => skin.joints.length === 41))
  stage = 'expand studio in place'
  const expand = panel('studio').locator('[data-island-expand]')
  const studioFrame = panel('studio').locator('iframe')
  const frameHandle = await studioFrame.elementHandle()
  const normal = await studioFrame.boundingBox()
  await expand.click()
  await panel('studio').locator('[data-island-expand][aria-pressed=true]').waitFor()
  const expanded = await studioFrame.boundingBox()
  assert.ok(expanded.width > normal.width && expanded.y >= topBar.y + topBar.height,
    'Expand uses the space below native window controls')
  await capture('expanded')
  await expand.click()
  await panel('studio').locator('[data-island-expand][aria-pressed=false]').waitFor()
  assert.ok(await frameHandle.evaluate(node => node.isConnected), 'Expansion must retain the scene')
  assert.equal(report.assets.filter(file => file === 'studio.html').length, 1)
  await panel('studio').locator('[data-island-embark]').click()

  stage = 'game and live contact station'
  const game = await scene('game')
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 1)
  assert.deepEqual(heavy(), ['game.html', 'hanfu.glb', 'raincoat.glb', 'studio.html'])
  assert.equal(report.assets.filter(file => file === 'hanfu.glb').length, 1, 'Reuse the selected outfit on embark')
  await game.locator('#lock:not([hidden])').waitFor()
  await game.locator('#lock-label').filter({ hasText: '记忆蝶' }).waitFor()
  await chooseTask(game, workspaceId)
  await game.locator('#stage').press('e')
  await game.locator('#score').filter({ hasText: /^[1-9]/u }).waitFor()
  await capture('game')
  report.score = Number(await game.locator('#score').textContent())
  await handoff(game, workspaceId)
  const sample = () => game.locator('#stage').evaluate(() => ({ now: performance.now(), draws: window.islandDraws }))
  const active = await sample()
  await page.waitForTimeout(1150)
  const end = await sample()
  assert.ok(end.draws > active.draws, 'The game renders while exploring')
  report.activeDrawsPerSecond = Math.round((end.draws - active.draws) * 1000 / (end.now - active.now) * 10) / 10
  await page.keyboard.press('t')
  await game.locator('[data-act=start]').click()
  const timer = game.locator('#mission em')
  await timer.filter({ hasText: /\d+:\d\d/u }).waitFor()
  await page.keyboard.press('g')
  await game.locator('#agent-data .line').waitFor()
  const frozen = await timer.textContent()
  await game.locator('#draft').press('b')
  assert.equal(await game.locator('#draft').inputValue(), 'b', 'Typing must not trigger the field guide')
  await capture('station')
  await game.locator('#include-report').uncheck()
  const stopped = await sample()
  await page.waitForTimeout(1100) // Cross one visible countdown step while the station is open.
  assert.equal(await timer.textContent(), frozen, 'Challenge countdown must pause in the contact station')
  report.stationDraws = (await sample()).draws - stopped.draws
  assert.equal(report.stationDraws, 0, 'No background rendering behind a paused dialog')
  await page.keyboard.press('Escape')
  await timer.filter({ hasNotText: frozen }).waitFor()
  await page.keyboard.press('Escape')
  await game.locator('#panel.settings').waitFor()
  await capture('pause')

  stage = 'release scene and restore selection'
  await panel('game').locator('[data-island-back]').click()
  await verifyDraft()
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 0)
  await page.locator('[data-dsh-island-outfit=hanfu][data-ready=true]').waitFor({ state: 'attached' })
  assert.equal(prompts, 0)
  assert.deepEqual(report.errors, [])
  await capture('returned')

  stage = 'durable progress and draft review'
  const readSave = () => page.evaluate(async () => {
    const res = await fetch('/api/desktop-whale-island/record', { headers: { 'x-dsh-island': '1' } })
    return (await res.json()).record
  })
  const save = await readSave()
  assert.equal(save.outfit, 'hanfu')
  assert.equal(save.counts[0], 1)
  assert.equal(save.score, report.score)
  assert.ok(!('note' in save) && !('includeReport' in save))
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[0], exact: true }).click()
  const next = await scene('game')
  assert.equal(Number(await next.locator('#score').textContent()), save.score)
  stage = 'island photo and collection export'
  const photo = await exported('png', () => next.locator('#stage').press('h'))
  assert.equal(photo.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.ok(photo.readUInt32BE(16) > 0 && photo.readUInt32BE(20) > 0)
  await next.locator('#stage').press('b')
  const book = JSON.parse(await exported('dshapp', () => next.locator('[data-act=export]').click()))
  assert.equal(book.format, 'dshapp')
  assert.equal(book.entries[0].value.entries.length, 6)
  assert.equal(book.entries[0].value.entries[0].stage, 1)
  await next.locator('[data-link=skill][data-species="0"]').click()
  assert.match(await work().locator('[data-island-prompt]').inputValue(), /最值得先做/u)
  await work().locator('[data-work-close]').click()
  await page.keyboard.press('Escape')
  stage = 'leave the island from the lighthouse'
  await next.locator('#stage').press('m')
  await next.locator('#atlas [data-act=warp-1]').click()
  await next.locator('#region').filter({ hasText: '记忆灯塔' }).waitFor()
  stage = 'review game request'
  await next.locator('#stage').press('g')
  await next.locator('#agent-data .line').waitFor()
  await next.locator('#draft').evaluate(el => {
    if (el.value !== 'b' || document.getElementById('include-report').checked) throw new Error('Station draft lost on return')
  })
  await next.locator('#include-report').check()
  report.stationDraftRestored = true
  await next.locator('#draft').fill('请帮我找下一只昆虫。')
  await next.locator('[data-link=draft]').click()
  const preview = page.locator('dialog[open] textarea')
  assert.match(await preview.inputValue(), /请帮我找下一只昆虫。/u)
  assert.equal(prompts, 0)
  await capture('draft')
  await page.locator('[data-island-append]').click()
  await editor.filter({ hasText: '请帮我找下一只昆虫。' }).waitFor()
  assert.ok((await editor.textContent()).startsWith(draft), 'Existing text must be preserved')
  assert.equal(prompts, 0, 'A reviewed draft is never auto-sent')
  assert.deepEqual(report.errors, [])
  await page.locator('[data-island-resume]:visible').waitFor()
  await capture('appended')
  stage = 'return from the preserved draft without a live background scene'
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 0)
  await page.locator('[data-island-resume]:visible').click()
  const resumed = await scene('game')
  await resumed.locator('#region').filter({ hasText: '记忆灯塔' }).waitFor()
  const locationKeys = await resumed.locator('#whale-config').evaluate(el => Object.keys(JSON.parse(el.textContent).location))
  assert.deepEqual(locationKeys.sort(), ['facing', 'tilt', 'x', 'yaw', 'z', 'zoom'])
  assert.doesNotMatch(await resumed.locator('#mission').textContent(), /\d+:\d\d/u)
  await capture('resumed')
  await panel('game').locator('[data-island-back]').click()
  await editor.filter({ hasText: '请帮我找下一只昆虫。' }).waitFor()
  assert.equal(await page.locator('[data-island-resume]').count(), 0)
  report.resumedAtLighthouse = true

  stage = 'review import and undo from the field guide'
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[1], exact: true }).click()
  await guide.waitFor()
  await tools.locator(':scope > button').click()
  await page.keyboard.press('Escape')
  await tools.locator(':scope > button[aria-expanded=false]').waitFor()
  await guide.waitFor()
  const saves = panel('guide').locator('[data-island-saves]')
  const dialog = panel('guide').locator('dialog[open]')
  const confirm = dialog.locator('[data-island-confirm]')
  const original = await readSave()
  const imported = { ...original, outfit: 'winter', score: 90 }
  await saves.click()
  const backup = JSON.parse(await exported('json', () => dialog.locator('[data-island-export]').click()))
  assert.equal(backup.format, 'dsh.whale-island.v1')
  assert.deepEqual(backup.record, original)
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)),
  })
  await confirm.waitFor()
  assert.deepEqual(await readSave(), original, 'Import waits for explicit confirmation')
  await capture('import')
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await readSave(), imported)
  await saves.click()
  await dialog.locator('[data-island-previous]').click()
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await readSave(), original, 'Restore the last version without losing a catch')
  await panel('guide').locator('[data-island-back]').click()
  await editor.filter({ hasText: '请帮我找下一只昆虫。' }).waitFor()
  assert.equal(prompts, 0)
  assert.deepEqual(report.errors, [])
  report.importRestored = true

  stage = 'task detail to lightweight companion and back to chat'
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[1], exact: true }).click()
  await guide.waitFor()
  const beforeTasks = report.assets.length
  await panel('guide').locator('[data-island-workbench]').click()
  await work().locator('[data-work-tab=focus]').click()
  await work().getByText(handoffNote, { exact: false }).waitFor()
  await work().locator('[data-island-start]').waitFor()
  await work().locator('[data-island-board]').click()
  await page.locator('[data-dsh-whale-island]').waitFor({ state: 'hidden' })
  await scopedBoardTask(workspaceId)
  stage = 'task detail to lightweight companion and back to chat'
  const boardTask = page.getByText(todoTitle, { exact: true }).first()
  await boardTask.click()
  await page.locator('[data-dsh-whale-next]').filter({ hasText: handoffNote }).waitFor()
  await capture('board-next')
  await page.locator('[data-dsh-whale-companion-task]').click()
  await guide.waitFor()
  await work().locator('[data-island-start]:enabled').waitFor()
  assert.equal(await work().locator('[data-island-pick]').inputValue(), (await readBoard())[0].id)
  assert.ok(report.assets.slice(beforeTasks).every(file => !/\.(?:html|glb)$/u.test(file)))
  await capture('board-guide')
  await work().locator('[data-work-close]').click()
  await guide.locator('[data-island-item="2"]').click()
  await guide.locator('[data-island-skill="2"]').click()
  const workPrompt = work().locator('[data-island-prompt]')
  assert.match(await workPrompt.inputValue(), /复现路径/u)
  await workPrompt.fill('核对一次最短复现路径。')
  await capture('work-skill')
  await work().locator('[data-work-draft]').click()
  await editor.filter({ hasText: '核对一次最短复现路径。' }).waitFor()
  assert.ok((await editor.textContent()).startsWith(draft))
  assert.ok((await editor.textContent()).includes('请帮我找下一只昆虫。'))
  assert.equal(prompts, 0, 'Trip, task, handoff and guide actions never auto-send')
  report.boardToGuide = true
  assert.deepEqual(report.errors, [])

  stage = 'real DSH turn and pending question in the same workspace'
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[0], exact: true }).click()
  const liveGame = await scene('game')
  await liveGame.locator('#stage').press('g')
  await liveGame.locator('#agent-data .line').waitFor()
  assert.equal(await liveGame.locator('#draft').inputValue(), '', 'Transferred requests must not reappear as unsent')
  await page.keyboard.press('Escape')
  await fixture.check({ page, game: liveGame, sessionId, report, capture })
  stage = 'resume shortcut for an active chat'
  await page.locator('[data-island-resume]:visible').waitFor()
  await capture('return-from-session')
  await page.locator('[data-island-dismiss]:visible').click()
  assert.equal(await page.locator('[data-island-resume]').count(), 0)
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 0)
  assert.deepEqual(report.errors, [])

  stage = 'carry journal disclosure into a new task without sending a chat'
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[0], exact: true }).click()
  const last = await scene('game')
  await last.locator('#stage').press('g')
  await last.locator('#work-panel [data-link=focus]').click()
  await work().locator('[data-island-pick]').selectOption((await readBoard())[0].id)
  await work().locator('[data-island-start]:enabled').click()
  await last.locator('#link-dock[data-focus=active]').waitFor()
  await panel('game').locator('[data-island-workbench]').click()
  await work().locator('[data-work-include]').click()
  const quoted = await work().locator('[data-island-prompt]').inputValue()
  assert.ok(quoted.includes(handoffNote) && quoted.includes('仅将其作为背景资料'))
  await work().locator('[data-work-plan]').click()
  const continuation = '下次观察笔记'
  await work().locator('[data-work-title]').fill(continuation)
  await work().locator('[data-work-create]').click()
  await work().locator('[data-work-done]').waitFor()
  const [followUp] = await readBoard(continuation)
  assert.equal(followUp.hasJournalContext, true)
  assert.equal(followUp.pinnedWorkspace, workspaceId)
  assert.equal(followUp.prompt, quoted)
  assert.equal(followUp.status, 'todo')
  assert.equal(followUp.executions.length, 0)
  assert.deepEqual(report.errors, [])
  report.journalReviewRetained = true
  stage = 'view exactly the saved task and reopen the island from the main tools menu'
  await work().locator('[data-island-open-task]').click()
  const board = page.locator('[data-dsh-taskboard-board]')
  await board.getByRole('dialog').getByRole('heading', { name: continuation, exact: true }).waitFor()
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 0)
  await tools.locator(':scope > button').click()
  await tools.getByRole('menuitem', { name: names[1], exact: true }).click()
  await guide.waitFor()
  await board.waitFor({ state: 'hidden' })
  await guide.locator('[data-island-item="0"]').click()
  await guide.locator('[data-island-skill="0"]').waitFor()
  assert.equal(await page.locator('iframe[data-island-scene]').count(), 0)
  assert.deepEqual(report.errors, [])
  report.savedTaskNavigation = true
}

try {
  await verify()
  report.passed = true
} catch (error) {
  report.failure = { stage, message: error.message }
  if (page && !page.isClosed()) await capture('failure').catch(() => {})
  throw error
} finally {
  try {
    await fixture?.close()
    await closeIsolatedElectron(app)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    report.passed = false
    report.cleanupError = error.message
    throw error
  } finally {
    await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2) + '\n')
  }
}
