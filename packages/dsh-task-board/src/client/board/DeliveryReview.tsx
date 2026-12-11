import { useEffect, useMemo, useRef, useState } from 'react'
import {
  checkLocalDelivery, deliveryChanges, DELIVERY_MAX_TOKENS, DELIVERY_PATH, DELIVERY_TERMS_LIMIT, reviewPlan, suggestCriteria, unfenceJson,
  type DeliveryCriteria, type DeliveryEvidence, type DeliveryReport,
} from '../../core/delivery.ts'
import type { RunFeedbackKey } from '../../core/run-feedback.ts'
import { TASK_SKILL_EVALUATIONS_PATH } from '../../core/skill-evaluation.ts'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import css from '../board.module.css'
import { deliveryCopy } from './delivery-copy.ts'
import styles from './DeliveryReview.module.css'

interface Preview {
  evidence: DeliveryEvidence
  providers: string[]
}

function Checks({ result, original = false }: { result: ReturnType<typeof checkLocalDelivery>; original?: boolean }) {
  const labels = deliveryCopy()
  return <div role="status" className={styles.checks} data-passed={result.passed}>
    {result.passed && t('delivery.localPass')}
    {result.missing.length > 0 && <div>{t('delivery.missing')}{' · '}{result.missing.join(' / ')}</div>}
    {result.invalidJson && <div>{original ? t('delivery.invalidJson') : labels.invalid}</div>}
    {result.needsObject && <div>{labels.object}</div>}
    {result.missingKeys.length > 0 && <div>{labels.missing}{' · '}{result.missingKeys.join(' / ')}</div>}
  </div>
}

function Changes({ original, text }: { original: string; text: string }) {
  const labels = deliveryCopy()
  const diff = useMemo(() => deliveryChanges(original, text), [original, text])
  if (!diff.changes.length) return <span className={css.scheduleMeta}>{original === text ? labels.unchanged : labels.endings}</span>
  return <>
    <strong className={css.fieldLabel}>{labels.diff} · {labels.removed} {diff.removed} · {labels.added} {diff.added}</strong>
    {diff.block && <span className={css.scheduleMeta}>{labels.block}</span>}
    <div className={styles.changes} tabIndex={0} role="region" aria-label={labels.diff}>
      {diff.changes.map(row => <div key={row.kind + row.line} className={styles.line} data-kind={row.kind}>
        <span>{row.kind === 'added' ? '+' : '-'} {row.line}</span>
        <span dir="auto">{row.text}</span>
      </div>)}
    </div>
    {diff.omitted > 0 && <span className={css.scheduleMeta}>{labels.omitted}</span>}
  </>
}

interface RevisionContext {
  original: string
  criteria: DeliveryCriteria
  fields: string
  edit: (text?: string) => void
  editing: boolean
}

function Revision({ text, origin, context }: { text: string; origin: 'local' | 'model' | 'manual'; context: RevisionContext }) {
  const { criteria, original, fields, edit, editing } = context
  const [copied, setCopied] = useState<{ text: string; ok: boolean }>()
  const labels = deliveryCopy()
  const checked = checkLocalDelivery(text, criteria, fields)
  const manual = origin === 'manual'
  return <div className={styles.revision} data-delivery-revision={origin}>
    <strong className={css.fieldLabel}>{labels[origin]}</strong>
    {manual ? <textarea className={css.input} value={text} autoFocus rows={5} maxLength={8192}
      aria-label={labels.manual} spellCheck={false} onChange={event => edit(event.target.value)} />
      : <pre className={css.promptBlock}>{text}</pre>}
    {(criteria.json || criteria.terms.trim()) && <Checks result={checked} />}
    <Changes original={original} text={text} />
    <span className={css.scheduleMeta}>{manual ? labels.manualNote : labels.temporary}</span>
    <div className={css.moveRow}>
      <button type="button" className={css.ghostButton} disabled={!text.trim()} onClick={async () => {
        try { await navigator.clipboard.writeText(text); setCopied({ text, ok: true }) }
        catch { setCopied({ text, ok: false }) }
      }}>{checked.passed ? t('delivery.copy') : labels.copyDraft}</button>
      {manual ? <button type="button" className={css.ghostButton} onClick={() => edit()}>{labels.cancel}</button>
        : !editing && <button type="button" className={css.ghostButton} onClick={() => edit(text)}>{labels.edit}</button>}
      {copied?.text === text && <span role="status" className={css.scheduleMeta}>{t(copied.ok ? 'delivery.copied' : 'delivery.copyManually')}</span>}
    </div>
  </div>
}

