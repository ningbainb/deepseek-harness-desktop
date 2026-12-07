import type { Context } from '@deepseek-ai/cordis'
import type { DelegatedCostEstimate } from './core/delegated-cost.ts'

type Scope = { principalId: string; source: string }
interface UserScopeAuthority {
  currentScope(): Scope | undefined
  desktopScope(): Scope | undefined
  canAccess(scope: Scope, resource: { kind: 'principal'; principalId: string }): { allowed: boolean }
  snapshot(): { sessions: readonly { sessionId: string; createdByPrincipalId: string }[] }
}

/** Aggregate only sessions registered to the authenticated desktop reader. */
export function readOwnerDelegatedCost(
  ctx: Context,
  summarize: (controllerIds: ReadonlySet<string>) => DelegatedCostEstimate | undefined,
): DelegatedCostEstimate | undefined {
  const authority = ctx.get('userScope', false) as UserScopeAuthority | undefined
  if (authority === undefined) return undefined
  const scope = authority.currentScope()
  if (scope?.source !== 'desktop' || scope.principalId !== authority.desktopScope()?.principalId
    || !authority.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed) {
    return undefined
  }
  const controllerIds = new Set<string>()
  for (const session of authority.snapshot().sessions) {
    if (session.createdByPrincipalId === scope.principalId) controllerIds.add(session.sessionId)
  }
  if (controllerIds.size === 0) return undefined
  return summarize(controllerIds)
}
