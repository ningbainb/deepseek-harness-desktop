import { buildSessionHeader, SessionId, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import type { GrowthCaptureReference } from '../src/core/growth-observations.ts'
import { directGrowthMemoryRequestBody, readGrowthInputEvidence, verifyDurableGrowthCapture } from '../src/host/turn-growth-durable-source.ts'

type Open = Parameters<typeof verifyDurableGrowthCapture>[0]['open']
type ReadHandle = Awaited<ReturnType<Open>>
type UserEvent = SessionEvent<'user/message'>

const id = SessionId('growth-capture-source')
const start: SessionEvent<'turn/start'> = { type: 'turn/start', seq: SessionSeq(100_000), time: 10, data: { turn: 7 } }
const end: SessionEvent<'turn/end'> = { type: 'turn/end', seq: SessionSeq(100_020), time: 42, data: { turn: 7, reason: { kind: 'completed' } } }
const inputSource = { kind: 'user' as const, rpcId: 'prompt-rpc-7' }
const differentRpcSource = { ...inputSource, rpcId: 'prompt-rpc-8' }

function message(text: string): UserEvent {
  return {
    type: 'user/message', seq: SessionSeq(100_003), time: 12, surfaceOp: 'append',
    data: { role: 'user', id: 'growth-input' as UserEvent['data']['id'], source: inputSource, content: [{ type: 'text', text }] },
  }
}

const input = message('  Correction: This project uses pnpm.  ')
const reference: GrowthCaptureReference = {
  source: { sessionId: id, workspaceId: 'growth-workspace', seq: end.seq, time: end.time, inputSeq: input.seq, inputTime: input.time, kind: 'correction' },
  startSeq: start.seq, startTime: start.time, turn: start.data.turn,
  inputDigest: '7ecc0391677a1ff7b14ba85afda0a7d025cf0ac3b534ab817c3f65e54b414a90',
}

function fixture(overrides?: Partial<ReadHandle>) {
  const events = new Map<number, readonly SessionEvent[]>([[start.seq, [start]], [input.seq, [input]], [end.seq, [end]]])
  const read = vi.fn<ReadHandle['read']>(async offset => ({ eventState: 'detached', events: events.get(offset ?? -1) ?? [] }))
  const close = vi.fn(async () => {})
  const handle: ReadHandle = {
    id, header: buildSessionHeader(id), inheritedEventCount: SessionLogOffset(0), access: 'read', read, close,
    async append() { throw new Error('read handle cannot append') },
    async flush() { throw new Error('read handle cannot flush') },
    [Symbol.asyncDispose]: close,
    ...overrides,
  }
  const open = vi.fn<Open>(async () => handle)
  return { events, open, read, close, persistence: { open } }
}

describe('durable growth source', () => {
  it('uses one read handle and exact limits for all three positions in a large persisted session', async () => {
    const run = fixture()
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('verified')
    expect(run.open).toHaveBeenCalledExactlyOnceWith(id, 'read')
    expect(run.read.mock.calls).toEqual([[100_000, 1], [100_003, 1], [100_020, 1]])
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('waits for the live durability checkpoint before opening an accepted log prefix', async () => {
    const run = fixture()
    const checkpoint = Promise.withResolvers<boolean>()
    const flush = vi.fn(() => checkpoint.promise)
    const capture = verifyDurableGrowthCapture(run.persistence, reference, () => true, flush)
    await vi.waitFor(() => expect(flush).toHaveBeenCalledExactlyOnceWith(id))
    expect(run.open).not.toHaveBeenCalled()
    checkpoint.resolve(true)
    await expect(capture).resolves.toBe('verified')
    expect(run.open).toHaveBeenCalledOnce()
  })

  it('does not read an accepted live prefix after a failed durability checkpoint', async () => {
    const run = fixture()
    const flush = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('flush failed'))
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true, flush)).resolves.toBe('retry')
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true, flush)).resolves.toBe('retry')
    expect(run.open).not.toHaveBeenCalled()
  })

  it('rechecks permission after a successful live durability checkpoint', async () => {
    const run = fixture()
    let current = true
    const flush = async () => { current = false; return true }
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => current, flush)).resolves.toBe('invalid')
    expect(run.open).not.toHaveBeenCalled()
  })

  it.each([start.seq, input.seq, end.seq])('retries if the durable prefix has not reached sequence %i', async seq => {
    const run = fixture()
    run.events.delete(seq)
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('retry')
    expect(run.read.mock.calls.at(-1)).toEqual([seq, 1])
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('retries a temporarily missing log and a failing checkpoint read', async () => {
    const run = fixture()
    run.open.mockRejectedValueOnce(Object.assign(new Error('fixture not persisted'), { name: 'SessionPersistenceNotFoundError' }))
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('retry')
    expect(run.read).not.toHaveBeenCalled()
    run.read.mockRejectedValueOnce(new Error('fixture I/O error'))
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('retry')
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('refuses a corrupted durable prefix', async () => {
    const run = fixture()
    run.open.mockRejectedValueOnce(Object.assign(new Error('fixture corrupt'), { name: 'SessionPersistenceCorruptionError' }))
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('invalid')
    expect(run.read).not.toHaveBeenCalled()
  })

  it.each<Partial<SessionHeader>>([
    { id: SessionId('different-session') }, { isSeeded: true }, { parentSession: SessionId('parent-session') },
    { origin: 'subagent' }, { delegationDepth: 1 },
  ])('rejects a non-normal persisted header %o without reading events', async changes => {
    const run = fixture({ header: { ...buildSessionHeader(id), ...changes } })
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('invalid')
    expect(run.read).not.toHaveBeenCalled()
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('rejects inherited events even if the header otherwise describes an ordinary session', async () => {
    const run = fixture({ inheritedEventCount: SessionLogOffset(1) })
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('invalid')
    expect(run.read).not.toHaveBeenCalled()
    expect(run.close).toHaveBeenCalledOnce()
  })

  it.each<[string, number, SessionEvent[]]>([
    ['start from a different turn', start.seq, [{ ...start, data: { turn: 8 } }]],
    ['wrong start time', start.seq, [{ ...start, time: start.time + 1 }]],
    ['wrong input position', input.seq, [{ ...input, seq: SessionSeq(input.seq + 1) }]],
    ['different classified body', input.seq, [message('Correction: The project uses npm.')]],
    ['different raw wrapper with the same parsed body', input.seq, [message('Correction: This project uses pnpm.')]],
    ['different RPC identity', input.seq, [{ ...input, data: { ...input.data, source: differentRpcSource } }]],
    ['different message identity', input.seq, [{ ...input, data: { ...input.data, id: 'other-message' as UserEvent['data']['id'] } }]],
    ['multiple events returned for one position', input.seq, [input, end]],
    ['interrupted turn', end.seq, [{ ...end, data: { ...end.data, reason: { kind: 'interrupted' } } }]],
    ['fork closer', end.seq, [{ ...end, data: { ...end.data, reason: { kind: 'forked' } } }]],
  ])('rejects a persisted %s', async (_label, seq, events) => {
    const run = fixture()
    run.events.set(seq, events)
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => true)).resolves.toBe('invalid')
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('rejects an out-of-order capture before touching the source', async () => {
    const run = fixture()
    const impossible = { ...reference, startSeq: input.seq }
    await expect(verifyDurableGrowthCapture(run.persistence, impossible, () => true)).resolves.toBe('invalid')
    expect(run.open).not.toHaveBeenCalled()
  })

  it('does not open the source with a stale grant', async () => {
    const run = fixture()
    await expect(verifyDurableGrowthCapture(run.persistence, reference, async () => false)).resolves.toBe('invalid')
    expect(run.open).not.toHaveBeenCalled()
  })

  it('does not read any event after authorization changes during open', async () => {
    const run = fixture()
    const opened = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const open = run.open.getMockImplementation()!
    run.open.mockImplementationOnce(async (...args) => {
      const handle = await open(...args)
      opened.resolve()
      await release.promise
      return handle
    })
    let current = true
    const pending = verifyDurableGrowthCapture(run.persistence, reference, () => current)
    await Promise.race([opened.promise, pending])
    current = false
    release.resolve()
    await expect(pending).resolves.toBe('invalid')
    expect(run.read).not.toHaveBeenCalled()
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('does not read the next event or certify the result after a revoked read', async () => {
    const run = fixture()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = run.read.getMockImplementation()!
    run.read.mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      return read(...args)
    })
    let current = true
    const pending = verifyDurableGrowthCapture(run.persistence, reference, () => current)
    await Promise.race([started.promise, pending])
    current = false
    release.resolve()
    await expect(pending).resolves.toBe('invalid')
    expect(run.read.mock.calls).toEqual([[start.seq, 1]])
    expect(run.close).toHaveBeenCalledOnce()
  })

  it('checks authorization again after the handle closes', async () => {
    const run = fixture()
    let current = true
    run.close.mockImplementationOnce(async () => { current = false })
    await expect(verifyDurableGrowthCapture(run.persistence, reference, () => current)).resolves.toBe('invalid')
    expect(run.read).toHaveBeenCalledTimes(3)
    expect(run.close).toHaveBeenCalledOnce()
  })
})

describe('qualified growth input', () => {
  it('binds the exact direct text and input identity to the digest', () => {
    expect(readGrowthInputEvidence(input)).toEqual({ kind: 'correction', seq: input.seq, time: input.time, digest: reference.inputDigest })
    expect(directGrowthMemoryRequestBody(input)).toBeUndefined()
    expect(directGrowthMemoryRequestBody(input, 'correction')).toBe('This project uses pnpm.')
    const memory = message('Please remember: This project uses pnpm.   ')
    expect(readGrowthInputEvidence(memory)).toEqual({
      kind: 'memory-request', seq: input.seq, time: input.time,
      digest: '6e8cecd723ca97d8af600fa51e492d162157dd541cdad64aa65c801510f97d6a',
    })
    expect(directGrowthMemoryRequestBody(memory)).toBe('This project uses pnpm.')
  })

  it.each(['    Correction: example.', '> Correction: example.', 'Correction: "example"', 'Correction: a question?',
    '请记住：这是第一行。\n这是第二行。', 'Correction: 42', 'Correction:'])('retains direct input classification for %s', text => {
    expect(readGrowthInputEvidence(message(text))?.kind).toBe(text === 'Correction: 42' ? 'correction' : undefined)
  })

  it('discards alternate principals and messages without a direct RPC identity before inspecting content', () => {
    const content = vi.fn(() => input.data.content)
    const pairedSource = { ...inputSource, principal: { kind: 'device' } }
    for (const source of [pairedSource, { kind: 'user' as const }]) {
      expect(readGrowthInputEvidence({ ...input, data: {
        ...input.data, source, get content() { return content() },
      } })).toBeUndefined()
    }
    expect(content).not.toHaveBeenCalled()
  })
})
