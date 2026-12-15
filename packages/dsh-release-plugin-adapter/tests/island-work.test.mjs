import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { newRecord, parseIslandLocation } from '../src/core/island.ts'

const require = createRequire(new URL('../../dsh-web-ui-settings/package.json', import.meta.url))
const { JSDOM } = require('jsdom')
const source = new URL('../src/client/whale-island/scenes/game/', import.meta.url)
const template = readFileSync(new URL('template.html', source), 'utf8')
const script = await build({
  stdin: {
    contents: "export { createHud } from './hud.js'; export { arrivalPoint, rememberView } from './location.js'; export { inactive, requestModel, cancelModel } from '../bridge.js'",
    resolveDir: fileURLToPath(source),
  },
  platform: 'browser', format: 'iife', globalName: 'gameHud', write: false, bundle: true,
  loader: { '.svg': 'text', '.png': 'dataurl' },
})

function game(t, locale = 'zh', location, held = false) {
  const record = newRecord()
  const config = { token: 'one-opening', record, locale, location, held }
  const { window } = new JSDOM(template.replace('__DSH_WHALE_CONFIG__', JSON.stringify(config)), { runScripts: 'outside-only' })
  t.after(() => window.close())
  const messages = [], warps = [], pauses = []
  window.postMessage = message => messages.push(structuredClone(message))
  window.HTMLCanvasElement.prototype.getContext = () => ({
    save() {}, restore() {}, scale() {}, clearRect() {}, fillRect() {}, roundRect() {}, drawImage() {}, translate() {},
    rotate() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, closePath() {},
  })
  window.eval(script.outputFiles[0].text)
  const player = { x: 0, z: 0 }
  const actions = { player, yaw: 0, bugs: [], pause: p => pauses.push(p), warp: id => warps.push(id) }
  const hud = window.gameHud.createHud({ trees: [], land: {} }, record, actions)
  const $ = selector => window.document.querySelector(selector)
  function receive(type, value, token = config.token) {
    window.dispatchEvent(new window.MessageEvent('message', { source: window, data: { type: 'dfy:' + type, token, value } }))
  }
  return { $, window, messages, warps, pauses, hud, receive, record, player }
}

test('canceling an outfit drops stale replies even if the user immediately reselects it', async t => {
  const { window, messages } = game(t)
  const { requestModel, cancelModel } = window.gameHud
  const first = requestModel('raincoat')
  const original = messages.at(-1)
  assert.equal(requestModel('raincoat'), first)
  cancelModel('raincoat')
  assert.deepEqual(messages.at(-1), { ...original, type: 'dfy:cancel-model' })
  const second = requestModel('raincoat')
  const next = messages.at(-1)
  assert.notEqual(original.request, next.request)
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(requestModel('raincoat'), second)
  function asset(message, content) {
    window.dispatchEvent(new window.MessageEvent('message', {
      source: window, data: { ...message, type: 'dfy:asset', content },
    }))
  }
  asset(original, null)
  const model = new window.ArrayBuffer(20)
  const header = new window.DataView(model)
  header.setUint32(0, 0x46546c67, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, model.byteLength, true)
  asset(next, model)
  assert.equal(await second, model)
})

test('a scene mounted behind a modal stays suspended until the host resumes it', t => {
  const { window, receive } = game(t, 'zh', undefined, true)
  Object.defineProperty(window.document, 'hidden', { value: false })
  window.document.hasFocus = () => true
  window.dispatchEvent(new window.Event('focus'))
  assert.equal(window.gameHud.inactive(), true)
  receive('resume', undefined, 'other-opening')
  assert.equal(window.gameHud.inactive(), true)
  receive('resume')
  assert.equal(window.gameHud.inactive(), false)
})

