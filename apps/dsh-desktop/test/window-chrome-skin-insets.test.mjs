import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { SETTINGS_WINDOW_CSS, createSettingsWindowScript } from '../src/settings-window.mjs'
import { syncWindowChromeSkinInsets, markWindowChromeViewportRoot, WINDOW_CHROME_CSS, createWindowChromeScript } from '../src/window-chrome.mjs'
import { createStarPromptSurfaceScript, STAR_PROMPT_CSS } from '../src/star-prompt.mjs'

test('native narrow sidebar and its mask remain clickable above the legacy backdrop', async context => {
  const browser = await chromium.launch({ headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 724, height: 541 } })
  await page.setContent(`<html data-dsh-desktop-window-chrome="true"><body style="margin:0">
    <div id="root"><div data-dsh-frame data-sidebar-drawer>
      <div data-sidebar-mask style="position:absolute;inset:0;z-index:70"></div>
      <div style="position:absolute;inset:0 auto 0 0;width:280px;z-index:71">
        <button type="button">Account menu</button>
      </div>
    </div></div>
    <style>[data-dsh-frame]:not([data-sidebar-collapsed])::after {
      content:"";position:fixed;inset:0;z-index:1050;background:rgb(0 0 0 / 24%);
    }</style>
  </body></html>`)
  const account = page.getByRole('button', { name: 'Account menu' })
  await account.evaluate(button => button.addEventListener('click', () => { button.dataset.opened = 'true' }))
  const mask = page.locator('[data-sidebar-mask]')
  await mask.evaluate(element => element.addEventListener('click', () => { element.dataset.dismissed = 'true' }))
  const frame = page.locator('[data-dsh-frame]')
  assert.equal(await frame.evaluate(element => getComputedStyle(element, '::after').content), '""')
  await page.addStyleTag({ content: WINDOW_CHROME_CSS })
  await account.click()
  assert.equal(await account.getAttribute('data-opened'), 'true')
  await mask.click({ position: { x: 500, y: 100 } })
  assert.equal(await mask.getAttribute('data-dismissed'), 'true')
  await mask.evaluate(element => element.remove())
  assert.equal(await frame.evaluate(element => getComputedStyle(element, '::after').content), '""')
})

test('narrow direct and RC1 wrapped settings portals stay above a drawer and below their own menus', async context => {
  const browser = await chromium.launch({ headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 724, height: 541 } })
  for (const wrapped of [false, true]) {
    const portal = content => wrapped ? '<div data-document-portal style="display:contents">' + content + '</div>' : content
    await page.setContent(`<html data-dsh-desktop-window-chrome="true"><body style="margin:0">
      <div id="root"><aside style="position:fixed;inset:0 auto 0 0;width:320px;z-index:1100">Workspace</aside></div>
      ${portal(`<div class="dsh-desktop-settings-layer" style="position:absolute;inset:0;z-index:1000">
        <section role="dialog" class="dsh-desktop-settings-window" data-shortcut-modal="settings"
          style="--dsh-settings-window-x:10px;--dsh-settings-window-y:10px;--dsh-settings-window-width:600px;--dsh-settings-window-height:435px">
          <nav><button type="button">Appearance</button></nav>
        </section></div>`)}
      ${portal('<div data-menu-popup hidden style="position:fixed;left:12px;top:48px;z-index:1100"><button role="menuitem">Open</button></div>')}
    </body></html>`)
    await page.addStyleTag({ content: SETTINGS_WINDOW_CSS + WINDOW_CHROME_CSS })
    const overlay = page.locator('.dsh-desktop-settings-layer')
    assert.equal(await overlay.evaluate(el => getComputedStyle(el).position), 'fixed')
    assert.ok(await page.locator('nav').evaluate(el => el.clientWidth > 500))
    const appearance = page.getByRole('button', { name: 'Appearance' })
    await appearance.evaluate(el => el.addEventListener('click', () => { document.querySelector('[data-menu-popup]').hidden = false }))
    await appearance.click({ timeout: 2000 })
    await page.getByRole('menuitem', { name: 'Open' }).click({ timeout: 2000 })
    assert.equal(await page.locator('#root').evaluate(el => el.classList.contains('dsh-desktop-modal-layer')), false)
  }
})

