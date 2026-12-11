import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { asDeviceId, asPrincipalId, asSessionId, asWorkspaceId, UserScopeRegistry, type AccessScope } from '@ningbainb/dsh-user-scope'
import { afterEach, expect, it, vi } from 'vitest'
import { SKILL_EVALUATION_LEASE_MS, type SkillEvaluationPlan } from '../src/core/skill-evaluation.ts'
import { createTask, settleExecution, startExecution } from '../src/core/tasks.ts'
import { makeTaskBoardSkillEvaluationRoute, type SkillEvaluationCall, type SkillEvaluationModel } from '../src/host/skill-evaluation-route.ts'
import { makeTaskBoardSkillReleaseRoute } from '../src/host/skill-release-route.ts'
import { makeTaskBoardSkillOptimizationRoute } from '../src/host/skill-optimization-route.ts'
import { createSkillReleaseSource, privateSkillTrialOwner } from '../src/host/skill-release-source.ts'
import { HostTaskStoreV3 } from '../src/host/v3-file-store.ts'
import type { WebRoute } from '../src/host/v3-routes.ts'
import { realEpubPreview } from './fixtures/utility-epub.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skill-evaluation-'))
  roots.push(root)
  let now = 100
  let principal = 'local-owner'
  const owner = () => principal
  const storeOptions = { path: join(root, 'tasks-v3.json'), storage: 'sqlite' as const, now: () => now }
  const store = new HostTaskStoreV3(storeOptions)
  try {
    let task = createTask({ title: 'Reconcile a worksheet', description: '', prompt: 'Original task is private' }, 1, 'task')
    for (let index = 1; index <= 2; ++index) {
      const running = startExecution(task, index * 3, `execution-${index}`)
      running.execution.sessionId = `session-${index}`
      task = settleExecution(running.task, running.execution.id, 'succeeded', index * 3 + 1, undefined)
    }
    await store.save([task])
    const previous = "---\nname: 'check-totals'\ndescription: 'Review totals'\n---\n\n"
    const body = 'Use the exact approved total.'
    const seedCandidate = async (candidateOwner: () => string) => {
      await store.taskReviewStats(candidateOwner, { mode: 'active', revision: 0 })
      for (const execution of task.executions) {
        const key = { taskId: task.id, executionId: execution.id }
        const result = await store.runFeedback(key, candidateOwner)
        if (result.status !== 'ok') throw new Error('missing test run')
        await store.runFeedback(key, candidateOwner, { ...result.receipt, decision: 'accepted' })
      }
      await store.skillCandidates(candidateOwner, { kind: 'save', taskId: task.id, revision: 1, baseVersion: 0,
        name: 'check-totals', description: 'Review totals', manifest: previous + body + '\n', bodyOffset: previous.length,
        reason: 'Record the verified approach' })
      const result = await store.skillCandidates(candidateOwner, { kind: 'read', name: 'check-totals', version: 1 })
      if (result.status !== 'detail') throw new Error('missing test candidate')
      return result.candidate
    }
    const candidate = await seedCandidate(owner)
    const input = { id: 'user-evaluation-1', name: candidate.name, version: 1, digest: candidate.digest,
      baselineVersion: 0, provider: 'provider', model: 'configured-model', repetitions: 1, approved: true,
      cases: [{ input: 'Use row A', expected: 'Private reference A' }, { input: 'Use row B', expected: 'Private reference B' }] }
    return { store, storeOptions, input, body, previous, owner, seedCandidate,
      changeOwner: (value: string) => { principal = value }, advance: (ms: number) => { now += ms } }
  } catch (error) { await store.close(); throw error }
}

async function request(route: WebRoute, body?: unknown, options: {
  query?: string; ownerPeer?: boolean; onResponse?: (response: EventEmitter) => void
} = {}) {
  const input = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    url: route.path + (options.query ?? ''), method: body === undefined ? 'GET' : 'POST',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:44112', origin: 'http://127.0.0.1:44112', 'content-type': 'application/json' },
  }) as unknown as IncomingMessage
  const writeHead = vi.fn()
  const end = vi.fn()
  const response = Object.assign(new EventEmitter(), { writeHead, end, destroyed: false })
  options.onResponse?.(response)
  await route.handler(input, response as unknown as ServerResponse, options.ownerPeer === false ? undefined
    : { principal: { kind: 'owner' } } as never)
  return { status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0]?.[0] ?? 'null') }
}

