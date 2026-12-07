import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { combineTaskRunModelCost, parseTaskRunModelCost } from '../src/core/task-run-cost.ts'
import { makeTaskBoardRunCostRoute } from '../src/host/run-cost-route.ts'

const controller = {
  requestCount: 2, pricedRequests: 1, unknownRequests: 1,
  estimates: [{ currency: 'USD', amount: '0.000000000001' }],
}
const delegated = {
  requestCount: 2, pricedRequests: 2, unknownRequests: 0,
  estimates: [{ currency: 'EUR', amount: '0.1' }, { currency: 'USD', amount: '0.000000000002' }],
}
const exact = [{ currency: 'EUR', amount: '0.1' }, { currency: 'USD', amount: '0.000000000003' }]

it('combines only recorded currency amounts without floating point rounding', () => {
  const totals = combineTaskRunModelCost(controller, delegated)
  expect(totals).toEqual({ controller, delegated, estimates: exact })
  expect(parseTaskRunModelCost(totals)).toEqual(totals)
  expect(parseTaskRunModelCost({ controller: { ...controller, pricedRequests: 2 } })).toBeUndefined()
  expect(parseTaskRunModelCost({ controller: {
    ...controller, estimates: [{ currency: 'USD', amount: '1.0000000000001' }],
  } })).toBeUndefined()
})

it('checks the current acceptance and never publishes internal metering identities', async () => {
  const proof = { sourceVersion: 'a'.repeat(64), revision: 3 }
  const readAcceptedTaskRunModelCost = vi.fn(async () => ({ sessionId: 'private-session', messageId: 'private-message', controller }))
  const readDelegated = vi.fn(() => delegated)
  const owner = vi.fn(() => 'owner')
  const route = makeTaskBoardRunCostRoute({ readAcceptedTaskRunModelCost }, owner, () => readDelegated)
  const request = async (ownerPeer: boolean, revision = '3') => {
    const query = new URLSearchParams({ taskId: 'task', executionId: 'execution', sourceVersion: proof.sourceVersion, revision })
    const input = Object.assign(Readable.from([]), {
      url: route.path + '?' + query, method: 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:44000' },
    }) as unknown as IncomingMessage
    const writeHead = vi.fn()
    const end = vi.fn()
    const response = Object.assign(new EventEmitter(), { writeHead, end, destroyed: false }) as unknown as ServerResponse
    await route.handler(input, response, ownerPeer ? { principal: { kind: 'owner' } } as never : undefined)
    return { status: writeHead.mock.calls[0]?.[0], headers: writeHead.mock.calls[0]?.[1], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
  }

  expect(await request(false)).toMatchObject({ status: 403 })
  expect(await request(true, '')).toMatchObject({ status: 400 })
  expect(readAcceptedTaskRunModelCost).not.toHaveBeenCalled()
  expect(await request(true)).toMatchObject({
    status: 200, headers: { 'cache-control': 'no-store' },
    body: { controller, delegated, estimates: exact },
  })
  expect(readAcceptedTaskRunModelCost).toHaveBeenCalledWith({ taskId: 'task', executionId: 'execution' }, owner, proof)
  expect(readDelegated).toHaveBeenCalledWith('private-session', 'private-message')
  const published = (await request(true)).body
  expect(JSON.stringify(published)).not.toMatch(/private-session|private-message/u)

  readAcceptedTaskRunModelCost.mockResolvedValueOnce(undefined as never)
  expect(await request(true)).toMatchObject({ status: 404 })
  readAcceptedTaskRunModelCost.mockResolvedValueOnce(null as never)
  expect(await request(true)).toMatchObject({ status: 200, body: null })
})
