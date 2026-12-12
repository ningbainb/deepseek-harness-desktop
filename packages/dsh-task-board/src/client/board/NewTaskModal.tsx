/**
 * New-task modal: title + description + the prompt that execution will send,
 * plus an optional progressive-disclosure Pilot workflow rule section.
 */
import { useState } from 'react'
import type { BoardController } from '../../core/controller.ts'
import { isValidCron } from '../../core/schedule.ts'
import type { NewTaskInput, TaskRecord, WorkflowDefinition } from '../../core/tasks.ts'
import { compilePilotWorkflow } from '../../core/workflow-compiler.ts'
import { t, taskBoardLanguage } from '../locales.ts'
import {
  buildWorkflowFromDraft,
  workflowDraftFromDefinition,
  WorkflowRuleFields,
  type WorkflowDraftState,
} from './WorkflowFields.tsx'
import css from '../board.module.css'

/** New-task form overlay. */
export function NewTaskModal({ controller, draft, onClose, worktreeAvailable = false, worktreeReason }: { controller: BoardController; draft?: NewTaskInput; onClose: (created?: TaskRecord) => void; worktreeAvailable?: boolean; worktreeReason?: string }) {
  const [title, setTitle] = useState(draft?.title ?? '')
  const [description, setDescription] = useState(draft?.description ?? '')
  const [prompt, setPrompt] = useState(draft?.prompt ?? '')
  const [isolationMode, setIsolationMode] = useState<'shared-workspace' | 'git-worktree'>('shared-workspace')
  const [workflowEnabled, setWorkflowEnabled] = useState(false)
  const [wfDraft, setWfDraft] = useState<WorkflowDraftState>(() => workflowDraftFromDefinition())
  const [workflowNotice, setWorkflowNotice] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  const patchWorkflowDraft = (patch: Partial<WorkflowDraftState>): void => {
    setWfDraft(prev => ({ ...prev, ...patch }))
  }

  const detectWorkflow = (): void => {
    const source = prompt.trim() || title.trim() || description.trim()
    if (!source) return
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
    const workflow = buildWorkflow()
    const task = controller.createTask({ title, description, prompt, isolationMode, workflow,
      suggestedCron: draft?.suggestedCron, hasJournalContext: draft?.hasJournalContext,
      ...(draft?.pinnedWorkspace ? { pinnedWorkspace: draft.pinnedWorkspace } : {}) })
    if (task === undefined) {
      setError(t('new.required'))
      return
    }
    if (workflow?.trigger.kind === 'cron' && workflow.trigger.cron && isValidCron(workflow.trigger.cron)) {
      controller.setSchedule(task.id, { cron: workflow.trigger.cron, enabled: true })
    }
    if (workflow && workflow.trigger.kind !== 'manual' && typeof fetch === 'function') {
      void fetch('/api/dsh-desktop-compat/workflows/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: `task:${task.id}`,
          title: task.title,
          prompt: task.prompt || task.title,
          workflow,
          enabled: true,
        }),
      }).catch(() => {})
    }
    onClose(task)
  }

  return (
    <div className={css.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <form
        className={css.modal}
        role="dialog"
        aria-label={t('board.new')}
        onSubmit={event => { event.preventDefault(); submit() }}
      >
        <h2 className={css.modalTitle}>{t('board.new')}</h2>
        {draft && <span className={css.fieldHint}>{t('work.draftHint')} {draft.pinnedWorkspace &&
          t('work.origin', { workspace: controller.workspaceTitle(draft.pinnedWorkspace) })}</span>}

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.title')}</span>
          <input
            className={css.input}
            value={title}
            autoFocus
            placeholder={t('new.titlePlaceholder')}
            onChange={event => { setTitle(event.target.value); setError(undefined) }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.description')}</span>
          <textarea
            className={css.input}
            rows={2}
            value={description}
            placeholder={t('new.descriptionPlaceholder')}
            onChange={event => { setDescription(event.target.value) }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t('new.prompt')}</span>
          <textarea
            className={css.input}
            rows={4}
            value={prompt}
            placeholder={t('new.promptPlaceholder')}
            onChange={event => { setPrompt(event.target.value) }}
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
              {taskBoardLanguage() === 'zh' && (!worktreeReason || /not wired|shared workspace/iu.test(worktreeReason))
                ? t('new.isolation.reason')
                : (worktreeReason ?? t('new.isolation.reason'))}
            </span>
          )}
        </label>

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

          <WorkflowRuleFields draft={wfDraft} onChange={patchWorkflowDraft} />
          {workflowNotice && <p className={css.fieldHint}>{workflowNotice}</p>}
        </details>}

        {error !== undefined && <p className={css.formError}>{error}</p>}

        <footer className={css.modalFooter}>
          <button type="button" className={css.ghostButton} onClick={() => onClose()}>
            {t('new.cancel')}
          </button>
          <button type="submit" className={css.primaryButton}>
            {t('new.submit')}
          </button>
        </footer>
      </form>
    </div>
  )
}
