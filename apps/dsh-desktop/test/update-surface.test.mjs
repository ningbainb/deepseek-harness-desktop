import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { chromium } from 'playwright'
import { createWindowChromeScript } from '../src/window-chrome.mjs'

import {
  applyUpdateSurface,
  createDesktopUpdateTriggerGuardScript,
  createUpdateSurfaceScript,
  installUpdateSurface,
  UPDATE_SURFACE_CSS,
} from '../src/update-surface.mjs'

test('update surface is an accessible Harness-themed dialog driven by desktop update state', () => {
  const script = createUpdateSurfaceScript()
  assert.match(UPDATE_SURFACE_CSS, /--dsw-alias-bg-base/u)
  assert.match(UPDATE_SURFACE_CSS, /--dsw-alias-button-info-fill/u)
  assert.match(UPDATE_SURFACE_CSS, /backdrop-filter: blur\(10px\)/u)
  assert.match(script, /role', 'dialog'/)
  assert.match(script, /aria-modal', 'true'/)
  assert.match(script, /getUpdateStatus/)
  assert.match(script, /onUpdateStatus/)
  assert.match(script, /installUpdate/)
  assert.match(script, /updates\.channel\.manage/)
  assert.match(script, /getUpdateChannel/)
  assert.match(script, /setUpdateChannel/)
  assert.match(script, /getUpdateDownloadRoute/)
  assert.match(script, /setUpdateDownloadRoute/)
  assert.match(script, /自动（按地区优选）/)
  assert.match(script, /加速线路（CDN）/)
  assert.match(script, /稳定版 Stable/)
  assert.match(script, /切换到稳定通道不会自动降级/)
  assert.match(script, /前往 GitHub 下载/)
  assert.match(script, /加入用户群/)
  assert.match(script, /稍后更新/)
  assert.match(script, /如果 GitHub 下载速度较慢，可以加入用户交流群/)
  assert.match(script, /helpAction\('downloads'\)/)
  assert.match(script, /helpAction\('community'\)/)
  assert.match(script, /重启并安装/)
  assert.match(script, /正在启动更新程序/)
  assert.match(script, /下载源.*value\.source/u)
  assert.match(script, /checkForUpdates\(\)\.catch\(\(\) => \{\}\)/u)
  assert.match(script, /dismissUpdate\?\.\(\)\.catch\(\(\) => \{\}\)/u)
  assert.match(script, /installUpdate\(\)\.catch\(\(\) => \{\}\)\.finally/u)
})

test('the update card contains keyboard focus through progress updates and returns it to Help', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<button id="outside">Background</button>')
  await page.evaluate(() => {
    window.dshDesktop = {
      getUpdateStatus: async () => ({}),
      onUpdateStatus: callback => { window.reportUpdate = callback },
      getContract: () => new Promise(resolve => { window.enableChannel = () => resolve({ capabilities: ['updates.channel.manage'] }) }),
      getUpdateChannel: async () => ({ channel: 'stable' }),
      setUpdateChannel: async () => {},
      helpAction: async () => window.reportUpdate({ phase: 'checking', visible: true }),
      dismissUpdate: async () => {},
    }
  })
  await page.evaluate(createWindowChromeScript({ showHelpMenu: true }))
  await page.addStyleTag({ content: UPDATE_SURFACE_CSS })
  await page.evaluate(createUpdateSurfaceScript())
  const help = page.getByRole('button', { name: '帮助' })
  await help.click()
  await page.getByRole('menuitem', { name: '检查更新' }).click()
  const dialog = page.getByRole('dialog')
  const close = dialog.getByRole('button', { name: '关闭更新窗口' })
  const later = dialog.locator('[data-action="later"]')
  const focused = locator => locator.evaluate(element => element === document.activeElement)
  assert.equal(await focused(close), true)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await focused(later), true)
  await page.keyboard.press('Tab')
  assert.equal(await focused(close), true)
  await page.keyboard.press('Tab')
  assert.equal(await focused(later), true)
  await page.evaluate(() => window.enableChannel())
  await close.focus()
  await page.keyboard.press('Tab')
  assert.equal(await focused(dialog.locator('#dsh-update-channel')), true)
  await page.keyboard.press('Tab')
  assert.equal(await focused(later), true)
  await page.evaluate(() => window.reportUpdate({ phase: 'ready', visible: true }))
  assert.equal(await focused(later), true)
  await dialog.locator('[data-action="install"]').evaluate(button => { button.disabled = true })
  await page.keyboard.press('Tab')
  assert.equal(await focused(close), true)
  await page.evaluate(() => window.reportUpdate({ phase: 'installing', visible: true }))
  await page.keyboard.press('Tab')
  assert.equal(await focused(close), true)
  await page.locator('#outside').focus()
  await page.keyboard.press('Shift+Tab')
  assert.equal(await focused(close), true)
  await page.evaluate(() => {
    const nested = document.createElement('dialog')
    nested.innerHTML = '<button>Nested control</button>'
    document.querySelector('.dsh-update-panel').append(nested)
    nested.showModal()
    window.reportUpdate({ phase: 'current', visible: true })
  })
  assert.equal(await focused(page.getByRole('button', { name: 'Nested control' })), true)
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), true)
  assert.equal(await focused(close), true)
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), false)
  assert.equal(await focused(help), true)
})

