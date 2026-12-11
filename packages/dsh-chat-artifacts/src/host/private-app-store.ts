import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@ningbainb/dsh-user-scope'
import { McpAppError, type JsonRecord } from '../core/mcp-apps.ts'
import type { AppStorageOperation, FlashcardReview, PrivateAppBundle, PrivateAppCardData, PrivateAppDefinition, PrivateAppSyncRecord } from '../core/private-app.ts'
import { SqliteWorkerClient, SqliteWorkerError } from './sqlite-worker.ts'
import type { TableBatch, TableRow } from '../core/private-table.ts'

const newId = () => 'app_' + randomUUID().replaceAll('-', '')
const noApp = 'app_' + '0'.repeat(32)
const IDLE_MS = 12_000

export function privateAppOwner(ctx: Context): string {
  const desktop = ctx.userScope.desktopScope()
  const scope = ctx.userScope.currentScope() ?? desktop
  if (ctx.userScope.availabilityState() !== 'ready' || scope?.source !== 'desktop' || scope.principalId !== desktop?.principalId) {
    throw new McpAppError(-32001, 'Private apps are available in the owner Desktop profile')
  }
  return String(scope.principalId)
}

export class PrivateAppStore {
  private worker?: SqliteWorkerClient
  private idle?: ReturnType<typeof setTimeout>
  private active = 0

  constructor(private readonly path = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'private-apps', 'apps.v1.sqlite')) {}

  private open(): SqliteWorkerClient {
    if (this.worker) return this.worker
    const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
    return this.worker = new SqliteWorkerClient(
      new URL('./sqlite-worker-runtime' + ext, import.meta.url),
      new URL('./private-app-endpoint' + ext, import.meta.url),
      { path: this.path },
    )
  }

  private async call<T>(name: string, ...args: readonly unknown[]): Promise<T> {
    clearTimeout(this.idle)
    this.active += 1
    try {
      return await this.open().call<T>(name, ...args)
    } catch (error) {
      const code = error instanceof SqliteWorkerError ? error.code : 'unavailable'
      if (code === 'not-found') throw new McpAppError(-32004, 'Private app is unavailable')
      if (code === 'quota' || code === 'app-limit') throw new McpAppError(-32005, 'Private app storage is full')
      if (code === 'revision-conflict' || code === 'kind-conflict') throw new McpAppError(-32009, 'Private app changed or its original kind differs')
      if (code === 'value-too-large' || code === 'invalid') throw new McpAppError(-32602, 'Invalid or oversized app data')
      if (code === 'busy') throw new McpAppError(-32029, 'Private app storage is busy')
      throw new McpAppError(-32000, 'Private app storage is unavailable')
    } finally {
      this.active -= 1
      if (!this.active) {
        this.idle = setTimeout(() => void this.close().catch(() => {}), IDLE_MS)
        this.idle.unref()
      }
    }
  }

  describe(principal: string, app: string) {
    return this.call<{ card: PrivateAppCardData; pinned: boolean }>('describe', principal, app)
  }

  create(principal: string, definition: PrivateAppDefinition) {
    return this.call<{ card: PrivateAppCardData }>('create', principal, newId(), definition)
  }

  revise(principal: string, app: string, definition: PrivateAppDefinition, revision: number) {
    return this.call<{ card: PrivateAppCardData }>('revise', principal, app, definition, revision)
  }

  pin(principal: string, app: string, pinned: boolean) {
    return this.call<{ pinned: boolean }>('pin', principal, app, pinned)
  }

  pinned(principal: string) {
    return this.call<PrivateAppCardData[]>('list-pinned', principal, noApp)
  }

  unpinned(principal: string) {
    return this.call<PrivateAppCardData[]>('list-unpinned', principal, noApp)
  }

  tableRows(principal: string, app: string) {
    return this.call<TableRow[]>('table-rows', principal, app)
  }

  tableBatch(principal: string, app: string, revision: number, batch: TableBatch) {
    return this.call<string[]>('table-batch', principal, app, revision, batch)
  }

  exportApp(principal: string, app: string, withData: boolean) {
    return this.call<PrivateAppBundle>('export', principal, app, withData)
  }

  importApp(principal: string, bundle: PrivateAppBundle) {
    return this.call<{ card: PrivateAppCardData }>('import', principal, newId(), bundle)
  }

  exportSync(principal: string) {
    return this.call<PrivateAppSyncRecord[]>('sync-export', principal, noApp)
  }

  restoreSync(principal: string, records: readonly PrivateAppSyncRecord[]) {
    return this.call<{ added: number; skipped: number }>('sync-restore', principal, noApp, records)
  }

  storage(principal: string, app: string, operation: AppStorageOperation, data: JsonRecord) {
    return this.call<JsonRecord>('storage', principal, app, operation, data)
  }

  reviewFlashcard(principal: string, app: string, review: FlashcardReview) {
    return this.call<{ value: unknown; revision: string }>('review-flashcard', principal, app, review)
  }

  mcpStorage(principal: string, app: string, operation: AppStorageOperation, data: JsonRecord) {
    return this.call<JsonRecord>('mcp-storage', principal, app, operation, data)
  }

  async close(): Promise<void> {
    clearTimeout(this.idle)
    const worker = this.worker
    this.worker = undefined
    await worker?.close()
  }
}
