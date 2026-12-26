import type { SessionId as OfficialSessionId } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { workspaceDirectory, type WorkspaceDirectories } from './workspace-directory.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { AccessScope, SessionId, UserScopeService, WorkspaceId } from '@ningbainb/dsh-user-scope'
import { setImmediate as yieldToRuntime } from 'node:timers/promises'
import type { SearchDocument, SearchHit } from '../core/search.ts'
import { compactPassage, foldLatinAccents, passageTerms, tokenize } from '../core/search.ts'
import { Embeddings, type EmbeddingConfig } from './embeddings.ts'
import { digest } from './index-store.ts'
import { buildKnowledgeSource, currentKnowledgeRevision, resolveSource } from './knowledge.ts'
import { sourceKey, type KnowledgeSource } from './knowledge-database.ts'
import { sessionDocuments } from './session-content.ts'
import { indexSessionTitle } from './sdk-adapter.ts'
import { WorkerPrincipalIndex } from './worker-index.ts'

export interface SessionSearchRequest {
  query: string
  workspaceId?: string
  after?: number
  before?: number
  limit?: number
}

interface MemoryFilter {
  workspaceId?: string
  sessionId?: string
  now: number
  limit: number
  exclude?: ReadonlySet<string>
}

type MemorySource = (scope: AccessScope) => Promise<{ revision: string; docs: SearchDocument[] }>
type Agent = NonNullable<ToolRunContext['agent']>
type Authority = Pick<UserScopeService, 'desktopScope' | 'currentScope' | 'canAccess' | 'snapshot' | 'ready'>
type Query = Pick<SessionQueryEngine, 'listSessions' | 'readSession'>
type Workspaces = Pick<WorkspaceRegistry, 'list'> & WorkspaceDirectories

interface ScopeIndex {
  index: WorkerPrincipalIndex
  loading?: Promise<void>
  sessionRefresh?: Promise<void>
  lastSessionRefresh?: number
  changes?: Promise<unknown>
  memoryWork?: { revision: string; pending: Promise<void> }
}

export class SearchAccessError extends Error {
  constructor() { super('Local search access is unavailable') }
}

export class LocalSearchService {
  private readonly indexes = new Map<string, ScopeIndex>()
  private readonly embeddings: Embeddings
  private readonly queryVectors = new Map<string, { vector: number[]; time: number }>()
  private readonly memoryMatches = new Map<string, { hits: SearchHit[]; at: number }>()
  private readonly sessionWrites = new Map<string, symbol>()
  private readonly abort = new AbortController()
  private memorySource?: MemorySource

  constructor(
    private readonly home: string,
    private readonly authority: Authority,
    private readonly sessions: Query,
    private readonly workspaces: Workspaces,
    embedding?: EmbeddingConfig,
  ) {
    this.embeddings = new Embeddings(home, embedding)
  }

  async dispose(): Promise<void> {
    this.abort.abort()
    const closed = Promise.allSettled([...this.indexes.values()].map(({ index }) => index.close()))
    this.indexes.clear()
    this.queryVectors.clear()
    this.memoryMatches.clear()
    this.sessionWrites.clear()
    await closed
  }

  desktopScope(): AccessScope | undefined {
    return this.authority.desktopScope()
  }

  desktopRequestScope(): AccessScope | undefined {
    const current = this.authority.currentScope()
    return current?.source === 'remote' ? undefined : this.desktopScope()
  }

  async warmDesktop(): Promise<void> {
    await this.authority.ready()
    await yieldToRuntime()
    const scope = this.desktopScope()
    if (scope && !this.abort.signal.aborted) this.refreshSessions(scope)
  }

  private admitted(scope: AccessScope): boolean {
    return !this.abort.signal.aborted
      && this.authority.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed
  }

  private workspace(scope: AccessScope, id: string) {
    const workspace = this.workspaces.list().find(item => String(item.id) === id)
    if (!workspace || !this.admitted(scope)
      || !this.authority.canAccess(scope, { kind: 'workspace', workspaceId: id as WorkspaceId }).allowed) {
      throw new SearchAccessError()
    }
    const path = workspaceDirectory(this.workspaces, workspace)
    if (!path) throw new SearchAccessError()
    return { id: workspace.id, path }
  }

