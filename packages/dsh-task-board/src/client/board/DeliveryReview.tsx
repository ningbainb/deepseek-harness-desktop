import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  checkLocalDelivery, deliveryChanges, DELIVERY_MAX_TOKENS, DELIVERY_PATH, DELIVERY_TERMS_LIMIT, reviewPlan, suggestCriteria, unfenceJson,
  parseDeliveryChecklist, type DeliveryChecklist, type DeliveryCriteria, type DeliveryEvidence, type DeliveryReport,
} from '../../core/delivery.ts'
import type { RunFeedbackKey } from '../../core/run-feedback.ts'
import { TASK_SKILL_EVALUATIONS_PATH } from '../../core/skill-evaluation.ts'
import { t, taskBoardLanguage, type TaskBoardKey } from '../locales.ts'
import { useTaskEdit } from './WhaleTask.tsx'
import css from '../board.module.css'
import { deliveryCopy } from './delivery-copy.ts'
import styles from './DeliveryReview.module.css'

const copy = (zh: string, en: string) => taskBoardLanguage() === 'en' ? en : zh

interface Preview {
  evidence: DeliveryEvidence
  providers: string[]
  checklist?: DeliveryChecklist
}

function Checks({ result, invalid }: { result: ReturnType<typeof checkLocalDelivery>; invalid?: string }) {
  const labels = deliveryCopy()
  return <div role="status" className={styles.checks} data-passed={result.passed}>
    {result.passed && t('delivery.localPass')}
    {result.missing.length > 0 && <div>{t('delivery.missing')}{' · '}{result.missing.join(' / ')}</div>}
    {result.invalidJson && <div>{invalid ?? labels.invalid}</div>}
    {result.needsObject && <div>{labels.object}</div>}
    {result.missingKeys.length > 0 && <div>{labels.missing}{' · '}{result.missingKeys.join(' / ')}</div>}
  </div>
}

const FILE_LIMIT = 256 * 1024
type LocalFile = { name: string; text: string; json: boolean }

/** Only this mounted picker holds the selected document. Nothing goes back to the review request. */
function FileChecks({ criteria, fields }: { criteria: DeliveryCriteria; fields: string }) {
  const labels = deliveryCopy()
  const input = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLButtonElement>(null)
  const reader = useRef<FileReader>(undefined)
  const [file, setFile] = useState<LocalFile | 'fileReading' | 'fileType' | 'fileLarge' | 'fileError' | 'fileEmpty'>()
  const cancel = () => {
    const active = reader.current
    reader.current = undefined
    if (active) { active.onloadend = null; active.abort() }
  }
  useEffect(() => cancel, [])
  const choose = (selected?: File) => {
    cancel()
    if (!selected) return setFile(undefined)
    const { name, size } = selected
    if (!/\.(?:txt|md|markdown|json|csv)$/iu.test(name)) return setFile('fileType')
    if (size > FILE_LIMIT) return setFile('fileLarge')
    if (!size) return setFile('fileEmpty')
    setFile('fileReading')
    const next = reader.current = new FileReader()
    next.onloadend = () => {
      if (reader.current !== next) return
      reader.current = undefined
      const bytes = next.result
      if (!bytes || typeof bytes === 'string' || next.error || bytes.byteLength !== size) return setFile('fileError')
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) return setFile('fileError')
        if (!text.trim()) return setFile('fileEmpty')
        setFile({ name, text, json: /\.json$/iu.test(name) })
      } catch { setFile('fileError') }
    }
    try { next.readAsArrayBuffer(selected) } catch { cancel(); setFile('fileError') }
  }
  const checks = useMemo(() => typeof file === 'object'
    ? checkLocalDelivery(file.text, { json: file.json || criteria.json, terms: criteria.terms }, criteria.json ? fields : '')
    : undefined, [file, criteria.json, criteria.terms, fields])
  return <div className={css.delivery}>
    <p className={css.scheduleMeta}>{labels.fileHelp}</p>
    <div className={css.moveRow}>
      <input ref={input} type="file" hidden accept=".txt,.md,.markdown,.json,.csv" aria-label={labels.chooseFile}
        onChange={event => {
          const selected = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          choose(selected)
        }} />
      <button ref={picker} type="button" className={css.ghostButton} onClick={() => input.current?.click()}>
        {file ? labels.changeFile : labels.chooseFile}
      </button>
      {file && <button type="button" className={css.ghostButton}
        onClick={() => { choose(); picker.current?.focus() }}>{labels.clearFile}</button>}
    </div>
    {typeof file === 'string' && <p role="status" className={file === 'fileReading' ? css.scheduleMeta : css.executionError}>{labels[file]}</p>}
    {typeof file === 'object' && checks && <>
      <bdi className={css.scheduleMeta}>{file.name}</bdi>
      {criteria.json || criteria.terms.trim() || checks.invalidJson ? <Checks result={checks} invalid={labels.fileInvalid} /> :
        <p role="status" className={css.scheduleMeta}>{file.json ? labels.fileValid : labels.fileCriteria}</p>}
    </>}
  </div>
}