test('dock accepts only public work fields, even before opening the station, without starting the usage feed', t => {
  const { $, receive, messages, record } = game(t)
  const original = structuredClone(record)
  const dock = $('#link-dock')
  const active = { state: 'running', running: 2, board: true, focus: { species: 2, state: 'active' } }
  receive('work', active, 'different-opening')
  assert.equal(dock.dataset.focus, undefined)
  receive('work', { ...active, sessionId: 'private-session', taskTitle: 'private-task' })
  assert.equal(dock.dataset.focus, 'active')
  assert.equal(dock.dataset.species, '2')
  assert.match(dock.textContent, /2 个执行中/)
  assert.match(dock.textContent, /断点瓢虫 · 插件集市/)
  assert.doesNotMatch(dock.outerHTML, /private-/)
  receive('work', { ...active, waiting: 1 })
  assert.equal(dock.dataset.workState, 'waiting')
  assert.match(dock.textContent, /1 个待确认/)
  for (const state of ['failed', 'completed', 'stopped']) {
    receive('work', { state, board: true })
    assert.equal(dock.dataset.workState, state)
  }
  receive('work', { state: 'idle', board: true, focus: { state: 'ready', species: 5 } })
  assert.equal(dock.dataset.focus, '')
  assert.equal(dock.dataset.species, undefined)
  receive('work', { state: '<img src=x>', board: true })
  assert.equal(dock.dataset.workState, '')
  assert.deepEqual(messages, [])
  assert.deepEqual(record, original)
})

test('only outstanding reviews offer a letter, and opening it requests the host picker without answering', t => {
  const { $, hud, messages, receive } = game(t)
  const mail = $('#island-mail')
  assert.ok(mail.hidden)
  hud.review()
  receive('work', { state: 'running', running: 1, waiting: 0 })
  assert.ok(mail.hidden)
  assert.deepEqual(messages, [])
  receive('work', { state: 'waiting', waiting: 1 })
  assert.ok(hud.waiting && !mail.hidden)
  assert.deepEqual(messages, [])
  mail.click()
  assert.deepEqual(messages, [{ type: 'dfy:workbench', action: 'sessions', token: 'one-opening' }])
  hud.openPanel('book')
  hud.review()
  hud.openPanel('')
  receive('work', { state: 'completed', waiting: 0 })
  assert.ok(!hud.waiting && mail.hidden)
  hud.review()
  assert.equal(messages.length, 1)
})

test('task and session handoffs are explicit, preserve the draft, and never include station metrics', t => {
  const { $, window, messages, hud, receive } = game(t)
  receive('work', { state: 'idle', board: false })
  hud.openPanel('agent')
  assert.equal(messages.at(-1).type, 'dfy:observe')
  assert.equal(messages.at(-1).active, true)
  assert.ok($('[data-link=task]').disabled)
  assert.ok($('[data-link=focus]').disabled)
  $('[data-link=sessions]').click()
  assert.deepEqual(messages.at(-1), { type: 'dfy:workbench', action: 'sessions', token: 'one-opening' })
  receive('work', { state: 'running', board: true })
  $('[data-link=task]').click()
  assert.match(messages.at(-1).text, /风车花田捕捉记忆蝶/)
  const field = $('#draft')
  field.focus()
  field.value = '  整理今天的自然观察日记  '
  field.dispatchEvent(new window.Event('input'))
  receive('status', { date: '2026-01-01', totalTokens: 123456, pet: { state: 'waiting', workingCount: 0, waitingCount: 1 } })
  receive('work', { state: 'waiting', waiting: 1, board: true })
  assert.equal(window.document.activeElement, field)
  assert.equal(field.value, '  整理今天的自然观察日记  ')
  assert.ok($('#agent-data [data-link=back]'))
  $('#agent-data [data-link=back]').click()
  assert.equal(messages.at(-1).action, 'sessions')
  $('[data-link=draft]').click()
  assert.match(messages.at(-1).text, /鲸屿捉虫记/)
  $('#include-report').click()
  $('[data-link=draft]').click()
  assert.equal(messages.at(-1).text, '整理今天的自然观察日记')
  $('[data-link=task]').click()
  assert.deepEqual(messages.at(-1), {
    type: 'dfy:workbench', action: 'task', text: '整理今天的自然观察日记', token: 'one-opening',
  })
  $('[data-link=report]').click()
  assert.equal(messages.at(-1).type, 'dfy:copy')
  assert.doesNotMatch(messages.at(-1).text, /观察日记|123,456|2026-01-01/)
  $('[data-link=focus]').click()
  assert.deepEqual(messages.at(-1), { type: 'dfy:workbench', action: 'focus', token: 'one-opening' })
  receive('explore')
  assert.equal(messages.at(-1).active, false)
  assert.equal(window.document.activeElement, $('#stage'))
  hud.openPanel('agent')
  assert.equal($('#draft').value, '  整理今天的自然观察日记  ')
  assert.equal($('#include-report').checked, false)
})

