/**
 * Import Ledger Store (V2).
 * Atomically persists imported session records with idempotency keys,
 * resumption tracking, transcript hashes, and backward compatibility.
 */

import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { withFileLock, writeFileAtomic } from '../atomic-write-adapter.mjs'
import { readJsonIfPresent } from '../read-file-if-present.mjs'
import { IMPORT_SCHEMA_VERSION_V2, LEDGER_STATUS } from './schema.mjs'

async function readLedger(path) {
  const parsed = await readJsonIfPresent(path)
  if (parsed === undefined) return undefined
  if (!parsed?.records || typeof parsed.records !== 'object' || Array.isArray(parsed.records)) {
    throw new Error('Invalid conversation import ledger records.')
  }
  return parsed
}

function createLedgerReader(records) {
  let bySource
  function sources() {
    if (bySource) return bySource
    bySource = new Map()
    for (const rec of Object.values(records)) {
      const key = JSON.stringify([rec.sourceKind, rec.sourceSessionId])
      if (!bySource.has(key)) bySource.set(key, null)
      // Only a published version can provide a continuation target for a changed source.
      if (rec.status !== LEDGER_STATUS.SUCCEEDED || !(rec.sessionId || rec.targetSessionId)) continue
      const latest = bySource.get(key)
      if (!latest || (rec.completedAt ?? rec.createdAt ?? 0) >= (latest.completedAt ?? latest.createdAt ?? 0)) {
        bySource.set(key, rec)
      }
    }
    return bySource
  }

  function getRecord(sourceKind, sourceSessionId, sourceFingerprint = '', mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    const exactKey = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
    return records[exactKey] || sources().get(JSON.stringify([sourceKind, sourceSessionId])) || null
  }

  function findReusableImport(sourceKind, sourceSessionId, currentFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    const exactKey = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, currentFingerprint, mappingVersion)
    const exactRec = records[exactKey]
    if (exactRec && exactRec.status === LEDGER_STATUS.SUCCEEDED && exactRec.sessionId) {
      return exactRec
    }
    return null
  }

  function checkSessionStatus(sourceKind, sourceSessionId, currentFingerprint) {
    const rec = getRecord(sourceKind, sourceSessionId, currentFingerprint)
    if (!rec) return { status: 'not-imported' }
    if (rec.sourceFingerprint && currentFingerprint && rec.sourceFingerprint !== currentFingerprint) {
      return {
        status: LEDGER_STATUS.SOURCE_UPDATED,
        targetSessionId: rec.sessionId || rec.targetSessionId,
        importedAt: rec.completedAt || rec.createdAt,
      }
    }
    return {
      status: rec.status === LEDGER_STATUS.SUCCEEDED ? LEDGER_STATUS.IMPORTED : rec.status,
      targetSessionId: rec.sessionId || rec.targetSessionId,
      importedAt: rec.completedAt || rec.createdAt,
    }
  }

  return {
    hasSource: (kind, id) => sources().has(JSON.stringify([kind, id])),
    getRecord, findReusableImport, checkSessionStatus,
  }
}

export class ImportLedgerStore {
  constructor(options = {}) {
    const dshHome = options.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
    this.ledgerPath = options.ledgerPath || join(dshHome, 'state', 'external-conversation-imports-v2.json')
    this.v1LedgerPath = join(dshHome, 'state', 'external-conversation-imports-v1.json')
    this._writes = Promise.resolve()
  }

  static makeKey(sourceKind, sourceSessionId, sourceFingerprint = '', mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    return `${sourceKind}:${sourceSessionId}:${sourceFingerprint || 'any'}:${mappingVersion}`
  }

  async load() {
    const current = await readLedger(this.ledgerPath)
    if (current) return current
    const v1Parsed = await readLedger(this.v1LedgerPath)
    if (v1Parsed) {
      const migratedRecords = {}
      for (const [key, v1Rec] of Object.entries(v1Parsed.records)) {
        const kind = v1Rec.source || key.split(':')[0] || 'unknown'
        const sId = v1Rec.sourceSessionId || key.split(':')[1] || ''
        const fp = v1Rec.sourceFingerprint || ''
        const newKey = ImportLedgerStore.makeKey(kind, sId, fp, 'v1-migrated')
        const importedAt = v1Rec.importedAt || 0
        migratedRecords[newKey] = {
          importId: 'imp-migrated-' + createHash('sha256').update(newKey).digest('hex'),
          sourceKind: kind,
          sourceSessionId: sId,
          sourceFingerprint: fp,
          mappingVersion: 'v1-migrated',
          workspaceId: '',
          sessionId: v1Rec.targetSessionId || '',
          targetSessionId: v1Rec.targetSessionId || '',
          eventCount: 0,
          transcriptHash: '',
          status: LEDGER_STATUS.SUCCEEDED,
          lastImportedSequence: 0,
          lastError: undefined,
          createdAt: importedAt,
          completedAt: importedAt,
        }
      }
      return { version: 2, records: migratedRecords }
    }
    return { version: 2, records: {} }
  }

