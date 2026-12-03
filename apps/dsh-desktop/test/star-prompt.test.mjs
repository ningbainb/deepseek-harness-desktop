import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

import {
  applyStarPromptSurface,
  createStarPromptSurfaceScript,
  installStarPromptSurface,
  STAR_PROMPT_CSS,
  STAR_PROMPT_VERSION,
  StarPromptStore,
  renderSponsorQr,
} from '../src/star-prompt.mjs'
import { AFDIAN_SPONSOR_URL } from '../src/community-links.mjs'
import QRCode from 'qrcode'

test('star prompt is accessible, animated, dependency-free, and honest about its action', async () => {
  const script = createStarPromptSurfaceScript()
  new vm.Script(script)
  const desktopVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  assert.equal(STAR_PROMPT_VERSION, desktopVersion, 'the once-per-release prompt must follow the Desktop version')
  assert.ok(script.includes(`${STAR_PROMPT_VERSION} · 社区支持`))
  assert.match(STAR_PROMPT_CSS, /dsh-star-prompt-burst/u)
  assert.match(STAR_PROMPT_CSS, /dsh-star-prompt-orbit/u)
  assert.match(STAR_PROMPT_CSS, /cubic-bezier\(0\.22, 1, 0\.36, 1\)/u)
  assert.match(STAR_PROMPT_CSS, /prefers-reduced-motion: reduce/u)
  assert.match(STAR_PROMPT_CSS, /backdrop-filter: blur\(7px\)/u)
  assert.match(script, /role', 'dialog'/u)
  assert.match(script, /aria-modal', 'true'/u)
  assert.match(script, /claimStarPrompt/u)
  assert.match(script, /helpAction\?\.\('project'\)/u)
  assert.match(script, /helpAction\?\.\('community'\)/u)
  assert.match(script, /去 GitHub 点个 Star/u)
  assert.match(script, /加入社群，随时反馈 Bug/u)
  assert.match(script, /仓库恢复公开后，原有 Star 未能保留/u)
  assert.doesNotMatch(script, /api\.github\.com|stargazers_count|fetch\(/u)
  assert.match(script, /helpAction\?\.\('sponsor'\)/u)
  assert.match(script, /先继续使用/u)
  assert.match(script, /不赞助也没关系/u)
  assert.match(script, /\[close, sponsorButton, sponsorLink, primary, community, secondary\]/u)
  assert.equal(AFDIAN_SPONSOR_URL, 'https://afdian.com/a/ningbai')
})

test('sponsor QR encodes the exact author URL offline and rejects remote QR inputs', async () => {
  const expected = await QRCode.toDataURL('https://afdian.com/a/ningbai', { width: 288, margin: 4, errorCorrectionLevel: 'M', color: { dark: '#10131aff', light: '#ffffffff' } })
  assert.equal(await renderSponsorQr(), expected)
  assert.match(createStarPromptSurfaceScript({ sponsorQrDataUrl: expected }), /data:image\/png;base64,/u)
  assert.doesNotMatch(createStarPromptSurfaceScript({ sponsorQrDataUrl: 'https://untrusted.invalid/qr.png' }), /untrusted\.invalid/u)
})

test('star prompt claims only the current release once, including concurrent calls', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-star-prompt-'))
  const path = join(directory, 'state.json')
  try {
    const store = new StarPromptStore({ path })
    assert.equal(await store.claim('3.1.0'), false)
    assert.equal(await store.claim('3.2.0'), false)
    assert.equal(await store.claim('3.4.0'), false)
    assert.equal(await store.claim(STAR_PROMPT_VERSION), false)
    assert.equal(await store.recordSuccess('session-a', 0), false)
    assert.equal(await store.recordSuccess('session-a', 0), false)
    assert.equal(await store.recordSuccess('session-a', 1), false)
    assert.equal(await store.claim(STAR_PROMPT_VERSION), false)
    assert.equal(await new StarPromptStore({ path }).recordSuccess('session-b', 0), true)
    assert.deepEqual(await Promise.all([store.claim(STAR_PROMPT_VERSION), store.claim(STAR_PROMPT_VERSION)]), [true, false])
    assert.equal(await store.claim(STAR_PROMPT_VERSION), false)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      schemaVersion: 1,
      shownVersions: [STAR_PROMPT_VERSION],
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('star prompt does not lose successful turns recorded by different stores', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-star-concurrent-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'state.json')
  const stores = Array.from({ length: 3 }, () => new StarPromptStore({ path }))
  assert.deepEqual(await Promise.all(stores.map((store, turn) => store.recordSuccess('shared-session', turn))), [false, false, true])
  assert.deepEqual(await Promise.all(stores.map(store => store.claim(STAR_PROMPT_VERSION))), [true, false, false])
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] })
})

test('star prompt shows once after upgrading a profile that already saw 3.4.0', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-star-prompt-upgrade-'))
  const path = join(directory, 'state.json')
  try {
    await writeFile(path, JSON.stringify({ schemaVersion: 1, shownVersions: ['3.4.0'] }), 'utf8')
    const store = new StarPromptStore({ path })
    for (const turn of [0, 1, 2]) await store.recordSuccess('session-a', turn)
    assert.equal(await new StarPromptStore({ path }).claim(STAR_PROMPT_VERSION), true)
    assert.equal(await new StarPromptStore({ path }).claim(STAR_PROMPT_VERSION), false)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).shownVersions, ['3.4.0', STAR_PROMPT_VERSION])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('star prompt recovers a corrupt state file without showing future versions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-star-prompt-corrupt-'))
  const path = join(directory, 'state.json')
  try {
    await writeFile(path, '{broken', 'utf8')
    const store = new StarPromptStore({ path })
    const [major, minor, patch] = STAR_PROMPT_VERSION.split('.').map(Number)
    assert.equal(await store.claim(`${major}.${minor}.${patch + 1}`), false)
    assert.equal(await store.claim(STAR_PROMPT_VERSION), false)
    for (const turn of [0, 1, 2]) await store.recordSuccess('session-a', turn)
    assert.equal(await store.claim(STAR_PROMPT_VERSION), true)
    assert.equal(await store.claim(STAR_PROMPT_VERSION), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('star prompt surface injects CSS before script and follows navigation', async () => {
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
  assert.equal(await applyStarPromptSurface({ webContents, forceVisible: true, showDelayMs: 0 }), true)
  assert.deepEqual(calls.map((entry) => entry[0]), ['css', 'script'])
  assert.deepEqual(calls[0][2], { cssOrigin: 'author' })
  assert.match(calls[1][1], /"forceVisible":true/u)
  assert.equal(calls[1][2], true)

  const dispose = installStarPromptSurface({ browserWindow: { webContents } })
  assert.equal(typeof listeners.get('did-finish-load'), 'function')
  dispose()
  assert.equal(listeners.has('did-finish-load'), false)
})
