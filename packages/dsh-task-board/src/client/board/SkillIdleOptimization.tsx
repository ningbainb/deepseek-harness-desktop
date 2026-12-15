import { useEffect, useRef, useState } from 'react'
import { TASK_SKILL_OPTIMIZATION_PATH, type SkillOptimizationInput, type SkillOptimizationStatus } from '../../core/skill-optimization.ts'
import css from '../board.module.css'
import { t, type TaskBoardKey } from '../locales.ts'

interface OptimizationResponse {
  available: boolean
  status: SkillOptimizationStatus | null
}

type Request = ({ kind: 'arm' } & SkillOptimizationInput) | { kind: 'cancel'; id: string }

export function isPendingOptimization(status: SkillOptimizationStatus | null | undefined): boolean {
  return status?.state === 'queued' || status?.state === 'running'
}

export function useSkillIdleOptimization(name: string, version: number, canRead: boolean, reload: number) {
  const key = JSON.stringify([name, version])
  const [loaded, setLoaded] = useState<{ key: string; value: OptimizationResponse }>()
  const value = loaded?.key === key ? loaded.value : undefined
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<TaskBoardKey>()
  const write = useRef<AbortController>(undefined)

  useEffect(() => {
    if (!canRead || submitting) return
    const controller = new AbortController()
    const query = new URLSearchParams({ name, version: String(version) })
    void fetch(`${TASK_SKILL_OPTIMIZATION_PATH}?${query}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) return
        const result = await response.json() as OptimizationResponse
        if (!controller.signal.aborted) setLoaded({ key, value: result })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [name, version, key, canRead, reload, submitting])

  useEffect(() => () => {
    write.current?.abort()
    write.current = undefined
  }, [])

  async function submit(request: Request): Promise<boolean> {
    if (write.current) return false
    const controller = new AbortController()
    write.current = controller
    setSubmitting(true)
    setError(undefined)
    try {
      const response = await fetch(TASK_SKILL_OPTIMIZATION_PATH, {
        method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { code?: string } | undefined
        if (!controller.signal.aborted) {
          setError(body?.code === 'skill-optimization-conflict' ? 'skillOptimization.conflict' : 'skillOptimization.unavailable')
        }
        return false
      }
      const result = await response.json() as OptimizationResponse
      if (controller.signal.aborted) return false
      setLoaded({ key, value: result })
      return true
    } catch {
      if (!controller.signal.aborted) setError('skillOptimization.disconnected')
      return false
    } finally {
      if (write.current === controller) {
        write.current = undefined
        setSubmitting(false)
      }
    }
  }

  return { available: value?.available === true, status: value?.status, error, submitting, submit }
}

export function SkillIdleOptimizationStatus({ status, busy, onCancel }: {
  status: SkillOptimizationStatus; busy: boolean; onCancel: () => void
}) {
  return <div data-testid="skill-idle-optimization-status" className={css.reviewOpportunity}>
    <div role="status">
      <p className={css.detailText}>{t(`skillOptimization.${status.state}`)}</p>
      <p className={css.fieldHint}>{status.provider} / {status.model} · {t('skillOptimization.requestLimit', {
        calls: String(status.maxRequests),
      })}</p>
      {status.candidateVersion !== undefined && <p className={css.fieldHint}>
        {t('skillOptimization.candidate', { version: String(status.candidateVersion) })}
      </p>}
      {status.release && status.candidateVersion !== undefined && <p className={css.fieldHint}>
        {t(`skillEvaluation.automatic.${status.release}`, { version: String(status.candidateVersion) })}
      </p>}
    </div>
    {isPendingOptimization(status) && <button type="button" className={css.ghostButton} disabled={busy}
      onClick={onCancel}>{t('skillOptimization.cancel')}</button>}
  </div>
}
