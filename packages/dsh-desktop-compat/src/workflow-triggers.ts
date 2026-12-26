/**
 * Pilot Proactive Workflow Runtime:
 * 1. Registers the `pilot_compile_workflow` tool so agents can deterministically
 *    compile user automation requests into structured trigger / budget / approval
 *    / recovery specs and request explicit confirmation before arming.
 * 2. Coordinates proactive triggers across folder changes, webpage changes, and
 *    task-state transitions while enforcing budget caps, approval modes, and
 *    bounded retry/recovery rules.
 */
import { workspaceDirectory } from './workspace-directory.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { freezeMessage, MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionStore } from '@deepseek-ai/dsh-session'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { routineScope } from './personal-routines.ts'
import { isLoopbackRequest } from './loopback-request.ts'
import { normalizeWatchPage, publicWatchUrl, watchContentHash } from './web-change-watch-content.ts'
import { createWebChangeTransport } from './web-change-watch-transport.ts'

export const PILOT_WORKFLOW_TOOL = 'pilot_compile_workflow'
export const PILOT_WORKFLOWS_PATH = '/api/dsh-desktop-compat/workflows'
export const PILOT_WORKFLOWS_SYNC_PATH = '/api/dsh-desktop-compat/workflows/sync'
export const PILOT_WORKFLOWS_APPROVE_PATH = '/api/dsh-desktop-compat/workflows/approve'

export type PilotTriggerKind = 'manual' | 'cron' | 'folder-change' | 'web-change' | 'task-state'
export type PilotApprovalMode = 'auto' | 'before-run' | 'before-write'
export type PilotRecoveryAction = 'pause' | 'notify' | 'fallback-prompt'

export interface PilotWorkflowSpec {
  id: string
  title: string
  prompt: string
  trigger: {
    kind: PilotTriggerKind
    cron?: string
    folderPath?: string
    url?: string
    intervalMinutes?: number
    sourceTaskId?: string
    onTaskState?: 'done' | 'failed'
  }
  budget: {
    maxRequests?: number
    maxTokens?: number
    maxCostUsd?: number
  }
  approval: {
    mode: PilotApprovalMode
  }
  recovery: {
    maxRetries: number
    backoffSeconds: number
    onFailure: PilotRecoveryAction
    fallbackPrompt?: string
  }
  enabled: boolean
  runsCount: number
  consecutiveFailures: number
  lastTriggeredAt?: number
  lastSessionId?: string
  lastOutcome?: 'succeeded' | 'failed'
  lastError?: string
}

export interface WorkflowTriggerEvent {
  kind: 'folder-change' | 'web-change' | 'task-state'
  path?: string
  url?: string
  taskId?: string
  taskState?: 'done' | 'failed'
  detail?: string
  at?: number
}

export interface WorkflowTriggerReceipt {
  workflowId: string
  title: string
  eventKind: WorkflowTriggerEvent['kind']
  approvalMode: PilotApprovalMode
  at: number
  detail?: string
}

export interface WorkflowTriggerCoordinator {
  register(spec: PilotWorkflowSpec): void
  remove(id: string): boolean
  list(): readonly PilotWorkflowSpec[]
  evaluateBudget(id: string, usage: { requests?: number; tokens?: number; costUsd?: number }): { allowed: boolean; reason?: string }
  recordOutcome(id: string, outcome: 'succeeded' | 'failed', error?: string, meta?: { sessionId?: string }): {
    action: 'done' | 'retry' | 'pause' | 'notify' | 'fallback-prompt'
    retryAfterMs?: number
    fallbackPrompt?: string
  }
  matchEvent(event: WorkflowTriggerEvent): readonly PilotWorkflowSpec[]
  dispatchEvent(event: WorkflowTriggerEvent): readonly WorkflowTriggerReceipt[]
  recentTriggers(): readonly WorkflowTriggerReceipt[]
}

interface ApprovalService {
  request(input: Pick<ToolRunContext, 'agent' | 'callId' | 'signal'> & {
    toolName: string
    reason: string
    displayReason: Record<string, string>
  }): Promise<string>
}

interface PersonalRoutineCreator {
  create?: (
    owner: string,
    args: {
      title: string
      prompt: string
      time: string
      timezone?: string
    },
    signal: AbortSignal,
  ) => Promise<{ taskId: string; nextRunAt: number; timezone: string }>
}

