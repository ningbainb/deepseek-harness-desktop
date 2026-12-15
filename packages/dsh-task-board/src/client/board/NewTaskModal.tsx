/**
 * New-task modal: title + description + the prompt that execution will send,
 * plus an optional progressive-disclosure Pilot workflow rule section.
 */
import { useContext, useEffect, useId, useRef, useState } from 'react'
import type { BoardController } from '../../core/controller.ts'
import type { NewTaskInput, TaskRecord, WorkflowDefinition } from '../../core/tasks.ts'
import { compilePilotWorkflow } from '../../core/workflow-compiler.ts'
import { t, taskBoardLanguage } from '../locales.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useDialogFocus } from './dialog-focus.ts'
import { TaskScope } from './WhaleTask.tsx'
import {
  buildWorkflowFromDraft,
  validateWorkflowDraft,
  type WorkflowDraftError,
  workflowDraftFromDefinition,
  WorkflowRuleFields,
  type WorkflowDraftState,
} from './WorkflowFields.tsx'
import css from '../board.module.css'

/** Only a fresh manual task may opt in. Keep a previous choice separate from
 * the live session so that an open form never follows a workspace switch. */
function useWorkspaceLink(eligible: boolean) {
  const scope = useContext(TaskScope)
  const [workspaceId, setWorkspaceId] = useState<string>()
  const [choice, setChoice] = useState<{ id: string } | 'changed' | 'cleared'>()
  const linked = typeof choice === 'object' ? choice.id : undefined

  useEffect(() => {
    if (!eligible) {
      setWorkspaceId(undefined)
      setChoice(previous => previous ? 'cleared' : undefined)
      return
    }
    const sync = () => {
      const id = scope?.connect?.()?.workspaceId
      setWorkspaceId(id)
      setChoice(previous => {
        if (previous === 'cleared') return undefined
        return typeof previous === 'object' && previous.id !== id ? 'changed' : previous
      })
    }
    const release = scope?.subscribe(sync)
    sync()
    return release
  }, [scope, eligible])

  function verify() {
    if (choice === 'changed') return false
    if (!linked) return true
    const id = eligible ? scope?.connect?.()?.workspaceId : undefined
    if (id === linked) return true
    setWorkspaceId(id)
    setChoice(eligible ? 'changed' : 'cleared')
    return false
  }

  return { workspaceId: eligible ? workspaceId : undefined, choice, linked, setChoice, verify }
}

