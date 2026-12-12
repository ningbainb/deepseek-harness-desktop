/**
 * Loop Guard middleware: detects and breaks three unproductive tool loops
 * inside an active turn without interfering with valid retries or mutations:
 * 1. Repeated identical reads of an unchanged file range (>= 2 prior reads).
 * 2. Repeated identical failing tool calls (>= 2 consecutive identical failures).
 * 3. Redundant delegations (`subagent` / `subagent_fork` / `consult_expert`)
 *    with the exact same normalized prompt in the same turn.
 */
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

export interface LoopGuardStats {
  blockedReads: number
  blockedRetries: number
  blockedDelegations: number
  compactedResults: number
  removedBytes: number
}

export interface LoopGuardService {
  stats(): LoopGuardStats
  resetSession(sessionId: string): void
}

const READ_TOOLS = new Set(['read', 'fast_read', 'read_file', 'fs_read', 'fast_read_files'])
const WRITE_OR_MUTATION_TOOLS = new Set([
  'edit', 'write', 'multi_edit', 'edit_file', 'write_file', 'fs_edit', 'fs_write',
  'apply_patch', 'str_replace_editor', 'fast_edit_batch', 'fast_replace', 'fast_ast_rewrite',
  'bash', 'pwsh', 'shell', 'run_command', 'wsl', 'desktop_wsl',
])
const DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork', 'consult_expert'])
const JSON_READ_TOOLS = new Set(['fast_read_files', 'fast_search', 'fast_follow', 'fast_result', 'fast_stat', 'fast_ast_search', 'fast_table'])

// Only exact foreground checks are eligible. Redirects, command chains, setup
// scripts, --fix, snapshot updates and environment prefixes stay ordinary calls.
const VERIFICATION_COMMANDS = new Set([
  'npm test', 'npm run test', 'pnpm test', 'pnpm run test', 'yarn test', 'bun test',
  'npm run typecheck', 'pnpm typecheck', 'pnpm run typecheck', 'tsc --noEmit',
  'node --test', 'vitest run', 'pnpm exec vitest run', 'jest', 'pytest', 'python -m pytest',
  'go test', 'go test ./...', 'cargo test', 'cargo check',
])

function isVerification(tool: string, args: unknown): boolean {
  if ((tool !== 'bash' && tool !== 'pwsh') || !args || typeof args !== 'object') return false
  const { command, run_in_background } = args as Record<string, unknown>
  return typeof command === 'string' && !run_in_background && VERIFICATION_COMMANDS.has(command.trim())
}

function changedSource(change: unknown, cwd?: string): boolean {
  if (!change || typeof change !== 'object') return false
  const { path, before, after } = change as Record<string, unknown>
  if (typeof path !== 'string' || !/\.(?:[cm]?[jt]sx?|py|go|rs|json|toml|ya?ml)$/iu.test(path)) return false
  if (cwd) {
    const local = relative(cwd, resolve(cwd, path))
    if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) return false
  }
  return before !== after && (typeof before === 'string' || before === null) && (typeof after === 'string' || after === null)
}

/** Trust only committed SDK/nbfast edits, never a shell exit code or a preview. */
function changedVerificationInput(tool: string, value: unknown, cwd?: string): boolean {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  if (row.dryRun || row.error || row.cancelled || row.ok === false) return false
  if (tool === 'write' || tool === 'edit') return changedSource(row, cwd)
  if (tool === 'fast_edit_batch') {
    return row.ok === true && row.dryRun === false && typeof row.revision === 'string' &&
      typeof row.previousRevision === 'string' && changedSource({ path: row.path, before: row.previousRevision, after: row.revision }, cwd)
  }
  return tool === 'apply_patch' && row.phase === 'commit' && Array.isArray(row.operations) &&
    row.operations.some(item => item?.status === 'completed' && Array.isArray(item.changes) &&
      item.changes.some((change: unknown) => changedSource(change, cwd)))
}

/** Only compact an exact nbfast JSON projection. Never rebuild text from a redacted or partial result. */
function compactProjection(value: unknown, text: string): string | undefined {
  if (text.length < 256 || text.length > 131_072 || !text.startsWith('{\n  "')) return
  try {
    if (JSON.stringify(value, null, 2) !== text) return
    const compact = JSON.stringify(value)
    if (compact.length + 64 <= text.length) return compact
  } catch { /* Unknown extensions can use their original renderer. */ }
}

interface ReadTarget {
  pathKey: string
  rangeKey: string
}