test('stream updates never rescan history and replaced RC1 settings portals retain one set of handles', async context => {
  const browser = await chromium.launch({ headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<main id="messages"></main>')
  await page.addStyleTag({ content: SETTINGS_WINDOW_CSS + WINDOW_CHROME_CSS })
  await page.evaluate(() => {
    window.dshDesktop = {
      getSettingsWindowBounds: async () => undefined,
      setSettingsWindowBounds: async () => {},
      settingsOpened: async () => { window.opened++ },
    }
    window.opened = window.documentScans = 0
    const query = document.querySelectorAll.bind(document)
    document.querySelectorAll = selector => {
      if (selector === '[role="dialog"]') window.documentScans++
      return query(selector)
    }
  })
  await page.evaluate(createSettingsWindowScript())
  const result = await page.evaluate(async () => {
    const append = async () => {
      const messages = document.getElementById('messages')
      for (let i = 0; i < 120; i++) {
        const line = document.createElement('p')
        line.textContent = 'Chunk ' + i
        messages.append(line)
        await Promise.resolve()
      }
    }
    await append()
    const make = () => {
      const portal = document.createElement('div')
      portal.setAttribute('data-document-portal', '')
      portal.style.display = 'contents'
      portal.innerHTML = '<div role="presentation"><div role="dialog" data-shortcut-modal="settings" aria-labelledby="title"></div></div>'
      return portal
    }
    const shell = make()
    document.body.append(shell)
    await Promise.resolve()
    shell.querySelector('[role=dialog]').innerHTML = '<h2 id="title" title="Original">Settings</h2><nav></nav><section></section>'
    await append()
    const count = () => document.querySelectorAll('[data-dsh-settings-resize]').length
    const first = count()
    const replacement = shell.cloneNode(true)
    replacement.querySelector('[role=dialog]').className = ''
    replacement.querySelectorAll('[data-dsh-settings-resize]').forEach(node => node.remove())
    shell.replaceWith(replacement)
    await Promise.resolve()
    const next = count()
    const title = shell.querySelector('h2').title
    window.__dshDesktopSettingsWindowController.dispose()
    return { first, next, title, opened: window.opened, scans: window.documentScans, after: count() }
  })
  assert.deepEqual(result, { first: 8, next: 8, title: 'Original', opened: 2, scans: 1, after: 0 })
  await page.evaluate(createSettingsWindowScript())
  assert.equal(await page.locator('[data-dsh-settings-resize]').count(), 8)
})

test('a dismissed native dialog leaves the optional prompt reachable above a fixed application root', async context => {
  const browser = await chromium.launch({ headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  await page.setContent('<html><body style="margin:0"><div id="root" style="position:fixed;inset:0;background:white"><main><section role="dialog"><button id="native-dismiss">Close native dialog</button></section><div data-dsh-part="scrollport" style="height:100vh">Conversation</div></main></div></body></html>')
  await page.evaluate(() => {
    document.getElementById('native-dismiss').addEventListener('click', event => event.target.closest('[role="dialog"]').remove())
  })
  await page.addStyleTag({ content: WINDOW_CHROME_CSS })
  await page.evaluate(createWindowChromeScript())
  assert.equal(await page.locator('#root').evaluate(root => root.classList.contains('dsh-desktop-modal-layer')), false)
  await page.getByRole('button', { name: 'Close native dialog', exact: true }).click()
  await page.addStyleTag({ content: STAR_PROMPT_CSS })
  await page.evaluate(createStarPromptSurfaceScript({ forceVisible: true, showDelayMs: 0 }))
  const prompt = page.locator('#dsh-desktop-star-prompt[data-open="true"]')
  await prompt.waitFor({ state: 'visible' })
  const modal = page.locator('#dsh-desktop-star-prompt [role=dialog][aria-modal=true]')
  assert.equal(await modal.count(), 1)
  await prompt.getByRole('button', { name: '先继续使用', exact: true }).click()
  assert.equal(await modal.count(), 0)
  await prompt.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#root').evaluate(root => root.classList.contains('dsh-desktop-modal-layer')), false)
})

test('skin viewport reset cannot override the native caption or additive skin bar reservations', async context => {
  const browser = await chromium.launch({ headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  await page.setContent('<html><head><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root">Conversation and official login</div></body></html>')
  await page.addStyleTag({ content: WINDOW_CHROME_CSS })
  await page.evaluate(createWindowChromeScript())
  await page.addStyleTag({ content: 'html[data-dsh-skin], html[data-dsh-skin] body { height:100%!important; width:100%!important; margin:0!important; padding:0!important; overflow:hidden!important } [data-skin-chrome="titlebar"] { position:fixed;top:0;height:30px } [data-skin-chrome="statusbar"] { position:fixed;bottom:0;height:24px }' })
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-dsh-skin', 'xp')
    for (const kind of ['titlebar', 'statusbar']) {
      const bar = document.createElement('div')
      bar.setAttribute('data-skin-chrome', kind)
      document.body.appendChild(bar)
    }
  })
  await page.waitForFunction(() => document.getElementById('root').getBoundingClientRect().top === 62)
  const root = await page.locator('#root').boundingBox()
  assert.equal(root.y, 62)
  assert.equal(root.y + root.height, 776)
  await page.evaluate(() => {
    for (const bar of document.querySelectorAll('[data-skin-chrome]')) bar.remove()
    document.documentElement.removeAttribute('data-dsh-skin')
  })
  await page.waitForFunction(() => document.getElementById('root').getBoundingClientRect().top === 32)
  assert.equal((await page.locator('#root').boundingBox()).height, 768)
})

test('skin caption and status bars add to native chrome without mutation loops', () => {
  const values = new Map()
  let mutations = 0
  const style = { getPropertyValue: name => values.get(name) ?? '', setProperty: (name, value) => { values.set(name, value); mutations++ } }
  const bar = (kind, top, bottom) => ({ getAttribute: () => kind, style: { position: 'fixed', display: 'flex', visibility: 'visible' },
    getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) })
  const title = bar('titlebar', 32, 62)
  const status = bar('statusbar', 776, 800)
  const document = { body: { children: [title, status], style: { paddingBottom: '26px' } }, documentElement: { style } }
  const sync = new Function(`return (${syncWindowChromeSkinInsets.toString()})`)()
  for (let index = 0; index < 20; index++) sync({ document, getComputedStyle: element => element.style, chromeHeight: 32, viewportHeight: 800 })
  assert.equal(values.get('--dsh-desktop-skin-top-inset'), '30px')
  assert.equal(values.get('--dsh-desktop-skin-bottom-inset'), '26px')
  assert.equal(mutations, 2)
  document.body.children = []
  document.body.style.paddingBottom = '0px'
  sync({ document, getComputedStyle: element => element.style, chromeHeight: 32, viewportHeight: 800 })
  assert.equal(values.get('--dsh-desktop-skin-top-inset'), '0px')
  assert.equal(values.get('--dsh-desktop-skin-bottom-inset'), '0px')
})

test('hidden skin bars do not reserve space and oversized bars cannot overflow the viewport', () => {
  const values = new Map()
  const title = { getAttribute: () => 'titlebar', style: { position: 'fixed', display: 'none' }, getBoundingClientRect: () => ({ top: 32, bottom: 1000, height: 968 }) }
  const document = { body: { children: [title], style: { paddingBottom: '24px' } },
    documentElement: { style: { getPropertyValue: name => values.get(name), setProperty: (name, value) => values.set(name, value) } } }
  const sync = () => syncWindowChromeSkinInsets({ document, getComputedStyle: element => element.style, chromeHeight: 32, viewportHeight: 800 })
  sync()
  assert.equal(values.get('--dsh-desktop-skin-top-inset'), '0px')
  title.style.display = 'flex'
  sync()
  assert.equal(values.get('--dsh-desktop-skin-top-inset'), '768px')
  assert.equal(values.get('--dsh-desktop-skin-bottom-inset'), '0px')
})

test('a positioned root behind a newly mounted skin caption receives the combined inset', () => {
  let marked = false
  const document = { body: {}, documentElement: { style: { getPropertyValue: () => '30px' } }, getElementById: () => root }
  const root = { parentElement: document.body, classList: { contains: () => marked, toggle: (_name, enabled) => { marked = enabled } }, getBoundingClientRect: () => ({ top: 32 }) }
  markWindowChromeViewportRoot({ document, getComputedStyle: () => ({ position: 'fixed' }), chromeHeight: 32 })
  assert.equal(marked, true)
})