it('binds trial enablement to exact evidence and restores only a previously active owner version', async () => {
  const { store, storeOptions, input, body, previous, owner, changeOwner } = await fixture()
  const publish = vi.fn()
  let matchingSkill = body
  let frozen = false
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete: async ({ prompt, skill }) => ({
      outcome: 'stop', text: skill === matchingSkill ? (prompt.endsWith('A') ? 'Private reference A' : 'Private reference B') : 'Different',
      usage: { inputTokens: 5, outputTokens: 3 }, ...(frozen ? { controlsDigest: 'a'.repeat(64) } : {}),
    }) }) }
  const evaluation = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  const release = makeTaskBoardSkillReleaseRoute(store, owner, () => true, publish)
  const other = new HostTaskStoreV3(storeOptions)
  const otherRelease = makeTaskBoardSkillReleaseRoute(other, owner, () => true, publish)
  const activate1 = { id: 'first-release', action: 'enable', name: input.name, version: 1, digest: input.digest,
    expectedRevision: 0, approved: true }
  try {
    expect(await request(release, activate1, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(release, { ...activate1, approved: false })).toMatchObject({ status: 400 })
    expect(await request(release, { ...activate1, action: 'restore' })).toMatchObject({ status: 422 })
    expect(await request(release, activate1)).toMatchObject({ status: 422 })
    expect(await request(evaluation, input)).toMatchObject({ status: 200 })
    expect(await request(release, activate1)).toMatchObject({ status: 422 })
    frozen = true
    expect(await request(evaluation, { ...input, id: 'verified-v1' })).toMatchObject({ status: 200 })
    const first = await request(release, activate1)
    expect(first).toMatchObject({ status: 200, body: { event: { revision: 1, version: 1, fromVersion: null,
      toVersion: 1, evaluationId: 'verified-v1' } } })
    expect(await request(otherRelease, activate1)).toEqual(first)
    expect(publish).toHaveBeenCalledTimes(1)
    const listing = await store.skillReleases(owner, { kind: 'catalog' })
    if (listing.kind !== 'catalog') throw new Error('missing runtime catalog')
    const [locator] = listing.skills
    expect(locator).toMatchObject({ name: input.name, version: 1, digest: input.digest, revision: 1 })
    expect(JSON.stringify(listing)).not.toContain(body)
    const principalId = asPrincipalId(owner())!
    const sessionId = asSessionId('session-1')!
    const workspaceId = asWorkspaceId('workspace-1')!
    const pairedId = asPrincipalId('paired-user')!
    const deviceId = asDeviceId('paired-device')!
    const local = { principalId, source: 'desktop' } as const
    const remote = { principalId: pairedId, deviceId, source: 'remote' } as const
    const registry = new UserScopeRegistry({ id: principalId, kind: 'local-profile', createdAt: 1 })
    registry.addPrincipal({ id: pairedId, kind: 'paired-device', createdAt: 2 })
    registry.registerDevice({ deviceId, principalId: pairedId, createdAt: 2, lastSeenAt: 2 })
    registry.registerSession({ sessionId, workspaceId, createdAt: 2, updatedAt: 2, createdByPrincipalId: principalId })
    registry.grantWorkspace({ principalId: pairedId, workspaceId, permission: 'use', createdAt: 2 })
    let requestScope: AccessScope | undefined
    let isLive = true
    let checksBeforeSharing: number | undefined
    const trialOwner = privateSkillTrialOwner({
      currentScope: () => requestScope,
      desktopScope: () => local,
      canAccess: registry.access.bind(registry),
      snapshot: () => {
        if (checksBeforeSharing !== undefined && checksBeforeSharing-- === 0) registry.grantSession(pairedId, sessionId)
        return registry.snapshot()
      },
    }, id => isLive && id === sessionId)
    const runtime = createSkillReleaseSource(store, trialOwner)
    expect(trialOwner(sessionId, { workspaceId })).toBe(principalId)
    expect(trialOwner(sessionId, { workspaceId: 'mismatched-workspace' })).toBeUndefined()
    expect(await runtime.catalog(sessionId)).toEqual([locator])
    expect(await runtime.catalog('other-session')).toBeUndefined()
    isLive = false
    expect(await runtime.load(sessionId, locator!)).toBeUndefined()
    isLive = true
    requestScope = remote
    expect(await runtime.catalog(sessionId)).toBeUndefined()
    requestScope = undefined
    checksBeforeSharing = 2
    expect(await runtime.load(sessionId, locator!)).toBeUndefined()
    expect(await runtime.catalog(sessionId)).toBeUndefined()
    registry.revokeDevice(deviceId, 3)
    expect(await runtime.load(sessionId, locator!)).toMatchObject({ skill: locator, body })

    matchingSkill = 'Verify the subtotal independently.'
    await store.skillCandidates(owner, { kind: 'save', taskId: 'task', revision: 1, baseVersion: 1,
      name: input.name, description: 'Review totals', manifest: previous + matchingSkill + '\n', bodyOffset: previous.length,
      reason: 'Add an independent subtotal check' })
    const updated = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: 2 })
    if (updated.status !== 'detail') throw new Error('missing updated candidate')
    const activate2 = { ...activate1, id: 'second-release', version: 2, digest: updated.candidate.digest, expectedRevision: 1 }
    expect(await request(evaluation, { ...input, ...pickEvaluationVersion(activate2), id: 'wrong-baseline' })).toMatchObject({ status: 200 })
    expect(await request(release, activate2)).toMatchObject({ status: 422 })
    expect(await request(evaluation, { ...input, ...pickEvaluationVersion(activate2), baselineVersion: 1, id: 'verified-v2' })).toMatchObject({ status: 200 })
    expect(await request(release, activate2)).toMatchObject({ status: 200, body: { event: { revision: 2, fromVersion: 1,
      toVersion: 2, evaluationId: 'verified-v2' } } })
    expect(await store.skillReleases(owner, { kind: 'resolve', reference: locator! })).toMatchObject({ kind: 'unavailable' })

    const restore = { ...activate1, id: 'restore-1', action: 'restore', expectedRevision: 2 }
    const raced = await Promise.all([request(release, restore), request(otherRelease, { ...restore, id: 'racing-restore' })])
    expect(raced.map(result => result.status).sort()).toEqual([200, 409])
    expect((await request(release, undefined, { query: `?name=${input.name}&version=1` })).body.state).toMatchObject({
      revision: 3, current: { version: 1 }, activatedBefore: true, history: [{ action: 'restore', fromVersion: 2, toVersion: 1 }, {}, {}],
    })
    const restored = await other.skillReleases(owner, { kind: 'catalog' })
    if (restored.kind !== 'catalog') throw new Error('missing restored catalog')
    expect(restored.skills[0]).toMatchObject({ version: 1, revision: 3 })
    expect(await other.skillReleases(owner, { kind: 'resolve', reference: restored.skills[0]! })).toMatchObject({ kind: 'definition', body })
    changeOwner('other-owner')
    expect(await request(release, undefined, { query: `?name=${input.name}&version=1` })).toMatchObject({ status: 404 })
    expect(await store.skillReleases(owner, { kind: 'catalog' })).toEqual({ kind: 'catalog', skills: [] })
    changeOwner('local-owner')
    expect(await request(release, { ...activate1, id: 'disable-1', action: 'disable', expectedRevision: 3 })).toMatchObject({ status: 200 })
    expect(await other.skillReleases(owner, { kind: 'catalog' })).toEqual({ kind: 'catalog', skills: [] })
    expect(publish).toHaveBeenCalledTimes(4)
  } finally { await Promise.all([store.close(), other.close()]) }
})

function pickEvaluationVersion(input: { version: number; digest: string }) {
  return { version: input.version, digest: input.digest }
}

it('grades real EPUB files against immutable local holdouts and settles the same request budget', async () => {
  const { store, storeOptions, owner, input, previous } = await fixture()
  const codec = realEpubPreview()
  const reopened = new HostTaskStoreV3(storeOptions)
  const workshop = { title: '研究 & 实践', author: 'Ada', language: 'zh-Hans', chapters: [
    { title: '准备', body: 'Read <row> & notes.\nNext line.\n\nContinue.' },
    { title: '记录', body: 'Save a copy.' },
  ] }
  const notes = { title: 'Field notes', chapters: [{ title: 'Entry', body: 'Record the actual result.' }] }
  const cases = [
    { input: 'Prepare the workshop publication', expected: JSON.stringify({ book: workshop }) },
    { input: 'Make the field notes booklet', expected: JSON.stringify({ book: notes }) },
  ]
  const hashes: string[] = []
  const preview = {
    ...codec,
    async generate(...args: Parameters<typeof codec.generate>) {
      const bytes = await codec.generate(...args)
      hashes.push(createHash('sha256').update(bytes).digest('hex'))
      return bytes
    },
  }
  const revisedBody = 'Keep the original text and preserve chapter order.'
  const complete = vi.fn<SkillEvaluationCall>().mockImplementation(async ({ prompt, skill }) => {
    const reference = prompt === cases[0]!.input ? workshop : notes
    const chapters = skill === revisedBody ? reference.chapters : reference.chapters.map(chapter => ({ ...chapter, body: 'A summary.' }))
    return { outcome: 'stop', text: JSON.stringify({ book: reference }),
      epubArguments: JSON.stringify({ operation: 'epub', book: { ...reference, chapters } }),
      controlsDigest: 'a'.repeat(64), usage: { inputTokens: 20, outputTokens: 15, totalTokens: 35 } }
  })
  const model = { ...configuredModel(complete), artifactGraders: ['book-epub'] as const }
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model, undefined, undefined, () => preview)
  const freeze = { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
    cases, approved: true, grader: 'book-epub' }
  try {
    expect(await request(route, freeze, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(route, { ...freeze, approved: false })).toMatchObject({ status: 400 })
    expect(await request(route, freeze)).toMatchObject({ status: 200, body: { holdout: { grader: 'book-epub', caseCount: 2, frozenAfterVersion: 1 } } })
    const revised = await saveEvaluationRevision(store, owner, input.name, 1, previous, revisedBody)
    const run = { ...input, ...pickEvaluationVersion(revised), baselineVersion: 1, holdout: true, grader: 'book-epub', cases }
    const legacyModel = makeTaskBoardSkillEvaluationRoute(store, owner, () => configuredModel(complete), undefined, undefined, () => preview)
    expect(await request(legacyModel, run)).toMatchObject({ status: 503 })
    expect(await request(route, { ...run, grader: undefined })).toMatchObject({ status: 409 })
    expect(await request(route, { ...run, cases: [cases[0], { ...cases[1], expected: JSON.stringify({ book: { ...notes, title: 'Different' } }) }] })).toMatchObject({ status: 409 })
    expect(complete).not.toHaveBeenCalled()

    const result = await request(route, run)
    expect(result).toMatchObject({ status: 200, body: { report: { status: 'completed', plan: { grader: 'book-epub', holdout: { grader: 'book-epub' } }, observations: [
      { variant: 'baseline', matched: false }, { variant: 'candidate', matched: true },
      { variant: 'candidate', matched: true }, { variant: 'baseline', matched: false },
    ] } } })
    expect(result.body.report.observations.map(({ artifactDigest }: { artifactDigest: string }) => artifactDigest)).toEqual(hashes)
    expect(hashes).toHaveLength(4)
    expect(complete.mock.calls.map(([{ signal: _, ...sample }]) => sample)).toEqual([
      { prompt: cases[0]!.input, skill: 'Use the exact approved total.', grader: 'book-epub', canDispatch: expect.any(Function) },
      { prompt: cases[0]!.input, skill: revisedBody, grader: 'book-epub', canDispatch: expect.any(Function) },
      { prompt: cases[1]!.input, skill: revisedBody, grader: 'book-epub', canDispatch: expect.any(Function) },
      { prompt: cases[1]!.input, skill: 'Use the exact approved total.', grader: 'book-epub', canDispatch: expect.any(Function) },
    ])
    expect(JSON.stringify(result.body)).not.toMatch(/Continue|A summary|Field notes|Prepare the workshop/u)
    expect(await request(route, run)).toEqual(result)
    expect(complete).toHaveBeenCalledTimes(4)
    expect(await reopened.skillEvaluations(owner, { kind: 'list', name: input.name, version: revised.version, offset: 0 })).toMatchObject({
      kind: 'list', reports: [result.body.report], budget: { limit: 48, remaining: 44 },
    })
  } finally { await Promise.all([codec.dispose(), reopened.close(), store.close()]) }
})