test('companion quest directs the player to the real species habitat and only the parent confirms the catch', t => {
  const { $, receive, warps, pauses, hud, player } = game(t)
  const signal = (species, state = 'active') => receive('work', { state: 'idle', board: true, focus: { state, species } })
  hud.openPanel('map')
  for (const [id, region] of [0, 0, 3, 2, 1].entries()) {
    signal(id)
    assert.equal($('#atlas [data-focus=target]').dataset.act, 'warp-' + region)
  }
  receive('explore')
  assert.deepEqual(pauses, [true, false])
  assert.deepEqual(warps, [])
  hud.openPanel('agent')
  $('#work-panel [data-focus=target]').click()
  assert.deepEqual(warps, [1])
  hud.update(1, player, 0, [], { id: 4, x: 100, y: 100 })
  assert.equal($('#lock-label').dataset.focus, '同行')
  hud.prize(4, 25, true, 1)
  assert.equal($('#link-dock').dataset.focus, 'active')
  signal(4, 'ready')
  assert.equal($('#link-dock').dataset.focus, 'ready')
  assert.equal($('#lock-label').dataset.focus, undefined)
  hud.openPanel('agent')
  assert.ok($('#work-panel [data-focus=target]').disabled)
  assert.match($('[data-link=focus]').textContent, /记录下一步/)
})

test('all six guide actions are available before a catch and pass only the selected index to the trusted preview', t => {
  const { $, messages, hud } = game(t, 'en')
  hud.openPanel('book')
  for (let id = 0; id < 6; id++) {
    $('[data-act=entry-' + id + ']').click()
    const skill = $('[data-link=skill]')
    assert.equal(skill.dataset.species, String(id))
    assert.match(skill.textContent, /Preview prompt/)
    skill.click()
    assert.deepEqual(messages.at(-1), { type: 'dfy:workbench', action: 'skill', species: id, token: 'one-opening' })
  }
  assert.equal(messages.length, 6)
  assert.ok($('[data-act=export]'))
})

test('only a finite, on-island camera bookmark can start a new scene', t => {
  const at = { x: 24, z: -23, yaw: -.47, tilt: .27, zoom: 6.13, facing: -.47 }
  const data = { ...at, jump: .5, trial: { time: 80 }, workspaceId: 'private' }
  assert.deepEqual(parseIslandLocation(data), at)
  for (const k of Object.keys(at)) {
    for (const value of [undefined, null, '0', NaN, Infinity, -Infinity]) {
      assert.equal(parseIslandLocation({ ...at, [k]: value }), null)
    }
  }
  for (const partial of [{ x: 50, z: 0 }, { x: 65 }, { z: -62 }, { zoom: 4 }, { zoom: 11 },
    { tilt: 0 }, { tilt: 1.1 }, { yaw: Math.PI + .01 }, { facing: -Math.PI - .1 }]) {
    assert.equal(parseIslandLocation({ ...at, ...partial }), null)
  }
  const { window, record } = game(t, 'zh', data)
  const sight = window.gameHud
  assert.deepEqual(structuredClone(sight.arrivalPoint({ clear: (x, z, radius) =>
    x === 24 && z === -23 && radius > .35 && radius <= .36 })), at)
  assert.equal(sight.arrivalPoint({ clear: () => false }), null)
  assert.deepEqual(record, newRecord())
})

test('remember is opt-in, uses the latest pose, normalizes angles and omits challenge state', t => {
  const { window, messages, receive } = game(t)
  assert.equal(window.gameHud.arrivalPoint({ clear: () => true }), null)
  const player = { x: 0, z: 0, jump: 1, vx: 1, facing: 7 * Math.PI / 2 }
  let yaw = 0
  window.gameHud.rememberView(player, () => ({ yaw, tilt: .025, zoom: 10.6, trial: { time: 35 } }))
  player.x = 24
  player.z = -23
  yaw = -7 * Math.PI / 2
  receive('remember', undefined, 'old-scene')
  assert.deepEqual(messages, [])
  receive('remember')
  assert.equal(messages.length, 1)
  const { value, type, token } = messages[0]
  assert.equal(type, 'dfy:location')
  assert.equal(token, 'one-opening')
  assert.deepEqual(parseIslandLocation(value), value)
  assert.equal(value.x, 24)
  assert.equal(value.z, -23)
  assert.equal(value.tilt, .025)
  assert.equal(value.zoom, 10.6)
  assert.ok(Math.abs(value.yaw - Math.PI / 2) < 1e-10)
  assert.ok(Math.abs(value.facing + Math.PI / 2) < 1e-10)
})
