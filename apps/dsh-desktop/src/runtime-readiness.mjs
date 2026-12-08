export const RUNTIME_HTTP_READY_LINE = 'dsh desktop web: ready'
export const RUNTIME_RELOCATION_VERIFY_ENV = 'DSH_DESKTOP_RELOCATION_VERIFY'

/** Check the installed provider's catalog without opening or importing conversation bodies. */
export async function verifyRelocatedSessionCatalog(persistence, { signal } = {}) {
  try {
    if (typeof persistence?.list !== 'function' || typeof persistence.stat !== 'function') throw new Error()
    const sessions = await persistence.list({ signal })
    if (!Array.isArray(sessions)) throw new Error()
    const ids = new Set()
    for (const session of sessions) {
      signal?.throwIfAborted()
      const id = session?.header?.id
      if (typeof id !== 'string' || !id || ids.has(id)) throw new Error()
      ids.add(id)
      // The SDK lists JSONL from each local artifact's header. Routed stores
      // can list a session before validating the selected storage identity.
      if (session.location?.kind === 'jsonl') continue
      const stored = await persistence.stat(id, { signal })
      if (stored?.header?.id !== id) throw new Error()
    }
    signal?.throwIfAborted()
    return ids.size
  } catch (error) {
    const code = ['SESSION_STORAGE_IDENTITY', 'SESSION_STORAGE_MISSING', 'SESSION_STORAGE_CORRUPT'].find(code => error?.code === code)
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
