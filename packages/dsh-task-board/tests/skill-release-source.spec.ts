import { asDeviceId, asPrincipalId, asSessionId, UserScopeRegistry, UserScopeRequestContext } from '@ningbainb/dsh-user-scope'
import { expect, it } from 'vitest'
import { createSkillReleaseSource, privateSkillTrialOwner } from '../src/host/skill-release-source.ts'

it('requires an explicit Desktop grant for an active trial in a cold, unshared owner session', async () => {
  const principalId = asPrincipalId('owner')!
  const pairedId = asPrincipalId('paired')!
  const deviceId = asDeviceId('device')!
  const sessionId = asSessionId('owned-session')!
  const pairedSessionId = asSessionId('paired-session')!
  const local = { source: 'desktop', principalId } as const
  const remote = { source: 'remote', principalId: pairedId, deviceId } as const
  const authority = new UserScopeRegistry({ id: principalId, kind: 'local-profile', createdAt: 1 })
  authority.addPrincipal({ id: pairedId, kind: 'paired-device', createdAt: 2 })
  authority.registerDevice({ deviceId, principalId: pairedId, createdAt: 2, lastSeenAt: 2 })
  authority.registerSession({ sessionId, createdByPrincipalId: principalId, createdAt: 2, updatedAt: 2 })
  authority.registerSession({ sessionId: pairedSessionId, createdByPrincipalId: pairedId, createdAt: 2, updatedAt: 2 })
  const grants = new UserScopeRequestContext()
  let active = true
  const trial = { name: 'inspect-report', version: 1, description: 'Check the report', digest: 'a'.repeat(64), revision: 1 }
  const owner = privateSkillTrialOwner({
    currentScope: () => grants.current(),
    desktopScope: () => local,
    canAccess: authority.access.bind(authority),
    snapshot: () => authority.snapshot(),
  }, () => false)
  const source = createSkillReleaseSource({ async skillReleases(resolveOwner, command) {
    if (resolveOwner() !== principalId) return { kind: 'unavailable' }
    expect(command).toEqual({ kind: 'catalog' })
    return { kind: 'catalog', skills: active ? [trial] : [] }
  } }, owner)

  expect(await source.hasActiveTrial(sessionId)).toBe(false)
  expect(await grants.run(remote, () => source.hasActiveTrial(sessionId))).toBe(false)
  await grants.run(local, async () => {
    expect(await source.catalog(sessionId)).toBeUndefined()
    expect(await source.hasActiveTrial(sessionId)).toBe(true)
    expect(await source.hasActiveTrial(pairedSessionId)).toBe(false)
    expect(await source.hasActiveTrial('unknown-session')).toBe(false)
    authority.grantSession(pairedId, sessionId)
    expect(await source.hasActiveTrial(sessionId)).toBe(false)
    authority.revokeDevice(deviceId, 3)
    expect(await source.hasActiveTrial(sessionId)).toBe(true)
    active = false
    expect(await source.hasActiveTrial(sessionId)).toBe(false)
  })
})
