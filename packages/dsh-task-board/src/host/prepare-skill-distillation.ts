import { createHash } from 'node:crypto'
import type { SkillCandidate } from '../core/skill-candidates.ts'
import { buildDistilledSkill, type SkillDistillationReply, type SkillDistillationStep } from '../core/skill-distillation.ts'
import type { SkillDraftArtifacts } from './run-feedback-route.ts'
import type { SkillDistillationRun } from './skill-opportunities-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

export interface SkillDistillationSource {
  read(run: SkillDistillationRun, signal?: AbortSignal): Promise<readonly SkillDistillationStep[] | undefined>
}

interface PrepareSkillDistillationOptions {
  owner: () => string | undefined
  principal: string
  taskId: string
  revision: number
  locale: 'zh' | 'en'
  expectedProof?: string
  signal: AbortSignal
  resolveSource: () => SkillDistillationSource | undefined
  canReadRun: (principal: string, run: SkillDistillationRun) => boolean
  resolveArtifacts: () => SkillDraftArtifacts | undefined
  canContinue?: () => boolean | Promise<boolean>
}

type PreparedSkillDistillation = { kind: 'ready'; reply: SkillDistillationReply; runs: readonly SkillDistillationRun[] }
  | { kind: 'changed' | 'unavailable' | 'insufficient' }

export async function prepareSkillDistillation(
  store: Pick<HostTaskStoreV3, 'skillDistillationEvidence' | 'skillCandidates'>,
  { owner, principal, taskId, revision, locale, expectedProof, signal, resolveSource,
    canReadRun, resolveArtifacts, canContinue }: PrepareSkillDistillationOptions,
): Promise<PreparedSkillDistillation> {
  const changed = { kind: 'changed' } as const
  const unavailable = { kind: 'unavailable' } as const
  const insufficient = { kind: 'insufficient' } as const
  const currentOwner = () => !signal.aborted && owner() === principal ? principal : undefined
  const canRead = (run: SkillDistillationRun) => currentOwner() !== undefined && canReadRun(principal, run) && currentOwner() !== undefined
  const readEvidence = () => store.skillDistillationEvidence(currentOwner, taskId, revision)
  const resolveServices = () => ({ reader: resolveSource(), artifacts: resolveArtifacts() })

  try {
    if (signal.aborted) return unavailable
    // Manual preview reports unavailable services up front. A leased job must match evidence before resolving them.
    const manualServices = expectedProof === undefined ? resolveServices() : undefined
    if (manualServices && (!manualServices.reader || !manualServices.artifacts)) return unavailable

    const evidence = await readEvidence()
    if (signal.aborted) return unavailable
    if (evidence === undefined || (expectedProof !== undefined && evidence.proof !== expectedProof)
      || !evidence.runs.every(canRead)) return changed

    const { reader, artifacts } = manualServices ?? resolveServices()
    if (!reader || !artifacts) return unavailable
    const sourceIsCurrent = () => !signal.aborted && resolveSource() === reader

    let base: SkillCandidate | undefined
    if (evidence.candidate !== undefined) {
      const { name, version, digest } = evidence.candidate
      const result = await store.skillCandidates(currentOwner, { kind: 'read', name, version })
      if (signal.aborted) return unavailable
      if (result.status !== 'detail' || result.candidate.digest !== digest || result.candidate.latestVersion !== version
        || result.candidate.taskId !== taskId) return changed
      base = result.candidate

      const current = await readEvidence()
      if (signal.aborted) return unavailable
      if (current?.proof !== evidence.proof) return changed
    }

    // The idle worker rechecks its lease, policy and idle state immediately before reading private traces.
    const allowed = canContinue === undefined || await canContinue()
    if (signal.aborted) return unavailable
    if (!allowed) return changed
    if (!sourceIsCurrent()) return unavailable
    if (!evidence.runs.every(canRead)) return changed
    const traces = await Promise.all(evidence.runs.map(run => canRead(run) ? reader.read(run, signal) : undefined))

    if (!sourceIsCurrent()) return unavailable
    const current = await readEvidence()
    if (signal.aborted) return unavailable
    if (current?.proof !== evidence.proof || !current.runs.every(canRead)) return changed
    if (traces.some(trace => trace === undefined)) return insufficient

    const name = base?.name ?? `task-skill-${createHash('sha256').update(taskId).digest('hex').slice(0, 12)}`
    const draft = buildDistilledSkill({ name, locale, traces: traces.filter(trace => trace !== undefined), base })
    if (draft === undefined) return insufficient
    const serializer = resolveArtifacts()
    if (!serializer || !sourceIsCurrent()) return unavailable
    serializer.format(draft)

    const verified = await readEvidence()
    if (!sourceIsCurrent() || !resolveArtifacts()) return unavailable
    if (verified?.proof !== current.proof || !verified.runs.every(canRead)) return changed
    return {
      kind: 'ready', runs: verified.runs,
      reply: { draft: { ...draft, baseVersion: base?.version ?? 0, sourceProof: verified.proof }, sources: verified.runs.length },
    }
  } catch {
    return unavailable
  }
}
