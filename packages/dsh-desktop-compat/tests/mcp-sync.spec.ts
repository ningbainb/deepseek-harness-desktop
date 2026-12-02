import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesktopMcpSyncTool } from '../src/mcp-sync/tool.ts'
import { McpSync } from '../src/mcp-sync/transaction.ts'

describe('cross-CLI MCP transaction', () => {
  let root: string
  let home: string
  let state: string
  let claude: string
  let codex: string
  let opencode: string
  let sync: McpSync
  const name = 'product-docs'
  const url = 'https://docs.example.com/mcp'
  const sourceConfig = `{"mcpServers":{"${name}":{"type":"http","url":"${url}"}}}\n`

  beforeEach(async () => {
    root = await mkdtemp(join(await realpath(tmpdir()), 'dsh-mcp-fixture-'))
    home = join(root, 'home')
    state = join(root, 'state')
    claude = join(home, '.claude.json')
    codex = join(home, '.codex', 'config.toml')
    opencode = join(home, '.config', 'opencode', 'opencode.json')
    await mkdir(dirname(codex), { recursive: true })
    await mkdir(dirname(opencode), { recursive: true })
    await mkdir(state)
    await writeFile(claude, sourceConfig)
    sync = new McpSync(home, state)
  })

  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('plans then adds selected entries in each format while preserving unrelated text', async () => {
    const originalToml = '# user setting\r\nmodel = "example"\r\n\r\n[mcp_servers.other]\r\ncommand = "other-tool"\r\n'
    const originalJson = '{"mcp":{"servers":{"other":{"type":"local","command":["other-tool"]}}},"theme":"dark"}\n'
    await writeFile(codex, originalToml)
    await writeFile(opencode, originalJson)
    const plan = await sync.prepare('claude-code', name, ['codex', 'opencode'])
    expect(plan.preview).toEqual({ source: 'claude-code', name, url, files: [{ target: 'codex', path: codex }, { target: 'opencode', path: opencode }] })
    expect(await readFile(codex, 'utf8')).toBe(originalToml)
    const { transactionId } = await sync.apply(plan, () => {})
    expect(await readFile(codex, 'utf8')).toBe(originalToml + '\r\n[mcp_servers."product-docs"]\r\nurl = "https://docs.example.com/mcp"\r\n')
    expect(JSON.parse(await readFile(opencode, 'utf8'))).toEqual({
      mcp: { servers: { other: { type: 'local', command: ['other-tool'] }, [name]: { type: 'remote', url } } }, theme: 'dark',
    })
    expect(await readFile(claude, 'utf8')).toBe(sourceConfig)
    const journal = await readFile(join(state, 'cross-cli-mcp', `${transactionId}.json`), 'utf8')
    expect(journal).not.toMatch(/other-tool|example.com|theme|product-docs/u)
    const rollback = await sync.prepareRollback(transactionId)
    await sync.rollback(rollback, () => {})
    expect(await readFile(codex, 'utf8')).toBe(originalToml)
    expect(await readFile(opencode, 'utf8')).toBe(originalJson)
  })

  it('denies authenticated projects and never includes credentials in the error', async () => {
    const synthetic = 'synthetic-credential-value'
    const base = { type: 'http', url }
    for (const entry of [
      { ...base, headers: { Authorization: synthetic } },
      { ...base, url: `${url}?secret=${synthetic}` },
      { ...base, url: `https://user:${synthetic}@docs.example.com/mcp` },
      { ...base, url: `https://docs.example.com/${synthetic}/mcp` },
      { ...base, url: 'https://127.0.0.1/mcp' },
      { type: 'stdio', command: 'other-tool', env: { KEY: synthetic } },
    ]) {
      await writeFile(claude, JSON.stringify({ mcpServers: { [name]: entry } }))
      await expect(sync.prepare('claude-code', name, ['codex'])).rejects.toMatchObject({ code: 'entry-not-portable' })
    }
    expect(await readdir(state)).toEqual([])
  })

  it('rejects a file changed after approval and refuses to replace a same-name entry', async () => {
    await writeFile(codex, '# before approval\n')
    const plan = await sync.prepare('claude-code', name, ['codex'])
    const modified = `[mcp_servers."${name}"]\nurl = "https://other.example.com/mcp"\n`
    await writeFile(codex, modified)
    await expect(sync.apply(plan, () => {})).rejects.toMatchObject({ code: 'config-changed' })
    await expect(sync.prepare('claude-code', name, ['codex'])).rejects.toMatchObject({ code: 'entry-conflict' })
    expect(await readFile(codex, 'utf8')).toBe(modified)
  })

  it('restores an earlier target byte for byte when authority is lost before the next write', async () => {
    const original = '# owned settings\nmodel = "example"\n'
    await writeFile(codex, original)
    await writeFile(opencode, '{}\n')
    const plan = await sync.prepare('claude-code', name, ['codex', 'opencode'])
    await expect(sync.apply(plan, (target) => { if (target === 'opencode') throw new Error('owner changed') }))
      .rejects.toMatchObject({ code: 'apply-failed' })
    expect(await readFile(codex, 'utf8')).toBe(original)
    expect(await readFile(opencode, 'utf8')).toBe('{}\n')
  })

  it('refuses redirecting a target through a directory link', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'config.toml'), '# untouched\n')
    await rmdir(dirname(codex))
    await symlink(outside, dirname(codex), 'junction')
    await expect(sync.prepare('claude-code', name, ['codex'])).rejects.toMatchObject({ code: 'unsafe-path' })
    expect(await readFile(join(outside, 'config.toml'), 'utf8')).toBe('# untouched\n')
  })

  it('reads a named TOML server and preserves an existing legacy JSONC file', async () => {
    const jsonc = opencode + 'c'
    const original = '{\n  // older OpenCode layout\n  "mcp": {\n    "other": {"type":"local","command":["other-tool"]},\n  },\n}\n'
    await writeFile(jsonc, original)
    await writeFile(codex, "model = '''placeholder\n[mcp_servers.product-docs]\n'''\n\n"
      + "[mcp_servers.'product-docs'] # public docs\nurl = 'https://docs.example.com/api/v1/mcp' # endpoint\n")
    const plan = await sync.prepare('codex', name, ['opencode'])
    expect(plan.preview.url).toBe('https://docs.example.com/api/v1/mcp')
    expect(plan.preview.files).toEqual([{ target: 'opencode', path: jsonc }])
    await sync.apply(plan, () => {})
    expect(await readFile(jsonc, 'utf8')).toBe(original.replace('"other-tool"]}', '"other-tool"]},\n"product-docs":{"type":"remote","url":"https://docs.example.com/api/v1/mcp"}'))
    expect((await sync.prepare('opencode', name, ['codex'])).preview.files).toEqual([])
  })

  it('recovers interrupted work across instances and leaves later edits alone', async () => {
    await writeFile(codex, '# original\n')
    await writeFile(opencode, '{}\n')
    const { transactionId } = await sync.apply(await sync.prepare('claude-code', name, ['codex', 'opencode']), () => {})
    const journal = join(state, 'cross-cli-mcp', transactionId + '.json')
    const active = join(dirname(journal), 'active.json')
    await copyFile(journal, active)
    await writeFile(opencode, '{}\n')
    const restarted = new McpSync(home, state)
    expect(await restarted.pendingTransaction()).toBe(transactionId)
    await expect(restarted.rollback(await restarted.prepareRollback(transactionId!), () => {})).resolves.toEqual({ restored: 1 })
    expect(await restarted.pendingTransaction()).toBeUndefined()
    expect(await readFile(codex, 'utf8')).toBe('# original\n')

    const { transactionId: newerId } = await restarted.apply(await restarted.prepare('claude-code', name, ['codex']), () => {})
    const userEdit = await readFile(codex, 'utf8') + '\n# subsequent user edit\n'
    await writeFile(codex, userEdit)
    await expect(restarted.rollback(await restarted.prepareRollback(newerId!), () => {})).rejects.toMatchObject({ code: 'config-changed' })
    expect(await readFile(codex, 'utf8')).toBe(userEdit)
    expect(await restarted.pendingTransaction()).toBeUndefined()
  })

  it('waits for native approval showing the exact endpoint and paths before writing', async () => {
    const session = { id: 'session-a', header: { origin: 'user' } }
    const owner = { principalId: 'owner', source: 'desktop' }
    const approval = { request: vi.fn(async (_input: unknown) => 'allowed-once') }
    const userScope = {
      availabilityState: () => 'ready',
      currentScope: () => owner,
      localPrincipal: () => ({ id: 'owner' }),
      canAccess: () => ({ allowed: true }),
      visibleSessions: () => [{ sessionId: session.id, createdByPrincipalId: owner.principalId }],
    }
    const ctx = { sessions: { get: () => session }, get: (service: string) => ({ approval, userScope })[service] } as unknown as Context
    const exec = { callId: 'test', agent: { session }, signal: new AbortController().signal } as unknown as ToolRunContext
    const tool = createDesktopMcpSyncTool(ctx, sync)
    const input = { source: 'claude-code', name, targets: ['codex'] }
    await expect(tool.execute({ ...input, action: 'preview' }, exec)).resolves.toEqual({ status: 'preview', source: 'claude-code', targets: ['codex'] })
    expect(approval.request).not.toHaveBeenCalled()
    approval.request.mockResolvedValueOnce('denied')
    await expect(tool.execute({ ...input, action: 'apply' }, exec)).rejects.toThrow('not approved')
    await expect(readFile(codex)).rejects.toHaveProperty('code', 'ENOENT')
    const reason = (approval.request.mock.calls[0]?.[0] as { reason: string }).reason
    expect(reason).toContain('Claude Code   product-docs\nhttps://docs.example.com/mcp\nCodex   ' + codex)
    await expect(tool.execute({ ...input, action: 'apply' }, exec)).resolves.toMatchObject({ status: 'applied', changed: 1 })
    owner.source = 'phone'
    await expect(tool.execute({ ...input, action: 'preview' }, exec)).rejects.toThrow('local owner')
  })
})
