import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ModelCatalogFailure, ModelProviderGroup } from './model-sdk-adapter.ts'
import { BAI_PROVIDER_ID, isPendingBaiModel, type ModelRouteSelection } from '../core/config.ts'
import { currentValueModeDictionary } from './locales.ts'
import { CODEX_MODEL_CATALOG_CHANGED, ModelCatalogChangedError, type ModelCatalogLoader, type ValueModeModelCatalog } from './model-catalog.ts'
import { catalogAdvice, failureAdvice, refreshCatalog } from './catalog-recovery.ts'
import { formatValueModeModelLabel } from './model-label.ts'
import styles from './value-mode.module.css'
import layout from './value-mode-polish.module.css'
import picker from './value-mode-picker.module.css'

export type { ValueModeModelCatalog } from './model-catalog.ts'

export interface ModelPickerProps {
  title: string
  current?: ModelRouteSelection
  onSelect: (selection: ModelRouteSelection) => void
  onClose: () => void
  fetchModels?: ModelCatalogLoader
  onCatalog?: (catalog: ValueModeModelCatalog) => void
}

export { BAI_PROVIDER_ID }

/** Keep the Desktop-recommended bai provider first without disturbing the catalog's remaining order. */
export function sortValueModeProviderGroups(groups: readonly ModelProviderGroup[]): readonly ModelProviderGroup[] {
  return groups
    .map((group, index) => ({ group, index }))
    .sort((left, right) => Number(right.group.id === BAI_PROVIDER_ID) - Number(left.group.id === BAI_PROVIDER_ID) || left.index - right.index)
    .map(item => item.group)
}

function errorText(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim()
  if (typeof reason === 'string' && reason.trim()) return reason.trim()
  return currentValueModeDictionary().catalogLoadFailed
}

