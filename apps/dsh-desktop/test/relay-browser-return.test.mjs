import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRelayBrowserReturn } from '../src/relay-browser-return.mjs'
import { EXTERNAL_URL_OPEN_CHANNEL, RELAY_BROWSER_SETTLE_CHANNEL, installTrustedExternalOpenPolicy } from '../src/navigation-policy.mjs'

const state = 'b'.repeat(64)
const receipt = createHash('sha256').update(state).digest('hex')
const url = 'https://api.1521003.xyz/dsh-desktop-connect.html#port=14047&state=' + state
const success = { phase: 'connected', returnReceipt: receipt }

function desktopWindow(relayReturn) {
  const actions = []
  const mainFrame = { url: 'dsh-runtime://app/session/current' }
  const event = { senderFrame: mainFrame }
  const handlers = new Map()
  const ownerWindow = { isDestroyed: () => false, isMinimized: () => true,
    restore: () => actions.push('restore'), show: () => actions.push('show'), focus: () => actions.push('focus') }
  installTrustedExternalOpenPolicy({
    webContents: { mainFrame, ipc: { handle: (channel, handler) => handlers.set(channel, handler) } },
    getRuntimeOrigin: () => 'dsh-runtime://app', openExternal: async () => {}, ownerWindow, relayReturn,
  })
  return { actions, open: target => handlers.get(EXTERNAL_URL_OPEN_CHANNEL)(event, target),
    settle: (value, sendingEvent = event) => handlers.get(RELAY_BROWSER_SETTLE_CHANNEL)(sendingEvent, value) }
}

test('returns once to the initiating window only after its own host confirms the browser attempt', async () => {
  let status = { phase: 'pending' }
  const desktop = createRelayBrowserReturn(async () => status)
  const chat = desktopWindow(desktop)
  const settings = desktopWindow(desktop)
  assert.equal(await chat.settle(receipt), false)
  await chat.open(url)
  assert.equal(await chat.settle(receipt), false)
  status = success
  assert.equal(await settings.settle(receipt), false)
  assert.throws(() => chat.settle(receipt, { senderFrame: { url: 'https://api.1521003.xyz' } }), /main frame/)
  assert.equal(await chat.settle('wrong'), false)
  assert.equal(await chat.settle(receipt), true)
  assert.equal(await chat.settle(receipt), false)
  assert.deepEqual(chat.actions, ['restore', 'show', 'focus'])
  assert.deepEqual(settings.actions, [])
})

test('ordinary links, replaced windows, cancelled and expired handoffs cannot trigger focus', async () => {
  const desktop = createRelayBrowserReturn(async () => success, 35)
  const first = desktopWindow(desktop)
  const latest = desktopWindow(desktop)
  await first.open(url.replace('https:', 'http:'))
  await first.open(url.replace('14047', '90000'))
  assert.equal(await first.settle(receipt), false)
  await first.open(url)
  await latest.open(url)
  assert.equal(await first.settle(receipt), false)
  assert.equal(await latest.settle(undefined), false)
  assert.equal(await latest.settle(receipt), false)
  await latest.open(url)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(await latest.settle(receipt), false)
  assert.deepEqual(latest.actions, [])
})

test('a cancellation arriving while the local confirmation is in flight prevents focus', async () => {
  let confirm
  const window = desktopWindow(createRelayBrowserReturn(() => new Promise(resolve => { confirm = resolve })))
  await window.open(url)
  const result = window.settle(receipt)
  assert.equal(await window.settle(receipt), false)
  await window.settle(undefined)
  confirm(success)
  assert.equal(await result, false)
  assert.deepEqual(window.actions, [])
})
