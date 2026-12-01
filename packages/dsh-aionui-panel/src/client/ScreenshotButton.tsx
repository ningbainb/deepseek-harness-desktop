import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import styles from './styles/screenshot.module.css'

export function ScreenshotButton({ t, platform, startScreenshot }: PropsLocale<'aionui-panel'> & {
  platform?: string
  startScreenshot(): void
}) {
  const modifier = platform === 'darwin' ? 'Meta' : 'Control'
  const shortcut = platform === 'darwin' ? 'Cmd+Option+Shift+4' : 'Ctrl+Alt+Shift+4'
  return <button type="button" className={styles.button} data-dsh-region-screenshot
    aria-label={t('screenshot.select')} aria-keyshortcuts={modifier + '+Alt+Shift+4'}
    title={t('screenshot.select') + ' (' + shortcut + ')'} onClick={startScreenshot}>
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" width="17" height="17"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 3H4a1 1 0 0 0-1 1v3m10-4h3a1 1 0 0 1 1 1v3M3 13v3a1 1 0 0 0 1 1h3m6 0h3a1 1 0 0 0 1-1v-3M7 8h6v4H7z" />
    </svg>
  </button>
}
