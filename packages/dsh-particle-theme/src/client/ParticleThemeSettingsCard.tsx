import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm as SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { PluginSettingsCard } from './PluginSettingsCard.tsx'
import {
  booleanField,
  CardForm,
  numberField,
  type CardActions,
  type CardShell,
  type FieldState,
} from './settings-form.ts'
import controlsCss from './particle-controls.module.css'

export interface ParticleThemeSettings {
  enabled?: boolean
  density?: number
  opacity?: number
  speed?: number
}

export interface ParticleThemeSettingsCardState extends CardShell {
  enabled: FieldState
  density: FieldState
  opacity: FieldState
  speed: FieldState
}

export interface ParticleThemeSettingsCardFace extends CardActions {
  hooks: { particleThemeSettingsCard: SnapshotStore<ParticleThemeSettingsCardState> }
}

export class ParticleThemeSettingsCardController {
  private readonly form: CardForm<ParticleThemeSettings>
  private readonly store: SnapshotStore<ParticleThemeSettingsCardState>

  constructor(scope: SettingsScope<ParticleThemeSettings>) {
    this.form = new CardForm(scope, [
      booleanField('enabled'),
      numberField('density', { min: 0.35 }),
      numberField('opacity', { min: 0.08 }),
      numberField('speed', { min: 0.4 }),
    ])
    this.store = this.form.bind(() => ({
      ...this.form.shell(),
      enabled: this.form.field('enabled'),
      density: this.form.field('density'),
      opacity: this.form.field('opacity'),
      speed: this.form.field('speed'),
    }))
  }

  inject(): ParticleThemeSettingsCardFace {
    return { hooks: { particleThemeSettingsCard: this.store }, ...this.form.actions() }
  }
}

export type ParticleThemeSettingsCardProps =
  PropsRuntime<'web-ui.plugin.item'>
  & PropsLocale<'particle-theme'>
  & InjectFace<ParticleThemeSettingsCardFace>

function SliderField({
  id, label, hint, state, min, max, step, fallback, formatValue, disabled, overriddenLabel, resetLabel, onEdit, onReset,
}: {
  id: string
  label: string
  hint: string
  state: FieldState
  min: number
  max: number
  step: number
  fallback: number
  formatValue: (value: number) => string
  disabled: boolean
  overriddenLabel: string
  resetLabel: string
  onEdit: (text: string) => void
  onReset: () => void
}) {
  const parsed = Number(state.text)
  const numeric = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
  return (
    <div className={controlsCss.sliderField}>
      <div className={controlsCss.sliderHead}>
        <div className={controlsCss.sliderHeadLeft}>
          <label className={controlsCss.label} htmlFor={id}>{label}</label>
          {state.overridden && (
            <span className={controlsCss.badges}>
              <span className={controlsCss.badge}>{overriddenLabel}</span>
              <button type="button" className={controlsCss.reset} disabled={disabled} onClick={onReset}>{resetLabel}</button>
            </span>
          )}
        </div>
        <span className={controlsCss.sliderValue}>{formatValue(numeric)}</span>
      </div>
      <input
        id={id}
        type="range"
        className={controlsCss.slider}
        min={min}
        max={max}
        step={step}
        value={numeric}
        disabled={disabled}
        onChange={event => { onEdit(event.currentTarget.value) }}
      />
      <p className={controlsCss.hint}>{hint}</p>
    </div>
  )
}

export function ParticleThemeSettingsCard(props: ParticleThemeSettingsCardProps) {
  const { t } = props
  const state = props.useParticleThemeSettingsCard((snapshot: ParticleThemeSettingsCardState) => snapshot)
  const disabled = !state.writable
  const enabledChecked = state.enabled.text === 'true'
  return (
    <PluginSettingsCard
      t={t}
      titleKey="settings.title"
      descriptionKey="settings.description"
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      <label className={controlsCss.toggleRow} htmlFor="settings-particle-theme-enabled">
        <span className={controlsCss.toggleCopy}>
          <span className={controlsCss.toggleTitleRow}>
            <span className={controlsCss.label}>{t('settings.enabled')}</span>
            {state.enabled.overridden && (
              <span className={controlsCss.badges}>
                <span className={controlsCss.badge}>{t('settings.overridden')}</span>
                <button
                  type="button"
                  className={controlsCss.reset}
                  disabled={disabled}
                  onClick={event => { event.preventDefault(); props.resetField('enabled') }}
                >
                  {t('settings.reset')}
                </button>
              </span>
            )}
          </span>
          <span className={controlsCss.hint}>{t('settings.enabledHint')}</span>
        </span>
        <input
          id="settings-particle-theme-enabled"
          type="checkbox"
          className={controlsCss.pillSwitch}
          aria-label={t('settings.enabled')}
          checked={enabledChecked}
          disabled={disabled}
          onChange={event => { props.edit('enabled', event.currentTarget.checked ? 'true' : 'false') }}
        />
      </label>
      <SliderField
        id="settings-particle-theme-density"
        label={t('settings.density')}
        hint={t('settings.densityHint')}
        state={state.density}
        min={0.35}
        max={1.5}
        step={0.05}
        fallback={1}
        formatValue={v => `${v.toFixed(2)}×`}
        disabled={disabled}
        overriddenLabel={t('settings.overridden')}
        resetLabel={t('settings.reset')}
        onEdit={text => { props.edit('density', text) }}
        onReset={() => { props.resetField('density') }}
      />
      <SliderField
        id="settings-particle-theme-opacity"
        label={t('settings.opacity')}
        hint={t('settings.opacityHint')}
        state={state.opacity}
        min={0.08}
        max={0.55}
        step={0.01}
        fallback={0.26}
        formatValue={v => `${Math.round(v * 100)}%`}
        disabled={disabled}
        overriddenLabel={t('settings.overridden')}
        resetLabel={t('settings.reset')}
        onEdit={text => { props.edit('opacity', text) }}
        onReset={() => { props.resetField('opacity') }}
      />
      <SliderField
        id="settings-particle-theme-speed"
        label={t('settings.speed')}
        hint={t('settings.speedHint')}
        state={state.speed}
        min={0.4}
        max={1.6}
        step={0.05}
        fallback={1}
        formatValue={v => `${v.toFixed(2)}×`}
        disabled={disabled}
        overriddenLabel={t('settings.overridden')}
        resetLabel={t('settings.reset')}
        onEdit={text => { props.edit('speed', text) }}
        onReset={() => { props.resetField('speed') }}
      />
    </PluginSettingsCard>
  )
}
