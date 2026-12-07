import type { Context } from '@deepseek-ai/cordis'
import type { DelegatedCostEstimate, DelegatedTaskCostSource } from './core/delegated-cost.ts'

type Scope = { principalId: string; source: string }
interface UserScopeAuthority {
  currentScope(): Scope | undefined
  desktopScope(): Scope | undefined
  canAccess(scope: Scope, resource: { kind: 'principal'; principalId: string }): { allowed: boolean }
  snapshot(): { sessions: readonly { sessionId: string; createdByPrincipalId: string }[] }
}

function currentDesktopReader(ctx: Context): { authority: UserScopeAuthority; principalId: string } | undefined {
  const authority = ctx.get('userScope', false) as UserScopeAuthority | undefined
  if (authority === undefined) return undefined
  const scope = authority.currentScope()
  if (scope?.source !== 'desktop' || scope.principalId !== authority.desktopScope()?.principalId
    || !authority.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed) {
    return undefined
  }
  return { authority, principalId: scope.principalId }
}

/** Aggregate only sessions registered to the authenticated desktop reader. */
export function readOwnerDelegatedCost(
  ctx: Context,
  summarize: (controllerIds: ReadonlySet<string>) => DelegatedCostEstimate | undefined,
): DelegatedCostEstimate | undefined {
  const reader = currentDesktopReader(ctx)
  if (!reader) return undefined
  const { authority, principalId } = reader
  const controllerIds = new Set<string>()
  for (const session of authority.snapshot().sessions) {
    if (session.createdByPrincipalId === principalId) controllerIds.add(session.sessionId)
  }
  if (controllerIds.size === 0) return undefined
  return summarize(controllerIds)
}

export function readOwnerDelegatedTaskCost(
  ctx: Context,
  sessionId: string,
  messageId: string,
  summarize: DelegatedTaskCostSource,
): DelegatedCostEstimate | undefined {
  const reader = currentDesktopReader(ctx)
  if (!reader) return undefined
  const { authority, principalId } = reader
  if (!authority.snapshot().sessions.some(session => session.sessionId === sessionId && session.createdByPrincipalId === principalId)) {
    return undefined
  }
  return summarize(sessionId, messageId)
}
