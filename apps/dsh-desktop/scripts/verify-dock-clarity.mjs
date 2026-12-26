import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale, visitDockDestination } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = resolve(import.meta.dirname, '..')
const baseline = process.argv.includes('--baseline')
const output = resolve(process.argv.find(argument => argument.startsWith('--output='))?.slice(9) ?? join(tmpdir(), 'dsh-dock-clarity'))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-dock-clarity-'))
const home = join(temporary, 'home')
const userData = join(temporary, 'user-data')
const destinationIds = ['control-center', 'models', 'value-mode', 'personal-prompt', 'describe-image', 'usage', 'sessions',
  'plugins-hub', 'plugin-options', 'skills', 'qqbot', 'appearance', 'particle-theme', 'backup', 'recovery'].map(id => `${id}-tab`)
const errors = []
const samples = []
let installedWorkbench
let app, main, dock, failure

async function verifyInstalledWorkbench(main) {
  const { members, name } = JSON.parse(await readFile(new URL('../../../packages/dsh-ningbainbdsh/catalog.json', import.meta.url), 'utf8'))
  const panel = main.locator('[data-plugin-panel]')
  const listed = panel.locator('[data-plugin-package]')
  const inventory = new Map(members.map(member => [member.name, member]))
  const launcher = '@linxin666/dsh-desktop-launcher'
  const openLauncher = panel.locator(`[data-plugin-package="${launcher}"] button[aria-describedby]:not([role="switch"])`)
  await openLauncher.waitFor({ state: 'visible', timeout: 90_000 })
  const rows = await listed.evaluateAll(items => items.map(item => {
    const title = item.querySelector('button[aria-describedby]:not([role="switch"])')
    const descriptionId = title?.getAttribute('aria-describedby')
    return {
      name: item.dataset.pluginPackage,
      title: title?.textContent,
      description: descriptionId && document.getElementById(descriptionId)?.textContent,
    }
  }))
  await writeFile(join(output, 'native-installed-workbench.json'), JSON.stringify(rows, null, 2) + '\n')
  for (const id of ['@ningbainb/dsh-desktop-client-hmr', '@ningbainb/dsh-desktop-compat', launcher,
    '@ningbainb/dsh-desktop-repair', '@linxin666/dsh-liangshen', '@ningbainb/dsh-live-stats']) {
    assert.ok(rows.some(row => row.name === id), 'installed list must exercise ' + id)
  }
  assert.equal(rows.find(row => row.name === name)?.title, 'ningbainbdsh', 'the suite has its own product title')
  for (const row of rows) {
    const component = inventory.get(row.name)
    if (!component) {
      if (row.name !== name) assert.doesNotMatch(row.description ?? '', /^ningbainbdsh · /u)
      continue
    }
    assert.equal(row.title, component.displayName.zh, row.name + ' should display its localized name')
    assert.equal(row.description, 'ningbainbdsh · ' + component.description.zh, row.name + ' should identify the suite')
  }
  await panel.locator('[data-plugin-package="@ningbainb/dsh-desktop-client-hmr"]').evaluate(card => card.scrollIntoView({ block: 'start' }))
  await main.screenshot({ path: join(output, 'native-installed-workbench.png'), animations: 'disabled' })
  await openLauncher.click()
  const detail = panel.locator(`[data-plugin-detail="${launcher}"]`)
  await detail.getByRole('heading', { name: inventory.get(launcher).displayName.zh, exact: true }).waitFor()
  assert.equal((await detail.locator('[data-plugin-name]').innerText()).trim(), launcher, 'the original package identity remains available in details')
  await main.screenshot({ path: join(output, 'native-launcher-detail.png'), animations: 'disabled' })
  return { members: rows.filter(row => inventory.has(row.name)).length, detail: launcher }
}

