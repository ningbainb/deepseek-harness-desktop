import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import styles from './styles/screenshot.module.css'

export function ScreenshotButton({ t, platform, startScreenshot }: PropsLocale<'aionui-panel'> & {
  platform?: string
  startScreenshot(): void
}) {
  const modifier = platform === 'darwin' ? 'Meta' : 'Control'
  const shortcut = platform === 'darwin' ? 'Cmd+Option+Shift+4' : 'Ctrl+Alt+Shift+4'
  const tip = `${t('screenshot.select')} (${shortcut})`
  return <button type="button" className={styles.button} data-dsh-region-screenshot
    aria-label={t('screenshot.select')} aria-keyshortcuts={modifier + '+Alt+Shift+4'}
    data-tooltip={tip} onClick={startScreenshot}>
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" width="15" height="15"
      stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5.5 2.5H4A1.5 1.5 0 0 0 2.5 4v1.5M10.5 2.5H12A1.5 1.5 0 0 1 13.5 4v1.5M2.5 10.5V12A1.5 1.5 0 0 0 4 13.5h1.5M13.5 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-1.5" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  </button>
}
