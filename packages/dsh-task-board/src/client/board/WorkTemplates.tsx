import { useEffect, useMemo, useRef, useState } from 'react'
import type { NewTaskInput, TaskRecord } from '../../core/tasks.ts'
import { portableDraft, readPortableDraft } from '../../core/work-context.ts'
import { t, taskBoardLanguage } from '../locales.ts'
import css from '../board.module.css'
import styles from './WorkTemplates.module.css'

const zh = {
  load: '导入模板文件', download: '保存模板文件', raw: '编辑 JSON', hide: '收起 JSON',
  paste: '也可以在这里粘贴 JSON 模板', clear: '清空', edit: '编辑内容', apply: '更新模板', cancel: '取消',
  title: '任务标题', prompt: '执行指令', empty: '未填写指令，执行时将使用任务标题。', time: '保留时间建议',
  scope: '仅分享标题、指令和可选的时间建议。工作区、权限、历史和触发器不会随模板导出。',
  caution: '分享前请移除密钥、私人路径和敏感信息。使用他人的模板前请核对指令。预览不会执行任务或启用定时。',
  readFailed: '无法读取文件。请选择 100 KB 以内的 UTF-8 JSON 模板。',
  saveFailed: '无法下载，请复制模板并另存为 JSON 文件。',
  requested: '已请求保存。若未出现保存提示，请检查下载列表或复制模板。',
}
const en: Record<keyof typeof zh, string> = {
  load: 'Import template file', download: 'Save template file', raw: 'Edit JSON', hide: 'Hide JSON',
  paste: 'Or paste a JSON template here', clear: 'Clear', edit: 'Edit content', apply: 'Update template', cancel: 'Cancel',
  title: 'Task title', prompt: 'Instructions', empty: 'No instructions. The task title will be used when you run it.', time: 'Keep time suggestion',
  scope: 'Shares only the title, instructions and optional time suggestion. Workspaces, permissions, history and triggers stay private.',
  caution: 'Remove secrets, private paths and sensitive details before sharing. Check imported instructions before use. Previewing never runs or schedules a task.',
  readFailed: 'Choose a readable UTF-8 JSON template of up to 100 KB.',
  saveFailed: 'Download unavailable. Copy the template and save it as a JSON file.',
  requested: 'Save requested. If no prompt appears, check downloads or copy the template.',
}

type Template = NonNullable<ReturnType<typeof readPortableDraft>>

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