function LocalFileReview({ criteria, fields }: { criteria: DeliveryCriteria; fields: string }) {
  const [opened, setOpened] = useState(false)
  return <details className={`${css.workflowAccordion} ${styles.file}`} data-dsh-delivery-file=""
    onToggle={event => { event.stopPropagation(); setOpened(event.currentTarget.open) }}>
    <summary className={css.workflowSummary}><span>{deliveryCopy().fileTitle}</span></summary>
    {opened && <FileChecks criteria={criteria} fields={fields} />}
  </details>
}

function Changes({ original, text }: { original: string; text: string }) {
  const labels = deliveryCopy()
  const diff = useMemo(() => deliveryChanges(original, text), [original, text])
  if (!diff.changes.length) return <span className={css.scheduleMeta}>{original === text ? labels.unchanged : labels.endings}</span>
  return <>
    <div className={styles.diffHeading}>
      <strong>{labels.diff}</strong>
      <span>{labels.removed} {diff.removed}</span>
      <span>{labels.added} {diff.added}</span>
    </div>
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
  const body = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState<{ text: string; ok: boolean }>()
  const labels = deliveryCopy()
  const checked = checkLocalDelivery(text, criteria, fields)
  const manual = origin === 'manual'
  async function copyRevision() {
    try { await navigator.clipboard.writeText(text); setCopied({ text, ok: true }) }
    catch {
      setCopied({ text, ok: false })
      // A clipboard rejection should leave just the requested draft selected.
      const content = body.current?.querySelector('textarea, pre')
      if (content instanceof HTMLTextAreaElement && content.value === text) content.select()
      else if (content instanceof HTMLPreElement && content.textContent === text) {
        content.focus()
        content.ownerDocument.getSelection()?.selectAllChildren(content)
      }
    }
  }
  return <div ref={body} className={styles.revision} data-delivery-revision={origin}>
    <strong className={styles.heading}>{labels[origin]}</strong>
    {manual ? <textarea className={css.input} value={text} autoFocus rows={5} maxLength={8192}
      aria-label={labels.manual} spellCheck={false} onChange={event => edit(event.target.value)} />
      : <pre className={css.promptBlock} tabIndex={0} aria-label={labels[origin]}>{text}</pre>}
    {(criteria.json || criteria.terms.trim()) && <Checks result={checked} />}
    <Changes original={original} text={text} />
    <span className={css.scheduleMeta}>{manual ? labels.manualNote : labels.temporary}</span>
    <div className={styles.actions}>
      <button type="button" className={checked.passed && (manual || !editing) ? css.primaryButton : css.ghostButton}
        disabled={!text.trim()} onClick={() => void copyRevision()}>{checked.passed ? t('delivery.copy') : labels.copyDraft}</button>
      {manual ? <button type="button" className={css.linkButton} onClick={() => edit()}>{labels.cancel}</button>
        : !editing && <button type="button" className={css.ghostButton} onClick={() => edit(text)}>{labels.edit}</button>}
      {copied?.text === text && <span role="status" className={css.scheduleMeta}>{t(copied.ok ? 'delivery.copied' : 'delivery.copyManually')}</span>}
    </div>
  </div>
}

