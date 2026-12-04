import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { runOrderedFileTransaction, writeFileAtomic, writePrivateJson } from './atomic-write-adapter.mjs'
import { HOME_PATCH_PUBLICATION_FILENAME as journalFilename, PROFILE_PATCH_FILENAME as patchFilename } from './desktop-profile-patch-contract.mjs'
import { isPlainRecord } from './plain-record.mjs'
import { InvalidProfileFile, readRegularProfileFile, RestoreProfileConflict, runProfileManifestPublication } from './profile-files.mjs'
import { readFileIfPresent } from './read-file-if-present.mjs'

const digestFormat = /^[a-f0-9]{64}$/u

export function isDesktopProfileName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(name)
}

function digest(bytes) {
  return bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex')
}

function isDigest(value) {
  return value === null || typeof value === 'string' && digestFormat.test(value)
}

class InvalidPatchPublication extends RestoreProfileConflict {
  code = 'PROFILE_PATCH_PUBLICATION_INVALID'

  constructor(cause) {
    super('Desktop patch publication record is invalid', { cause })
  }
}

async function readPublication(path) {
  let publication
  try {
    const bytes = await readRegularProfileFile(path, 'Expected a regular Home patch publication record', true)
    if (bytes === undefined) return undefined
    publication = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof InvalidProfileFile) throw new InvalidPatchPublication(error)
    throw error
  }
  if (!isPlainRecord(publication) || publication.version !== 1 || !isDesktopProfileName(publication.profile)
    || !isDigest(publication.profileBefore) || !isDigest(publication.homeBefore)
    || typeof publication.profileAfter !== 'string' || typeof publication.homeAfter !== 'string'
    || publication.homeBefore === digest(publication.homeAfter)) {
    throw new InvalidPatchPublication()
  }
  return publication
}

async function assertSnapshot(path, expected) {
  if (digest(await readFileIfPresent(path)) !== expected) {
    throw new RestoreProfileConflict('Desktop patch changed during publication')
  }
}

async function publishHome(locked, publication) {
  await assertSnapshot(locked.profile, digest(publication.profileAfter))
  await assertSnapshot(locked.home, publication.homeBefore)
  await writeFileAtomic(locked.home, publication.homeAfter, { mode: 0o666 })
  await rm(locked.journal, { force: true })
}

async function recoverPublication(dshHome, home, journal) {
  const publication = await readPublication(journal)
  if (publication === undefined) return false
  const path = join(dshHome, 'profiles', publication.profile, patchFilename)
  return runOrderedFileTransaction(path, async profile => {
    const savedHome = digest(await readFileIfPresent(home))
    const savedProfile = digest(await readFileIfPresent(profile))
    const homeAfter = digest(publication.homeAfter)
    const profileAfter = digest(publication.profileAfter)
    if (savedHome === homeAfter) {
      // Home was published only after Profile. Preserve any subsequent edits.
      // If a separate rollback restored the exact old Profile, the record can
      // recover the moved rows without replacing newer bytes.
      if (savedProfile === publication.profileBefore && savedProfile !== profileAfter) {
        await assertSnapshot(profile, publication.profileBefore)
        await writeFileAtomic(profile, publication.profileAfter, { mode: 0o600 })
      }
      await rm(journal, { force: true })
      return true
    }
    if (savedHome !== publication.homeBefore
      || savedProfile !== profileAfter && savedProfile !== publication.profileBefore) {
      throw new RestoreProfileConflict('Desktop patch publication conflicts with newer settings')
    }
    if (savedProfile !== profileAfter) {
      // Neither target was published. Discard the old plan so current settings
      // and selected packages are consulted when the Profile is prepared again.
      await rm(journal, { force: true })
      return false
    }
    await publishHome({ home, profile, journal }, publication)
    return true
  })
}

function withHomePatchPublication(dshHome, perform, options) {
  const homePath = join(dshHome, patchFilename)
  return runOrderedFileTransaction(homePath, async home => {
    const journal = join(dshHome, journalFilename)
    const recovered = await recoverPublication(dshHome, home, journal)
    return perform({ home, journal, recovered })
  }, options)
}

export function resumeDesktopPatchPublication(dshHome) {
  return withHomePatchPublication(dshHome, ({ recovered }) => recovered)
}

/** Coordinate optional Profile mutations with interrupted Home publication. */
export function withDesktopProfilePatchWriter(dshHome, profileDir, perform) {
  const onLockCleanupError = () => process.emitWarning('Profile write lock cleanup failed.', { code: 'DSH_PROFILE_LOCK_CLEANUP' })
  const options = { isCommitted: () => true, onLockCleanupError }
  return runProfileManifestPublication(profileDir, () => withHomePatchPublication(dshHome, () =>
    runOrderedFileTransaction(join(profileDir, patchFilename), perform, options), options), onLockCleanupError)
}

/** Publish an already planned patch pair under the Home then Profile locks. */
export function updateDesktopPatchFiles({ dshHome, profileDir, includeHome }, plan) {
  const homePath = join(dshHome, patchFilename)
  const profilePath = join(profileDir, patchFilename)
  async function update(home, journal) {
    return runOrderedFileTransaction(profilePath, async profile => {
      const profileBytes = await readFileIfPresent(profile)
      const homeBytes = await readFileIfPresent(home)
      const current = { profile: profileBytes?.toString('utf8'), home: homeBytes?.toString('utf8') }
      const next = await plan(current)
      const profileChanged = next.profile !== current.profile
      const homeChanged = includeHome && next.home !== current.home
      if (!profileChanged && !homeChanged) return next.changed

      const profileBefore = digest(profileBytes)
      await assertSnapshot(profile, profileBefore)
      let publication
      if (homeChanged) {
        const homeBefore = digest(homeBytes)
        await assertSnapshot(home, homeBefore)
        publication = { version: 1, profile: basename(profileDir), profileBefore, profileAfter: next.profile,
          homeBefore, homeAfter: next.home }
        await writePrivateJson(journal, publication)
      }
      if (profileChanged) {
        if (publication) await assertSnapshot(profile, profileBefore)
        await writeFileAtomic(profile, next.profile, { mode: 0o600 })
      }
      if (publication) await publishHome({ home, profile, journal }, publication)
      return true
    })
  }
  if (!includeHome) return update(homePath)
  return withHomePatchPublication(dshHome, async ({ home, journal, recovered }) => (await update(home, journal)) || recovered)
}
