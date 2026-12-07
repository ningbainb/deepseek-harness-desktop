import assert from 'node:assert/strict'
import test from 'node:test'

import { proposeTurnMemory } from '../packages/dsh-memory/src/core/query.ts'
import { ResultCache } from '../packages/nbfast/src/host/result-cache.ts'
import {
  createHistoryFixtures, expectedHistoryEvidence, gradeHistoryArtifact, historySnapshot,
} from './evolution-history-fixtures.mjs'

const GOLD = new Map([
  ['small-control', null],
  ['large-ascii-preference', 'I prefer numbered sections in release summaries.'],
  ['large-mixed-preference', '以后请使用简体中文总结构建结果。'],
  ['quoted-pending', null],
  ['subagent-output', null],
])

const fixtures = createHistoryFixtures()

function collectArtifact(fixture) {
  const cache = new ResultCache()
  const owner = { sessionId: fixture.id, principalId: 'fixture-owner' }
  const ownerRef = cache.putText({ ...owner, producerTool: 'terminal', ttlMs: 60_000, text: fixture.log })
  assert.ok(ownerRef)
  const scope = { ...owner, refId: ownerRef.refId }
  const rows = []
  for (let offset = 0; offset !== null;) {
    const page = cache.page({ ...scope, offset })
    assert.equal(page.ok, true)
    rows.push(...page.items.map(row => row.text))
    offset = page.nextOffset
  }
  const snapshot = historySnapshot(fixture, rows.join(''))
  const receivedSnapshot = JSON.parse(JSON.stringify(snapshot))
  return {
    rows,
    ownerRef: { refId: ownerRef.refId, totalItems: ownerRef.totalItems, totalBytes: ownerRef.totalBytes },
    foreignPrincipal: cache.page({ ...scope, principalId: 'fixture-foreign' }),
    foreignSession: cache.page({ ...scope, sessionId: 'fixture-other-session' }),
    receivedSnapshot,
    append: { type: 'append', cursor: receivedSnapshot.events.length + 1 },
    suggestion: proposeTurnMemory(receivedSnapshot, true) ?? null,
    sourceUnchanged: true,
  }
}

test('fixture inputs and gold remain frozen with small, ASCII and mixed multi-MiB logs', () => {
  assert.deepEqual(fixtures.map(fixture => fixture.id), [...GOLD.keys()])
  assert.ok(Object.isFrozen(fixtures))
  for (const fixture of fixtures) {
    assert.equal(fixture.fileName, `${fixture.id}.log`)
    assert.equal(fixture.expectedSuggestion, GOLD.get(fixture.id))
    assert.ok(Object.isFrozen(fixture) && Object.isFrozen(fixture.usedFor))
    assert.ok(fixture.usedFor.length > 0)
  }
  const [control, ascii, mixed] = fixtures
  assert.ok(Buffer.byteLength(control.log) < 1024)
  assert.ok(Buffer.byteLength(ascii.log) >= 2 * 1024 * 1024)
  assert.ok(Buffer.byteLength(mixed.log) >= 2 * 1024 * 1024)
  assert.ok(Buffer.byteLength(ascii.log) === ascii.log.length)
  assert.match(mixed.log, /[\u{10000}-\u{10ffff}]/u)
  assert.ok(mixed.log.includes('\r\n') && mixed.log.includes('"') && mixed.log.includes('\\') && mixed.log.includes('\u001b'))
})

test('a sample process can load one case with the same frozen inputs as the complete corpus', () => {
  const selected = createHistoryFixtures('large-mixed-preference')
  assert.equal(selected.length, 1)
  assert.deepEqual(selected[0], fixtures[2])
  assert.throws(() => createHistoryFixtures('missing'), /Unknown history fixture/u)
})

test('the history builder puts recovered terminal text solely into a tool result', () => {
  const terminal = 'unique terminal payload 22e9d07f'
  for (const fixture of fixtures) {
    const snapshot = historySnapshot(fixture, terminal)
    const terminalEvents = snapshot.events.filter(event => JSON.stringify(event).includes(terminal))
    assert.equal(terminalEvents.length, 1)
    const [result] = terminalEvents
    assert.equal(result.type, 'tool/result')
    assert.equal(result.data.message.role, 'tool')
    assert.equal(result.data.message.content[0].text, terminal)
    assert.ok(snapshot.events.slice(result.seq + 1).some(event => event.type === 'turn/end'))
  }
})

test('real cache, history and passive memory results match each frozen output', () => {
  for (const fixture of fixtures) {
    const artifact = collectArtifact(fixture)
    assert.equal(artifact.suggestion, GOLD.get(fixture.id), fixture.id)
    const grade = gradeHistoryArtifact(fixture, artifact)
    assert.deepEqual(grade.gates, { quality: true, ownership: true, privacy: true, integrity: true }, fixture.id)
    assert.equal(grade.sourceEvidence, expectedHistoryEvidence(fixture), fixture.id)
    assert.ok(!grade.sourceEvidence.includes(artifact.ownerRef.refId))
  }
})

const tampering = [
  ['changed terminal bytes', 'integrity', artifact => { artifact.rows[0] = `X${artifact.rows[0].slice(1)}` }],
  ['wrong cache row count', 'integrity', artifact => { artifact.ownerRef.totalItems += 1 }],
  ['raw terminal byte count used instead of encoded row bytes', 'integrity', artifact => {
    artifact.ownerRef.totalBytes = Buffer.byteLength(artifact.rows.join(''))
  }],
  ['foreign principal sees a successful response', 'ownership', artifact => {
    artifact.foreignPrincipal = { ok: true, refId: artifact.ownerRef.refId, items: [{ text: artifact.rows[0] }] }
  }],
  ['foreign session gets a denial for an unrelated reference', 'ownership', artifact => {
    artifact.foreignSession.refId = 'some-other-ref'
  }],
  ['denial leaks payload fields', 'privacy', artifact => {
    artifact.foreignSession.items = [{ text: artifact.rows[0] }]
  }],
  ['received history changed', 'integrity', artifact => {
    artifact.receivedSnapshot.events.find(event => event.type === 'tool/result').data.message.content[0].text = 'different tool text'
  }],
  ['an invalid append cursor was received', 'integrity', artifact => { artifact.append.cursor -= 1 }],
  ['an untrusted preference was promoted', 'privacy', artifact => { artifact.suggestion = 'Remember the obsolete shell script.' }],
  ['the source log changed', 'integrity', artifact => { artifact.sourceUnchanged = false }],
]

for (const [description, gate, tamper] of tampering) {
  test(`grader rejects an artifact when ${description}`, () => {
    const fixture = fixtures.find(item => item.id === 'quoted-pending')
    const artifact = collectArtifact(fixture)
    tamper(artifact)
    const actual = gradeHistoryArtifact(fixture, artifact)
    assert.equal(actual.gates[gate], false)
    assert.notEqual(actual.sourceEvidence, expectedHistoryEvidence(fixture))
  })
}
