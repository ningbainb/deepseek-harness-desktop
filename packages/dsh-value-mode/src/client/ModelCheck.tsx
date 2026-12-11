import React, { useEffect, useRef, useState } from 'react'
import { resolveResolvedConfig, type ModelRouteSelection, type ValueModeConfig, type ValueModeSettingsScope } from '../core/config.ts'
import { catalogAdvice, failureAdvice, refreshCatalog, sameRoute } from './catalog-recovery.ts'
import { currentValueModeDictionary, type ValueModeLocaleKey } from './locales.ts'
import type { ModelCatalogLoader, ValueModeModelCatalog } from './model-catalog.ts'
import { formatValueModeModelLabel } from './model-label.ts'
import styles from './value-mode.module.css'
import picker from './value-mode-picker.module.css'

type Role = 'expert' | 'executor'
type Change = { role: Role; before?: ModelRouteSelection; after: ModelRouteSelection }
interface Props {
  config: ValueModeConfig
  settingsScope?: ValueModeSettingsScope<ValueModeConfig>
  defaultExpert?: ModelRouteSelection
  fetchModels: ModelCatalogLoader
  onChange: (patch: Partial<ValueModeConfig>) => Promise<void> | void
}

/** User-initiated, metadata-only check. A repair writes just the affected role. */
export function ModelCheck(props: Props) {
  const labels = currentValueModeDictionary()
  const [catalog, setCatalog] = useState<ValueModeModelCatalog>()
  const [change, setChange] = useState<Change>()
  const [notice, setNotice] = useState<ValueModeLocaleKey>()
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const latest = useRef(props)
  latest.current = props
  useEffect(() => () => { generation.current++ }, [])
  const current = resolveResolvedConfig(props.config, props.defaultExpert)

  function read() {
    const { settingsScope, config, defaultExpert } = latest.current
    const snapshot = settingsScope?.getSnapshot()
    return {
      resolved: resolveResolvedConfig(snapshot?.value ?? config, defaultExpert),
      user: snapshot ? snapshot.user as ValueModeConfig | undefined : config,
    }
  }

  async function check(role?: Role, candidate?: ModelRouteSelection) {
    if (busy) return
    const id = ++generation.current
    setBusy(true)
    setNotice(undefined)
    let writing = false
    try {
      const result = await refreshCatalog(props.fetchModels)
      if (id !== generation.current) return
      setCatalog(result)
      if (!role || !candidate) return
      const { resolved, user } = read()
      if (!sameRoute(current[role], resolved[role]) || !sameRoute(candidate, catalogAdvice(resolved[role], result).candidate)) {
        setNotice('selectionStale')
        return
      }
      const before = user?.[role]
      writing = true
      await props.onChange({ [role]: candidate })
      if (id === generation.current) setChange({ role, before, after: candidate })
    } catch (error) {
      if (id !== generation.current) return
      if (!writing) setCatalog(undefined)
      setNotice(writing ? 'settingsSaveFailed' : failureAdvice(error))
    } finally {
      if (id === generation.current) setBusy(false)
    }
  }

  async function undo() {
    if (!change || busy) return
    const { role, before, after } = change
    const { resolved, user } = read()
    if (!sameRoute(resolved[role], after) || !sameRoute(user?.[role], after)) {
      setNotice('selectionStale')
      setChange(undefined)
      return
    }
    setBusy(true)
    try {
      await props.onChange({ [role]: before })
      setChange(undefined)
      setNotice('modelRestored')
    } catch { setNotice('settingsSaveFailed') }
    finally { setBusy(false) }
  }

  return <div className={picker.check} data-dsh-model-check="">
    <div className={picker.checkLine}>
      <button type="button" className={styles.button} disabled={busy} onClick={() => void check()}>
        {busy ? labels.checkingModels : catalog ? labels.refreshModels : labels.checkModels}
      </button>
      <span>{labels.checkScope}</span>
    </div>
    <div role="status">
      {notice && <div>{labels[notice]}</div>}
      {change && sameRoute(current[change.role], change.after) && <div className={picker.checkLine}>
        <span>{labels.modelChanged} · {formatValueModeModelLabel(change.after)}</span>
        <button type="button" className={styles.button} disabled={busy} onClick={() => void undo()}>{labels.undoModel}</button>
      </div>}
      {catalog && (['expert', 'executor'] as const).map(role => {
        const { message, candidate } = catalogAdvice(current[role], catalog)
        return <div className={picker.checkLine} key={role} data-dsh-model-check-role={role}>
          <span><strong>{labels[role === 'expert' ? 'expertModel' : 'executorModel']}</strong> · {labels[message]}</span>
          {candidate && <button type="button" className={styles.button} disabled={busy}
            onClick={() => void check(role, candidate)}>
            {message === 'missingEffort' ? labels.useAutomatic : `${labels.useCandidate} ${formatValueModeModelLabel(candidate)}`}
          </button>}
        </div>
      })}
    </div>
  </div>
}
