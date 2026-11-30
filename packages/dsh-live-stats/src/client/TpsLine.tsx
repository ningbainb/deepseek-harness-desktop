import { memo, useEffect, useRef, useState } from 'react'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { zh, type SettingsCardKey } from './locales.ts'
import styles from './TpsLine.module.css'
// Type-only: pulls the ui-conversation SlotMap merge (conversation.composer.dock).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'

/** Props supplied by the session-scoped composer dock. */
export interface TpsLineProps {
  useProjection: UseProjection
  t?: (key: SettingsCardKey) => string
}

/** Format throughput with one decimal below 100 tok/s. */
export function formatTokensPerSecond(value: number): string {
  return String(value < 100 ? Math.round(value * 10) / 10 : Math.round(value))
}

/** Format a token count using the compact units used by the DSH stats row. */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const absolute = Math.abs(value)
  if (absolute >= 1_000_000_000) return String(Math.round(value / 100_000_000) / 10) + 'B'
  if (absolute >= 1_000_000) return String(Math.round(value / 10_000) / 100) + 'M'
  if (absolute >= 1_000) return String(Math.round(value / 10) / 100) + 'K'
  return String(Math.round(value))
}

/** Format a current-session cost estimate for the compact line. */
export function formatEstimatedCost(value: number, currency = 'CNY'): string {
  const safeValue = Number.isFinite(value) && value >= 0 ? value : 0
  const symbol = currency === 'CNY' ? '¥' : currency + ' '
  return symbol + safeValue.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })
}

const STYLE = {
  boxSizing: 'border-box',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: '12px',
  fontVariantNumeric: 'tabular-nums',
  lineHeight: '20px',
  margin: '0 auto',
  maxWidth: 'var(--dsh-chat-content-width)',
  overflow: 'hidden',
  padding: '0 var(--dsh-composer-side-clearance)',
  textAlign: 'center',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  width: '100%',
} as const

export interface UsageCostLineProps {
  projection?: {
    uncachedInputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    estimatedCost?: number
    costCurrency?: string
  }
}

/** Render the current-session token buckets and estimated cost. */
export const UsageCostLine = memo(function UsageCostLine({ projection }: UsageCostLineProps) {
  if (projection?.estimatedCost === undefined) return null
  const inputTokens = projection.uncachedInputTokens
    + projection.cacheReadTokens
    + projection.cacheWriteTokens
  return (
    <div style={STYLE}>
      API ↑{formatCompactTokens(inputTokens)} ↓{formatCompactTokens(projection.outputTokens)}
      {' · '}≈{formatEstimatedCost(projection.estimatedCost, projection.costCurrency)}
    </div>
  )
})

const defaultTranslation = (key: SettingsCardKey): string => zh[key]
const validMeasurement = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value >= 0

const HOVER_CLOSE_DELAY_MS = 120

