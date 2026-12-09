import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { getScreenshotBridge, type ScreenshotBridge } from './desktop-screenshot.ts'
import styles from './styles/screenshot.module.css'

const DEFAULT_SCREENSHOT_ACCELERATOR = 'Alt+Shift+S'

function formatShortcutDisplay(accelerator: string, platform?: string): string {
  if (!accelerator) return ''
  const darwin = platform === 'darwin'
  return accelerator
    .split('+')
    .map(part => {
      if (part === 'CommandOrControl') return darwin ? 'Cmd' : 'Ctrl'
      if (part === 'Control') return 'Ctrl'
      if (part === 'Alt') return darwin ? 'Option' : 'Alt'
      if (part === 'Super') return darwin ? 'Cmd' : 'Win'
      return part
    })
    .join('+')
}

function toAriaKeyShortcuts(accelerator: string, platform?: string): string | undefined {
  if (!accelerator) return undefined
  const darwin = platform === 'darwin'
  return accelerator
    .split('+')
    .map(part => {
      if (part === 'CommandOrControl') return darwin ? 'Meta' : 'Control'
      if (part === 'Super') return 'Meta'
      return part
    })
    .join('+')
}

export function ScreenshotButton({ t, platform, bridge, startScreenshot }: PropsLocale<'aionui-panel'> & {
  platform?: string
  bridge?: Pick<ScreenshotBridge, 'getScreenshotShortcut' | 'onScreenshotShortcutChanged'>
  startScreenshot(): void
}) {
  const [accelerator, setAccelerator] = useState<string>(DEFAULT_SCREENSHOT_ACCELERATOR)

  useEffect(() => {
    const activeBridge = bridge ?? getScreenshotBridge()
    if (!activeBridge) return
    let mounted = true
    if (typeof activeBridge.getScreenshotShortcut === 'function') {
      void activeBridge.getScreenshotShortcut()
        .then(state => {
          if (mounted && typeof state?.shortcut === 'string') setAccelerator(state.shortcut)
        })
        .catch(() => {})
    }
    const unsubscribe = typeof activeBridge.onScreenshotShortcutChanged === 'function'
      ? activeBridge.onScreenshotShortcutChanged(state => {
          if (mounted && typeof state?.shortcut === 'string') setAccelerator(state.shortcut)
        })
      : undefined
    return () => {
      mounted = false
      unsubscribe?.()
    }
  }, [bridge])

  const shortcut = formatShortcutDisplay(accelerator, platform)
  const ariaShortcuts = toAriaKeyShortcuts(accelerator, platform)
  const tip = shortcut ? `${t('screenshot.select')} (${shortcut})` : t('screenshot.select')

  return <button type="button" className={styles.button} data-dsh-region-screenshot
    aria-label={t('screenshot.select')} aria-keyshortcuts={ariaShortcuts}
    data-tooltip={tip} onClick={startScreenshot}>
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" width="15" height="15"
      stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5.5 2.5H4A1.5 1.5 0 0 0 2.5 4v1.5M10.5 2.5H12A1.5 1.5 0 0 1 13.5 4v1.5M2.5 10.5V12A1.5 1.5 0 0 0 4 13.5h1.5M13.5 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-1.5" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  </button>
}
