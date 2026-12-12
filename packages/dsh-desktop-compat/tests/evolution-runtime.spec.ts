import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { installLoopGuard, type LoopGuardService } from '../src/loop-guard.ts'
import { installContextBudgetService, type ContextBudgetService } from '../src/context-budget.ts'
import { installCacheOptimizer, type CacheOptimizerService } from '../src/cache-optimizer.ts'
import { registerPilotWorkflowRuntime, type WorkflowTriggerCoordinator } from '../src/workflow-triggers.ts'

describe('7.0 Evolution runtime optimizations', () => {
  it('Loop Guard handles fast_read_files, fast_edit_batch invalidation, and allows retrying failed delegations', async () => {
    const ctx = new Context()
    const dispose = installLoopGuard(ctx)
    try {
      const guard = ctx.get('loopGuard' as never, false) as LoopGuardService
      const session = { id: 'sess-loop' }
      const agent = { session }

      const runCall = async (callId: string, name: string, args: unknown, result: unknown) => {
        const pre = await ctx.bail('tools/pre-execute' as never, { agent, callId, name, arguments: args } as never, async () => ({ kind: 'allow' })) as { kind?: string }
        if (pre?.kind === 'deny') return pre
        await ctx.bail('tools/post-execute' as never, { agent, callId, name, arguments: args } as never, result as never, async () => undefined)
        return pre
      }

      // 1. fast_read_files repeated 3x without mutation -> 3rd denied
      const batchArgs = { files: [{ path: 'src/a.ts', startLine: 1, endLine: 40 }] }
      expect((await runCall('c1', 'fast_read_files', batchArgs, { isError: false, content: [{ type: 'text', text: 'ok' }] }))?.kind).toBe('allow')
      expect((await runCall('c2', 'fast_read_files', batchArgs, { isError: false, content: [{ type: 'text', text: 'ok' }] }))?.kind).toBe('allow')
      expect((await runCall('c3', 'fast_read_files', batchArgs, { isError: false, content: [{ type: 'text', text: 'ok' }] }))?.kind).toBe('deny')
      expect(guard.stats().blockedReads).toBe(1)

      // 2. fast_edit_batch invalidates cached read count for src/a.ts -> next read allowed
      expect((await runCall('c4', 'fast_edit_batch', { edits: [{ path: 'src/a.ts' }] }, { isError: false, content: [] }))?.kind).toBe('allow')
      expect((await runCall('c5', 'fast_read_files', batchArgs, { isError: false, content: [{ type: 'text', text: 'ok' }] }))?.kind).toBe('allow')

      // 3. Failed delegation can be retried; succeeded delegation blocks duplicate
      const delArgs = { prompt: 'Check module exports' }
      expect((await runCall('d1', 'subagent', delArgs, { isError: true, error: { message: 'Temporary timeout 2026-12-08T10:00:00Z' } }))?.kind).toBe('allow')
      expect((await runCall('d2', 'subagent', delArgs, { isError: false, content: [{ type: 'text', text: 'done' }] }))?.kind).toBe('allow')
      expect((await runCall('d3', 'subagent', delArgs, { isError: false, content: [{ type: 'text', text: 'done' }] }))?.kind).toBe('deny')
      expect(guard.stats().blockedDelegations).toBe(1)

      // 4. Structured error with different timestamps still recognized as identical failure
      const failArgs = { command: 'npm test', b: 2, a: 1 }
      const failArgsReordered = { a: 1, b: 2, command: 'npm test' }
      expect((await runCall('f1', 'bash', failArgs, { isError: true, error: { message: 'Failed at 2026-12-08T10:01:00Z req=abcdef12' } }))?.kind).toBe('allow')
      expect((await runCall('f2', 'bash', failArgsReordered, { isError: true, error: { message: 'Failed at 2026-12-08T10:02:30Z req=99887766' } }))?.kind).toBe('allow')
      expect((await runCall('f3', 'bash', failArgs, { isError: true, error: { message: 'Failed' } }))?.kind).toBe('deny')
      expect(guard.stats().blockedRetries).toBe(1)

      // A failed test process is a successful shell dispatch in the SDK.
      const cwd = join(tmpdir(), 'check-workspace')
      const command = { command: 'npm test', workdir: cwd }
      const failed = { isError: false, content: [], value: { kind: 'foreground', exitCode: 1, cwd, stderr: { text: 'test failed' } } }
      const runCheck = async (id: string, args = command) => (await runCall(id, 'pwsh', args, failed)).kind
      expect(await runCheck('v1')).toBe('allow')
      expect(await runCheck('v2')).toBe('allow')
      expect(await runCheck('v3')).toBe('deny')
      expect(await runCheck('other-dir', { ...command, workdir: join(tmpdir(), 'other') })).toBe('allow')
      for (let n = 0; n < 3; n++) {
        expect(await runCheck('compound-' + n, { ...command, command: 'npm test && npm run update' })).toBe('allow')
      }
      await runCall('stat', 'fast_stat', { path: 'a.ts' }, { isError: false, content: [] })
      await runCall('preview', 'fast_edit_batch', { path: 'a.ts', dryRun: true }, {
        isError: false, value: { ok: true, dryRun: true, path: 'a.ts', previousRevision: 'a', nextRevision: 'b' },
      })
      const edit = (id: string, path: string) => runCall(id, 'edit', { file_path: path }, {
        isError: false, value: { path, before: 'a', after: 'b' },
      })
      await edit('unrelated', join(tmpdir(), 'elsewhere', 'a.ts'))
      await edit('outside-relative', join('..', 'elsewhere', 'a.ts'))
      expect(await runCheck('v4')).toBe('deny')
      await edit('fix', join(cwd, 'a.ts'))
      expect(await runCheck('v5')).toBe('allow')
      await edit('more', join(cwd, 'b.ts'))
      expect(await runCheck('v6')).toBe('deny')
      ctx.emit('session/event', session as never, { type: 'turn/end' } as never)
      expect(await runCheck('v7')).toBe('allow')
    } finally {
      dispose()
    }
  })

  it('Context Budget uses resolved model contextWindow, disjoint cacheWriteTokens, and exposes pressureForSession', async () => {
    const ctx = new Context()
    ctx.provide('llm' as never, {
      resolveModelInfo: vi.fn(async () => ({
        provider: 'anthropic',
        id: 'claude-small',
        name: 'Claude Small',
        context: { contextWindow: 100_000 },
      })),
    } as never)
    const dispose = installContextBudgetService(ctx)
    try {
      const service = ctx.get('contextBudget' as never, false) as ContextBudgetService
      const small = service.allocate(4_096, 'local')
      expect(small.contextWindow).toBe(4_096)
      expect(small.outputReserve + small.systemBudget + small.memoryBudget + small.toolsBudget + small.historyBudget).toBe(4_096)
      expect(service.assessPressure(2_800, small).level).toBe('critical')
      const runStream = async (usage: { inputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }) => {
        const iter = (ctx as unknown as {
          waterfall: (name: string, req: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>
        })
        // Invoke llm/stream middleware chain directly via Cordis emit/hook helper
        const hooks = (ctx as unknown as {
          _hooks?: Map<string, unknown[]>
        })
        void iter
        void hooks
        const gen = ctx.bail('llm/stream' as never, {
          provider: 'anthropic',
          model: 'claude-small',
          sessionId: 'sess-ctx',
          messages: [],
        } as never, async function* () {
          yield { type: 'usage', usage: { outputTokens: 200, ...usage } }
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
        }) as AsyncIterable<unknown>
        for await (const _chunk of gen) { /* drain */ }
      }

      // First call warms model window cache (100k)
      await runStream({ inputTokens: 10_000, cacheReadTokens: 20_000, cacheWriteTokens: 10_000 })
      await new Promise(resolve => setTimeout(resolve, 20))
      // Second call uses real 100k window (output reserve 8192 -> usable 91808); 82k used -> ~89% -> critical
      await runStream({ inputTokens: 20_000, cacheReadTokens: 40_000, cacheWriteTokens: 22_000 })
      const pressure = service.pressureForSession('sess-ctx')
      expect(pressure).toBeDefined()
      expect(pressure?.usedTokens).toBe(82_000)
      expect(pressure?.level).toBe('critical')
      expect(pressure?.shouldCompact).toBe(true)
      await runStream({ inputTokens: 0 })
      expect(service.pressureForSession('sess-ctx')).toBeUndefined()
      expect(service.stats().monitoredRequests).toBe(2)
    } finally {
      dispose()
    }
  })

  it('Cache Optimizer includes cacheWriteTokens in hitRatio denominator and tracks mid-session prefix busts', async () => {
    const ctx = new Context()
    const dispose = installCacheOptimizer(ctx)
    try {
      const cache = ctx.get('cacheOptimizer' as never, false) as CacheOptimizerService
      const runStream = async (systemPrompt: string, usage: { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) => {
        const gen = ctx.bail('llm/stream' as never, {
          provider: 'anthropic',
          model: 'claude-sonnet-4',
          sessionId: 'sess-cache',
          messages: [{ role: 'system', content: systemPrompt }],
        } as never, async function* () {
          yield { type: 'usage', usage: { outputTokens: 100, ...usage } }
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
        }) as AsyncIterable<unknown>
        for await (const _chunk of gen) { /* drain */ }
      }

      await runStream('Stable system prompt v1', { inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 4000 })
      await runStream('Stable system prompt v1', { inputTokens: 1000, cacheReadTokens: 4000, cacheWriteTokens: 0 })
      // Mutating leading system message mid-session counts as prefix bust
      await runStream('Mutated system prompt v2', { inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 4000 })
      await runStream('Mutated system prompt v2', { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

      const snap = cache.snapshot()
      expect(snap.totalRequests).toBe(3)
      expect(snap.totalCacheReadTokens).toBe(4000)
      expect(snap.totalCacheWriteTokens).toBe(8000)
      // 4000 / (3000 + 4000 + 8000) = 4000 / 15000 = 0.267
      expect(snap.hitRatio).toBe(0.267)
      expect(snap.prefixBustCount).toBe(1)
    } finally {
      dispose()
    }
  })

  it('Pilot workflow runtime listens to task-board/execution-finished, cleans up on task-deleted, and enforces before-run approval', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-pilot-wf-'))
    const wsDir = join(tmpHome, 'workspace')
    const watchedSubdir = join(wsDir, 'inbox')
    mkdirSync(watchedSubdir, { recursive: true })
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = tmpHome

    const ctx = new Context()
    ctx.provide('tools' as never, { register: vi.fn(() => () => {}) } as never)
    ctx.provide('workspaceRegistry' as never, { list: () => [{ id: 'ws-1', path: wsDir }] } as never)
    const approvalEvents: unknown[] = []
    ;(ctx as unknown as { on: (e: string, cb: (p: unknown) => void) => void }).on('pilot/workflow-approval-required', p => approvalEvents.push(p))

    const dispose = registerPilotWorkflowRuntime(ctx)
    try {
      const coordinator = ctx.get('workflowTriggerCoordinator' as never, false) as WorkflowTriggerCoordinator
      coordinator.register({
        id: 'task:t-1',
        title: 'After Build',
        prompt: 'Summarize build result',
        trigger: { kind: 'task-state', sourceTaskId: 'build-1', onTaskState: 'failed' },
        budget: { maxRequests: 5 },
        approval: { mode: 'before-run' },
        recovery: { maxRetries: 1, backoffSeconds: 10, onFailure: 'notify' },
        enabled: true,
        runsCount: 0,
        consecutiveFailures: 0,
      })

      // 'done' should NOT match onTaskState: 'failed'
      ;(ctx as unknown as { emit: (e: string, p: unknown) => void }).emit('task-board/execution-finished', {
        taskId: 'build-1', status: 'done', title: 'Build', sessionId: 's-1',
      })
      expect(coordinator.recentTriggers()).toHaveLength(0)

      // 'failed' SHOULD match and queue before-run approval
      ;(ctx as unknown as { emit: (e: string, p: unknown) => void }).emit('task-board/execution-finished', {
        taskId: 'build-1', status: 'failed', title: 'Build', sessionId: 's-1',
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(coordinator.recentTriggers()).toHaveLength(1)
      expect(approvalEvents).toHaveLength(1)

      // Deleting task removes workflow 'task:t-1'
      ;(ctx as unknown as { emit: (e: string, p: unknown) => void }).emit('task-board/task-deleted', 't-1')
      expect(coordinator.list().find(w => w.id === 'task:t-1')).toBeUndefined()

      // Real folder-change watcher triggers when a file is created inside contained workspace folder
      coordinator.register({
        id: 'wf-folder',
        title: 'Inbox Watch',
        prompt: 'Process new file',
        trigger: { kind: 'folder-change', folderPath: 'inbox' },
        budget: { maxRequests: 5 },
        approval: { mode: 'before-run' },
        recovery: { maxRetries: 0, backoffSeconds: 10, onFailure: 'notify' },
        enabled: true,
        runsCount: 0,
        consecutiveFailures: 0,
      })
      writeFileSync(join(watchedSubdir, 'note.txt'), 'hello', 'utf8')
      await new Promise(resolve => setTimeout(resolve, 1_600))
      expect(coordinator.recentTriggers().some(r => r.workflowId === 'wf-folder' && r.eventKind === 'folder-change')).toBe(true)
      // recordOutcome retains lastSessionId and lastOutcome for TaskDetail deep-link
      coordinator.recordOutcome('wf-folder', 'succeeded', undefined, { sessionId: 'pilot-wf-test-session' })
      const recorded = coordinator.list().find(w => w.id === 'wf-folder')
      expect(recorded?.lastSessionId).toBe('pilot-wf-test-session')
      expect(recorded?.lastOutcome).toBe('succeeded')
    } finally {
      dispose()
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