it('keeps admitted model usage and releases unused requests when an EPUB preview finishes after disconnect', async () => {
  const { store, owner, input } = await fixture()
  const codec = realEpubPreview()
  const book = { title: 'Lab notes', chapters: [{ title: 'Entry', body: 'Record the measurement.' }] }
  const requestInput = { ...input, grader: 'book-epub', cases: [{ input: 'Make the booklet', expected: JSON.stringify({ book }) }] }
  let started!: () => void
  const previewStarted = new Promise<void>(resolve => { started = resolve })
  let release!: () => void
  const delay = new Promise<void>(resolve => { release = resolve })
  const complete = vi.fn<SkillEvaluationCall>().mockResolvedValue({ outcome: 'stop',
    epubArguments: JSON.stringify({ operation: 'epub', book }), usage: { inputTokens: 9, outputTokens: 7, totalTokens: 16 } })
  const model = { ...configuredModel(complete), artifactGraders: ['book-epub'] as const }
  let response: EventEmitter | undefined
  let running: ReturnType<typeof request> | undefined
  try {
    const bytes = await codec.generate(book, undefined, AbortSignal.timeout(10_000))
    const unpack = vi.fn(codec.unpack)
    const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model, undefined, undefined, () => ({
      async generate() { started(); await delay; return bytes },
      unpack,
    }))
    running = request(route, requestInput, { onResponse: value => { response = value } })
    await previewStarted
    response?.emit('close')
    const read = () => request(route, undefined, { query: '?name=check-totals&version=1' })
    expect(await read()).toMatchObject({ status: 200, body: {
      reports: [{ status: 'interrupted', unsettled: true, observations: [] }], budget: { limit: 48, remaining: 47 },
    } })
    release()
    await running
    const final = await read()
    expect(final).toMatchObject({ status: 200, body: {
      reports: [{ status: 'interrupted', unsettled: false, observations: [{ variant: 'baseline', matched: false,
        usage: { inputTokens: 9, outputTokens: 7, totalTokens: 16 } }] }], budget: { remaining: 47 },
    } })
    expect(final.body.reports[0].observations[0]).not.toHaveProperty('artifactDigest')
    expect(unpack).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledTimes(1)
  } finally {
    response?.emit('close')
    release()
    await running?.catch(() => {})
    await Promise.all([codec.dispose(), store.close()])
  }
})

async function saveEvaluationRevision(
  store: HostTaskStoreV3, owner: () => string, name: string, baseVersion: number, previous: string, body: string,
) {
  expect(await store.skillCandidates(owner, { kind: 'save', taskId: 'task', revision: 1, baseVersion, name,
    description: 'Review totals', manifest: previous + body + '\n', bodyOffset: previous.length, reason: 'Check the next revision' }))
    .toMatchObject({ status: 'saved', version: baseVersion + 1 })
  const result = await store.skillCandidates(owner, { kind: 'read', name, version: baseVersion + 1 })
  if (result.status !== 'detail') throw new Error('missing revision')
  return result.candidate
}

it('uses the local preview output for calendar grades and keeps the expected events out of model calls and receipts', async () => {
  const { store, owner, input, body } = await fixture()
  const proof = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Fixture//Calendar//EN\r\nBEGIN:VEVENT\r\nUID:grade-1\r\nDTSTAMP:20270101T000000Z\r\n'
  const expected = JSON.stringify({ events: [{ summary: 'Private calendar reference', start: '2027-01-06T10:00+08:00' }] })
  const args = JSON.stringify({ operation: 'ics', filename: 'review.ics',
    events: [{ summary: 'Calendar request', start: '2027-01-06T02:00Z' }] })
  const grade = { ...input, grader: 'calendar-ics', cases: [{ input: 'Run a calendar preview', expected }] }
  const complete = vi.fn<SkillEvaluationCall>().mockResolvedValue({ outcome: 'stop', calendarArguments: args,
    text: expected, controlsDigest: 'a'.repeat(64), usage: { inputTokens: 20, outputTokens: 12 } })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const render = vi.fn().mockReturnValueOnce(proof + 'SUMMARY:Wrong label\r\nDTSTART:20270106T020000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
    .mockReturnValueOnce(proof + 'SUMMARY:Private calendar reference\r\nDTSTART:20270106T020000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model, undefined, () => render)
  try {
    const noPreview = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
    expect(await request(noPreview, grade)).toMatchObject({ status: 503 })
    expect(await request(route, { ...grade, approved: false })).toMatchObject({ status: 400 })
    expect(await request(route, { ...grade, grader: 'unknown' })).toMatchObject({ status: 400 })
    expect(await request(route, { ...grade, cases: [{ input: 'Run a calendar preview', expected: '2027-01-06' }] })).toMatchObject({ status: 400 })
    expect(complete).not.toHaveBeenCalled()

    const result = await request(route, grade)
    expect(result).toMatchObject({ status: 200, body: { report: { status: 'completed', plan: { grader: 'calendar-ics' }, observations: [
      { variant: 'baseline', matched: false, artifactDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) },
      { variant: 'candidate', matched: true, artifactDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) },
    ] } } })
    expect(complete.mock.calls.map(([{ signal: _, ...sample }]) => sample)).toEqual([
      { prompt: grade.cases[0]!.input, grader: 'calendar-ics', skill: undefined, canDispatch: expect.any(Function) },
      { prompt: grade.cases[0]!.input, grader: 'calendar-ics', skill: body, canDispatch: expect.any(Function) },
    ])
    expect(render.mock.calls).toEqual(Array.from({ length: 2 }, () => [
      [{ summary: 'Calendar request', start: '2027-01-06T02:00Z' }], 'review.ics',
    ]))
    expect(JSON.stringify(result.body)).not.toContain('Private calendar reference')
    expect(JSON.stringify(result.body)).not.toContain('Wrong label')
    expect(await request(route, grade)).toEqual(result)
    expect(complete).toHaveBeenCalledTimes(2)
  } finally { await store.close() }
})

