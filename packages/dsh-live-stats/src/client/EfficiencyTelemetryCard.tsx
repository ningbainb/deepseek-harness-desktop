import { useEffect, useState, type ReactElement } from 'react'
import { defaultUsageText, en, usageLabels, type UsageTranslator } from './locales.ts'
import css from './balance.module.css'

export interface EfficiencyStatsPayload {
  ok: true
  cache: {
    totalRequests: number
    totalInputTokens: number
    totalCacheReadTokens: number
    hitRatio: number
    prefixBustCount?: number
  }
  contextBudget?: {
    monitoredRequests: number
    elevatedCount: number
    criticalCount: number
    maxUtilization: number
    latestLevel: 'normal' | 'elevated' | 'critical'
    capabilities?: {
      known: number
      vision: number
      failed: number
      restoredLookups: number
      delayedRequests: number
    }
  }
  loopGuard: {
    blockedReads: number
    blockedRetries: number
    blockedDelegations: number
    compactedResults?: number
    removedBytes?: number
  }
  workflows: {
    armed: number
    total: number
    recentTriggerCount: number
  }
}

function isZh(): boolean {
  return typeof document === 'undefined' || !document.documentElement.lang.toLowerCase().startsWith('en')
}

export function EfficiencyTelemetryCard({ refreshKey = 0, t }: { refreshKey?: number; t?: UsageTranslator }): ReactElement | null {
  const [data, setData] = useState<EfficiencyStatsPayload | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/dsh-desktop-compat/efficiency-stats', { signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        if (!res.ok) return
        const body = await res.json() as Partial<EfficiencyStatsPayload>
        if (!controller.signal.aborted && body?.ok === true && body.cache && body.loopGuard && body.workflows) {
          setData(body as EfficiencyStatsPayload)
        }
      })
      .catch(() => {})
    return () => { controller.abort() }
  }, [refreshKey])

  if (!data) return null
  const { locale, tokens: formatTokens } = usageLabels(t ?? (isZh() ? defaultUsageText : key => en[key]))
  const zh = locale === 'zh-CN'
  const hasReqs = data.cache.totalRequests > 0
  const prefixBustCount = data.cache.prefixBustCount ?? 0
  const hitLabel = hasReqs ? `${Math.round(data.cache.hitRatio * 100)}%` : (zh ? '待积累' : 'Idle')
  const guardTotal = data.loopGuard.blockedReads + data.loopGuard.blockedRetries + data.loopGuard.blockedDelegations
  const pressure = data.contextBudget?.latestLevel
  const capabilities = data.contextBudget?.capabilities
  const summary: string[] = []
  if (capabilities) {
    const { known, vision, failed, restoredLookups, delayedRequests } = capabilities
    if (known) summary.push(zh ? `已识别 ${known} 个模型，${vision} 个支持图片` : `${known} models detected, ${vision} with image input`)
    if (failed) summary.push(zh ? `${failed} 个模型待重新检测` : `${failed} awaiting recheck`)
    if (restoredLookups) summary.push(zh ? `已恢复 ${restoredLookups} 次能力查询` : `${restoredLookups} lookups recovered`)
    if (delayedRequests) summary.push(zh ? `按服务商限流提示错峰 ${delayedRequests} 次` : `${delayedRequests} requests paced by provider limits`)
  }
  if (data.loopGuard.compactedResults && data.loopGuard.removedBytes) {
    const bytes = data.loopGuard.removedBytes.toLocaleString()
    summary.push(zh
      ? `${data.loopGuard.compactedResults} 次工具返回精简了 ${bytes} 字节`
      : `${bytes} bytes removed from ${data.loopGuard.compactedResults} tool results`)
  }

  return (
    <section
      className={css.efficiencyWrap}
      data-dsh-efficiency-telemetry="true"
      aria-label={zh ? '省流与防护概览' : 'Efficiency & protection overview'}
    >
      <div className={css.efficiencyStrip}>
        <div
          className={css.efficiencyCell}
          title={zh ? '自动复用历史对话前缀，减少重复 Token 消耗' : 'Reuses stable prompt prefixes to reduce token spend'}
        >
          <span className={css.efficiencyLabelRow}>
            <svg className={css.efficiencyIcon} width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 2 4.5 9h4l-1 5 5-7h-4l1-5Z" />
            </svg>
            <span className={css.metricLabel}>{zh ? '对话缓存省流' : 'Prompt cache savings'}</span>
          </span>
          <span className={css.efficiencyValue}>{hitLabel}</span>
          <span className={css.metricSub}>
            {hasReqs
              ? (zh
                ? `已复用 ${formatTokens(data.cache.totalCacheReadTokens)} · ${data.cache.totalRequests} 次请求${prefixBustCount > 0 ? ` · 前缀变更 ${prefixBustCount} 次` : ''}`
                : `${formatTokens(data.cache.totalCacheReadTokens)} reused · ${data.cache.totalRequests} reqs${prefixBustCount > 0 ? ` · ${prefixBustCount} prefix resets` : ''}`)
              : (zh ? '开始对话后自动复用历史上下文省费' : 'Automatically saves tokens once you start chatting')}
          </span>
        </div>
        <div
          className={css.efficiencyCell}
          title={zh ? '自动拦截重复读取同一文件、连续相同报错或重复派发子任务' : 'Stops repetitive file reads, failing retries, and duplicate subagent calls'}
        >
          <span className={css.efficiencyLabelRow}>
            <svg className={css.efficiencyIcon} width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 2.2 13 4v3.8c0 3-2 5.1-5 6-3-.9-5-3-5-6V4l5-1.8Z" />
            </svg>
            <span className={css.metricLabel}>{zh ? '重复操作防护' : 'Loop protection'}</span>
          </span>
          <span className={css.efficiencyValueRow}>
            <span className={css.efficiencyStatusDot} data-active="true" aria-hidden="true" />
            <span className={css.efficiencyValue}>{guardTotal > 0 ? (zh ? `已拦截 ${guardTotal} 次` : `${guardTotal} saved`) : (zh ? '守护中' : 'Active')}</span>
          </span>
          <span className={css.metricSub}>
            {guardTotal > 0
              ? (zh
                ? `重复读 ${data.loopGuard.blockedReads} · 重复失败 ${data.loopGuard.blockedRetries} · 重复派发 ${data.loopGuard.blockedDelegations}`
                : `reads ${data.loopGuard.blockedReads} · retries ${data.loopGuard.blockedRetries} · spawns ${data.loopGuard.blockedDelegations}`)
              : (zh ? '自动防死循环与无效消耗，暂未触发异常' : 'Guarding against loops and redundant tool calls')}
          </span>
        </div>
        <div
          className={css.efficiencyCell}
          title={zh ? '在任务看板设置的定时、目录变化或网页更新自动规则' : 'Scheduled, folder-watch, or web-watch automations set in Task Board'}
        >
          <span className={css.efficiencyLabelRow}>
            <svg className={css.efficiencyIcon} width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" />
              <path d="M8 5v3.2l2.1 1.4" />
            </svg>
            <span className={css.metricLabel}>{zh ? '自动工作流' : 'Smart workflows'}</span>
          </span>
          <span className={css.efficiencyValueRow}>
            {data.workflows.armed > 0 && <span className={css.efficiencyStatusDot} data-active="true" aria-hidden="true" />}
            <span className={css.efficiencyValue}>{zh ? `${data.workflows.armed} 条运行中` : `${data.workflows.armed} active`}</span>
          </span>
          <span className={css.metricSub}>
            {data.workflows.total > 0
              ? (zh
                ? `共 ${data.workflows.total} 条规则 · 累计触发 ${data.workflows.recentTriggerCount} 次`
                : `${data.workflows.total} total · ${data.workflows.recentTriggerCount} triggers`)
              : (zh ? '可在「任务看板」一键开启定时或监听规则' : 'Enable schedules or watchers in Task Board')}
          </span>
        </div>
      </div>
      {summary.length > 0 && <p className={css.efficiencyHint} data-dsh-model-health="true">
        {zh ? '本次运行' : 'This run'} · {summary.join(' · ')}
      </p>}
      {(pressure === 'elevated' || pressure === 'critical') && (
        <p className={css.efficiencyHint} role="status">
          {zh
            ? `当前上下文负载较高（峰值 ${Math.round((data.contextBudget?.maxUtilization ?? 0) * 100)}%），可在新任务时新建会话以保持响应流畅和更省费用。`
            : `High context usage detected (peak ${Math.round((data.contextBudget?.maxUtilization ?? 0) * 100)}%). Start a fresh chat for new topics to keep responses fast and economical.`}
        </p>
      )}
    </section>
  )
}