interface SessionLoopState {
  readCounts: Map<string, number>
  failureCounts: Map<string, { count: number; lastError: string; verification?: { cwd?: string; edited: boolean } }>
  rechecked: Set<string>
  delegationKeys: Set<string>
  inFlightDelegationKeys: Set<string>
  lastCallKeyByCallId: Map<string, {
    toolName: string
    argsKey: string
    verification: boolean
    recheck: boolean
    readKeys?: string[]
    delegationKey?: string
  }>
}

function canonicalize(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => canonicalize(item, depth + 1))
  const sorted: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = canonicalize((value as Record<string, unknown>)[key], depth + 1)
  }
  return sorted
}

function stableHash(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(canonicalize(value ?? null))
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function normalizePathKey(rawPath: string): string {
  return process.platform === 'win32' ? rawPath.replace(/\\/gu, '/') : rawPath
}

function targetFromRecord(record: Record<string, unknown>): ReadTarget | undefined {
  const rawPath = record.path ?? record.Path ?? record.file_path ?? record.filePath ?? record.file
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return undefined
  const pathKey = normalizePathKey(rawPath)
  return { pathKey, rangeKey: `${pathKey}|${stableHash(record)}` }
}

function readTargetsFromArgs(args: unknown): ReadTarget[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return []
  const record = args as Record<string, unknown>
  const single = targetFromRecord(record)
  if (single) return [single]
  const batch = Array.isArray(record.files)
    ? record.files
    : Array.isArray(record.paths)
      ? record.paths
      : undefined
  if (!batch || batch.length === 0) return []
  const out: ReadTarget[] = []
  for (const item of batch) {
    if (typeof item === 'string' && item.trim() !== '') {
      const pathKey = normalizePathKey(item)
      out.push({ pathKey, rangeKey: `${pathKey}||` })
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const parsed = targetFromRecord(item as Record<string, unknown>)
      if (parsed) out.push(parsed)
    }
  }
  return out
}

function mutatedPathsFromArgs(args: unknown): string[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return []
  const record = args as Record<string, unknown>
  const single = targetFromRecord(record)
  if (single) return [single.pathKey]
  const list = Array.isArray(record.edits)
    ? record.edits
    : Array.isArray(record.files)
      ? record.files
      : Array.isArray(record.paths)
        ? record.paths
        : undefined
  if (!list || list.length === 0) return []
  const paths: string[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim() !== '') {
      paths.push(normalizePathKey(item))
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const parsed = targetFromRecord(item as Record<string, unknown>)
      if (parsed) paths.push(parsed.pathKey)
    }
  }
  return paths
}

function delegationPromptKey(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  const prompt = record.prompt ?? record.Prompt ?? record.question ?? record.task
  if (typeof prompt !== 'string' || prompt.trim() === '') return undefined
  // A repeated question for a different file, preset or reviewer is independent work.
  return stableHash(record)
}

function normalizeErrorSignature(raw: string): string {
  return raw
    .trim()
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/gu, '<ts>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<uuid>')
    .replace(/\b(?:req|call|pid|id)[=:\s_-]*[0-9a-f]{6,}\b/giu, '<id>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/giu, '<dur>')
    .replace(/\s+/gu, ' ')
    .slice(0, 160)
}

function extractErrorMessage(err: unknown): string | undefined {
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (err && typeof err === 'object' && !Array.isArray(err)) {
    const rec = err as { message?: unknown; code?: unknown; info?: { message?: unknown } }
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim()
    if (typeof rec.info?.message === 'string' && rec.info.message.trim()) return rec.info.message.trim()
    if (typeof rec.code === 'string' && rec.code.trim()) return rec.code.trim()
  }
  return undefined
}

function extractResultError(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const row = result as { isError?: unknown; error?: unknown; content?: unknown }
  const isError = row.isError === true || row.error !== undefined
  if (!isError) return undefined
  const errMsg = extractErrorMessage(row.error)
  if (errMsg) return normalizeErrorSignature(errMsg)
  if (Array.isArray(row.content)) {
    const firstText = row.content.find(
      item => typeof item === 'object' && item !== null && (item as { type?: unknown }).type === 'text' && typeof (item as { text?: unknown }).text === 'string',
    ) as { text?: string } | undefined
    if (firstText?.text) return normalizeErrorSignature(firstText.text)
  }
  return 'tool-error'
}

// The SDK reports a foreground process exit as a successful tool dispatch.
// Compare the failure output without retaining it in the denial message.
function verificationError(value: unknown): string | undefined {
  const row = value as { kind?: string; exitCode?: number; aborted?: boolean; timedOut?: boolean; stdout?: { text?: string }; stderr?: { text?: string } } | undefined
  if (row?.kind !== 'foreground' || !Number.isSafeInteger(row.exitCode) || !row.exitCode || row.aborted || row.timedOut) return
  const text = row.stderr?.text || row.stdout?.text || ''
  if (typeof text !== 'string') return
  return 'exit ' + row.exitCode + ' / ' + stableHash(normalizeErrorSignature(text.slice(0, 2048)))
}