it.each(['current', 'legacy'])('binds frozen calendar standards to their grader and normalized event criteria (%s)', async storage => {
  const { store, owner, input, previous } = await fixture()
  const withCases = (start: string) => [{ input: 'Calendar preview', expected: JSON.stringify({ events: [{ summary: 'Review', start }] }) }]
  const freeze = { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
    cases: withCases('2027-01-06T10:00+08:00'), approved: true, grader: 'calendar-ics' }
  const complete = vi.fn<SkillEvaluationCall>()
    .mockResolvedValueOnce({ outcome: 'stop', text: 'An ICS claim' })
    .mockResolvedValueOnce({ outcome: 'stop', calendarArguments: JSON.stringify({ operation: 'zip', paths: ['reports'] }) })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const render = vi.fn()
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model, undefined, () => render)
  try {
    if (storage === 'legacy') {
      const digest = (text: string) => createHash('sha256').update(text).digest('hex')
      expect(await store.skillEvaluations(owner, { kind: 'freeze-holdout', name: input.name,
        baselineVersion: 1, baselineDigest: input.digest, caseDigests: [{
          input: digest('Calendar preview'), expected: digest('[{"summary":"Review","start":"2027-01-06T02:00:00Z"}]'), grader: 'calendar-ics',
        }] })).toMatchObject({ kind: 'holdout' })
    }
    const frozen = await request(route, freeze)
    expect(frozen).toMatchObject({ status: 200, body: { holdout: { grader: 'calendar-ics', caseCount: 1, frozenAfterVersion: 1 } } })
    expect(await request(route, { ...freeze, cases: withCases('2027-01-06T02:00:00Z') })).toEqual(frozen)
    expect(await request(route, { ...freeze, grader: undefined })).toMatchObject({ status: 409 })
    const next = await saveEvaluationRevision(store, owner, input.name, 1, previous, 'Check calendar time zones.')
    const run = { ...input, ...pickEvaluationVersion(next), baselineVersion: 1, holdout: true, grader: 'calendar-ics' }
    expect(await request(route, { ...run, cases: withCases('2027-01-06T10:00:00Z') })).toMatchObject({ status: 409 })
    expect(await request(route, { ...run, cases: freeze.cases, grader: undefined })).toMatchObject({ status: 409 })
    expect(complete).not.toHaveBeenCalled()
    const result = await request(route, { ...run, cases: withCases('2027-01-06T02:00:00Z') })
    expect(result).toMatchObject({ status: 200, body: { report: { plan: { holdout: { grader: 'calendar-ics' } },
      observations: [{ matched: false }, { matched: false }] } } })
    expect(result.body.report.observations.every((sample: Record<string, unknown>) => !('outputDigest' in sample) && !('artifactDigest' in sample))).toBe(true)
    expect(render).not.toHaveBeenCalled()
  } finally { await store.close() }
})

it('derives reflection only from separate calendar inputs and leaves the paid request plan replayable', async () => {
  const { store, owner, input } = await fixture()
  const expected = JSON.stringify({ events: [{ summary: 'Review', start: '2027-01-06T10:00+08:00', end: '2027-01-06T11:00+08:00' }] })
  const calendarArguments = JSON.stringify({ operation: 'ics', events: [
    { summary: 'Review', start: '2027-01-06T10:00Z', end: '2027-01-06T11:00Z' },
  ] })
  const complete = vi.fn<SkillEvaluationCall>().mockResolvedValue({ outcome: 'stop', calendarArguments,
    usage: { inputTokens: 13, outputTokens: 8, totalTokens: 21 }, controlsDigest: 'a'.repeat(64) })
  const preview = () => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fixture//Calendar//EN', 'BEGIN:VEVENT',
    'UID:example', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Review',
    'DTSTART:20270106T100000Z', 'DTEND:20270106T110000Z', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => configuredModel(complete), undefined, () => preview)
  const cases = (...prompts: string[]) => prompts.map(prompt => ({ input: prompt, expected }))
  const run = { ...input, grader: 'calendar-ics', cases: cases('Review one calendar', 'Review another calendar') }
  const listing = () => request(route, undefined, { query: caseHistoryQuery })
  try {
    const receipt = await request(route, run)
    expect(receipt).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    expect((await listing()).body.reflection).toBeUndefined()
    expect(await request(route, { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
      approved: true, grader: 'calendar-ics', cases: cases('  Review one calendar\r\n', 'Untouched check') })).toMatchObject({ status: 200 })
    expect((await listing()).body.reflection).toBeUndefined()

    const independent = { ...run, id: 'verified-reflection-source', cases: cases('Migrate the schedule', 'Review time-zone transfer') }
    const compared = await request(route, independent)
    expect(compared).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    expect((await listing()).body.reflection).toEqual({
      evaluationId: independent.id, kind: 'calendar-utc-offset', supportingCases: 2,
    })
    expect(JSON.stringify(compared.body)).not.toContain('2027-01-06')
    expect(await request(route, independent)).toEqual(compared)
    expect(complete).toHaveBeenCalledTimes(8)
  } finally { await store.close() }
})

it('rejects automatic use of a reflected skill against an older freeze without normalized evidence before dispatch', async () => {
  const { store, owner, input, previous } = await fixture()
  const expected = { summary: 'Review', start: '2027-01-06T02:00:00Z', end: '2027-01-06T03:00:00Z' }
  const wrong = { ...expected, start: '2027-01-06T10:00:00Z', end: '2027-01-06T11:00:00Z' }
  const fixtures = (...prompts: string[]) => prompts.map(prompt => ({ input: prompt, expected: JSON.stringify({ events: [expected] }) }))
  const legacy = fixtures('  Review for evaluation\r\n', 'Legacy independent case')
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const complete = vi.fn<SkillEvaluationCall>().mockResolvedValue({ outcome: 'stop', controlsDigest: 'a'.repeat(64),
    calendarArguments: JSON.stringify({ operation: 'ics', events: [wrong] }), usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } })
  const model = configuredModel(complete)
  const preview = () => 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Fixture//Calendar//EN\r\nBEGIN:VEVENT\r\nUID:fixture\r\n' +
    'DTSTAMP:20270101T000000Z\r\nSUMMARY:Review\r\nDTSTART:20270106T100000Z\r\nDTEND:20270106T110000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model,
    { ready: () => true, changed: () => {} }, () => preview)
  try {
    expect(await store.skillEvaluations(owner, { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
      caseDigests: legacy.map(fixture => ({ input: digest(fixture.input), expected: digest(JSON.stringify([expected])), grader: 'calendar-ics' })),
    })).toMatchObject({ kind: 'holdout' })
    const base = await saveEvaluationRevision(store, owner, input.name, 1, previous, 'Export the calendar.')
    expect(await request(route, { kind: 'freeze-holdout', name: input.name, baselineVersion: 2, baselineDigest: base.digest,
      approved: true, grader: 'calendar-ics', cases: fixtures('A fresh reference', 'A second fresh reference') })).toMatchObject({ status: 200 })
    const trainingId = 'calendar-reflection-training'
    expect(await request(route, { ...input, ...pickEvaluationVersion(base), id: trainingId, grader: 'calendar-ics',
      cases: fixtures('Review for evaluation', 'Review a different calendar') })).toMatchObject({ status: 200 })
    expect(await store.skillCandidates(owner, { kind: 'save', taskId: 'task', revision: 1, baseVersion: 2, name: input.name,
      description: 'Review totals', manifest: previous + 'Export the calendar and compare UTC times.\n', bodyOffset: previous.length,
      reason: 'Repair the timing requirement', reflectionEvaluationId: trainingId })).toEqual({ status: 'saved', version: 3 })
    const latest = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: 3 })
    if (latest.status !== 'detail') throw new Error('missing reflected candidate')
    expect(await request(route, { ...input, ...pickEvaluationVersion(latest.candidate), id: 'unverified-reflection-trial',
      baselineVersion: 1, grader: 'calendar-ics', holdout: true, automaticTrial: { expectedRevision: 1 }, repetitions: 2, cases: legacy,
    })).toEqual({ status: 409, body: { code: 'skill-reflection-holdout-unverified' } })
    expect(complete).toHaveBeenCalledTimes(4)
    expect(await request(route, undefined, { query: '?name=check-totals&version=3' }))
      .toMatchObject({ body: { reports: [], budget: { remaining: 44 } } })
  } finally { await store.close() }
})

