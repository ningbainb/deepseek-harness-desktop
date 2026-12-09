import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { GrowthReportSkillChange, GrowthReportWindow } from '../core/growth-report.ts'
import { qualifiesForAutomaticTrial } from '../core/skill-automatic-gates.ts'
import { isSkillDraftName } from '../core/skill-candidates.ts'
import {
  evaluationCallCount, isEvaluationDigest, isEvaluationKey, isEvaluationVersion,
  type SkillEvaluationObservation, type SkillEvaluationPlan,
} from '../core/skill-evaluation.ts'
import type { SkillReleaseCommand, SkillReleaseEvent, SkillReleaseGrowth, SkillReleaseReference, SkillReleaseResult } from '../core/skill-releases.ts'
import { transaction } from './private-sqlite.ts'
import type { RunFeedbackSource } from './run-feedback-source.ts'
import { hasReflectionHoldoutEvidence } from './skill-reflection-sqlite.ts'
import type { SkillOptimizationLedger } from './skill-optimization-sqlite.ts'
import { openSkillTrialObservations } from './skill-trial-observations-sqlite.ts'

type Row = Record<string, SQLOutputValue>
type Reference = Omit<SkillReleaseReference, 'description'>

const REVIEW_THRESHOLD = 2
const GROWTH_CURRENT_LIMIT = 4
const GROWTH_RECOVERY_LIMIT = 3
const GROWTH_RECOVERY_WINDOW_MS = 30 * 86_400_000
const GROWTH_REPORT_CHANGE_LIMIT = 4

function trialStatus({ accepted, needsWork }: { accepted: number; needsWork: number }): 'trial' | 'stable' {
  return accepted >= REVIEW_THRESHOLD && needsWork === 0 ? 'stable' : 'trial'
}

function event(row: Row): SkillReleaseEvent {
  const automatic = row.automatic_kind
  return { id: String(row.id), action: row.action as SkillReleaseEvent['action'], revision: Number(row.revision),
    version: Number(row.subject_version), fromVersion: row.from_version === null ? null : Number(row.from_version),
    toVersion: row.to_version === null ? null : Number(row.to_version),
    evaluationId: row.evaluation_id === null ? null : String(row.evaluation_id), createdAt: Number(row.created_at),
    ...(automatic === 'trial' || automatic === 'rollback' || automatic === 'pause' ? { automatic } : {}) }
}

function reference(row: Row): SkillReleaseReference {
  return { name: String(row.name), version: Number(row.version), digest: String(row.digest),
    revision: Number(row.revision), description: String(row.description) }
}

function qualifies(row: Row): boolean {
  const plan = JSON.parse(String(row.plan)) as SkillEvaluationPlan
  const observations = JSON.parse(String(row.observations)) as SkillEvaluationObservation[]
  const controls = observations[0]?.controlsDigest
  return observations.length === evaluationCallCount(plan.caseDigests.length, plan.repetitions)
    && isEvaluationDigest(controls)
    && observations.every(sample => {
      if (sample.controlsDigest !== controls || sample.outcome !== 'stop') return false
      return sample.variant === 'baseline' || (sample.matched && (plan.grader === undefined || isEvaluationDigest(sample.artifactDigest)))
    })
}

function manifestMatches(row: Row | undefined, digest: string): row is Row {
  return row?.digest === digest && typeof row.manifest === 'string'
    && createHash('sha256').update(row.manifest).digest('hex') === digest
}

function hasPrivateManifestStructure(row: Row): boolean {
  const text = String(row.manifest)
  const description = String(row.description)
  if (description.trim() === '' || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(description)) return false
  // The saved private draft has only name and description metadata.
  const header = "---\nname: '" + row.name + "'\ndescription: '" + description.replaceAll("'", "''") + "'\n---\n\n"
  return row.body_offset === header.length && text.startsWith(header) && text.endsWith('\n')
    && text.slice(header.length, -1).trim() !== ''
}

function verifiedPrivateManifest(row: Row | undefined, digest: string): boolean {
  return manifestMatches(row, digest) && hasPrivateManifestStructure(row)
}

