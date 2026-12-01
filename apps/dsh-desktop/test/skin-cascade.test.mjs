import assert from 'node:assert/strict'
import test from 'node:test'
import { layerRuntimeStylesheet, SKIN_CASCADE_ORDER } from '../src/skin-cascade.mjs'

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