it('freezes one owner-approved set of digests per baseline across concurrent hosts and restart', async () => {
  const { store, storeOptions, input, owner, seedCandidate, changeOwner } = await fixture()
  const second = new HostTaskStoreV3(storeOptions)
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => undefined)
  const secondRoute = makeTaskBoardSkillEvaluationRoute(second, owner, () => undefined)
  const freeze = { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
    cases: input.cases, approved: true }
  const query = '?holdout=1&name=check-totals&baselineVersion=1'
  try {
    expect(await request(route, freeze, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(route, { ...freeze, approved: false })).toMatchObject({ status: 400 })
    expect(await request(route, { ...freeze, baselineVersion: 2 })).toMatchObject({ status: 404 })
    expect(await request(route, { ...freeze, baselineDigest: '0'.repeat(64) })).toMatchObject({ status: 409 })
    expect(await request(route, undefined, { query })).toEqual({ status: 200, body: { holdout: null } })

    const changed = { ...freeze, cases: [{ input: 'Other case', expected: 'Other answer' }] }
    const results = await Promise.all([request(route, freeze), request(secondRoute, changed)])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const saved = results.find(result => result.status === 200)
    const selected = results[0]?.status === 200 ? freeze : changed
    expect(saved).toEqual({ status: 200, body: { holdout: { baselineVersion: 1, baselineDigest: input.digest,
      frozenAfterVersion: 1, frozenAt: 100, caseCount: selected.cases.length } } })
    expect(await request(secondRoute, selected)).toEqual(saved)
    expect(await request(secondRoute, undefined, { query })).toEqual(saved)
    expect(await request(secondRoute, undefined, { query, ownerPeer: false })).toMatchObject({ status: 403 })
    changeOwner('other-owner')
    await seedCandidate(owner)
    expect(await request(secondRoute, undefined, { query })).toEqual({ status: 200, body: { holdout: null } })
    changeOwner('local-owner')
    await Promise.all([store.close(), second.close()])

    const db = new DatabaseSync(join(dirname(storeOptions.path), 'tasks-v3.sqlite'))
    try {
      const row = db.prepare('SELECT * FROM task_skill_evaluation_holdouts_v1').get()!
      expect(JSON.stringify(row)).not.toMatch(/Use row|Private reference|Other case|Other answer/u)
      expect(JSON.parse(String(row.case_digests))).toHaveLength(selected.cases.length)
      expect(() => db.exec('UPDATE task_skill_evaluation_holdouts_v1 SET frozen_after_version = 2')).toThrow()
      expect(() => db.exec('DELETE FROM task_skill_evaluation_holdouts_v1')).toThrow()
      expect(() => db.exec('INSERT OR REPLACE INTO task_skill_evaluation_holdouts_v1 SELECT * FROM task_skill_evaluation_holdouts_v1')).toThrow()
    } finally { db.close() }
    const reopened = new HostTaskStoreV3(storeOptions)
    try {
      expect(await request(makeTaskBoardSkillEvaluationRoute(reopened, owner, () => undefined), undefined, { query })).toEqual(saved)
    } finally { await reopened.close() }
  } finally { await Promise.all([store.close(), second.close()]) }
})

it('credits exact frozen cases only for a later version and keeps manual receipts usable', async () => {
  const { store, storeOptions, input, body, previous, owner } = await fixture()
  const complete = vi.fn<SkillEvaluationCall>().mockImplementation(async ({ prompt }) => ({
    outcome: 'stop', text: prompt === 'Use row A' ? 'Private reference A' : 'Private reference B',
    usage: { inputTokens: 5, outputTokens: 3 },
  }))
  const model = configuredModel(complete)
  const prepare = vi.spyOn(model, 'prepare')
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  try {
    const v2 = await saveEvaluationRevision(store, owner, input.name, 1, previous, 'Check the line items.')
    const freeze = { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
      cases: input.cases, approved: true }
    const frozen = await request(route, freeze)
    expect(frozen).toMatchObject({ status: 200, body: { holdout: { baselineVersion: 1, frozenAfterVersion: 2 } } })
    const run = { ...input, baselineVersion: 1, holdout: true }
    expect(await request(route, { ...run, ...pickEvaluationVersion(v2) })).toMatchObject({
      status: 409, body: { code: 'skill-evaluation-holdout-conflict' },
    })
    const v3 = await saveEvaluationRevision(store, owner, input.name, 2, previous, 'Check the total independently.')
    const target = { ...run, ...pickEvaluationVersion(v3) }
    const changedAnswer = [{ ...input.cases[0], expected: 'Edited answer' }, input.cases[1]]
    const mismatches = [
      { ...target, baselineVersion: 2 },
      { ...target, cases: input.cases.slice().reverse() },
      { ...target, cases: input.cases.slice(0, 1) },
      { ...target, cases: [{ ...input.cases[0], input: 'Use row A twice' }, input.cases[1]] },
      { ...target, cases: changedAnswer },
    ]
    for (const invalid of mismatches) {
      expect(await request(route, invalid)).toMatchObject({ status: 409, body: { code: 'skill-evaluation-holdout-conflict' } })
    }
    expect(await request(route, { ...target, holdout: frozen.body.holdout })).toMatchObject({ status: 400 })
    expect(prepare).not.toHaveBeenCalled()

    const { holdout: _, ...manual } = target
    const adhoc = await request(route, { ...manual, id: 'manual-evaluation', cases: changedAnswer })
    expect(adhoc).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    expect(adhoc.body.report.plan).not.toHaveProperty('holdout')
    complete.mockClear()
    const result = await request(route, { ...target, cases: [{ ...input.cases[0], expected: ' Private reference A\r\n' }, input.cases[1]] })
    expect(result).toMatchObject({ status: 200, body: { report: { status: 'completed', plan: {
      baselineDigest: input.digest, candidateDigest: v3.digest, holdout: frozen.body.holdout,
    } } } })
    expect(complete.mock.calls.map(([sample]) => [sample.prompt, sample.skill])).toEqual([
      ['Use row A', body], ['Use row A', v3.body], ['Use row B', v3.body], ['Use row B', body],
    ])
    expect(JSON.stringify(complete.mock.calls)).not.toContain('Private reference')
    expect(JSON.stringify(result)).not.toMatch(/Use row|Private reference/u)
    expect(await request(route, target)).toEqual(result)
    expect(complete).toHaveBeenCalledTimes(4)
    await store.close()
    const reopened = new HostTaskStoreV3(storeOptions)
    try {
      expect(await request(makeTaskBoardSkillEvaluationRoute(reopened, owner, () => undefined), undefined,
        { query: '?name=check-totals&version=3' })).toMatchObject({
        status: 200, body: { reports: [result.body.report, adhoc.body.report], eligibleHoldouts: [frozen.body.holdout] },
      })
    } finally { await reopened.close() }
  } finally { await store.close() }
})