test('choosing Later keeps a ready update hidden after the controller confirms dismissal', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<button>Workspace</button>')
  await page.evaluate(() => {
    window.dshDesktop = {
      getUpdateStatus: async () => ({ phase: 'idle', visible: false }),
      onUpdateStatus: listener => { window.reportUpdate = listener },
      dismissUpdate: async () => window.reportUpdate({ phase: 'ready', visible: false }),
    }
  })
  await page.evaluate(createUpdateSurfaceScript())
  await page.getByRole('button', { name: 'Workspace' }).focus()
  // The RC1 file drop guard checks the whole document, including hidden roots.
  const modal = page.locator('[role="dialog"][aria-modal="true"]')
  assert.equal(await modal.count(), 0)
  await page.evaluate(() => window.reportUpdate({ phase: 'ready', visible: true }))
  const dialog = page.getByRole('dialog')
  assert.equal(await modal.count(), 1)
  await dialog.getByRole('button', { name: '稍后更新' }).click()
  assert.equal(await dialog.isVisible(), false)
  assert.equal(await modal.count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Workspace' }).evaluate(el => el === document.activeElement), true)
  await page.evaluate(() => window.reportUpdate({ phase: 'ready', visible: true }))
  assert.equal(await dialog.getByRole('button', { name: '重启并安装' }).isVisible(), true)
})

test('desktop owns the sidebar download trigger across plugin replacement', async () => {
  const script = createDesktopUpdateTriggerGuardScript()
  let clickListener
  let checks = 0
  let prevented = false
  let propagationStopped = false
  let immediatePropagationStopped = false

  class FakeElement {
    constructor(attributes = {}) {
      this.attributes = new Map(Object.entries(attributes))
    }

    closest(selector) {
      if (selector.includes('#dsh-desktop-update-surface') && !selector.includes('button')) return null
      return selector.includes('button') ? this : null
    }

    getAttribute(name) { return this.attributes.get(name) ?? null }
    setAttribute(name, value) { this.attributes.set(name, String(value)) }
  }

  class FakeMutationObserver {
    constructor(callback) { this.callback = callback }
    observe() {}
    disconnect() {}
  }

  const document = {
    documentElement: new FakeElement(),
    querySelectorAll: () => [],
    addEventListener: (name, listener, capture) => {
      if (name === 'click' && capture === true) clickListener = listener
    },
    removeEventListener: () => {},
  }
  const window = {
    dshDesktop: {
      checkForUpdates: async () => { checks += 1 },
    },
  }
  vm.runInNewContext(script, { document, Element: FakeElement, MutationObserver: FakeMutationObserver, window })
  assert.equal(typeof clickListener, 'function')

  // Simulate a newly installed plugin replacing and re-rendering the old
  // trigger after the Desktop guard was already mounted.
  const replacement = new FakeElement({
    'data-dsh-update-entry': 'plugin',
    'aria-label': '检查插件更新',
  })
  clickListener({
    target: replacement,
    preventDefault: () => { prevented = true },
    stopPropagation: () => { propagationStopped = true },
    stopImmediatePropagation: () => { immediatePropagationStopped = true },
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(checks, 1)
  assert.equal(prevented, true)
  assert.equal(propagationStopped, true)
  assert.equal(immediatePropagationStopped, true)
  assert.equal(replacement.getAttribute('data-dsh-desktop-update-trigger'), 'true')
  assert.equal(replacement.getAttribute('aria-label'), '检查桌面版更新')
  assert.equal(replacement.getAttribute('title'), '检查桌面版更新')
})

test('update surface applies CSS before mounting and follows navigation', async () => {
  const calls = []
  const listeners = new Map()
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async (css, options) => calls.push(['css', css, options]),
    executeJavaScript: async (script, userGesture) => {
      calls.push(['script', script, userGesture])
      return true
    },
    on: (name, listener) => listeners.set(name, listener),
    removeListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name)
    },
  }
  assert.equal(await applyUpdateSurface({ webContents }), true)
  assert.deepEqual(calls.map((entry) => entry[0]), ['css', 'script', 'script'])
  assert.deepEqual(calls[0][2], { cssOrigin: 'author' })
  assert.equal(calls[1][2], true)
  assert.equal(calls[2][2], true)

  const dispose = installUpdateSurface({ browserWindow: { webContents } })
  assert.equal(typeof listeners.get('did-finish-load'), 'function')
  dispose()
  assert.equal(listeners.has('did-finish-load'), false)
})