try {
  await Promise.all([mkdir(output, { recursive: true }), mkdir(home), mkdir(userData)])
  await writeFile(join(home, 'cordis.patch.yml'), '- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n')
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  app = await electron.launch({ executablePath: process.env.DSH_DESKTOP_E2E_EXECUTABLE || electronPath,
    args: process.env.DSH_DESKTOP_E2E_EXECUTABLE ? [] : [join(appDir, 'src/main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_DESKTOP_OPEN_EXTENSIONS: '1' } })
  await useChineseFixtureLocale(app)
  main = await app.firstWindow()
  await dismissFirstRunModelChooserWhenShown(main)
  await main.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
  for (let attempt = 0; attempt < 240; attempt++) {
    dock = app.windows().find(page => page.url().includes('/extensions.html'))
    if (dock) break
    await main.waitForTimeout(250)
  }
  assert.ok(dock, 'the real Extension Dock window must open')
  dock.on('pageerror', error => errors.push(error.message))
  await dock.locator('#plugins-hub-tab').click()
  await dock.waitForFunction(() => Number(document.querySelector('#native-count')?.textContent) > 0, undefined, { timeout: 120_000 })
  const nativeDock = await app.browserWindow(dock)
  if (!baseline) {
    assert.equal(await dock.locator('#native-plugin-grid *').count(), 0, 'the collapsed native inventory should allocate no cards')
    const suite = dock.locator('#workbench-suite')
    await suite.locator(':scope > summary').click()
    await suite.locator('option[value="@ningbainb/dsh-ssh"]').waitFor({ state: 'attached' })
    await suite.locator('select').selectOption('@ningbainb/dsh-ssh')
    assert.match(await suite.locator('output').innerText(), /@ningbainb\/dsh-ssh/)
    await suite.locator('output button').waitFor({ state: 'visible' })
    assert.equal(await suite.locator('option[value="@linxin666/dsh-skins"]').count(), 0)
    await suite.screenshot({ path: join(output, 'ningbainbdsh.png'), animations: 'disabled' })
    await suite.locator(':scope > summary').click()
  }

  const capture = async (theme, width, height) => {
    await nativeDock.evaluate((window, size) => window.setSize(size.width, size.height), { width, height })
    await dock.waitForFunction(expected => document.documentElement.dataset.dshDesktopTheme === expected, theme, { timeout: 60_000 })
    const visited = new Set()
    for (const destination of destinationIds) {
      const button = dock.locator(`#${destination}`)
      if (await button.getAttribute('data-native-page')) await dock.locator('#models-tab').click()
      else await visitDockDestination(dock, destination)
      if (destination === 'plugins-hub-tab' && !baseline) {
        const rows = dock.locator('#plugins-home .dock-destination')
        await rows.last().waitFor({ state: 'visible' })
        assert.equal(await rows.count(), 4, 'plugin destinations remain directly available')
        const geometry = await rows.evaluateAll(buttons => buttons.map(button => {
          const bounds = button.getBoundingClientRect()
          const icon = button.querySelector('.dock-destination-icon')?.getBoundingClientRect()
          return { rowFits: bounds.left >= 0 && bounds.right <= innerWidth && bounds.height >= 56,
            iconFits: icon?.width === 42 && icon.top >= bounds.top && icon.bottom <= bounds.bottom }
        }))
        assert.ok(geometry.every(row => row.rowFits && row.iconFits), JSON.stringify(geometry))
      }
      await dock.locator(`#${destination}`).hover()
      await dock.waitForTimeout(300)
      const sample = await dock.evaluate(ids => {
        const sidebar = document.querySelector('.settings-sidebar')
        const style = getComputedStyle(sidebar)
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const context = canvas.getContext('2d', { willReadFrequently: true })
        const rgba = color => {
          context.clearRect(0, 0, 1, 1)
          context.fillStyle = color
          context.fillRect(0, 0, 1, 1)
          return [...context.getImageData(0, 0, 1, 1).data]
        }
        const luminance = channels => channels.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
          .reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0)
        const sidebarColor = rgba(style.backgroundColor)
        const rows = ids.map(id => {
          const button = document.getElementById(id)
          const bounds = button.getBoundingClientRect()
          const rowStyle = getComputedStyle(button)
          const rowColor = rgba(rowStyle.backgroundColor)
          const background = luminance(rowColor.slice(0, 3).map((channel, index) =>
            channel * rowColor[3] / 255 + sidebarColor[index] * (1 - rowColor[3] / 255)))
          const foreground = luminance(rgba(rowStyle.color).slice(0, 3))
          return { id, visible: bounds.height > 0, insideViewport: bounds.top >= 0 && bounds.bottom <= innerHeight,
            height: bounds.height, fontSize: Number.parseFloat(rowStyle.fontSize), transform: rowStyle.transform,
            top: bounds.top, bottom: bounds.bottom,
            foreground: rowStyle.color, background: rowStyle.backgroundColor,
            contrast: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) }
        })
        return { theme: document.documentElement.dataset.dshDesktopTheme, width: innerWidth, height: innerHeight,
          backdrop: style.backdropFilter, background: style.backgroundColor, opacity: sidebarColor[3] / 255, rows,
          sidebarBorder: style.borderRightWidth,
          activeNavigation: (() => {
            const active = document.querySelector('.settings-sidebar button.tab.active')
            const inactive = document.querySelector('.settings-sidebar button.tab:not(.active)')
            const selectedStyle = getComputedStyle(active)
            return { shadow: selectedStyle.boxShadow, border: selectedStyle.borderLeftWidth,
              weight: selectedStyle.fontWeight, background: selectedStyle.backgroundColor,
              inactiveBackground: getComputedStyle(inactive).backgroundColor }
          })(),
          framedSections: [...document.querySelectorAll('.panel.active, .native-card, .native-masthead, .native-controls, .native-metrics, .native-card-footer')]
            .filter(element => element.getClientRects().length > 0)
            .filter(element => ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth']
              .some(property => Number.parseFloat(getComputedStyle(element)[property]) > 0))
            .map(element => element.className),
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
          sidebarOverflow: sidebar.scrollWidth > sidebar.clientWidth,
          translucentPanels: [...document.querySelectorAll('.settings-sidebar, .content-toolbar, .native-card, .list, .dock-search input')]
            .filter(element => element.getClientRects().length > 0)
            .filter(element => getComputedStyle(element).backdropFilter !== 'none').length }
      }, [destination])
      assert.equal(sample.horizontalOverflow, false)
      assert.equal(sample.rows.length, 1)
      assert.ok(sample.rows.every(row => row.visible), 'all existing destinations remain available')
      if (!baseline) {
        assert.equal(sample.backdrop, 'none')
        assert.equal(sample.sidebarOverflow, false, 'sidebar navigation has no horizontal overflow')
        assert.equal(sample.translucentPanels, 0)
        assert.equal(sample.opacity, 1, 'sidebar has an opaque surface')
        assert.equal(sample.sidebarBorder, '0px', 'sidebar does not draw a region partition')
        assert.equal(sample.activeNavigation.shadow, 'none', 'selection does not draw an inset rail')
        assert.equal(sample.activeNavigation.border, '0px')
        assert.ok(Number(sample.activeNavigation.weight) >= 600)
        assert.notEqual(sample.activeNavigation.background, sample.activeNavigation.inactiveBackground, 'selection remains distinguishable without a rail')
        assert.deepEqual(sample.framedSections, [], 'chapter surfaces do not recreate card frames')
        assert.ok(sample.rows.every(row => row.contrast >= 4.5), JSON.stringify(sample.rows))
        assert.ok(sample.rows.every(row => row.transform === 'none'), 'navigation never lifts on hover')
        assert.ok(sample.rows.every(row => row.insideViewport), `all destinations fit default and compact Dock sizes: ${JSON.stringify(sample.rows)}`)
      }
      samples.push(sample)
      visited.add(sample.rows[0].id)
      await dock.screenshot({ path: join(output, `${theme}-${width}-${destination}.png`) })
    }
    assert.equal(visited.size, 15)
    assert.deepEqual([...visited], destinationIds, 'every retained destination remains clickable through its visible group')
  }

  const selectTheme = async (label, theme) => {
    await main.bringToFront()
    await main.getByRole('button', { name: '账号菜单', exact: true }).click()
    await main.getByRole('menuitem', { name: /^设置/u }).click()
    const settings = main.locator('[role="dialog"].dsh-desktop-settings-window:visible').last()
    await settings.getByRole('button', { name: label, exact: true }).click()
    await main.waitForFunction(expected => document.body.hasAttribute('data-ds-dark-theme') === (expected === 'dark'), theme)
    await main.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
    await dock.bringToFront()
  }
  await selectTheme('浅色', 'light')
  await capture('light', 960, 680)
  await selectTheme('深色', 'dark')
  await capture('dark', 960, 680)
  await capture('dark', 800, 600)
  await dock.locator('#recovery-tab').click()
  await dock.locator('#recovery').waitFor({ state: 'visible' })
  const search = dock.locator('#dock-search')
  await search.fill('皮肤')
  assert.equal(await dock.locator('.settings-sidebar > nav:visible').count(), 0, 'search hides every primary and secondary group')
  const skinResult = dock.locator('#dock-search-results').getByRole('button', { name: '皮肤与壁纸', exact: true })
  assert.equal(await skinResult.isVisible(), true)
  await search.fill('')
  assert.deepEqual(await dock.locator('.settings-sidebar > nav:visible').evaluateAll(items => items.map(item => item.dataset.tabGroup ?? 'primary')),
    ['primary', 'desktop-settings', 'desktop-settings'])
  await visitDockDestination(dock, 'skills-tab')
  await dock.locator('#skills').waitFor({ state: 'visible' })
  await visitDockDestination(dock, 'plugins-hub-tab')
  await dock.locator('#plugins-home [data-open-dock-tab="market-tab"]').waitFor({ state: 'visible' })
  const navigation = dock.locator('#models-tab')
  await navigation.focus()
  if (!baseline) assert.ok(await navigation.evaluate(element => Number.parseFloat(getComputedStyle(element).outlineWidth)) >= 2)
  await dock.keyboard.press('Enter')
  await dock.locator('#models-tab[aria-selected="true"]').waitFor()
  await search.focus()
  if (!baseline) assert.ok(await search.evaluate(element => Number.parseFloat(getComputedStyle(element).outlineWidth)) >= 2)
  if (!baseline) {
    await dock.locator('#plugins-hub-tab').click()
    const suite = dock.locator('#workbench-suite')
    await suite.locator(':scope > summary').click()
    await suite.locator('select').selectOption('@ningbainb/dsh-ssh')
    const ssh = main.locator('[data-dsh-ssh-view]')
    await ssh.waitFor({ state: 'attached', timeout: 60_000 })
    await suite.locator('output button').click()
    await ssh.waitFor({ state: 'visible', timeout: 45_000 })
    await ssh.getByRole('button', { name: /^(关闭|Close)$/u }).click()
    await main.getByRole('button', { name: /打开拓展坞|Open Extension Dock/u }).click()
    await dock.locator('#plugins-hub-tab').click()
    await dock.locator('#plugins-home').getByRole('button', { name: /^已安装\s/u }).click()
    installedWorkbench = await verifyInstalledWorkbench(main)
  }
  assert.deepEqual(errors, [])
  await writeFile(join(output, 'result.json'), JSON.stringify({ baseline, mode: 'isolated-windows-electron', samples, installedWorkbench, errors }, null, 2) + '\n')
  console.log(JSON.stringify({ passed: true, baseline, output, samples }))
} catch (error) {
  failure = error
  await dock?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  await main?.screenshot({ path: join(output, 'main-failure.png') }).catch(() => {})
  console.error((await readFile(join(userData, 'logs/runtime.log'), 'utf8').catch(() => '')).slice(-2500))
  throw error
} finally {
  try { await closeIsolatedElectron(app) } catch (error) { throw new AggregateError([failure, error].filter(Boolean), 'Dock clarity cleanup failed') }
  await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