it('freezes both sides of an owner-approved comparison and stores model evidence without including answers in the requests', async () => {
  const { store, storeOptions, input, body, owner, changeOwner } = await fixture()
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>()
    .mockImplementation(async ({ prompt, skill }) => ({ outcome: 'stop', text: !skill ? 'Incorrect'
      : prompt === 'Use row A' ? 'Private reference A' : 'Private reference B', usage: { inputTokens: 5, outputTokens: 3 } }))
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  try {
    expect(await request(route, { ...input, approved: false })).toMatchObject({ status: 400 })
    expect(await request(route, input, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(route, { ...input, digest: '0'.repeat(64) })).toMatchObject({ status: 409 })
    expect(complete).not.toHaveBeenCalled()
    const finished = await request(route, input)
    expect(finished).toMatchObject({ status: 200, body: { report: { status: 'completed', plan: {
      candidateDigest: input.digest, provider: 'provider', model: 'configured-model', caseDigests: [{}, {}],
    }, observations: [
      { variant: 'baseline', matched: false, usage: { inputTokens: 5, outputTokens: 3 } },
      { variant: 'candidate', matched: true }, { variant: 'candidate', matched: true }, { variant: 'baseline', matched: false },
    ] } } })
    expect(complete.mock.calls.map(([sample]) => [sample.prompt, sample.skill])).toEqual([
      ['Use row A', undefined], ['Use row A', body], ['Use row B', body], ['Use row B', undefined],
    ])
    expect(JSON.stringify(complete.mock.calls)).not.toContain('Private reference')
    expect(JSON.stringify(finished)).not.toMatch(/Private reference|Original task is private|Use row [AB]/u)
    expect(await request(route, input)).toEqual(finished)
    expect(await request(route, { ...input, repetitions: 2 })).toMatchObject({ status: 409 })
    expect(complete).toHaveBeenCalledTimes(4)
    changeOwner('different-owner')
    expect(await request(route, undefined, { query: '?name=check-totals&version=1' })).toMatchObject({ status: 200, body: { reports: [] } })
    changeOwner('local-owner')
    await store.close()
    const reopened = new HostTaskStoreV3(storeOptions)
    try {
      expect(await request(makeTaskBoardSkillEvaluationRoute(reopened, owner, () => undefined), undefined,
        { query: '?name=check-totals&version=1' })).toMatchObject({ status: 200, body: { reports: [finished.body.report] } })
    } finally { await reopened.close() }
  } finally { await store.close() }
})

it('admits one evaluation across Host instances and keeps a cancelled attempt without dispatching another', async () => {
  const { store, storeOptions, input, owner } = await fixture()
  const other = new HostTaskStoreV3(storeOptions)
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let response: EventEmitter | undefined
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>().mockImplementation(async ({ signal }) => {
    markEntered()
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    await waiting
    return { outcome: 'cancelled' }
  })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  const otherRoute = makeTaskBoardSkillEvaluationRoute(other, owner, () => model)
  const running = request(route, input, { onResponse: value => { response = value } })
  try {
    await entered
    const query = '?name=check-totals&version=1'
    const during = await request(otherRoute, undefined, { query })
    expect(await request(otherRoute, { ...input, id: 'a-different-run' })).toMatchObject({ status: 409, body: { code: 'skill-evaluation-busy' } })
    response?.emit('close')
    expect(await request(route, undefined, { query })).toMatchObject({ status: 200, body: {
      reports: [{ status: 'interrupted', unsettled: true, observations: [] }],
      budget: { limit: 48, remaining: 47, windowMs: 86_400_000 },
    } })
    expect(during).toMatchObject({ status: 200, body: { budget: { remaining: 44 } } })
    release()
    await running
    expect(await request(otherRoute, undefined, { query })).toMatchObject({ status: 200, body: {
      reports: [{ status: 'interrupted', observations: [{ variant: 'baseline', outcome: 'cancelled' }] }],
      budget: { remaining: 47 },
    } })
    expect(complete).toHaveBeenCalledTimes(1)
  } finally {
    response?.emit('close')
    release()
    await running.catch(() => {})
    await Promise.all([store.close(), other.close()])
  }
})

it('retains late usage for an expired attempt and keeps its replacement independent', async () => {
  const { store, storeOptions, input, owner, advance } = await fixture()
  const replacement = new HostTaskStoreV3(storeOptions)
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const complete = vi.fn<Awaited<ReturnType<SkillEvaluationModel['prepare']>>['complete']>()
    .mockImplementationOnce(async () => {
      markEntered()
      await waiting
      return { outcome: 'stop', text: 'Late reply', usage: { inputTokens: 9, outputTokens: 2 } }
    })
    .mockResolvedValue({ outcome: 'stop', text: 'Replacement reply', usage: { inputTokens: 5, outputTokens: 1 } })
  const model: SkillEvaluationModel = { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: async () => ({ invalidated: new AbortController().signal, complete }) }
  const running = request(makeTaskBoardSkillEvaluationRoute(store, owner, () => model), input)
  try {
    await entered
    advance(SKILL_EVALUATION_LEASE_MS + 1)
    const route = makeTaskBoardSkillEvaluationRoute(replacement, owner, () => model)
    const query = '?name=check-totals&version=1'
    expect(await request(route, undefined, { query })).toMatchObject({ status: 200, body: {
      reports: [{ id: input.id, status: 'interrupted', unsettled: true, observations: [] }],
      budget: { remaining: 47 },
    } })
    expect(await request(route, { ...input, id: 'replacement' })).toMatchObject({ status: 200, body: {
      report: { status: 'completed', id: 'replacement', unsettled: false },
    } })
    release()
    expect(await running).toMatchObject({ status: 200, body: { report: { id: input.id, status: 'interrupted', unsettled: false,
      observations: [{ variant: 'baseline', usage: { inputTokens: 9, outputTokens: 2 } }],
    } } })
    expect(await request(route, input)).toEqual(await running)
    expect(await request(route, undefined, { query })).toMatchObject({ status: 200, body: { budget: { remaining: 43 } } })
    expect(complete).toHaveBeenCalledTimes(5)
  } finally {
    release()
    await running.catch(() => {})
    await Promise.all([store.close(), replacement.close()])
  }
})

const day = 86_400_000
const caseHistoryQuery = '?name=check-totals&version=1'

function maximumEvaluation(input: Awaited<ReturnType<typeof fixture>>['input']) {
  return { ...input, repetitions: 3, cases: [...input.cases,
    { input: 'Use row C', expected: 'Private reference C' }, { input: 'Use row D', expected: 'Private reference D' },
  ] }
}

function configuredModel(complete: SkillEvaluationCall): SkillEvaluationModel {
  return { providers: () => ['provider'], models: async () => ['configured-model'],
    prepare: vi.fn(async () => ({ invalidated: new AbortController().signal, complete })) }
}

it('reserves the full remaining allowance across hosts and versions and preserves retries at exhaustion', async () => {
  const { store, storeOptions, input, previous, owner, advance } = await fixture()
  const other = new HostTaskStoreV3(storeOptions)
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const complete = vi.fn<SkillEvaluationCall>().mockImplementation(async () => {
    if (complete.mock.calls.length === 25) {
      markEntered()
      await waiting
    }
    return { outcome: 'stop', text: 'Evaluated', usage: { inputTokens: 5, outputTokens: 2 } }
  })
  const model = configuredModel(complete)
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  const otherRoute = makeTaskBoardSkillEvaluationRoute(other, owner, () => model)
  let running: ReturnType<typeof request> | undefined
  try {
    const first = maximumEvaluation(input)
    const completed = await request(route, first)
    expect(completed).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    expect(complete).toHaveBeenCalledTimes(24)
    await store.skillCandidates(owner, { kind: 'save', taskId: 'task', revision: 1, baseVersion: 1, name: input.name,
      description: 'Review totals', manifest: previous + 'Compute totals independently.\n', bodyOffset: previous.length,
      reason: 'Use an independent total' })
    const version = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: 2 })
    if (version.status !== 'detail') throw new Error('missing second candidate version')
    advance(1_000)
    const second = { ...first, id: 'version-2-budget', version: 2, digest: version.candidate.digest }
    running = request(route, second)
    await entered
    const during = await request(otherRoute, undefined, { query: caseHistoryQuery })
    expect(await request(otherRoute, { ...first, id: 'parallel' })).toMatchObject({ status: 409, body: { code: 'skill-evaluation-busy' } })
    expect(await request(otherRoute, second)).toMatchObject({ status: 200, body: { report: { status: 'running' } } })
    advance(30)
    release()
    expect(await running).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    expect(complete).toHaveBeenCalledTimes(48)
    expect(await request(otherRoute, input)).toMatchObject({ status: 409, body: { code: 'skill-evaluation-conflict' } })
    expect(await request(otherRoute, first)).toEqual(completed)
    const blocked = { ...input, id: 'blocked-by-budget' }
    expect(await request(otherRoute, blocked)).toEqual({ status: 429, body: {
      code: 'skill-evaluation-budget-exhausted', budget: { limit: 48, remaining: 0, requested: 4, windowMs: day },
    } })
    expect(during).toMatchObject({ status: 200, body: { budget: { remaining: 0 } } })
    expect(model.prepare).toHaveBeenCalledTimes(2)
    expect(complete).toHaveBeenCalledTimes(48)

    await store.close()
    await other.close()
    const restarted = new HostTaskStoreV3(storeOptions)
    try {
      const restartedRoute = makeTaskBoardSkillEvaluationRoute(restarted, owner, () => model)
      advance(day - 1_031)
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 0 } } })
      advance(1)
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 24 } } })
      advance(1_000)
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 25 } } })
      const corrected = { kind: 'begin', id: 'clock-correction', plan: completed.body.report.plan } as const
      expect(await restarted.skillEvaluations(owner, corrected)).toMatchObject({ kind: 'created' })
      advance(-1_001)
      expect(await restarted.skillEvaluations(owner, { kind: 'dispatch', id: corrected.id, ordinal: 0 }))
        .toMatchObject({ kind: 'report', report: { status: 'interrupted', observations: [] } })
      advance(1_001)
      expect(await request(restartedRoute, blocked)).toMatchObject({ status: 200, body: { report: { id: blocked.id, status: 'completed' } } })
      expect(complete).toHaveBeenCalledTimes(52)
    } finally { await restarted.close() }
  } finally {
    release()
    await running?.catch(() => {})
    await Promise.all([store.close(), other.close()])
  }
})

