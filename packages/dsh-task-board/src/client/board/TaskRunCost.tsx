import { useEffect, useState } from 'react'
import type { DelegatedCostEstimate } from '../../core/delegated-cost.ts'
import type { RunFeedbackChange, RunFeedbackKey } from '../../core/run-feedback.ts'
import { parseTaskRunModelCost, TASK_RUN_COST_PATH, type TaskRunModelCost } from '../../core/task-run-cost.ts'
import { t } from '../locales.ts'
import css from '../board.module.css'

type TaskRunCostProps = RunFeedbackKey & Pick<RunFeedbackChange, 'sourceVersion' | 'revision'>

function counts(label: string, summary: DelegatedCostEstimate) {
  return <p className={css.detailText}>
    {label} {summary.requestCount} · {t('detail.cost.priced')} {summary.pricedRequests} · {t('detail.cost.unknown')} {summary.unknownRequests}
  </p>
}

export function TaskRunCost({ taskId, executionId, sourceVersion, revision }: TaskRunCostProps) {
  const [cost, setCost] = useState<TaskRunModelCost | null>()
  const url = TASK_RUN_COST_PATH + '?' + new URLSearchParams({ taskId, executionId, sourceVersion, revision: String(revision) })
  useEffect(() => {
    const request = new AbortController()
    void fetch(url, { signal: request.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) return
      const value: unknown = await response.json()
      if (!request.signal.aborted) setCost(value === null ? null : parseTaskRunModelCost(value))
    }).catch(() => {})
    return () => request.abort()
  }, [url])
  if (cost === undefined) return null
  return <section className={css.runCostCard} aria-label={t('detail.cost.title')} data-testid="task-run-cost">
    <h5>{t('detail.cost.title')}</h5>
    {cost === null ? <p className={css.detailText}>{t('detail.cost.unavailable')}</p> : <>
      {cost.estimates.length > 0 && <div className={css.runCostAmounts}>
        {cost.estimates.map(({ currency, amount }) =>
          <p className={css.runCostValue} key={currency}>{currency} {amount}</p>)}
      </div>}
      {counts(t('detail.cost.controller'), cost.controller)}
      {cost.delegated === undefined ? null : counts(t('detail.cost.delegated'), cost.delegated)}
    </>}
  </section>
}
