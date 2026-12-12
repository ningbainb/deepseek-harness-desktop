/** Profile-isolated, atomic Host-file persistence for Task Board schema v2. */
import { randomUUID } from 'node:crypto'
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

import {
  createLedgerDocumentV2,
  ledgerForStorage,
  parseLedgerDocumentV2,
  type TaskLedgerDocumentV2,
} from '../core/store.ts'
import type { TaskRecord } from '../core/tasks.ts'
import { publishJsonLedger } from './json-ledger-file.ts'

/** Stable filename beneath one DSH profile. */
export const TASK_BOARD_STATE_RELATIVE_PATH = join('state', 'task-board', 'tasks-v2.json')

/** Resolve the v2 document without allowing profile traversal. */
export function resolveTaskBoardStatePath(dshHome: string, profileName: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profileName)) {
    throw new TypeError('task-board profileName must be a simple profile identifier')
  }
  return join(dshHome, 'profiles', profileName, TASK_BOARD_STATE_RELATIVE_PATH)
}

export interface HostTaskFileStoreOptions {
  path: string
  now?: () => number
  randomId?: () => string
}

/** A serialized file store: complete temp write + verification + atomic rename. */
export class HostTaskFileStore {
  private document: TaskLedgerDocumentV2 | undefined
  private queue: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<(document: TaskLedgerDocumentV2) => void>()
  private readonly now: () => number
  private readonly randomId: () => string

  constructor(private readonly options: HostTaskFileStoreOptions) {
    this.now = options.now ?? Date.now
    this.randomId = options.randomId ?? randomUUID
  }

  /** Load once; a corrupt document is preserved beside the original path. */
  async load(): Promise<TaskLedgerDocumentV2> {
    return this.enqueue(async () => structuredClone(await this.currentDocument()))
  }

  /** Serialize mutations so two HTTP requests cannot publish partial state. */
  async save(tasks: readonly TaskRecord[]): Promise<TaskLedgerDocumentV2> {
    return this.enqueue(async () => {
      const current = await this.currentDocument()
      const next = createLedgerDocumentV2(tasks, current.revision + 1, this.now())
      await publishJsonLedger(this.options.path, 'tasks-v2', this.randomId, ledgerForStorage(next), raw => {
        const verified = parseLedgerDocumentV2(raw)
        return verified !== undefined && JSON.stringify(verified) === JSON.stringify(next)
      }, 'task-board temporary ledger verification failed')
      this.document = next
      const result = structuredClone(next)
      for (const listener of [...this.listeners]) listener(structuredClone(next))
      return result
    })
  }

  /** Clearing affects the Host v2 document only; browser v1 data is untouched. */
  async clear(): Promise<TaskLedgerDocumentV2> {
    return this.save([])
  }

  subscribe(listener: (document: TaskLedgerDocumentV2) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.then(() => {}, () => {})
    return next
  }

  private async currentDocument(): Promise<TaskLedgerDocumentV2> {
    if (this.document !== undefined) return this.document
    let raw: string | undefined
    try {
      raw = await readFile(this.options.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    }
    const parsed = raw === undefined ? undefined : parseLedgerDocumentV2(raw)
    if (parsed !== undefined) {
      this.document = parsed
      return parsed
    }
    if (raw !== undefined) {
      await rename(this.options.path, `${this.options.path}.corrupt-${this.now()}-${this.randomId()}`)
    }
    this.document = createLedgerDocumentV2([], 0, this.now())
    return this.document
  }
}