function ReviewResults({ report, context }: { report: DeliveryReport; context: RevisionContext }) {
  const passed = checkLocalDelivery(report.revision ?? context.original, context.criteria, context.fields).passed
  return <div className={css.detailSection} data-delivery-status={report.status}>
    <p className={css.detailText} role="status">{!passed && (report.status === 'pass' || report.status === 'revised')
      ? deliveryCopy().check : t('delivery.' + report.status as TaskBoardKey)}</p>
    {report.findings.map(item => <p className={css.detailText} key={item.role}>
      <strong>{t('delivery.' + item.role as TaskBoardKey)}</strong>
      {' · '}{t('delivery.verdict.' + item.verdict as TaskBoardKey)}{' · '}{item.note}
      <br /><q className={css.scheduleMeta}>{item.quote}</q>
    </p>)}
    {report.revision && <Revision text={report.revision} origin="model" context={context} />}
    <p className={css.scheduleMeta}>
      {t('delivery.calls', { count: String(report.calls) })}
      {report.metered > 0 && ' · ' + t('skillEvaluation.tokens', { input: String(report.input), output: String(report.output) })}
      {report.metered < report.calls && ' · ' + t('skillEvaluation.usageMissing')}
    </p>
  </div>
}

function ReviewEditor({ url, evidence, providers }: Preview & { url: string }) {
  const [criteria, setCriteria] = useState<DeliveryCriteria>(() => suggestCriteria(evidence.prompt))
  const [fields, setFields] = useState('')
  const [manual, setManual] = useState<string>()
  const [provider, setProvider] = useState('')
  const [models, setModels] = useState<string[]>()
  const [model, setModel] = useState('')
  const [repair, setRepair] = useState(false)
  const [report, setReport] = useState<DeliveryReport>()
  const [error, setError] = useState<TaskBoardKey>()
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController>()
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!provider) return
    const controller = new AbortController()
    void fetch(TASK_SKILL_EVALUATIONS_PATH + '?' + new URLSearchParams({ provider }), { signal: controller.signal, cache: 'no-store' })
      .then(async response => response.ok ? (await response.json()).models : [])
      .then(list => { if (!controller.signal.aborted) setModels(Array.isArray(list) ? list : []) })
      .catch(() => { if (!controller.signal.aborted) setModels([]) })
    return () => controller.abort()
  }, [provider])

  const plan = reviewPlan(evidence)
  const labels = deliveryCopy()
  const local = checkLocalDelivery(evidence.answer, criteria, fields)
  const clean = local.invalidJson ? unfenceJson(evidence.answer) : undefined
  const context: RevisionContext = { original: evidence.answer, fields, criteria, editing: manual !== undefined, edit: setManual }
  const cleared = () => { setReport(undefined); setError(undefined) }
  const run = async () => {
    if (pending.current || !provider || !models?.includes(model)) return
    const request = new AbortController()
    pending.current = request
    cleared()
    setBusy(true)
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ id: crypto.randomUUID(), provider, model, approved: true, repair, ...criteria,
          locale: taskBoardLanguage(), proof: evidence.proof }),
      })
      const value = await response.json()
      if (request.signal.aborted) return
      if (value.code === 'delivery-busy') setError('delivery.busy')
      else if (!response.ok || !Array.isArray(value.findings)) setError('delivery.unavailable')
      else setReport(value)
    } catch { if (!request.signal.aborted) setError('delivery.unavailable') }
    finally {
      if (pending.current === request) { pending.current = undefined; setBusy(false) }
    }
  }

  return <div className={css.delivery}>
    <p className={css.scheduleMeta}>{t('delivery.source', { count: String(evidence.tools), errors: String(evidence.errors) })}</p>
    <p className={css.fieldLabel}>{t('delivery.prompt')}</p>
    <pre className={css.promptBlock}>{evidence.prompt}</pre>
    <p className={css.fieldLabel}>{t('delivery.answer')}</p>
    <pre className={css.promptBlock}>{evidence.answer}</pre>
    <textarea className={css.input} disabled={busy} rows={2} aria-label={t('delivery.terms')}
      maxLength={DELIVERY_TERMS_LIMIT} placeholder={t('delivery.terms')} value={criteria.terms}
      onChange={event => { cleared(); setCriteria({ ...criteria, terms: event.target.value }) }} />
    <label className={css.scheduleToggle}>
      <input type="checkbox" disabled={busy} checked={criteria.json}
        onChange={event => { cleared(); setCriteria({ ...criteria, json: event.target.checked }) }} />
      {t('delivery.json')}
    </label>
    {criteria.json && <>
      <textarea className={css.input} rows={2} maxLength={DELIVERY_TERMS_LIMIT} aria-label={labels.fields}
        placeholder={labels.fields} spellCheck={false} value={fields} onChange={event => setFields(event.target.value)} />
      <p className={css.scheduleMeta}>{labels.private}</p>
    </>}
    {criteria.json || criteria.terms.trim() ? <Checks result={local} original /> : <p className={css.scheduleMeta}>{t('delivery.local')}</p>}
    {clean && <>
      <p className={css.scheduleMeta}>{t('delivery.unfenced')}</p>
      <Revision text={clean} origin="local" context={context} />
    </>}
    {providers.length > 0 ? <>
      <div className={css.workflowGrid}>
        <select className={css.input} value={provider} aria-label={t('skillEvaluation.provider')} disabled={busy}
          onChange={event => { cleared(); setProvider(event.target.value); setModel(''); setModels(undefined) }}>
          <option value="">{t('skillEvaluation.provider')}</option>
          {providers.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
        <select className={css.input} value={model} aria-label={t('skillEvaluation.model')} disabled={busy || !models?.length}
          onChange={event => { cleared(); setModel(event.target.value) }}>
          <option value="">{t(models?.length === 0 ? 'skillEvaluation.noModels' : 'skillEvaluation.model')}</option>
          {models?.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
      </div>
      <label className={css.scheduleToggle}>
        <input type="checkbox" disabled={busy} checked={repair} onChange={event => { cleared(); setRepair(event.target.checked) }} />
        {t('delivery.repair')}
      </label>
      <p className={css.scheduleMeta}>
        {plan.map(role => t('delivery.' + role as TaskBoardKey)).join(' + ')}{' · '}
        {t('delivery.consent', { count: String(plan.length + (repair ? 2 : 0)), tokens: String(DELIVERY_MAX_TOKENS) })}
      </p>
      <div className={css.moveRow}>
        <button type="button" className={css.ghostButton} disabled={!model || busy || !!report} onClick={() => { void run() }}>
          {t(busy ? 'delivery.running' : 'delivery.start')}
        </button>
        {busy && <button type="button" className={css.ghostButton}
          onClick={() => { pending.current?.abort(); setError('delivery.cancelled') }}>{t('delivery.stop')}</button>}
      </div>
    </> : <p className={css.scheduleMeta}>{t('skillEvaluation.noProviders')}</p>}
    {error && <p role="alert" className={css.executionError}>{t(error)}</p>}
    {report && <ReviewResults report={report} context={context} />}
    {manual !== undefined ? <Revision text={manual} origin="manual" context={context} /> :
      <div className={css.moveRow}>
        <button type="button" className={css.ghostButton} onClick={() => setManual(evidence.answer)}>{labels.editOriginal}</button>
      </div>}
  </div>
}

/** Never open the private session history just because a task card is visible. */
export function DeliveryReview({ taskId, executionId, sourceVersion }: RunFeedbackKey & { sourceVersion: string }) {
  const [opened, setOpened] = useState(false)
  const [preview, setPreview] = useState<Preview | null>()
  const url = DELIVERY_PATH + '?' + new URLSearchParams({ taskId, executionId, sourceVersion })
  useEffect(() => {
    if (!opened) return
    const request = new AbortController()
    void fetch(url, { signal: request.signal, cache: 'no-store' })
      .then(async response => response.ok ? response.json() : null)
      .then(value => {
        if (!request.signal.aborted) setPreview(value?.evidence && Array.isArray(value.providers) ? value : null)
      })
      .catch(() => { if (!request.signal.aborted) setPreview(null) })
    return () => request.abort()
  }, [url, opened])
  return <details className={css.workflowAccordion} data-dsh-delivery-review=""
    onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary className={css.workflowSummary}><span>{t('delivery.title')}</span></summary>
    {preview ? <ReviewEditor url={url} {...preview} /> :
      <p className={css.scheduleMeta} role="status">{t(preview === null ? 'delivery.unavailable' : 'delivery.loading')}</p>}
  </details>
}
