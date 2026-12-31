import type { Context } from '@deepseek-ai/cordis'
import type { SessionSearchQuery } from '@deepseek-ai/dsh-session-search'
import type { MobileScopedSearch } from './mobile-contract.ts'

export type { PromptContentPart } from '@deepseek-ai/dsh-api-session-controller/types'
export type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
export { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

interface LegacySessionSearch {
  searchSessions(
    request: {
      query: string
      sessionFilters?: readonly { kind: 'id'; values: readonly string[] }[]
      eventFilters?: readonly (
        | { kind: 'type'; values: readonly string[] }
        | { kind: 'surface'; values: readonly string[] }
      )[]
      limit?: number
    },
    exec?: { signal?: AbortSignal },
  ): Promise<{
    items: readonly {
      header: { id: string }
      bestMatch: { sessionId: string; surface: string; type: string; snippet: string }
    }[]
    nextCursor?: string
  }>
}

export function createMobileSessionSearch(ctx: Pick<Context, 'get'>): MobileScopedSearch {
  return async (query, sessionIds, signal) => {
    if (sessionIds.length === 0) return { items: [], hasMore: false }
    const allowed = new Set(sessionIds)
    // Resolve on each request so a provider restart cannot leave a stale index in use.
    const search = ctx.get('sessionSearch', false)
    if (search) {
      const { enabled, maxLimit } = search.capabilities()
      if (!enabled) throw new Error('Session search is disabled')
      const page = await search.search({
        query,
        includeSessionIds: sessionIds as SessionSearchQuery['includeSessionIds'],
        fields: ['prompt', 'response'],
        limit: Math.min(20, maxLimit),
      }, { signal })
      const items = page.items
        .filter(hit => allowed.has(hit.sessionId) && (hit.match.field === 'prompt' || hit.match.field === 'response'))
        .map(hit => ({ sessionId: hit.sessionId, snippet: hit.match.snippet }))
      return { items, hasMore: page.hasMore }
    }

    // Only older kernels expose full-text lookup on sessionQuery.
    const sessionQuery = ctx.get('sessionQuery', false) as LegacySessionSearch | undefined
    if (typeof sessionQuery?.searchSessions !== 'function') throw new Error('Session search is unavailable')
    const page = await sessionQuery.searchSessions({
      query,
      sessionFilters: [{ kind: 'id', values: sessionIds }],
      eventFilters: [
        { kind: 'type', values: ['user/message', 'assistant/message'] },
        { kind: 'surface', values: ['current'] },
      ],
      limit: 20,
    }, { signal })
    const items = page.items
      .filter(hit => allowed.has(hit.header.id) && hit.header.id === hit.bestMatch.sessionId
        && hit.bestMatch.surface === 'current'
        && (hit.bestMatch.type === 'user/message' || hit.bestMatch.type === 'assistant/message'))
      .map(hit => ({ sessionId: hit.header.id, snippet: hit.bestMatch.snippet }))
    return { items, hasMore: page.nextCursor !== undefined }
  }
}
