/**
 * Import Ledger Store (V2).
 * Atomically persists imported session records with idempotency keys,
 * resumption tracking, transcript hashes, and backward compatibility.
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { IMPORT_SCHEMA_VERSION_V2, LEDGER_STATUS } from './schema.mjs'

async function readLedger(path) {
  let content
  try {
    content = await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
  const parsed = JSON.parse(content)
  if (!parsed?.records || typeof parsed.records !== 'object' || Array.isArray(parsed.records)) {
    throw new Error('Invalid conversation import ledger records.')
  }
  return parsed
}

export class ImportLedgerStore {
  constructor(options = {}) {
    const dshHome = options.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
    this.ledgerPath = options.ledgerPath || join(dshHome, 'state', 'external-conversation-imports-v2.json')
    this.v1LedgerPath = join(dshHome, 'state', 'external-conversation-imports-v1.json')
    this._cache = null
    this._writes = Promise.resolve()
  }

  static makeKey(sourceKind, sourceSessionId, sourceFingerprint = '', mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    return `${sourceKind}:${sourceSessionId}:${sourceFingerprint || 'any'}:${mappingVersion}`
  }

  async load() {
    if (this._cache) return this._cache
    this._loading ??= this._read().finally(() => { this._loading = undefined })
    return this._loading
  }

  async _read() {
    const current = await readLedger(this.ledgerPath)
    if (current) {
      this._cache = current
      return current
    }
    const v1Parsed = await readLedger(this.v1LedgerPath)
    if (v1Parsed) {
      const migratedRecords = {}
      for (const [key, v1Rec] of Object.entries(v1Parsed.records)) {
        const kind = v1Rec.source || key.split(':')[0] || 'unknown'
        const sId = v1Rec.sourceSessionId || key.split(':')[1] || ''
        const fp = v1Rec.sourceFingerprint || ''
        const newKey = ImportLedgerStore.makeKey(kind, sId, fp, 'v1-migrated')
        migratedRecords[newKey] = {
          importId: `imp-migrated-${Date.now()}`,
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
          createdAt: v1Rec.importedAt || Date.now(),
          completedAt: v1Rec.importedAt || Date.now(),
        }
      }
      this._cache = {
        version: 2,
        records: migratedRecords,
      }
      return this._cache
    }

    this._cache = {
      version: 2,
      records: {},
    }
    return this._cache
  }

  async getRecord(sourceKind, sourceSessionId, sourceFingerprint = '', mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    const data = await this.load()
    const exactKey = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, sourceFingerprint, mappingVersion)
    if (data.records[exactKey]) return data.records[exactKey]

    // Only a published version can provide a continuation target for a changed source.
    let latest = null
    for (const rec of Object.values(data.records)) {
      if (rec.sourceKind !== sourceKind || rec.sourceSessionId !== sourceSessionId
        || rec.status !== LEDGER_STATUS.SUCCEEDED || !(rec.sessionId || rec.targetSessionId)) continue
      if (!latest || (rec.completedAt ?? rec.createdAt ?? 0) >= (latest.completedAt ?? latest.createdAt ?? 0)) latest = rec
    }
    return latest
  }

  async findReusableImport(sourceKind, sourceSessionId, currentFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2) {
    const data = await this.load()
    const exactKey = ImportLedgerStore.makeKey(sourceKind, sourceSessionId, currentFingerprint, mappingVersion)
    const exactRec = data.records[exactKey]
    if (exactRec && exactRec.status === LEDGER_STATUS.SUCCEEDED && exactRec.sessionId) {
      return exactRec
    }
    return null
  }

  async checkSessionStatus(sourceKind, sourceSessionId, currentFingerprint) {
    const rec = await this.getRecord(sourceKind, sourceSessionId, currentFingerprint)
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

  async beginImport({ importId, sourceKind, sourceSessionId, sourceFingerprint, mappingVersion = IMPORT_SCHEMA_VERSION_V2, workspaceId, sessionId, eventCount }) {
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
    })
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

  _updateRecord(key, update) {
    const write = this._writes.then(async () => {
      const data = await this.load()
      const record = update(data.records[key])
      if (record !== data.records[key]) {
        await this._saveAtomic({ ...data, records: { ...data.records, [key]: record } })
      }
      return record
    })
    this._writes = write.catch(() => {})
    return write
  }

  async _saveAtomic(data) {
    const dir = dirname(this.ledgerPath)
    await mkdir(dir, { recursive: true })
    const tempPath = `${this.ledgerPath}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    const content = JSON.stringify(data, null, 2)
    try {
      await writeFile(tempPath, content, 'utf8')
      await rename(tempPath, this.ledgerPath)
      this._cache = data
    } finally {
      await rm(tempPath, { force: true }).catch(() => {})
    }
  }
}
