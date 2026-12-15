import assert from 'node:assert/strict'
import test from 'node:test'
import { desktopModuleLayerBootstrap, layerRuntimeStylesheet, SKIN_CASCADE_ORDER } from '../src/skin-cascade.mjs'

test('settings styles follow section and navigation mounts without affecting chat layout', async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(`<style data-plugin="@deepseek-ai/dsh-client-ui-settings-general" data-path="src/client/GeneralSection.module.css">.a_section{padding:12px}.x:not(:has(~[data-slot-item]>*))>:last-child{margin:0}.x:where(:not(:has(~[data-slot-item]>*)))>:last-child{border:none}</style>
    <style data-plugin="@linxin666/dsh-web-all" data-plugin-css="test/web-ui-settings.module.css">.b_section{padding:15px}[class*=_navList]:has(>span){margin:17px}</style><main></main>`)
  await page.evaluate(desktopModuleLayerBootstrap())
  const media = () => page.locator('style[data-plugin]').evaluateAll(nodes => nodes.map(node => node.media))
  assert.deepEqual(await media(), ['not all', 'not all'])
  await page.locator('main').evaluate(root => { root.innerHTML = '<section class="a_section"></section><div class="a_navList"><span></span></div>' })
  assert.deepEqual(await media(), ['', ''])
  assert.equal(await page.locator('section').evaluate(node => getComputedStyle(node).paddingTop), '12px')
  assert.equal(await page.locator('.a_navList').evaluate(node => getComputedStyle(node).marginTop), '17px')
  await page.locator('main').evaluate(root => root.replaceChildren())
  assert.deepEqual(await media(), ['not all', 'not all'])
  await page.locator('main').evaluate(root => { root.className = 'b_section' })
  assert.deepEqual(await media(), ['not all', ''])
})

test('Desktop layers V2 stylesheet and patch responses without rewriting skin assets', async () => {
  for (const suffix of ['stylesheet', 'patches']) {
    const url = `http://dsh.internal/api/skin-center/v2/skins/miku/${suffix}`
    const css = '.example { background-image: url(./assets/art.webp); color: red !important; }'
    const response = new Response(css, {
      headers: { 'content-type': 'text/css; charset=utf-8', 'content-length': String(css.length), etag: 'unpinned' },
    })
    const layered = layerRuntimeStylesheet(new Request(url), response)
    assert.equal(await layered.text(), `${SKIN_CASCADE_ORDER}\n@layer dsh-skin {\n${css}\n}\n`)
    assert.equal(layered.headers.get('content-length'), null)
    assert.equal(layered.headers.get('etag'), null)
  }
})

test('Desktop layers its static base styles in load order, leaving other responses unchanged', async () => {
  const url = 'http://dsh.internal/assets/vendor-DV2921Zo.css'
  const response = new Response('body { margin: 0; }', { headers: { 'content-type': 'text/css' } })
  assert.match(await layerRuntimeStylesheet(new Request(url), response).text(), /@layer dsh-base \{\nbody \{ margin: 0; \}/u)
  for (const pathname of ['/api/skin-center/v2/skins/miku/assets/background.css',
    '/api/skin-center/v1/skins/miku/stylesheet', '/api/skin-center/v2/active']) {
    const original = new Response('unmodified', { headers: { 'content-type': 'text/css' } })
    assert.equal(layerRuntimeStylesheet(new Request(new URL(pathname, url)), original), original)
  }
  const failure = new Response('not found', { status: 404, headers: { 'content-type': 'text/css' } })
  assert.equal(layerRuntimeStylesheet(new Request(url), failure), failure)
})
