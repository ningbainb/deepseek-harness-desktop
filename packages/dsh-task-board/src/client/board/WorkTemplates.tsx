import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NewTaskInput, TaskRecord } from '../../core/tasks.ts'
import { parseCron } from '../../core/schedule.ts'
import { portableDraft, readPortableDraft } from '../../core/work-context.ts'
import { t, taskBoardLanguage } from '../locales.ts'
import css from '../board.module.css'
import { workEn, workZh } from './work-copy.ts'
import styles from './WorkTemplates.module.css'

const zh = {
  create: '新建模板', preview: '生成预览', reading: '正在本机读取模板…', retained: '当前内容已保留。', resume: '返回当前内容',
  replace: '替换当前内容', replacing: '当前内容会被替换。请确认已保留需要的修改。', clearConfirm: '确认清空',
  journal: '执行指令可能含有项目交接记录。', private: '标题或指令可能含有凭据或本机路径。',
  beforeSharing: '请先编辑并移除私人信息，或确认保留。', approved: '我已核对，允许复制或保存以上内容',
  load: '导入模板文件', download: '保存模板文件', raw: '编辑 JSON', hide: '收起 JSON',
  paste: '也可以在这里粘贴 JSON 模板', clear: '清空', edit: '编辑内容', apply: '更新模板', cancel: '取消',
  title: '任务标题', prompt: '执行指令', empty: '未填写指令，执行时将使用任务标题。', time: '保留时间建议',
  titleRequired: '请填写任务标题。', keys: 'Ctrl+Enter 更新预览，Esc 取消',
  scope: '仅分享标题、指令和可选的时间建议。工作区、权限、历史和触发器不会随模板导出。',
  caution: '分享前请移除密钥、私人路径和敏感信息。使用他人的模板前请核对指令。预览不会执行任务或启用定时。',
  readFailed: '无法读取文件。请选择 100 KB 以内的 UTF-8 JSON 模板。',
  saveFailed: '无法下载，请复制模板并另存为 JSON 文件。',
  requested: '已请求保存。若未出现保存提示，请检查下载列表或复制模板。',
}
const en: Record<keyof typeof zh, string> = {
  create: 'New template', preview: 'Preview template', reading: 'Reading the local template…', retained: 'Your current content is intact.', resume: 'Back to current content',
  replace: 'Replace current content', replacing: 'This will replace the current content. Keep a copy of any edits you need.', clearConfirm: 'Confirm clear',
  journal: 'The instructions may include project handoff notes.', private: 'The title or instructions may include credentials or a local path.',
  beforeSharing: 'Edit out private details or confirm that you want to keep them.', approved: 'I checked this content and agree to copy or save it',
  load: 'Import template file', download: 'Save template file', raw: 'Edit JSON', hide: 'Hide JSON',
  paste: 'Or paste a JSON template here', clear: 'Clear', edit: 'Edit content', apply: 'Update template', cancel: 'Cancel',
  title: 'Task title', prompt: 'Instructions', empty: 'No instructions. The task title will be used when you run it.', time: 'Keep time suggestion',
  titleRequired: 'Enter a task title.', keys: 'Ctrl+Enter to preview, Esc to cancel',
  scope: 'Shares only the title, instructions and optional time suggestion. Workspaces, permissions, history and triggers stay private.',
  caution: 'Remove secrets, private paths and sensitive details before sharing. Check imported instructions before use. Previewing never runs or schedules a task.',
  readFailed: 'Choose a readable UTF-8 JSON template of up to 100 KB.',
  saveFailed: 'Download unavailable. Copy the template and save it as a JSON file.',
  requested: 'Save requested. If no prompt appears, check downloads or copy the template.',
}

type Template = NonNullable<ReturnType<typeof readPortableDraft>>
export type TemplateDrafts = Map<string, { taskId: string; value: string; editor?: Template; showJson: boolean }>