  private sessionWorkspace(id: string): string | undefined {
    return this.workspaces.list().find(item => item.sessionIds.some(candidate => String(candidate) === id))?.id
      ?? this.authority.snapshot().sessions.find(item => item.sessionId === id)?.workspaceId
  }

  private ownsSession(scope: AccessScope, sessionId: string): boolean {
    return this.admitted(scope) && this.authority.canAccess(scope, { kind: 'session', sessionId: sessionId as SessionId }).allowed
      && this.authority.snapshot().sessions.some(row => row.sessionId === sessionId && row.createdByPrincipalId === scope.principalId)
  }

  private state(scope: AccessScope): ScopeIndex {
    if (!this.admitted(scope)) throw new SearchAccessError()
    const id = scope.principalId
    const existing = this.indexes.get(id)
    if (existing) return existing
    const state: ScopeIndex = { index: new WorkerPrincipalIndex(this.home, id) }
    this.indexes.set(id, state)
    state.loading = yieldToRuntime().then(() => this.rebuildSources(scope, state.index)).catch(() => undefined)
      .finally(() => { state.loading = undefined })
    return state
  }

  private async rebuildSources(scope: AccessScope, index: WorkerPrincipalIndex): Promise<void> {
    if (!this.admitted(scope)) return
    const [sources, revisions] = await Promise.all([index.listKnowledge(), index.revisions('knowledge')])
    if (!this.admitted(scope)) return
    const keys = new Set(sources.map(sourceKey))
    for (const key of revisions.keys()) if (!keys.has(key)) await index.remove('knowledge', key)
    for (const summary of sources) {
      if (!this.admitted(scope)) return
      const key = sourceKey(summary)
      try {
        const current = this.workspace(scope, summary.workspaceId)
        if (summary.kind === 'document' && currentKnowledgeRevision(summary, current.path, this.embeddings.revision, revisions.get(key))) continue
        const source = summary.kind === 'path' ? summary : await index.knowledgeSource(key)
        if (!source || !this.currentWorkspace(scope, source.workspaceId, current.path)) continue
        await buildKnowledgeSource(index, source, current.path, this.embeddings,
          () => this.currentWorkspace(scope, source.workspaceId, current.path))
      } catch {
        if (this.admitted(scope)) await index.remove('knowledge', key)
      }
      await yieldToRuntime()
    }
    if (this.memorySource && this.admitted(scope)) {
      const { revision, docs } = await this.memorySource(scope)
      if (this.admitted(scope)) void this.syncMemory(scope, revision, docs).catch(() => {})
    }
  }

  registerMemorySource(source: MemorySource): () => void {
    this.memorySource = source
    const scope = this.desktopScope()
    if (scope && this.admitted(scope)) void source(scope).then(({ revision, docs }) => this.syncMemory(scope, revision, docs)).catch(() => {})
    return () => { if (this.memorySource === source) this.memorySource = undefined }
  }

  private serialize<T>(state: ScopeIndex, change: () => Promise<T>): Promise<T> {
    const operation = (state.changes ?? Promise.resolve()).catch(() => {}).then(change)
    state.changes = operation
    return operation.finally(() => { if (state.changes === operation) state.changes = undefined })
  }

  async syncMemory(scope: AccessScope, revision: string, docs: SearchDocument[]): Promise<void> {
    const state = this.state(scope)
    const version = this.embeddings.revision + ':' + revision
    if (state.memoryWork?.revision === version) return state.memoryWork.pending
    const lexical = version + ':lexical'
    const current = () => this.admitted(scope) && state.memoryWork?.pending === pending
    const pending = state.index.revision('memory', 'memory').then(async indexed => {
      if (!current() || indexed === version) return
      if (!this.embeddings.enabled) { await state.index.replace('memory', 'memory', version, docs); return }
      await state.index.replace('memory', 'memory', lexical, docs)
      if (!current()) return
      const enriched = await this.embeddings.documents(docs, batch => current() && batch.every(row => this.visibleMemory(scope, row)))
      if (current()) await state.index.replaceIfRevision('memory', 'memory', lexical, version, enriched)
    }).finally(() => { if (state.memoryWork?.pending === pending) state.memoryWork = undefined })
    state.memoryWork = { revision: version, pending }
    return pending
  }