function activeTrial(row: Row | undefined) {
  if (row?.automatic_kind !== 'trial' || row.version === null) return undefined
  return {
    ref: { name: String(row.name), version: Number(row.version), digest: String(row.candidate_digest), revision: Number(row.revision) },
    evaluationId: String(row.evaluation_id), releasedAt: Number(row.created_at), provider: String(row.provider), model: String(row.model),
    baselineVersion: Number(row.from_version), baselineDigest: String(row.baseline_digest),
  }
}

export function openSkillReleasesSqlite(db: DatabaseSync, optimization?: SkillOptimizationLedger) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_skill_release_events_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('enable', 'restore', 'disable')), subject_version INTEGER NOT NULL,
      from_version INTEGER, to_version INTEGER, evaluation_id TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name, revision), UNIQUE (principal_id, name, id),
      FOREIGN KEY (principal_id, name, subject_version) REFERENCES task_skill_candidates_v1
    ) WITHOUT ROWID, STRICT;
    CREATE INDEX IF NOT EXISTS task_skill_release_targets ON task_skill_release_events_v1(principal_id, name, to_version);
    CREATE INDEX IF NOT EXISTS task_skill_release_recent
      ON task_skill_release_events_v1(principal_id, created_at DESC, name, revision DESC) WHERE from_version IS NOT NULL;
    CREATE TABLE IF NOT EXISTS task_skill_release_current_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (principal_id, name),
      FOREIGN KEY (principal_id, name, revision) REFERENCES task_skill_release_events_v1
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE IF NOT EXISTS task_skill_release_automatic_v1 (
      principal_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('trial', 'rollback', 'pause')),
      candidate_digest TEXT, baseline_digest TEXT, provider TEXT, model TEXT,
      PRIMARY KEY (principal_id, name, revision),
      FOREIGN KEY (principal_id, name, revision) REFERENCES task_skill_release_events_v1 ON DELETE CASCADE,
      CHECK ((kind = 'trial') = (candidate_digest IS NOT NULL AND baseline_digest IS NOT NULL
        AND provider IS NOT NULL AND model IS NOT NULL))
    ) WITHOUT ROWID, STRICT;
  `)
  const observations = openSkillTrialObservations(db)
  const candidate = db.prepare('SELECT digest FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const candidateManifest = db.prepare('SELECT * FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ? AND version = ?')
  const latest = db.prepare('SELECT max(version) AS version FROM task_skill_candidates_v1 WHERE principal_id = ? AND name = ?')
  const fromEvent = `FROM task_skill_release_events_v1 r
    LEFT JOIN task_skill_release_automatic_v1 a USING (principal_id, name, revision)`
  const previous = db.prepare(`SELECT r.*, a.kind AS automatic_kind ${fromEvent} WHERE r.principal_id = ? AND r.name = ? AND r.id = ?`)
  const recent = db.prepare(`SELECT r.*, a.kind AS automatic_kind ${fromEvent}
    WHERE r.principal_id = ? AND r.name = ? ORDER BY r.revision DESC LIMIT 8`)
  const seen = db.prepare('SELECT 1 FROM task_skill_release_events_v1 WHERE principal_id = ? AND name = ? AND to_version = ? LIMIT 1')
  const historicalTarget = db.prepare('SELECT to_version FROM task_skill_release_events_v1 WHERE principal_id = ? AND name = ? AND revision = ?')
  const head = db.prepare(`SELECT h.revision, h.name, t.version, t.digest, t.description, r.from_version, r.evaluation_id, r.created_at,
      a.kind AS automatic_kind, a.candidate_digest, a.baseline_digest, a.provider, a.model
    FROM task_skill_release_current_v1 h JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
    LEFT JOIN task_skill_release_automatic_v1 a USING (principal_id, name, revision)
    LEFT JOIN task_skill_candidates_v1 t ON t.principal_id = h.principal_id AND t.name = h.name AND t.version = r.to_version
    WHERE h.principal_id = ? AND h.name = ?`)
  const activeTarget = `LEFT JOIN task_skill_release_automatic_v1 a USING (principal_id, name, revision)
    JOIN task_skill_candidates_v1 t ON t.principal_id = h.principal_id AND t.name = h.name AND t.version = r.to_version`
  const active = `FROM task_skill_release_current_v1 h JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
    ${activeTarget}`
  const currentDigestMatches = '(a.candidate_digest IS NULL OR a.candidate_digest = t.digest)'
  const catalog = db.prepare(`SELECT h.revision, t.name, t.version, t.digest, t.description ${active}
    WHERE h.principal_id = ? AND ${currentDigestMatches} ORDER BY h.name`)
  const resolve = db.prepare(`SELECT h.revision, t.*, a.kind AS automatic_kind ${active}
    WHERE h.principal_id = ? AND h.name = ? AND h.revision = ? AND t.version = ? AND t.digest = ? AND ${currentDigestMatches}`)
  // Drive this read from the owner's current pointers, independent of release history size.
  const growthHeads = db.prepare(`SELECT r.*, t.version, t.digest,
      a.kind AS automatic_kind, a.candidate_digest, a.baseline_digest, a.provider, a.model
    FROM task_skill_release_current_v1 h CROSS JOIN task_skill_release_events_v1 r USING (principal_id, name, revision)
    ${activeTarget}
    WHERE h.principal_id = ? AND r.subject_version = r.to_version
      AND r.action IN ('enable', 'restore') AND ${currentDigestMatches}
    ORDER BY r.created_at DESC, h.name`)
  const growthRecoveries = db.prepare(`SELECT r.*, a.kind AS automatic_kind ${fromEvent}
    WHERE r.principal_id = ? AND r.created_at BETWEEN ? AND ? AND r.from_version IS NOT NULL
      AND a.kind IN ('rollback', 'pause') ORDER BY r.created_at DESC, r.name, r.revision DESC`)
  const precedingTrial = db.prepare(`SELECT r.from_version AS baseline_version, a.baseline_digest ${fromEvent}
    WHERE r.principal_id = ? AND r.name = ? AND r.revision = ? AND r.evaluation_id = ?
      AND r.to_version = ? AND r.created_at <= ? AND a.kind = 'trial'
      AND r.action = 'enable' AND r.id = 'auto-trial/' || r.evaluation_id
      AND r.subject_version = r.to_version AND r.from_version < r.to_version`)
  const evaluations = db.prepare(`SELECT id, plan, observations FROM task_skill_evaluations_v1
    WHERE principal_id = ? AND name = ? AND version = ? AND status = 'completed'
      AND json_extract(plan, '$.candidateDigest') = ? AND json_extract(plan, '$.baselineVersion') = ?
      AND json_extract(plan, '$.baselineDigest') IS ? ORDER BY created_at DESC, id DESC`)
  const completed = db.prepare(`SELECT name, version, created_at, expires_at, plan, observations FROM task_skill_evaluations_v1
    WHERE principal_id = ? AND id = ? AND status = 'completed' AND in_flight IS NULL`)
  const insert = db.prepare('INSERT INTO task_skill_release_events_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
  const insertAutomatic = db.prepare('INSERT INTO task_skill_release_automatic_v1 VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  const setHead = db.prepare(`INSERT INTO task_skill_release_current_v1 VALUES (?, ?, ?)
    ON CONFLICT (principal_id, name) DO UPDATE SET revision = excluded.revision`)

  function eligible(principal: string, name: string, version: number, digest: string, current: SkillReleaseReference | null): string | null {
    if (current && current.version >= version) return null
    for (const row of evaluations.iterate(principal, name, version, digest, current?.version ?? 0, current?.digest ?? null)) {
      if (qualifies(row)) return String(row.id)
    }
    return null
  }

  function autoStart(principal: string, now: number, evaluationId: string): SkillReleaseResult {
    if (!isEvaluationKey(evaluationId)) return { kind: 'unavailable' }
    const receipt = completed.get(principal, evaluationId)
    if (!receipt) return { kind: 'unavailable' }
    const { name, version } = receipt
    if (!isSkillDraftName(name) || !isEvaluationVersion(version)) return { kind: 'unavailable' }
    // Reserve IDs outside the alphabet accepted by the manual release API.
    const id = 'auto-trial/' + evaluationId
    const committed = previous.get(principal, name, id)
    if (committed) {
      return committed.automatic_kind === 'trial' && committed.evaluation_id === evaluationId && committed.subject_version === version
        ? { kind: 'replayed', event: event(committed) } : { kind: 'conflict' }
    }
    if (Number(receipt.created_at) > now || Number(receipt.expires_at) <= now) return { kind: 'conflict' }

    const plan = JSON.parse(String(receipt.plan)) as SkillEvaluationPlan
    const expectedRevision = plan.automaticTrial?.expectedRevision
    if (!isEvaluationVersion(expectedRevision)) return { kind: 'evidence-required' }
    const samples = JSON.parse(String(receipt.observations)) as SkillEvaluationObservation[]
    if (plan.name !== name || plan.version !== version || !qualifiesForAutomaticTrial(plan, samples)) {
      return { kind: 'evidence-required' }
    }
    const current = head.get(principal, name)
    const { candidateDigest, baselineVersion, baselineDigest, provider, model } = plan
    if (baselineDigest === null || baselineVersion >= version || current?.revision !== expectedRevision
      || current.version !== baselineVersion || current.digest !== baselineDigest || latest.get(principal, name)?.version !== version
      || (current.automatic_kind === 'trial' && current.candidate_digest !== baselineDigest)
      || !verifiedPrivateManifest(candidateManifest.get(principal, name, baselineVersion), baselineDigest)
      || !verifiedPrivateManifest(candidateManifest.get(principal, name, version), candidateDigest)) return { kind: 'conflict' }
    if (!hasReflectionHoldoutEvidence(db, principal, name, version, baselineVersion)) return { kind: 'evidence-required' }

    const next = expectedRevision + 1
    const row = insert.get(principal, name, next, id, 'enable', version, baselineVersion, version, evaluationId, now)
    if (!row) throw new Error('Automatic skill trial was not recorded')
    insertAutomatic.run(principal, name, next, 'trial', candidateDigest, baselineDigest, provider, model)
    observations.allow(principal, name, next)
    setHead.run(principal, name, next)
    return { kind: 'transitioned', event: event({ ...row, automatic_kind: 'trial' }) }
  }

  function trialDecisions(principal: string, trial: NonNullable<ReturnType<typeof activeTrial>>) {
    return observations.decisions(principal, trial.ref, trial.provider, trial.model, trial.releasedAt)
  }

  function recovery(principal: string, row: Row) {
    const { name, revision, id, action, subject_version: subject, evaluation_id: evaluationId,
      created_at: occurredAt, from_version: fromVersion, to_version: toVersion, automatic_kind: kind } = row
    if (!isSkillDraftName(name) || !isEvaluationVersion(revision) || revision < 3 || !isEvaluationKey(evaluationId)
      || typeof occurredAt !== 'number' || !isEvaluationVersion(fromVersion) || id !== `auto-${kind}/${revision - 1}`) return undefined
    if (kind === 'rollback' ? action !== 'restore' || !isEvaluationVersion(toVersion) || subject !== toVersion
      : kind !== 'pause' || action !== 'disable' || toVersion !== null || subject !== fromVersion) return undefined

    const trial = precedingTrial.get(principal, name, revision - 1, evaluationId, fromVersion, occurredAt)
    if (!isEvaluationVersion(trial?.baseline_version) || typeof trial.baseline_digest !== 'string'
      || !/^[a-f0-9]{64}$/u.test(trial.baseline_digest) || (kind === 'rollback' && toVersion !== trial.baseline_version)) return undefined
    return { entry: { name, fromVersion, toVersion: kind === 'rollback' ? trial.baseline_version : null, occurredAt },
      baselineDigest: trial.baseline_digest }
  }

  function growth(principal: string, now: number): SkillReleaseResult {
    const current: SkillReleaseGrowth['current'] = []
    const recentRecovery: SkillReleaseGrowth['recovery'] = []
    db.exec('BEGIN')
    try {
      // Sort active metadata only. Load manifests individually until four verify.
      for (const row of growthHeads.iterate(principal)) {
        const { name, version, revision, digest } = row
        if (!isSkillDraftName(name) || !isEvaluationVersion(version) || !isEvaluationVersion(revision) || typeof digest !== 'string') continue
        const expectedDigest = row.automatic_kind === 'rollback' ? recovery(principal, row)?.baselineDigest : digest
        if (expectedDigest === undefined || !verifiedPrivateManifest(candidateManifest.get(principal, name, version), expectedDigest)) continue
        const trial = activeTrial(row)
        const decisions = trial && observations.isRecording(principal, name, revision) ? trialDecisions(principal, trial) : undefined
        current.push({ name, version, status: decisions ? trialStatus(decisions) : 'trial', ...decisions })
        if (current.length === GROWTH_CURRENT_LIMIT) break
      }
      for (const row of growthRecoveries.iterate(principal, Math.max(0, now - GROWTH_RECOVERY_WINDOW_MS), now)) {
        const recorded = recovery(principal, row)
        if (recorded) recentRecovery.push(recorded.entry)
        if (recentRecovery.length === GROWTH_RECOVERY_LIMIT) break
      }
      db.exec('COMMIT')
      return { kind: 'growth', growth: { current, recovery: recentRecovery } }
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  function growthReport(principal: string, window: GrowthReportWindow) {
    const { reused, changes: stable, dailyReuse } = observations.growthReport(principal, window)
    const recoveries: GrowthReportSkillChange[] = []
    let failed = 0
    let rolledBack = 0
    for (const row of growthRecoveries.iterate(principal, window.startAt, window.asOf)) {
      const recorded = recovery(principal, row)
      if (recorded === undefined) continue
      const { name, fromVersion: version, toVersion, occurredAt } = recorded.entry
      if (toVersion === null) failed++
      else rolledBack++
      if (recoveries.length < GROWTH_REPORT_CHANGE_LIMIT) {
        recoveries.push(toVersion === null ? { name, version, kind: 'paused', occurredAt }
          : { name, version, kind: 'rollback', restoredVersion: toVersion, occurredAt })
      }
    }
    const changes = [...stable.slice(0, GROWTH_REPORT_CHANGE_LIMIT), ...recoveries]
      .sort((left, right) => right.occurredAt - left.occurredAt || left.name.localeCompare(right.name) || right.version - left.version)
      .slice(0, GROWTH_REPORT_CHANGE_LIMIT)
    return { dailyReuse, reused, verified: stable.length, failed, rolledBack, ...(changes.length === 0 ? {} : { changes }) }
  }

  // Called within the transaction that makes the new task evidence visible.
  function reconcile(principal: string, now: number, refs: Reference[]): boolean {
    let changed = false
    for (const ref of refs) {
      const trial = activeTrial(head.get(principal, ref.name))
      if (!trial || trial.ref.revision !== ref.revision || trial.ref.version !== ref.version || trial.ref.digest !== ref.digest) continue
      const { accepted, needsWork } = trialDecisions(principal, trial)
      if (needsWork < REVIEW_THRESHOLD || needsWork < accepted) continue
      const { name, version, revision } = ref
      const { baselineVersion, baselineDigest, evaluationId } = trial
      const restored = historicalTarget.get(principal, name, revision - 1)?.to_version === baselineVersion
        && verifiedPrivateManifest(candidateManifest.get(principal, name, baselineVersion), baselineDigest)
      const next = revision + 1
      const reason = restored ? 'rollback' : 'pause'
      const inserted = insert.get(principal, name, next, 'auto-' + reason + '/' + revision, restored ? 'restore' : 'disable',
        restored ? baselineVersion : version, version, restored ? baselineVersion : null, evaluationId, now)
      if (!inserted) throw new Error('Automatic skill trial degradation was not recorded')
      insertAutomatic.run(principal, name, next, reason, null, null, null, null)
      setHead.run(principal, name, next)
      changed = true
    }
    return changed
  }

  function linkReview(principal: string, source: RunFeedbackSource, now: number, hasDecision: boolean): boolean {
    return reconcile(principal, now, observations.linkReview(principal, source, hasDecision, now))
  }

  function release(principal: string, now: number, command: SkillReleaseCommand): SkillReleaseResult {
    if (command.kind === 'auto-start') return transaction(db, () => {
      const { evaluationId, optimizationId } = command
      if (!(optimization?.canRelease(principal, now, evaluationId, optimizationId) ?? optimizationId === undefined)) {
        return { kind: 'unavailable' }
      }
      const result = autoStart(principal, now, evaluationId)
      if (optimizationId !== undefined && result.kind === 'transitioned') {
        optimization!.completeRelease(principal, optimizationId, now)
      }
      return result
    })
    if (command.kind === 'observe') return transaction(db, () => {
      const recorded = observations.observe(principal, command.sessionId, command.evidence, now, ref => {
        const current = head.get(principal, ref.name)
        return current?.revision === ref.revision && current.version === ref.version && current.digest === ref.digest
          && (current.automatic_kind !== 'trial' || current.candidate_digest === ref.digest)
      })
      if (!recorded) return { kind: 'unavailable' }
      return reconcile(principal, now, recorded) ? { kind: 'observed', skillReleaseChanged: true } : { kind: 'observed' }
    })
    if (command.kind === 'catalog') return { kind: 'catalog', skills: catalog.all(principal).map(reference) }
    if (command.kind === 'growth') return growth(principal, now)
    if (command.kind === 'resolve') {
      const { name, revision, version, digest } = command.reference
      const row = resolve.get(principal, name, revision, version, digest)
      if (!manifestMatches(row, digest) || (row.automatic_kind === 'trial' && !hasPrivateManifestStructure(row))) {
        return { kind: 'unavailable' }
      }
      return { kind: 'definition', skill: reference(row), body: String(row.manifest).slice(Number(row.body_offset), -1) }
    }
    const { name, version } = command.kind === 'transition' ? command.input : command
    if (command.kind === 'state') {
      db.exec('BEGIN')
      try {
        const target = candidate.get(principal, name, version)
        const saved = head.get(principal, name)
        const current = saved?.version == null ? null : reference(saved)
        const trial = activeTrial(saved)
        const decisions = trial && trialDecisions(principal, trial)
        const result: SkillReleaseResult = target === undefined ? { kind: 'unavailable' } : { kind: 'state', state: {
          revision: Number(saved?.revision ?? 0), current,
          activatedBefore: seen.get(principal, name, version) !== undefined,
          eligibleEvaluationId: eligible(principal, name, version, String(target.digest), current),
          history: recent.all(principal, name).map(event),
          usage: observations.summary(principal, name, version, String(target.digest),
            current?.version === version && observations.isRecording(principal, name, current.revision)),
          automaticTrialSupported: true,
          ...(decisions && { automatic: { ...decisions, status: trialStatus(decisions) } }),
        } }
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    return transaction(db, () => {
      const { id, action, digest, expectedRevision, trackUsage } = command.input
      const target = candidate.get(principal, name, version)
      if (!target) return { kind: 'unavailable' }
      if (target.digest !== digest) return { kind: 'conflict' }
      const committed = previous.get(principal, name, id)
      if (committed) {
        const prior = event(committed)
        return prior.automatic === undefined && prior.version === version && prior.action === action && prior.revision === expectedRevision + 1
          && observations.isRecording(principal, name, prior.revision) === (trackUsage === true)
          ? { kind: 'replayed', event: prior } : { kind: 'conflict' }
      }
      const saved = head.get(principal, name)
      if (Number(saved?.revision ?? 0) !== expectedRevision) return { kind: 'conflict' }
      const current = saved?.version == null ? null : reference(saved)
      const isActive = current?.version === version
      if (isActive !== (action === 'disable')) return { kind: 'conflict' }
      const evaluationId = action === 'enable' ? eligible(principal, name, version, digest, current) : null
      if ((action === 'enable' && evaluationId === null) || (action === 'restore' && !seen.get(principal, name, version))) {
        return { kind: 'evidence-required' }
      }
      const toVersion = action === 'disable' ? null : version
      const next = expectedRevision + 1
      const row = insert.get(principal, name, next, id, action, version, current?.version ?? null, toVersion, evaluationId, now)
      if (!row) throw new Error('Skill release was not recorded')
      if (trackUsage === true && toVersion !== null) observations.allow(principal, name, next)
      setHead.run(principal, name, next)
      return { kind: 'transitioned', event: event(row) }
    })
  }
  return Object.assign(release, { linkReview, growthReport })
}
