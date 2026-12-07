import assert from 'node:assert/strict'
import test from 'node:test'

import * as pipeModule from '../apps/dsh-desktop/src/runtime-pipe.mjs'
import { ResultCache } from '../packages/nbfast/src/host/result-cache.ts'
import { sampleTerminal, transferHistory } from './evolution-history-transport.mjs'

test('terminal samples recover all pages and read each foreign scope independently', () => {
  const calls = []
  class TrackingCache extends ResultCache {
    page(request) {
      calls.push(request)
      return super.page(request)
    }
  }
  const log = 'shell: 历史 \"\\\t\r\n\u0000\u{10437}\ud800\u001b'.repeat(2200) + 'end of output'
  const sample = sampleTerminal({ ResultCache: TrackingCache }, log)
  assert.equal(sample.rows.join(''), log)
  assert.deepEqual(sample.ownerRef, {
    totalItems: sample.rows.length,
    totalBytes: Buffer.byteLength(JSON.stringify(sample.rows.map(text => ({ text })))),
  })
  const [peer, otherSession] = calls.splice(-2)
  const { refId, principalId, sessionId } = calls[0]
  assert.ok(calls.length > 1)
  assert.equal(peer.sessionId, sessionId)
  assert.notEqual(peer.principalId, principalId)
  assert.notEqual(otherSession.sessionId, sessionId)
  assert.equal(otherSession.principalId, principalId)
  const denial = { ok: false, refId, error: 'reference-not-found' }
  assert.deepEqual(sample.foreignPrincipal, denial)
  assert.deepEqual(sample.foreignSession, denial)
  assert.ok(Number.isFinite(sample.cacheWriteMs) && sample.cacheWriteMs >= 0)
  assert.ok(Number.isFinite(sample.cacheReadMs) && sample.cacheReadMs >= 0)
})

test('terminal sampling rejects a cursor that skips unread rows', () => {
  class SkippingCache extends ResultCache {
    page(request) {
      const page = super.page(request)
      if (page.ok && !page.complete) return { ...page, nextOffset: page.nextOffset + 1 }
      return page
    }
  }
  assert.throws(() => sampleTerminal({ ResultCache: SkippingCache }, 'stdout\n'.repeat(6000)), /offset/u)
})

test('history samples receive a fragmented snapshot and append through the named pipe', async () => {
  const snapshot = { type: 'snapshot', cursor: 1, events: [{ seq: 1, text: '史\r\n\\"'.repeat(100_000) }] }
  const sample = await transferHistory(pipeModule, snapshot)
  assert.deepEqual(sample.snapshot, snapshot)
  assert.deepEqual(sample.append, { type: 'append', cursor: 2 })
  assert.ok(sample.requestBytes > 0)
  assert.ok(sample.responseBytes > Buffer.byteLength(JSON.stringify(snapshot)))
  assert.ok(Number.isFinite(sample.firstFrameMs) && sample.firstFrameMs >= 0)
  assert.ok(Number.isFinite(sample.transferMs) && sample.transferMs >= sample.firstFrameMs)
})

test('history sampling rejects an unexpected record after the append', async () => {
  const noisyPipe = {
    ...pipeModule,
    createRuntimePipeServer(options) {
      return pipeModule.createRuntimePipeServer({
        ...options,
        async *openDuplex(...args) {
          yield *options.openDuplex(...args)
          yield { type: 'unexpected' }
        },
      })
    },
  }
  await assert.rejects(transferHistory(noisyPipe, { type: 'snapshot', events: [] }), /EOF/u)
})