  private visibleMemory(scope: AccessScope, row: SearchDocument): boolean {
    return row.scope === 'global' || row.scope === 'workspace' && row.workspaceId !== undefined
      && this.authority.canAccess(scope, { kind: 'workspace', workspaceId: row.workspaceId as WorkspaceId }).allowed
      || row.scope === 'session' && row.sessionId !== undefined && this.ownsSession(scope, row.sessionId)
  }

  async warmMemoryQuery(scope: AccessScope, query: string): Promise<void> {
    if (!this.admitted(scope)) return
    const key = scope.principalId + '\0' + digest(query)
    if ((this.queryVectors.get(key)?.time ?? 0) + 30_000 >= Date.now()) return
    const vector = await this.embeddings.query(query)
    if (!vector || !this.admitted(scope)) return
    this.queryVectors.set(key, { vector, time: Date.now() })
    while (this.queryVectors.size > 64) this.queryVectors.delete(this.queryVectors.keys().next().value!)
  }

  searchMemory(scope: AccessScope, revision: string, query: string, filter: MemoryFilter): SearchHit[] | undefined {
    if (!this.admitted(scope)) throw new SearchAccessError()
    const match = this.memoryMatches.get(this.memoryMatchKey(scope, revision, query, filter))
    return match && match.at + 30_000 >= Date.now()
      ? match.hits.filter(row => this.visibleMemory(scope, row) && (row.expiresAt === undefined || row.expiresAt > filter.now))
      : undefined
  }

  async preloadMemorySearch(scope: AccessScope, revision: string, query: string, filter: MemoryFilter): Promise<void> {
    if (!this.admitted(scope)) throw new SearchAccessError()
    const index = this.indexes.get(scope.principalId)?.index
    if (!index) return
    const version = this.embeddings.revision + ':' + revision
    const vector = this.queryVectors.get(scope.principalId + '\0' + digest(query))
    const hits = await index.searchAtRevision(query, {
      ...filter, namespace: 'memory', vector: vector && vector.time + 30_000 >= Date.now() ? vector.vector : undefined,
    }, 'memory', [version, version + ':lexical'])
    if (!hits || !this.admitted(scope)) return
    const key = this.memoryMatchKey(scope, revision, query, filter)
    this.memoryMatches.delete(key)
    this.memoryMatches.set(key, { hits, at: Date.now() })
    while (this.memoryMatches.size > 64) this.memoryMatches.delete(this.memoryMatches.keys().next().value!)
  }

  private memoryMatchKey(scope: AccessScope, revision: string, query: string, filter: MemoryFilter): string {
    return digest(JSON.stringify([scope.principalId, scope.source, revision, query, filter.workspaceId,
      filter.sessionId, filter.limit, [...(filter.exclude ?? [])].sort()]))
  }

  refreshSessions(scope: AccessScope): void {
    const state = this.state(scope)
    if (state.sessionRefresh || (state.lastSessionRefresh ?? 0) + 15_000 > Date.now()) return
    state.sessionRefresh = yieldToRuntime().then(async () => {
      const rows = await this.sessions.listSessions(this.abort.signal)
      if (!this.admitted(scope)) return
      const authorized = rows.filter(({ header }) => header.origin !== 'subagent' && this.ownsSession(scope, header.id))
      const visible = new Set(authorized.map(({ header }) => String(header.id)))
      for (const id of (await state.index.revisions('sessions')).keys()) {
        if (!this.admitted(scope)) return
        if (!visible.has(id)) await state.index.remove('sessions', id)
      }
      for (const { header } of authorized) {
        if (!this.admitted(scope)) break
        await this.updateSession(scope, header.id).catch(() => {})
        await yieldToRuntime()
      }
      state.lastSessionRefresh = Date.now()
    }).catch(() => {}).finally(() => { state.sessionRefresh = undefined })
  }

