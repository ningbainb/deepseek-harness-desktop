import { RELAY_FEATURED_MODELS, type RelayConnection } from '../relay-protocol.ts'
import css from './relay-onboarding.module.css'

export function RelayFeaturedModels({ label, isZh }: { label: string; isZh: boolean }) {
  return <div className={css.featuredSection} data-relay-featured-models="true">
    <span className={css.featuredLabel}>{label}</span>
    <div className={css.featuredGrid}>
      {RELAY_FEATURED_MODELS.map(model => (
        <span key={model.id} className={css.modelChip} data-family={model.id.split('-')[0]}>
          <span className={css.modelChipName}>{model.name}</span>
          <span className={css.modelChipTag}>{isZh ? model.tagZh : model.tagEn}</span>
        </span>
      ))}
    </div>
  </div>
}

export function RelayProgress({ phase, label, isZh }: { phase: RelayConnection['phase']; label: string; isZh: boolean }) {
  const syncing = phase === 'connecting'
  return <div className={css.connectingBanner} data-phase={phase}>
    <div className={css.connectingHead}>
      <span className={css.connectingPulse} aria-hidden="true" />
      <p role="status" className={css.connectingMessage}>{label}</p>
    </div>
    <div className={css.connectingProgress} aria-hidden="true">
      <span data-active={syncing ? 'done' : 'true'}>{isZh ? '1. 浏览器登录授权' : '1. Browser sign-in'}</span>
      <svg className={css.connectingArrow} width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor"><path d="M1 7h11M8 3l4 4-4 4" /></svg>
      <span data-active={syncing ? 'true' : 'pending'}>{isZh ? '2. 验证并同步模型' : '2. Verify & sync models'}</span>
    </div>
  </div>
}

export function RelayLastSync({ at, label, isZh }: { at?: number; label: string; isZh: boolean }) {
  if (at === undefined) return null
  const instant = new Date(at)
  if (!Number.isFinite(instant.getTime())) return null
  return <time className={css.syncTime} dateTime={instant.toISOString()}>
    {label} {instant.toLocaleString(isZh ? 'zh-CN' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}
  </time>
}