/** Native stats stay authoritative; desktop-only readings live in one disclosure. */
export const TpsLine = memo(function TpsLine({ useProjection, t = defaultTranslation }: TpsLineProps) {
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [nbfastStats, setNbfastStats] = useState<{ saved: number; files: number }>()
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => {
    if (hoverCloseTimer.current !== undefined) clearTimeout(hoverCloseTimer.current)
  }, [])

  const isOpen = pinned || hovered
  useEffect(() => {
    if (!isOpen || typeof fetch !== 'function') return
    const controller = new AbortController()
    const readState = (name: string) => fetch(`/api/${name}/state`, {
      cache: 'no-store',
      headers: { [`x-${name}`]: '1' },
      signal: controller.signal,
    })
    void readState('nbfast')
      .then(res => res.status === 404 ? readState('dsh-fast-ops') : res)
      .then(res => (res.ok ? res.json() : undefined))
      .then((data: { counters?: { denoiseTokensSaved?: number; spillTokensSaved?: number; filesReadInBatches?: number } } | undefined) => {
        if (controller.signal.aborted || !data?.counters) return
        const saved = Number(data.counters.denoiseTokensSaved ?? 0) + Number(data.counters.spillTokensSaved ?? 0)
        const files = Number(data.counters.filesReadInBatches ?? 0)
        if (saved > 0 || files > 0) setNbfastStats({ saved, files })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [isOpen])

  const projection = useProjection('liveTokenUsage')
  const rate = projection?.tokensPerSecond
  const peak = projection?.peakTokensPerSecond
  const cacheRead = projection?.cacheReadTokens ?? 0
  const cacheWrite = projection?.cacheWriteTokens ?? 0
  const input = projection === undefined ? 0 : projection.uncachedInputTokens
    + cacheRead + cacheWrite
  const output = projection?.outputTokens ?? 0
  // A zero initial projection is not evidence of a billed conversation.
  if (projection === undefined || !(input > 0 || output > 0 || validMeasurement(rate) || validMeasurement(peak))) return null
  const estimated = projection.estimated ? '~' : ''

  const handleMouseEnter = (): void => {
    if (hoverCloseTimer.current !== undefined) {
      clearTimeout(hoverCloseTimer.current)
      hoverCloseTimer.current = undefined
    }
    setHovered(true)
  }

  const handleMouseLeave = (): void => {
    if (hoverCloseTimer.current !== undefined) clearTimeout(hoverCloseTimer.current)
    hoverCloseTimer.current = setTimeout(() => {
      hoverCloseTimer.current = undefined
      setHovered(false)
    }, HOVER_CLOSE_DELAY_MS)
  }

  return (
    <details
      className={styles.root}
      open={isOpen}
      data-dsh-live-stats
      data-preview={hovered && !pinned ? 'hover' : undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <summary
        className={styles.summary}
        onClick={(event) => {
          event.preventDefault()
          setPinned((prev) => !prev)
        }}
      >
        {validMeasurement(projection.estimatedCost)
          ? `≈${formatEstimatedCost(projection.estimatedCost, projection.costCurrency)}`
          : t('stats.live')}
        {' · '}{t('stats.details')}
      </summary>
      <div className={styles.panel}>
        <dl className={styles.metrics}>
          <dt>{t('stats.input')}</dt><dd>{estimated}{formatCompactTokens(input)}</dd>
          <dt>{t('stats.output')}</dt><dd>{estimated}{formatCompactTokens(output)}</dd>
          {cacheRead > 0 && (
            <>
              <dt>{t('stats.cacheRead')}</dt>
              <dd>{estimated}{formatCompactTokens(cacheRead)}{input > 0 ? ` (${Math.round((cacheRead / input) * 100)}%)` : ''}</dd>
            </>
          )}
          {cacheWrite > 0 && (
            <>
              <dt>{t('stats.cacheWrite')}</dt>
              <dd>{estimated}{formatCompactTokens(cacheWrite)}</dd>
            </>
          )}
          {validMeasurement(rate) && <><dt>{t('stats.rolling')}</dt><dd>{formatTokensPerSecond(rate)} tok/s</dd></>}
          {validMeasurement(peak) && <><dt>{t('stats.peak')}</dt><dd>{formatTokensPerSecond(peak)} tok/s</dd></>}
          {nbfastStats && (nbfastStats.saved > 0 || nbfastStats.files > 0) && (
            <>
              <dt>{t('stats.nbfastSaved')}</dt>
              <dd>
                {[
                  nbfastStats.saved > 0 ? `~${formatCompactTokens(nbfastStats.saved)} tok` : '',
                  nbfastStats.files > 0 ? `${nbfastStats.files} ${t('stats.nbfastFiles')}` : '',
                ].filter(Boolean).join(' · ')}
              </dd>
            </>
          )}
        </dl>
        <p className={styles.note}>{t('stats.explanation')}</p>
      </div>
    </details>
  )
})

/** The official composer dock supplies the session projection and localized copy. */
export const TpsLineDockEntry = memo(function TpsLineDockEntry(props: PropsRuntime<'conversation.composer.dock'> & PropsLocale<'live-stats'>) {
  return <TpsLine useProjection={props.useProjection} t={props.t} />
})
