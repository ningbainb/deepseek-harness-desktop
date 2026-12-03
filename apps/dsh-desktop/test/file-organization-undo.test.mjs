import test from 'node:test'
import assert from 'node:assert/strict'
import { createFileOrganizationUndo } from '../src/file-organization-undo.mjs'

const id = '42000000-0000-4000-8000-000000000001'
const challenge = '42000000-0000-4000-8000-000000000002'
const approval = 'native-proof'
const event = {}

function fixture(accepted, expectedFrame) {
  const requests = []
  let confirmations = 0
  const confirmationStarted = Promise.withResolvers()
  const runtimeProvider = {
    status: { url: 'http://127.0.0.1:12345' },
    async fetch(input, init) {
      assert.equal(init.headers['x-dsh-file-organizer'], '1')
      const url = new URL(input)
      assert.equal(url.origin, runtimeProvider.status.url)
      requests.push({ path: url.pathname, body: JSON.parse(init.body) })
      return Response.json(url.pathname.endsWith('/prepare')
        ? { challengeId: challenge, pending: 1, moves: [{ from: 'report.pdf', to: 'Documents/report.pdf' }] }
        : { restored: 1 })
    },
  }
  const undo = createFileOrganizationUndo({
    runtimeProvider,
    async confirmApproval(sender, nonce, show) {
      if (expectedFrame) assert.equal(sender.senderFrame, expectedFrame)
      else assert.equal(sender, event)
      assert.equal(nonce, challenge)
      return await show() ? approval : undefined
    },
    async showConfirmation(count, paths) {
      confirmations++
      assert.equal(count, 1)
      assert.equal(paths, 'Documents/report.pdf → report.pdf')
      confirmationStarted.resolve()
      return accepted
    },
  })
  return { requests, undo, runtimeProvider, confirmationStarted: confirmationStarted.promise, confirmations: () => confirmations }
}

test('restores the selected journal through native confirmation', async () => {
  const { requests, undo } = fixture(true)
  assert.deepEqual(await undo(event, 'session-one', id), { status: 'restored', restored: 1 })
  assert.deepEqual(requests, [
    { path: '/api/dsh-file-organizer/prepare', body: { sessionId: 'session-one', journalId: id } },
    { path: '/api/dsh-file-organizer/restore', body: { challengeId: challenge, approvalProof: approval } },
  ])
})

test('cancellation and malformed journal IDs never request a restore', async () => {
  const { requests, undo } = fixture(false)
  assert.deepEqual(await undo(event, 'session-one', '../other'), { status: 'failed' })
  assert.deepEqual(requests, [])
  assert.deepEqual(await undo(event, 'session-one', id), { status: 'cancelled' })
  assert.equal(requests.length, 1)
})

test('an overlapping undo for the same renderer frame shares the pending native confirmation', async () => {
  const decision = Promise.withResolvers()
  const senderFrame = {}
  const { requests, undo, confirmations } = fixture(decision.promise, senderFrame)
  const sender = {}
  const first = undo({ sender, senderFrame }, 'session-one', id)
  const duplicate = undo({ sender, senderFrame }, 'session-one', id)
  decision.resolve(true)
  const restored = { status: 'restored', restored: 1 }
  assert.deepEqual(await Promise.all([first, duplicate]), [restored, restored])
  assert.equal(confirmations(), 1)
  assert.deepEqual(requests.map(request => request.path), [
    '/api/dsh-file-organizer/prepare', '/api/dsh-file-organizer/restore',
  ])
})

test('a pending undo does not share its native confirmation with another renderer frame', async () => {
  const decision = Promise.withResolvers()
  const senderFrame = {}
  const sender = {}
  const { requests, undo, confirmationStarted } = fixture(decision.promise, senderFrame)
  const first = undo({ sender, senderFrame }, 'session-one', id)
  await confirmationStarted
  try {
    assert.deepEqual(await undo({ sender, senderFrame: {} }, 'session-one', id), { status: 'failed' })
    assert.equal(requests.length, 1)
  } finally {
    decision.resolve(false)
    await first
  }
  assert.deepEqual(await first, { status: 'cancelled' })
  assert.deepEqual(await undo({ sender, senderFrame }, 'session-one', id), { status: 'cancelled' })
  assert.equal(requests.length, 2)
})

test('a restarted runtime on the same origin requires its own preparation', async () => {
  const decision = Promise.withResolvers()
  const { requests, undo, runtimeProvider, confirmationStarted, confirmations } = fixture(decision.promise)
  const old = undo(event, 'session-one', id)
  await confirmationStarted
  runtimeProvider.status = { ...runtimeProvider.status }
  const current = undo(event, 'session-one', id)
  decision.resolve(true)
  assert.deepEqual(await old, { status: 'failed' })
  assert.deepEqual(await current, { status: 'restored', restored: 1 })
  assert.equal(confirmations(), 2)
  assert.deepEqual(requests.map(request => request.path), [
    '/api/dsh-file-organizer/prepare', '/api/dsh-file-organizer/prepare', '/api/dsh-file-organizer/restore',
  ])
})
