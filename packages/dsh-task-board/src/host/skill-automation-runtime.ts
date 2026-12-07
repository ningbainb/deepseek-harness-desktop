import { randomUUID } from 'node:crypto'
import type { SkillDistillationReply } from '../core/skill-distillation.ts'
import { prepareSkillDistillation, type SkillDistillationSource } from './prepare-skill-distillation.ts'
import type { SkillDraftArtifacts } from './run-feedback-route.ts'
import type { SkillDistillationRun } from './skill-opportunities-sqlite.ts'
import type { HostTaskStoreV3 } from './v3-file-store.ts'

interface SkillAutomationContext {
  reviewOwner(): string | undefined
  resolveSource(): SkillDistillationSource | undefined
  resolveArtifacts(): SkillDraftArtifacts | undefined
  canReadRun(principal: string, run: SkillDistillationRun): boolean
}

export async function runSkillAutomationWhenIdle(
  store: Pick<HostTaskStoreV3, 'skillAutomation' | 'skillDistillationEvidence' | 'skillCandidates'>,
  context: SkillAutomationContext,
  allowsIdleWork: () => boolean | Promise<boolean>,
  lifetime?: AbortSignal,
): Promise<boolean> {
  const principal = context.reviewOwner()
  if (principal === undefined || lifetime?.aborted || !context.resolveSource() || !context.resolveArtifacts()) return false
  const stillOwner = () => context.reviewOwner() === principal ? principal : undefined
  const owner = () => lifetime?.aborted ? undefined : stillOwner()
  if ((await store.skillAutomation(owner, { kind: 'due' })).kind !== 'due' || !await allowsIdleWork()) return false
  const claim = await store.skillAutomation(owner, { kind: 'claim', leaseId: randomUUID() })
  if (claim.kind !== 'job') return false

  const { leaseId, taskId, reviewRevision, locale, sourceProof } = claim.job
  const timeout = AbortSignal.timeout(8_000)
  const signal = lifetime === undefined ? timeout : AbortSignal.any([timeout, lifetime])
  const canContinue = async () => {
    if (signal.aborted || owner() === undefined || !await allowsIdleWork() || signal.aborted) return false
    const current = await store.skillAutomation(owner, { kind: 'validate', leaseId })
    return !signal.aborted && current.kind === 'job' && current.job.sourceProof === sourceProof
  }
  let outcome: 'ready' | 'skipped' | 'defer' = 'defer'
  let draft: SkillDistillationReply | undefined
  let runs: readonly SkillDistillationRun[] = []
  try {
    const prepared = await prepareSkillDistillation(store, {
      owner, principal, taskId, revision: reviewRevision, locale, expectedProof: sourceProof, signal,
      resolveSource: context.resolveSource, resolveArtifacts: context.resolveArtifacts, canReadRun: context.canReadRun, canContinue,
    })
    if ((prepared.kind === 'ready' || prepared.kind === 'insufficient') && await canContinue()) {
      if (prepared.kind === 'ready' && prepared.runs.every(run => context.canReadRun(principal, run))) {
        outcome = 'ready'
        draft = prepared.reply
        runs = prepared.runs
      } else if (prepared.kind === 'insufficient') {
        outcome = 'skipped'
      }
    }
  } catch { /* Retry after deferral without logging session data. */ }
  const finishOwner = outcome === 'defer' ? stillOwner
    : () => !signal.aborted && runs.every(run => context.canReadRun(principal, run)) ? owner() : undefined
  const finished = await store.skillAutomation(finishOwner, {
    kind: 'finish', leaseId, outcome, ...(draft === undefined ? {} : { draft }),
  })
  return outcome === 'ready' && finished.kind === 'finished'
}
