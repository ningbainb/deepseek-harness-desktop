import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-workspace'
import { desktopJsonPost, writeJson } from './desktop-json-post.ts'
import { verifiedPlayScope } from './ningbaiuse-play-store.ts'
import { DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV } from './workspace-file-open-policy.ts'

type Scope = { principalId: string; source: string }
type UserScope = {
  availabilityState(): string
  desktopScope(): Scope | undefined
  localPrincipal(): { id: string }
  visibleSessions(scope: Scope): readonly { sessionId: string; createdByPrincipalId: string }[]
  canAccess(scope: Scope, resource: { kind: 'session'; sessionId: string } | { kind: 'workspace'; workspaceId: string }): { allowed: boolean }
}

export const ENCRYPTED_SYNC_SCOPE_PATH = '/desktop/encrypted-sync-scope'
const validId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

export function registerEncryptedSyncScopeRoute(ctx: Context): () => void {
  const token = process.env[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV]
  return ctx.webServer.register({
    kind: 'exact',
    path: ENCRYPTED_SYNC_SCOPE_PATH,
    handler: desktopJsonPost(token, 1_024, async (body, response) => {
      const candidate = body as { sessionId?: unknown } | undefined
      const deny = () => writeJson(response, 403, { ok: false })
      if (!candidate || Object.keys(candidate).length !== 1
        || typeof candidate.sessionId !== 'string' || !validId.test(candidate.sessionId)) return deny()
      const user = ctx.get('userScope' as never, false) as UserScope | undefined
      const owner = user?.desktopScope()
      if (!user || user.availabilityState() !== 'ready' || owner?.source !== 'desktop' || owner.principalId !== user.localPrincipal().id) return deny()
      const id = SessionId(candidate.sessionId)
      const session = ctx.sessions.get(id)
      const owned = user.visibleSessions(owner)
        .some(row => row.sessionId === id && row.createdByPrincipalId === owner.principalId)
      if (!session || session.header.origin === 'subagent' || !owned
        || !user.canAccess(owner, { kind: 'session', sessionId: id }).allowed) return deny()
      const workspaces = ctx.workspaceRegistry?.archivedSessionIds.includes(id) ? [] : ctx.workspaceRegistry?.list()
        .filter(item => item.sessionIds.includes(id) && user.canAccess(owner, { kind: 'workspace', workspaceId: String(item.id) }).allowed)
      writeJson(response, 200, {
        ok: true,
        owner: owner.principalId,
        workspaceId: workspaces?.length === 1 ? workspaces[0]?.id : undefined,
        playScope: verifiedPlayScope(ctx, owner, id),
      })
    }),
  })
}