function ReviewResults({ report, context }: { report: DeliveryReport; context: RevisionContext }) {
  const passed = checkLocalDelivery(report.revision ?? context.original, context.criteria, context.fields).passed
  return <div className={styles.results} data-delivery-status={report.status}>
    <p className={styles.verdict} data-passed={passed && (report.status === 'pass' || report.status === 'revised')} role="status">{!passed && (report.status === 'pass' || report.status === 'revised')
      ? deliveryCopy().check : t('delivery.' + report.status as TaskBoardKey)}</p>
    {report.findings.map(item => <div className={styles.finding} key={item.role}>
      <div className={styles.findingHeader}>
        <strong>{t('delivery.' + item.role as TaskBoardKey)}</strong>
        <span data-verdict={item.verdict}>{t('delivery.verdict.' + item.verdict as TaskBoardKey)}</span>
      </div>
      <p className={css.detailText} dir="auto">{item.note}</p>
      <q className={css.scheduleMeta} dir="auto">{item.quote}</q>
    </div>)}
    {report.revision && <Revision text={report.revision} origin="model" context={context} />}
    <p className={css.scheduleMeta}>
      {t('delivery.calls', { count: String(report.calls) })}
      {report.metered > 0 && ' · ' + t('skillEvaluation.tokens', { input: String(report.input), output: String(report.output) })}
      {report.metered < report.calls && ' · ' + t('skillEvaluation.usageMissing')}
    </p>
  </div>
}

