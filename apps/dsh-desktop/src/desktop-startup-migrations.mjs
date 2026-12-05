import { desktopProfileDirectory } from './desktop-profile-identity.mjs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { withWritableFileLock, writePrivateJson } from './atomic-write-adapter.mjs'
import { isPlainRecord } from './plain-record.mjs'
import { resumeDesktopPatchPublication, withDesktopProfilePatchWriter } from './profile-patch-commit.mjs'
import { readJsonIfPresent } from './read-file-if-present.mjs'

const commitRecordName = 'startup-health-commit.json'
const rollbackRecordName = 'startup-rollback.json'

/** Run overlapping Desktop snapshots in order and unwind the most recent first. */
export function createDesktopStartupMigrations(migrations, log = () => {}) {
  const home = migrations[0]?.dshHome
  if (migrations.some(migration => migration.dshHome !== home)) {
    throw new TypeError('Coordinated Desktop migrations must share a data directory')
  }
  const migrationDirectory = home && join(home, 'community', 'migrations')
  const commitPath = migrationDirectory && join(migrationDirectory, commitRecordName)
  const rollbackPath = migrationDirectory && join(migrationDirectory, rollbackRecordName)
  const byVersion = new Map(migrations.map(migration => [migration.migrationVersion, migration]))
  if (byVersion.size !== migrations.length) throw new TypeError('Desktop startup migrations must have distinct versions')
  const reverseVersions = [...byVersion.keys()].reverse()
  const results = new Map()
  let interrupted = false
  let profileConflict = false
  // When saving the health decision fails, the current process still knows not to restore older settings.
  let commitRequested = false

  async function runLocked(operation, onLockError) {
    if (!commitPath) return operation()
    let operationFailed = false
    try {
      return await withWritableFileLock(commitPath, async () => {
        try {
          return await operation()
        } catch (error) {
          operationFailed = true
          throw error
        }
      }, { dirMode: 0o700 })
    } catch (error) {
      if (!operationFailed && onLockError) return onLockError(error)
      throw error
    }
  }

  async function readRecord(path, action) {
    const value = path ? await readJsonIfPresent(path) : undefined
    if (value === undefined) return undefined
    if (!isPlainRecord(value) || value.version !== 1 || !Array.isArray(value.markers) || !value.markers.length
      || !value.markers.every(marker => isPlainRecord(marker) && marker.state === 'PREPARED' && byVersion.has(marker.migration))
      || new Set(value.markers.map(marker => marker.migration)).size !== value.markers.length) {
      throw new Error(`Desktop startup ${action} record is invalid`)
    }
    if (action === 'rollback') {
      const ranks = value.markers.map(marker => reverseVersions.indexOf(marker.migration))
      if (ranks.some((rank, index) => index > 0 && rank <= ranks[index - 1])) {
        throw new Error('Desktop startup rollback record is invalid: incorrect layer order')
      }
    }
    return { action, markers: value.markers }
  }

  async function readDecision() {
    const commit = await readRecord(commitPath, 'health commit')
    const rollback = await readRecord(rollbackPath, 'rollback')
    if (commit && rollback) throw new Error('Desktop startup migration decisions conflict')
    return commit ?? rollback
  }

  async function plan(markers, prepare) {
    const operations = []
    for (const marker of markers) operations.push(await prepare(byVersion.get(marker.migration), marker))
    return operations
  }

  async function finishRollback(markers, pending) {
    await withDesktopProfilePatchWriter(home, desktopProfileDirectory(home), async () => {
      // Every layer covers settings.yaml. Validate all remaining backups before writing live files.
      const restores = await plan(markers, (migration, marker) => migration.prepareRollback(marker))
      if (!pending) await writePrivateJson(rollbackPath, { version: 1, markers })
      for (const restore of restores) {
        const result = await restore('full-runtime-unavailable')
        results.set(result.migration, result)
      }
      await rm(rollbackPath, { force: true })
    })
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

  const preparedInReverse = () => reverseVersions
    .map(version => results.get(version)).filter(marker => marker?.state === 'PREPARED')

  return {
    deferRollbackForProfileConflict() { profileConflict = true },
    prepare: () => runLocked(async () => {
      interrupted = true
      const decision = await readDecision()
      if (decision?.action === 'rollback') await finishRollback(decision.markers, true)
      else if (home) await resumeDesktopPatchPublication(home)
      if (decision?.action !== 'health commit') {
        for (const migration of migrations) {
          const result = await migration.prepare()
          results.set(result.migration, result)
          await report(`[migration] ${result.migration} state=${result.state}`
            + (result.migration === 'desktop-v4.1.0' ? ` endpoint=${result.officialEndpointMigrated === true} e2b=${result.e2bRetired === true}` : ''))
        }
      }
      interrupted = false
      profileConflict = false
    }),
    commitHealthy: () => runLocked(async () => {
      if (interrupted) throw new Error('Desktop startup migration is incomplete')
      const pending = await readDecision()
      if (pending?.action === 'rollback') throw new Error('Desktop startup migration rollback is pending')
      const markers = pending?.markers ?? preparedInReverse()
      if (!markers.length) return
      commitRequested = true
      const prepareCommit = (migration, marker) => migration.prepareHealthCommit(marker)
      let operations = pending ? undefined : await plan(markers, prepareCommit)
      try {
        if (!pending) await writePrivateJson(commitPath, { version: 1, markers })
        operations ??= await plan(markers, prepareCommit)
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
    async rollback({ resumeOnly = false } = {}) {
      if (profileConflict || commitRequested) return deferRollback()
      try {
        return await runLocked(async () => {
          if (profileConflict) return deferRollback()
          const decision = await readDecision()
          if (resumeOnly && !decision) return true
          if (decision?.action === 'health commit' || commitRequested || (!decision && interrupted)) return deferRollback()
          const markers = decision?.markers ?? preparedInReverse()
          if (markers.length) await finishRollback(markers, Boolean(decision))
          interrupted = false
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
