import type { SessionId, UserScopeService } from '@ningbainb/dsh-user-scope'
import type { SkillReleaseReference } from '../core/skill-releases.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

export function privateSkillTrialOwner(
  authority: Pick<UserScopeService, 'currentScope' | 'desktopScope' | 'canAccess' | 'snapshot'>,
  sessionIsLive: (sessionId: SessionId) => boolean,
): (sessionId: string) => string | undefined {
  return id => {
    // Native Connection RPCs can run outside the user-scope request context.
    // The Desktop grant still needs a live, locally created, unshared session.
    const scope = authority.currentScope() ?? authority.desktopScope()
    const sessionId = id as SessionId
    const resource = { kind: 'session', sessionId } as const
    if (scope?.source !== 'desktop' || !sessionIsLive(sessionId) || !authority.canAccess(scope, resource).allowed) return undefined
    const snapshot = authority.snapshot()
    if (!snapshot.sessions.some(session => session.sessionId === sessionId && session.createdByPrincipalId === scope.principalId)) return undefined
    const pairedAccess = snapshot.devices.some(({ deviceId, principalId, revokedAt }) => revokedAt === undefined
      && authority.canAccess({ source: 'remote', deviceId, principalId }, resource).allowed)
    return pairedAccess ? undefined : scope.principalId
  }
}

export function createSkillReleaseSource(store: HostTaskStoreV3, sessionOwner: (sessionId: string) => string | undefined) {
  const listeners = new Set<() => void>()
  return {
    async catalog(sessionId: string) {
      const result = await store.skillReleases(() => sessionOwner(sessionId), { kind: 'catalog' })
      return result.kind === 'catalog' ? result.skills : undefined
    },
    async load(sessionId: string, reference: Omit<SkillReleaseReference, 'description'>) {
      const result = await store.skillReleases(() => sessionOwner(sessionId), { kind: 'resolve', reference })
      return result.kind === 'definition' ? { skill: result.skill, body: result.body } : undefined
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    changed() {
      for (const listener of [...listeners]) {
        try { listener() } catch { /* The durable revision is already committed. */ }
      }
    },
  }
}
