import { workspaceDirectory } from './workspace-directory.ts'
import { DESKTOP_PROFILE_NAME, desktopProfileDirectory } from './desktop-profile-identity.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, opendir, rename, unlink } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { routineScope } from './personal-routines.ts'

export const MAX_PLAY_STEPS = 8
const MAX_PLAY_SIZE = 24_000
export const playId = /^[a-f0-9]{32}$/u
const digest = /^[a-f0-9]{64}$/u
const MAX_SYNC_PLAYS = 512

export type PlayDriver = 'playwright' | 'cua-native' | 'cua-mcp'
export type PlayAction = 'click' | 'text' | 'choice' | 'set-value'
export type PlayStep = { group: string; control: string; action: PlayAction; slot?: number }
export type PlayDefinition = { version: 1; driver: PlayDriver; surface: string; status: string; steps: PlayStep[] }
export type LocatorGroups = Record<string, Record<string, string>>
export type Play = PlayDefinition & { locators: LocatorGroups }
export type PlaySyncRecord = { scope: string; id: string; play: Play }

export const playDigest = (scope: string, ...parts: unknown[]): string => createHmac('sha256', scope)
  .update(JSON.stringify(parts)).digest('hex')

export function playScope(ctx: Context, exec: Pick<ToolExecution, 'agent'>): string | undefined {
  try {
    const owner = routineScope(ctx, exec)
    const session = exec.agent?.session
    if (!owner || !session?.id) return
    return verifiedPlayScope(ctx, owner, session.id)
  } catch { return undefined }
}

