import { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import { FastOpsController, SPECIALIZED_TOOLS } from '../src/host/tool-registry.ts'
import { buildCompactDiff, statFile } from '../src/host/file-ops.ts'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nbfast-workspace-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function mount(root: string) {
  const ctx = new Context() as Context & Record<string, any>
  const registered = new Map<string, (args: any, exec: any) => any>()
  ctx.tools = { register: (spec: any) => { registered.set(spec.name, spec.execute) } }
  ctx.workingDirectory = { ensure: async () => root }
  const controller = new FastOpsController({ ctx, getSettings: defaultSettings })
  cleanups.push(controller.mount())
  return { registered, controller, ctx }
}

it('looks up bilingual tools without activating them and preserves legacy selection', () => {
  const {registered, controller} = mount(fixture())
  const discover = registered.get('fast_discover')!
  const exec = { agent: { session: { id: 'catalog' } } }
  const preview = discover({ action: 'list', query: '表格' }, exec)
  expect(preview.catalog.map((entry: {name: string}) => entry.name)).toEqual(['fast_read_table'])
  expect(preview.activated).toEqual([])
  expect(controller.counters.toolsActivated).toBe(0)
  expect(discover({ action: 'list' }, exec).catalog).toHaveLength(SPECIALIZED_TOOLS.length)
  expect(discover({ query: 'select:fast_read_table' }, exec).activated).toEqual(['fast_read_table'])
  expect(discover({ query: '表格' }, exec).activated).toEqual(['fast_read_table'])
  expect(controller.counters.toolsActivated).toBe(1)
  expect(discover({ action: 'list', query: 'unrecognized term' }, exec).catalog).toEqual([])
  expect(discover({ query: 'all' }, exec).activated).toEqual([...SPECIALIZED_TOOLS])
})

it.each([
  ['帮我梳理一下这个项目的目录结构', 'fast_repo_map'],
  ['show me the repository layout', 'fast_repo_map'],
  ['列出这个文件的函数签名', 'fast_outline'],
  ['统计 Excel 里按地区分组的销售额', 'fast_analyze_table'],
  ['GROUP BY region in sales.parquet', 'fast_analyze_table'],
  ['读取 data.csv 的前十行', 'fast_read_table'],
  ['read CSV', 'fast_read_table'],
  ['preview TSV', 'fast_read_table'],
  ['read table', 'fast_read_table'],
  ['帮我检查文件大小和行数', 'fast_stat'],
  ['搜索所有匹配的 AST 节点', 'fast_ast_search'],
  ['跨文件批量替换旧名称', 'fast_replace'],
  ['fast_outline，fast_repo_map', 'fast_outline'],
])('discovers a tool from %s', (query, name) => {
  const { registered } = mount(fixture())
  const discover = registered.get('fast_discover')!
  const exec = { agent: { session: { id: 'discovery' } } }
  const expected = query.startsWith('fast_outline') ? [name, 'fast_repo_map'] : [name]
  expect(discover({ action: 'list', query }, exec).catalog.map((tool: {name: string}) => tool.name)).toEqual(expected)
  expect(discover({ query }, exec).activated).toEqual(expected)
})

it('matches an AST keyword without treating the fast_ prefix as a hit', () => {
  const { registered, controller } = mount(fixture())
  const discover = registered.get('fast_discover')!
  const exec = { agent: { session: { id: 'ast-only' } } }
  expect(discover({ query: 'AST' }, exec).activated).toEqual(['fast_ast_search', 'fast_ast_rewrite'])
  expect(controller.counters.toolsActivated).toBe(2)
  expect(discover({ query: 'ast search' }, exec).activated).toEqual(['fast_ast_search'])
  expect(discover({ query: 'fast_stat' }, exec).activated).toEqual(['fast_stat'])
})

it('enables DuckDB table analysis only for the chosen conversation', () => {
  const { controller } = mount(fixture())
  const first = { session: { id: 'local-first' } }
  const second = { session: { id: 'local-second' } }
  expect(controller.tableAnalysisState(first)).toBe('available')
  expect(controller.enableTableAnalysis(first)).toBe(true)
  expect(controller.tableAnalysisState(first)).toBe('connected')
  expect(controller.tableAnalysisState(second)).toBe('available')
  expect(controller.counters.toolsActivated).toBe(1)
})

it.each([
  ['fast_stat', {path:'data.csv'}, {exists:true, lines:3}],
  ['fast_search', {mode:'grep',pattern:'livevalue'}, {totalMatches:1}],
  ['fast_diff', {path:'data.csv',content:'column\nupdated\n'}, {ok:true, diff:expect.stringContaining('- livevalue')}],
  ['fast_read_files', {files:[{path:'data.csv'}]}, {items:[expect.objectContaining({content:expect.stringContaining('livevalue')})]}],
  ['fast_read_table', {path:'data.csv'}, {rows:[{column:'livevalue'}]}],
] as const)('%s uses the current session directory and reports unavailable when resolution fails', async (name, args, expected) => {
  const root = fixture()
  const previous = join(root, 'previous')
  mkdirSync(previous)
  writeFileSync(join(previous, 'data.csv'), 'stale\n')
  writeFileSync(join(root, 'data.csv'), 'column\nlivevalue\n')
  const {registered, ctx} = mount(root)
  const exec = { agent: { workspace:{path:previous}, session:{id:'relocated'} } }
  const call = registered.get(name)!
  expect(await call(args, exec)).toMatchObject(expected)
  ctx.workingDirectory = { ensure: async () => { throw Error('workspace closed') } }
  expect(await call(args, exec)).toMatchObject({ok:false, error:'workspace-unavailable'})
})

it('keeps distant changes separate and shows a CRLF-only edit', () => {
  const common = Array.from({length:1800}, (_, n) => 'unchanged line ' + n).join('\n')
  const diff = buildCompactDiff('one\n'+common+'\ntwo','first\n'+common+'\nsecond','test.txt')
  expect(diff).toContain('- one\n+ first')
  expect(diff).toContain('- two\n+ second')
  expect(diff).not.toContain('unchanged line')
  expect(diff.match(/^@@/gmu)).toHaveLength(2)
  expect(buildCompactDiff('a\r\nb\r\n','a\nb\n','test.txt')).toContain('line endings')
  expect(buildCompactDiff('a\r\n','a\r\n','test.txt')).toContain('(no changes)')
})

it('reveals follow only to the agent that receives a selectable page', async () => {
  const root = fixture()
  writeFileSync(join(root, 'one.txt'), 'needle\nunique evidence')
  writeFileSync(join(root, 'two.txt'), 'needle\nother evidence')
  const { registered, controller } = mount(root)
  function reader(id: string) {
    const hidden = new Set<string>()
    const agent = { session: {id}, ctx: {tools: {restrict: ({deny}: {deny: string[]}) => {
      deny.forEach(name => hidden.add(name))
      return () => hidden.clear()
    }}} }
    controller.applyToAgent(agent)
    return {agent, hidden}
  }
  const owner = reader('owner')
  const other = reader('other')
  expect(owner.hidden.has('fast_find')).toBe(true)
  registered.get('fast_discover')!({ query: 'select:fast_find' }, owner)
  expect(owner.hidden.has('fast_find')).toBe(false)
  const find = registered.get('fast_find')!
  const follow = registered.get('fast_follow')!
  expect(await find({pattern:'unique evidence'}, owner)).toMatchObject({hit:{path:'one.txt', line:2}})
  expect(owner.hidden.has('fast_follow')).toBe(true)
  const page = await find({pattern:'needle'}, owner)
  expect(page.files).toContainEqual(['two.txt', 1, 1])
  expect(owner.hidden.has('fast_follow')).toBe(false)
  expect(other.hidden.has('fast_follow')).toBe(true)
  const resident = registered.get('fast_search')!
  const parameters = {mode:'grep', view:'find', pattern:'needle'}
  expect(await resident(parameters, other)).toMatchObject({files:page.files})
  expect(other.hidden.has('fast_find')).toBe(true)
  expect(other.hidden.has('fast_follow')).toBe(false)
  expect(await resident({...parameters, expectedRevision:'0'.repeat(64)}, other)).toMatchObject({ok:false})
  const args = {refId:page.refId, index:page.files.findIndex(([path]: string[]) => path === 'two.txt'), line:2}
  expect(await follow(args, other)).toMatchObject({ok:false})
  expect(await follow(args, owner)).toMatchObject({ok:true, content:'other evidence'})
  expect(controller.counters.spillTokensSaved).toBe(0)
})

it('returns the exact byte revision and legacy line count over stream boundaries', async () => {
  const root = fixture()
  const path = join(root, 'data.txt')
  for (const bytes of [Buffer.alloc(0), Buffer.from('x'.repeat(65535)+'\r\n中\n'), Buffer.concat([Buffer.alloc(4095, 0x61), Buffer.from([0, 10])])]) {
    writeFileSync(path, bytes)
    const binary = bytes.includes(0)
    const result = await statFile(root,'data.txt')
    expect(result).toMatchObject({ok:true, bytes:bytes.length, binary, revision:createHash('sha256').update(bytes).digest('hex')})
    expect(result.lines).toBe(binary ? undefined : bytes.toString().split('\n').length)
  }
})

it('makes a structured result available to its producing agent on the next step', async () => {
  const root = fixture()
  writeFileSync(join(root, 'large.txt'), 'sample text\n'.repeat(2500))
  const { registered, controller } = mount(root)
  let denied: string[] = []
  const agent = { session: { id: 'reader' }, ctx: { tools: {
    restrict: ({ deny }: { deny: string[] }) => {
      denied = deny
      return () => { denied = [] }
    },
  } } }
  controller.applyToAgent(agent)
  expect(denied).toContain('fast_result')
  const read = await registered.get('fast_read_files')!({files:[{path:'large.txt',limit:2000}]}, {agent})
  expect(read.spilled).toBe(true)
  expect(denied).not.toContain('fast_result')
  expect(denied).toContain('fast_ast_rewrite')
})

it('reports the line before a zero-length diff range', () => {
  expect(buildCompactDiff('a\nc', 'a\nb\nc', 'sample')).toContain('@@ -1,0 +2,1 @@')
  expect(buildCompactDiff('a\nb\nc', 'a\nc', 'sample')).toContain('@@ -2,1 +1,0 @@')
})

it('reports a file changing during metadata calculation', async () => {
  const root = fixture()
  const path = join(root, 'changing.txt')
  writeFileSync(path, 'a'.repeat(256 * 1024))
  const sample = await open(path, 'r')
  const prototype = Object.getPrototypeOf(sample)
  await sample.close()
  const read = prototype.read
  const spy = vi.spyOn(prototype, 'read').mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
    appendFileSync(path, 'new line')
    return read.apply(this, args)
  })
  try {
    expect(await statFile(root, 'changing.txt')).toMatchObject({ok: false, error: 'file-changed'})
  } finally {
    spy.mockRestore()
  }
})
