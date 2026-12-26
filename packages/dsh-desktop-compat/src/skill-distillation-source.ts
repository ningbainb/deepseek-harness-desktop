import { createHash } from 'node:crypto'
import { isAbsolute, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq, type SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionEventWindow, SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import { isPlainRecord } from './plain-record.mjs'
import { workspaceDirectory, type WorkspaceDirectories } from './workspace-directory.ts'

export interface SkillDistillationStep {
  kind:
    | 'calendar-all-day'
    | 'calendar-timed'
    | 'calendar-mixed'
    | 'epub'
    | 'zip'
    | 'file-ops'
    | 'shell-test'
    | 'spreadsheet'
    | 'document'
    | 'code-review'
  recovered: boolean
}

interface SkillDistillationInput {
  sessionId: string
  workspaceId: string
  requestId: string
  promptDigest: string
  afterSeq: number
  startedAt: number
  finishedAt: number
}

export interface DesktopSkillDistillationSource {
  read(input: SkillDistillationInput, signal?: AbortSignal): Promise<readonly SkillDistillationStep[] | undefined>
}

type Services = {
  sessionQuery: Pick<SessionQueryEngine, 'readEvent'>
  sessions: Pick<Context['sessions'], 'get'>
  workspaceRegistry: Pick<Context['workspaceRegistry'], 'list'> & WorkspaceDirectories
}

const WINDOW_AFTER = 50
const MAX_UTILITY_STEPS = 4
const MAX_STEPS = 8
const MAX_CALLS = 24
const MAX_ARGUMENT_BYTES = 768 * 1024
const MAX_FILE_BYTES = 40 * 1024 * 1024
const ID = /^[a-z0-9][a-z0-9._:-]{0,159}$/iu
const DIGEST = /^[a-f0-9]{64}$/u
const INVALID_PATH_PART = /[<>:"|?*\x00-\x1f\x7f\ufffd]|[. ]$/u
const DEVICE_PATH = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?: *\.|$)/iu
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u
const DATE_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/u

type UtilityOperation = 'ics' | 'epub' | 'zip'
type GeneralOperation = 'file-ops' | 'shell-test' | 'spreadsheet' | 'document' | 'code-review'
type Operation = UtilityOperation | GeneralOperation
type OperationEvidence = { operation: Operation; kind?: SkillDistillationStep['kind']; isUtility: boolean }
type MatchedCall = OperationEvidence & { seq: number; settled: boolean }

const GENERAL_TOOL_KINDS: Readonly<Record<string, GeneralOperation>> = {
  read: 'file-ops',
  edit: 'file-ops',
  write: 'file-ops',
  apply_patch: 'file-ops',
  str_replace_editor: 'file-ops',
  multi_edit: 'file-ops',
  fast_read: 'file-ops',
  fast_read_files: 'file-ops',
  fast_edit_batch: 'file-ops',
  fast_replace: 'file-ops',
  fast_ast_rewrite: 'file-ops',
  fast_search: 'file-ops',
  fast_find: 'file-ops',
  fast_discover: 'file-ops',
  fast_stat: 'file-ops',
  fast_result: 'file-ops',
  fast_follow: 'file-ops',
  fast_glob: 'file-ops',
  find_files: 'file-ops',
  list_dir: 'file-ops',
  bash: 'shell-test',
  pwsh: 'shell-test',
  shell: 'shell-test',
  run_command: 'shell-test',
  wsl: 'shell-test',
  desktop_wsl: 'shell-test',
  create_xlsx: 'spreadsheet',
  fast_read_table: 'spreadsheet',
  fast_analyze_table: 'spreadsheet',
  create_docx: 'document',
  create_pptx: 'document',
  create_pdf: 'document',
  create_artifact: 'document',
  git_diff: 'code-review',
  fast_diff: 'code-review',
  fast_outline: 'code-review',
  fast_ast_search: 'code-review',
  fast_repo_map: 'code-review',
  code_review: 'code-review',
  fast_symbols: 'code-review',
}

function isSupportedToolName(name: unknown): name is string {
  return name === 'utility_kit' || (typeof name === 'string' && Object.hasOwn(GENERAL_TOOL_KINDS, name))
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value as Record<string, unknown> : undefined
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

function isPassiveContext(source: Record<string, unknown> | undefined): boolean {
  if (source?.kind === 'skill-catalog') {
    return source.form === 'catalog' && Array.isArray(source.entries) && onlyKeys(source, ['kind', 'form', 'entries'])
  }
  return (source?.kind === 'runtime-context' || source?.kind === 'time-context') && source.form === 'snapshot'
    && Array.isArray(source.sections) && onlyKeys(source, ['kind', 'form', 'sections'])
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !!value.trim() && !/[\uD800-\uDFFF]/u.test(value)
}

function optionalText(value: unknown, max: number): boolean {
  return value === undefined || text(value, max)
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function workspacePath(value: unknown): value is string {
  if (!text(value, 2048)) return false
  const components = value.split(/[\\/]/u)
  return components.length <= 20 && components.every(part => part.length > 0 && part !== '.' && part !== '..'
    && part.toLowerCase() !== '.git' && Buffer.byteLength(part) <= 240 && !INVALID_PATH_PART.test(part) && !DEVICE_PATH.test(part))
}

function filename(value: unknown, operation: UtilityOperation): value is string {
  return workspacePath(value) && !/[\\/]/u.test(value) && value.toLowerCase().endsWith(`.${operation}`)
}

function jsonRecord(value: unknown, maxBytes: number): Record<string, unknown> | undefined {
  if (!text(value, maxBytes) || Buffer.byteLength(value) > maxBytes) return
  try { return record(JSON.parse(value)) } catch { return undefined }
}

function calendarForm(value: unknown): 'all-day' | 'timed' | undefined {
  if (typeof value !== 'string') return
  if (DATE.test(value)) return 'all-day'
  if (DATE_TIME.test(value)) return 'timed'
}

function calendarArguments(value: unknown): OperationEvidence | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 50) return
  const forms = new Set<'all-day' | 'timed' | undefined>()
  for (const item of value) {
    const event = record(item)
    if (!event || !onlyKeys(event, ['summary', 'start', 'end', 'description', 'location'])
      || !text(event.summary, 512) || !text(event.start, 32) || !optionalText(event.end, 32)
      || !optionalText(event.description, 4096) || !optionalText(event.location, 512)) return
    const form = calendarForm(event.start)
    forms.add(event.end === undefined || calendarForm(event.end) === form ? form : undefined)
  }
  // An invalid date format can explain a failed attempt. Only the later
  // successful call with a recognized format supplies a calendar step.
  if (forms.has(undefined)) return { operation: 'ics', isUtility: true }
  return { operation: 'ics', kind: forms.size > 1 ? 'calendar-mixed' : forms.has('timed') ? 'calendar-timed' : 'calendar-all-day', isUtility: true }
}

function epubArguments(value: unknown): boolean {
  const book = record(value)
  if (!book || !onlyKeys(book, ['title', 'author', 'language', 'chapters']) || !text(book.title, 512)
    || !optionalText(book.author, 512) || !optionalText(book.language, 48) || !Array.isArray(book.chapters)
    || !book.chapters.length || book.chapters.length > 32) return false
  let bytes = 0
  for (const item of book.chapters) {
    const chapter = record(item)
    if (!chapter || !onlyKeys(chapter, ['title', 'body']) || !text(chapter.title, 512) || !text(chapter.body, 65_536)) return false
    bytes += Buffer.byteLength(chapter.body)
    if (bytes > 512 * 1024) return false
  }
  return true
}

function operationArguments(toolName: string, raw: unknown): OperationEvidence | undefined {
  if (toolName !== 'utility_kit') {
    const general = GENERAL_TOOL_KINDS[toolName]
    if (!general) return undefined
    if (typeof raw === 'string' && Buffer.byteLength(raw) > MAX_ARGUMENT_BYTES) return undefined
    return { operation: general, kind: general, isUtility: false }
  }
  const args = jsonRecord(raw, MAX_ARGUMENT_BYTES)
  if (!args) return
  const { operation } = args
  if (operation !== 'ics' && operation !== 'epub' && operation !== 'zip') return
  if (args.filename !== undefined && !filename(args.filename, operation)) return
  switch (operation) {
    case 'ics':
      return onlyKeys(args, ['operation', 'events', 'filename']) ? calendarArguments(args.events) : undefined
    case 'epub':
      if (onlyKeys(args, ['operation', 'book', 'filename']) && epubArguments(args.book)) return { operation, kind: 'epub', isUtility: true }
      break
    case 'zip':
      if (onlyKeys(args, ['operation', 'paths', 'filename']) && Array.isArray(args.paths)
        && args.paths.length > 0 && args.paths.length <= 128 && args.paths.every(workspacePath)) return { operation, kind: 'zip', isUtility: true }
      break
  }
}

function witnessedArtifact(content: unknown, meta: unknown, operation: UtilityOperation): boolean {
  if (!Array.isArray(content) || content.length !== 2) return false
  const output = record(content[0])
  const file = record(content[1])
  const attachment = file?.type === 'file' ? record(file.attachment) : undefined
  if (!attachment || !onlyKeys(attachment, ['name', 'attachmentId', 'bytes']) || !filename(attachment.name, operation)
    || typeof attachment.attachmentId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(attachment.attachmentId)
    || !positiveInteger(attachment.bytes) || attachment.bytes > MAX_FILE_BYTES) return false

  const summary = output?.type === 'text' ? jsonRecord(output.text, 4096) : undefined
  if (!summary || !onlyKeys(summary, ['operation', 'entryCount', 'paths', 'files'])
    || summary.operation !== operation || summary.entryCount !== 1 || !Array.isArray(summary.paths) || summary.paths.length !== 1
    || summary.paths[0] !== attachment.name || !Array.isArray(summary.files) || summary.files.length !== 1
    || !isDeepStrictEqual(summary.files[0], { name: attachment.name, bytes: attachment.bytes })) return false

  if (meta === null || meta === undefined) return true // The local-only file may have no optional download grant.
  const receipt = record(meta)
  return !!receipt && onlyKeys(receipt, ['version', 'proof', 'files']) && receipt.version === 1
    && typeof receipt.proof === 'string' && DIGEST.test(receipt.proof)
    && Array.isArray(receipt.files) && receipt.files.length === 1 && isDeepStrictEqual(receipt.files[0], attachment)
}

function validInput(input: SkillDistillationInput): boolean {
  return [input.sessionId, input.workspaceId, input.requestId].every(id => typeof id === 'string' && ID.test(id) && id.trim() === id)
    && typeof input.promptDigest === 'string' && input.promptDigest.length === 64 && DIGEST.test(input.promptDigest)
    && Number.isSafeInteger(input.afterSeq) && input.afterSeq >= -1 && input.afterSeq < Number.MAX_SAFE_INTEGER - WINDOW_AFTER
    && Number.isSafeInteger(input.startedAt) && input.startedAt >= 0
    && Number.isSafeInteger(input.finishedAt) && input.finishedAt >= input.startedAt
}

function matchingHeader(header: SessionHeader, input: SkillDistillationInput, path: string): boolean {
  return header.id === input.sessionId && header.version === SESSION_FORMAT_VERSION && header.isSeeded === false
    && header.parentSession === undefined && header.origin === undefined && (header.delegationDepth ?? 0) === 0
    && typeof header.cwd === 'string' && isAbsolute(header.cwd) && relative(path, header.cwd) === ''
    && Number.isSafeInteger(header.createdAt) && header.createdAt >= 0 && header.createdAt <= input.finishedAt
}

function readSteps(window: SessionEventWindow, input: SkillDistillationInput): readonly SkillDistillationStep[] | undefined {
  const { events, startSeq, endSeq, target } = window
  if (!Array.isArray(events) || !events.length || events.length > WINDOW_AFTER + 1
    || startSeq !== input.afterSeq + 1 || endSeq !== startSeq + events.length - 1 || target.seq !== startSeq) return

  let turn: number | undefined
  let step = 0
  let stepOpen = false
  let promptSeen = false
  let completed = false
  let outsideExecution = false
  let callCount = 0
  const calls = new Map<string, MatchedCall>()
  const failures = new Map<Operation, number>()
  const steps: (SkillDistillationStep & { seq: number })[] = []

  for (const [index, event] of events.entries()) {
    if (!event || typeof event.type !== 'string' || event.seq !== startSeq + index || !Number.isSafeInteger(event.time) || event.time < 0) return
    if (event.time > input.finishedAt) {
      outsideExecution = true
      continue
    }
    if (outsideExecution || (turn !== undefined && event.time < input.startedAt)) return

    switch (event.type) {
      case 'turn/start':
        if (turn !== undefined || !positiveInteger(event.data?.turn) || (input.afterSeq === -1 && event.data.turn !== 1)
          || event.time < input.startedAt || event.time < window.session.createdAt) return
        turn = event.data.turn
        break
      case 'step/start':
        if (!turn || completed || stepOpen || event.data?.turn !== turn || event.data.step !== step + 1) return
        step = event.data.step
        stepOpen = true
        break
      case 'step/end':
        if (!stepOpen || !promptSeen || event.data?.turn !== turn || event.data.step !== step
          || [...calls.values()].some(call => !call.settled)) return
        stepOpen = false
        calls.clear()
        break
      case 'turn/end':
        if (!turn || completed || stepOpen || !promptSeen || event.data?.turn !== turn
          || event.data.reason?.kind !== 'completed' || failures.size || !steps.length) return
        completed = true
        break
      case 'user/message': {
        if (!stepOpen || event.surfaceOp !== 'append' || event.data?.role !== 'user') return
        const source = record(event.data.source)
        if (isPassiveContext(source)) break
        const content = event.data.content
        if (promptSeen || step !== 1 || source?.kind !== 'user' || source.rpcId !== input.requestId
          || !onlyKeys(source, ['kind', 'rpcId', 'clientTimeZone']) || !optionalText(source.clientTimeZone, 64)
          || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' || !text(content[0].text, 65_536)
          || createHash('sha256').update(content[0].text).digest('hex') !== input.promptDigest) return
        promptSeen = true
        break
      }
      case 'tool/call': {
        const call = event.data
        if (!stepOpen || !promptSeen || call?.turn !== turn || call.step !== step
          || !isSupportedToolName(call.name) || !text(call.callId, 160) || calls.has(call.callId) || ++callCount > MAX_CALLS) return
        const operation = operationArguments(call.name, call.arguments)
        if (!operation) return
        calls.set(call.callId, { ...operation, seq: event.seq, settled: false })
        break
      }
      case 'tool/result': {
        const result = event.data
        const message = result?.message
        if (!stepOpen || !promptSeen || result?.turn !== turn || result.step !== step
          || event.surfaceOp !== 'append' || message?.role !== 'tool' || message.source?.kind !== 'tool'
          || message.source.callId !== message.toolCallId || typeof message.isError !== 'boolean') return
        const call = calls.get(message.toolCallId)
        if (!call || call.settled || event.sourceEventSeqs?.length !== 1 || event.sourceEventSeqs[0] !== call.seq) return
        call.settled = true
        if (result.error !== undefined) return // Structured refusals or cancellations are never retry evidence.
        if (message.isError) {
          const content = message.content
          if (call.isUtility) {
            if (result.meta != null || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text'
              || !text(content[0].text, 4096) || !content[0].text.startsWith('Error: ')) return
          } else if (!Array.isArray(content) || content.length === 0) {
            return
          }
          failures.set(call.operation, event.seq)
          break
        }
        if (!call.kind) return
        if (call.isUtility) {
          if (!witnessedArtifact(message.content, result.meta, call.operation as UtilityOperation)) return
        } else if (!Array.isArray(message.content) || message.content.length === 0) {
          return
        }
        const lastFailure = failures.get(call.operation)
        const recovered = lastFailure !== undefined && lastFailure < call.seq
        if (recovered) failures.delete(call.operation)
        const previous = steps.at(-1)
        if (!call.isUtility && previous && previous.kind === call.kind) {
          if (recovered) previous.recovered = true
        } else {
          steps.push({ kind: call.kind, recovered, seq: call.seq })
          const allUtility = steps.every(stepItem => stepItem.kind === 'calendar-all-day' || stepItem.kind === 'calendar-timed' || stepItem.kind === 'calendar-mixed' || stepItem.kind === 'epub' || stepItem.kind === 'zip')
          if (steps.length > (allUtility ? MAX_UTILITY_STEPS : MAX_STEPS)) return
        }
        break
      }
      case 'assistant/message': {
        const content = event.data?.message?.content
        if (!stepOpen || !promptSeen || event.data?.turn !== turn || event.data.step !== step || event.data.interrupted
          || !Array.isArray(content) || content.length > 256
          || content.some(part => part?.type === 'tool-call' && !isSupportedToolName(part.name))) return
        break
      }
      default:
        if (event.type === 'session/end-seed' || /^(?:tool|tool-workflow|command)\//u.test(event.type)) return
    }
  }

  if (!completed || (!outsideExecution && events.length === WINDOW_AFTER + 1)) return
  return steps.sort((left, right) => left.seq - right.seq).map(({ kind, recovered }) => ({ kind, recovered }))
}

export function createDesktopSkillDistillationSource({ sessionQuery, sessions, workspaceRegistry }: Services): DesktopSkillDistillationSource {
  const workspaceFor = (input: SkillDistillationInput): string | undefined => {
    const memberships = workspaceRegistry.list().filter(item => item.sessionIds.some(id => id === input.sessionId))
    const workspace = memberships[0]
    if (memberships.length === 1 && workspace?.id === input.workspaceId) return workspaceDirectory(workspaceRegistry, workspace)
  }

  return {
    async read(input, signal) {
      try {
        if (signal?.aborted || !validInput(input)) return
        const path = workspaceFor(input)
        if (path === undefined) return
        const sessionId = SessionId(input.sessionId)
        const live = sessions.get(sessionId)
        if (live && !matchingHeader(live.header, input, path)) return

        // The stored cursor is inclusive. A blank session's -1 starts at event 0.
        const seq = SessionSeq(input.afterSeq + 1)
        const window = await sessionQuery.readEvent({ sessionId, seq, after: WINDOW_AFTER }, signal)
        if (signal?.aborted || window.inheritedEventCount !== 0 || !matchingHeader(window.session, input, path)
          || workspaceFor(input) !== path || sessions.get(sessionId) !== live
          || (live && !isDeepStrictEqual(live.header, window.session))) return
        return readSteps(window, input)
      } catch {
        // Evidence can disappear or become unreadable. Raw SDK errors can contain private transcript data.
        return undefined
      }
    },
  }
}