function dailyTimeFromCron(cron: string): string | undefined {
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/u.exec(cron.trim())
  if (!match) return undefined
  const minute = Number(match[1])
  const hour = Number(match[2])
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return undefined
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return undefined
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

const HTTPS_URL_RE = /https:\/\/[^\s"'`<>()[\]，。；！]+/iu
const FOLDER_PREFIX_RE = /["'`]?([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)["'`]?\s*(?:目录|文件夹|路径|folder|directory)\b/iu
const FOLDER_AFTER_QUOTED_RE = /(?:目录|文件夹|路径|folder|directory|path|dir)\s*(?:[:：=]\s*["'`]?|["'`])([A-Za-z0-9._\u4e00-\u9fff/-]{1,200})["'`]?/iu
const FOLDER_AFTER_ASCII_RE = /(?:目录|文件夹|路径|folder|directory|path|dir)\s+([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)/iu
const CRON_RE = /\b([0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+\s+[0-9*/,-]+)\b/u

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

export function compilePilotWorkflowIntent(intent: string, now = Date.now()): Omit<PilotWorkflowSpec, 'id' | 'enabled' | 'runsCount' | 'consecutiveFailures'> {
  const text = intent.trim()
  let trigger: PilotWorkflowSpec['trigger'] = { kind: 'manual' }
  const urlMatch = HTTPS_URL_RE.exec(text)
  if (urlMatch && /(?:网页|网站|页面|链接|监控|变化|更新|watch|monitor|webpage|website|url|changes?)/iu.test(text)) {
    const minMatch = /(?:每|every\s*)(\d+)\s*(?:分钟|min(?:ute)?s?)/iu.exec(text)
    const hrMatch = /(?:每|every\s*)(\d+)\s*(?:小时|h(?:our)?s?)/iu.exec(text)
    trigger = {
      kind: 'web-change',
      url: urlMatch[0],
      intervalMinutes: minMatch ? clampInt(Number(minMatch[1]), 15, 10_080) : hrMatch ? clampInt(Number(hrMatch[1]) * 60, 15, 10_080) : 60,
    }
  } else if (/(?:当|如果|每当|监控|监听|when|whenever|watch)\s*.*?(?:文件夹|目录|文件|folder|directory|files?)\s*.*?(?:变化|变更|新增|更新|出现|修改|change|added|updated|created|modified)/iu.test(text)) {
    const folderPath = extractFolderPath(text)
    trigger = {
      kind: 'folder-change',
      ...(folderPath ? { folderPath } : {}),
    }
  } else if (/(?:当|如果|每当|when|after)\s*.*?(?:任务|task)\s*.*?(?:完成|成功|失败|报错|done|succeeds?|completed?|fails?|failed)/iu.test(text)) {
    const failed = /(?:失败|报错|fails?|failed)/iu.test(text)
    const idMatch = /(?:任务|task)\s*[#:]?\s*([a-z0-9][a-z0-9._-]{2,64})/iu.exec(text)
    trigger = { kind: 'task-state', sourceTaskId: idMatch?.[1] ?? '*', onTaskState: failed ? 'failed' : 'done' }
  } else {
    const explicitCron = CRON_RE.exec(text)
    if (explicitCron) {
      trigger = { kind: 'cron', cron: explicitCron[1] }
    } else if (/(?:每小时|hourly|every\s+hour)/iu.test(text)) {
      trigger = { kind: 'cron', cron: '0 * * * *' }
    } else {
      const dailyZh = /(?:每天|每日)\s*(?:早上|上午|晚上|下午)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2})?/u.exec(text)
      if (dailyZh) {
        let hour = clampInt(Number(dailyZh[1]), 0, 23)
        if (/(?:晚上|下午)/u.test(dailyZh[0]) && hour < 12) hour += 12
        const minute = dailyZh[2] ? clampInt(Number(dailyZh[2]), 0, 59) : 0
        trigger = { kind: 'cron', cron: `${minute} ${hour} * * *` }
      }
    }
  }

  const reqMatch = /(?:最多|上限|limit|max)\s*(\d+)\s*(?:次请求|次调用|次|requests?|calls?)/iu.exec(text)
  const costMatch = /\$(\d+(?:\.\d{1,4})?)/u.exec(text)
  const budget: PilotWorkflowSpec['budget'] = {
    maxRequests: reqMatch ? clampInt(Number(reqMatch[1]), 1, 500) : 12,
    ...(costMatch && Number(costMatch[1]) > 0 ? { maxCostUsd: Math.min(1_000, Number(costMatch[1])) } : {}),
  }

  const approvalMode: PilotApprovalMode = /(?:运行前审批|执行前确认|每次确认|approve\s+before\s+run)/iu.test(text)
    ? 'before-run'
    : /(?:自动执行|无需审批|免审批|auto[- ]?run|no\s+approval)/iu.test(text)
      ? 'auto'
      : 'before-write'

  const retryMatch = /(?:重试|retry|retries)\s*(\d+)/iu.exec(text)
  const onFailure: PilotRecoveryAction = /(?:失败.*?暂停|pause\s+on\s+fail)/iu.test(text)
    ? 'pause'
    : /(?:失败.*?改用|降级|fallback)/iu.test(text)
      ? 'fallback-prompt'
      : 'notify'

  const firstLine = text.split(/\r?\n/u)[0]?.trim() ?? ''
  const title = firstLine.length > 0 ? (firstLine.length <= 40 ? firstLine : `${firstLine.slice(0, 38)}…`) : `工作流 ${new Date(now).toISOString().slice(0, 10)}`

  return {
    title,
    prompt: text || title,
    trigger,
    budget,
    approval: { mode: approvalMode },
    recovery: {
      maxRetries: retryMatch ? clampInt(Number(retryMatch[1]), 0, 5) : 1,
      backoffSeconds: 30,
      onFailure,
      ...(onFailure === 'fallback-prompt' ? { fallbackPrompt: '总结失败原因并输出可手动继续的检查清单。' } : {}),
    },
  }
}

export function createWorkflowTriggerCoordinator(onTriggered?: (receipt: WorkflowTriggerReceipt) => void): WorkflowTriggerCoordinator {
  const workflows = new Map<string, PilotWorkflowSpec>()
  const receipts: WorkflowTriggerReceipt[] = []

  const matchEvent = (event: WorkflowTriggerEvent): readonly PilotWorkflowSpec[] => {
    const matched: PilotWorkflowSpec[] = []
    for (const spec of workflows.values()) {
      if (!spec.enabled || spec.trigger.kind !== event.kind) continue
      if (event.kind === 'folder-change') {
        if (typeof spec.trigger.folderPath !== 'string' || !spec.trigger.folderPath || !event.path) continue
        const normRule = spec.trigger.folderPath.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
        const normPath = event.path.replace(/\\/gu, '/').replace(/^\/+/gu, '')
        if (normPath === normRule || normPath.startsWith(`${normRule}/`)) matched.push(structuredClone(spec))
      } else if (event.kind === 'web-change') {
        if (spec.trigger.url && event.url === spec.trigger.url) matched.push(structuredClone(spec))
      } else if (event.kind === 'task-state') {
        const idMatches = !spec.trigger.sourceTaskId || spec.trigger.sourceTaskId === '*' || spec.trigger.sourceTaskId === event.taskId
        const stateMatches = !spec.trigger.onTaskState || spec.trigger.onTaskState === event.taskState
        if (idMatches && stateMatches) matched.push(structuredClone(spec))
      }
    }
    return matched
  }

  return {
    register(spec) {
      workflows.set(spec.id, structuredClone(spec))
    },
    remove(id) {
      return workflows.delete(id)
    },
    list() {
      return [...workflows.values()].map(item => structuredClone(item))
    },
    evaluateBudget(id, usage) {
      const spec = workflows.get(id)
      if (!spec || !spec.enabled) return { allowed: false, reason: 'Workflow is missing or paused.' }
      if (spec.budget.maxRequests !== undefined && (usage.requests ?? 0) >= spec.budget.maxRequests) {
        return { allowed: false, reason: `Request cap reached (${spec.budget.maxRequests}).` }
      }
      if (spec.budget.maxTokens !== undefined && (usage.tokens ?? 0) >= spec.budget.maxTokens) {
        return { allowed: false, reason: `Token cap reached (${spec.budget.maxTokens}).` }
      }
      if (spec.budget.maxCostUsd !== undefined && (usage.costUsd ?? 0) >= spec.budget.maxCostUsd) {
        return { allowed: false, reason: `Cost cap reached ($${spec.budget.maxCostUsd}).` }
      }
      return { allowed: true }
    },
    recordOutcome(id, outcome, error, meta) {
      const spec = workflows.get(id)
      if (!spec) return { action: 'done' }
      spec.runsCount += 1
      spec.lastTriggeredAt = Date.now()
      spec.lastOutcome = outcome
      if (meta?.sessionId) spec.lastSessionId = meta.sessionId
      if (outcome === 'succeeded') {
        spec.consecutiveFailures = 0
        spec.lastError = undefined
        return { action: 'done' }
      }
      spec.consecutiveFailures += 1
      spec.lastError = error?.slice(0, 400)
      if (spec.consecutiveFailures <= spec.recovery.maxRetries) {
        const retryAfterMs = spec.recovery.backoffSeconds * 1000 * Math.pow(2, spec.consecutiveFailures - 1)
        return { action: 'retry', retryAfterMs }
      }
      if (spec.recovery.onFailure === 'pause') {
        spec.enabled = false
        return { action: 'pause' }
      }
      if (spec.recovery.onFailure === 'fallback-prompt') {
        return { action: 'fallback-prompt', fallbackPrompt: spec.recovery.fallbackPrompt }
      }
      return { action: 'notify' }
    },
    matchEvent,
    dispatchEvent(event) {
      const at = event.at ?? Date.now()
      const matched = matchEvent(event)
      const emitted: WorkflowTriggerReceipt[] = []
      for (const spec of matched) {
        const live = workflows.get(spec.id)
        if (live) live.lastTriggeredAt = at
        const receipt: WorkflowTriggerReceipt = {
          workflowId: spec.id,
          title: spec.title,
          eventKind: event.kind,
          approvalMode: spec.approval.mode,
          at,
          ...(event.detail ? { detail: event.detail.slice(0, 200) } : {}),
        }
        receipts.push(receipt)
        while (receipts.length > 32) receipts.shift()
        emitted.push(receipt)
        try { onTriggered?.(receipt) } catch {}
      }
      return emitted
    },
    recentTriggers() {
      return receipts.map(item => ({ ...item }))
    },
  }
}

const TRIGGER_ZH_LABELS: Record<PilotTriggerKind, string> = {
  manual: '手动执行',
  cron: '按时间自动运行',
  'folder-change': '文件夹有变动时运行',
  'web-change': '网页内容更新时运行',
  'task-state': '任务状态变化时运行',
}

const APPROVAL_ZH_LABELS: Record<PilotApprovalMode, string> = {
  'before-write': '改动文件前先询问',
  'before-run': '每次运行前先询问',
  auto: '免确认自动执行',
}

function resolveWorkflowStorePath(): string {
  const base = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(base, 'pilot-workflows.json')
}

const MAX_WORKFLOWS = 64
type SaveError = 'workflow-limit' | 'workflow-save-failed'
class WorkflowStoreError extends Error {
  constructor(readonly code: SaveError) { super(code) }
}

function loadPersistedWorkflows(filePath: string): { specs: PilotWorkflowSpec[]; blocked?: SaveError } {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return { specs: [], blocked: 'workflow-save-failed' }
    const specs = parsed.filter((item): item is PilotWorkflowSpec => (
      typeof item === 'object' && item !== null
      && typeof (item as PilotWorkflowSpec).id === 'string'
      && typeof (item as PilotWorkflowSpec).title === 'string'
      && typeof (item as PilotWorkflowSpec).trigger === 'object'
      && (item as PilotWorkflowSpec).trigger !== null
    ))
    // Keep readable legacy rules, but never overwrite a partially loaded file.
    if (parsed.length > MAX_WORKFLOWS) return { specs: specs.slice(0, MAX_WORKFLOWS), blocked: 'workflow-limit' }
    return specs.length === parsed.length ? { specs } : { specs, blocked: 'workflow-save-failed' }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { specs: [] } : { specs: [], blocked: 'workflow-save-failed' }
  }
}

function savePersistedWorkflows(filePath: string, specs: readonly PilotWorkflowSpec[]): SaveError | undefined {
  if (specs.length > MAX_WORKFLOWS) return 'workflow-limit'
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tmp, JSON.stringify(specs, null, 2), { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, filePath)
  } catch {
    try { unlinkSync(tmp) } catch {}
    return 'workflow-save-failed'
  }
}

function isJsonContentType(request: IncomingMessage): boolean {
  const raw = request.headers?.['content-type']
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.toLowerCase().trimStart().startsWith('application/json')
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
  })
  response.end(body)
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > 64 * 1024) throw new Error('Body too large')
    chunks.push(buf)
  }
  return chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

const MAX_ACTIVE_FOLDER_WATCHERS = 16
const MAX_ACTIVE_WEB_POLLERS = 16
// FSEvents already batches changes before handing them to Node.
const FOLDER_WATCH_DEBOUNCE_MS = process.platform === 'darwin' ? 600 : 1_200
type WebPoller = {
  url: string; intervalMs: number; timer: ReturnType<typeof setInterval>; abort: AbortController
  state: 'checking' | 'watching' | 'unavailable'
  lastHash?: string
}
const WORKFLOW_RESTRICTED_PROVIDERS = new Set(['antigravity-cli'])
const WORKFLOW_WRITE_TOOLS = new Set([
  'edit', 'write', 'multi_edit', 'edit_file', 'write_file', 'fs_edit', 'fs_write',
  'apply_patch', 'str_replace_editor', 'fast_edit_batch', 'fast_replace', 'fast_ast_rewrite',
  'bash', 'pwsh', 'shell', 'run_command', 'wsl', 'desktop_wsl',
])

function isContainedPath(parentDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(candidatePath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function resolveContainedFolder(
  folderPath: string,
  workspaces: ReadonlyArray<{ path: string }>,
): { dir: string; workspacePath: string } | undefined {
  const trimmed = folderPath.trim()
  if (!trimmed) return undefined
  const candidates: Array<{ dir: string; workspacePath: string }> = []
  if (isAbsolute(trimmed)) {
    const abs = resolve(trimmed)
    for (const ws of workspaces) {
      if (isContainedPath(ws.path, abs)) {
        candidates.push({ dir: abs, workspacePath: resolve(ws.path) })
        break
      }
    }
  } else {
    for (const ws of workspaces) {
      const target = resolve(ws.path, trimmed)
      if (isContainedPath(ws.path, target)) {
        candidates.push({ dir: target, workspacePath: resolve(ws.path) })
      }
    }
  }
  for (const item of candidates) {
    try {
      if (!existsSync(item.dir) || !lstatSync(item.dir).isDirectory()) continue
      // Watch the physical path (including macOS /var aliases) and reject
      // intermediate directory links that escape the selected workspace.
      const dir = realpathSync.native(item.dir)
      if (isContainedPath(realpathSync.native(item.workspacePath), dir)) return { ...item, dir }
    } catch {
      // Ignore unreadable directories.
    }
  }
  return undefined
}

function isIgnoredWatchFilename(filename: string | null): boolean {
  if (!filename) return false
  const norm = filename.replace(/\\/gu, '/')
  return /(?:^|\/)(?:\.git|node_modules)(?:\/|$)/u.test(norm)
    || /\.(?:tmp|swp|swx|part|crdownload)$/iu.test(norm)
}

// A native subscription can miss a creation between registration and the
// first event loop turn. Compare a bounded, nonrecursive name snapshot once.
function initialFolderNames(path: string): Set<string> | undefined {
  try {
    const dir = opendirSync(path)
    try {
      const names = new Set<string>()
      for (let i = 0; i <= 128; i++) {
        const item = dir.readSync()
        if (!item) return names
        if (!isIgnoredWatchFilename(item.name)) names.add(item.name)
      }
    } finally { dir.closeSync() }
  } catch { /* A partial listing cannot establish a change. */ }
  return undefined
}

export function registerPilotWorkflowRuntime(ctx: Context): () => void {
  const storePath = resolveWorkflowStorePath()
  let disposed = false
  const webTransport = createWebChangeTransport()
  const folderWatchers = new Map<string, { path: string; watcher: FSWatcher; debounce?: ReturnType<typeof setTimeout>; initialCheck?: ReturnType<typeof setTimeout> }>()
  const webPollers = new Map<string, WebPoller>()
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const inFlightWorkflows = new Map<string, { revoked: boolean }>()
  const pendingApprovals = new Map<string, WorkflowTriggerReceipt & { approvalId: string }>()
  const activeRunBudgets = new Map<string, { requests: number; maxRequests: number }>()

  // This is a live view of this process. Never persist watcher state or publish
  // the local resolved path, network failure or page fingerprint.
  const monitorState = (spec: PilotWorkflowSpec) => {
    if (spec.trigger.kind === 'cron') return 'board'
    if (!spec.enabled) return 'paused'
    switch (spec.trigger.kind) {
      case 'folder-change': return folderWatchers.has(spec.id) ? 'watching' : 'unavailable'
      case 'web-change': return webPollers.get(spec.id)?.state ?? 'unavailable'
      case 'task-state': return 'listening'
      default: return 'unavailable'
    }
  }

  const getWorkspaces = (): ReadonlyArray<{ path: string }> => {
    try {
      const registry = ctx.get('workspaceRegistry', false)
      return registry?.list().flatMap(workspace => {
        const path = workspaceDirectory(registry, workspace)
        return path ? [{ path }] : []
      }) ?? []
    } catch {
      return []
    }
  }

  const stopFolderWatcher = (id: string): void => {
    const entry = folderWatchers.get(id)
    if (!entry) return
    folderWatchers.delete(id)
    if (entry.initialCheck) clearTimeout(entry.initialCheck)
    if (entry.debounce) clearTimeout(entry.debounce)
    try { entry.watcher.close() } catch {}
  }

  const stopWebPoller = (id: string): void => {
    const entry = webPollers.get(id)
    if (!entry) return
    webPollers.delete(id)
    clearInterval(entry.timer)
    entry.abort.abort()
  }

  const stopMonitoring = (id: string): void => {
    stopFolderWatcher(id)
    stopWebPoller(id)
  }

  const clearRetryTimer = (id: string): void => {
    const timer = retryTimers.get(id)
    if (!timer) return
    retryTimers.delete(id)
    clearTimeout(timer)
  }

  // A replacement rule cannot inherit the previous rule's consent or retry.
  const revokeWorkflow = (id: string): void => {
    pendingApprovals.delete(id)
    clearRetryTimer(id)
    const running = inFlightWorkflows.get(id)
    if (running) running.revoked = true
  }

  const disposeBudgetGuard = ctx.on('llm/stream', async function* (request, next) {
    const sessionId = request.sessionId ? String(request.sessionId) : undefined
    const budget = sessionId ? activeRunBudgets.get(sessionId) : undefined
    if (!budget) {
      yield* next()
      return
    }
    if (budget.requests >= budget.maxRequests) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'PILOT_WORKFLOW_REQUEST_CAP',
            message: `Pilot workflow request cap (${budget.maxRequests}) reached.`,
          },
        },
      }
      return
    }
    budget.requests += 1
    yield* next()
  }, { global: true })

  let coordinator: WorkflowTriggerCoordinator

  const executeWorkflow = async (
    workflowId: string,
    receipt: WorkflowTriggerReceipt,
    options: { approved?: boolean; promptOverride?: string; isFallback?: boolean } = {},
  ): Promise<void> => {
    if (disposed || inFlightWorkflows.has(workflowId)) return
    const spec = coordinator.list().find(item => item.id === workflowId)
    if (!spec || !spec.enabled) return

    if (spec.approval.mode === 'before-run' && !options.approved) {
      clearRetryTimer(workflowId)
      pendingApprovals.set(workflowId, { ...receipt, approvalId: randomUUID() })
      ;(ctx as unknown as { emit?: (event: string, payload: unknown) => void })
        .emit?.('pilot/workflow-approval-required', { workflowId, title: spec.title, receipt })
      return
    }

    const budgetCheck = coordinator.evaluateBudget(spec.id, { requests: 0, tokens: 0, costUsd: 0 })
    if (!budgetCheck.allowed) {
      coordinator.recordOutcome(spec.id, 'failed', budgetCheck.reason ?? 'Budget exceeded')
      syncWatchers()
      return
    }

    const agents = ctx.get('agents' as never, false) as AgentRegistry | undefined
    const defaultModel = ctx.get('agentDefaultModel' as never, false) as AgentDefaultModelConfig | undefined
    const sessions = ctx.get('sessions' as never, false) as SessionStore | undefined
    if (!agents || !defaultModel) return
    const selection = defaultModel.currentSelection()
    const provider = selection.provider?.trim() ?? ''
    const model = selection.model?.trim() ?? ''
    if (!provider || !model || WORKFLOW_RESTRICTED_PROVIDERS.has(provider)) return

    const workspaces = getWorkspaces()
    const resolvedFolder = spec.trigger.folderPath ? resolveContainedFolder(spec.trigger.folderPath, workspaces) : undefined
    const cwd = resolvedFolder?.workspacePath ?? workspaces[0]?.path
    if (!cwd) return

    const run = { revoked: false }
    inFlightWorkflows.set(workflowId, run)
    const sessionId = SessionId(`pilot-wf-${spec.id.replace(/[^a-zA-Z0-9._-]/gu, '_').slice(0, 32)}-${Date.now().toString(36)}`)
    const maxRequests = Math.max(1, spec.budget.maxRequests ?? 12)
    activeRunBudgets.set(String(sessionId), { requests: 0, maxRequests })
    let handle: Awaited<ReturnType<AgentRegistry['create']>> | undefined
    let outcome: 'succeeded' | 'failed' = 'failed'
    let errorMessage: string | undefined

    try {
      const promptBody = options.promptOverride ?? spec.prompt
      const composedPrompt = `[Pilot Workflow: ${spec.title}]\nTrigger: ${receipt.eventKind}${receipt.detail ? ` (${receipt.detail})` : ''}\n\n${promptBody}`
      handle = await agents.create({
        sessionId,
        meta: { cwd },
        agentOptions: {
          provider,
          model,
          ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        },
        setup: (agentCtx) => {
          installModelSelection(agentCtx)
          if (spec.approval.mode === 'before-write') {
            agentCtx.on('tools/pre-execute', async (exec, next) => {
              if (WORKFLOW_WRITE_TOOLS.has(exec.name)) {
                return {
                  kind: 'deny',
                  reason: `Pilot workflow "${spec.title}" uses before-write approval: mutating tool "${exec.name}" is blocked during unattended execution. Summarize proposed changes for user review instead.`,
                }
              }
              return next()
            }, { prepend: true })
          }
          agentCtx.on('agent/request-finish', async ({ reason }, next) =>
            (reason.kind === 'error' || reason.kind === 'aborted') && reason.failure.code === 'PILOT_WORKFLOW_REQUEST_CAP'
              ? undefined : next(), { prepend: true })
        },
      })
      if (disposed || run.revoked) return
      const { agent } = handle
      agent.followup(freezeMessage({
        id: MessageId(`pilot-wf-msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`),
        role: 'user',
        content: [{ type: 'text', text: composedPrompt }],
        source: { kind: 'user' },
      }))
      await agent.whenIdle()
      await sessions?.flush?.(agent.session).catch(() => {})
      const sessionQuery = ctx.get('sessionQuery' as never, false) as {
        readSession?(id: unknown): Promise<{ events?: ReadonlyArray<{ type?: string; data?: { reason?: { kind?: string; message?: string; error?: string } } }> }>
      } | undefined
      if (typeof sessionQuery?.readSession === 'function' && agent.session?.id !== undefined) {
        const transcript = await sessionQuery.readSession(agent.session.id)
        const events = transcript?.events ?? []
        let terminal: { kind?: string; message?: string; error?: string } | undefined
        for (let idx = events.length - 1; idx >= 0; idx -= 1) {
          const event = events[idx]
          if (event?.type === 'turn/end') {
            terminal = event.data?.reason
            break
          }
        }
        if (terminal?.kind === 'error' || terminal?.kind === 'aborted' || terminal?.kind === 'max-tokens') {
          outcome = 'failed'
          errorMessage = terminal.message ?? terminal.error ?? `Turn ended with ${terminal.kind}`
        } else {
          outcome = 'succeeded'
        }
      } else {
        outcome = 'succeeded'
      }
    } catch (error) {
      outcome = 'failed'
      errorMessage = error instanceof Error ? error.message : String(error)
    } finally {
      activeRunBudgets.delete(String(sessionId))
      await handle?.dispose().catch(() => {})
      inFlightWorkflows.delete(workflowId)
    }

    if (disposed || run.revoked) return
    const recovery = coordinator.recordOutcome(spec.id, outcome, errorMessage, { sessionId: String(sessionId) })
    if (recovery.action === 'pause') {
      syncWatchers()
    } else if (recovery.action === 'retry' && recovery.retryAfterMs && recovery.retryAfterMs > 0) {
      clearRetryTimer(spec.id)
      const timer = setTimeout(() => {
        retryTimers.delete(spec.id)
        void executeWorkflow(spec.id, receipt, { approved: options.approved })
      }, Math.min(recovery.retryAfterMs, 10 * 60_000))
      timer.unref()
      retryTimers.set(spec.id, timer)
    } else if (recovery.action === 'fallback-prompt' && !options.isFallback && recovery.fallbackPrompt) {
      void executeWorkflow(spec.id, receipt, {
        approved: true,
        promptOverride: recovery.fallbackPrompt,
        isFallback: true,
      })
    } else if (recovery.action === 'notify') {
      ;(ctx as unknown as { emit?: (event: string, payload: unknown) => void })
        .emit?.('pilot/workflow-failed', { workflowId: spec.id, title: spec.title, error: errorMessage ?? 'Workflow failed' })
    }
  }

  const syncWatchers = (): void => {
    if (disposed) return
    const specs = coordinator.list()
    const desiredFolders = new Set<string>()
    const desiredWeb = new Set<string>()
    const workspaces = getWorkspaces()

    for (const spec of specs) {
      if (!spec.enabled) continue
      if (spec.trigger.kind === 'folder-change' && typeof spec.trigger.folderPath === 'string' && spec.trigger.folderPath) {
        desiredFolders.add(spec.id)
        const resolved = resolveContainedFolder(spec.trigger.folderPath, workspaces)
        const existing = folderWatchers.get(spec.id)
        if (!resolved) {
          stopFolderWatcher(spec.id)
          continue
        }
        if (existing && existing.path === resolved.dir) continue
        stopFolderWatcher(spec.id)
        if (folderWatchers.size >= MAX_ACTIVE_FOLDER_WATCHERS) continue
        try {
          const ruleFolderPath = spec.trigger.folderPath
          const wfId = spec.id
          const initial = initialFolderNames(resolved.dir)
          const changed = (name: string | null) => {
            if (isIgnoredWatchFilename(name)) return
            const entry = folderWatchers.get(wfId)
            if (entry?.watcher !== watcher) return
            if (entry.initialCheck) clearTimeout(entry.initialCheck)
            if (entry.debounce) clearTimeout(entry.debounce)
            entry.debounce = setTimeout(() => {
              entry.debounce = undefined
              if (disposed) return
              const rel = name ? `${ruleFolderPath.replace(/[\\/]+$/u, '')}/${name.replace(/\\/gu, '/')}` : ruleFolderPath
              coordinator.dispatchEvent({
                kind: 'folder-change',
                path: rel,
                detail: name ? `Changed: ${name}` : `Changed in ${ruleFolderPath}`,
              })
            }, FOLDER_WATCH_DEBOUNCE_MS)
            entry.debounce.unref()
          }
          const watcher = watch(resolved.dir, { recursive: process.platform !== 'linux', persistent: false }, (_eventType, filename) => {
            changed(Buffer.isBuffer(filename) ? filename.toString('utf8') : filename)
          })
          const stopped = () => {
            if (folderWatchers.get(wfId)?.watcher === watcher) stopFolderWatcher(wfId)
          }
          watcher.on('error', stopped)
          watcher.on('close', stopped)
          const entry = { path: resolved.dir, watcher, initialCheck: undefined as ReturnType<typeof setTimeout> | undefined }
          folderWatchers.set(spec.id, entry)
          if (initial) {
            entry.initialCheck = setTimeout(() => {
              entry.initialCheck = undefined
              if (disposed || folderWatchers.get(wfId) !== entry) return
              const current = resolveContainedFolder(ruleFolderPath, getWorkspaces())
              if (current?.dir !== entry.path) return
              const next = initialFolderNames(entry.path)
              if (!next) return
              const created = [...next].find(name => !initial.has(name))
              if (created) changed(created)
            }, 150)
            entry.initialCheck.unref()
          }
        } catch {
          // Directory unreadable or platform watcher unavailable; leave manual/external dispatch intact.
        }
      } else if (spec.trigger.kind === 'web-change' && spec.trigger.url) {
        let safeUrl: string
        try {
          safeUrl = publicWatchUrl(spec.trigger.url).href
        } catch {
          stopWebPoller(spec.id)
          continue
        }
        desiredWeb.add(spec.id)
        const intervalMs = clampInt(spec.trigger.intervalMinutes ?? 60, 15, 10_080) * 60_000
        const existing = webPollers.get(spec.id)
        if (existing && existing.url === safeUrl && existing.intervalMs === intervalMs) continue
        stopWebPoller(spec.id)
        if (webPollers.size >= MAX_ACTIVE_WEB_POLLERS) continue
        const abort = new AbortController()
        const wfId = spec.id
        const ruleUrl = spec.trigger.url
        const pollerState: WebPoller = {
          url: safeUrl,
          intervalMs,
          abort,
          state: 'checking',
          timer: undefined as unknown as ReturnType<typeof setInterval>,
        }
        const pollOnce = async () => {
          if (disposed || abort.signal.aborted) return
          try {
            const fetched = await webTransport.fetch(safeUrl, abort.signal)
            if (disposed || abort.signal.aborted) return
            const normalized = normalizeWatchPage(fetched.html)
            const hash = watchContentHash(normalized)
            pollerState.state = 'watching'
            if (pollerState.lastHash === undefined) {
              pollerState.lastHash = hash
              return
            }
            if (pollerState.lastHash !== hash) {
              pollerState.lastHash = hash
              coordinator.dispatchEvent({
                kind: 'web-change',
                url: ruleUrl,
                detail: `Webpage updated (${safeUrl})`,
              })
            }
          } catch {
            pollerState.state = 'unavailable'
          }
        }
        pollerState.timer = setInterval(() => { void pollOnce() }, intervalMs)
        pollerState.timer.unref()
        webPollers.set(wfId, pollerState)
        // Establish baseline hash asynchronously without firing a false change event.
        void pollOnce()
      }
    }

    for (const id of [...folderWatchers.keys()]) {
      if (!desiredFolders.has(id)) stopFolderWatcher(id)
    }
    for (const id of [...webPollers.keys()]) {
      if (!desiredWeb.has(id)) stopWebPoller(id)
    }
  }

  const baseCoordinator = createWorkflowTriggerCoordinator(receipt => {
    ;(ctx as unknown as { emit?: (event: string, payload: unknown) => void }).emit?.('pilot/workflow-triggered', receipt)
    void executeWorkflow(receipt.workflowId, receipt)
  })
  const { specs: initial, blocked } = loadPersistedWorkflows(storePath)
  for (const saved of initial) {
    baseCoordinator.register(saved)
  }
  const save = (specs: readonly PilotWorkflowSpec[]) => blocked ?? savePersistedWorkflows(storePath, specs)
  let unsaved = blocked
  const persist = (): void => { unsaved = save(baseCoordinator.list()) }
  coordinator = {
    register(spec) {
      const specs = [...baseCoordinator.list()]
      const index = specs.findIndex(item => item.id === spec.id)
      const previous = specs[index]
      if (previous) specs[index] = spec
      else specs.push(spec)
      const error = save(specs)
      if (error) {
        // A failed save must never arm a new rule. A requested pause still
        // revokes the live rule, even when the disk copy could not be updated.
        if (previous?.enabled && !spec.enabled) {
          baseCoordinator.register({ ...previous, enabled: false })
          revokeWorkflow(spec.id)
          stopMonitoring(spec.id)
          unsaved = error
        }
        throw new WorkflowStoreError(error)
      }
      unsaved = undefined
      // A retried POST after a lost response must not cancel pending approval.
      if (!isDeepStrictEqual(previous, spec)) {
        baseCoordinator.register(spec)
        revokeWorkflow(spec.id)
        // Callbacks dispatch the original rule text, even if two spellings
        // resolve to the same folder or public URL.
        if (previous && !isDeepStrictEqual(previous.trigger, spec.trigger)) stopMonitoring(spec.id)
      }
      syncWatchers()
    },
    remove(id) {
      const removed = baseCoordinator.remove(id)
      stopMonitoring(id)
      revokeWorkflow(id)
      if (removed || unsaved) persist()
      return removed
    },
    list: () => baseCoordinator.list(),
    evaluateBudget: (id, usage) => baseCoordinator.evaluateBudget(id, usage),
    recordOutcome(id, outcome, error, meta) {
      const result = baseCoordinator.recordOutcome(id, outcome, error, meta)
      persist()
      if (result.action === 'pause') {
        revokeWorkflow(id)
        syncWatchers()
      }
      return result
    },
    matchEvent: event => baseCoordinator.matchEvent(event),
    dispatchEvent(event) { const emitted = baseCoordinator.dispatchEvent(event); if (emitted.length > 0) persist(); return emitted },
    recentTriggers: () => baseCoordinator.recentTriggers(),
  }

  syncWatchers()
  const deferredSyncTimer = setTimeout(syncWatchers, 3_000)
  deferredSyncTimer.unref()

  const disposeService = ctx.provide('workflowTriggerCoordinator' as never, coordinator)
  const disposeTaskFinishedListener = (ctx as unknown as {
    on: (event: string, listener: (payload: { taskId?: string; status?: string; title?: string }) => void) => () => void
  }).on('task-board/execution-finished', payload => {
    const taskState = payload?.status === 'failed' ? 'failed' : 'done'
    coordinator.dispatchEvent({
      kind: 'task-state',
      taskId: typeof payload?.taskId === 'string' ? payload.taskId : undefined,
      taskState,
      detail: payload?.title ? `${payload.title} (${taskState})` : `Task ${taskState}`,
    })
  })
  const disposeTaskDeletedListener = (ctx as unknown as {
    on: (event: string, listener: (taskId: string) => void) => () => void
  }).on('task-board/task-deleted', taskId => {
    if (typeof taskId === 'string' && taskId.trim()) {
      coordinator.remove(`task:${taskId}`)
    }
  })

  const webServer = ctx.get('webServer' as never, false) as { register?(route: WebRoute): () => void } | undefined
  const routeDisposers: Array<() => void> = []
  if (typeof webServer?.register === 'function') {
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: PILOT_WORKFLOWS_PATH,
      handler(request, response, peer) {
        if (peer?.principal.kind !== 'owner' || !isLoopbackRequest(request)) { sendJson(response, 403, { ok: false }); return }
        if (request.method !== 'GET') { sendJson(response, 405, { ok: false }); return }
        sendJson(response, 200, {
          ok: true,
          workflows: coordinator.list().map(spec => ({ ...spec, monitorState: monitorState(spec) })),
          recentTriggers: coordinator.recentTriggers(),
          pendingApprovals: [...pendingApprovals.values()],
        })
      },
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: PILOT_WORKFLOWS_APPROVE_PATH,
      async handler(request, response, peer) {
        if (peer?.principal.kind !== 'owner' || !isLoopbackRequest(request)) { sendJson(response, 403, { ok: false }); return }
        if (request.method !== 'POST') { sendJson(response, 405, { ok: false }); return }
        if (!isJsonContentType(request)) { sendJson(response, 415, { ok: false, error: 'unsupported-media-type' }); return }
        try {
          const body = await readJsonBody(request) as Record<string, unknown>
          const workflowId = typeof body.workflowId === 'string' && body.workflowId.trim() ? body.workflowId.trim() : undefined
          if (!workflowId) { sendJson(response, 400, { ok: false, error: 'missing-workflow-id' }); return }
          if (body.decision !== 'approve' && body.decision !== 'deny') {
            sendJson(response, 400, { ok: false, error: 'invalid-decision' })
            return
          }
          const pending = pendingApprovals.get(workflowId)
          if (!pending) { sendJson(response, 404, { ok: false, error: 'no-pending-approval' }); return }
          // Compare and consume synchronously so another trigger cannot be approved by a stale tab.
          if (body.approvalId !== pending.approvalId) {
            sendJson(response, 409, { ok: false, error: 'stale-approval' })
            return
          }
          pendingApprovals.delete(workflowId)
          if (body.decision === 'deny') {
            sendJson(response, 200, { ok: true, decision: 'denied', workflowId })
            return
          }
          void executeWorkflow(workflowId, pending, { approved: true })
          sendJson(response, 200, { ok: true, decision: 'approved', workflowId })
        } catch {
          sendJson(response, 400, { ok: false, error: 'invalid-payload' })
        }
      },
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: PILOT_WORKFLOWS_SYNC_PATH,
      async handler(request, response, peer) {
        if (peer?.principal.kind !== 'owner' || !isLoopbackRequest(request)) { sendJson(response, 403, { ok: false }); return }
        if (request.method !== 'POST') { sendJson(response, 405, { ok: false }); return }
        if (!isJsonContentType(request)) { sendJson(response, 415, { ok: false, error: 'unsupported-media-type' }); return }
        try {
          const body = await readJsonBody(request) as Record<string, unknown>
          const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim().slice(0, 80) : undefined
          if (!id) { sendJson(response, 400, { ok: false, error: 'missing-id' }); return }
          const workflow = body.workflow as Record<string, unknown> | undefined
          const trigger = workflow?.trigger as PilotWorkflowSpec['trigger'] | undefined
          if (body.remove === true || !workflow || !trigger || typeof trigger.kind !== 'string' || trigger.kind === 'manual') {
            const removed = coordinator.remove(id)
            if (unsaved) throw new WorkflowStoreError(unsaved)
            sendJson(response, 200, body.remove === true ? { ok: true, removed } : { ok: true, synced: false })
            return
          }
          const budget = (workflow.budget as PilotWorkflowSpec['budget'] | undefined) ?? {}
          const approval = (workflow.approval as PilotWorkflowSpec['approval'] | undefined) ?? { mode: 'before-write' }
          const recovery = (workflow.recovery as PilotWorkflowSpec['recovery'] | undefined) ?? { maxRetries: 1, backoffSeconds: 30, onFailure: 'notify' }
          const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 80) : id
          const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim().slice(0, 4000) : title
          const existing = coordinator.list().find(item => item.id === id)
          const spec: PilotWorkflowSpec = {
            id,
            title,
            prompt,
            trigger,
            budget,
            approval,
            recovery,
            enabled: body.enabled !== false,
            runsCount: existing?.runsCount ?? 0,
            consecutiveFailures: existing?.consecutiveFailures ?? 0,
            ...(existing?.lastTriggeredAt !== undefined ? { lastTriggeredAt: existing.lastTriggeredAt } : {}),
            ...(existing?.lastSessionId !== undefined ? { lastSessionId: existing.lastSessionId } : {}),
            ...(existing?.lastOutcome !== undefined ? { lastOutcome: existing.lastOutcome } : {}),
            ...(existing?.lastError !== undefined ? { lastError: existing.lastError } : {}),
          }
          coordinator.register(spec)
          sendJson(response, 200, { ok: true, synced: true, id: spec.id })
        } catch (error) {
          if (error instanceof WorkflowStoreError) {
            sendJson(response, error.code === 'workflow-limit' ? 409 : 500, { ok: false, error: error.code })
            return
          }
          sendJson(response, 400, { ok: false, error: 'invalid-payload' })
        }
      },
    }))
  }

  const disposeTool = ctx.tools.register(defineTool({
    name: PILOT_WORKFLOW_TOOL,
    description: 'Compile a user automation intent into a structured Pilot workflow with explicit trigger (cron, folder-change, web-change, task-state, or manual), execution budget cap, approval gate, and failure recovery rule. Optionally arm the workflow after explicit user approval.',
    parameters: {
      action: { type: 'string', enum: ['compile', 'arm', 'list', 'remove'] as const, required: true },
      intent: { type: 'string', description: 'Natural-language workflow intent (Chinese or English). Required for compile and arm.' },
      id: { type: 'string', description: 'Workflow ID to remove. Required for remove.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          workflow: { type: 'object', additionalProperties: true },
          workflows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          armed: { type: 'boolean' },
          removed: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const toRecord = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, never>
      if (args.action === 'list') return { workflows: coordinator.list().map(toRecord) }
      if (args.action === 'remove') {
        if (!args.id) throw new Error('Workflow ID is required.')
        return { removed: coordinator.remove(args.id) }
      }
      if (!args.intent?.trim()) throw new Error('A workflow intent description is required.')
      const compiled = compilePilotWorkflowIntent(args.intent)
      if (args.action === 'compile') {
        return { workflow: toRecord(compiled), armed: false }
      }
      const scope = routineScope(ctx, exec)
      if (!scope || !exec.agent) throw new Error('Arming a Pilot workflow requires an authorized Desktop owner session.')
      const approval = ctx.get('approval' as never, false) as ApprovalService | undefined
      if (!approval) throw new Error('Approval is unavailable for this Desktop session.')
      const en = `Arm workflow "${compiled.title}" (trigger: ${compiled.trigger.kind}, approval: ${compiled.approval.mode}, max requests: ${compiled.budget.maxRequests ?? 'default'})?`
      const zh = `确认启用自动工作流「${compiled.title}」？（触发方式：${TRIGGER_ZH_LABELS[compiled.trigger.kind]}，确认策略：${APPROVAL_ZH_LABELS[compiled.approval.mode]}，请求上限：${compiled.budget.maxRequests ?? '默认'} 次）`
      const decision = await approval.request({
        agent: exec.agent,
        callId: exec.callId,
        signal: exec.signal,
        toolName: PILOT_WORKFLOW_TOOL,
        reason: en,
        displayReason: { en, zh, 'zh-CN': zh },
      })
      if (decision !== 'allowed-once') throw new Error('Workflow activation was not approved.')

      const spec: PilotWorkflowSpec = {
        ...compiled,
        id: `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        enabled: true,
        runsCount: 0,
        consecutiveFailures: 0,
      }
      coordinator.register(spec)

      if (spec.trigger.kind === 'cron' && spec.trigger.cron) {
        const routines = ctx.get('taskBoardPersonalRoutines' as never, false) as PersonalRoutineCreator | undefined
        if (typeof routines?.create === 'function') {
          const time = dailyTimeFromCron(spec.trigger.cron)
          if (!time) {
            return { workflow: toRecord(spec), armed: false, error: 'cron schedule cannot be registered as a daily HH:MM personal routine' }
          }
          try {
            await routines.create(scope.principalId, {
              title: spec.title,
              prompt: spec.prompt,
              time,
            }, exec.signal)
          } catch (error) {
            return {
              workflow: toRecord(spec),
              armed: false,
              error: error instanceof Error ? error.message : String(error),
            }
          }
        }
      }
      return { workflow: toRecord(spec), armed: true }
    },
  }))

  return () => {
    disposed = true
    clearTimeout(deferredSyncTimer)
    for (const id of [...folderWatchers.keys()]) stopFolderWatcher(id)
    for (const id of [...webPollers.keys()]) stopWebPoller(id)
    for (const id of [...retryTimers.keys()]) clearRetryTimer(id)
    pendingApprovals.clear()
    activeRunBudgets.clear()
    disposeBudgetGuard()
    disposeTool()
    disposeTaskFinishedListener()
    disposeTaskDeletedListener()
    for (const dispose of routeDisposers) dispose()
    void disposeService()
  }
}