  async updateSession(scope: AccessScope, sessionId: OfficialSessionId): Promise<void> {
    if (!this.ownsSession(scope, sessionId)) return
    const key = scope.principalId + '\0' + sessionId
    const write = Symbol()
    this.sessionWrites.set(key, write)
    try {
      const index = this.state(scope).index
      const workspaceId = this.sessionWorkspace(sessionId)
      const root = workspaceId === undefined ? undefined : this.workspace(scope, workspaceId).path
      const allowed = () => this.ownsSession(scope, sessionId) && workspaceId === this.sessionWorkspace(sessionId)
        && this.sessionWrites.get(key) === write
        && (workspaceId === undefined || root !== undefined && this.currentWorkspace(scope, workspaceId, root))
      const { events, session } = await this.sessions.readSession(sessionId)
      if (session.origin === 'subagent' || !allowed()) return
      const final = events.at(-1)
      const revision = [this.embeddings.revision, workspaceId, final?.seq, final?.time, events.length].join(':')
      if (await index.revision('sessions', sessionId) === revision || !allowed()) return
      const title = indexSessionTitle(events)
      if (!allowed()) return
      const docs = await this.embeddings.documents(sessionDocuments(sessionId, title, workspaceId, events), allowed)
      if (allowed()) await index.replace('sessions', sessionId, revision, docs)
    } finally {
      if (this.sessionWrites.get(key) === write) this.sessionWrites.delete(key)
    }
  }

