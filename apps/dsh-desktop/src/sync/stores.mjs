import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { assertMemorySnapshot, MEMORY_SCHEMA_VERSION, MAX_MEMORY_ITEMS, MemoryStore, toPublicMemoryItem } from '@ningbainb/dsh-memory'
import { parsePrivateAppSyncRecords, PrivateAppStore } from '@ningbainb/dsh-chat-artifacts'
import { NingbaiusePlayStore, parsePlaySyncRecords } from '@ningbainb/dsh-desktop-compat'

async function pathInfo(path) {
  try { return await lstat(path) }
  catch (error) { if (error?.code !== 'ENOENT') throw error }
}

async function checkStorePath(home, folders, files) {
  let directory = home
  for (const segment of folders) {
    directory = join(directory, segment)
    const info = await pathInfo(directory)
    if (!info) return new Set()
    if (!info.isDirectory()) throw new Error('Sync store location is unavailable.')
  }
  const present = new Set()
  for (const name of files) {
    const info = await pathInfo(join(directory, name))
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
  const playFolders = ['profiles', profile, 'state', 'ningbaiuse']
  const playFiles = () => checkStorePath(home, playFolders, [])
  const memory = new MemoryStore({ rootDir: memoryRoot, storage: 'sqlite' })
  const apps = new PrivateAppStore(join(home, 'private-apps', appsDatabase))
  const plays = new NingbaiusePlayStore(join(home, ...playFolders))
  const memoryInScope = item => item.scope === 'global'
    || item.scope === 'workspace' && workspaceId !== undefined && item.workspaceId === workspaceId
    || item.scope === 'session' && item.sessionId === sessionId
  return {
    memory: {
      async read() {
        await assertOwner()
        const files = await memoryFiles()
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
        return async () => {
          await assertOwner()
          if (!eligible.length) return { added: 0, skipped: rows.length }
          await memoryFiles()
          let added = 0
          await memory.update(owner, current => {
            if (!alive()) throw new Error('The Desktop owner context changed.')
            const ids = new Set(current.items.map(item => item.id))
            const appended = eligible.filter(item => !ids.has(item.id))
            if (current.items.length + appended.length > MAX_MEMORY_ITEMS) throw new Error('Memory store is full.')
            added = appended.length
            return { version: MEMORY_SCHEMA_VERSION, items: [...current.items, ...appended] }
          })
          return { added, skipped: rows.length - added }
        }
      },
    },
    plays: {
      async read() {
        await assertOwner()
        if (!playScope) return []
        await playFiles()
        return plays.exportSync(playScope)
      },
      async prepare(rows) {
        await assertOwner()
        const verified = parsePlaySyncRecords(rows)
        return async () => {
          await assertOwner()
          if (!playScope || !verified.length) return { added: 0, skipped: rows.length }
          await playFiles()
          return plays.restoreSync(playScope, verified, alive)
        }
      },
    },
    apps: {
      async read() {
        await assertOwner()
        if (!(await appFiles()).has(appsDatabase)) return []
        return apps.exportSync(owner)
      },
      async prepare(rows) {
        await assertOwner()
        const verified = parsePrivateAppSyncRecords(rows)
        return async () => {
          await assertOwner()
          if (!verified.length) return { added: 0, skipped: 0 }
          await appFiles()
          if (!alive()) throw new Error('The Desktop owner context changed.')
          return apps.restoreSync(owner, verified)
        }
      },
    },
    close: () => Promise.allSettled([memory.close(), apps.close()]),
  }
}