export function verifiedPlayScope(ctx: Context, owner: { principalId: string; source: string }, sessionId: SessionId): string | undefined {
  if (owner.source !== 'desktop' || ctx.workspaceRegistry?.archivedSessionIds.includes(sessionId)) return
  const matches = ctx.workspaceRegistry?.list().filter(workspace => workspace.sessionIds.includes(sessionId))
  if (matches?.length !== 1) return
  const workspace = matches[0]!
  const authority = ctx.get('userScope' as never, false) as unknown as { canAccess(scope: unknown, resource: unknown): { allowed: boolean } }
  if (!authority?.canAccess(owner, { kind: 'workspace', workspaceId: String(workspace.id) }).allowed) return
  const path = workspaceDirectory(ctx.workspaceRegistry, workspace)
  if (path) return playDigest(String(sessionId), owner.principalId, String(workspace.id), path)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasDigest(value: unknown): value is string { return typeof value === 'string' && digest.test(value) }

function parsePlay(text: string, scope: string, id: string): Play {
  // JSON flow collections are valid YAML 1.2. Accept only this emitted subset.
  const marker = '---\n'
  if (!text.startsWith(marker)) throw new Error('Invalid replay file.')
  const value: unknown = JSON.parse(text.slice(marker.length))
  if (!isRecord(value) || value.version !== 1 || !hasDigest(value.surface) || !hasDigest(value.status)
    || !isRecord(value.locators) || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > MAX_PLAY_STEPS
    || (value.driver !== 'playwright' && value.driver !== 'cua-native' && value.driver !== 'cua-mcp')) throw new Error('Invalid replay file.')
  const steps: PlayStep[] = []
  const locators: LocatorGroups = {}
  let nextSlot = 0
  for (const step of value.steps) {
    if (!isRecord(step) || !hasDigest(step.group) || !hasDigest(step.control)) throw new Error('Invalid replay step.')
    const action = step.action
    if ((action !== 'click' && action !== 'text' && !(action === 'choice' && value.driver === 'playwright')
      && !(action === 'set-value' && value.driver !== 'playwright')) || step.slot !== (action === 'click' ? undefined : nextSlot++)) {
      throw new Error('Invalid replay action.')
    }
    const group = value.locators[step.group]
    const locator = isRecord(group) && group[step.control]
    if (!hasDigest(locator)) throw new Error('Invalid replay locator.')
    const cache = locators[step.group] ??= {}
    cache[step.control] = locator
    steps.push({ group: step.group, control: step.control, action, ...(step.slot === undefined ? {} : { slot: step.slot as number }) })
  }
  const play: Play = { version: 1, driver: value.driver, surface: value.surface, status: value.status, steps, locators }
  if (identifyPlay(scope, play) !== id) throw new Error('Replay identity does not match this session.')
  return play
}

export function parsePlaySyncRecords(value: unknown): PlaySyncRecord[] {
  if (!Array.isArray(value) || value.length > MAX_SYNC_PLAYS) throw new Error('Invalid replay backup.')
  const identities = new Set<string>()
  return value.map(item => {
    if (!isRecord(item) || Object.keys(item).length !== 3 || !hasDigest(item.scope)
      || typeof item.id !== 'string' || !playId.test(item.id)) throw new Error('Invalid replay backup.')
    const identity = item.scope + ':' + item.id
    if (identities.has(identity)) throw new Error('Duplicate replay backup record.')
    identities.add(identity)
    const text = '---\n' + JSON.stringify(item.play)
    if (Buffer.byteLength(text) > MAX_PLAY_SIZE) throw new Error('Replay file exceeds its size limit.')
    return { scope: item.scope, id: item.id, play: parsePlay(text, item.scope, item.id) }
  })
}

export function identifyPlay(scope: string, play: PlayDefinition): string {
  return playDigest(scope, play.version, play.driver, play.surface, play.status, play.steps).slice(0, 32)
}

const stagingName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/u
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino

async function checkSyncLinks(file: string, opened: BigIntStats): Promise<void> {
  const current = await lstat(file, { bigint: true })
  if (!current.isFile() || !sameFile(current, opened)) throw new Error('Invalid replay file.')
  if (current.nlink === 1n) return
  if (current.nlink !== 2n || !current.ino) throw new Error('Invalid replay file.')
  // A completed no-clobber publication may still have its temporary name
  // after a crash, or while another store finishes its unlink. Both names
  // must be regular files in this scope and account for every hard link.
  const folder = dirname(file)
  let scanned = 0
  for await (const entry of await opendir(folder)) {
    if (++scanned > MAX_SYNC_PLAYS * 2 + 1) break
    if (!entry.isFile() || !stagingName.test(entry.name)) continue
    const peer = await lstat(join(folder, entry.name), { bigint: true }).catch(error => {
      if (error?.code !== 'ENOENT') throw error
    })
    if (peer?.isFile() && peer.nlink === 2n && sameFile(peer, current)) return
  }
  // The writer can remove its temporary name during the directory walk.
  const settled = await lstat(file, { bigint: true })
  if (!settled.isFile() || !sameFile(settled, current) || settled.nlink !== 1n) throw new Error('Invalid replay file.')
}

async function readPlayFile(file: string, scope: string, id: string, forSync: boolean): Promise<Play> {
  const stat = await lstat(file, { bigint: true })
  if (!stat.isFile()) throw new Error('Invalid replay file.')
  const handle = await open(file, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || !sameFile(opened, stat)) throw new Error('Invalid replay file.')
    if (forSync) await checkSyncLinks(file, opened)
    const buffer = Buffer.alloc(MAX_PLAY_SIZE + 1)
    let used = 0
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, null)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used > MAX_PLAY_SIZE) throw new Error('Replay file exceeds its size limit.')
    return parsePlay(buffer.toString('utf8', 0, used), scope, id)
  } finally { await handle.close() }
}

export class NingbaiusePlayStore {
  private readonly root: string | undefined
  private readonly writes = new Map<string, Promise<boolean>>()