  async searchSessions(scope: AccessScope, request: SessionSearchRequest) {
    if (request.workspaceId !== undefined) this.workspace(scope, request.workspaceId)
    this.refreshSessions(scope)
    const state = this.state(scope)
    const vector = await this.embeddings.query(request.query)
    if (!this.admitted(scope)) throw new SearchAccessError()
    if (request.workspaceId !== undefined) this.workspace(scope, request.workspaceId)
    const rows = await state.index.search(request.query, { ...request, namespace: 'sessions', vector, limit: 50 })
    if (!this.admitted(scope)) throw new SearchAccessError()
    if (request.workspaceId !== undefined) this.workspace(scope, request.workspaceId)
    const seen = new Set<string>()
    const hits = rows
      .filter(row => row.sessionId !== undefined && this.ownsSession(scope, row.sessionId)
        && row.workspaceId === this.sessionWorkspace(row.sessionId)
        && (!row.workspaceId || this.authority.canAccess(scope, { kind: 'workspace', workspaceId: row.workspaceId as WorkspaceId }).allowed))
      .map(row => ({
        sessionId: row.sessionId!, workspaceId: row.workspaceId, seq: row.seq ?? 0, turn: row.turn ?? 0,
        title: row.title, excerpt: excerpt(row.text, request.query), timestamp: row.updatedAt,
        reasons: row.reasons, score: row.score,
      }))
      .filter(hit => {
        // Overlapping chunks can produce the same visible result. Keep the highest-ranked copy.
        const key = JSON.stringify([hit.sessionId, hit.seq, hit.excerpt])
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .slice(0, request.limit ?? 20)
    return { hits, indexing: Boolean(state.sessionRefresh) }
  }

  async status(scope: AccessScope, workspaceId?: string) {
    if (workspaceId !== undefined) this.workspace(scope, workspaceId)
    const state = this.state(scope)
    const [status, sources] = await Promise.all([state.index.status(), workspaceId ? state.index.listKnowledge(workspaceId) : []])
    if (!this.admitted(scope)) throw new SearchAccessError()
    if (workspaceId !== undefined) this.workspace(scope, workspaceId)
    return {
      status,
      sources: sources.filter(source => source.workspaceId === workspaceId).map(({ path, kind }) => ({ path, kind })),
      workspaces: this.workspaces.list()
        .filter(workspace => this.authority.canAccess(scope, { kind: 'workspace', workspaceId: workspace.id as unknown as WorkspaceId }).allowed)
        .map(workspace => ({ id: workspace.id, title: workspace.title })),
      indexing: Boolean(state.loading || state.sessionRefresh),
    }
  }

  rebuild(scope: AccessScope): void {
    const state = this.state(scope)
    if (state.loading) return
    this.memoryMatches.clear()
    state.loading = yieldToRuntime().then(async () => {
      await state.sessionRefresh
      for (const namespace of ['sessions', 'knowledge', 'memory'] as const) {
        for (const source of (await state.index.revisions(namespace)).keys()) {
          if (!this.admitted(scope)) return
          await state.index.remove(namespace, source)
        }
      }
      await this.rebuildSources(scope, state.index)
      state.lastSessionRefresh = undefined
      if (this.admitted(scope)) this.refreshSessions(scope)
    }).catch(() => undefined)
      .finally(() => { state.loading = undefined })
  }

  private currentWorkspace(scope: AccessScope, workspaceId: string, path: string): boolean {
    try { return this.workspace(scope, workspaceId).path === path } catch { return false }
  }

  async changePath(scope: AccessScope, workspaceId: string, input: string, operation: 'add' | 'remove'): Promise<{ chunks: number }> {
    const workspace = this.workspace(scope, workspaceId)
    const state = this.state(scope)
    await state.loading
    return this.serialize(state, async () => {
      const path = operation === 'add' ? (await resolveSource(workspace.path, input)).relativePath : input
      const allowed = () => this.currentWorkspace(scope, workspaceId, workspace.path)
      const source: KnowledgeSource = { kind: 'path', workspaceId, path }
      if (!allowed()) throw new SearchAccessError()
      if (operation === 'remove') {
        await state.index.changeKnowledge('remove', source)
        if (allowed()) await state.index.remove('knowledge', sourceKey(source))
        return { chunks: 0 }
      }
      const chunks = await buildKnowledgeSource(state.index, source, workspace.path, this.embeddings, allowed,
        () => state.index.changeKnowledge('save', source))
      return { chunks }
    })
  }

  private agentWorkspace(agent: Agent) {
    const scope = this.authority.currentScope() ?? this.desktopScope()
    const sessionId = String(agent.session.id)
    if (!scope || agent.session.header.origin === 'subagent' || !this.ownsSession(scope, sessionId)) throw new SearchAccessError()
    const workspaceId = this.sessionWorkspace(sessionId)
    if (!workspaceId) throw new SearchAccessError()
    const workspace = this.workspace(scope, workspaceId)
    const root = workspace.path
    const allowed = () => this.ownsSession(scope, sessionId) && workspaceId === this.sessionWorkspace(sessionId)
      && this.currentWorkspace(scope, workspaceId, root)
    return { scope, workspaceId, root, allowed }
  }

  async indexMarkdownForAgent(agent: Agent, input: { sourcePath: string; markdown: string }): Promise<{ chunks: number }> {
    const { scope, workspaceId, root, allowed } = this.agentWorkspace(agent)
    if (!input.markdown.trim() || Buffer.byteLength(input.markdown) > 2 * 1024 * 1024) throw new Error('Document is outside the knowledge source size limit')
    const { relativePath } = await resolveSource(root, input.sourcePath, true)
    const state = this.state(scope)
    await state.loading
    return this.serialize(state, async () => {
      const source: KnowledgeSource = { workspaceId, path: relativePath, markdown: input.markdown, kind: 'document', updatedAt: Date.now() }
      if (!allowed()) throw new SearchAccessError()
      await state.index.changeKnowledge('save', source)
      const chunks = await buildKnowledgeSource(state.index, source, root, this.embeddings, allowed)
      return { chunks }
    })
  }

  private async visibleKnowledgeSources(
    agent: ReturnType<LocalSearchService['agentWorkspace']>, index: WorkerPrincipalIndex,
  ): Promise<ReadonlySet<string>> {
    const [sources, revisions] = await Promise.all([index.listKnowledge(agent.workspaceId), index.revisions('knowledge')])
    if (!agent.allowed()) throw new SearchAccessError()
    const visible = new Set<string>()
    for (const source of sources) {
      const key = sourceKey(source)
      if (currentKnowledgeRevision(source, agent.root, this.embeddings.revision, revisions.get(key))) visible.add(key)
    }
    return visible
  }

  async searchKnowledge(agent: Agent, query: string, limit?: number) {
    return this.queryKnowledge(this.agentWorkspace(agent), query, limit, true)
  }

  async searchDesktopKnowledge(scope: AccessScope, workspaceId: string, query: string, limit: number) {
    const root = this.workspace(scope, workspaceId).path
    const allowed = () => this.desktopRequestScope()?.principalId === scope.principalId
      && this.currentWorkspace(scope, workspaceId, root)
    if (!allowed()) throw new SearchAccessError()
    // Quick search runs as the owner types. Never send those new knowledge
    // queries to an embedding provider or infer a workspace from a session.
    const state = this.state(scope)
    await state.loading
    return this.serialize(state, () => this.queryKnowledge({ scope, workspaceId, root, allowed }, query, limit, false))
  }

  private async queryKnowledge(
    access: ReturnType<LocalSearchService['agentWorkspace']>, query: string, limit: number | undefined, semantic: boolean,
  ) {
    const state = this.state(access.scope)
    await state.loading
    if (!access.allowed()) throw new SearchAccessError()
    const vector = semantic ? await this.embeddings.query(query) : undefined
    const allowedSources = await this.visibleKnowledgeSources(access, state.index)
    if (!access.allowed()) throw new SearchAccessError()
    const rows = await state.index.search(query, { namespace: 'knowledge', workspaceId: access.workspaceId, allowedSources, vector, limit: Math.min(limit ?? 8, 12) })
    if (!access.allowed()) throw new SearchAccessError()
    return rows.map(({ id, title, text, headings, path, score, reasons }) => ({ id, title, excerpt: excerpt(text, query), headings, path, score, reasons }))
  }

  async readKnowledge(agent: Agent, id: string) {
    const access = this.agentWorkspace(agent)
    const state = this.state(access.scope)
    await state.loading
    const allowedSources = await this.visibleKnowledgeSources(access, state.index)
    if (!access.allowed()) throw new SearchAccessError()
    const row = await state.index.get('knowledge', id, allowedSources)
    if (!access.allowed() || !row || row.workspaceId !== access.workspaceId) throw new SearchAccessError()
    const { text, path, title, headings } = row
    return { id, text, path, title, headings, sourceIsUntrusted: true }
  }
}

function foldExcerpt(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

function originalOffset(text: string, offset: number, fold: (value: string) => string): number {
  if (!offset || fold(text.slice(0, offset)).length === offset) return offset
  // A single original grapheme can expand (ligatures) or contract (combining marks).
  for (const { index, segment } of new Intl.Segmenter().segment(text)) {
    offset -= fold(segment).length
    if (offset < 0) return index
  }
  return text.length
}

function excerptPosition(value: string, query: string): number {
  const normalized = foldExcerpt(value)
  const phrase = foldExcerpt(query.trim())
  const exact = normalized.indexOf(phrase)
  if (exact >= 0) return originalOffset(value, exact, foldExcerpt)
  const folded = foldLatinAccents(normalized)
  const phraseAt = folded.indexOf(foldLatinAccents(phrase))
  const passage = phraseAt >= 0 ? phraseAt : compactPassage(folded, passageTerms(query))
  const matches = passage >= 0 ? [passage] : tokenize(query).map(term => folded.indexOf(foldLatinAccents(term))).filter(index => index >= 0)
  return matches.length ? originalOffset(value, Math.min(...matches), text => foldLatinAccents(foldExcerpt(text))) : 0
}

function excerpt(value: string, query: string): string {
  const position = excerptPosition(value, query)
  const from = Math.max(0, position - 60)
  const to = Math.min(value.length, from + 420)
  return (from ? '…' : '') + value.slice(from, to).replace(/\s+/gu, ' ').trim() + (to < value.length ? '…' : '')
}