/** New-task form overlay. */
export function NewTaskModal({ controller, active = true, draft, onClose, worktreeAvailable = false, worktreeReason }: { controller: BoardController; active?: boolean; draft?: NewTaskInput; onClose: (created?: TaskRecord) => void; worktreeAvailable?: boolean; worktreeReason?: string }) {
  const { ref, tabIndex, onKeyDown } = useDialogFocus(active)
  const titleInput = useRef<HTMLInputElement>(null)
  const titleError = useId()
  const [discard, setDiscard] = useState(false)
  const [title, setTitle] = useState(draft?.title ?? '')
  const [description, setDescription] = useState(draft?.description ?? '')
  const [prompt, setPrompt] = useState(draft?.prompt ?? '')
  const [isolationMode, setIsolationMode] = useState<'shared-workspace' | 'git-worktree'>('shared-workspace')
  const [workflowEnabled, setWorkflowEnabled] = useState(false)
  const [wfDraft, setWfDraft] = useState<WorkflowDraftState>(() => workflowDraftFromDefinition())
  const [workflowNotice, setWorkflowNotice] = useState<string | undefined>(undefined)
  const [ruleError, setRuleError] = useState<WorkflowDraftError>()
  const scheduled = wfDraft.triggerKind === 'cron'
  const pauseForApproval = scheduled && wfDraft.approvalMode !== 'auto'
  const link = useWorkspaceLink(!draft && !workflowEnabled && wfDraft.triggerKind === 'manual' && isolationMode === 'shared-workspace')
  const workspaceLabel = useId()
  const workspaceHint = useId()
  const [error, setError] = useState<string | undefined>(undefined)

  const cancel = () => {
    const changed = title !== (draft?.title ?? '') || description !== (draft?.description ?? '') ||
      prompt !== (draft?.prompt ?? '') || isolationMode !== 'shared-workspace' || !!link.linked || link.choice === 'changed' ||
      JSON.stringify(wfDraft) !== JSON.stringify(workflowDraftFromDefinition())
    if (changed) setDiscard(true)
    else onClose()
  }

  const patchWorkflowDraft = (patch: Partial<WorkflowDraftState>): void => {
    setRuleError(undefined)
    setWorkflowNotice(undefined)
    setWfDraft(prev => ({ ...prev, ...patch }))
  }

  const detectWorkflow = (): void => {
    const source = prompt.trim() || title.trim() || description.trim()
    if (!source) return
    setError(undefined)
    setRuleError(undefined)
    const compiled = compilePilotWorkflow(source, { locale: taskBoardLanguage() })
    setWorkflowEnabled(true)
    if (!title.trim()) setTitle(compiled.title)
    if (!description.trim()) setDescription(compiled.description)
    const nextDraft = workflowDraftFromDefinition(compiled.workflow)
    setWfDraft(prev => ({
      ...prev,
      ...nextDraft,
      folderPath: compiled.workflow.trigger.folderPath ?? prev.folderPath,
      webUrl: compiled.workflow.trigger.url ?? prev.webUrl,
    }))
    setWorkflowNotice(compiled.warnings[0] ?? compiled.previewLines.join(' · '))
  }

  const buildWorkflow = (): WorkflowDefinition | undefined => {
    if (!workflowEnabled && wfDraft.triggerKind === 'manual') return undefined
    return buildWorkflowFromDraft(wfDraft, {
      requireNonManual: !workflowEnabled,
      intentSummary: prompt,
    })
  }

  const applyQuickPreset = (kind: 'daily' | 'folder' | 'web'): void => {
    setError(undefined)
    setWorkflowEnabled(true)
    if (kind === 'daily') {
      if (!title.trim()) setTitle(taskBoardLanguage() === 'en' ? 'Daily morning brief' : '每日早报汇总')
      if (!prompt.trim()) setPrompt(taskBoardLanguage() === 'en' ? 'Summarize yesterday’s progress, pending items, and top priorities for today.' : '汇总昨天的进展、待办事项以及今天最重要的三件事。')
      patchWorkflowDraft({ triggerKind: 'cron', cron: '0 9 * * *', approvalMode: 'auto', maxRequests: '8' })
      setWorkflowNotice(t('workflow.cron.daily9'))
    } else if (kind === 'folder') {
      if (!title.trim()) setTitle(taskBoardLanguage() === 'en' ? 'Check folder updates' : '目录新文件自动检查')
      if (!prompt.trim()) setPrompt(taskBoardLanguage() === 'en' ? 'Inspect newly added or changed files in docs and list key changes.' : '检查 docs 目录中新增或修改的文件，整理要点和需要关注的问题。')
      patchWorkflowDraft({ triggerKind: 'folder-change', folderPath: wfDraft.folderPath.trim() || 'docs', approvalMode: 'before-write', maxRequests: '10' })
      setWorkflowNotice(t('workflow.trigger.folder-change'))
    } else {
      if (!title.trim()) setTitle(taskBoardLanguage() === 'en' ? 'Watch webpage updates' : '网页更新自动提醒')
      if (!prompt.trim()) setPrompt(taskBoardLanguage() === 'en' ? 'Compare the updated webpage content and summarize what changed.' : '对比目标网页的新变化，提炼关键更新要点并提醒我。')
      patchWorkflowDraft({ triggerKind: 'web-change', webUrl: wfDraft.webUrl.trim() || 'https://example.com/changelog', intervalMinutes: '60', approvalMode: 'auto', maxRequests: '8' })
      setWorkflowNotice(t('workflow.trigger.web-change'))
    }
  }

  const submit = (): void => {
    if (!title.trim()) {
      setError(t('new.required'))
      titleInput.current?.focus()
      return
    }
    if (workflowEnabled || wfDraft.triggerKind !== 'manual') {
      const invalid = validateWorkflowDraft(wfDraft)
      if (invalid) {
        setWorkflowEnabled(true)
        setRuleError(invalid)
        return
      }
    }
    const workflow = buildWorkflow()
    if (!link.verify()) return
    const pinnedWorkspace = draft?.pinnedWorkspace ?? link.linked
    const task = controller.createTask({ title, description, prompt, isolationMode, workflow,
      suggestedCron: draft?.suggestedCron, hasJournalContext: draft?.hasJournalContext,
      ...(pinnedWorkspace ? { pinnedWorkspace } : {}) }, scheduled ? !pauseForApproval : undefined)
    if (task === undefined) {
      if (scheduled) {
        setWorkflowEnabled(true)
        setRuleError({ field: 'cron', message: t('detail.schedule.invalid') })
        return
      }
      setError(t('new.required'))
      titleInput.current?.focus()
      return
    }
    onClose(task)
  }

  return (
    <div ref={ref} tabIndex={tabIndex} className={css.modalBackdrop}
      onMouseDown={event => { if (event.target === event.currentTarget) cancel() }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          event.preventDefault()
          if (discard) setDiscard(false)
          else cancel()
        } else onKeyDown(event)
      }}>
      <form
        className={`${css.modal} ${css.newTaskForm}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('board.new')}
        noValidate
        onSubmit={event => { event.preventDefault(); submit() }}
      >
        <header className={css.newTaskHead}>
          <h2 className={css.modalTitle}>{t('board.new')}</h2>
          <button type="button" className={css.iconButton} aria-label={t('detail.close')}
            title={t('detail.close') + ' (Esc)'} onClick={cancel}>×</button>
        </header>
        {draft && <span className={css.fieldHint}>{t('work.draftHint')} {draft.pinnedWorkspace &&
          t('work.origin', { workspace: controller.workspaceTitle(draft.pinnedWorkspace) })}</span>}

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.title')}</span>
          <input
            ref={titleInput}
            data-dialog-start=""
            className={css.input}
            value={title}
            aria-required="true"
            aria-invalid={!!error}
            aria-describedby={error ? titleError : undefined}
            placeholder={t('new.titlePlaceholder')}
            onChange={event => { setTitle(event.target.value); setError(undefined) }}
          />
        </label>
        {error && <p className={css.formError} id={titleError} role="alert">{error}</p>}

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.prompt')}</span>
          <textarea
            className={css.input}
            rows={4}
            dir="auto"
            value={prompt}
            placeholder={t('new.promptPlaceholder')}
            onChange={event => { setPrompt(event.target.value) }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.description')}</span>
          <textarea
            className={css.input}
            rows={2}
            dir="auto"
            value={description}
            placeholder={t('new.descriptionPlaceholder')}
            onChange={event => { setDescription(event.target.value) }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.isolation')}</span>
          <select className={css.input} value={isolationMode} onChange={event => { setIsolationMode(event.target.value as 'shared-workspace' | 'git-worktree') }}>
            <option value="shared-workspace">{t('new.isolation.shared')}</option>
            <option value="git-worktree" disabled={!worktreeAvailable}>{t('new.isolation.worktree')}</option>
          </select>
          {!worktreeAvailable && (
            <span className={css.fieldHint}>
              {!worktreeReason || /not wired|shared workspace/iu.test(worktreeReason)
                ? t('new.isolation.reason')
                : (worktreeReason ?? t('new.isolation.reason'))}
            </span>
          )}
        </label>

        {link.workspaceId && <label className={css.scheduleToggle}>
          <input type="checkbox" data-dsh-current-workspace="" aria-labelledby={workspaceLabel} aria-describedby={workspaceHint}
            checked={link.linked === link.workspaceId}
            onChange={event => link.setChoice(event.target.checked && link.workspaceId ? { id: link.workspaceId } : undefined)} />
          <span className={css.field}>
            <span id={workspaceLabel}>{t('new.linkCurrent')} · <bdi>{controller.workspaceTitle(link.workspaceId)}</bdi></span>
            <span className={css.fieldHint} id={workspaceHint}>
              {t(document.documentElement.dataset.dshWhaleIslandReady === 'true' ? 'new.linkHint' : 'new.linkTarget')}
            </span>
          </span>
        </label>}
        {link.choice === 'changed' && <div role="alert" className={css.syncNotice}>
          <span>{t('new.linkChanged')}</span>
          <button type="button" className={css.ghostButton} onClick={() => link.setChoice(undefined)}>{t('new.linkSkip')}</button>
        </div>}
        {link.choice === 'cleared' && <span role="status" className={css.fieldHint}>{t('new.linkCleared')}</span>}

        {!draft && <details
          className={css.workflowAccordion}
          open={workflowEnabled}
          onToggle={event => { setWorkflowEnabled(event.currentTarget.open) }}
        >
          <summary className={css.workflowSummary}>
            <span>{t('workflow.section')}</span>
            <button
              type="button"
              className={css.ghostButton}
              disabled={!prompt.trim() && !title.trim() && !description.trim()}
              onClick={event => { event.preventDefault(); detectWorkflow() }}
            >
              {t('workflow.compile')}
            </button>
          </summary>

          <div className={css.workflowQuickSection}>
            <span className={css.workflowSubHint}>{t('workflow.quickLabel')}</span>
            <div className={css.workflowChipRow}>
              <button type="button" className={css.workflowChip} onClick={() => { applyQuickPreset('daily') }}>
                {t('workflow.quick.daily')}
              </button>
              <button type="button" className={css.workflowChip} onClick={() => { applyQuickPreset('folder') }}>
                {t('workflow.quick.folder')}
              </button>
              <button type="button" className={css.workflowChip} onClick={() => { applyQuickPreset('web') }}>
                {t('workflow.quick.web')}
              </button>
            </div>
          </div>

          <WorkflowRuleFields draft={wfDraft} onChange={patchWorkflowDraft} error={ruleError} />
          {workflowNotice && <p className={css.fieldHint}>{workflowNotice}</p>}
        </details>}

        <footer className={css.modalFooter}>
          {wfDraft.triggerKind !== 'manual' && <span className={css.newTrigger} role="status">
            {pauseForApproval ? t('workflow.schedulePaused') : scheduled ? t('workflow.localSchedule')
              : t('board.triggerOnCreate', { trigger: t(`workflow.trigger.${wfDraft.triggerKind}`) })}
          </span>}
          <button type="button" className={css.ghostButton} onClick={cancel}>
            {t('new.cancel')}
          </button>
          <button type="submit" className={css.primaryButton} disabled={link.choice === 'changed'}>
            {t(pauseForApproval ? 'new.savePaused' : scheduled ? 'new.schedule' : 'new.submit')}
          </button>
        </footer>
      </form>
      {discard && <ConfirmDialog active={active} title={t('board.discardTitle')} message={t('board.discardHint')}
        confirmLabel={t('board.discard')} danger onCancel={() => setDiscard(false)} onConfirm={() => onClose()} />}
    </div>
  )
}