export function Templates({ task, draft }: { task?: TaskRecord; draft: (input: NewTaskInput) => void }) {
  const labels = taskBoardLanguage() === 'en' ? en : zh
  const filePicker = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const [value, setValue] = useState('')
  const [editor, setEditor] = useState<Template>()
  const [showJson, setShowJson] = useState(false)
  const [notice, setNotice] = useState<'copied' | 'requested'>()
  const [error, setError] = useState<'invalid' | 'readFailed' | 'saveFailed' | 'manual'>()
  const input = useMemo(() => readPortableDraft(value), [value])
  useEffect(() => () => { generation.current++ }, [])

  const resetMessages = () => {
    setNotice(undefined)
    setError(undefined)
    return ++generation.current
  }
  const replace = (text: string, raw = false) => {
    resetMessages()
    setValue(text)
    setShowJson(raw)
    setEditor(undefined)
    if (!raw && text && !readPortableDraft(text)) setError('invalid')
  }
  const load = async (file: File) => {
    // A delayed or rejected file must never leave the previous template actionable.
    replace('')
    const ticket = generation.current
    try {
      if (file.size > 100 * 1024) { setError('readFailed'); return }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (ticket !== generation.current) return
      if (!readPortableDraft(text)) { setError('invalid'); return }
      replace(text)
    } catch { if (ticket === generation.current) setError('readFailed') }
  }
  const share = async (template: Template, save: boolean) => {
    const ticket = resetMessages()
    const text = serialize(template)
    if (!readPortableDraft(text)) { setError('invalid'); return }
    try {
      if (save) download(text)
      else await navigator.clipboard.writeText(text)
      if (ticket === generation.current) setNotice(save ? 'requested' : 'copied')
    } catch {
      if (ticket !== generation.current) return
      if (!save) replace(text, true)
      setError(save ? 'saveFailed' : 'manual')
    }
  }

  return <details className={styles.templates} data-dsh-work-templates="">
    <summary>{t('work.share')}</summary>
    <div className={styles.body}>
      <p>{labels.scope}</p>
      {editor ? <>
        <label>{labels.title}<input value={editor.title} maxLength={240}
          onChange={event => { resetMessages(); setEditor({ ...editor, title: event.target.value }) }} /></label>
        <label>{labels.prompt}<textarea rows={4} value={editor.prompt} maxLength={16000} spellCheck={false}
          onChange={event => { resetMessages(); setEditor({ ...editor, prompt: event.target.value }) }} /></label>
        {input?.cron && <label className={styles.time}><input type="checkbox" checked={!!editor.cron}
          onChange={event => setEditor({ ...editor, cron: event.target.checked ? input.cron : undefined })} />
          {labels.time} · {input.cron}</label>}
        <div className={styles.row}>
          <button type="button" className={css.primaryButton} onClick={() => {
            const text = serialize(editor)
            if (readPortableDraft(text)) replace(text)
            else setError('invalid')
          }}>{labels.apply}</button>
          <button type="button" className={css.ghostButton} onClick={() => replace(value)}>{labels.cancel}</button>
        </div>
      </> : <>
        <div className={styles.row}>
          {task && <button type="button" className={css.ghostButton} onClick={() => replace(portableDraft(task))}>{t('work.export')}</button>}
          <input type="file" accept=".json,application/json" hidden ref={filePicker} aria-label={labels.load}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void load(file)
            }} />
          <button type="button" className={css.ghostButton} onClick={() => filePicker.current?.click()}>{labels.load}</button>
          {input && <button type="button" className={css.ghostButton} aria-expanded={showJson}
            onClick={() => setShowJson(!showJson)}>{showJson ? labels.hide : labels.raw}</button>}
          {value && <button type="button" className={css.ghostButton} onClick={() => replace('')}>{labels.clear}</button>}
        </div>
        <textarea value={value} hidden={!!input && !showJson} rows={3} maxLength={32768} spellCheck={false}
          aria-label={t('work.share')} placeholder={labels.paste} onChange={event => replace(event.target.value, true)} />
        {input && <div className={styles.preview}>
          <div className={styles.row}>
            <strong dir="auto">{input.title}</strong>
            {input.cron && <span>{t('work.cron', { cron: input.cron })}</span>}
            <button type="button" className={css.ghostButton} onClick={() => { resetMessages(); setEditor(input) }}>{labels.edit}</button>
          </div>
          <pre dir="auto" tabIndex={0}>{input.prompt || labels.empty}</pre>
        </div>}
        <p>{labels.caution}</p>
        <div className={styles.row}>
          <button type="button" disabled={!value.trim()} className={css.primaryButton} onClick={() => {
            if (!input) { setError('invalid'); return }
            draft({ title: input.title, prompt: input.prompt, description: input.cron ? t('work.cron', { cron: input.cron }) : '' })
          }}>{t('work.import')}</button>
          {input && <>
            <button type="button" className={css.ghostButton} onClick={() => void share(input, true)}>{labels.download}</button>
            <button type="button" className={css.ghostButton} onClick={() => void share(input, false)}>{t('work.copy')}</button>
          </>}
          {notice && <span role="status">{notice === 'copied' ? t('work.copied') : labels.requested}</span>}
        </div>
      </>}
      {error && <p role="alert">{error === 'invalid' ? t('work.invalid') : error === 'manual' ? t('work.manual') : labels[error]}</p>}
    </div>
  </details>
}