function timeSuggestion(cron: string) {
  const parsed = parseCron(cron)
  if (!parsed || !parsed.dayWildcard || parsed.months.size !== 12 || parsed.hours.size !== 1 || parsed.minutes.size !== 1) return cron
  const time = [[...parsed.hours][0], [...parsed.minutes][0]].map(n => String(n).padStart(2, '0')).join(':')
  const days = [...parsed.weekdays].sort().join('')
  if (days === '0123456') return t('work.daily') + ' ' + time + ' · ' + cron
  if (days === '12345') return t('work.weekdays') + ' ' + time + ' · ' + cron
  if (days.length !== 1) return cron
  const day = new Intl.DateTimeFormat(taskBoardLanguage(), { weekday: 'long' }).format(new Date(2024, 0, 7 + Number(days)))
  return t('work.weekly', { day }) + ' ' + time + ' · ' + cron
}

// This is a local review cue only. Never infer permissions, strip text, or
// copy a matched value into an alert, log or another template field.
function needsPrivateReview({ title, prompt }: Template) {
  const text = title + '\n' + prompt
  return /(?:\b(?:api[_ -]?key|access[_ -]?token|password|secret|token)|密码|密钥|令牌)["']?\s*[:=：]\s*\S|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer\s+|sk-|ghp_|github_pat_)[\w.-]{10,}/iu.test(text)
    || /[a-z]:[\\/](?![\\/])|(?:^|\s|["'=(])(?:~|\/Users|\/home)[\\/]|https?:\/\/[^\s/:@]+:[^\s/@]+@/iu.test(text)
}

// Share only the fields that were actually visible in the validated preview.
function serialize({ title, prompt, cron }: Template) {
  return JSON.stringify({ format: 'ningbainb/workflow@1', title, prompt, cron }, null, 2)
}

function download(template: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([template], { type: 'application/json;charset=utf-8' }))
  try {
    link.href = url
    link.download = 'workflow-template.json'
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

export function Templates({ task, draft, drafts, identity }: {
  task?: TaskRecord; draft: (input: NewTaskInput) => void; drafts?: TemplateDrafts; identity?: string
}) {
  const labels = taskBoardLanguage() === 'en' ? en : zh
  const filePicker = useRef<HTMLInputElement>(null)
  const titleField = useRef<HTMLInputElement>(null)
  const rawField = useRef<HTMLTextAreaElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const resumeButton = useRef<HTMLButtonElement>(null)
  const rawId = useId()
  const warningId = useId()
  const focusNext = useRef<'title' | 'edit' | 'raw' | 'copy' | 'resume' | null>(null)
  const generation = useRef(0)
  const retained = identity && drafts ? drafts.get(identity) : undefined
  const [value, setValue] = useState(retained?.value ?? '')
  const [editor, setEditor] = useState<Template | undefined>(retained?.editor)
  const [showJson, setShowJson] = useState(retained?.showJson ?? false)
  const [incoming, setIncoming] = useState<'reading' | 'rejected' | { text: string }>()
  const [reviewed, setReviewed] = useState(false)
  const [notice, setNotice] = useState<'copied' | 'requested'>()
  const [error, setError] = useState<'invalid' | 'titleRequired' | 'readFailed' | 'saveFailed' | 'manual'>()
  const input = useMemo(() => readPortableDraft(value), [value])
  const journal = input && ((task?.hasJournalContext && input.prompt === task.prompt.trim())
    || input.prompt.includes(workZh['work.context']) || input.prompt.includes(workEn['work.context']))
  const sensitive = input && needsPrivateReview(input)
  const needsReview = !!(journal || sensitive)
  // Only user actions move focus. Reopening a workspace with a saved draft
  // must leave the user's keyboard focus where they put it.
  useLayoutEffect(() => {
    const next = focusNext.current
    if (!next) return
    focusNext.current = null
    const target = next === 'title' ? titleField.current : next === 'edit' ? editButton.current
      : next === 'resume' ? resumeButton.current : rawField.current
    target?.focus()
    if (next === 'copy') rawField.current?.select()
  })
  useEffect(() => () => { generation.current++ }, [])
  // Preserve text across workspace switches in this board only. Import
  // requests, clipboard consent and download state never follow a draft.
  useEffect(() => {
    if (!identity || !drafts || !task) return
    if (value || editor) drafts.set(identity, { taskId: task.id, value, editor, showJson })
    else drafts.delete(identity)
  }, [identity, drafts, task?.id, value, editor, showJson])

  const resetMessages = () => {
    setNotice(undefined)
    setError(undefined)
    return ++generation.current
  }
  const replace = (text: string, raw = false) => {
    resetMessages()
    setIncoming(undefined)
    setReviewed(false)
    setValue(text)
    setShowJson(raw)
    setEditor(undefined)
    if (!raw && text && !readPortableDraft(text)) setError('invalid')
  }
  const startEdit = (content: Template) => {
    resetMessages()
    focusNext.current = 'title'
    setEditor(content)
  }
  const applyEdit = () => {
    if (!editor) return
    if (!editor.title.trim()) {
      titleField.current?.focus()
      setError('titleRequired')
      return
    }
    const text = serialize(editor)
    if (!readPortableDraft(text)) { setError('invalid'); return }
    focusNext.current = 'edit'
    replace(text)
  }
  const cancel = () => {
    focusNext.current = value && !input ? 'raw' : 'edit'
    resetMessages()
    setIncoming(undefined)
    setEditor(undefined)
  }
  const propose = (text: string) => {
    if (!value.trim() || text === value) { focusNext.current = 'edit'; replace(text); return }
    resetMessages()
    setReviewed(false)
    focusNext.current = 'resume'
    setIncoming({ text })
  }
  const load = async (file: File) => {
    // Keep the current edit in memory and suspend its actions until the
    // incoming file is validated and the user chooses which one to keep.
    const ticket = resetMessages()
    setReviewed(false)
    setIncoming('reading')
    const reject = (reason: 'readFailed' | 'invalid') => {
      if (ticket !== generation.current) return
      focusNext.current = value.trim() ? 'resume' : 'raw'
      setIncoming(value.trim() ? 'rejected' : undefined)
      setError(reason)
    }
    try {
      if (file.size > 100 * 1024) return reject('readFailed')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (ticket !== generation.current) return
      if (!readPortableDraft(text)) return reject('invalid')
      propose(text)
    } catch { reject('readFailed') }
  }
  const share = async (template: Template, save: boolean) => {
    if (incoming || (needsReview && !reviewed)) return
    const ticket = resetMessages()
    const text = serialize(template)
    if (!readPortableDraft(text)) { setError('invalid'); return }
    try {
      if (save) download(text)
      else await navigator.clipboard.writeText(text)
      if (ticket === generation.current) setNotice(save ? 'requested' : 'copied')
    } catch {
      if (ticket !== generation.current) return
      if (!save) { focusNext.current = 'copy'; replace(text, true) }
      setError(save ? 'saveFailed' : 'manual')
    }
  }

  return <details className={styles.templates} data-dsh-work-templates="">
    <summary>{t('work.share')}</summary>
    <div className={styles.body} onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return
      if (event.key === 'Escape' && (editor || incoming)) {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && editor) {
        event.preventDefault()
        event.stopPropagation()
        applyEdit()
      }
    }}>
      <p>{labels.scope}</p>
      {incoming ? <div className={styles.row}>
        {typeof incoming === 'object' ? <>
          <span>{labels.replacing}</span>
          {incoming.text && <strong dir="auto">{readPortableDraft(incoming.text)?.title}</strong>}
          <button type="button" className={css.ghostButton} onClick={() => { focusNext.current = 'edit'; replace(incoming.text) }}>
            {incoming.text ? labels.replace : labels.clearConfirm}
          </button>
        </> : <span role="status">{incoming === 'reading' ? labels.reading : labels.retained}</span>}
        <button ref={resumeButton} type="button" className={css.ghostButton} onClick={cancel}>
          {incoming === 'rejected' ? labels.resume : labels.cancel}
        </button>
      </div> : editor ? <>
        <label>{labels.title}<input ref={titleField} dir="auto" value={editor.title} maxLength={240}
          aria-invalid={error === 'titleRequired' || undefined} aria-describedby={error === 'titleRequired' ? warningId : undefined}
          onChange={event => { resetMessages(); setEditor({ ...editor, title: event.target.value }) }} /></label>
        <label>{labels.prompt}<textarea dir="auto" rows={4} value={editor.prompt} maxLength={16000} spellCheck={false}
          onChange={event => { resetMessages(); setEditor({ ...editor, prompt: event.target.value }) }} /></label>
        {input?.cron && <label className={styles.time}><input type="checkbox" checked={!!editor.cron}
          onChange={event => setEditor({ ...editor, cron: event.target.checked ? input.cron : undefined })} />
          {labels.time} · {timeSuggestion(input.cron)}</label>}
        <div className={styles.row}>
          <button type="button" className={css.primaryButton} aria-keyshortcuts="Control+Enter Meta+Enter" onClick={applyEdit}>
            {value ? labels.apply : labels.preview}
          </button>
          <button type="button" className={css.ghostButton} onClick={cancel}>{labels.cancel}</button>
          <span>{/Mac/.test(navigator.platform) ? labels.keys.replace('Ctrl', 'Command') : labels.keys}</span>
        </div>
      </> : <>
        <div className={styles.row}>
          {task && <button type="button" className={css.ghostButton} onClick={() => propose(portableDraft(task))}>{t('work.export')}</button>}
          {!value && <button type="button" ref={editButton} className={css.ghostButton}
            onClick={() => startEdit({ title: '', prompt: '' })}>{labels.create}</button>}
          <input type="file" accept=".json,application/json" hidden ref={filePicker} aria-label={labels.load}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void load(file)
            }} />
          <button type="button" className={css.ghostButton} onClick={() => filePicker.current?.click()}>{labels.load}</button>
          {input && <button type="button" className={css.ghostButton} aria-expanded={showJson} aria-controls={rawId}
            onClick={() => { if (!showJson) focusNext.current = 'raw'; setShowJson(!showJson) }}>{showJson ? labels.hide : labels.raw}</button>}
          {value && <button type="button" className={css.ghostButton} onClick={() => propose('')}>{labels.clear}</button>}
        </div>
        <textarea id={rawId} ref={rawField} value={value} hidden={!!input && !showJson} rows={3} maxLength={32768} spellCheck={false}
          aria-invalid={!input && error === 'invalid' || undefined} aria-describedby={error === 'invalid' || error === 'manual' ? warningId : undefined}
          aria-label={t('work.share')} placeholder={labels.paste} onChange={event => replace(event.target.value, true)} />
        {input && <div className={styles.preview}>
          <div className={styles.row}>
            <strong dir="auto">{input.title}</strong>
            {input.cron && <span>{t('work.cron', { cron: timeSuggestion(input.cron) })}</span>}
            <button type="button" ref={editButton} className={css.ghostButton} onClick={() => startEdit(input)}>{labels.edit}</button>
          </div>
          <pre dir="auto" tabIndex={0}>{input.prompt || labels.empty}</pre>
        </div>}
        <p>{labels.caution}</p>
        {needsReview && <div className={styles.review}>
          <p role="status">{journal && labels.journal} {sensitive && labels.private} {labels.beforeSharing}</p>
          <label className={styles.time}>
            <input type="checkbox" checked={reviewed} onChange={event => { resetMessages(); setReviewed(event.target.checked) }} />
            {labels.approved}
          </label>
        </div>}
        <div className={styles.row}>
          <button type="button" disabled={!value.trim()} className={css.primaryButton} onClick={() => {
            if (!input) { rawField.current?.focus(); setError('invalid'); return }
            draft({ title: input.title, prompt: input.prompt,
              description: input.cron ? t('work.cron', { cron: timeSuggestion(input.cron) }) : '',
              ...(input.cron ? { suggestedCron: input.cron } : {}),
              ...(journal ? { hasJournalContext: true as const } : {}) })
          }}>{t('work.import')}</button>
          {input && <>
            <button type="button" disabled={needsReview && !reviewed} className={css.ghostButton} onClick={() => void share(input, true)}>{labels.download}</button>
            <button type="button" disabled={needsReview && !reviewed} className={css.ghostButton} onClick={() => void share(input, false)}>{t('work.copy')}</button>
          </>}
          {notice && <span role="status">{notice === 'copied' ? t('work.copied') : labels.requested}</span>}
        </div>
      </>}
      {error && <p id={warningId} role="alert">{error === 'invalid' ? t('work.invalid') : error === 'manual' ? t('work.manual') : labels[error]}</p>}
    </div>
  </details>
}
