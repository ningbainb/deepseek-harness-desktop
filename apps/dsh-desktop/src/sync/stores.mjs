import { join } from 'node:path'
import { assertMemorySnapshot, MEMORY_SCHEMA_VERSION, MAX_MEMORY_ITEMS, MemoryStore, toPublicMemoryItem } from '@ningbainb/dsh-memory'
import { parsePrivateAppSyncRecords, PrivateAppStore } from '@ningbainb/dsh-chat-artifacts'
import { NingbaiusePlayStore, parsePlaySyncRecords } from '@ningbainb/dsh-desktop-compat'
import { lstatIfPresent } from '../profile-files.mjs'

async function checkStorePath(home, folders, files) {
  let directory = home
  for (const segment of folders) {
    directory = join(directory, segment)
    const info = await lstatIfPresent(directory)
    if (!info) return new Set()
    if (!info.isDirectory()) throw new Error('Sync store location is unavailable.')
  }
  const present = new Set()
  for (const name of files) {
    const info = await lstatIfPresent(join(directory, name))
    if (!info) continue
    if (!info.isFile() || info.nlink !== 1) throw new Error('Sync store file is unavailable.')
    present.add(name)
  }
  return present
}

const databaseFiles = (file) => [file, file + '-journal', file + '-wal', file + '-shm']
const memoryDatabase = 'memories.v1.sqlite'
const appsDatabase = 'apps.v1.sqlite'

export function makeDesktopSyncStores({ home, profile, owner, sessionId, workspaceId, playScope, assertOwner, alive }) {
  const memoryRoot = join(home, 'memory')
  const memoryFiles = () => checkStorePath(home, ['memory', owner], ['memories.json', ...databaseFiles(memoryDatabase)])
  const appFiles = () => checkStorePath(home, ['private-apps'], databaseFiles(appsDatabase))
  const playParent = ['profiles', profile, 'state']
  const memory = new MemoryStore({ rootDir: memoryRoot, storage: 'sqlite' })
  const apps = new PrivateAppStore(join(home, 'private-apps', appsDatabase))
  const plays = new NingbaiusePlayStore(join(home, ...playParent, 'ningbaiuse'))
  const playFiles = async () => {
    await checkStorePath(home, playParent, [])
    return plays.hasSyncStorage(playScope)
  }
  const memoryInScope = item => item.scope === 'global'
    || item.scope === 'workspace' && workspaceId !== undefined && item.workspaceId === workspaceId
    || item.scope === 'session' && item.sessionId === sessionId

  function assertAlive() {
    if (!alive()) throw new Error('The Desktop owner context changed.')
  }

  async function checkLocalStore(checkPaths) {
    const files = await checkPaths()
    assertAlive()
    return files
  }

  async function planRestore(total, eligible, checkPaths, apply) {
    if (eligible.length) await checkLocalStore(checkPaths)
    return async () => {
      await assertOwner()
      if (!eligible.length) return { added: 0, skipped: total }
      await checkLocalStore(checkPaths)
      const { added } = await apply(eligible)
      return { added, skipped: total - added }
    }
  }

  return {
    memory: {
      async read() {
        await assertOwner()
        const files = await checkLocalStore(memoryFiles)
        if (files.has(memoryDatabase)) return (await memory.load(owner)).items.filter(memoryInScope).map(toPublicMemoryItem)
        if (!files.has('memories.json')) return []
        const legacy = new MemoryStore({ rootDir: memoryRoot, storage: 'json' })
        return (await legacy.load(owner)).items.filter(memoryInScope).map(toPublicMemoryItem)
      },
      async prepare(rows) {
        await assertOwner()
        const items = rows.map(item => ({ ...item, principalId: owner }))
        const snapshot = { version: MEMORY_SCHEMA_VERSION, items }
        assertMemorySnapshot(snapshot, owner)
        const verified = items.map(item => ({ ...toPublicMemoryItem(item), principalId: owner }))
        const eligible = verified.filter(memoryInScope)
        return planRestore(rows.length, eligible, memoryFiles, async toRestore => {
          let added = 0
          await memory.update(owner, (current, deletedIds) => {
            assertAlive()
            const ids = new Set(current.items.map(item => item.id))
            const appended = toRestore.filter(item => !ids.has(item.id) && !deletedIds.has(item.id))
            if (current.items.length + appended.length > MAX_MEMORY_ITEMS) throw new Error('Memory store is full.')
            added = appended.length
            if (!added) return null
            return { version: MEMORY_SCHEMA_VERSION, items: [...current.items, ...appended] }
          }, { checkDeletedIds: toRestore.map(item => item.id) })
          return { added }
        })
      },
    },
    plays: {
      async read() {
        await assertOwner()
        if (!playScope || !await checkLocalStore(playFiles)) return []
        return plays.exportSync(playScope)
      },
      async prepare(rows) {
        await assertOwner()
        const eligible = parsePlaySyncRecords(rows).filter(record => record.scope === playScope)
        return planRestore(rows.length, eligible, playFiles, verified => plays.restoreSync(playScope, verified, alive))
      },
    },
    apps: {
      async read() {
        await assertOwner()
        if (!(await checkLocalStore(appFiles)).has(appsDatabase)) return []
        return apps.exportSync(owner)
      },
      async prepare(rows) {
        await assertOwner()
        return planRestore(rows.length, parsePrivateAppSyncRecords(rows), appFiles, verified => apps.restoreSync(owner, verified))
      },
    },
    close: () => Promise.allSettled([memory.close(), apps.close()]),
  }
}