export const ModelPicker: React.FC<ModelPickerProps> = ({ title, current, onSelect, onClose, fetchModels, onCatalog }) => {
  const [groups, setGroups] = useState<readonly ModelProviderGroup[]>([])
  const [failures, setFailures] = useState<readonly ModelCatalogFailure[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const manualRetry = useRef(false)
  const deadline = useRef<number | null>(null)
  const callbacks = useRef({ onCatalog, onClose })
  callbacks.current = { onCatalog, onClose }
  const recovered = useRef(false)
  const labels = currentValueModeDictionary()
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // A relay update may arrive via both the local event and the channel.
    let scheduled: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      if (scheduled !== undefined || (deadline.current !== null && Date.now() >= deadline.current)) return
      setReloadToken(value => value + 1)
      scheduled = setTimeout(() => { scheduled = undefined }, 80)
    }
    window.addEventListener('dsh-relay-models-updated', refresh)
    window.addEventListener(CODEX_MODEL_CATALOG_CHANGED, refresh)
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-model-selection-confirmed-v1') : undefined
    if (channel) channel.onmessage = event => {
      if (typeof event.data === 'object' && event.data !== null && event.data.provider === BAI_PROVIDER_ID) refresh()
    }
    return () => {
      window.removeEventListener('dsh-relay-models-updated', refresh)
      window.removeEventListener(CODEX_MODEL_CATALOG_CHANGED, refresh)
      clearTimeout(scheduled)
      channel?.close()
    }
  }, [])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    dialogRef.current?.querySelector<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])')?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        callbacks.current.onClose()
      }
      if (event.key !== 'Tab') return
      const controls = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]') ?? [])]
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  useEffect(() => {
    let active = true
    const retry = manualRetry.current
    manualRetry.current = false
    setLoading(true)
    setError(null)
    if (retry || deadline.current === null) deadline.current = Date.now() + 12_000

    if (!fetchModels) {
      setError(currentValueModeDictionary().catalogUnavailable)
      setLoading(false)
      return () => { active = false }
    }

    // Also bound third-party loaders supplied through this public component API.
    const timer = setTimeout(() => {
      if (!active) return
      active = false
      setError(currentValueModeDictionary().catalogTimeout)
      setLoading(false)
    }, Math.max(0, deadline.current - Date.now()))
    void Promise.resolve().then(async () => {
      for (let refresh = 0; active; refresh += 1) {
        try {
          return await (retry && refresh === 0 ? refreshCatalog(fetchModels) : fetchModels())
        } catch (reason) {
          if (!(reason instanceof ModelCatalogChangedError) || refresh >= 2 || !active) throw reason
        }
      }
    }).then((result) => {
      clearTimeout(timer)
      if (!active) return
      if (!result) throw new Error(currentValueModeDictionary().catalogUnavailable)
      deadline.current = null
      const groups = (result.groups ?? []).map(group => group.id === BAI_PROVIDER_ID
        ? { ...group, models: group.models.filter(model => !isPendingBaiModel({ provider: group.id, model: model.id })) }
        : group).filter(group => group.models.length > 0)
      setGroups(sortValueModeProviderGroups(groups))
      setFailures(result.failures ?? [])
      callbacks.current.onCatalog?.(result)
      setLoading(false)
    }).catch((reason) => {
      clearTimeout(timer)
      if (!active) return
      deadline.current = null
      setError(errorText(reason))
      setLoading(false)
    })
    return () => { active = false; clearTimeout(timer) }
  }, [fetchModels, reloadToken])

  // At most one automatic refresh per open picker. Keep reachable providers selectable.
  const retryCatalog = () => {
    manualRetry.current = true
    recovered.current = true
    setReloadToken(value => value + 1)
  }
  const recoverable = !loading && !recovered.current && (error
    ? failureAdvice(error) === 'checkNetwork'
    : failures.length > 0 && failures.every(item => failureAdvice(item.message) === 'checkNetwork'))
  useEffect(() => {
    if (!recoverable) return
    const timeout = setTimeout(retryCatalog, 1_200)
    return () => clearTimeout(timeout)
  }, [recoverable])

  const choiceCount = groups.reduce((count, group) => count + group.models.length, 0)
  const hasFailures = failures.length > 0
  const advice = !loading && !error && current && !failures.some(item => item.id === current.provider)
    ? catalogAdvice(current, { groups, failures }) : undefined
  const errorKey = failureAdvice(error)

  const pickerContent = (
    <div className={`${styles.modalBackdrop} ${layout.modalBackdrop}`} role="presentation" data-value-mode-model-picker="true" onClick={onClose}>
      <div
        ref={dialogRef}
        className={`${styles.modalContent} ${layout.modalContent}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.header}>
          <div className={styles.titleArea}>
            <div className={styles.title}>{title}</div>
            <div className={`${styles.desc} ${picker.subtitle}`}>仅显示已配置并可访问的供应商模型，不会读取或填写 API Key。</div>
          </div>
          <button type="button" className={styles.button} aria-label="关闭模型选择器" onClick={onClose}>×</button>
        </div>

        {document.querySelector('[data-dsh-relay-access-root]') && <button type="button" className={styles.button} data-dsh-relay-connect="true">{currentValueModeDictionary().baiAccess}</button>}

        {loading && !choiceCount && <div className={styles.desc} role="status">加载已配置模型列表中...</div>}

        {error && (
          <div className={picker.errorPanel} role="alert">
            <div className={picker.errorMessage}>{recoverable ? labels.catalogRecovering : errorKey === 'unknownCatalog' ? error : labels[errorKey]}</div>
            <button type="button" className={styles.button} onClick={retryCatalog}>{labels.retryCatalog}</button>
          </div>
        )}

        {!loading && !error && hasFailures && (
          <div className={picker.failurePanel} role="status">
            <div className={picker.failureTitle}>
              {recoverable ? labels.catalogRecovering : choiceCount > 0 ? labels.partialCatalog : labels.missingCatalog}
              <button type="button" className={styles.button} onClick={retryCatalog}>{labels.retryCatalog}</button>
            </div>
            {failures.map((failure) => (
              <div className={picker.failureItem} key={failure.id}>
                <span className={picker.failureProvider}>{failure.name || failure.id}</span>
                <span>{labels[failureAdvice(failure.message)]}</span>
              </div>
            ))}
          </div>
        )}

        {advice && advice.message !== 'listedModel' && advice.message !== 'notSelected' && (
          <div className={picker.check} role="status" data-dsh-route-advice="">
            <strong>{formatValueModeModelLabel(current)}</strong> · {labels[advice.message]}
            <div className={picker.checkLine}>
              {advice.candidate && <button type="button" className={styles.button} onClick={() => {
                if (advice.candidate) { onSelect(advice.candidate); onClose() }
              }}>
                {advice.message === 'missingEffort' ? labels.useAutomatic : `${labels.useCandidate} ${formatValueModeModelLabel(advice.candidate)}`}
              </button>}
              {!hasFailures && <button type="button" className={styles.button} onClick={retryCatalog}>{labels.refreshModels}</button>}
            </div>
          </div>
        )}

        {!loading && groups.length === 0 && !error && !hasFailures && (
          <div className={styles.desc} role="status">暂无已配置的模型。请先在 DeepSeek Harness 设置中添加并启用供应商。</div>
        )}

        <div className={`${styles.modelList} ${layout.modelList}`}>
          {groups.map((group) => (
            <div key={group.id}>
              <div className={`${styles.providerGroup} ${picker.providerLabel}`}>
                <span>{group.name || group.id}</span>
                <span className={picker.providerCount}>{group.models.length} 个模型</span>
              </div>
              {group.models.map((model) => {
                const selected = current?.provider === group.id && current?.model === model.id
                const pinned = selected && model.reasoning?.efforts.find(effort => effort.id === current?.reasoningEffort)
                return (
                  <button
                    type="button"
                    key={`${group.id}:${model.id}`}
                    className={`${styles.modelOption} ${picker.optionButton} ${selected ? styles.modelOptionSelected : ''}`}
                    disabled={loading || error !== null}
                    aria-pressed={selected}
                    data-model-provider={group.id}
                    data-dsh-relay-model-entry="true"
                    data-dsh-relay-provider={group.id}
                    data-model-id={model.id}
                    data-testid={`value-mode-model-${model.id}`}
                    onClick={() => {
                      onSelect({
                        provider: group.id,
                        model: model.id,
                        ...(pinned ? { reasoningEffort: pinned.id } : {}),
                      })
                      onClose()
                    }}
                  >
                    <span className={picker.modelLine}>
                      <span className={picker.modelName}>{model.name || model.id}</span>
                      {selected && <span className={picker.selectedBadge}>当前</span>}
                    </span>
                    <span className={picker.modelId}>{group.id} / {model.id}</span>
                    {model.reasoning?.efforts.length ? (
                      <span className={picker.reasoning} title={model.reasoning.efforts.map(item => item.name).join(' / ')}>
                        {pinned ? pinned.name : labels.autoReasoning} · {model.reasoning.efforts.length}
                      </span>
                    ) : null}
                    {model.description && <span className={picker.modelDescription}>{model.description}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>

        <div className={picker.footer}>
          <span className={picker.footerHint}>{choiceCount > 0 ? `${choiceCount} 个可用模型` : '模型来自当前运行时目录'}</span>
          <button type="button" className={styles.button} onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )

  // The Dock owns a separate scroll/stacking context; keep its picker with
  // the form so it inherits theme tokens and hides when the user changes tabs.
  return typeof document === 'undefined' || document.querySelector('[data-dsh-dock-settings]')
    ? pickerContent
    : createPortal(pickerContent, document.body)
}