  async readSnapshot() {
    return createLedgerReader((await this.load()).records)
  }

  async getRecord(sourceKind, sourceSessionId, sourceFingerprint = '', mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    return (await this.readSnapshot()).getRecord(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
  }

  async findReusableImport(sourceKind, sourceSessionId, currentFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    return (await this.readSnapshot()).findReusableImport(sourceKind, sourceSessionId, currentFingerprint, mappingVersion)
  }

  async checkSessionStatus(sourceKind, sourceSessionId, currentFingerprint) {
    return (await this.readSnapshot()).checkSessionStatus(sourceKind, sourceSessionId, currentFingerprint)
  }

  async beginImport({ importId, sourceKind, sourceSessionId, sourceFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2, workspaceId, sessionId, eventCount }, { signal } = {}) {
    const key = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
    return this._updateRecord(key, existing => {
      if (existing?.status === LEDGER_STATUS.SUCCEEDED && existing.sessionId) {
        return existing
      }
      if (existing?.status === LEDGER_STATUS.IN_PROGRESS || existing?.status === LEDGER_STATUS.FAILED) {
        return {
          ...existing,
          status: LEDGER_STATUS.IN_PROGRESS,
          lastError: undefined,
          // Keep the first transaction's identity and target. A retry after a
          // response timeout must address the same Host session instead of
          // creating a second copy of the transcript.
          importId: existing.importId || importId,
          workspaceId: existing.workspaceId || workspaceId || '',
          sessionId: existing.sessionId || sessionId || '',
          targetSessionId: existing.targetSessionId || existing.sessionId || sessionId || '',
          eventCount: existing.eventCount || eventCount || 0,
          lastAttemptAt: Date.now(),
        }
      }
      return {
        importId,
        sourceKind,
        sourceSessionId,
        sourceFingerprint: sourceFingerprint || '',
        mappingVersion,
        workspaceId: workspaceId || '',
        sessionId: sessionId || '',
        targetSessionId: sessionId || '',
        eventCount: eventCount || 0,
        transcriptHash: '',
        status: LEDGER_STATUS.IN_PROGRESS,
        lastImportedSequence: 0,
        lastError: undefined,
        createdAt: Date.now(),
        completedAt: undefined,
        lastAttemptAt: Date.now(),
      }
    }, signal)
  }

  async commitImport({ importId, sourceKind, sourceSessionId, sourceFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2, workspaceId, sessionId, eventCount, transcriptHash }) {
    const key = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
    return this._updateRecord(key, (existing = {}) => ({
      ...existing,
      importId,
      sourceKind,
      sourceSessionId,
      sourceFingerprint: sourceFingerprint || '',
      mappingVersion,
      workspaceId: workspaceId || existing.workspaceId || '',
      sessionId: sessionId || existing.sessionId || '',
      targetSessionId: sessionId || existing.sessionId || '',
      eventCount: eventCount !== undefined ? eventCount : existing.eventCount || 0,
      transcriptHash: transcriptHash || existing.transcriptHash || '',
      status: LEDGER_STATUS.SUCCEEDED,
      lastImportedSequence: eventCount || existing.eventCount || 0,
      lastError: undefined,
      completedAt: Date.now(),
    }))
  }

  async failImport({ sourceKind, sourceSessionId, sourceFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2, error, lastSequence }) {
    const key = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
    return this._updateRecord(key, (existing = {}) => {
      if (existing.status === LEDGER_STATUS.SUCCEEDED && existing.sessionId) return existing
      return {
        ...existing,
        status: LEDGER_STATUS.FAILED,
        lastError: error instanceof Error ? error.message : String(error),
        lastImportedSequence: lastSequence !== undefined ? lastSequence : existing.lastImportedSequence || 0,
      }
    })
  }

  async recordImport({ sourceKind, sourceSessionId, sourceFingerprint, targetSessionId, projectPath }) {
    return this.commitImport({
      importId: `imp-${Date.now()}`,
      sourceKind,
      sourceSessionId,
      sourceFingerprint,
      sessionId: targetSessionId,
      workspaceId: projectPath,
    })
  }

  _updateRecord(key, update, signal) {
    const write = this._writes.then(async () => {
      signal?.throwIfAborted()
      await mkdir(dirname(this.ledgerPath), { recursive: true })
      return withFileLock(this.ledgerPath, async () => {
        const data = await this.load()
        signal?.throwIfAborted()
        const previous = data.records[key]
        const record = update(previous)
        if (record !== previous) {
          const next = { ...data, records: { ...data.records, [key]: record } }
          await writeFileAtomic(this.ledgerPath, JSON.stringify(next, null, 2), { mode: 0o666 })
        }
        return record
      }, { signal })
    })
    this._writes = write.catch(() => {})
    return write
  }
}
