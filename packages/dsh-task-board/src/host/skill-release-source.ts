import type { SessionId, UserScopeService } from '@ningbainb/dsh-user-scope'
import type { SkillReleaseReference, SkillTrialUseEvidence } from '../core/skill-releases.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

type SkillTrialOwner = (sessionId: string, use?: 'cold-catalog' | { workspaceId: string }) => string | undefined

export function privateSkillTrialOwner(
  authority: Pick<UserScopeService, 'currentScope' | 'desktopScope' | 'canAccess' | 'snapshot'>,
  sessionIsLive: (sessionId: SessionId) => boolean,
): SkillTrialOwner {
  return (id, use) => {
    // Native Connection RPCs can run outside the user-scope request context.
    // Cold preflight requires the private pipe to establish the grant first.
    const scope = authority.currentScope() ?? (use === 'cold-catalog' ? undefined : authority.desktopScope())
    const sessionId = id as SessionId
    const resource = { kind: 'session', sessionId } as const
    if (scope?.source !== 'desktop' || (use !== 'cold-catalog' && !sessionIsLive(sessionId)) || !authority.canAccess(scope, resource).allowed) return undefined
    const snapshot = authority.snapshot()
    const ownership = snapshot.sessions.find(session => session.sessionId === sessionId)
    if (ownership?.createdByPrincipalId !== scope.principalId) return undefined
    if (typeof use === 'object' && ownership.workspaceId !== undefined && ownership.workspaceId !== use.workspaceId) return undefined
    const pairedAccess = snapshot.devices.some(({ deviceId, principalId, revokedAt }) => revokedAt === undefined
      && authority.canAccess({ source: 'remote', deviceId, principalId }, resource).allowed)
    return pairedAccess ? undefined : scope.principalId
  }
}

export function createSkillReleaseSource(store: Pick<HostTaskStoreV3, 'skillReleases'>, sessionOwner: SkillTrialOwner) {
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of [...listeners]) {
      try { listener() } catch { /* The durable revision is already committed. */ }
    }
  }
  return {
    async hasActiveTrial(sessionId: string) {
      const result = await store.skillReleases(() => sessionOwner(sessionId, 'cold-catalog'), { kind: 'catalog' })
      return result.kind === 'catalog' && result.skills.length > 0
    },
    async catalog(sessionId: string) {
      const result = await store.skillReleases(() => sessionOwner(sessionId), { kind: 'catalog' })
      return result.kind === 'catalog' ? result.skills : undefined
    },
    async load(sessionId: string, reference: Omit<SkillReleaseReference, 'description'>) {
      const result = await store.skillReleases(() => sessionOwner(sessionId), { kind: 'resolve', reference })
      return result.kind === 'definition' ? { skill: result.skill, body: result.body } : undefined
    },
    async recordTrialUse(sessionId: string, evidence: SkillTrialUseEvidence) {
      const result = await store.skillReleases(() => sessionOwner(sessionId), { kind: 'observe', sessionId, evidence })
      if (result.kind === 'observed' && result.skillReleaseChanged) changed()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    changed,
  }
}
