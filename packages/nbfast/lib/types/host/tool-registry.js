import { isAbsolute, relative } from 'node:path';
import { getHostService, } from "../core/host-types.js";
import { ALL_FAST_OPS_TOOLS, SPECIALIZED_TOOLS } from "../core/tool-names.js";
import { discoverTools, suggestedReads } from "../core/tool-intent.js";
import { isNativeAstAvailable, outlineWorkspace } from "./ast-outline.js";
import { rewriteAst, searchAst } from "./ast-tools.js";
import { resolveCodeWorkspace, withEditWorkspace } from "./edit-workspace.js";
import { denoiseCommandOutput, denoiseTestOutputPreview } from "./command-output.js";
import { diffPreview, editFilesBatch, findWorkspace, readFilesBatch, readTableFile, replaceAcrossFiles, searchWorkspace, statFile, } from "./file-ops.js";
import { mapRepository } from "./repo-map.js";
import { followSearch } from "./search-follow.js";
import { analyzeTableFile } from "./table-analysis.js";
import { ResultCache } from "./result-cache.js";
export { ALL_FAST_OPS_TOOLS, RESIDENT_TOOLS, SPECIALIZED_TOOLS } from "../core/tool-names.js";
const SPECIALIZED_CATALOG = {
    fast_find: {
        description: 'Find text. One matching line returns an excerpt. Otherwise files are [path, matchingLines, firstLine]; follow by refId and zero-based page index.',
        keywords: 'search grep locate preview 查找 检索 定位 概览',
    },
    fast_follow: {
        description: 'Read a selected file at its observed revision. Default: first hit and optional surrounding lines. Use matches to search within it.',
        keywords: 'search detail narrow excerpt context 跟进 下钻 缩小 上下文',
    },
    fast_stat: {
        description: 'Inspect file/directory metadata, size, line count, binary status, and SHA-256 revision.',
        keywords: 'metadata checksum 文件属性 元数据 大小 哈希 行数',
    },
    fast_diff: {
        description: 'Preview unified line diff between current file and proposed content without writing.',
        keywords: 'compare 差异 对比 比较',
    },
    fast_replace: {
        description: 'Batch literal replacement across glob-matched files (dryRun defaults to true).',
        keywords: 'bulk replace 跨文件 替换',
    },
    fast_read_table: {
        description: 'Parse RFC-4180 CSV/TSV files with quoted fields, column projection, and row paging. When spilled, continue in fast_result with ref.refId and offset=nextOffset, even for an empty preview. A null nextOffset means EOF.',
        keywords: 'spreadsheet table columns 表格 读表 列 行',
    },
    fast_analyze_table: {
        description: 'Analyze up to 100000 rows of workspace CSV, TSV, Parquet or Excel (.xlsx) data locally with DuckDB. Preview headers, compute column counts, sums, minimum, maximum, average, and optional groups. Excel uses the first worksheet and its first populated row as headers. Use after the user asks to analyze a table.',
        keywords: 'spreadsheet table analyze group aggregate sum average CSV TSV Parquet Excel XLSX 数据分析 大表分析 汇总 分组 求和 平均 列统计 十万行',
    },
    fast_result: {
        description: 'Page, filter (equals), project (fields), or release cached ref:// results. On row-exceeds-max-bytes use action field with the returned raw rowIndex and one field name; concatenate text chunks using nextStart until null. For json encoding, parse the joined text.',
        keywords: 'cache cursor chunk 缓存 引用 分页 分段',
    },
    fast_outline: {
        description: 'Read declaration names, signatures and exact line ranges without loading function bodies.',
        keywords: 'outline declarations symbols 大纲 声明 符号',
    },
    fast_ast_search: {
        description: 'Find syntax patterns with ast-grep metavariables. Returns exact revisions and optional line context.',
        keywords: 'syntax pattern 语法 搜索 模式匹配',
    },
    fast_ast_rewrite: {
        description: 'Preview a syntax-pattern rewrite, or apply it using the exact file revisions from that preview.',
        keywords: 'syntax rewrite 语法 改写 重构',
    },
    fast_repo_map: {
        description: 'Return a credential-filtered repository map of paths and signatures within a token budget.',
        keywords: 'repository map 仓库 地图 项目结构',
    },
};
export const FAST_OPS_RESULTS_SERVICE = 'fastOpsResults';
export class FastOpsController {
    cache;
    counters = {
        toolCalls: 0,
        batchCalls: 0,
        filesReadInBatches: 0,
        cacheSpills: 0,
        toolsActivated: 0,
        astCalls: 0,
        denoiseTokensSaved: 0,
        spillTokensSaved: 0,
    };
    activated = new WeakMap();
    suggested = new WeakMap();
    applied = new WeakMap();
    liveAgents = new Set();
    applying = false;
    childEnvironment() {
        return getHostService(this.ctx, 'desktopPrivacyShield')?.childEnvironment();
    }
    ctx;
    getSettings;
    constructor(options) {
        this.ctx = options.ctx;
        this.getSettings = options.getSettings;
        this.cache = new ResultCache({ getMaxRefs: () => this.getSettings().maxCachedRefs });
    }
    cacheScope(agent, requireSession = false) {
        const sessionId = agent?.session?.id || (requireSession ? undefined : agent?.id || 'default');
        if (!sessionId)
            return undefined;
        const userScope = getHostService(this.ctx, 'userScope');
        const scope = userScope?.currentScope?.() ?? userScope?.desktopScope?.();
        if (userScope && !scope?.principalId)
            return undefined;
        if (scope && userScope?.canAccess && (requireSession || scope.source === 'remote')) {
            if (!userScope.canAccess(scope, { kind: 'session', sessionId }).allowed)
                return undefined;
        }
        return { sessionId, principalId: scope?.principalId };
    }
    async isAstAvailable() {
        return isNativeAstAvailable();
    }
    tableAnalysisState(agent) {
        const settings = this.getSettings();
        if (!settings.enabled || !this.cacheScope(agent, true))
            return 'unavailable';
        return settings.lazySpecializedTools && !this.activated.get(agent)?.has('fast_analyze_table') ? 'available' : 'connected';
    }
    enableTableAnalysis(agent) {
        if (this.tableAnalysisState(agent) === 'unavailable')
            return false;
        this.revealTool('fast_analyze_table', agent);
        return true;
    }
    putText(input) {
        const settings = this.getSettings();
        if (!settings.enabled || !input.agent)
            return undefined;
        const scope = this.cacheScope(input.agent, true);
        if (!scope)
            return undefined;
        const ref = this.cache.putText({
            ...scope, producerTool: input.producerTool, text: input.text,
            preview: input.preview, ttlMs: settings.resultCacheTtlMs,
        });
        if (!ref)
            return undefined;
        this.recordSpill(input.agent);
        return ref;
    }
    recordSpill(agent) {
        this.counters.cacheSpills++;
        this.revealTool('fast_result', agent);
    }
    revealTool(name, agent) {
        if (!agent)
            return;
        const activated = this.activatedSetFor(agent);
        if (!activated.has(name)) {
            activated.add(name);
            this.counters.toolsActivated++;
            try {
                this.reapply(agent);
            }
            catch { /* The explicit discover tool remains available. */ }
        }
    }
    projectCommandResult(exec, result, decision) {
        if (!['bash', 'pwsh'].includes(exec.name) || result.isError || decision.kind !== 'accept'
            || decision.content !== undefined || decision.value !== undefined)
            return decision;
        const args = exec.arguments;
        const original = result.content[0];
        if (typeof args?.command !== 'string' || result.content.length !== 1 || original?.type !== 'text')
            return decision;
        const shell = result.value;
        if ((shell?.kind !== undefined && shell.kind !== 'foreground') || shell?.stderr?.truncated)
            return decision;
        const settings = this.getSettings();
        if (shell?.stdout?.truncated) {
            const { text: preview, spillPath } = shell.stdout;
            if (!settings.enabled || !this.cacheScope(exec.agent, true) || shell.kind !== 'foreground'
                || !Number.isInteger(shell.exitCode) || shell.signal !== null || shell.timedOut
                || typeof preview !== 'string' || typeof spillPath !== 'string' || !isAbsolute(spillPath)
                || !original.text.startsWith(`${preview}\n[output truncated; full output: ${spillPath}]`))
                return decision;
            const compact = denoiseTestOutputPreview(preview, args.command, settings.denoise);
            if (compact === undefined)
                return decision;
            const text = compact + original.text.slice(preview.length);
            this.counters.denoiseTokensSaved += Math.max(0, Math.floor((original.text.length - text.length) / 4));
            // Keep the SDK's existing spill notice and outcome. This is a preview, so it has no nbfast raw ref.
            return { ...decision, content: [{ ...original, text }] };
        }
        if (/(?:^|\n)\[output truncated; full output:/u.test(original.text))
            return decision;
        const compact = denoiseCommandOutput(original.text, args.command, settings.denoise);
        if (compact === undefined)
            return decision;
        const ref = this.putText({ agent: exec.agent, producerTool: exec.name, text: original.text });
        if (!ref)
            return decision;
        const rawBytes = Buffer.byteLength(original.text, 'utf8');
        const projectedBytes = Buffer.byteLength(compact, 'utf8');
        const percent = Math.round((1 - projectedBytes / rawBytes) * 100);
        const text = `${compact}\n[compressed ${rawBytes} B -> ${projectedBytes} B, saved ~${percent}%; full raw output: ${ref.refId} via fast_result]`;
        this.counters.denoiseTokensSaved += Math.max(0, Math.floor((original.text.length - text.length) / 4));
        return { ...decision, content: [{ ...original, text }] };
    }
    recordSpillSavings(requestedBytes, inlinePayload) {
        if (requestedBytes <= 0)
            return;
        const serialized = typeof inlinePayload === 'string' ? inlinePayload : JSON.stringify(inlinePayload);
        const inlineBytes = Buffer.byteLength(serialized ?? '', 'utf8');
        this.counters.spillTokensSaved += Math.floor(Math.max(0, requestedBytes - inlineBytes) / 4);
    }
    activatedSetFor(agent) {
        if (!agent || typeof agent !== 'object')
            return new Set();
        let set = this.activated.get(agent);
        if (!set) {
            set = new Set();
            this.activated.set(agent, set);
        }
        return set;
    }
    denyListFor(agent) {
        const settings = this.getSettings();
        if (!settings.enabled)
            return [...ALL_FAST_OPS_TOOLS];
        if (!settings.lazySpecializedTools)
            return ['fast_discover'];
        const revealed = this.activatedSetFor(agent);
        const hints = settings.batchingGuidance ? this.suggested.get(agent)?.names : undefined;
        return SPECIALIZED_TOOLS.filter(name => !revealed.has(name) && !hints?.has(name));
    }
    releaseAgent(agent) {
        if (!agent || typeof agent !== 'object')
            return;
        const prev = this.applied.get(agent);
        if (!prev)
            return;
        this.applied.delete(agent);
        try {
            prev.dispose();
        }
        catch { }
    }
    applyToAgent(agent) {
        if (this.applying || !agent || typeof agent !== 'object')
            return;
        this.liveAgents.add(agent);
        const settings = this.getSettings();
        if (!settings.enabled || !settings.batchingGuidance || !settings.lazySpecializedTools)
            this.suggested.delete(agent);
        this.applying = true;
        try {
            const scoped = (agent.ctx?.get?.('tools') ?? agent.ctx?.tools);
            if (typeof scoped?.restrict !== 'function')
                return;
            let deny = this.denyListFor(agent);
            if (typeof scoped.view === 'function') {
                const known = scoped.view(agent)?.restrictableNames;
                if (known)
                    deny = deny.filter(name => known.has(name));
            }
            const key = deny.slice().sort().join(',');
            const prev = this.applied.get(agent);
            if (prev && prev.key === key)
                return;
            this.releaseAgent(agent);
            if (deny.length === 0)
                return;
            this.applied.set(agent, { key, dispose: scoped.restrict({ deny }) });
        }
        finally {
            this.applying = false;
        }
    }
    reapply(agent) {
        if (agent !== undefined) {
            this.applyToAgent(agent);
            return;
        }
        for (const live of this.liveAgents)
            this.applyToAgent(live);
    }
    mount() {
        const disposers = [];
        const ctxAny = this.ctx;
        if (typeof ctxAny.on === 'function') {
            disposers.push(ctxAny.on('agent/created', (payload) => {
                this.applyToAgent(payload?.agent);
            }));
            disposers.push(ctxAny.on('agent/disposed', (payload) => {
                this.releaseAgent(payload?.agent);
                if (payload?.agent) {
                    this.liveAgents.delete(payload.agent);
                    this.suggested.delete(payload.agent);
                }
            }));
            // The SDK captures tool declarations after claim and before pre-step.
            // Keep turn hints separate from explicit discovery and result paging.
            disposers.push(ctxAny.on('agent/inbox/claimed', ({ agent, message, turn }) => {
                const previous = this.suggested.get(agent);
                if (previous && previous.turn !== turn)
                    this.suggested.delete(agent);
                const settings = this.getSettings();
                if (settings.enabled && settings.batchingGuidance && settings.lazySpecializedTools
                    && agent.session?.id && agent.session.header?.origin !== 'subagent'
                    && getHostService(this.ctx, 'userScope')?.currentScope?.()?.source !== 'remote'
                    && message.source?.kind === 'user' && message.source.principal === undefined && Array.isArray(message.content)) {
                    let text = '';
                    for (const block of message.content) {
                        if (block.type !== 'text' || typeof block.text !== 'string')
                            continue;
                        text += block.text.slice(0, 2048 - text.length) + '\n';
                        if (text.length >= 2048)
                            break;
                    }
                    const names = this.suggested.get(agent)?.names ?? new Set();
                    for (const name of suggestedReads(text)) {
                        if (names.size >= 2)
                            break;
                        if (!this.activated.get(agent)?.has(name))
                            names.add(name);
                    }
                    if (names.size)
                        this.suggested.set(agent, { turn, names });
                }
                if (previous || this.suggested.has(agent))
                    this.applyToAgent(agent);
            }));
            disposers.push(ctxAny.on('agent/turn-stopping', ({ agent, turn }) => {
                if (this.suggested.get(agent)?.turn !== turn)
                    return;
                this.suggested.delete(agent);
                this.applyToAgent(agent);
            }));
            // `agent/pre-step` is a Cordis WATERFALL: always invoke and return next().
            disposers.push(ctxAny.on('agent/pre-step', async (payload, next) => {
                try {
                    this.applyToAgent(payload?.agent);
                }
                catch { }
                return typeof next === 'function' ? next() : undefined;
            }));
            disposers.push(ctxAny.on('tools/change', () => {
                this.reapply();
            }));
            disposers.push(ctxAny.on('tools/post-execute', async (exec, result, next) => {
                const decision = await next();
                try {
                    return this.projectCommandResult(exec, result, decision);
                }
                catch {
                    return decision;
                }
            }));
        }
        const mountPrompt = (systemPrompt) => {
            if (!systemPrompt.section)
                return;
            const stopPrompt = systemPrompt.section({
                name: 'dsh:fast-ops',
                order: 45,
                text: () => {
                    const settings = this.getSettings();
                    if (!settings.enabled || !settings.batchingGuidance)
                        return '';
                    return [
                        'nbfast: Prefer workspace tools over shell loops. Locate paths with fast_search mode=glob, text with mode=grep (view=find then fast_follow, or view=matches for context).',
                        'Batch known paths and ranges in one fast_read_files call (up to 32). For requested edits use fast_edit_batch with the returned revision.',
                        'Project structure: fast_repo_map. Symbols: fast_outline. Syntax: fast_ast_search. Preview fast_ast_rewrite before applying with revisions.',
                        'Use fast_read_table for CSV/TSV rows and fast_analyze_table for requested CSV, TSV, Parquet or Excel summaries and grouping.',
                        ...(settings.lazySpecializedTools ? ['If a specialist is missing, use fast_discover with query="select:fast_outline" or a task keyword.'] : []),
                    ].join('\n');
                },
            });
            if (typeof stopPrompt === 'function')
                disposers.push(stopPrompt);
        };
        const existingPrompt = getHostService(this.ctx, 'systemPrompt');
        if (existingPrompt) {
            mountPrompt(existingPrompt);
        }
        else if (typeof this.ctx.inject === 'function') {
            try {
                const stopInject = this.ctx.inject(['systemPrompt'], (scoped) => {
                    if (scoped?.systemPrompt)
                        mountPrompt(scoped.systemPrompt);
                });
                if (typeof stopInject === 'function')
                    disposers.push(stopInject);
                else if (stopInject && typeof stopInject.dispose === 'function')
                    disposers.push(() => stopInject.dispose?.());
            }
            catch { }
        }
        const mountTools = (tools) => {
            if (!tools.register)
                return;
            const reg = (spec, compact = false) => {
                const stop = tools.register({
                    ...spec,
                    execute: (args, exec) => {
                        // Count actual dispatches, including failed attempts. Discovery only changes visibility.
                        if (spec.name !== 'fast_discover')
                            this.counters.toolCalls++;
                        return spec.execute(args, exec);
                    },
                    output: {
                        schema: { type: 'object', additionalProperties: true },
                        render: (args, value) => [{
                                type: 'text',
                                text: typeof value === 'string' ? value : JSON.stringify(value, null, (typeof compact === 'function' ? compact(args) : compact) ? undefined : 2),
                            }],
                    },
                });
                if (typeof stop === 'function')
                    disposers.push(stop);
            };
            const codeSelection = {
                path: { type: 'string', description: 'Workspace path or glob, default ".".' },
                include: { type: 'array', items: { type: 'string' }, maxItems: 32 },
            };
            const pattern = { type: 'string', minLength: 1, maxLength: 1000, description: 'ast-grep pattern such as ctx.on($EVENT, $HANDLER).' };
            const noWorkspace = { ok: false, error: 'workspace-unavailable' };
            const inSearchSession = (execute) => async (args, exec) => {
                this.counters.batchCalls++;
                const scope = this.cacheScope(exec?.agent, true);
                if (!scope)
                    return { ok: false, error: 'session-unavailable' };
                const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                if (!root)
                    return noWorkspace;
                const settings = this.getSettings();
                return execute(root, args ?? {}, { ...scope, cache: this.cache, maxInlineBytes: settings.maxInlineBytes,
                    ttlMs: settings.resultCacheTtlMs, signal: exec?.signal }, exec?.agent);
            };
            const searchPattern = { type: 'string', minLength: 1, maxLength: 1000 };
            const offset = { type: 'integer', minimum: 0 };
            const find = inSearchSession(async (root, args, options, agent) => {
                const result = await findWorkspace(root, args, options);
                if ('refId' in result && result.refId)
                    this.revealTool('fast_follow', agent);
                return result;
            });
            const searchTool = (name, required, properties, execute) => reg({ name, description: SPECIALIZED_CATALOG[name].description,
                parameters: { type: 'object', additionalProperties: false, required, properties }, execute }, true);
            searchTool('fast_find', ['pattern'], {
                pattern: searchPattern, path: { type: 'string' }, include: codeSelection.include,
                literal: { type: 'boolean', default: true }, caseSensitive: { type: 'boolean' },
                includeHidden: { type: 'boolean' }, offset, limit: { type: 'integer', minimum: 1, maximum: 48 },
            }, find);
            searchTool('fast_follow', ['refId', 'index'], {
                refId: { type: 'string' }, index: offset, view: { type: 'string', enum: ['lines', 'matches'] },
                line: { type: 'integer', minimum: 1 }, before: { type: 'integer', minimum: 0, maximum: 20 },
                after: { type: 'integer', minimum: 0, maximum: 20 },
                pattern: { ...searchPattern, description: 'Optional literal in matches view.' }, offset,
                limit: { type: 'integer', minimum: 1, maximum: 20 },
            }, inSearchSession(async (root, args, options, agent) => {
                const result = await followSearch(root, args, options);
                if ('refId' in result && result.refId)
                    this.recordSpill(agent);
                return result;
            }));
            reg({
                name: 'fast_read_files',
                description: 'Read 1-32 UTF-8 workspace file line ranges in one call, returning per-file SHA-256 revision and content (or ref:// cache handle when oversized).',
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['files'],
                    properties: {
                        files: {
                            type: 'array', minItems: 1, maxItems: 32,
                            items: {
                                type: 'object',
                                additionalProperties: false,
                                required: ['path'],
                                properties: {
                                    path: { type: 'string' },
                                    expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Only return text from this observed file revision.' },
                                    preserveLineEndings: { type: 'boolean', description: 'Keep original line endings in the range for exact edits.' },
                                    offset: { type: 'integer', description: '1-based start line; default 1.' },
                                    limit: { type: 'integer', description: '1-2000 lines; default 200.' },
                                },
                            },
                        },
                    },
                },
                execute: async (args, exec) => {
                    this.counters.batchCalls++;
                    const files = Array.isArray(args?.files) ? args.files : [];
                    this.counters.filesReadInBatches += files.length;
                    const settings = this.getSettings();
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    const result = await readFilesBatch(root, files, {
                        ...this.cacheScope(exec?.agent),
                        maxInlineBytes: settings.maxInlineBytes,
                        ttlMs: settings.resultCacheTtlMs,
                        cache: this.cache,
                    });
                    if (result.spilled) {
                        this.recordSpill(exec?.agent);
                        this.recordSpillSavings(result.ref?.totalBytes ?? 0, result);
                    }
                    return result;
                },
            });
            reg({
                name: 'fast_search',
                description: 'Search workspace files by glob or grep. Opt into merged line context and exact file revisions when needed for explanation or a follow-up edit.',
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['mode'],
                    properties: {
                        mode: { type: 'string', enum: ['glob', 'grep'] },
                        view: { type: 'string', enum: ['files', 'matches', 'find'], description: 'Grep: find returns a single hit or [path,count,firstLine] tuples for fast_follow (literal by default). Files lists revisions. Matches centers a 240-unit excerpt with 1-based UTF-16 columns and exclusive endColumn. Omit for line previews.' },
                        expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'For matches view on an explicit file: require its previous SHA-256.' },
                        path: { type: 'string', description: 'Relative workspace file or directory; default ".".' },
                        include: { type: 'array', items: { type: 'string' } },
                        pattern: { type: 'string', description: 'Required for grep.' },
                        literal: { type: 'boolean' },
                        caseSensitive: { type: 'boolean' },
                        includeHidden: { type: 'boolean' },
                        offset: { type: 'integer' },
                        limit: { type: 'integer' },
                        contextLines: { type: 'integer', minimum: 0, maximum: 5,
                            description: 'Optional lines before and after each grep match. Returns merged excerpts for this match page, or contextRef for fast_result. Defaults to 0.' },
                    },
                },
                execute: async (args, exec) => {
                    if (args?.view === 'find') {
                        if (args.mode !== 'grep')
                            return { ok: false, error: 'view-requires-grep' };
                        if (args.expectedRevision !== undefined || args.contextLines !== undefined)
                            return { ok: false, error: 'use-matches-for-revision-or-context' };
                        return find(args, exec);
                    }
                    this.counters.batchCalls++;
                    const settings = this.getSettings();
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    let requestedBytes = 0;
                    const res = await searchWorkspace(root, args, {
                        ...this.cacheScope(exec?.agent),
                        maxInlineBytes: settings.maxInlineBytes,
                        ttlMs: settings.resultCacheTtlMs,
                        cache: this.cache,
                        signal: exec?.signal,
                        onPageSpill: bytes => { requestedBytes = bytes; },
                    });
                    if ('spilled' in res && res.spilled) {
                        this.recordSpill(exec?.agent);
                        this.recordSpillSavings(requestedBytes, res);
                    }
                    return res;
                },
            }, args => !!args && typeof args === 'object' && 'view' in args && args.view === 'find');
            reg({
                name: 'fast_edit_batch',
                description: 'Apply 1-100 non-overlapping unique text replacements atomically with required SHA-256 expectedRevision CAS check.',
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['path', 'expectedRevision', 'edits'],
                    properties: {
                        path: { type: 'string' },
                        expectedRevision: { type: 'string', description: '64-hex SHA-256 revision from fast_read_files or fast_stat.' },
                        dryRun: { type: 'boolean', description: 'Preview diff without writing; default false.' },
                        edits: {
                            type: 'array',
                            items: {
                                type: 'object',
                                additionalProperties: false,
                                required: ['oldText', 'newText'],
                                properties: {
                                    oldText: { type: 'string' },
                                    newText: { type: 'string' },
                                },
                            },
                        },
                    },
                },
                execute: (args, exec) => {
                    this.counters.batchCalls++;
                    return withEditWorkspace(this.ctx, exec, args?.dryRun === true, (root, _agent, checkWrite) => editFilesBatch(root, args, checkWrite));
                },
            });
            reg({
                name: 'fast_discover',
                description: 'Discover nbfast tools for repository maps, symbols, syntax search, file stats, diffs, bulk edits, tables and cached results. List or activate for the next step.',
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                        query: { type: 'string', description: 'English or Chinese keyword, select:<tool_name>, or all.' },
                        action: { type: 'string', enum: ['activate', 'list'], description: 'Default: activate. List without a query to browse all specialized tools.' },
                    },
                },
                execute: (args, exec) => {
                    const list = args?.action === 'list';
                    const matched = discoverTools(String(args?.query ?? ''), list, SPECIALIZED_CATALOG);
                    const catalog = matched.map(name => ({ name, description: SPECIALIZED_CATALOG[name].description }));
                    if (list)
                        return { activated: [], catalog, note: 'Use select:<tool_name> to activate a tool.' };
                    if (!exec?.agent)
                        return { activated: [], catalog, note: 'Activation requires an active agent.' };
                    const set = this.activatedSetFor(exec.agent);
                    for (const name of matched) {
                        if (!set.has(name)) {
                            set.add(name);
                            this.counters.toolsActivated++;
                        }
                    }
                    this.reapply(exec.agent);
                    return {
                        activated: matched,
                        catalog,
                        note: matched.length > 0
                            ? 'Activated for the next step in this session.'
                            : `No match. Available: ${SPECIALIZED_TOOLS.join(', ')}`,
                    };
                },
            });
            reg({
                name: 'fast_stat',
                description: SPECIALIZED_CATALOG.fast_stat.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['path'],
                    properties: { path: { type: 'string' } },
                },
                execute: async (args, exec) => {
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    return root ? statFile(root, String(args?.path ?? '')) : noWorkspace;
                },
            });
            reg({
                name: 'fast_diff',
                description: SPECIALIZED_CATALOG.fast_diff.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['path', 'content'],
                    properties: {
                        path: { type: 'string' },
                        content: { type: 'string' },
                    },
                },
                execute: async (args, exec) => {
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    return root ? diffPreview(root, String(args?.path ?? ''), String(args?.content ?? '')) : noWorkspace;
                },
            });
            reg({
                name: 'fast_replace',
                description: SPECIALIZED_CATALOG.fast_replace.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['oldText', 'newText'],
                    properties: {
                        oldText: { type: 'string' },
                        newText: { type: 'string' },
                        path: { type: 'string', description: 'Relative workspace file or directory.' },
                        include: { type: 'array', items: { type: 'string' } },
                        dryRun: { type: 'boolean', description: 'Preview without modifying files; default true.' },
                    },
                },
                execute: (args, exec) => withEditWorkspace(this.ctx, exec, args?.dryRun !== false, (root, _agent, checkWrite) => replaceAcrossFiles(root, args, checkWrite)),
            });
            reg({
                name: 'fast_read_table',
                description: SPECIALIZED_CATALOG.fast_read_table.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['path'],
                    properties: {
                        path: { type: 'string' },
                        delimiter: { type: 'string', enum: [',', '\t'] },
                        offset: { type: 'integer' },
                        limit: { type: 'integer' },
                        columns: { type: 'array', items: { type: 'string' } },
                    },
                },
                execute: async (args, exec) => {
                    const settings = this.getSettings();
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    let requestedBytes = 0;
                    const res = await readTableFile(root, args, {
                        ...this.cacheScope(exec?.agent),
                        maxInlineBytes: settings.maxInlineBytes,
                        ttlMs: settings.resultCacheTtlMs,
                        cache: this.cache,
                        onPageSpill: bytes => { requestedBytes = bytes; },
                    });
                    if ('spilled' in res && res.spilled) {
                        this.recordSpill(exec?.agent);
                        this.recordSpillSavings(requestedBytes, res);
                    }
                    return res;
                },
            });
            reg({
                name: 'fast_analyze_table',
                description: SPECIALIZED_CATALOG.fast_analyze_table.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['path'],
                    properties: {
                        path: { type: 'string', maxLength: 4096, description: 'CSV, TSV, Parquet or XLSX path relative to the current workspace.' },
                        columns: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 128 }, description: 'Exact header names for count, sum, minimum, maximum and average. Omit to preview headers and rows.' },
                        groupBy: { type: 'string', minLength: 1, maxLength: 128, description: 'Exact header to group by. Group results are ordered by row count.' },
                        head: { type: 'integer', minimum: 0, maximum: 10, description: 'Preview row count, default 3.' },
                        groupLimit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum groups to return, default 20.' },
                    },
                },
                execute: async (args, exec) => {
                    const agent = exec?.agent;
                    const scope = this.cacheScope(agent, true);
                    if (!scope)
                        return { ok: false, error: 'session-unavailable' };
                    const users = getHostService(this.ctx, 'userScope');
                    const device = users?.currentScope?.()?.deviceId;
                    const root = await resolveCodeWorkspace(this.ctx, agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    const result = await analyzeTableFile(root, args, exec?.signal);
                    if (!result.ok)
                        return result;
                    const currentRoot = await resolveCodeWorkspace(this.ctx, agent, exec?.signal);
                    const currentScope = this.cacheScope(agent, true);
                    if (!currentRoot || relative(root, currentRoot) !== '' || currentScope?.sessionId !== scope.sessionId
                        || currentScope.principalId !== scope.principalId || users?.currentScope?.()?.deviceId !== device)
                        return noWorkspace;
                    const text = JSON.stringify(result);
                    if (Buffer.byteLength(text, 'utf8') <= this.getSettings().maxInlineBytes)
                        return result;
                    const ref = this.putText({ agent, producerTool: 'fast_analyze_table', text });
                    if (!ref)
                        return { ok: false, error: 'result-exceeds-cache-capacity' };
                    return {
                        ok: true, path: result.path, totalRows: result.totalRows, columnCount: result.columnCount,
                        ...(result.groupCount === undefined ? {} : { groupCount: result.groupCount }),
                        sourceIsUntrusted: true, refId: ref.refId, resultEncoding: 'json-text',
                    };
                },
            }, true);
            reg({
                name: 'fast_outline',
                description: SPECIALIZED_CATALOG.fast_outline.description,
                parameters: {
                    type: 'object', additionalProperties: false,
                    properties: { ...codeSelection, maxSymbols: { type: 'integer', minimum: 1, maximum: 200 } },
                },
                execute: async (args, exec) => {
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    this.counters.astCalls++;
                    return outlineWorkspace(root, (args ?? {}), exec?.signal, this.childEnvironment());
                },
            });
            reg({
                name: 'fast_ast_search',
                description: SPECIALIZED_CATALOG.fast_ast_search.description,
                parameters: {
                    type: 'object', additionalProperties: false, required: ['pattern'],
                    properties: {
                        ...codeSelection, pattern,
                        offset: { type: 'integer', minimum: 0 },
                        limit: { type: 'integer', minimum: 1, maximum: 100 },
                        contextLines: { type: 'integer', minimum: 0, maximum: 5 },
                    },
                },
                execute: async (args, exec) => {
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    this.counters.astCalls++;
                    const result = await searchAst(root, (args ?? {}), exec?.signal, this.childEnvironment());
                    if (!result.context?.length)
                        return result;
                    const text = JSON.stringify(result.context);
                    if (Buffer.byteLength(text, 'utf8') <= this.getSettings().maxInlineBytes)
                        return result;
                    const contextRef = this.putText({ agent: exec?.agent, producerTool: 'fast_ast_search', text });
                    if (contextRef) {
                        this.recordSpillSavings(Buffer.byteLength(text, 'utf8'), contextRef);
                    }
                    return contextRef ? { ...result, context: [], contextRef, contextEncoding: 'json-text' } : result;
                },
            });
            reg({
                name: 'fast_ast_rewrite',
                description: SPECIALIZED_CATALOG.fast_ast_rewrite.description,
                parameters: {
                    type: 'object', additionalProperties: false, required: ['pattern', 'replacement'],
                    properties: {
                        ...codeSelection, pattern,
                        replacement: { type: 'string', maxLength: 8192 },
                        dryRun: { type: 'boolean', description: 'Preview changes by default.' },
                        expectedRevisions: {
                            type: 'object',
                            description: 'Required to apply changes. Use the exact path-to-revision pairs returned by the preview.',
                            additionalProperties: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                        },
                    },
                },
                execute: (args, exec) => withEditWorkspace(this.ctx, exec, args?.dryRun !== false, (root, agent, checkWrite) => {
                    this.counters.astCalls++;
                    return rewriteAst(root, (args ?? {}), {
                        signal: exec?.signal, environment: this.childEnvironment(), checkWrite,
                        beforeWrite: async (paths) => {
                            const checkpoints = getHostService(this.ctx, 'workspaceCheckpoints');
                            await checkpoints?.beforeWorkspaceWrite({ agent, workspacePath: root, paths, tool: 'fast_ast_rewrite' });
                        },
                    });
                }),
            });
            reg({
                name: 'fast_repo_map',
                description: SPECIALIZED_CATALOG.fast_repo_map.description,
                parameters: {
                    type: 'object', additionalProperties: false,
                    properties: { ...codeSelection, maxTokens: { type: 'integer', minimum: 40, maximum: 12_000 } },
                },
                execute: async (args, exec) => {
                    const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
                    if (!root)
                        return noWorkspace;
                    this.counters.astCalls++;
                    return mapRepository(root, (args ?? {}), exec?.signal, this.childEnvironment());
                },
            });
            reg({
                name: 'fast_result',
                description: SPECIALIZED_CATALOG.fast_result.description,
                parameters: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['action', 'refId'],
                    properties: {
                        action: { type: 'string', enum: ['page', 'release', 'field'] },
                        refId: { type: 'string' },
                        offset: { type: 'integer' },
                        limit: { type: 'integer' },
                        maxBytes: { type: 'integer' },
                        fields: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 128 } },
                        equals: { type: 'object', maxProperties: 16 },
                        rowIndex: { type: 'integer', minimum: 0, description: 'For field reads: original zero-based row, before equals filtering.' },
                        field: { type: 'string', description: 'Exact top-level field name for action field.' },
                        start: { type: 'integer', minimum: 0, description: 'UTF-16 offset for action field. Start at zero and pass the returned nextStart to continue.' },
                    },
                },
                execute: (args, exec) => {
                    const scope = this.cacheScope(exec?.agent);
                    const refId = String(args?.refId ?? '');
                    if (!scope)
                        return { ok: false, refId, error: 'reference-not-found' };
                    if (args?.action === 'release') {
                        return { ok: true, released: this.cache.release(scope.sessionId, refId, scope.principalId) };
                    }
                    if (args?.action === 'field') {
                        return this.cache.readField({
                            ...scope, refId, rowIndex: args.rowIndex, field: args.field, start: args.start, maxBytes: args.maxBytes,
                        });
                    }
                    return this.cache.page({
                        ...scope,
                        refId,
                        offset: typeof args?.offset === 'number' ? args.offset : undefined,
                        limit: typeof args?.limit === 'number' ? args.limit : undefined,
                        maxBytes: typeof args?.maxBytes === 'number' ? args.maxBytes : undefined,
                        fields: args?.fields,
                        equals: args?.equals,
                    });
                },
            });
        };
        const existingTools = getHostService(this.ctx, 'tools');
        if (existingTools) {
            mountTools(existingTools);
        }
        else if (typeof this.ctx.inject === 'function') {
            try {
                const stopInject = this.ctx.inject(['tools'], (scoped) => {
                    if (scoped?.tools)
                        mountTools(scoped.tools);
                });
                if (typeof stopInject === 'function')
                    disposers.push(stopInject);
                else if (stopInject && typeof stopInject.dispose === 'function')
                    disposers.push(() => stopInject.dispose?.());
            }
            catch { }
        }
        return () => {
            for (const agent of this.liveAgents)
                this.releaseAgent(agent);
            this.liveAgents.clear();
            this.cache.reclaimAll();
            for (const dispose of disposers) {
                try {
                    dispose();
                }
                catch { }
            }
        };
    }
}
