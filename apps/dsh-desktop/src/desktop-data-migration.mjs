import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, readlink, stat, statfs, symlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeFileAtomic } from './atomic-write-adapter.mjs'
import {
  checkDesktopDataOwnership, encodeDesktopDataLocation, parseDesktopDataLocation, readDesktopDataLocation,
  readDesktopDataLocationSnapshot, sameDesktopDataLocationSnapshot, transactDesktopDataLocation, validateDesktopDataPath,
} from './desktop-data-location.mjs'
import { DESKTOP_DATA_LOCATION_FILE, isDesktopMigrationLocation, isMalformedDesktopDataLocation } from './desktop-data-location-schema.mjs'
import { directoryIdentity, lstatIfPresent } from './profile-files.mjs'
import { relocationSessionCatalogDigest } from './runtime-readiness.mjs'

const journalName = 'desktop-data-migration.json'

async function optional(operation) {
  try { return await operation() } catch (error) { if (error.code !== 'ENOENT') throw error }
}

function contains(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

function overlap(left, right) {
  return contains(left, right) || contains(right, left)
}

async function hash(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

function mapLink(source, link, roots) {
  const absolute = resolve(dirname(source), link)
  return contains(roots.source, absolute) ? resolve(roots.target, relative(roots.source, absolute)) : absolute
}

async function scan(home, destination, roots) {
  let bytes = 0
  for (const name of await readdir(home)) {
    const source = join(home, name)
    const info = await lstat(source)
    const target = destination && join(destination, name)
    if (info.isSymbolicLink()) {
      if (target) {
        const link = await readlink(source)
        const mapped = mapLink(source, link, roots)
        const type = process.platform === 'win32' && (await optional(() => stat(source)))?.isDirectory() ? 'junction' : 'file'
        // Never copy the contents of a junction or symlink.
        await symlink(mapped, target, type)
        if (relative(resolve(await readlink(target)), mapped) !== '') {
          throw Error('A path link failed verification')
        }
      }
    } else if (info.isDirectory()) {
      if (target) await mkdir(target, { mode: info.mode & 0o777 })
      bytes += await scan(source, target, roots)
    } else if (info.isFile()) {
      bytes += info.size
      if (target) {
        const expected = await hash(source)
        await copyFile(source, target, constants.COPYFILE_EXCL)
        if ((await lstat(target)).size !== info.size || await hash(target) !== expected || await hash(source) !== expected) {
          throw Error('A file changed during copy or failed integrity verification')
        }
      }
    } else {
      throw Error('The data directory contains a special file')
    }
  }
  return bytes
}

// A matching byte count does not establish that both trees have the same contents.
async function unchangedCopy(source, target, roots, markerName) {
  const names = new Set(await readdir(source))
  for (const name of await readdir(target)) {
    if (name === markerName) continue
    if (!names.delete(name)) return false
    const from = join(source, name)
    const to = join(target, name)
    const a = await lstat(from)
    const b = await lstat(to)
    if (a.isDirectory() && b.isDirectory()) {
      if (!await unchangedCopy(from, to, roots)) return false
    } else if (a.isFile() && b.isFile()) {
      if (a.size !== b.size || await hash(from) !== await hash(to)) return false
    } else if (a.isSymbolicLink() && b.isSymbolicLink()) {
      if (relative(mapLink(from, await readlink(from), roots), resolve(dirname(to), await readlink(to))) !== '') return false
    } else return false
  }
  return names.size === 0
}

function isMigrationRecord(record) {
  const absolutePath = value => typeof value === 'string' && isAbsolute(value) && !value.includes('\0')
  if (!record || typeof record !== 'object' || typeof record.id !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(record.id)
    || !['copying', 'ready-to-boot', 'booting', 'complete', 'rolled-back'].includes(record.phase)
    || (record.copyIdentity !== undefined && (typeof record.copyIdentity !== 'string' || !/^\d+:\d+:-?\d+$/u.test(record.copyIdentity)))
    || !absolutePath(record.source) || !absolutePath(record.target) || typeof record.existed !== 'boolean'
    || overlap(record.source, record.target)) return false
  if (record.previous === null) return true
  if (typeof record.previous !== 'string') return false
  const bytes = Buffer.from(record.previous, 'base64')
  if (bytes.toString('base64') !== record.previous) return false
  try {
    const { home } = parseDesktopDataLocation(bytes.toString('utf8'))
    return absolutePath(home) && relative(home, record.source) === ''
  } catch { return false }
}

function matchesSourceCatalog(record, digest) {
  if (record.sourceCatalog === undefined) return digest === undefined
  return typeof digest === 'string' && relocationSessionCatalogDigest(record.sourceCatalog) === digest
}

export function createDesktopDataMigration({
  userData, forbidden = [], choose, confirm, stop, stopForRelocation, restart, relaunch,
  available = () => true, requiredReadiness = () => 'ready-full',
}) {
  const journalPath = join(userData, journalName)
  const excluded = [userData, ...forbidden]
  let chosen
  let approved
  let busy = false
  let phase = 'idle'
  let cleanupIncomplete = false
  let bootRecord
  let bootCatalogDigest
  const persist = record => writeFileAtomic(journalPath, JSON.stringify(record) + '\n', { mode: 0o600, dirMode: 0o700 })
  const read = async ({ recoverCorrupt = false } = {}) => {
    const raw = await optional(() => readFile(journalPath, 'utf8'))
    if (raw === undefined) return undefined
    const quarantine = async () => {
      await rename(journalPath, `${journalPath}.corrupt-${Date.now()}`).catch(() => {})
      return undefined
    }
    if (raw.replace(/\0/gu, '').trim().length === 0) {
      if (recoverCorrupt) return quarantine()
      throw Error('Invalid data migration journal')
    }
    let record
    try {
      record = JSON.parse(raw)
    } catch (error) {
      if (recoverCorrupt) return quarantine()
      throw error
    }
    if (!isMigrationRecord(record)) {
      if (recoverCorrupt) return quarantine()
      throw Error('Invalid data migration journal')
    }
    return record
  }
  const staging = record => join(dirname(record.target), '.dsh-migration-' + record.id)
  const parking = record => join(dirname(record.target), '.dsh-rollback-' + record.id)
  const marker = (record, home = record.target) => join(home, '.dsh-migration-' + record.id)
  const checked = path => validateDesktopDataPath(path, excluded)
  const checkedCopy = (record, path) => validateDesktopDataPath(path, [...excluded, record.source])

  async function ownsCopy(record, directory) {
    const matchesDirectory = async () => (await lstatIfPresent(directory))?.isDirectory()
      && (!record.copyIdentity || await directoryIdentity(directory) === record.copyIdentity)
    try {
      if (!await matchesDirectory()) return false
      const path = marker(record, directory)
      return (await lstatIfPresent(path))?.isFile()
        && await optional(() => readFile(path, 'utf8')) === record.id
        && await matchesDirectory()
    } catch {
      return false
    }
  }

  async function restoreParkedCopy(record, target, parked) {
    if (!await ownsCopy(record, parked) || await lstatIfPresent(target)) return
    const selection = await readDesktopDataLocationSnapshot(userData)
    if (await selectedOverlaps(parked, selection).catch(() => true)) return
    if (sameDesktopDataLocationSnapshot(await readDesktopDataLocationSnapshot(userData), selection)) await rename(parked, target)
  }

  async function selectedOverlaps(path, selection) {
    if (selection === null) return false
    const home = parseDesktopDataLocation(selection).home
    return overlap(path, home) || overlap(path, await optional(() => realpath(home)) ?? home)
  }

  async function cleanStagingCopy(record, stage, isCurrent) {
    if (!stage) return false
    if (!await lstatIfPresent(stage)) return true
    if (!await ownsCopy(record, stage) || !await isCurrent()) return false
    await rm(stage, { recursive: true })
    return true
  }

  async function cleanPublishedCopy(record, target, isCurrent) {
    const parked = await checkedCopy(record, parking(record))
    // Detach the copy before verifying it so a writer using the selected path
    // cannot add files to the directory about to be removed. After a crash
    // the same journal can resume verification of the parked directory.
    if (!await lstatIfPresent(parked)) {
      if (!await lstatIfPresent(target)) return true
      if (!await ownsCopy(record, target)) return record.existed && (await readdir(target)).length === 0
      if (!await isCurrent()) return false
      await rename(target, parked)
    }
    if (!await ownsCopy(record, parked)) return false
    const duplicate = await validateDesktopDataPath(record.source, forbidden)
      .then(source => unchangedCopy(source, parked, record, '.dsh-migration-' + record.id))
      .catch(() => false)
    if (duplicate && await ownsCopy(record, parked) && await isCurrent()) {
      await rm(parked, { recursive: true })
      return true
    }
    await restoreParkedCopy(record, target, parked)
    return false
  }

  async function rollback(record) {
    const previous = record.previous === null ? null : Buffer.from(record.previous, 'base64')
    await transactDesktopDataLocation(userData, async current => {
      if (sameDesktopDataLocationSnapshot(current, previous)) return undefined
      if (isDesktopMigrationLocation(current, record.target, record.id)) return previous
      if (current === null || isMalformedDesktopDataLocation(current)) {
        // Interrupted writes can lose or truncate the selection. The remaining
        // published copy proves ownership even if the phase write did not land.
        for (const path of [record.target, parking(record)]) {
          const copy = await checkedCopy(record, path).catch(() => undefined)
          if (copy && await ownsCopy(record, copy)) {
            if (current !== null) {
              const archive = join(userData, `${DESKTOP_DATA_LOCATION_FILE}.corrupt-${randomUUID()}`)
              await writeFile(archive, current, { flag: 'wx', mode: 0o600 })
            }
            return previous
          }
        }
      }
      return undefined
    })
    await transactDesktopDataLocation(userData, async current => {
      const target = await checkedCopy(record, record.target).catch(() => undefined)
      const stage = await checkedCopy(record, staging(record)).catch(() => undefined)
      const isCurrent = async () => sameDesktopDataLocationSnapshot(await readDesktopDataLocationSnapshot(userData), current)
      try {
        if (!sameDesktopDataLocationSnapshot(current, previous)) {
          const parked = await checkedCopy(record, parking(record)).catch(() => undefined)
          if (target && parked) await restoreParkedCopy(record, target, parked)
          const hasPublishedCopy = !target || !parked || await ownsCopy(record, target) || await lstatIfPresent(parked)
          const safeStage = stage && !await selectedOverlaps(stage, current)
          const stageCleaned = safeStage && await cleanStagingCopy(record, stage, isCurrent)
          cleanupIncomplete = Boolean(hasPublishedCopy) || !stageCleaned
          return
        }
        cleanupIncomplete = !target || !await cleanPublishedCopy(record, target, isCurrent)
        if (target && record.existed && !await lstatIfPresent(target) && await isCurrent()) await mkdir(target)
        if (!await cleanStagingCopy(record, stage, isCurrent)) cleanupIncomplete = true
      } catch { cleanupIncomplete = true }
    })
    phase = 'rolled-back'
    await persist({ ...record, phase, cleanupIncomplete, sourceCatalog: undefined })
  }

  async function preflight(location, target, { copied = false } = {}) {
    if (location.source === 'environment') throw Error('DSH_HOME controls this directory. Remove the environment override and restart Desktop to change it here.')
    if (location.source === 'legacy-migration' && !await optional(() => lstat(location.home))) throw Error('The initial data migration has not completed')
    const source = await validateDesktopDataPath(location.home, forbidden)
    target = await checked(target)
    if (overlap(source, target)) throw Error('Data directories cannot overlap')
    const existed = Boolean(await optional(() => lstat(target)))
    if (existed) {
      await checkDesktopDataOwnership(target, { selected: true })
      if ((await readdir(target)).length) throw Error('Choose an empty directory')
    }
    const parent = dirname(target)
    const bytes = await scan(source)
    const space = await statfs(parent, { bigint: true })
    const free = space.bavail * space.bsize
    if (!copied && BigInt(bytes) > free) throw Error('The target disk has insufficient free space')
    return { source, target, existed, bytes, freeBytes: Number(free) }
  }

  return {
    get verificationReadiness() {
      return bootRecord?.requiredReadiness === 'ready-builtins' ? 'ready-builtins' : 'ready-full'
    },
    get verificationCatalog() {
      if (!bootRecord) return undefined
      if (bootCatalogDigest === undefined) return '1'
      return JSON.stringify({ migrationId: bootRecord.id, journalPath, catalogDigest: bootCatalogDigest })
    },
    async prepareBoot(env = process.env) {
      if (env.DSH_HOME) return false
      const record = await read({ recoverCorrupt: true })
      if (!record) return false
      phase = record.phase
      cleanupIncomplete = record.cleanupIncomplete === true
      if (phase === 'copying' || phase === 'booting') await rollback(record)
      if (phase !== 'ready-to-boot') return false
      const target = await checked(record.target).catch(() => undefined)
      const selected = await readDesktopDataLocation(userData).catch(() => undefined)
      if (!target || selected?.home !== target || selected.migration?.id !== record.id
        || !matchesSourceCatalog(record, selected.migration.catalogDigest) || !await ownsCopy(record, target)) {
        await rollback(record)
        return false
      }
      phase = 'booting'
      const candidate = { ...record, phase }
      await persist(candidate)
      bootRecord = candidate
      bootCatalogDigest = selected.migration.catalogDigest
      return true
    },
    async finishBoot(state, { isReady = () => true } = {}) {
      const record = bootRecord
      if (!record) return false
      const readOwnedJournal = async () => {
        const current = await read()
        if (current?.id === record.id && current.phase === 'booting') return current
      }
      const allowedState = state === 'ready-full' || (state === 'ready-builtins' && record.requiredReadiness === state)
      if (allowedState) {
        await transactDesktopDataLocation(userData, async current => {
          if (!current || isMalformedDesktopDataLocation(current)
            || !isDesktopMigrationLocation(current, record.target, record.id)) return
          let selected
          try { selected = parseDesktopDataLocation(current) } catch { return }
          if (selected.migration.catalogDigest !== bootCatalogDigest) return
          const target = await checkedCopy(record, record.target).catch(() => undefined)
          if (!target || relative(target, record.target) !== '' || !await ownsCopy(record, target)) return
          const journal = await readOwnedJournal()
          if (!journal || !matchesSourceCatalog(journal, bootCatalogDigest)
            || !sameDesktopDataLocationSnapshot(current, await readDesktopDataLocationSnapshot(userData))
            || !isReady()) return
          await persist({ ...record, phase: 'complete', sourceCatalog: undefined })
          phase = 'complete'
          if (await ownsCopy(record, target)) await rm(marker(record, target), { force: true }).catch(() => {})
        })
        if (phase === 'complete') {
          bootRecord = undefined
          return true
        }
      }
      await stop()
      if (await readOwnedJournal()) await rollback(record)
      bootRecord = undefined
      await relaunch()
      return false
    },
    async status(location) {
      const readOnly = location.source === 'environment'
      const bytes = busy ? undefined : await scan(location.home).catch(() => undefined)
      return { ...location, bytes, phase, cleanupIncomplete, canMigrate: !readOnly && !busy && phase !== 'booting' && available(),
        ...(readOnly ? { reason: 'DSH_HOME controls this directory. Remove the environment override and restart Desktop to change it here.' } : {}) }
    },
    async choose(location) {
      if (location.source === 'environment' || busy) return null
      approved = undefined
      chosen = undefined
      chosen = await choose(location.home)
      return chosen ?? null
    },
    async preflight(location) {
      if (busy) throw Error('A data migration is in progress')
      approved = undefined
      const plan = await preflight(location, chosen)
      approved = plan.target
      return plan
    },
    async execute(location) {
      if (busy || !approved || phase === 'booting' || !available()) throw Error('Data migration requires a successful preflight and an idle Desktop')
      busy = true
      let record
      let stopped = false
      try {
        const plan = await preflight(location, approved)
        const previous = await readDesktopDataLocationSnapshot(userData)
        if ((previous && relative(parseDesktopDataLocation(previous).home, plan.source) !== '')
          || (!previous && location.source === 'persisted')) {
          throw Error('The saved Desktop data location changed before migration')
        }
        if (!await confirm(plan)) return { accepted: false }
        approved = undefined
        const required = requiredReadiness()
        stopped = true
        phase = 'stopping'
        cleanupIncomplete = false
        let sourceCatalog
        if (stopForRelocation) sourceCatalog = await stopForRelocation()
        else await stop()
        const catalogDigest = relocationSessionCatalogDigest(sourceCatalog)
        if (stopForRelocation && catalogDigest === undefined) throw Error('Could not verify the source session catalog before moving Desktop data')
        const verified = await preflight(location, plan.target)
        const transaction = { id: randomUUID(), phase: 'copying', source: verified.source, target: verified.target,
          existed: verified.existed, previous: previous?.toString('base64') ?? null, requiredReadiness: required, sourceCatalog }
        await persist(transaction)
        record = transaction
        phase = 'copying'
        const stage = staging(record)
        await mkdir(stage, { mode: 0o700 })
        await writeFile(marker(record, stage), record.id, { flag: 'wx', mode: 0o600 })
        record.copyIdentity = await directoryIdentity(stage)
        await persist(record)
        const copiedBytes = await scan(verified.source, stage, verified)
        const locationChanged = () => Error('The saved Desktop data location changed during migration')
        const published = await transactDesktopDataLocation(userData, async current => {
          if (!sameDesktopDataLocationSnapshot(current, previous)) throw locationChanged()
          const finalCheck = await preflight(location, verified.target, { copied: true })
          if (copiedBytes !== verified.bytes || finalCheck.bytes !== verified.bytes || finalCheck.existed !== verified.existed
            || !await ownsCopy(record, stage) || !await unchangedCopy(verified.source, stage, record, '.dsh-migration-' + record.id)) {
            throw Error('The source or target changed during migration')
          }
          if (!sameDesktopDataLocationSnapshot(await readDesktopDataLocationSnapshot(userData), previous)) throw locationChanged()
          if (verified.existed) await rmdir(verified.target)
          await rename(stage, verified.target)
          return encodeDesktopDataLocation(verified.target, { previousHome: verified.source, id: record.id, catalogDigest })
        })
        if (!published) throw locationChanged()
        phase = 'ready-to-boot'
        await persist({ ...record, phase })
        await relaunch()
        return { accepted: true }
      } catch (error) {
        try {
          if (record) await rollback(record)
        } finally {
          if (stopped) await restart()
        }
        if (!record) phase = 'idle'
        throw error
      } finally {
        busy = false
      }
    },
  }
}
