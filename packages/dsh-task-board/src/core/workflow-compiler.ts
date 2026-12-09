/**
 * Deterministic Pilot Workflow Compiler: turns natural-language user intent
 * (Chinese or English) into a validated WorkflowDefinition covering trigger
 * conditions (cron / folder-change / web-change / task-state / manual),
 * execution budgets, approval gates, and failure recovery rules — with zero
 * model calls.
 */
import { isValidCron } from './schedule.ts'
import type {
  WorkflowApprovalMode,
  WorkflowBudgetSpec,
  WorkflowDefinition,
  WorkflowRecoverySpec,
  WorkflowTriggerSpec,
} from './tasks.ts'

export interface CompiledPilotWorkflow {
  title: string
  description: string
  prompt: string
  scheduleCron?: string
  workflow: WorkflowDefinition
  previewLines: string[]
  warnings: string[]
}

export interface CompileWorkflowOptions {
  now?: number
  locale?: 'zh' | 'en'
}

const EXPLICIT_CRON_RE = /\b([0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+)\b/u
const HTTPS_URL_RE = /https:\/\/[^\s"'`<>()[\]，。；！]+/iu
const FOLDER_PREFIX_RE = /["'`]?([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)["'`]?\s*(?:目录|文件夹|路径|folder|directory)\b/iu
const FOLDER_AFTER_QUOTED_RE = /(?:目录|文件夹|路径|folder|directory|path|dir)\s*(?:[:：=]\s*["'`]?|["'`])([A-Za-z0-9._\u4e00-\u9fff/-]{1,200})["'`]?/iu
const FOLDER_AFTER_ASCII_RE = /(?:目录|文件夹|路径|folder|directory|path|dir)\s+([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)/iu

function extractFolderPath(text: string): string | undefined {
  const candidate = FOLDER_PREFIX_RE.exec(text)?.[1]
    ?? FOLDER_AFTER_QUOTED_RE.exec(text)?.[1]
    ?? FOLDER_AFTER_ASCII_RE.exec(text)?.[1]
  if (!candidate || /^https?:/iu.test(candidate)) return undefined
  if (/^(?:变化|变更|新增|更新|修改|发生|出现)/u.test(candidate)) return undefined
  return candidate
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function parseTrigger(text: string): { trigger: WorkflowTriggerSpec; scheduleCron?: string; warnings: string[] } {
  const warnings: string[] = []
  const trimmed = text.trim()

  // 1. Webpage change trigger
  const urlMatch = HTTPS_URL_RE.exec(trimmed)
  if (urlMatch && /(?:网页|网站|页面|链接|监控|变化|更新|watch|monitor|webpage|website|url|changes?)/iu.test(trimmed)) {
    const minMatch = /(?:每|every\s*)(\d+)\s*(?:分钟|min(?:ute)?s?)/iu.exec(trimmed)
    const hrMatch = /(?:每|every\s*)(\d+)\s*(?:小时|h(?:our)?s?)/iu.exec(trimmed)
    const intervalMinutes = minMatch
      ? clampInt(Number(minMatch[1]), 15, 10_080)
      : hrMatch
        ? clampInt(Number(hrMatch[1]) * 60, 15, 10_080)
        : 60
    return {
      trigger: { kind: 'web-change', url: urlMatch[0], intervalMinutes },
      warnings,
    }
  }

  // 2. Folder / file change trigger
  if (/(?:当|如果|每当|监控|监听|when|whenever|watch)\s*.*?(?:文件夹|目录|文件|folder|directory|files?)\s*.*?(?:变化|变更|新增|更新|出现|修改|change|added|updated|created|modified)/iu.test(trimmed)) {
    const folderPath = extractFolderPath(trimmed)
    if (!folderPath) warnings.push('未识别到具体工作区目录，请在保存前填写目标相对路径。')
    return {
      trigger: { kind: 'folder-change', ...(folderPath ? { folderPath } : {}) },
      warnings,
    }
  }

  // 3. Task state trigger
  if (/(?:当|如果|每当|when|after)\s*.*?(?:任务|task)\s*.*?(?:完成|成功|失败|报错|done|succeeds?|completed?|fails?|failed)/iu.test(trimmed)) {
    const failed = /(?:失败|报错|fails?|failed)/iu.test(trimmed)
    const idMatch = /(?:任务|task)\s*[#:]?\s*([a-z0-9][a-z0-9._-]{2,64})/iu.exec(trimmed)
    return {
      trigger: {
        kind: 'task-state',
        sourceTaskId: idMatch?.[1] ?? '*',
        onTaskState: failed ? 'failed' : 'done',
      },
      warnings,
    }
  }

  // 4. Cron trigger (explicit 5-field cron or natural language schedule)
  const explicitCron = EXPLICIT_CRON_RE.exec(trimmed)
  if (explicitCron && isValidCron(explicitCron[1])) {
    return { trigger: { kind: 'cron', cron: explicitCron[1] }, scheduleCron: explicitCron[1], warnings }
  }

  const everyMin = /(?:每|every\s*)(\d+)\s*(?:分钟|min(?:ute)?s?)/iu.exec(trimmed)
  if (everyMin) {
    const mins = clampInt(Number(everyMin[1]), 5, 59)
    const cron = `*/${mins} * * * *`
    return { trigger: { kind: 'cron', cron }, scheduleCron: cron, warnings }
  }

  if (/(?:每小时|hourly|every\s+hour)/iu.test(trimmed)) {
    const cron = '0 * * * *'
    return { trigger: { kind: 'cron', cron }, scheduleCron: cron, warnings }
  }

  const weeklyZh = /每周([一二三四五六日天])\s*(?:(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2})?)?/u.exec(trimmed)
  if (weeklyZh) {
    const dayMap: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }
    const dow = dayMap[weeklyZh[1]] ?? 1
    const hour = weeklyZh[2] ? clampInt(Number(weeklyZh[2]), 0, 23) : 9
    const minute = weeklyZh[3] ? clampInt(Number(weeklyZh[3]), 0, 59) : 0
    const cron = `${minute} ${hour} * * ${dow}`
    return { trigger: { kind: 'cron', cron }, scheduleCron: cron, warnings }
  }

  const dailyZh = /(?:每天|每日)\s*(?:早上|上午|晚上|下午)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2})?/u.exec(trimmed)
  if (dailyZh) {
    let hour = clampInt(Number(dailyZh[1]), 0, 23)
    if (/(?:晚上|下午)/u.test(dailyZh[0]) && hour < 12) hour += 12
    const minute = dailyZh[2] ? clampInt(Number(dailyZh[2]), 0, 59) : 0
    const cron = `${minute} ${hour} * * *`
    return { trigger: { kind: 'cron', cron }, scheduleCron: cron, warnings }
  }

  const dailyEn = /(?:daily|every\s+day)\s*(?:at\s*(\d{1,2})(?::(\d{2}))?)?/iu.exec(trimmed)
  if (dailyEn) {
    const hour = dailyEn[1] ? clampInt(Number(dailyEn[1]), 0, 23) : 9
    const minute = dailyEn[2] ? clampInt(Number(dailyEn[2]), 0, 59) : 0
    const cron = `${minute} ${hour} * * *`
    return { trigger: { kind: 'cron', cron }, scheduleCron: cron, warnings }
  }

  return { trigger: { kind: 'manual' }, warnings }
}

function parseBudget(text: string): WorkflowBudgetSpec {
  const budget: WorkflowBudgetSpec = {}
  const reqMatch = /(?:最多|上限|limit|max)\s*(\d+)\s*(?:次请求|次调用|次|requests?|calls?)/iu.exec(trimmedOrEmpty(text))
  if (reqMatch) budget.maxRequests = clampInt(Number(reqMatch[1]), 1, 500)

  const tokMatch = /(?:最多|上限|limit|max)\s*(\d+)\s*(k|千|万)?\s*(?:tokens?|词元)/iu.exec(text)
  if (tokMatch) {
    let amount = Number(tokMatch[1])
    if (tokMatch[2]?.toLowerCase() === 'k' || tokMatch[2] === '千') amount *= 1_000
    else if (tokMatch[2] === '万') amount *= 10_000
    budget.maxTokens = clampInt(amount, 1_000, 50_000_000)
  }

  const costMatch = /(?:预算|上限|不超过|budget|max\s*cost|cap)\s*[:：]?\s*(?:\$|USD\s*)(\d+(?:\.\d{1,4})?)/iu.exec(text)
    ?? /\$(\d+(?:\.\d{1,4})?)/u.exec(text)
  if (costMatch) {
    const usd = Number(costMatch[1])
    if (Number.isFinite(usd) && usd > 0) budget.maxCostUsd = Math.min(1_000, Math.round(usd * 10_000) / 10_000)
  }

  if (budget.maxRequests === undefined && budget.maxTokens === undefined && budget.maxCostUsd === undefined) {
    budget.maxRequests = 12
  }
  return budget
}

function trimmedOrEmpty(text: string): string {
  return text.trim()
}

function parseApproval(text: string): WorkflowApprovalMode {
  if (/(?:运行前审批|执行前确认|每次确认|confirm\s+before\s+run|approve\s+before\s+run|require\s+approval)/iu.test(text)) {
    return 'before-run'
  }
  if (/(?:自动执行|无需审批|免审批|auto[- ]?run|no\s+approval)/iu.test(text)) {
    return 'auto'
  }
  if (/(?:写入|删除|发布|发送|修改|归档|write|delete|publish|send|edit|modify|archive)/iu.test(text)) {
    return 'before-write'
  }
  return 'before-write'
}

function parseRecovery(text: string): WorkflowRecoverySpec {
  const retryMatch = /(?:重试|retry|retries)\s*(\d+)\s*(?:次|times?)?/iu.exec(text)
  const maxRetries = retryMatch ? clampInt(Number(retryMatch[1]), 0, 5) : 1

  const backoffMatch = /(?:等待|间隔|退避|wait|backoff)\s*(\d+)\s*(?:秒|s(?:ec(?:ond)?s?)?)/iu.exec(text)
  const backoffSeconds = backoffMatch ? clampInt(Number(backoffMatch[1]), 5, 3600) : 30

  let onFailure: WorkflowRecoverySpec['onFailure'] = 'notify'
  if (/(?:失败.*?暂停|报错.*?暂停|pause\s+on\s+fail)/iu.test(text)) {
    onFailure = 'pause'
  } else if (/(?:失败.*?改用|降级|fallback)/iu.test(text)) {
    onFailure = 'fallback-prompt'
  }

  return {
    maxRetries,
    backoffSeconds,
    onFailure,
    ...(onFailure === 'fallback-prompt' ? { fallbackPrompt: '总结失败原因并输出可手动继续的检查清单。' } : {}),
  }
}

function deriveTitle(intent: string, trigger: WorkflowTriggerSpec, locale: 'zh' | 'en'): string {
  const firstLine = intent.split(/\r?\n/u)[0]?.trim() ?? ''
  const cleaned = firstLine.replace(/[。！？.!?]+$/u, '').trim()
  if (cleaned.length > 0 && cleaned.length <= 40) return cleaned
  if (cleaned.length > 40) return `${cleaned.slice(0, 38)}…`
  if (locale === 'en') {
    return trigger.kind === 'web-change' ? 'Webpage change workflow'
      : trigger.kind === 'folder-change' ? 'Workspace folder workflow'
        : trigger.kind === 'task-state' ? 'Task follow-up workflow'
          : trigger.kind === 'cron' ? 'Scheduled workflow'
            : 'Pilot workflow'
  }
  return trigger.kind === 'web-change' ? '网页变更监控工作流'
    : trigger.kind === 'folder-change' ? '目录变更响应工作流'
      : trigger.kind === 'task-state' ? '任务状态联动工作流'
        : trigger.kind === 'cron' ? '定时自动化工作流'
          : '智能自动化工作流'
}

export function describeWorkflow(workflow: WorkflowDefinition, locale: 'zh' | 'en' = 'zh'): string[] {
  const lines: string[] = []
  const { trigger, budget, approval, recovery } = workflow
  if (locale === 'en') {
    const trig = trigger.kind === 'cron' ? `Trigger: Cron (${trigger.cron ?? 'unset'})`
      : trigger.kind === 'folder-change' ? `Trigger: Folder change (${trigger.folderPath ?? 'workspace'})`
        : trigger.kind === 'web-change' ? `Trigger: Webpage change (${trigger.url ?? 'unset'}, every ${trigger.intervalMinutes ?? 60}m)`
          : trigger.kind === 'task-state' ? `Trigger: Task ${trigger.sourceTaskId ?? '*'} -> ${trigger.onTaskState ?? 'done'}`
            : 'Trigger: Manual'
    lines.push(trig)
    const caps: string[] = []
    if (budget.maxRequests !== undefined) caps.push(`max ${budget.maxRequests} requests`)
    if (budget.maxTokens !== undefined) caps.push(`max ${budget.maxTokens} tokens`)
    if (budget.maxCostUsd !== undefined) caps.push(`max $${budget.maxCostUsd}`)
    lines.push(`Budget: ${caps.length ? caps.join(', ') : 'Default'}`)
    lines.push(`Approval: ${approval.mode === 'auto' ? 'Auto' : approval.mode === 'before-run' ? 'Before every run' : 'Before writes'}`)
    lines.push(`Recovery: retry up to ${recovery.maxRetries}x (backoff ${recovery.backoffSeconds}s), on failure ${recovery.onFailure}`)
    return lines
  }
  const trig = trigger.kind === 'cron' ? `触发条件：定时执行（${trigger.cron ?? '待设置'}）`
    : trigger.kind === 'folder-change' ? `触发条件：文件/目录变更（${trigger.folderPath ?? '待指定路径'}）`
      : trigger.kind === 'web-change' ? `触发条件：网页变更（${trigger.url ?? '待指定链接'}，每 ${trigger.intervalMinutes ?? 60} 分钟）`
        : trigger.kind === 'task-state' ? `触发条件：任务 ${trigger.sourceTaskId === '*' ? '任意任务' : (trigger.sourceTaskId ?? '任意任务')} ${trigger.onTaskState === 'failed' ? '失败后' : '完成后'}`
          : '触发条件：手动触发'
  lines.push(trig)
  const caps: string[] = []
  if (budget.maxRequests !== undefined) caps.push(`最多 ${budget.maxRequests} 次请求`)
  if (budget.maxTokens !== undefined) caps.push(`最多 ${budget.maxTokens} tokens`)
  if (budget.maxCostUsd !== undefined) caps.push(`单次上限 $${budget.maxCostUsd}`)
  lines.push(`预算上限：${caps.length ? caps.join(' · ') : '默认额度'}`)
  lines.push(`审批策略：${approval.mode === 'auto' ? '自动执行' : approval.mode === 'before-run' ? '每次运行前审批' : '涉及写入或高风险操作前审批'}`)
  const failText = recovery.onFailure === 'pause' ? '暂停规则' : recovery.onFailure === 'fallback-prompt' ? '执行降级方案' : '发送通知提醒'
  lines.push(`失败恢复：最多重试 ${recovery.maxRetries} 次（退避 ${recovery.backoffSeconds} 秒），失败后${failText}`)
  return lines
}

/** Compile a natural-language Pilot request into a structured task workflow. */
export function compilePilotWorkflow(intent: string, options: CompileWorkflowOptions = {}): CompiledPilotWorkflow {
  const cleaned = intent.trim()
  const locale = options.locale ?? (/[\u4e00-\u9fff]/u.test(cleaned) ? 'zh' : 'en')
  const { trigger, scheduleCron, warnings } = parseTrigger(cleaned)
  const budget = parseBudget(cleaned)
  const approval = { mode: parseApproval(cleaned) }
  const recovery = parseRecovery(cleaned)
  const workflow: WorkflowDefinition = {
    trigger,
    budget,
    approval,
    recovery,
    ...(cleaned ? { intentSummary: cleaned.slice(0, 240) } : {}),
    compiledAt: options.now ?? Date.now(),
  }
  const title = deriveTitle(cleaned, trigger, locale)
  const previewLines = describeWorkflow(workflow, locale)
  return {
    title,
    description: previewLines.join('\n'),
    prompt: cleaned || title,
    ...(scheduleCron ? { scheduleCron } : {}),
    workflow,
    previewLines,
    warnings,
  }
}