it('keeps the budget, active lease, and repeated request ID separate for another owner of the same ledger', async () => {
  const { store, storeOptions, input, owner, seedCandidate } = await fixture()
  const other = new HostTaskStoreV3(storeOptions)
  const otherOwner = () => 'other-owner'
  let markEntered!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const complete = vi.fn<SkillEvaluationCall>().mockImplementationOnce(async () => {
    markEntered()
    await waiting
    return { outcome: 'failed' }
  }).mockResolvedValue({ outcome: 'stop', text: 'Evaluated', usage: { inputTokens: 5, outputTokens: 2 } })
  const model = configuredModel(complete)
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
  const otherRoute = makeTaskBoardSkillEvaluationRoute(other, otherOwner, () => model)
  let running: ReturnType<typeof request> | undefined
  try {
    const otherCandidate = await seedCandidate(otherOwner)
    running = request(route, maximumEvaluation(input))
    await entered
    expect(await request(otherRoute, undefined, { query: caseHistoryQuery, ownerPeer: false })).toMatchObject({ status: 403 })
    const receipt = await request(otherRoute, { ...input, digest: otherCandidate.digest })
    expect(receipt).toMatchObject({ status: 200, body: { report: { id: input.id, status: 'completed' } } })
    expect(await request(route, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 24 } } })
    expect(await request(otherRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: {
      budget: { remaining: 44 }, reports: [receipt.body.report],
    } })
    release()
    expect(await running).toMatchObject({ status: 200, body: { report: { status: 'interrupted' } } })
    expect(await request(route, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 47 } } })
    expect(complete).toHaveBeenCalledTimes(5)
  } finally {
    release()
    await running?.catch(() => {})
    await Promise.all([store.close(), other.close()])
  }
})

it('charges an unresolved admitted call after restart and ages legacy attempts from their lease-end upper bound', async () => {
  const { store, storeOptions, input, owner, advance } = await fixture()
  const complete = vi.fn<SkillEvaluationCall>().mockResolvedValue({ outcome: 'stop', text: 'Evaluated', usage: { inputTokens: 5, outputTokens: 2 } })
  const model = configuredModel(complete)
  try {
    const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model)
    const completed = await request(route, input)
    expect(completed).toMatchObject({ status: 200, body: { report: { status: 'completed' } } })
    const { plan, observations } = completed.body.report as { plan: SkillEvaluationPlan; observations: unknown[] }
    const interrupted = { ...input, id: 'unresolved-after-restart' }
    expect(await store.skillEvaluations(owner, { kind: 'begin', id: interrupted.id, plan })).toMatchObject({ kind: 'created' })
    expect(await store.skillEvaluations(owner, { kind: 'dispatch', id: interrupted.id, ordinal: 0 })).toEqual({ kind: 'admitted' })
    await store.close()

    const legacy = new DatabaseSync(join(dirname(storeOptions.path), 'tasks-v3.sqlite'))
    try {
      // A v1 host writes only the receipt and in-flight ordinal, with no individual timestamps.
      legacy.prepare(`INSERT INTO task_skill_evaluations_v1
        (principal_id, id, name, version, created_at, expires_at, status, plan, observations, in_flight)
        VALUES (?, ?, ?, ?, ?, ?, 'interrupted', ?, ?, 1)`)
        .run(owner(), 'legacy-v1-evaluation', input.name, 1, 100, 100 + SKILL_EVALUATION_LEASE_MS,
          JSON.stringify(plan), JSON.stringify(observations.slice(0, 1)))
    } finally { legacy.close() }

    advance(SKILL_EVALUATION_LEASE_MS)
    const restarted = new HostTaskStoreV3(storeOptions)
    try {
      const restartedRoute = makeTaskBoardSkillEvaluationRoute(restarted, owner, () => model)
      const receipt = await request(restartedRoute, interrupted)
      expect(receipt).toMatchObject({ status: 200, body: { report: { status: 'interrupted', unsettled: true, observations: [] } } })
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: {
        budget: { remaining: 41 },
        reports: expect.arrayContaining([{ ...receipt.body.report }, expect.objectContaining({
          id: 'legacy-v1-evaluation', status: 'interrupted', unsettled: true, observations: observations.slice(0, 1),
        })]),
      } })
      expect(complete).toHaveBeenCalledTimes(4)
      advance(day - SKILL_EVALUATION_LEASE_MS)
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 46 } } })
      advance(SKILL_EVALUATION_LEASE_MS)
      expect(await request(restartedRoute, undefined, { query: caseHistoryQuery })).toMatchObject({ body: { budget: { remaining: 48 } } })
    } finally { await restarted.close() }
  } finally { await store.close() }
})

