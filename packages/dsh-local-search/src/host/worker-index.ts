import type { Namespace, SearchDocument, SearchHit } from '../core/search.ts'
import type { IndexFilter, SearchStatus } from './index-store.ts'
import type { KnowledgeSource, KnowledgeSourceSummary } from './knowledge-database.ts'
import { SqliteWorkerClient } from './sqlite-worker.ts'

export class WorkerPrincipalIndex {
  private readonly worker: SqliteWorkerClient

  constructor(home: string, principal: string, nativeVector?: boolean) {
    const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
    const moduleUrl = (name: string) => new URL(name + extension, import.meta.url)
    this.worker = new SqliteWorkerClient(moduleUrl('./sqlite-worker-runtime'), moduleUrl('./search-worker-endpoint'), {
      home, principal, nativeVector,
    })
  }

  close(): Promise<void> { return this.worker.close() }
  revision(namespace: Namespace, source: string): Promise<string | undefined> {
    return this.worker.call('revision', namespace, source)
  }
  revisions(namespace: Namespace): Promise<Map<string, string>> { return this.worker.call('revisions', namespace) }
  status(): Promise<SearchStatus> { return this.worker.call('status') }
  replace(namespace: Namespace, source: string, revision: string, docs: readonly SearchDocument[]): Promise<void> {
    return this.worker.call('replace', namespace, source, revision, docs)
  }
  replaceIfRevision(namespace: Namespace, source: string, previous: string, revision: string, docs: readonly SearchDocument[]): Promise<boolean> {
    return this.worker.call('replaceIfRevision', namespace, source, previous, revision, docs)
  }
  remove(namespace: Namespace, source: string): Promise<void> { return this.worker.call('remove', namespace, source) }
  get(namespace: Namespace, id: string, allowedSources?: ReadonlySet<string>): Promise<SearchDocument | undefined> {
    return this.worker.call('get', namespace, id, allowedSources)
  }
  search(query: string, filter: IndexFilter): Promise<SearchHit[]> { return this.worker.call('search', query, filter) }
  searchAtRevision(query: string, filter: IndexFilter, source: string, revisions: readonly string[]): Promise<SearchHit[] | undefined> {
    return this.worker.call('searchAtRevision', query, filter, source, revisions)
  }
  listKnowledge(workspaceId?: string): Promise<KnowledgeSourceSummary[]> {
    return this.worker.call('knowledge.list', workspaceId)
  }
  knowledgeSource(key: string): Promise<KnowledgeSource | undefined> { return this.worker.call('knowledge.get', key) }
  changeKnowledge(action: 'save' | 'remove', source: KnowledgeSource): Promise<void> {
    return this.worker.call('knowledge.change', action, source)
  }
}
