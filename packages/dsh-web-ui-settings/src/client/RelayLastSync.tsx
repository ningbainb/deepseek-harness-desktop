import css from './relay-onboarding.module.css'

export function RelayLastSync({ at, label, isZh }: { at?: number; label: string; isZh: boolean }) {
  if (at === undefined) return null
  const instant = new Date(at)
  if (!Number.isFinite(instant.getTime())) return null
  return <time className={css.syncTime} dateTime={instant.toISOString()}>
    {label} {instant.toLocaleString(isZh ? 'zh-CN' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}
  </time>
}