it('requires live owner consent before automatic trial and replays a finished activation without provider calls', async () => {
  const { store, owner, input, body, previous } = await fixture()
  let matchingBody = body
  const nextBody = 'Use the separately validated worksheet check.'
  const prepared = vi.fn(async () => ({
    invalidated: new AbortController().signal,
    complete: async ({ prompt, skill }: { prompt: string; skill?: string }) => ({
      outcome: 'stop' as const,
      text: skill === matchingBody ? input.cases.find(sample => sample.input === prompt)!.expected : 'Different',
      usage: { inputTokens: 9, outputTokens: 3, totalTokens: 12 },
      controlsDigest: 'a'.repeat(64),
    }),
  }))
  const model = { providers: () => ['provider'], models: async () => ['configured-model'], prepare: prepared }
  let ready = true
  const changed = vi.fn()
  const route = makeTaskBoardSkillEvaluationRoute(store, owner, () => model, { ready: () => ready, changed })
  const release = makeTaskBoardSkillReleaseRoute(store, owner, () => true, () => {})
  try {
    expect(await request(route, input)).toMatchObject({ status: 200 })
    expect(await request(release, { id: 'activate-approved-baseline', action: 'enable', name: input.name,
      version: 1, digest: input.digest, expectedRevision: 0, approved: true })).toMatchObject({ status: 200 })
    expect(await request(route, { kind: 'freeze-holdout', name: input.name, baselineVersion: 1, baselineDigest: input.digest,
      cases: input.cases, approved: true })).toMatchObject({ status: 200 })
    expect(await store.skillCandidates(owner, { kind: 'save', taskId: 'task', revision: 1, baseVersion: 1, name: input.name,
      description: 'Review totals', manifest: previous + nextBody + '\n', bodyOffset: previous.length,
      reason: 'Improve verified worksheet results' })).toMatchObject({ status: 'saved' })
    const next = await store.skillCandidates(owner, { kind: 'read', name: input.name, version: 2 })
    if (next.status !== 'detail') throw new Error('Missing validated trial candidate')
    const authorized = { ...input, id: 'authorized-auto-trial', version: 2, digest: next.candidate.digest,
      baselineVersion: 1, repetitions: 2, holdout: true, automaticTrial: { expectedRevision: 1 } }
    prepared.mockClear()
    ready = false
    expect(await request(route, authorized)).toMatchObject({ status: 503 })
    ready = true
    expect(await request(route, authorized, { ownerPeer: false })).toMatchObject({ status: 403 })
    expect(await request(route, { ...authorized, cases: [
      input.cases[0], { input: `\r\n${input.cases[0]!.input} `, expected: input.cases[0]!.expected },
    ] })).toMatchObject({ status: 400 })
    const stale = { ...authorized, id: 'stale-auto-trial', automaticTrial: { expectedRevision: 2 } }
    expect(await request(route, stale)).toMatchObject({ status: 200, body: {
      report: { status: 'interrupted' }, automaticRelease: { kind: 'conflict' },
    } })
    expect(prepared).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()

    matchingBody = nextBody
    const applied = await request(route, authorized)
    expect(applied).toMatchObject({ status: 200, body: { report: { status: 'completed',
      plan: { automaticTrial: { expectedRevision: 1 } } }, automaticRelease: { kind: 'transitioned' } } })
    expect(prepared).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await request(route, authorized)).toEqual({ ...applied, body: {
      ...applied.body, automaticRelease: { kind: 'replayed' },
    } })
    expect(prepared).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await store.skillReleases(owner, { kind: 'state', name: input.name, version: 2 })).toMatchObject({
      state: { revision: 2, current: { version: 2 }, automatic: { status: 'trial', accepted: 0, needsWork: 0 } },
    })
  } finally { await store.close() }
})

it('binds idle approval to the current owner, release, frozen case digests and provider generation', async () => {
  const owner = () => 'local-owner'
  const name = 'calendar-export'
  const digest = 'a'.repeat(64)
  const approval = {
    kind: 'arm', id: 'approved-optimization', name, version: 1, digest,
    provider: 'provider', model: 'configured-model', approved: true,
    cases: [
      { input: 'First private fixture', expected: JSON.stringify({ events: [{ summary: 'First event', start: '2027-01-01' }] }) },
      { input: 'Second private fixture', expected: JSON.stringify({ events: [{ summary: 'Second event', start: '2027-01-02' }] }) },
    ],
  }
  const status = { id: approval.id, name, version: 1, state: 'queued', provider: approval.provider, model: approval.model,
    maxRequests: 8, createdAt: 1, expiresAt: 2 }
  const skillOptimization = vi.fn(async () => ({ kind: 'status', status }))
  const store = {
    skillOptimization,
    skillEvaluations: async () => ({ kind: 'list', reflection: { evaluationId: 'independent-failures' } }),
    skillReleases: async () => ({ kind: 'state', state: { current: { version: 1, digest }, revision: 3 } }),
    taskReviewStats: async () => ({ status: 'ok', stats: { mode: 'active', revision: 2 } }),
  }
  const models = vi.fn(async () => ['configured-model'])
  const authorizationKey = vi.fn(() => 'route-generation-1')
  const prepare = vi.fn()
  const model = { providers: () => ['provider'], models, authorizationKey, prepare }
  const context = {
    reviewOwner: owner,
    resolveModel: () => model,
    resolveArtifacts: () => ({ format: vi.fn(), pack: vi.fn() }),
    resolveCalendarPreview: () => vi.fn(),
    release: { ready: () => true, changed: vi.fn() },
  }
  const backgroundEnabled = vi.fn(() => true)
  const route = makeTaskBoardSkillOptimizationRoute(store as unknown as Parameters<typeof makeTaskBoardSkillOptimizationRoute>[0],
    context, backgroundEnabled)
  expect(await request(route, approval, { ownerPeer: false })).toMatchObject({ status: 403 })
  expect(await request(route, { ...approval, approved: false })).toMatchObject({ status: 400 })
  expect(models).not.toHaveBeenCalled()
  expect(skillOptimization).not.toHaveBeenCalled()

  authorizationKey.mockReturnValueOnce('route-generation-old')
  expect(await request(route, approval)).toMatchObject({ status: 409 })
  expect(skillOptimization).not.toHaveBeenCalled()

  const result = await request(route, approval)
  expect(result).toEqual({ status: 200, body: { status, available: true } })
  expect(skillOptimization).toHaveBeenCalledTimes(1)
  expect(skillOptimization).toHaveBeenCalledWith(expect.any(Function), { kind: 'arm', plan: expect.objectContaining({
    id: approval.id, name, version: 1, digest, provider: approval.provider, model: approval.model,
    authorizationKey: 'route-generation-1', expectedReleaseRevision: 3, reviewRevision: 2,
    reflectionEvaluationId: 'independent-failures',
    caseDigests: approval.cases.map(sample => expect.objectContaining({
      grader: 'calendar-ics', input: createHash('sha256').update(sample.input).digest('hex'),
    })),
  }) })
  expect(prepare).not.toHaveBeenCalled()

  backgroundEnabled.mockReturnValue(false)
  expect(await request(route, { kind: 'cancel', id: approval.id })).toMatchObject({ status: 200, body: { available: false } })
  expect(skillOptimization).toHaveBeenLastCalledWith(expect.any(Function), { kind: 'cancel', id: approval.id })
})
