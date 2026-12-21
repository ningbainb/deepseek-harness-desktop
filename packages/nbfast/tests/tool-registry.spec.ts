import { suggestedReads } from '../src/core/tool-intent.ts'
import { Context } from '@deepseek-ai/cordis'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import type { WebRouteSpec } from '../src/core/host-types.ts'
import { FastOpsController, RESIDENT_TOOLS, SPECIALIZED_TOOLS } from '../src/host/tool-registry.ts'
import { apply as applyFastOps } from '../src/index.ts'

describe('nbfast controller & routes', () => {
  const dirs: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('hides specialized tools until fast_discover activates them and safely passes pre-step waterfall', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-ctrl-'))
    dirs.push(ws)
    writeFileSync(join(ws, 'hello.txt'), 'line1\nline2\n', 'utf8')

    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    const restrictions = new Map<object, string[]>()
    const promptSections: string[] = []

    ctx.systemPrompt = {
      section: (spec: any) => {
        promptSections.push(spec.name ?? spec.id)
        return () => {}
      },
    }
    ctx.tools = {
      register: (spec: any) => {
        registered.set(spec.name, spec.execute)
        return () => {}
      },
    }

    const settings = defaultSettings()
    const controller = new FastOpsController({ ctx, getSettings: () => settings })
    const stop = controller.mount()

    expect(promptSections).toEqual(['dsh:fast-ops'])
    for (const name of [...RESIDENT_TOOLS, ...SPECIALIZED_TOOLS]) {
      expect(registered.has(name)).toBe(true)
    }

    const agent: any = {
      id: 'sess-fast',
      session: { id: 'sess-fast' },
      workspace: { path: ws },
      ctx: {
        tools: {
          restrict: ({ deny }: { deny?: string[] }) => {
            restrictions.set(agent, deny ?? [])
            ;(ctx as any).emit('tools/change')
            return () => { restrictions.delete(agent) }
          },
        },
      },
    }

    ;(ctx as any).emit('agent/created', { agent })
    expect(restrictions.get(agent)?.slice().sort()).toEqual([...SPECIALIZED_TOOLS].sort())

    // Activate fast_stat via fast_discover without leaking re-entrant restrictions.
    const discovered = registered.get('fast_discover')!({ query: 'select:fast_stat' }, { agent })
    expect(discovered.activated).toEqual(['fast_stat'])
    expect(controller.counters.toolCalls).toBe(0)
    expect(restrictions.get(agent)).not.toContain('fast_stat')

    // Execute fast_stat cleanly.
    const statRes = await registered.get('fast_stat')!({ path: 'hello.txt' }, { agent })
    expect(statRes.ok).toBe(true)
    expect(statRes.lines).toBe(3)
    expect(controller.counters.toolCalls).toBe(1)

    // agent/pre-step waterfall MUST call and return next().
    const next = vi.fn(async () => ({ kind: 'enter', messages: [] }))
    const decision = await (ctx as any).waterfall(ctx, 'agent/pre-step', { agent }, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(decision).toEqual({ kind: 'enter', messages: [] })

    stop()
  })

  it.each([
    ['~~~ts\n// 文件大小\n~~~\n请列出函数签名', ['fast_outline']],
    ['<attachment name="repo">查看项目结构</attachment>\n查看文件大小', ['fast_stat']],
    ['[file attachment: sample.ts] 查看项目结构', ['fast_repo_map']],
    ['查看文件大小\n~~~\n项目结构', ['fast_stat']],
    ['项目结构和函数签名都不要看', []],
    ['> 查看文件大小\n请查看仓库结构', ['fast_repo_map']],
    ['<attachment name="test">项目结构', []],
    ['\x60\x60\x60js\n// 查看项目结构\n\x60\x60\x60\n查看文件大小', ['fast_stat']],
    ['不要看文件大小，查看项目结构', ['fast_repo_map']],
    ['列出所有函数，分析 sales.csv 的统计数据', ['fast_outline']],
    ['预览 sample.csv，另外请分析这个仓库', ['fast_repo_map', 'fast_read_table']],
    ['分析 Excel，不要查看项目结构', []],
    ['别看项目结构，只读文件大小', ['fast_stat']],
  ] as const)('keeps direct instructions separate from examples and unrelated clauses: %s', (text, expected) => {
    expect(suggestedReads(text)).toEqual(expected)
  })

  it('surfaces only relevant read tools for the current local turn before SDK tool capture', async () => {
    const ctx = new Context() as Context & Record<string, any>
    let guidance!: () => string
    ctx.systemPrompt = { section(spec: { text: () => string }) { guidance = spec.text } }
    const settings = defaultSettings()
    const controller = new FastOpsController({ ctx, getSettings: () => settings })
    const stop = controller.mount()
    const makeAgent = (id: string) => {
      const hidden = new Set<string>()
      const agent = { session: { id }, ctx: { tools: { restrict({ deny }: { deny: string[] }) {
        deny.forEach(name => hidden.add(name))
        return () => hidden.clear()
      } } } }
      controller.applyToAgent(agent)
      const visible = () => SPECIALIZED_TOOLS.filter(name => !hidden.has(name))
      const claim = (text: string, turn: number, source: object = { kind: 'user' }) => {
        ;(ctx as any).emit('agent/inbox/claimed', { agent, turn, message: { source, content: [{ type: 'text', text }] } })
      }
      return { agent, visible, claim }
    }
    const one = makeAgent('one')
    const two = makeAgent('two')
    try {
      expect(guidance()).toContain('fast_discover')
      expect(guidance()).toContain('fast_edit_batch')
      one.claim('先看看仓库结构，再列出主要函数签名', 1)
      expect(one.visible()).toEqual(['fast_outline', 'fast_repo_map'])
      expect(two.visible()).toEqual([])
      expect(controller.counters.toolCalls).toBe(0)
      one.claim('查看文件的行数', 1)
      expect(one.visible()).toHaveLength(2)
      one.claim('查看文件的行数', 2)
      expect(one.visible()).toEqual(['fast_stat'])
      await (ctx as any).serial(ctx, 'agent/turn-stopping', { agent: one.agent, turn: 2 })
      expect(one.visible()).toEqual([])
      for (const text of ['你好', '不要查看项目结构', '写一个演讲大纲', '统计销售额', '解释 AST 是什么',
        '修改源码并批量替换', '请翻译下面的内容\n~~~\n项目结构\n~~~', 'How do I organize my vacation?']) {
        one.claim(text, 3)
        expect(one.visible()).toEqual([])
      }
      one.claim('查看项目结构', 4, { kind: 'plugin' })
      one.claim('查看项目结构', 4, { kind: 'user', principal: 'remote' })
      expect(one.visible()).toEqual([])
      one.claim('不要写文件，先梳理一下这个仓库', 5)
      expect(one.visible()).toEqual(['fast_repo_map'])
      one.claim('Show the directory tree of this project', 6)
      expect(one.visible()).toEqual(['fast_repo_map'])
      settings.batchingGuidance = false
      controller.reapply()
      expect(one.visible()).toEqual([])
      expect(guidance()).toBe('')
      settings.enabled = false
      one.claim('查看项目结构', 7)
      expect(one.visible()).toEqual([])
    } finally { stop() }
  })

  it.each(['prefix', 'exact'])('shares settings and desktop/owner authorization across both names using %s routes', async registration => {
    const home = mkdtempSync(join(tmpdir(), 'nbfast-route-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    writeFileSync(join(home, 'dsh-fast-ops.settings.json'), JSON.stringify({ enabled: true, maxCachedRefs: 64 }))
    const ctx = new Context() as Context & Record<string, any>
    const handlers = new Map<string, WebRouteSpec['handler']>()
    let scopeSource: string | undefined = 'remote'
    ctx.userScope = {
      desktopScope: () => ({ principalId: 'owner-1' }),
      currentScope: () => (scopeSource ? { source: scopeSource, principalId: 'owner-1' } : undefined),
    }
    ctx.webServer = registration === 'prefix' ? {
      register: (spec: WebRouteSpec) => {
        expect(spec.kind).toBe('prefix')
        handlers.set(spec.path, spec.handler)
      },
    } : {
      route: (method: string, path: string, handler: WebRouteSpec['handler']) => { handlers.set(method + ' ' + path, handler) },
    }
    applyFastOps(ctx)

    const call = async (path: string, method: string, headers: Record<string, string>, body = '') => {
      let status = 0
      let payload = ''
      const key = registration === 'prefix' ? path.slice(0, path.indexOf('/', '/api/'.length)) : method + ' ' + path
      const handler = handlers.get(key)
      expect(handler).toBeTypeOf('function')
      await handler!(
        { url: path, method, headers, socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { yield body } },
        { writeHead: (s: number) => { status = s }, end: (b?: string) => { payload = b ?? '' } },
        { principal: { kind: 'owner' } },
      )
      return { status, body: JSON.parse(payload) }
    }

    scopeSource = 'desktop'
    const currentHeaders = { 'x-nbfast': '1' }
    const first = await call('/api/nbfast/state', 'GET', currentHeaders)
    expect(first.body.settings.maxCachedRefs).toBe(64)
    const restrict = vi.fn(() => () => {})
    const agent = { session: { id: 'reload' }, ctx: { tools: { restrict } } }
    ;(ctx as any).emit('agent/created', { agent })
    writeFileSync(join(home, 'dsh-fast-ops.settings.json'), JSON.stringify({ enabled: false, maxCachedRefs: 64 }))
    expect((await call('/api/dsh-fast-ops/settings', 'GET', { 'x-dsh-fast-ops': '1' })).body.settings.enabled).toBe(false)
    expect(restrict).toHaveBeenLastCalledWith({ deny: expect.arrayContaining(['fast_search', 'fast_read_files']) })
    for (const body of ['', 'null', '[]', 'false', '{']) {
      expect((await call('/api/nbfast/settings', 'POST', currentHeaders, body)).status).toBe(400)
      expect(JSON.parse(readFileSync(join(home, 'dsh-fast-ops.settings.json'), 'utf8')).enabled).toBe(false)
    }
    expect((await call('/api/nbfast/settings', 'POST', currentHeaders, 'x'.repeat(65537))).status).toBe(413)
    await call('/api/nbfast/settings', 'POST', currentHeaders, '{"enabled":true,"maxCachedRefs":64}')
    expect(restrict).toHaveBeenLastCalledWith({ deny: [...SPECIALIZED_TOOLS] })

    for (const name of ['nbfast', 'dsh-fast-ops']) {
      const prefix = '/api/' + name
      const headers = { ['x-' + name]: '1' }
      scopeSource = 'remote'
      expect((await call(prefix + '/state', 'GET', headers)).status).toBe(403)
      scopeSource = 'desktop'
      expect((await call(prefix + '/state', 'GET', {})).status).toBe(403)
      expect((await call(prefix + '/settings', 'POST', { ...headers, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
      const loaded = await call(prefix + '/settings', 'GET', headers)
      expect(loaded).toMatchObject({ status: 200, body: { settings: { maxCachedRefs: 64 } } })
      const state = await call(prefix + '/state', 'GET', headers)
      expect(state).toMatchObject({ status: 200, body: { settings: { enabled: true, maxCachedRefs: 64 } } })
      const reclaimed = await call(prefix + '/cache/reclaim', 'POST', headers)
      expect(reclaimed).toMatchObject({ status: 200, body: { reclaimed: 0 } })
    }
    const updated = await call('/api/nbfast/settings', 'POST', { 'x-nbfast': '1' }, '{"maxCachedRefs":32}')
    expect(updated).toMatchObject({ status: 200, body: { settings: { maxCachedRefs: 32 } } })
    expect(await call('/api/dsh-fast-ops/state', 'GET', { 'x-dsh-fast-ops': '1' }))
      .toMatchObject({ status: 200, body: { settings: { maxCachedRefs: 32 } } })
    expect(JSON.parse(readFileSync(join(home, 'dsh-fast-ops.settings.json'), 'utf8')).maxCachedRefs).toBe(32)
  })

  it('uses native syntax matching for multiline calls and requires current revisions for writes', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-ast-'))
    dirs.push(ws)
    const path = join(ws, 'routes.ts')
    const original = 'export function wire() {\n  // ctx.on("fake", cb)\n  ctx.on(\n    "ready",\n    cb\n  );\n}\n'
    writeFileSync(path, original)
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    const exec = { agent: { session: { id: 's' }, workspace: { path: ws } } }
    try {
      const outline = await registered.get('fast_outline')?.({ path: 'routes.ts' }, exec)
      expect(outline?.files).toEqual([expect.objectContaining({
        path: 'routes.ts', parser: 'ast',
        symbols: [expect.objectContaining({ name: 'wire', signature: 'export function wire()', startLine: 1, endLine: 7 })],
      })])
      const match = await registered.get('fast_ast_search')?.({
        path: 'routes.ts', pattern: 'ctx.on($EVENT, $HANDLER)', contextLines: 1,
      }, exec)
      expect(match?.items).toEqual([expect.objectContaining({
        path: 'routes.ts', line: 3, endLine: 6, revision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      })])
      expect(match.context[0]).toEqual(expect.objectContaining({ startLine: 2, endLine: 7 }))
      const params = { path: 'routes.ts', pattern: 'ctx.on($EVENT, $HANDLER)', replacement: 'ctx.once($EVENT, $HANDLER)' }
      const preview = await registered.get('fast_ast_rewrite')?.(params, exec)
      expect(preview?.files[0].diff).toContain('ctx.once("ready", cb)')
      expect(readFileSync(path, 'utf8')).toBe(original)
      const expectedRevisions = { 'routes.ts': preview.files[0].revision }
      expect((await registered.get('fast_ast_rewrite')!({ ...params, dryRun: false, expectedRevisions }, exec)).written)
        .toEqual(['routes.ts'])
      expect(readFileSync(path, 'utf8')).toContain('ctx.once("ready", cb)')
      writeFileSync(path, `${original}// local editor change\n`)
      expect(await registered.get('fast_ast_rewrite')!({ ...params, dryRun: false, expectedRevisions }, exec))
        .toMatchObject({ ok: false, error: 'revision-mismatch', path: 'routes.ts' })
      expect(readFileSync(path, 'utf8')).toBe(`${original}// local editor change\n`)
    } finally {
      stop()
    }
  })

  it('returns a bounded repository map without ignored files, credential files, or secret values', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-map-'))
    dirs.push(ws)
    mkdirSync(join(ws, 'src'))
    writeFileSync(join(ws, '.gitignore'), 'private.ts\n')
    writeFileSync(join(ws, 'private.ts'), 'export function privateExport() {}\n')
    writeFileSync(join(ws, '.env'), 'API_KEY=locally-configured-password')
    writeFileSync(join(ws, 'src', 'public.ts'), 'export function publicExport() {}\nexport const API_TOKEN = "fake-sensitive-token";\n')
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const stop = new FastOpsController({ ctx, getSettings: defaultSettings }).mount()
    try {
      const result = await registered.get('fast_repo_map')?.({ maxTokens: 80 }, { agent: { workspace: { path: ws } } })
      expect(result?.map).toContain('src/public.ts')
      expect(result.map).toContain('publicExport')
      expect(result.map).not.toMatch(/private[.]ts|[.]env|fake-sensitive-token/u)
      expect(result.estimatedTokens).toBeLessThanOrEqual(80)
    } finally {
      stop()
    }
  })

  it('uses the official live working directory for AST and repository tools after workspace relocation', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-current-root-'))
    dirs.push(ws)
    writeFileSync(join(ws, 'moved.ts'), 'export function activeProject() { return 1; }\n')
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    ctx.workingDirectory = { ensure: async () => ws }
    const stop = new FastOpsController({ ctx, getSettings: defaultSettings }).mount()
    try {
      const exec = { agent: { session: { id: 'active-worktree', header: { cwd: join(ws, 'previous-root') } } } }
      expect(await registered.get('fast_outline')!({ path: 'moved.ts' }, exec)).toMatchObject({
        ok: true,
        files: [{ path: 'moved.ts', symbols: [{ name: 'activeProject' }] }],
      })
      const map = await registered.get('fast_repo_map')!({ maxTokens: 100 }, exec)
      expect(map.map).toContain('moved.ts')
      expect(map.map).toContain('activeProject')
    } finally {
      stop()
    }
  })

  it('spills text without losing UTF-16 boundaries and rejects another principal in the same session', () => {
    let principalId = 'one'
    const ctx = new Context() as Context & Record<string, any>
    ctx.userScope = { currentScope: () => ({ principalId }) }
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    const agent = { session: { id: 'shared' } }
    try {
      const raw = '一\u{1D11E}\r\n\t'.repeat(901)
      const ref = (controller as any).putText?.({ agent, producerTool: 'doc_read', text: raw })
      expect(ref?.refId).toMatch(/^ref:\/\//u)
      const pieces: string[] = []
      let offset: number | null = 0
      while (offset !== null) {
        const page = registered.get('fast_result')!({ action: 'page', refId: ref.refId, offset, maxBytes: 512 }, { agent })
        expect(page.ok).toBe(true)
        pieces.push(...page.items.map((item: { text: string }) => item.text))
        offset = page.nextOffset
      }
      expect(pieces.join('')).toBe(raw)
      principalId = 'two'
      expect(registered.get('fast_result')!({ action: 'page', refId: ref.refId }, { agent }))
        .toMatchObject({ ok: false, error: 'reference-not-found' })
    } finally {
      stop()
    }
  })

  it('pages large AST excerpts at the minimum page size without losing paths or context text', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-ast-pages-'))
    dirs.push(ws)
    const sources = Array.from({ length: 26 }, (_, index) => `contextProbe(${index}) // ${'宽'.repeat(212)}`)
    writeFileSync(join(ws, 'large.ts'), sources.join('\n'))
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({ ctx, getSettings: () => ({ ...defaultSettings(), maxInlineBytes: 4096 }) })
    const stop = controller.mount()
    const exec = { agent: { session: { id: 'ast-context' }, workspace: { path: ws } } }
    try {
      const found = await registered.get('fast_ast_search')!({
        path: 'large.ts', pattern: 'contextProbe($EXPR)', contextLines: 4,
      }, exec)
      expect(found.context).toEqual([])
      expect(found.contextEncoding).toBe('json-text')
      const chunks: string[] = []
      let offset: number | null = 0
      while (offset !== null) {
        const page = registered.get('fast_result')!({ action: 'page', refId: found.contextRef.refId, offset, maxBytes: 512 }, exec)
        expect(page.ok).toBe(true)
        chunks.push(...page.items.map((item: { text: string }) => item.text))
        offset = page.nextOffset
      }
      const excerpts = JSON.parse(chunks.join('')) as Array<{ path: string; lines: string[]; matchLines: number[] }>
      expect(excerpts.every(item => item.path === 'large.ts')).toBe(true)
      expect(excerpts.flatMap(item => item.lines)).toEqual(sources)
      expect(excerpts.flatMap(item => item.matchLines)).toHaveLength(26)
    } finally {
      stop()
    }
  })

  it('denoises successful test records through the SDK waterfall and preserves the exact output', async () => {
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    const agent = { session: { id: 'denoise' } }
    try {
      const raw = `${Array.from({ length: 150 }, (_, i) => `ok ${i + 1} - passing case ${i}\n`).join('')}not ok 151 - failure\nError: preserved stack\n# tests 151\n`
      const input = { name: 'pwsh', arguments: { command: 'node --test' }, agent }
      const result = { isError: false, content: [{ type: 'text', text: raw }] }
      const decision = await (ctx as any).waterfall(ctx, 'tools/post-execute', input, result, async () => ({ kind: 'accept' }))
      const text: string = decision.content?.[0]?.text
      expect(text).toContain('Error: preserved stack')
      expect(text).toContain('# tests 151')
      expect(text.length).toBeLessThan(raw.length * 0.45)
      const refId = text.match(/ref:\/\/[^\s\]]+/u)?.[0]
      const page = registered.get('fast_result')!({ action: 'page', refId }, { agent })
      expect(page.items.map((item: { text: string }) => item.text).join('')).toBe(raw)
      expect(controller.counters.denoiseTokensSaved).toBeGreaterThan(0)
      expect(controller.counters.spillTokensSaved).toBe(0)
    } finally {
      stop()
    }
  })

  it.each(['fast_search', 'fast_read_table'])('only credits the requested page when %s caches additional rows', async name => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-page-savings-'))
    dirs.push(ws)
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({ ctx, getSettings: () => ({ ...defaultSettings(), maxInlineBytes: 4096 }) })
    const stop = controller.mount()
    try {
      const exec = { agent: { session: { id: 'paged' }, workspace: { path: ws } } }
      const count = 400
      const text = 'needle ' + 'x'.repeat(193)
      writeFileSync(join(ws, 'data.csv'), 'value\n' + (text + '\n').repeat(count))
      const path = 'data.csv'
      const limit = 32
      const args = name === 'fast_search' ? {mode: 'grep', pattern: 'needle', path, limit} : {path, limit}
      const result = await registered.get(name)!(args, exec)
      expect(result.spilled).toBe(true)
      expect(result.ref.totalItems).toBe(count)
      const rows = Array.from({length: limit}, (_, index) => name === 'fast_search'
        ? {path, line: index + 2, text} : {value: text})
      const requestedBytes = Buffer.byteLength(JSON.stringify(rows))
      expect(controller.counters.spillTokensSaved).toBeGreaterThan(0)
      expect(controller.counters.spillTokensSaved).toBeLessThanOrEqual(Math.floor(requestedBytes / 4))
    } finally { stop() }
  })

  it('tracks spillTokensSaved when fast_read_files overflows into ref:// cache', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-spill-save-'))
    dirs.push(ws)
    writeFileSync(join(ws, 'big.txt'), 'alpha beta gamma delta epsilon\n'.repeat(250), 'utf8')
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const controller = new FastOpsController({
      ctx,
      getSettings: () => ({ ...defaultSettings(), maxInlineBytes: 1024 }),
    })
    const stop = controller.mount()
    const exec = { agent: { session: { id: 'spill-save' }, workspace: { path: ws } } }
    try {
      const res = await registered.get('fast_read_files')!({ files: [{ path: 'big.txt', offset: 1, limit: 250 }] }, exec)
      expect(res.spilled).toBe(true)
      expect(controller.counters.cacheSpills).toBe(1)
      expect(controller.counters.spillTokensSaved).toBeGreaterThan(500)
      expect(controller.counters.denoiseTokensSaved).toBe(0)
    } finally {
      stop()
    }
  })

  it.each(['stdout', 'stderr'] as const)('preserves the official terminal truncation result from %s', async channel => {
    const ctx = new Context() as Context & Record<string, any>
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    try {
      const preview = 'WARN repeated warning from an already truncated stream\n'.repeat(100)
      const decision = await (ctx as any).waterfall(ctx, 'tools/post-execute', {
        name: 'pwsh', arguments: { command: 'read-fixture' }, agent: { session: { id: 'official-spill' } },
      }, {
        isError: false,
        value: { kind: 'foreground', [channel]: { text: preview, truncated: true, spillPath: 'test-owned-spill-file' } },
        content: [{ type: 'text', text: preview + '[output truncated; full output: test-owned-spill-file]' }],
      }, async () => ({ kind: 'accept' }))
      expect(decision).toEqual({ kind: 'accept' })
      expect(controller.cache.stats().totalRefs).toBe(0)
    } finally {
      stop()
    }
  })

  it('folds complete successful TAP records in a truncated stdout preview while preserving the SDK spill notice', async () => {
    const ctx = new Context() as Context & Record<string, any>
    const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
    const stop = controller.mount()
    try {
      const success = Array.from({ length: 38 }, (_, id) => [
        `# Subtest: passing record ${id}`, `ok ${id + 2} - passing record ${id}`, '  ---',
        '  duration_ms: 0.13', "  type: 'test'", '  ...',
      ]).flat()
      const details = ['# Subtest: checkout failed', 'not ok 40 - checkout failed', '  ---',
        '  duration_ms: 0.21', "  type: 'test'", '  error: receipt missing', '  ...',
        '1..40', '# tests 40', '# pass 39', '# fail 1', '# skipped 0', '']
      const preview = ['partial first line', ...success, ...details].join('\r\n')
      const spillPath = join(tmpdir(), 'fixture', 'complete-stdout.log')
      const suffix = `\n[output truncated; full output: ${spillPath}]\n[stderr]\nfixture stderr\n[exit code: 1]`
      const inv = { name: 'pwsh', arguments: { command: 'node --test --test-reporter=tap' }, agent: { session: { id: 'official-tap-spill' } } }
      const value = { kind: 'foreground', exitCode: 1, signal: null, timedOut: false, stdout: { text: preview, truncated: true, spillPath } }
      const result = { isError: false, value, content: [{ type: 'text', text: preview + suffix }] }
      const decide = (input: typeof result) => (ctx as any).waterfall(ctx, 'tools/post-execute', inv, input, async () => ({ kind: 'accept' }))

      const decision = await decide(result)
      expect(decision).toEqual({ kind: 'accept', content: [{ type: 'text', text: [
        'partial first line', ...details,
      ].join('\r\n') + '\n[38 successful test records omitted from the truncated stdout preview]' + suffix }] })
      expect(controller.cache.stats().totalRefs).toBe(0)
      expect(await decide({ ...result, value: { ...value, stdout: { ...value.stdout, spillPath: '' } } })).toEqual({ kind: 'accept' })
      expect(await decide({ ...result, value: { ...value, timedOut: true } })).toEqual({ kind: 'accept' })
    } finally {
      stop()
    }
  })

  it('keeps a concurrent editor change made after the rewrite preflight', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-cas-'))
    dirs.push(ws)
    const path = join(ws, 'sample.ts')
    const initial = 'export function main() { oldCall(1); }\n'
    const changed = initial + '// change from the editor during snapshot\n'
    writeFileSync(path, initial)
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    ctx.workspaceCheckpoints = { beforeWorkspaceWrite: async () => { writeFileSync(path, changed) } }
    const stop = new FastOpsController({ ctx, getSettings: defaultSettings }).mount()
    const exec = { agent: { session: { id: 's' }, workspace: { path: ws } } }
    try {
      const apply = registered.get('fast_ast_rewrite')!
      const params = { path: 'sample.ts', pattern: 'oldCall($ARG)', replacement: 'newCall($ARG)' }
      const preview = await apply(params, exec)
      expect(preview.ok).toBe(true)
      expect(await apply({ ...params, dryRun: false, expectedRevisions: { 'sample.ts': preview.files[0].revision } }, exec))
        .toMatchObject({ ok: false, error: 'revision-mismatch', path: 'sample.ts' })
      expect(readFileSync(path, 'utf8')).toBe(changed)
    } finally {
      stop()
    }
  })

  it('orders text edits and replacements against a pending AST commit on the same file', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-writer-'))
    dirs.push(ws)
    const nested = join(ws, 'src')
    mkdirSync(nested)
    const path = join(nested, 'sample.ts')
    writeFileSync(path, 'export function main() { oldCall(1); } // marker\n')
    writeFileSync(join(ws, 'other.txt'), 'old')
    const checkpoint = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    ctx.workspaceCheckpoints = {
      beforeWorkspaceWrite: () => { checkpoint.resolve(); return resume.promise },
    }
    const stop = new FastOpsController({ ctx, getSettings: defaultSettings }).mount()
    const exec = (root: string) => ({ agent: { session: { id: root }, workspace: { path: root } } })
    const work: Promise<unknown>[] = []
    try {
      const rewrite = registered.get('fast_ast_rewrite')!
      const edit = registered.get('fast_edit_batch')!
      const params = { path: 'src/sample.ts', pattern: 'oldCall($ARG)', replacement: 'newCall($ARG)' }
      const preview = await rewrite(params, exec(ws))
      const revision = preview.files[0].revision
      const ast = rewrite({ ...params, dryRun: false, expectedRevisions: { 'src/sample.ts': revision } }, exec(ws))
      work.push(ast)
      await Promise.race([checkpoint.promise, ast.then(() => { throw new Error('AST commit missed its checkpoint') })])
      const text = edit({ path: 'sample.ts', expectedRevision: revision, edits: [{ oldText: 'marker', newText: 'stale' }] }, exec(nested))
      const replace = registered.get('fast_replace')!({ oldText: 'marker', newText: 'updated', include: ['sample.ts'], dryRun: false }, exec(nested))
      work.push(text, replace)
      const otherRevision = (await registered.get('fast_stat')!({ path: 'other.txt' }, exec(ws))).revision
      expect(await edit({ path: 'other.txt', expectedRevision: otherRevision, edits: [{ oldText: 'old', newText: 'new' }] }, exec(ws))).toMatchObject({ ok: true })
      resume.resolve()
      expect(await ast).toMatchObject({ ok: true, written: ['src/sample.ts'] })
      expect(await text).toMatchObject({ ok: false, error: 'revision-mismatch' })
      expect(await replace).toMatchObject({ ok: true, filesChanged: 1, totalReplacements: 1 })
      expect(readFileSync(path, 'utf8')).toBe('export function main() { newCall(1); } // updated\n')
    } finally {
      resume.resolve()
      await Promise.allSettled(work)
      stop()
    }
  })

  it('ships an optional Python grammar and labels unsupported file outlines as text fallback', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'nbfast-languages-'))
    dirs.push(ws)
    writeFileSync(join(ws, 'sample.py'), 'def render():\n    return 7\n')
    writeFileSync(join(ws, 'sample.txt'), 'function example() {\n  return 3;\n}\n')
    const ctx = new Context() as Context & Record<string, any>
    const registered = new Map<string, (args: any, exec: any) => any>()
    ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
    const stop = new FastOpsController({ ctx, getSettings: defaultSettings }).mount()
    const exec = { agent: { session: { id: 's' }, workspace: { path: ws } } }
    try {
      const result = await registered.get('fast_outline')!({}, exec)
      expect(result.files).toEqual([
        expect.objectContaining({ path: 'sample.py', parser: 'ast', symbols: [expect.objectContaining({ name: 'render' })] }),
        expect.objectContaining({ path: 'sample.txt', parser: 'fallback', symbols: [expect.objectContaining({ name: 'example' })] }),
      ])
    } finally {
      stop()
    }
  })
})
