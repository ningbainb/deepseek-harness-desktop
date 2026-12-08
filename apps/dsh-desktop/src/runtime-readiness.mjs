import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'

export const RUNTIME_HTTP_READY_LINE = 'dsh desktop web: ready'
export const RUNTIME_RELOCATION_VERIFY_ENV = 'DSH_DESKTOP_RELOCATION_VERIFY'
const catalogMismatch = 'DESKTOP_SESSION_CATALOG_MISMATCH'
const digestPattern = /^[a-f0-9]{64}$/u

async function listSessionIds(persistence, signal, verifyRoutes) {
  const sessions = await persistence.list({ signal })
  if (!Array.isArray(sessions)) throw new Error()
  const ids = new Set()
  for (const session of sessions) {
    signal?.throwIfAborted()
    const id = session?.header?.id
    if (typeof id !== 'string' || !id || ids.has(id)) throw new Error()
    ids.add(id)
    // JSONL is listed from local headers. Routed stores can list an identity
    // before validating that the selected storage is available at this Home.
    if (!verifyRoutes || session.location?.kind === 'jsonl') continue
    const stored = await persistence.stat(id, { signal })
    if (stored?.header?.id !== id) throw new Error()
  }
  signal?.throwIfAborted()
  return ids
}

function hashSessionId(salt, id) {
  return createHash('sha256').update(salt).update('\0').update(id).digest('hex')
}

export async function captureRelocationSessionCatalog(persistence) {
  await persistence.flush()
  const ids = await listSessionIds(persistence, undefined, false)
  const salt = randomBytes(16).toString('hex')
  return { version: 1, salt, keys: Array.from(ids, id => hashSessionId(salt, id)).sort() }
}

export function relocationSessionCatalogDigest(catalog) {
  if (catalog?.version !== 1 || typeof catalog.salt !== 'string' || !/^[a-f0-9]{32}$/u.test(catalog.salt)
    || !Array.isArray(catalog.keys)) return undefined
  const hash = createHash('sha256').update(`1\0${catalog.salt}\0`)
  let previous = ''
  for (const key of catalog.keys) {
    if (typeof key !== 'string' || !digestPattern.test(key) || key <= previous) return undefined
    hash.update(key)
    previous = key
  }
  return hash.digest('hex')
}

export async function readRelocationCatalogExpectation(descriptor, home) {
  if (descriptor === '1') return undefined
  try {
    const { migrationId, journalPath, catalogDigest } = JSON.parse(descriptor)
    if (typeof migrationId !== 'string' || typeof journalPath !== 'string' || !isAbsolute(journalPath)
      || basename(journalPath) !== 'desktop-data-migration.json'
      || typeof catalogDigest !== 'string' || !digestPattern.test(catalogDigest)) throw new Error()
    const record = JSON.parse(await readFile(journalPath, 'utf8'))
    if (record?.id !== migrationId || record.phase !== 'booting' || !isAbsolute(record.target)
      || relative(record.target, home) !== ''
      || relocationSessionCatalogDigest(record.sourceCatalog) !== catalogDigest) throw new Error()
    return record.sourceCatalog
  } catch {
    throw new Error(`Relocated session storage verification failed (${catalogMismatch})`)
  }
}

/** Check the installed provider's catalog without opening or importing conversation bodies. */
export async function verifyRelocatedSessionCatalog(persistence, { expectedCatalog, signal } = {}) {
  try {
    if (typeof persistence?.list !== 'function' || typeof persistence.stat !== 'function') throw new Error()
    const ids = await listSessionIds(persistence, signal, true)
    if (expectedCatalog !== undefined) {
      if (!relocationSessionCatalogDigest(expectedCatalog)) throw Object.assign(new Error(), { code: catalogMismatch })
      const missing = new Set(expectedCatalog.keys)
      for (const id of ids) {
        signal?.throwIfAborted()
        missing.delete(hashSessionId(expectedCatalog.salt, id))
      }
      if (missing.size > 0) throw Object.assign(new Error(), { code: catalogMismatch })
    }
    return ids.size
  } catch (error) {
    const code = ['SESSION_STORAGE_IDENTITY', 'SESSION_STORAGE_MISSING', 'SESSION_STORAGE_CORRUPT', catalogMismatch]
      .find(code => error?.code === code)
    throw new Error(code === undefined ? 'Relocated session storage verification failed'
      : `Relocated session storage verification failed (${code})`)
  }
}

export async function finalizeRuntimeReadiness({ commit, hmr, announce, isStopping = () => false }) {
  if (isStopping()) return false
  commit()
  if (isStopping()) return false
  if (typeof hmr?.runExclusive === 'function') {
    try { await hmr.runExclusive(async () => {}) } catch (error) {
      if (isStopping()) return false
      throw error
    }
  }
  if (isStopping()) return false
  announce()
  return true
}
