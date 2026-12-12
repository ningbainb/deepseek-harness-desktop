import React, { useState } from 'react'
import type { DailyUsageRecord } from '../ledger-store.ts'
import { formatCost } from './format.ts'
import { defaultUsageText, usageLabels, type UsageTranslator } from './locales.ts'
import styles from './balance.module.css'

export interface UsageTrendChartProps {
  records: DailyUsageRecord[]
  t?: UsageTranslator
}

/** Keep a single tab stop per chart and let the arrow keys follow dates in DOM order. */
export function navigateUsageDay(event: React.KeyboardEvent<SVGElement>, dismiss: () => void) {
  if (event.key === 'Escape') { dismiss(); return }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  const day = event.currentTarget
  const next = event.key === 'ArrowLeft' ? day.previousElementSibling : day.nextElementSibling
  if (next instanceof SVGElement && next.hasAttribute('tabindex')) next.focus()
}

export const UsageTrendChart: React.FC<UsageTrendChartProps> = ({ records, t = defaultUsageText }) => {
  const [hoveredRec, setHoveredRec] = useState<{ rec: DailyUsageRecord; x: number; y: number } | null>(null)
  const { tokens, tokenLabel } = usageLabels(t)
  const reference = (amount: number) => `${t('chart.reference')} ¥${formatCost(amount)}`

  const height = 130
  const width = 640
  const padBottom = 22
  const chartHeight = height - padBottom
  const barWidth = 12
  const gap = (width - 40) / Math.max(records.length, 1)

  const maxTokens = Math.max(...records.map((r) => r.totalTokens), 1000)

  return (
    <div className={styles.chartCard}>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="18" y1="20" x2="18" y2="10"></line>
            <line x1="12" y1="20" x2="12" y2="4"></line>
            <line x1="6" y1="20" x2="6" y2="14"></line>
          </svg>
          {t('chart.trend')}
        </div>
        <div className={styles.chartLegend}>
          <span className={styles.legendItem}><span className={styles.dot} style={{ background: 'var(--dsw-alias-state-business-primary, #3b82f6)' }} />{t('chart.input')}</span>
          <span className={styles.legendItem}><span className={styles.dot} style={{ background: 'var(--dsw-alias-state-warn-primary, #f59e0b)' }} />{t('chart.output')}</span>
          <span className={styles.legendItem}><span className={styles.dot} style={{ background: 'var(--dsw-alias-state-success-primary, #10b981)' }} />{t('chart.cache')}</span>
        </div>
      </div>

      <div className={styles.chartContainer}>
        <svg viewBox={`0 0 ${width} ${height}`} className={styles.trendSvg}
          role="group" aria-label={`${t('chart.trend')} · ${t('chart.navigate')}`}>
          {/* Baseline */}
          <line x1="10" y1={chartHeight} x2={width - 10} y2={chartHeight} stroke="var(--dsw-alias-border-l1)" strokeWidth="1" />

          {records.map((rec, i) => {
            const x = 20 + i * gap
            const totalH = (rec.totalTokens / maxTokens) * (chartHeight - 15)
            const inH = (rec.inputTokens / maxTokens) * (chartHeight - 15)
            const outH = (rec.outputTokens / maxTokens) * (chartHeight - 15)
            const cacheH = ((rec.cacheReadTokens + rec.cacheWriteTokens) / maxTokens) * (chartHeight - 15)

            const showDate = i % 5 === 0 || i === records.length - 1
            const show = (e: React.SyntheticEvent<SVGGElement>) => {
              const rect = e.currentTarget.getBoundingClientRect()
              setHoveredRec({ rec, x: rect.left + rect.width / 2, y: rect.top - 8 })
            }
            const hide = () => setHoveredRec(null)

            return (
              <g key={rec.date} role="img" tabIndex={i === records.length - 1 ? 0 : -1}
                aria-label={[
                  rec.date, tokenLabel(rec.totalTokens, true),
                  `${t('chart.input')} ${rec.inputTokens}`, `${t('chart.output')} ${rec.outputTokens}`,
                  `${t('stats.cacheRead')} ${rec.cacheReadTokens}`, `${t('stats.cacheWrite')} ${rec.cacheWriteTokens}`,
                  rec.estimatedCost > 0 ? reference(rec.estimatedCost) : '',
                ].filter(Boolean).join(' · ')}
                onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}
                onKeyDown={event => navigateUsageDay(event, hide)}
              >
                {/* Background placeholder bar */}
                <rect
                  x={x}
                  y={10}
                  width={barWidth}
                  height={chartHeight - 10}
                  fill="transparent"
                  className={styles.barHoverZone}
                />

                {rec.totalTokens === 0 ? (
                  <rect
                    x={x}
                    y={chartHeight - 2}
                    width={barWidth}
                    height={2}
                    rx={1}
                    fill="var(--dsw-alias-bg-layer-3, rgba(128, 128, 128, 0.15))"
                  />
                ) : (
                  <>
                    {/* Cache Tokens */}
                    <rect
                      x={x}
                      y={chartHeight - totalH}
                      width={barWidth}
                      height={cacheH}
                      rx={2}
                      fill="var(--dsw-alias-state-success-primary, #10b981)"
                      className={styles.barRect}
                    />
                    {/* Input Tokens */}
                    <rect
                      x={x}
                      y={chartHeight - inH - outH}
                      width={barWidth}
                      height={inH}
                      rx={2}
                      fill="var(--dsw-alias-state-business-primary, #3b82f6)"
                      className={styles.barRect}
                    />
                    {/* Output Tokens */}
                    <rect
                      x={x}
                      y={chartHeight - outH}
                      width={barWidth}
                      height={outH}
                      rx={2}
                      fill="var(--dsw-alias-state-warn-primary, #f59e0b)"
                      className={styles.barRect}
                    />
                  </>
                )}

                {showDate && (
                  <text
                    x={x + barWidth / 2}
                    y={height - 4}
                    textAnchor="middle"
                    className={styles.svgDateText}
                  >
                    {rec.date.slice(5)}
                  </text>
                )}
              </g>
            )
          })}
        </svg>

        {hoveredRec && (
          <div
            className={styles.tooltip}
            role="tooltip"
            style={{
              position: 'fixed',
              left: `${hoveredRec.x}px`,
              top: `${hoveredRec.y}px`,
              transform: 'translate(-50%, -100%)',
              zIndex: 9999,
              pointerEvents: 'none',
            }}
          >
            <div className={styles.tooltipDate}>{hoveredRec.rec.date}</div>
            <div className={styles.tooltipRow}>
              <span>{t('chart.total')}</span>
              <strong title={tokenLabel(hoveredRec.rec.totalTokens, true)}>
                {tokens(hoveredRec.rec.totalTokens)}
              </strong>
            </div>
            <div className={styles.tooltipDetail}>
              <div>{t('chart.input')} {tokens(hoveredRec.rec.inputTokens)}</div>
              <div>{t('chart.output')} {tokens(hoveredRec.rec.outputTokens)}</div>
            </div>
            <div className={styles.tooltipDetail}>
              <div>{t('stats.cacheRead')} {tokens(hoveredRec.rec.cacheReadTokens)}</div>
              <div>{t('stats.cacheWrite')} {tokens(hoveredRec.rec.cacheWriteTokens)}</div>
            </div>
            {hoveredRec.rec.estimatedCost > 0 && (
              <div className={styles.tooltipCost}>
                {reference(hoveredRec.rec.estimatedCost)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
