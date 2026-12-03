import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writePrivateJson } from './atomic-write-adapter.mjs'
import { isPlainRecord } from './plain-record.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'

const commitRecordName = 'startup-health-commit.json'

/** Run overlapping Desktop snapshots in order and unwind the most recent first. */
export function createDesktopStartupMigrations(migrations, log = () => {}) {
  const home = migrations[0]?.dshHome
  if (migrations.some(migration => migration.dshHome !== home)) {
    throw new TypeError('Coordinated Desktop migrations must share a data directory')
  }
  const commitPath = home && join(home, 'community', 'migrations', commitRecordName)
  const byVersion = new Map(migrations.map(migration => [migration.migrationVersion, migration]))
  if (byVersion.size !== migrations.length) throw new TypeError('Desktop startup migrations must have distinct versions')
  const results = new Map()
  let interrupted = false
  // When saving the health decision fails, the current process still knows not to restore older settings.
  let commitRequested = false

  async function runLocked(operation, onLockError) {
    if (!commitPath) return operation()
    let operationFailed = false
    try {
      await mkdir(dirname(commitPath), { recursive: true, mode: 0o700 })
      return await withFileLock(commitPath, async () => {
        try {
          return await operation()
        } catch (error) {
          operationFailed = true
          throw error
        }
      })
    } catch (error) {
      if (!operationFailed && onLockError) return onLockError(error)
      throw error
    }
  }

  async function readCommit() {
    const value = commitPath ? await readJsonIfPresent(commitPath) : undefined
    if (value === undefined) return undefined
    if (!isPlainRecord(value) || value.version !== 1 || !Array.isArray(value.markers) || !value.markers.length
      || !value.markers.every(marker => isPlainRecord(marker) && marker.state === 'PREPARED' && byVersion.has(marker.migration))
      || new Set(value.markers.map(marker => marker.migration)).size !== value.markers.length) {
      throw new Error('Desktop startup health commit record is invalid')
    }
    return value
  }

  async function planCommit(markers) {
    const operations = []
    for (const marker of markers) operations.push(await byVersion.get(marker.migration).prepareHealthCommit(marker))
    return operations
  }

  async function report(message) {
    try { await log(message) } catch { /* A log write cannot settle a pending commit. */ }
  }

  async function deferCommit(error) {
    commitRequested = true
    await report(`[migration] Desktop startup health commit pending: ${error instanceof Error ? error.name : 'unknown'}`)
    return false
  }

  async function deferRollback() {
    await report('[migration] Desktop startup migration incomplete; overlapping backups left untouched')
    return false
  }

  const preparedInReverse = () => [...migrations].reverse()
    .map(migration => results.get(migration.migrationVersion)).filter(marker => marker?.state === 'PREPARED')

  return {
    prepare: () => runLocked(async () => {
      interrupted = true
      if (!await readCommit()) {
        for (const migration of migrations) {
          const result = await migration.prepare()
          results.set(result.migration, result)
          await report(`[migration] ${result.migration} state=${result.state}`
            + (result.migration === 'desktop-v4.1.0' ? ` endpoint=${result.officialEndpointMigrated === true} e2b=${result.e2bRetired === true}` : ''))
        }
      }
      interrupted = false
    }),
    commitHealthy: () => runLocked(async () => {
      if (interrupted) throw new Error('Desktop startup migration is incomplete')
      const pending = await readCommit()
      const markers = pending?.markers ?? preparedInReverse()
      if (!markers.length) return
      commitRequested = true
      let operations = pending ? undefined : await planCommit(markers)
      try {
        if (!pending) await writePrivateJson(commitPath, { version: 1, markers })
        operations ??= await planCommit(markers)
        for (const commit of operations) {
          const result = await commit()
          results.set(result.migration, result)
          await report(`[migration] ${result.migration} committed after full Runtime health verification`)
        }
        await rm(commitPath, { force: true })
        commitRequested = false
      } catch (error) {
        return deferCommit(error)
      }
    }, deferCommit),
    async rollback() {
      if (interrupted || commitRequested) return deferRollback()
      try {
        return await runLocked(async () => {
          if (interrupted || commitRequested || await readCommit()) return deferRollback()
          // Every layer covers settings.yaml. Validate all backups before the first write.
          const pending = preparedInReverse()
          const restores = []
          for (const marker of pending) restores.push(await byVersion.get(marker.migration).prepareRollback(marker))
          for (const restore of restores) {
            const result = await restore('full-runtime-unavailable')
            results.set(result.migration, result)
          }
          return true
        })
      } catch (error) {
        interrupted = true
        await report(`[migration] Desktop startup migration rollback incomplete: ${error instanceof Error ? error.name : 'unknown'}`)
        return false
      }
    },
  }
}