function ReviewEditor({ url, evidence, providers, checklist, visible, onSaved }: Preview & {
  url: string; visible: boolean; onSaved: (next: DeliveryChecklist) => void
}) {
  const consentId = useId()
  const saved = parseDeliveryChecklist(checklist)
  const [forgotten, setForgotten] = useState(false)
  const [draft, setDraft] = useState<{ base?: number; rules: NonNullable<DeliveryChecklist['rules']> }>()
  const criteria = draft?.rules ?? saved?.rules ?? suggestCriteria(evidence.prompt)
  const fields = draft?.rules.fields ?? saved?.rules?.fields ?? ''
  const conflict = !!draft && draft.base !== saved?.revision
  const [manual, setManual] = useState<string>()
  const [provider, setProvider] = useState('')
  const [models, setModels] = useState<string[] | null>()
  const [modelAttempt, setModelAttempt] = useState(0)
  const [model, setModel] = useState('')
  const [repair, setRepair] = useState(false)
  const [reviewed, setReviewed] = useState<DeliveryCriteria & { result: DeliveryReport }>()
  // Persisting local checks does not change what the model reviewed. A response
  // that arrives after another window changed the criteria cannot apply to them.
  const report = reviewed?.terms === criteria.terms && reviewed.json === criteria.json ? reviewed.result : undefined
  const [error, setError] = useState<TaskBoardKey>()
  const [operation, setOperation] = useState<'review' | 'save'>()
  const busy = operation !== undefined
  const providerReady = !!provider && providers.includes(provider)
  const pending = useRef<AbortController>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!visible && forgotten) { setDraft(undefined); setForgotten(false) }
  }, [visible, forgotten])
  useEffect(() => {
    if (!providerReady) return
    const controller = new AbortController()
    void fetch(TASK_SKILL_EVALUATIONS_PATH + '?' + new URLSearchParams({ provider }), { signal: controller.signal, cache: 'no-store' })
      .then(async response => response.ok ? (await response.json()).models : null)
      .then(list => {
        if (!controller.signal.aborted) setModels(Array.isArray(list)
          ? list.filter(item => typeof item === 'string' && item.trim()) : null)
      })
      .catch(() => { if (!controller.signal.aborted) setModels(null) })
    return () => controller.abort()
  }, [provider, providerReady, modelAttempt])

  const plan = reviewPlan(evidence)
  const labels = deliveryCopy()
  const retryable = report?.status === 'incomplete' || report?.status === 'budget'
  const canReview = providerReady && !!model && !!models?.includes(model) && !busy && (!report || retryable)
  const checkError = error === 'delivery.checksError' || error === 'delivery.checksConflict'
  const missing = retryable ? plan.filter(role => !report.findings.some(item => item.role === role)) : []
  const local = checkLocalDelivery(evidence.answer, criteria, fields)
  const clean = local.invalidJson ? unfenceJson(evidence.answer) : undefined
  const context: RevisionContext = { original: evidence.answer, fields, criteria, editing: manual !== undefined, edit: setManual }
  const cleared = () => { setReviewed(undefined); setError(undefined) }
  const edit = (change: Partial<NonNullable<DeliveryChecklist['rules']>>) => {
    setForgotten(false)
    setDraft({ base: draft ? draft.base : saved?.revision, rules: { ...criteria, fields, ...change } })
  }
  const rules = { ...criteria, fields: criteria.json ? fields : '' }
  const unchanged = saved?.rules?.terms === rules.terms && saved.rules.json === rules.json && saved.rules.fields === rules.fields
  useTaskEdit(busy || manual !== undefined || (!!draft && !unchanged))
  const remember = async (forget: boolean) => {
    if (!saved || conflict || pending.current) return
    const request = pending.current = new AbortController()
    setOperation('save')
    setError(undefined)
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ proof: evidence.proof, checklist: { revision: saved.revision, rules: forget ? null : rules } }),
      })
      const next = response.ok && parseDeliveryChecklist((await response.json()).checklist)
      if (request.signal.aborted) return
      if (next && next.revision === saved.revision + 1) {
        onSaved(next)
        setDraft(forget ? { base: next.revision, rules: { ...criteria, fields } } : undefined)
        setForgotten(forget && !draft)
      }
      else setError(response.status === 409 ? 'delivery.checksConflict' : 'delivery.checksError')
    } catch { if (!request.signal.aborted) setError('delivery.checksError') }
    finally { if (pending.current === request) { pending.current = undefined; setOperation(undefined) } }
  }
  const run = async () => {
    if (pending.current || !canReview) return
    const request = new AbortController()
    pending.current = request
    // Keep a partial report available until its explicitly authorized retry succeeds.
    setError(undefined)
    setOperation('review')
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: request.signal,
        body: JSON.stringify({ id: crypto.randomUUID(), provider, model, approved: true, repair, terms: criteria.terms, json: criteria.json,
          locale: taskBoardLanguage(), proof: evidence.proof }),
      })
      const value = await response.json()
      if (request.signal.aborted) return
      if (value.code === 'delivery-busy') setError('delivery.busy')
      else if (!response.ok || !Array.isArray(value.findings)) setError('delivery.unavailable')
      else setReviewed({ terms: criteria.terms, json: criteria.json, result: value })
    } catch { if (!request.signal.aborted) setError('delivery.unavailable') }
    finally {
      if (pending.current === request) { pending.current = undefined; setOperation(undefined) }
    }
  }

  if (!visible) return null
  return <div className={`${css.delivery} ${styles.editor}`}>
    <div className={styles.source}>
      <p className={css.scheduleMeta}>{t('delivery.source', { count: String(evidence.tools), errors: String(evidence.errors) })}</p>
      <p className={css.fieldLabel}>{t('delivery.prompt')}</p>
      <pre className={css.promptBlock} tabIndex={0} aria-label={t('delivery.prompt')}>{evidence.prompt}</pre>
      <p className={css.fieldLabel}>{t('delivery.answer')}</p>
      <pre className={css.promptBlock} tabIndex={0} aria-label={t('delivery.answer')}>{evidence.answer}</pre>
    </div>
    <div className={styles.group}>
      <h5 className={styles.heading}>{copy('本机核对', 'Local checks')}</h5>
      <label className={styles.rule}>
        <span className={css.fieldLabel}>{t('delivery.terms')}</span>
        <textarea className={css.input} disabled={busy} rows={2} aria-label={t('delivery.terms')}
          maxLength={DELIVERY_TERMS_LIMIT} value={criteria.terms}
          onChange={event => { cleared(); edit({ terms: event.target.value }) }} />
      </label>
      <label className={css.scheduleToggle}>
        <input type="checkbox" disabled={busy} checked={criteria.json}
          onChange={event => { cleared(); edit({ json: event.target.checked }) }} />
        {t('delivery.json')}
      </label>
      {criteria.json && <>
        <label className={styles.rule}>
          <span className={css.fieldLabel}>{labels.fields}</span>
          <textarea className={css.input} rows={2} disabled={busy} maxLength={DELIVERY_TERMS_LIMIT} aria-label={labels.fields}
            spellCheck={false} value={fields} onChange={event => edit({ fields: event.target.value })} />
        </label>
        <p className={css.scheduleMeta}>{labels.private}</p>
      </>}
      {criteria.json || criteria.terms.trim() ? <Checks result={local} invalid={t('delivery.invalidJson')} /> : <p className={css.scheduleMeta}>{t('delivery.local')}</p>}
      {conflict ? <div className={styles.actions}>
        <span role="alert" className={css.executionError}>{labels.conflict}</span>
        <button type="button" className={css.ghostButton} disabled={busy}
          onClick={() => { setDraft(undefined); cleared() }}>{labels.discard}</button>
      </div> : saved && (saved.rules || rules.json || rules.terms.trim()) && <div className={styles.actions} data-dsh-delivery-checklist="">
        <button type="button" className={css.ghostButton} disabled={busy || unchanged || (!rules.json && !rules.terms.trim())}
          onClick={() => void remember(false)}>{unchanged ? labels.remembered : saved.rules ? labels.update : labels.remember}</button>
        {saved.rules && <button type="button" className={css.linkButton} disabled={busy}
          onClick={() => void remember(true)}>{labels.forget}</button>}
        <span className={css.scheduleMeta} role="status">{operation === 'save' ? copy('正在保存…', 'Saving…') : forgotten ? labels.forgotten : labels.reuse}</span>
      </div>}
      {error && checkError && <p role="alert" className={css.executionError}>{t(error)}</p>}
      {clean && <>
        <p className={css.scheduleMeta}>{t('delivery.unfenced')}</p>
        <Revision text={clean} origin="local" context={context} />
      </>}
      <LocalFileReview criteria={criteria} fields={fields} />
    </div>
    <div className={styles.group}>
      <h5 className={styles.heading}>{copy('模型复核（可选）', 'Model review (optional)')}</h5>
      {providers.length > 0 ? <>
        <div className={styles.selectors}>
          <select className={css.input} value={provider} aria-label={t('skillEvaluation.provider')} disabled={busy}
            onChange={event => { cleared(); setProvider(event.target.value); setModel(''); setModels(undefined) }}>
            <option value="">{t('skillEvaluation.provider')}</option>
            {providers.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
          <select className={css.input} value={providerReady ? model : ''} aria-label={t('skillEvaluation.model')} disabled={busy || !providerReady || !models?.length}
            onChange={event => { cleared(); setModel(event.target.value) }}>
            <option value="">{providerReady && models === undefined ? copy('正在读取模型…', 'Loading models…')
              : t(models?.length === 0 ? 'skillEvaluation.noModels' : 'skillEvaluation.model')}</option>
            {models?.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        {providerReady && models !== undefined && !models?.length && <div className={styles.actions}>
          {models === null && <span role="alert" className={css.executionError}>{copy('暂时无法读取模型列表。', 'Could not load models.')}</span>}
          <button type="button" className={css.linkButton} disabled={busy}
            onClick={() => { setModels(undefined); setModel(''); setModelAttempt(value => value + 1) }}>
            {copy('重新读取模型', 'Reload models')}
          </button>
        </div>}
        <label className={css.scheduleToggle}>
          <input type="checkbox" disabled={busy} checked={repair} onChange={event => { cleared(); setRepair(event.target.checked) }} />
          {t('delivery.repair')}
        </label>
        <p className={css.scheduleMeta} id={consentId}>
          {plan.map(role => t('delivery.' + role as TaskBoardKey)).join(' + ')}{' · '}
          {t('delivery.consent', { count: String(plan.length + (repair ? 2 : 0)), tokens: String(DELIVERY_MAX_TOKENS) })}
        </p>
        <div className={styles.actions}>
          <button type="button" data-dsh-delivery-authorize="" aria-describedby={consentId}
            className={canReview ? css.primaryButton : css.ghostButton} disabled={!canReview} onClick={() => { void run() }}>
            {operation === 'review' ? t('delivery.running') : retryable
              ? copy('重新授权完整复核', 'Authorize a new review')
              : t('delivery.start')}
          </button>
          {operation === 'review' && <button type="button" className={css.ghostButton}
            onClick={() => { pending.current?.abort(); setError('delivery.cancelled') }}>{t('delivery.stop')}</button>}
        </div>
      </> : <p className={css.scheduleMeta}>{t('skillEvaluation.noProviders')}</p>}
      {error && !checkError && <p role="alert" className={css.executionError}>{t(error)}</p>}
      {report && retryable && (operation === 'review' || error && !checkError) && <strong className={css.fieldLabel}>
        {copy('上次复核结果', 'Previous review')}
      </strong>}
      {report && <ReviewResults report={report} context={context} />}
      {missing.length > 0 && <p className={css.scheduleMeta}>
        {copy('未取得结论的角色', 'Missing reviews')} · {missing.map(role => t('delivery.' + role as TaskBoardKey)).join(' / ')}
      </p>}
    </div>
    {manual !== undefined ? <Revision text={manual} origin="manual" context={context} /> :
      <div className={css.moveRow}>
        <button type="button" className={css.ghostButton} onClick={() => setManual(evidence.answer)}>{labels.editOriginal}</button>
      </div>}
  </div>
}

/** This capability never fetches the original conversation or the saved text. */
export function ForgetDeliveryChecks({ taskId }: { taskId: string }) {
  const url = DELIVERY_PATH + '?' + new URLSearchParams({ taskId, forget: '1' })
  const [token, setToken] = useState<string>()
  const [status, setStatus] = useState<'busy' | 'checksRemoved' | 'removeFailed'>()
  const request = useRef<AbortController>(undefined)
  const labels = deliveryCopy()
  useEffect(() => {
    setToken(undefined)
    setStatus(undefined)
    const controller = request.current = new AbortController()
    void fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).forget : undefined)
      .then(value => {
        if (!controller.signal.aborted && typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)) setToken(value)
      })
      .catch(() => { /* Older hosts and unavailable workspaces have no removal action. */ })
    return () => controller.abort()
  }, [url])
  const forget = async () => {
    const signal = request.current?.signal
    if (!token || status || !signal || signal.aborted) return
    setStatus('busy')
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ forget: token }),
      })
      const removed = response.ok && (await response.json()).forgotten === true
      if (!signal.aborted) setStatus(removed ? 'checksRemoved' : 'removeFailed')
    } catch { if (!signal.aborted) setStatus('removeFailed') }
  }
  if (!token) return null
  if (status && status !== 'busy') return <p className={css.scheduleMeta} role="status">{labels[status]}</p>
  return <button type="button" className={css.ghostButton} disabled={!!status} onClick={() => void forget()}>{labels.forget}</button>
}