  constructor(root?: string) {
    const profile = process.env.DSH_PROFILE ?? DESKTOP_PROFILE_NAME
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profile)) return
    this.root = root ?? join(desktopProfileDirectory(process.env.DSH_HOME ?? join(homedir(), '.dsh'), profile), 'state', 'ningbaiuse')
  }

  private folder(scope: string): string {
    if (!this.root) throw new Error('Replay storage is unavailable.')
    return join(this.root, playDigest(scope, 'storage'))
  }

  async read(scope: string, id: string, forSync = false): Promise<Play> {
    if (!playId.test(id)) throw new Error('Invalid replay ID.')
    await this.writes.get(scope)
    const folder = this.folder(scope)
    if (!(await lstat(this.root!)).isDirectory() || !(await lstat(folder)).isDirectory()) throw new Error('Replay storage is unavailable.')
    const file = join(folder, id + '.dshplay')
    return readPlayFile(file, scope, id, forSync)
  }

  /** Validate existing sync directories while allowing an empty destination. */
  async hasSyncStorage(scope: string): Promise<boolean> {
    if (!hasDigest(scope)) throw new Error('Invalid replay scope.')
    const folder = this.folder(scope)
    try {
      if (!(await lstat(this.root!)).isDirectory() || !(await lstat(folder)).isDirectory()) throw new Error('Replay storage is unavailable.')
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
      throw error
    }
  }

  async exportSync(scope: string): Promise<PlaySyncRecord[]> {
    await this.writes.get(scope)
    if (!await this.hasSyncStorage(scope)) return []
    const items: PlaySyncRecord[] = []
    for await (const entry of await opendir(this.folder(scope))) {
      if (!/^[a-f0-9]{32}\.dshplay$/u.test(entry.name)) continue
      if (items.length === MAX_SYNC_PLAYS || !entry.isFile()) throw new Error('Replay backup is unavailable.')
      const id = entry.name.slice(0, 32)
      items.push({ scope, id, play: await this.read(scope, id, true) })
    }
    return items.sort((left, right) => left.id.localeCompare(right.id))
  }

  async restoreSync(scope: string, records: unknown, allowed: () => boolean): Promise<{ added: number; skipped: number }> {
    if (!hasDigest(scope) || !allowed()) throw new Error('Replay restore is not authorized.')
    const parsed = parsePlaySyncRecords(records)
    let added = 0
    for (const { scope: owner, id, play } of parsed) {
      if (owner === scope && await this.save(scope, id, play, allowed, true)) added += 1
    }
    return { added, skipped: parsed.length - added }
  }

  async write(scope: string, id: string, play: Play, allowed: () => boolean): Promise<void> {
    await this.save(scope, id, play, allowed, false)
  }

  private save(scope: string, id: string, play: Play, allowed: () => boolean, noClobber: boolean): Promise<boolean> {
    const scheduled = (this.writes.get(scope)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      if (!allowed() || identifyPlay(scope, play) !== id) throw new Error('Replay authorization expired.')
      const folder = this.folder(scope)
      await mkdir(this.root!, { recursive: true, mode: 0o700 })
      if (!(await lstat(this.root!)).isDirectory()) throw new Error('Replay storage is unavailable.')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      if (!(await lstat(folder)).isDirectory()) throw new Error('Replay storage is unavailable.')
      const temp = join(folder, randomUUID() + '.tmp')
      const handle = await open(temp, 'wx', 0o600)
      try {
        try {
          await handle.writeFile('---\n' + JSON.stringify(play, null, 2) + '\n', 'utf8')
          await handle.sync()
        } finally { await handle.close() }
        if (!allowed()) throw new Error('Replay authorization expired.')
        const target = join(folder, id + '.dshplay')
        if (noClobber) {
          try { await link(temp, target) }
          catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
              // A valid local revision wins. A corrupt collision is not a completed restore.
              await readPlayFile(target, scope, id, true)
              return false
            }
            throw error
          }
        } else {
          await rename(temp, target)
        }
        return true
      } finally { await unlink(temp).catch(() => {}) }
    })
    this.writes.set(scope, scheduled)
    void scheduled.finally(() => { if (this.writes.get(scope) === scheduled) this.writes.delete(scope) }).catch(() => {})
    return scheduled
  }
}
