import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, type DocumentIngestService } from '../src/index.ts'
import { pdfWithStreams, SCAN_IMAGE } from './pdf-fixture.ts'

let workspace: string
const toolRun = {
  agent: { session: { id: 'session-one' } },
  callId: 'call-one',
  signal: new AbortController().signal,
} as unknown as ToolRunContext

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-doc-tools-')))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(workspace, { recursive: true, force: true })
})

function createHost(allowed = true, withSearch = false, withVision = false) {
  const tools = new Map<string, ToolDefinition>()
  const scope = { principalId: 'principal-one', source: 'desktop' }
  const approval = vi.fn(async () => 'denied')
  const putText = vi.fn(() => ({ refId: 'ref://session-one/doc_read/test' }))
  const canAccess = vi.fn(() => ({ allowed }))
  const indexMarkdownForAgent = vi.fn(async () => ({ chunks: 2 }))
  const transcribe = vi.fn(async () => 'Scan text with token=sample-credential')
  const documentVision = { prepare: vi.fn(async () => ({ origin: 'https://vision.example.com', maxBytes: 3 * 1024 * 1024, transcribe })) }
  const executionHost = vi.fn<() => { id: string; cwd: string } | undefined>(() => undefined)
  const resolvePolicy = vi.fn(() => ({ mode: 'workspace-write', workspaceRoot: workspace }))
  const provide = vi.fn()
  const registerCapability = vi.fn((_id: string, _definitions: readonly ToolDefinition[], _producer: Context) => () => {})
  const host = {
    provide,
    get: (key: string) => {
      if (key === 'userScope') return host.userScope
      if (key === 'workspaceRegistry') return host.workspaceRegistry
      if (key === 'workingDirectory') return { host: executionHost }
      if (key === 'desktopCapabilities') return { register: registerCapability }
      if (key === 'fastOpsResults') return { putText }
      if (key === 'localSearch' && withSearch) return { indexMarkdownForAgent }
      if (key === 'documentVision' && withVision) return documentVision
      if (key === 'sandboxPolicy') return { resolve: resolvePolicy }
      return undefined
    },
    userScope: { currentScope: () => scope, desktopScope: () => scope, canAccess },
    workspaceRegistry: { list: () => [{ id: 'workspace-one', sessionIds: ['session-one'], path: workspace }] },
    approval: { request: approval },
    webServer: { register: () => () => {} },
    tools: {
      register(definition: ToolDefinition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    inject (_names: string[], callback: (ctx: Context) => () => void) { return callback(host as unknown as Context) },
  }
  const stopVision = () => { withVision = false }
  return { host: host as unknown as Context, stopVision, executionHost, tools, approval, putText, canAccess, provide, indexMarkdownForAgent, transcribe, documentVision, resolvePolicy, registerCapability }
}

describe('document tool scope', () => {
  it('compares two authorized documents, redacts both sides and rechecks access before paging', async () => {
    const { host, tools, canAccess, putText } = createHost()
    apply(host, { tools: true })
    await writeFile(join(workspace, 'old.rtf'), '{\\rtf1 Fee 42 token=old-secret}')
    await writeFile(join(workspace, 'new.rtf'), '{\\rtf1 Fee 48 token=new-secret}')
    const tool = tools.get('doc_read')!
    const args = { path: 'new.rtf', compareWith: 'old.rtf', maxChars: 10 }
    const output = await tool.execute(args, toolRun)
    expect(output).toMatchObject({ sourceIsUntrusted: true, trimmed: true, refId: 'ref://session-one/doc_read/test' })
    expect(putText).toHaveBeenCalledWith(expect.objectContaining({
      agent: toolRun.agent, text: expect.stringMatching(/- Fee 42 token=\[REDACTED\].*\n.*\n\+ Fee 48 token=\[REDACTED\]/u),
    }))
    expect(JSON.stringify(putText.mock.calls)).not.toContain('-secret')
    putText.mockClear()
    await expect(tool.execute({ ...args, compareWith: '../outside.rtf' }, toolRun)).rejects.toThrow(/outside/)
    for (let i = 0; i < 6; i++) canAccess.mockReturnValueOnce({ allowed: true })
    canAccess.mockReturnValueOnce({ allowed: false })
    await expect(tool.execute(args, toolRun)).rejects.toThrow(/authorized session/)
    expect(putText).not.toHaveBeenCalled()
  }, 15000)

  it('mounts the host service once and registers tools in an opting-in scope', () => {
    const { host, tools, provide } = createHost()
    apply(host)
    expect(provide).toHaveBeenCalledExactlyOnceWith('documentIngest', {
      readDocument: expect.any(Function),
      fileUndo: { inspect: expect.any(Function), restore: expect.any(Function) },
    })
    expect(tools.size).toBe(0)
    apply(host, { tools: true })
    expect(Array.from(tools.keys())).toEqual([
      'doc_inspect', 'doc_read', 'doc_read_scan', 'doc_extract_url',
      'fs_plan_organize', 'fs_apply_organize', 'fs_undo_organize',
    ])
    expect(provide).toHaveBeenCalledTimes(1)
  })

  it('makes document reading and file organization available through Desktop conversation grants', () => {
    vi.stubEnv('DSH_DESKTOP_EMBEDDED_RUNTIME_VERSION', 'fixture')
    const { host, tools, registerCapability } = createHost()
    apply(host)
    const registered = new Map(registerCapability.mock.calls.map(([id, definitions, producer]) => {
      expect(producer).toBe(host)
      return [id, definitions.map(({ name }) => name)]
    }))
    expect(registered.get('document-read')).toEqual(['doc_inspect', 'doc_read', 'doc_read_scan'])
    expect(registered.get('file-organize')).toEqual(['fs_plan_organize', 'fs_apply_organize', 'fs_undo_organize'])
    expect(tools.size).toBe(0)
    apply(host, { tools: true })
    expect(tools.has('doc_extract_url')).toBe(true)
    expect(tools.has('doc_read')).toBe(true)
    expect(tools.has('fs_apply_organize')).toBe(true)
    expect(registerCapability).toHaveBeenCalledTimes(3)
  })

  it('organizes only with live workspace write permission and one-time approval', async () => {
    const { host, tools, approval, resolvePolicy, executionHost } = createHost()
    const profile = join(workspace, '.test-profile')
    vi.stubEnv('DSH_HOME', profile)
    await mkdir(profile)
    await writeFile(join(workspace, 'notes.pdf'), 'local report')
    const ctx = new Context()
    await ctx.plugin({ apply(scope: Context) {
      scope.provide('userScope', host.userScope)
      scope.provide('workspaceRegistry', host.workspaceRegistry)
      scope.provide('sandboxPolicy' as never, { resolve: resolvePolicy } as never)
    } })
    await ctx.plugin({ apply })
    const native = (ctx.get('documentIngest') as DocumentIngestService).fileUndo
    apply(host, { tools: true })
    const result = await tools.get('fs_plan_organize')?.execute({ folder: '.' }, toolRun) as { id: string }
    const beforeTree = '.\n└── notes.pdf'
    const afterTree = '.\n└── Documents\n    └── notes.pdf'
    expect(result).toMatchObject({ moves: [{ from: 'notes.pdf', to: 'Documents/notes.pdf' }], beforeTree, afterTree })
    const args = { id: result.id }
    const organize = tools.get('fs_apply_organize')!
    await expect(organize.execute(args, toolRun)).rejects.toThrow(/not approved/i)
    expect(approval).toHaveBeenCalledWith(expect.objectContaining({
      reason: expect.stringContaining(`Before\n${beforeTree}\n\nAfter\n${afterTree}`),
    }))
    approval.mockImplementationOnce(async () => {
      resolvePolicy.mockReturnValue({ mode: 'read-only', workspaceRoot: workspace })
      return 'allowed-once'
    })
    await expect(organize.execute(args, toolRun)).rejects.toThrow(/write permission/i)
    await expect(readFile(join(workspace, 'notes.pdf'), 'utf8')).resolves.toBe('local report')
    resolvePolicy.mockReturnValue({ mode: 'workspace-write', workspaceRoot: workspace })
    approval.mockImplementationOnce(async () => {
      executionHost.mockReturnValue({ id: 'remote', cwd: '/project' })
      return 'allowed-once'
    })
    await expect(organize.execute(args, toolRun)).rejects.toThrow(/local workspace/i)
    await expect(readFile(join(workspace, 'notes.pdf'), 'utf8')).resolves.toBe('local report')
    executionHost.mockReturnValue(undefined)
    approval.mockResolvedValue('allowed-once')
    await expect(organize.execute(args, toolRun)).resolves.toEqual({ id: args.id, moved: 1 })
    const session = toolRun.agent!.session
    await expect(native.inspect(session, args.id, toolRun.signal)).resolves.toEqual([
      { from: 'notes.pdf', to: 'Documents/notes.pdf' },
    ])
    await expect(tools.get('fs_undo_organize')?.execute(args, toolRun)).resolves.toEqual({ id: args.id, restored: 1 })
    await expect(native.inspect(session, args.id, toolRun.signal)).resolves.toEqual([])
    await expect(readFile(join(workspace, 'notes.pdf'), 'utf8')).resolves.toBe('local report')

    approval.mockClear()
    approval.mockResolvedValue('denied')
    await expect(tools.get('fs_undo_organize')?.execute(args, toolRun)).resolves.toEqual({ id: args.id, restored: 0 })
    expect(approval).not.toHaveBeenCalled()
  })

  it('sends the rendered pages only on one-time approval and returns redacted text', async () => {
    const { host, tools, approval, transcribe, documentVision } = createHost(true, false, true)
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams(['', SCAN_IMAGE]))
    apply(host, { tools: true })
    const scan = tools.get('doc_read_scan')!
    const args = { path: 'scan.pdf', pages: '2' }
    await tools.get('doc_read')!.execute(args, toolRun)
    expect(documentVision.prepare).not.toHaveBeenCalled()
    await expect(scan.execute(args, toolRun)).rejects.toThrow(/not approved/i)
    expect(transcribe).not.toHaveBeenCalled()
    expect(approval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolName: 'doc_read_scan', callId: toolRun.callId, reason: expect.stringMatching(/pages 2 from scan\.pdf.*https:\/\/vision\.example\.com/),
    }))
    approval.mockResolvedValue('allowed-once')
    await expect(scan.execute(args, toolRun)).resolves.toMatchObject({
      metadata: { format: 'pdf', pages: 2 }, selectedPages: [2], extraction: 'vision',
      sourceIsUntrusted: true, markdown: '## Page 2\n\nScan text with token=[REDACTED]',
    })
    expect(transcribe).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), expect.any(AbortSignal))
  }, 15_000)

  it('never reads local documents for a remote execution host', async () => {
    const { host, tools, approval, transcribe, executionHost } = createHost(true, false, true)
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams([SCAN_IMAGE]))
    apply(host, { tools: true })
    executionHost.mockReturnValue({ id: 'remote', cwd: '/project' })
    const scan = tools.get('doc_read_scan')!
    await expect(scan.execute({ path: 'scan.pdf', pages: '1' }, toolRun)).rejects.toThrow(/local workspace/i)
    expect(approval).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('does not send the page if the optional vision plugin stops while approval is open', async () => {
    const { host, tools, approval, transcribe, stopVision } = createHost(true, false, true)
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams([SCAN_IMAGE]))
    apply(host, { tools: true })
    approval.mockImplementationOnce(async () => {
      stopVision()
      return 'allowed-once'
    })
    const scan = tools.get('doc_read_scan')!
    await expect(scan.execute({ path: 'scan.pdf', pages: '1' }, toolRun)).rejects.toThrow(/vision service stopped/i)
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('uses the current visual model after one-time approval and never sends the page to the configured fallback', async () => {
    const { host, tools, approval, transcribe, documentVision } = createHost(true, false, true)
    const route = { provider: 'fixture-provider', model: 'fixture-vision' }
    const llm = {
      resolveModelInfo: vi.fn(async () => ({ inputModalities: ['text', 'image'], defaultMaxTokens: 4096 })),
      stream: vi.fn(async function* () {
        yield { type: 'text-delta', text: 'Main model transcription' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }),
    }
    const attachments = {
      imageLimits: { mediaTypes: ['image/jpeg'], maxImageBytes: 200 * 1024, maxImageDimension: 1280 },
      saveImage: vi.fn(async ({ data }: { data: Buffer }) => {
        expect(data.subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]))
        expect(data.byteLength).toBeLessThanOrEqual(200 * 1024)
        return { attachmentId: 'synthetic-page', width: 960, height: 960, bytes: data.byteLength }
      }),
    }
    const active = { ...toolRun, agent: { ...toolRun.agent, model: { current: () => route },
      ctx: { get: (name: string) => name === 'llm' ? new Proxy(llm, {}) : name === 'attachments' ? new Proxy(attachments, {}) : undefined } } } as unknown as ToolRunContext
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams(['', SCAN_IMAGE]))
    apply(host, { tools: true })
    const scan = tools.get('doc_read_scan')!
    const args = { path: 'scan.pdf', pages: '2' }
    await expect(scan.execute(args, active)).rejects.toThrow(/not approved/i)
    expect(attachments.saveImage).not.toHaveBeenCalled()
    expect(llm.stream).not.toHaveBeenCalled()
    expect(approval).toHaveBeenLastCalledWith(expect.objectContaining({ reason: expect.stringContaining('fixture-provider / fixture-vision') }))
    approval.mockResolvedValue('allowed-once')
    await expect(scan.execute(args, active)).resolves.toMatchObject({ selectedPages: [2], markdown: '## Page 2\n\nMain model transcription' })
    expect(llm.stream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...route, purpose: 'document-scan-vision', sessionId: 'session-one',
      messages: [{ role: 'user', content: [{ type: 'image', attachment: expect.objectContaining({ attachmentId: 'synthetic-page' }) }] }],
    }))
    expect(documentVision.prepare).not.toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
  }, 15_000)

  it('rechecks workspace admission after the disclosure grant', async () => {
    const { host, tools, approval, transcribe, canAccess } = createHost(true, false, true)
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams([SCAN_IMAGE]))
    apply(host, { tools: true })
    approval.mockImplementationOnce(async () => {
      canAccess.mockReturnValue({ allowed: false })
      return 'allowed-once'
    })
    await expect(tools.get('doc_read_scan')!.execute({ path: 'scan.pdf', pages: '1' }, toolRun)).rejects.toThrow(/authorized session/i)
    expect(transcribe).not.toHaveBeenCalled()
  }, 15_000)

  it('keeps local document parsing available while scan approvals are pending', async () => {
    const { host, tools, approval } = createHost(true, false, true)
    await writeFile(join(workspace, 'scan.pdf'), pdfWithStreams([SCAN_IMAGE]))
    apply(host, { tools: true })
    const decision = Promise.withResolvers<string>()
    approval.mockImplementation(() => decision.promise)
    const args = { path: 'scan.pdf', pages: '1' }
    const scans = Promise.allSettled([
      tools.get('doc_read_scan')!.execute(args, toolRun),
      tools.get('doc_read_scan')!.execute(args, toolRun),
    ])
    try {
      await vi.waitFor(() => expect(approval).toHaveBeenCalledTimes(2), { timeout: 10_000 })
      await expect(tools.get('doc_inspect')!.execute({ path: 'scan.pdf' }, toolRun))
        .resolves.toMatchObject({ scannedPdf: true, pages: 1 })
    } finally {
      decision.resolve('denied')
    }
    for (const result of await scans) expect(result).toMatchObject({ status: 'rejected', reason: expect.objectContaining({
      message: expect.stringMatching(/not approved/i),
    }) })
  }, 15_000)

  it('checks both session and workspace membership before parsing and after extraction', async () => {
    const { host, tools, canAccess, putText } = createHost()
    await writeFile(join(workspace, 'notes.rtf'), '{\\rtf1 Document content for the model to inspect.}')
    apply(host, { tools: true })
    const result = await tools.get('doc_read')?.execute({ path: 'notes.rtf', maxChars: 8 }, toolRun)
    expect(canAccess.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      { kind: 'session', sessionId: 'session-one' },
      { kind: 'workspace', workspaceId: 'workspace-one' },
      { kind: 'session', sessionId: 'session-one' },
      { kind: 'workspace', workspaceId: 'workspace-one' },
    ])
    expect(result).toMatchObject({ markdown: 'Document', trimmed: true, refId: 'ref://session-one/doc_read/test' })
    expect(putText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agent: toolRun.agent, producerTool: 'doc_read', text: expect.stringContaining('Document content for the model'),
    }))
  }, 15_000)

  it('fails closed for an unauthorized session before asking for network approval', async () => {
    const { host, tools, approval } = createHost(false)
    apply(host, { tools: true })
    await expect(tools.get('doc_extract_url')?.execute({ url: 'https://example.com/' }, toolRun)).rejects.toThrow(/authorized session/i)
    expect(approval).not.toHaveBeenCalled()
  })

  it('stops when approval is denied', async () => {
    const { host, tools, approval } = createHost()
    apply(host, { tools: true })
    await expect(tools.get('doc_extract_url')?.execute({ url: 'https://example.com/' }, toolRun)).rejects.toThrow(/not approved/i)
    expect(approval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agent: toolRun.agent, callId: toolRun.callId, signal: toolRun.signal,
    }))
  })

  it('indexes an approved document through the current agent and leaves a denied request unwritten', async () => {
    const { host, tools, approval, indexMarkdownForAgent } = createHost(true, true)
    await writeFile(join(workspace, 'notes.rtf'), '{\\rtf1 Approved local document content.}')
    apply(host, { tools: true })
    const tool = tools.get('doc_index_to_kb')!
    expect(tool).toBeDefined()
    await expect(tool.execute({ path: 'notes.rtf' }, toolRun)).rejects.toThrow(/not approved/i)
    expect(indexMarkdownForAgent).not.toHaveBeenCalled()
    approval.mockResolvedValue('allowed-once')
    await expect(tool.execute({ path: 'notes.rtf' }, toolRun)).resolves.toEqual({ chunks: 2 })
    expect(indexMarkdownForAgent).toHaveBeenCalledExactlyOnceWith(toolRun.agent, {
      sourcePath: 'notes.rtf', markdown: expect.stringContaining('Approved local document content.'),
    })
  })
})