/** Never open the private session history just because a task card is visible. */
export function DeliveryReview({ taskId, executionId, sourceVersion }: RunFeedbackKey & { sourceVersion: string }) {
  const url = DELIVERY_PATH + '?' + new URLSearchParams({ taskId, executionId, sourceVersion })
  return <DeliveryPanel key={url} url={url} taskId={taskId} />
}

function DeliveryPanel({ url, taskId }: { url: string; taskId: string }) {
  const [opened, setOpened] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const [status, setStatus] = useState<'loading' | 'unavailable' | 'ready'>('loading')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!opened) return
    const request = new AbortController()
    void fetch(url, { signal: request.signal, cache: 'no-store' })
      .then(async response => response.ok ? response.json() : null)
      .then(value => {
        if (request.signal.aborted) return
        if (!value?.evidence || !Array.isArray(value.providers)) return setStatus('unavailable')
        setPreview(previous => previous && previous.evidence.proof === value.evidence.proof
          && (previous.checklist?.revision ?? 0) > value.checklist?.revision ? previous : value)
        setStatus('ready')
      })
      .catch(() => { if (!request.signal.aborted) setStatus('unavailable') })
    return () => request.abort()
  }, [url, opened, retry])
  return <details className={`${css.workflowAccordion} ${styles.panel}`} data-dsh-delivery-review=""
    onToggle={event => {
      const open = event.currentTarget.open
      if (!open) setStatus('loading')
      setOpened(open)
    }}>
    <summary className={css.workflowSummary}><span>{t('delivery.title')}</span></summary>
    {preview && <ReviewEditor key={preview.evidence.proof} url={url} {...preview} visible={opened && status === 'ready'}
      onSaved={next => setPreview(current => current && current.evidence.proof === preview.evidence.proof
        && next.revision > (current.checklist?.revision ?? -1) ? { ...current, checklist: next } : current)} />}
    {status !== 'ready' && <p className={css.scheduleMeta} role="status">{t(status === 'unavailable' ? 'delivery.unavailable' : 'delivery.loading')}</p>}
    {status === 'unavailable' && <button type="button" className={css.ghostButton}
      onClick={() => { setStatus('loading'); setRetry(value => value + 1) }}>
      {copy('重新读取本机答复', 'Reload local reply')}
    </button>}
    {status === 'unavailable' && <ForgetDeliveryChecks taskId={taskId} />}
  </details>
}
