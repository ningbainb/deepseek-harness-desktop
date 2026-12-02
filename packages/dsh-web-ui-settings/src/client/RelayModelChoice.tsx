import { useState } from 'react'
import { Button, type ConfigForm } from './settings-sdk-adapter.ts'
import { RELAY_PROVIDER_ID, type RelayModelView } from '../relay-protocol.ts'
import type { RelayLocaleKey } from './locales.ts'
import css from './relay-onboarding.module.css'

export type DefaultModel = { provider?: string; model?: string }
export type DefaultModelScope = {
  getSnapshot(): { value: DefaultModel | undefined; status: 'loading' | 'ready' | 'unavailable'; writable?: boolean; revision?: number }
  subscribe(listener: () => void): () => void
  mutate?: ConfigForm<DefaultModel>['mutate']
}

export function RelayModelChoice({ models, scope, snapshot, t, buttonSize = 'md' }: {
  buttonSize?: 'md' | 'sm'
  models: readonly RelayModelView[]
  scope?: DefaultModelScope
  snapshot?: ReturnType<DefaultModelScope['getSnapshot']>
  t: (key: RelayLocaleKey) => string
}) {
  const [choice, setChoice] = useState<{ id: string; revision?: number }>()
  const [result, setResult] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const currentId = snapshot?.value?.provider === RELAY_PROVIDER_ID ? snapshot.value.model : undefined
  const selectedId = choice?.id ?? currentId
  const listed = models.some(model => model.id === selectedId)
  const writable = snapshot?.status === 'ready' && snapshot.writable && scope?.mutate !== undefined
  const canApply = writable && listed && choice?.revision !== undefined && choice.id !== currentId && (result === 'idle' || result === 'failed')
  const apply = async () => {
    if (!canApply || !choice || !scope?.mutate) return
    setResult('saving')
    try {
      const accepted = await scope.mutate([
        { op: 'set', path: ['provider'], value: RELAY_PROVIDER_ID },
        { op: 'set', path: ['model'], value: choice.id },
        { op: 'unset', path: ['reasoningEffort'] },
      ], choice.revision)
      if (accepted) { setResult('saved'); return }
    } catch { /* The user's choice remains available for an explicit retry. */ }
    setChoice({ id: choice.id, revision: scope.getSnapshot().revision })
    setResult('failed')
  }
  return <div className={`${css.form} ${css.modelChoicePanel}`}>
    <label className={css.label}>{t('models')}
      <select className={`${css.input} ${css.modelSelect}`} size={Math.min(5, Math.max(2, models.length))}
        autoFocus value={listed ? selectedId : ''} disabled={result === 'saving'} onChange={event => {
          setChoice({ id: event.currentTarget.value, revision: snapshot?.revision })
          setResult('idle')
        }}>
        <option value="" disabled hidden>{t('chooseModel')}</option>
        {models.map(model => <option key={model.id} value={model.id} title={model.id}>{model.name}</option>)}
      </select>
    </label>
    {writable
      ? <div className={css.actions}><Button type="button" size={buttonSize} variant="primary" disabled={!canApply}
          onClick={() => { void apply() }}>{t('applyDefaultModel')}</Button></div>
      : <p className={css.muted}>{t('chooseInChat')}</p>}
    {result === 'failed' && <p className={css.error} role="alert">{t('defaultSaveFailed')}</p>}
    {result === 'saved' && <p className={css.success} role="status">{t('defaultSaved')}</p>}
  </div>
}