export function installLoopGuard(ctx: Context): () => void {
  const sessions = new Map<string, SessionLoopState>()
  const counters: LoopGuardStats = {
    blockedReads: 0, blockedRetries: 0, blockedDelegations: 0, compactedResults: 0, removedBytes: 0,
  }

  const stateFor = (sessionId: string): SessionLoopState => {
    let state = sessions.get(sessionId)
    if (!state) {
      state = {
        readCounts: new Map(),
        failureCounts: new Map(),
        rechecked: new Set(),
        delegationKeys: new Set(),
        inFlightDelegationKeys: new Set(),
        lastCallKeyByCallId: new Map(),
      }
      sessions.set(sessionId, state)
    }
    return state
  }

  const clearSession = (sessionId: string): void => {
    sessions.delete(sessionId)
  }

  const disposeSessionEnd = ctx.on('session/disposed', session => {
    clearSession(String(session.id))
  })

  const disposeTurnEvent = ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end' || (event.type === 'user/message' && event.data?.source?.kind === 'user')) {
      clearSession(String(session.id))
    } else if (String(event.type) === 'compaction/summary' ||
      (typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace')) {
      // Old file contents can leave the prompt during compaction. A compaction
      // does not establish that a broken command has been fixed.
      const state = sessions.get(String(session.id))
      state?.readCounts.clear()
      state?.delegationKeys.clear()
    }
  })

  const disposePre = ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec.agent?.session?.id ? String(exec.agent.session.id) : undefined
    if (!sessionId) return next()
    const state = stateFor(sessionId)
    const toolName = exec.name

    // Any mutating tool invalidates cached unchanged-file read tracking.
    const verification = isVerification(toolName, exec.arguments)
    // A test script can still regenerate source files or snapshots.
    if (WRITE_OR_MUTATION_TOOLS.has(toolName)) {
      const mutated = mutatedPathsFromArgs(exec.arguments)
      if (mutated.length > 0) {
        for (const pathKey of mutated) {
          for (const key of state.readCounts.keys()) {
            if (key.startsWith(`${pathKey}|`)) state.readCounts.delete(key)
          }
        }
      } else {
        state.readCounts.clear()
      }
    }

    // 1. Repeated identical unchanged file reads (block on 3rd identical read).
    const readTargets = READ_TOOLS.has(toolName) ? readTargetsFromArgs(exec.arguments) : []
    for (const target of readTargets) target.rangeKey += `|${toolName}`
    if (readTargets.length > 0) {
      const allRepeated = readTargets.every(target => (state.readCounts.get(target.rangeKey) ?? 0) >= 2)
      if (allRepeated) {
        counters.blockedReads += 1
        const label = readTargets.length === 1 ? readTargets[0]!.pathKey : `${readTargets.length} files`
        const minPrior = Math.min(...readTargets.map(target => state.readCounts.get(target.rangeKey) ?? 0))
        return {
          kind: 'deny',
          reason: `Loop Guard: this exact file range (${label}) was already read ${minPrior} times in this turn without any modification. Reuse the earlier output or inspect a different range.`,
        }
      }
    }

    // 2. Repeated identical failing tool calls (block on 3rd consecutive identical failure).
    const argsKey = `${toolName}:${stableHash(exec.arguments)}`
    const priorFailure = state.failureCounts.get(argsKey)
    const recheck = verification && priorFailure?.verification?.edited === true && !state.rechecked.has(argsKey)
    if (priorFailure && priorFailure.count >= 2 && !recheck) {
      counters.blockedRetries += 1
      return {
        kind: 'deny',
        reason: `Loop Guard: identical ${toolName} call already failed ${priorFailure.count} times (${priorFailure.lastError}). Inspect the error and adjust arguments or approach before retrying.`,
      }
    }
    if (recheck) state.rechecked.add(argsKey)

    // 3. Redundant delegation with identical prompt in the same turn (completed or in-flight).
    let pendingDelegationKey: string | undefined
    if (DELEGATION_TOOLS.has(toolName)) {
      const promptKey = delegationPromptKey(exec.arguments)
      if (promptKey) {
        const key = `${toolName}:${promptKey}`
        if (state.delegationKeys.has(key) || state.inFlightDelegationKeys.has(key)) {
          counters.blockedDelegations += 1
          return {
            kind: 'deny',
            reason: `Loop Guard: a ${toolName} call with the same prompt already ran in this turn. Reuse its result or narrow the task before delegating again.`,
          }
        }
        state.inFlightDelegationKeys.add(key)
        pendingDelegationKey = key
      }
    }

    if (exec.callId) {
      state.lastCallKeyByCallId.set(exec.callId, {
        toolName,
        argsKey,
        verification,
        recheck,
        ...(readTargets.length > 0 ? { readKeys: readTargets.map(target => target.rangeKey) } : {}),
        ...(pendingDelegationKey ? { delegationKey: pendingDelegationKey } : {}),
      })
    }
    let admitted = false
    try {
      const decision = await next()
      admitted = decision?.kind === 'allow' || decision?.kind === 'ask'
      return decision
    } finally {
      if (!admitted) {
        if (recheck) state.rechecked.delete(argsKey)
        if (pendingDelegationKey) state.inFlightDelegationKeys.delete(pendingDelegationKey)
        if (exec.callId) state.lastCallKeyByCallId.delete(exec.callId)
      }
    }
  })

  const disposePost = ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const sessionId = exec.agent?.session?.id ? String(exec.agent.session.id) : undefined
    if (!sessionId || !exec.callId) return decision
    const state = sessions.get(sessionId)
    const meta = state?.lastCallKeyByCallId.get(exec.callId)
    if (!state || !meta) return decision
    state.lastCallKeyByCallId.delete(exec.callId)
    if (meta.delegationKey) {
      state.inFlightDelegationKeys.delete(meta.delegationKey)
    }

    if (decision && decision.kind !== 'accept') return decision
    const errorSig = extractResultError(result) ?? (meta.verification ? verificationError(result.value) : undefined)
    if (errorSig) {
      const prev = state.failureCounts.get(meta.argsKey)
      const cwd = (result.value as { cwd?: unknown } | undefined)?.cwd
      state.failureCounts.set(meta.argsKey, {
        count: prev && prev.lastError === errorSig ? prev.count + 1 : 1,
        lastError: errorSig,
        ...(meta.verification ? { verification: { cwd: typeof cwd === 'string' ? cwd : undefined, edited: false } } : {}),
      })
    } else {
      state.failureCounts.delete(meta.argsKey)
      if (WRITE_OR_MUTATION_TOOLS.has(meta.toolName) && !exec.signal?.aborted) {
        for (const { count, verification } of state.failureCounts.values()) {
          if (count >= 2 && verification && !verification.edited && changedVerificationInput(meta.toolName, result.value, verification.cwd)) {
            verification.edited = true
          }
        }
      }
      if (meta.delegationKey) {
        state.delegationKeys.add(meta.delegationKey)
      }
      const batch = result.value as { items?: { error?: string }[]; spilled?: boolean; error?: string } | undefined
      if (meta.readKeys && !(batch?.error || batch?.spilled || (Array.isArray(batch?.items) && batch.items.some(item => item?.error)))) {
        for (const rangeKey of meta.readKeys) {
          state.readCounts.set(rangeKey, (state.readCounts.get(rangeKey) ?? 0) + 1)
        }
      }
      if (decision?.kind === 'accept' && !exec.parent && !result.isError && JSON_READ_TOOLS.has(exec.name) &&
        decision.content === undefined && decision.value === undefined && result.content.length === 1) {
        const original = result.content[0]
        if (original?.type === 'text') {
          const text = compactProjection(result.value, original.text)
          if (text) {
            counters.compactedResults++
            // The only removed characters are ASCII indentation, spaces, and newlines.
            counters.removedBytes += original.text.length - text.length
            return { ...decision, content: [{ ...original, text }] }
          }
        }
      }
    }
    return decision
  })

  // A pending approval can be denied or cancelled after pre-execution, bypassing post-execute.
  const disposeResult = ctx.on('tools/result', exec => {
    const state = exec.agent && sessions.get(String(exec.agent.session.id))
    const meta = state?.lastCallKeyByCallId.get(exec.callId)
    if (meta?.delegationKey) state?.inFlightDelegationKeys.delete(meta.delegationKey)
    if (meta?.recheck) state?.rechecked.delete(meta.argsKey)
    state?.lastCallKeyByCallId.delete(exec.callId)
    return undefined
  })
  const service: LoopGuardService = {
    stats: () => ({ ...counters }),
    resetSession: clearSession,
  }
  const disposeService = ctx.provide('loopGuard' as never, service)

  return () => {
    disposePre()
    disposePost()
    disposeResult()
    disposeSessionEnd()
    disposeTurnEvent()
    void disposeService()
  }
}
