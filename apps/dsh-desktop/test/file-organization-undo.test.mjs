import test from 'node:test'
import assert from 'node:assert/strict'
import { createFileOrganizationUndo } from '../src/file-organization-undo.mjs'

const id = '42000000-0000-4000-8000-000000000001'
const challenge = '42000000-0000-4000-8000-000000000002'
const approval = 'native-proof'
const event = {}

function fixture(accepted) {
  const requests = []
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
      assert.equal(sender, event)
      assert.equal(nonce, challenge)
      return await show() ? approval : undefined
    },
    async showConfirmation(count, paths) {
      assert.equal(count, 1)
      assert.equal(paths, 'Documents/report.pdf → report.pdf')
      return accepted
    },
  })
  return { requests, undo }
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
