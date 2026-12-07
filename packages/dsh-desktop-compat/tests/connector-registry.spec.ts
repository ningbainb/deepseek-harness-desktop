import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyInstallError,
  ensureManagedNodeShim,
  resolveBundledPnpmCli,
  resolveDirectCommand,
  withManagedBinPath,
} from '../src/connectors/connector-registry-service.ts'
import {
  ConnectorRegistryService,
  ConnectorSecretVault,
  connectorToolApprovalDecision,
  registerConnectorRoutes,
  registerWorkOfficePreset,
  WORK_OFFICE_PRESET_ID,
} from '../src/index.ts'

describe('ConnectorRegistryService and Work Mode integration', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('supplies a complete discovery result to the official skill registry when no connector is connected', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-skill-catalog-'))
    dirs.push(dir)
    const ctx = new Context()
    type Register = Context['skills']['registerProvider']
    let provider: ReturnType<Parameters<Register>[0]> | undefined
    const unregister = vi.fn()
    const registerProvider: Register = factory => {
      provider = factory({ signal: new AbortController().signal, invalidate: vi.fn() })
      return unregister
    }
    const detach = ctx.provide('skills', { registerProvider } as Context['skills'])
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    try {
      await service.init()
      expect(provider?.name).toBe('desktop-connectors')
      expect(await provider!.list({})).toEqual({ candidates: [], complete: true })
    } finally { service.dispose(); detach() }
  })

  it('preserves edits to different connectors across two live registries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-shared-config-'))
    dirs.push(dir)
    const first = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const second = new ConnectorRegistryService(new Context(), { dshHome: dir })
    await Promise.all([first.init(), second.init()])
    await first.configure('tencent-docs', { accountLabel: '腾讯团队', consentAccepted: true })
    await second.configure('yuque', { accountLabel: '语雀团队' })
    const reopened = new ConnectorRegistryService(new Context(), { dshHome: dir })
    for (const service of [first, second, reopened]) {
      const { items } = await service.snapshot()
      expect(items.find(item => item.entry.id === 'tencent-docs')?.config.profiles.default.accountLabel).toBe('腾讯团队')
      expect(items.find(item => item.entry.id === 'yuque')?.config.profiles.default.accountLabel).toBe('语雀团队')
    }
  })

  it('merges profile edits and keeps each secret with its requested profile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-shared-profiles-'))
    dirs.push(dir)
    const first = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const second = new ConnectorRegistryService(new Context(), { dshHome: dir })
    await Promise.all([first.init(), second.init()])
    await Promise.all([
      first.configure('tencent-docs', { activeProfileId: 'a', accountLabel: '甲组', secretFields: { token: 'fixture-value-a' } }),
      second.configure('tencent-docs', { activeProfileId: 'b', accountLabel: '乙组', secretFields: { token: 'fixture-value-b' } }),
    ])
    const { items } = await first.snapshot()
    const config = items.find(item => item.entry.id === 'tencent-docs')?.config
    expect(config?.profiles.a?.accountLabel).toBe('甲组')
    expect(config?.profiles.b?.accountLabel).toBe('乙组')
    const vault = new ConnectorSecretVault(dir)
    expect(await vault.getSecret('tencent-docs', 'a', 'token')).toBe('fixture-value-a')
    expect(await vault.getSecret('tencent-docs', 'b', 'token')).toBe('fixture-value-b')
  })

  it('confirms saved connector settings when both lock cleanups fail after publication', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-committed-locks-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const locks = ['secrets.enc.json.lock', 'config.json.lock'].map(file => join(dir, 'connectors', file))
    const failed: string[] = []
    const remove = fs.rm
    const cleanup = vi.spyOn(fs, 'rm').mockImplementation(async (path, options) => {
      await remove(path, options)
      if (typeof path === 'string' && locks.includes(path)) {
        failed.push(path)
        throw Object.assign(new Error('fixture lock cleanup failure'), { code: 'EACCES' })
      }
    })
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    syncBuiltinESMExports()
    try {
      const { items } = await service.configure('tencent-docs', {
        accountLabel: '本地夹具', secretFields: { token: 'synthetic-lock-fixture' },
      })
      const entry = items.find(item => item.entry.id === 'tencent-docs')
      expect(entry?.config.profiles.default.accountLabel).toBe('本地夹具')
      expect(JSON.stringify(entry)).not.toContain('synthetic-lock-fixture')
      expect(failed).toEqual([locks[0], locks[0], locks[1]])
      expect(warning).toHaveBeenCalledTimes(3)
    } finally {
      warning.mockRestore()
      cleanup.mockRestore()
      syncBuiltinESMExports()
    }
    expect(await new ConnectorSecretVault(dir).getSecret('tencent-docs', 'default', 'token')).toBe('synthetic-lock-fixture')
    expect(JSON.parse(await readFile(join(dir, 'connectors', 'config.json'), 'utf8'))
      .connectors['tencent-docs'].profiles.default.accountLabel).toBe('本地夹具')
  })

  it('keeps the previous credentials active when publishing their matching config fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-config-write-failure-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const vault = new ConnectorSecretVault(dir)
    await service.configure('tencent-docs', { accountLabel: '原配置', secretFields: { token: 'previous-credential-fixture' } })
    const path = join(dir, 'connectors', 'config.json')
    const before = await readFile(path)
    const rename = fs.rename
    const fault = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (destination === path) throw Object.assign(new Error('fixture configuration publication failed'), { code: 'EIO' })
      return rename(source, destination)
    })
    syncBuiltinESMExports()
    try {
      await expect(service.configure('tencent-docs', {
        accountLabel: '新配置', secretFields: { token: 'candidate-credential-fixture' },
      })).rejects.toThrow('fixture configuration publication failed')
    } finally {
      fault.mockRestore()
      syncBuiltinESMExports()
    }
    expect(await readFile(path)).toEqual(before)
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('previous-credential-fixture')
    await service.configure('tencent-docs', { accountLabel: '重试配置', secretFields: { token: 'retry-credential-fixture' } })
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('retry-credential-fixture')
  })

  it('reads committed staged credentials after a cleanup failure and preserves them through later saves', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-staged-finalize-failure-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const vaultPath = join(dir, 'connectors', 'secrets.enc.json')
    await service.configure('tencent-docs', { secretFields: { token: 'old-credential-fixture' } })
    const rename = fs.rename
    let vaultWrites = 0
    const fault = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (destination === vaultPath && ++vaultWrites === 2) {
        throw Object.assign(new Error('fixture credential compaction failed'), { code: 'EIO' })
      }
      return rename(source, destination)
    })
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    syncBuiltinESMExports()
    try {
      const snapshot = await service.configure('tencent-docs', {
        accountLabel: '已提交', secretFields: { token: 'committed-staged-fixture' },
      })
      expect(snapshot.items.find(item => item.entry.id === 'tencent-docs')?.hasSecrets?.token).toBe(true)
      expect(warning).toHaveBeenCalledWith(expect.any(String), { code: 'DSH_CONNECTOR_CREDENTIALS_STAGED' })
    } finally {
      fault.mockRestore()
      warning.mockRestore()
      syncBuiltinESMExports()
    }
    const disk = await readFile(vaultPath, 'utf8')
    expect(disk).not.toMatch(/old-credential-fixture|committed-staged-fixture/u)
    expect(JSON.parse(disk).staged.entries).toHaveProperty('tencent-docs/default/token')

    const reopened = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const vault = new ConnectorSecretVault(dir)
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('committed-staged-fixture')

    const configPath = join(dir, 'connectors', 'config.json')
    const configuration = await readFile(configPath)
    await rm(configPath)
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBeUndefined()
    await expect(vault.setSecret('yuque', 'default', 'token', 'unsafe-retry-fixture')).rejects.toThrow(/configuration .* missing/u)
    await expect(reopened.configure('tencent-docs', { secretFields: { token: 'unsafe-retry-fixture' } })).rejects.toThrow(/configuration .* missing/u)
    await expect(reopened.configure('yuque', { accountLabel: '无凭据的修改' })).rejects.toThrow(/configuration .* missing/u)
    await expect(readFile(configPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(vaultPath, 'utf8')).toBe(disk)
    await writeFile(configPath, configuration)

    const damaged = JSON.stringify({ ...JSON.parse(disk), staged: { revision: 1 } })
    await writeFile(vaultPath, damaged)
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBeUndefined()
    await expect(vault.setSecret('yuque', 'default', 'token', 'unsafe-retry-fixture')).rejects.toThrow(/invalid/u)
    expect(await readFile(vaultPath, 'utf8')).toBe(damaged)
    await writeFile(vaultPath, disk)

    await reopened.configure('tencent-docs', { accountLabel: '只保存标签' })
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('committed-staged-fixture')
    await vault.setSecret('yuque', 'default', 'token', 'independent-credential-fixture')
    expect(JSON.parse(await readFile(vaultPath, 'utf8')).staged).toBeUndefined()
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('committed-staged-fixture')
    expect(await vault.getSecret('yuque', 'default', 'token')).toBe('independent-credential-fixture')
  })

  it('retries an interrupted first credential save with the default config still active', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-first-credential-retry-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const path = join(dir, 'connectors', 'config.json')
    const vault = new ConnectorSecretVault(dir)
    const rename = fs.rename
    let configWrites = 0
    const fault = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (destination === path && ++configWrites === 2) {
        throw Object.assign(new Error('fixture initial configuration publication failed'), { code: 'EIO' })
      }
      return rename(source, destination)
    })
    syncBuiltinESMExports()
    try {
      await expect(service.configure('tencent-docs', { secretFields: { token: 'interrupted-first-fixture' } }))
        .rejects.toThrow('fixture initial configuration publication failed')
    } finally {
      fault.mockRestore()
      syncBuiltinESMExports()
    }
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, connectors: {} })
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBeUndefined()
    await service.configure('tencent-docs', { secretFields: { token: 'successful-first-fixture' } })
    expect(await vault.getSecret('tencent-docs', 'default', 'token')).toBe('successful-first-fixture')
  })

  it.each([
    { change: 'disconnect', enabled: false, status: 'disabled' },
    { change: 'rotate credential', enabled: true, status: 'installed_unauthenticated' },
  ])('does not accept an obsolete health check after another registry invokes $change', async ({ change, enabled, status }) => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-stale-probe-'))
    dirs.push(dir)
    const ctx = new Context()
    const probeStarted = Promise.withResolvers<void>()
    const releaseProbe = Promise.withResolvers<{ ok: boolean }>()
    const dispose = vi.fn()
    const mcpManager = {
      register: vi.fn(() => dispose),
      probe: vi.fn(async () => { probeStarted.resolve(); return releaseProbe.promise }),
    }
    ctx.provide('mcpManager' as never, mcpManager as never)
    ;(ctx as unknown as { mcpManager: unknown }).mcpManager = mcpManager
    const first = new ConnectorRegistryService(ctx, { dshHome: dir })
    const second = new ConnectorRegistryService(new Context(), { dshHome: dir })
    await first.configure('tencent-docs', { enabled: true, secretFields: { token: 'fixture-probe-token' } })
    const verifying = first.verifyConnection('tencent-docs')
    try {
      await Promise.race([probeStarted.promise, verifying.then(() => { throw new Error('Verification did not reach MCP probe') })])
      if (change === 'disconnect') await second.disconnect('tencent-docs')
      else await second.configure('tencent-docs', { secretFields: { token: 'rotated-fixture-probe-token' } })
      releaseProbe.resolve({ ok: true })
      expect((await verifying).status).toBe(status)
      const item = (await first.snapshot()).items.find(row => row.entry.id === 'tencent-docs')
      expect(item?.config.enabled).toBe(enabled)
      expect(item?.status).toBe(status)
      expect(mcpManager.register).toHaveBeenCalledTimes(1)
      expect(dispose).toHaveBeenCalledTimes(1)
    } finally {
      releaseProbe.resolve({ ok: true })
      await Promise.allSettled([verifying])
    }
  })

  it('disposes the current MCP registration when switching to a CLI driver', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-switch-driver-'))
    dirs.push(dir)
    const ctx = new Context()
    const dispose = vi.fn()
    const mcpManager = { register: vi.fn(() => dispose) }
    ctx.provide('mcpManager' as never, mcpManager as never)
    ;(ctx as unknown as { mcpManager: unknown }).mcpManager = mcpManager
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.configure('feishu', { enabled: true, selectedDriverId: 'feishu-openapi-mcp' })
    await service.verifyConnection('feishu', { simulateOutcome: 'ok' })
    expect(mcpManager.register).toHaveBeenCalledOnce()
    await service.configure('feishu', { selectedDriverId: 'feishu-cli' })
    expect(dispose).toHaveBeenCalledOnce()
    expect(mcpManager.register).toHaveBeenCalledOnce()
  })

  it('keeps the newer MCP registration when an older concurrent probe finishes first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-overlap-probes-'))
    dirs.push(dir)
    const ctx = new Context()
    const probes = [Promise.withResolvers<{ ok: boolean }>(), Promise.withResolvers<{ ok: boolean }>()]
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const disposed = [vi.fn(), vi.fn()]
    let registrations = 0
    let probing = 0
    const mcpManager = {
      register: vi.fn(() => disposed[registrations++]),
      probe: vi.fn(async () => {
        const index = probing++
        entered[index].resolve()
        return probes[index].promise
      }),
    }
    ctx.provide('mcpManager' as never, mcpManager as never)
    ;(ctx as unknown as { mcpManager: unknown }).mcpManager = mcpManager
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.configure('tencent-docs', { enabled: true, secretFields: { token: 'fixture-overlap-probes' } })
    const pending = [service.verifyConnection('tencent-docs')]
    try {
      await Promise.race([entered[0].promise, pending[0].then(() => { throw new Error('First probe was not reached') })])
      pending.push(service.verifyConnection('tencent-docs'))
      await Promise.race([entered[1].promise, pending[1].then(() => { throw new Error('Second probe was not reached') })])
      probes[0].resolve({ ok: true })
      expect((await pending[0]).status).toBe('installed_unauthenticated')
      probes[1].resolve({ ok: true })
      expect((await pending[1]).status).toBe('connected')
      expect(disposed[0]).toHaveBeenCalledOnce()
      expect(disposed[1]).not.toHaveBeenCalled()
    } finally {
      for (const probe of probes) probe.resolve({ ok: true })
      await Promise.allSettled(pending)
    }
  })

  it('keeps a disabled connector disabled when its health probe throws', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-probe-failure-'))
    dirs.push(dir)
    const ctx = new Context()
    const dispose = vi.fn()
    const mcpManager = { register: vi.fn(() => dispose), probe: vi.fn(async () => { throw new Error('fixture probe failed') }) }
    ctx.provide('mcpManager' as never, mcpManager as never)
    ;(ctx as unknown as { mcpManager: unknown }).mcpManager = mcpManager
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.configure('tencent-docs', { enabled: false, secretFields: { token: 'fixture-probe-failure' } })
    await expect(service.verifyConnection('tencent-docs')).rejects.toThrow('fixture probe failed')
    expect(dispose).toHaveBeenCalledOnce()
    const reopened = new ConnectorRegistryService(new Context(), { dshHome: dir })
    const item = (await reopened.snapshot()).items.find(row => row.entry.id === 'tencent-docs')
    expect(item?.config.enabled).toBe(false)
  })

  it('keeps the last committed settings readable and refuses to replace a malformed file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-damaged-config-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    await service.configure('yuque', { accountLabel: '已保存' })
    const path = join(dir, 'connectors', 'config.json')
    const malformed = '{"fixture":"unfinished"'
    await writeFile(path, malformed)
    await expect(service.configure('yuque', { accountLabel: '编辑中' })).rejects.toThrow(/^Connector configuration is invalid$/u)
    expect(await readFile(path, 'utf8')).toBe(malformed)
    const item = (await service.snapshot()).items.find(row => row.entry.id === 'yuque')
    expect(item?.config.profiles.default?.accountLabel).toBe('已保存')
  })

  it('registers on-demand MCP, dynamic skills, compact index, and cleans up immediately on disconnect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-reg-'))
    dirs.push(dir)
    const ctx = new Context()

    const mcpRegistrations = new Map<string, { entry: Record<string, unknown>; disposed: boolean }>()
    const mcpManager = {
      register: vi.fn((name: string, entry: Record<string, unknown>) => {
        const rec = { entry, disposed: false }
        mcpRegistrations.set(name, rec)
        return () => { rec.disposed = true }
      }),
      probe: vi.fn(async () => ({ ok: true })),
    }
    type SkillProviderFactory = Parameters<Context['skills']['registerProvider']>[0]
    let skillProvider: ReturnType<SkillProviderFactory> | undefined
    const skillInvalidates = vi.fn()
    const skills = {
      registerProvider: vi.fn((factory: SkillProviderFactory) => {
        skillProvider = factory({ signal: new AbortController().signal, invalidate: skillInvalidates })
        return () => {}
      }),
    }
    let promptRenderFn: ((assembly: unknown) => string) | undefined
    const systemPrompt = {
      section: vi.fn((opts: { name: string; text: (assembly: unknown) => string }) => {
        promptRenderFn = opts.text
        return () => {}
      }),
    }
    ctx.provide('mcpManager' as never, mcpManager as never)
    ctx.provide('skills' as never, skills as never)
    ctx.provide('systemPrompt' as never, systemPrompt as never)
    ;(ctx as unknown as { mcpManager: unknown; skills: unknown; systemPrompt: unknown }).mcpManager = mcpManager
    ;(ctx as unknown as { skills: unknown }).skills = skills
    ;(ctx as unknown as { systemPrompt: unknown }).systemPrompt = systemPrompt

    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.init()

    expect(promptRenderFn?.({})).toBe('')
    expect(await skillProvider!.list({})).toEqual({ candidates: [], complete: true })

    // Verify missing required secret stops with friendly unauthenticated guidance
    await service.configure('tencent-docs', { enabled: true, consentAccepted: true })
    const missingTok = await service.verifyConnection('tencent-docs')
    expect(missingTok.status).toBe('installed_unauthenticated')
    expect(missingTok.friendlyCause?.zh).toContain('MCP 访问令牌')

    // Save encrypted token and verify Tencent Docs remote MCP -> resolves template header & never leaks plaintext
    const snapWithTok = await service.configure('tencent-docs', {
      enabled: true,
      consentAccepted: true,
      secretFields: { token: 'td-secret-token-xyz' },
    })
    expect(snapWithTok.items.find(i => i.entry.id === 'tencent-docs')?.hasSecrets?.token).toBe(true)
    const res = await service.verifyConnection('tencent-docs')
    expect(res.status).toBe('connected')
    expect(mcpManager.register).toHaveBeenCalledWith('connector_tencent-docs', expect.objectContaining({
      transport: 'streamable-http',
      toolLoading: 'on-demand',
      headers: { Authorization: 'Bearer td-secret-token-xyz' },
    }))
    expect(mcpRegistrations.get('connector_tencent-docs')?.disposed).toBe(false)
    const discovered = await skillProvider!.list({})
    if (!('candidates' in discovered)) throw new Error('missing connector catalog')
    const connector = discovered.candidates.find(item => item.name === 'connector-tencent-docs')
    expect(connector).toBeDefined()
    expect(await skillProvider!.get(connector!, {})).toMatchObject({ name: 'connector-tencent-docs', content: expect.stringContaining('Driver:') })
    expect(promptRenderFn?.({})).toContain('tencent-docs')

    // Config persists without storing secrets, and vault stores ciphertext only
    const rawConfig = await readFile(join(dir, 'connectors', 'config.json'), 'utf8')
    expect(rawConfig).not.toContain('${credential:')
    expect(rawConfig).not.toContain('td-secret-token-xyz')
    const rawVault = await readFile(join(dir, 'connectors', 'secrets.enc.json'), 'utf8')
    expect(rawVault).not.toContain('td-secret-token-xyz')

    // Disconnecting immediately unmounts MCP, removes skill, and clears prompt index
    await service.disconnect('tencent-docs')
    expect(mcpRegistrations.get('connector_tencent-docs')?.disposed).toBe(true)
    expect(await skillProvider!.list({})).toEqual({ candidates: [], complete: true })
    expect(await skillProvider!.get(connector!, {})).toBeUndefined()
    expect(promptRenderFn?.({})).toBe('')
  })

  it('classifies troubleshooting errors and L0-L3 risk approval levels accurately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-risk-'))
    dirs.push(dir)
    const ctx = new Context()
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.init()

    const authErr = await service.verifyConnection('feishu', { simulateOutcome: '401 Unauthorized: token expired' })
    expect(authErr.status).toBe('auth_expired')
    expect(authErr.friendlyCause?.zh).toBeTruthy()
    expect(authErr.friendlyFix?.zh).toBeTruthy()

    const adminErr = await service.verifyConnection('dingtalk', { simulateOutcome: 'scope denied by admin' })
    expect(adminErr.status).toBe('awaiting_admin_approval')

    expect(connectorToolApprovalDecision('mcp__connector_feishu__docs.read', name => service.matchToolRisk(name))).toBeUndefined()
    expect(connectorToolApprovalDecision('mcp__connector_feishu__docs.create', name => service.matchToolRisk(name))).toMatchObject({ kind: 'ask' })
    expect(connectorToolApprovalDecision('mcp__connector_feishu__docs.delete', name => service.matchToolRisk(name))).toMatchObject({ kind: 'ask' })
    expect(connectorToolApprovalDecision('mcp__connector_feishu__im.send', name => service.matchToolRisk(name))?.reason).toContain('高风险')
  })

  it('binds conversational authorization to the saved ciphertext without enabling the connector profile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conversation-conn-'))
    dirs.push(dir)
    const service = new ConnectorRegistryService(new Context(), { dshHome: dir })
    await service.init()
    expect(await service.conversationConnector()).toEqual({ state: 'setup-required' })
    await service.configure('tencent-docs', { enabled: false, consentAccepted: true, secretFields: { token: 'fixture-first' } })
    const ready = await service.conversationConnector()
    expect(ready.state).toBe('available')
    if (ready.state !== 'available') throw new Error('Fixture connector is unavailable')
    expect(ready.revision).not.toContain('fixture-first')
    const filename = join(dir, 'connectors', 'config.json')
    const original = await readFile(filename, 'utf8')
    expect(await service.conversationConnectorAuthorization(ready.revision)).toBe('Bearer fixture-first')
    expect(await readFile(filename, 'utf8')).toBe(original)
    await service.configure('tencent-docs', { secretFields: { token: 'fixture-second' } })
    expect(await service.conversationConnectorAuthorization(ready.revision)).toBeUndefined()
    const rotated = await service.conversationConnector()
    if (rotated.state !== 'available') throw new Error('Fixture connector is unavailable')
    await service.disconnect('tencent-docs')
    expect(await service.conversationConnectorAuthorization(rotated.revision)).toBeUndefined()
  })

  it('registers work-office preset and enforces owner-only CSRF-fenced HTTP routes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-routes-'))
    dirs.push(dir)
    const ctx = new Context()

    const presetRegister = vi.fn(async () => async () => {})
    ctx.provide('agentPresets' as never, { register: presetRegister } as never)
    ;(ctx as unknown as { agentPresets: unknown }).agentPresets = { register: presetRegister }
    registerWorkOfficePreset(ctx)
    await vi.waitFor(() => expect(presetRegister).toHaveBeenCalledWith(expect.objectContaining({
      id: WORK_OFFICE_PRESET_ID,
      name: '工作模式',
      plugins: expect.arrayContaining([
        expect.objectContaining({ id: 'doc-ingest', name: '@ningbainb/dsh-doc-ingest', config: { tools: true } }),
      ]),
    })))

    let registeredRoute: { path: string; handler: Function } | undefined
    const webServer = {
      register: (route: { path: string; handler: Function }) => {
        registeredRoute = route
        return () => {}
      },
    }
    ctx.provide('webServer' as never, webServer as never)
    ;(ctx as unknown as { webServer: unknown }).webServer = webServer
    const service = new ConnectorRegistryService(ctx, { dshHome: dir })
    await service.init()
    registerConnectorRoutes(ctx, service)
    expect(registeredRoute?.path).toBe('/api/dsh-connectors')

    const invoke = async (method: string, path: string, headers: Record<string, string>, principalKind = 'owner', body?: unknown) => {
      const req = Object.assign(new PassThrough(), {
        method,
        url: path,
        headers,
        socket: { remoteAddress: '127.0.0.1' },
      })
      let status = 0
      let payload = ''
      const res = {
        writeHead: (code: number) => { status = code; return res },
        end: (chunk?: string) => { if (chunk) payload += chunk },
      }
      const p = registeredRoute!.handler(req, res, { principal: { kind: principalKind } })
      req.end(body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined)
      await p
      return { status, body: payload ? JSON.parse(payload) : undefined }
    }

    expect((await invoke('GET', '/api/dsh-connectors/state', {})).status).toBe(403)
    expect((await invoke('GET', '/api/dsh-connectors/state', { 'x-dsh-connectors': '1' }, 'guest')).status).toBe(403)
    const okState = await invoke('GET', '/api/dsh-connectors/state', { 'x-dsh-connectors': '1' }, 'owner')
    expect(okState.status).toBe(200)
    expect(okState.body.items.length).toBeGreaterThanOrEqual(8)

    // Remote web-token login route returns official auth URL cleanly
    const loginRes = await invoke('POST', '/api/dsh-connectors/login', { 'x-dsh-connectors': '1' }, 'owner', { connectorId: 'tencent-docs' })
    expect(loginRes.status).toBe(200)
    expect(loginRes.body.login.kind).toBe('web-token')
    expect(loginRes.body.login.authUrl).toBe('https://docs.qq.com/open/auth/mcp.html')
  })

  it('supports one-click managed install, skill materialization, and browser CLI login polling', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-conn-install-'))
    dirs.push(dir)
    const ctx = new Context()

    const mockChild = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => true),
    })

    const probeCli = vi.fn(async () => ({ ok: true, stdout: 'lark-cli 1.4.2\n', stderr: '' }))
    const service = new ConnectorRegistryService(ctx, {
      dshHome: dir,
      platform: 'linux',
      probeCli,
      installRunner: async (spec) => {
        const binDir = join(spec.managedDir, 'node_modules', '.bin')
        await mkdir(binDir, { recursive: true })
        const binPath = join(binDir, 'lark-cli')
        await writeFile(binPath, '#!/bin/sh\necho lark-cli 1.4.2\n', { mode: 0o755 })
        return { ok: true, binaryPath: binPath, sourceUsed: 'mock-npm' }
      },
      loginLauncher: () => mockChild,
    })
    await service.init()

    // 1. Remote MCP install skips cleanly
    const remoteRes = await service.installConnector('tencent-docs')
    expect(remoteRes.ok).toBe(true)
    expect(remoteRes.skipped).toBe(true)

    // 2. Skill install creates SKILL.md under DSH_HOME/skills
    const skillRes = await service.installConnector('kdocs')
    expect(skillRes.ok).toBe(true)
    const skillMd = await readFile(join(dir, 'skills', 'kdocs-skill', 'SKILL.md'), 'utf8')
    expect(skillMd).toContain('金山文档')

    // 3. One-click managed npm install creates executable & detects it
    const cliRes = await service.installConnector('feishu')
    expect(cliRes.ok).toBe(true)
    expect(cliRes.installed).toBe(true)
    expect(cliRes.version).toBe('lark-cli 1.4.2')

    // 4. Browser CLI login extracts authUrl + deviceCode and auto-connects when process exits 0
    const loginPromise = service.startLogin('feishu')
    await vi.waitFor(() => expect(mockChild.stdout.listenerCount('data')).toBeGreaterThan(0))
    mockChild.stdout.emit('data', Buffer.from('Open https://accounts.feishu.cn/device?code=ABCD-1234 and confirm code ABCD-1234\n'))
    const loginSession = await loginPromise
    expect(loginSession.kind).toBe('cli-browser')
    expect(loginSession.state).toBe('pending')
    expect(loginSession.authUrl).toBe('https://accounts.feishu.cn/device?code=ABCD-1234')
    expect(loginSession.deviceCode).toBe('ABCD-1234')

    mockChild.emit('close', 0)
    await vi.waitFor(async () => {
      const status = await service.getLoginStatus('feishu')
      expect(status.state).toBe('succeeded')
    })
    const snap = await service.snapshot()
    expect(snap.items.find(i => i.entry.id === 'feishu')?.status).toBe('connected')

    // 5. Vault standalone encryption roundtrip check
    const vault = new ConnectorSecretVault(dir)
    await vault.setSecret('yuque', 'default', 'token', 'yq-abc')
    expect(await vault.getSecret('yuque', 'default', 'token')).toBe('yq-abc')
  })

  it('creates a managed Node shim and differentiates local runtime errors from network errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-shim-'))
    dirs.push(dir)

    const winBin = await ensureManagedNodeShim(dir, 'win32', 'C:\\Program Files\\DeepSeek\\DeepSeek Harness Desktop.exe', true)
    const cmdContent = await readFile(join(winBin, 'node.cmd'), 'utf8')
    expect(cmdContent).toContain('ELECTRON_RUN_AS_NODE=1')
    expect(cmdContent).toContain('"C:\\Program Files\\DeepSeek\\DeepSeek Harness Desktop.exe" %*')

    const unicodeBin = await ensureManagedNodeShim(dir, 'win32', 'C:\\测试路径\\app.exe', true)
    const psContent = await readFile(join(unicodeBin, 'dsh-node-unicode.ps1'), 'utf8')
    expect(psContent).toContain('ELECTRON_RUN_AS_NODE')

    const envWithBin = withManagedBinPath({ Path: 'C:\\Windows\\System32' }, winBin, 'win32')
    expect(envWithBin.Path?.startsWith(winBin)).toBe(true)

    expect(classifyInstallError('spawn npm.cmd ENOENT').zh).toContain('包管理器或 Node 运行时不可用')
    expect(classifyInstallError('[npmmirror] \'npm.cmd\' exited with code 1').zh).toContain('包管理器或 Node 运行时不可用')
    expect(classifyInstallError('ERR_PNPM_FETCH_404 Not Found').zh).toContain('包仓库暂未找到')
    expect(classifyInstallError('ETIMEDOUT fetching registry.npmmirror.com').zh).toContain('无法连接包仓库')
    expect(classifyInstallError('permission error EACCES').zh).toContain('查看原始日志')

    const bundledPnpm = resolveBundledPnpmCli()
    expect(bundledPnpm).toBeTruthy()

    // Test unwrapping pnpm .cmd shim to node direct invocation (prevents Windows black flash)
    const binDir = join(dir, 'shim-pkg', 'node_modules', '.bin')
    const targetDir = join(dir, 'shim-pkg', 'node_modules', 'demo-cli')
    await mkdir(binDir, { recursive: true })
    await mkdir(targetDir, { recursive: true })
    await writeFile(join(targetDir, 'cli.js'), 'console.log("ok")\n', 'utf8')
    const cmdPath = join(binDir, 'demo.cmd')
    await writeFile(cmdPath, '@echo off\r\n"%dp0%\\..\\demo-cli\\cli.js" %*\r\n', 'utf8')
    const direct = await resolveDirectCommand(cmdPath, ['--version'], {}, 'win32')
    expect(direct.shell).toBe(false)
    expect(direct.args[0]).toContain('cli.js')
  })

  it('automatically switches fresh unconfigured Feishu CLI to config init --new and extracts user_code URL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-init-'))
    dirs.push(dir)
    const larkExe = join(dir, 'connectors', 'packages', 'feishu', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe')
    await mkdir(join(dir, 'connectors', 'packages', 'feishu', 'node_modules', '@larksuite', 'cli', 'bin'), { recursive: true })
    await writeFile(larkExe, 'mock', 'utf8')

    const launchedArgs: string[][] = []
    class MockChild extends EventEmitter {
      stdout = new PassThrough()
      stderr = new PassThrough()
      kill = vi.fn()
    }
    const ctx = new Context()
    const svc = new ConnectorRegistryService(ctx, {
      dshHome: dir,
      platform: 'win32',
      probeCli: async (_cmd, args) => {
        if (args[0] === 'config' && args[1] === 'show') {
          return { ok: false, stdout: '', stderr: '{"ok":false,"error":{"subtype":"not_configured"}}' }
        }
        return { ok: true, stdout: 'lark-cli version 1.0.100', stderr: '' }
      },
      loginLauncher: (_cmd, args) => {
        launchedArgs.push(args)
        const child = new MockChild()
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from('\u001b[32m打开以下链接配置应用:\n  https://open.feishu.cn/page/cli?user_code=Z36U-96N7&from=cli\u001b[0m\n'))
        }, 15)
        return child
      },
    })
    await svc.init()
    const session = await svc.startLogin('feishu')
    expect(launchedArgs[0]).toEqual(['config', 'init', '--new'])
    expect(session.state).toBe('pending')
    expect(session.authUrl).toBe('https://open.feishu.cn/page/cli?user_code=Z36U-96N7&from=cli')
    expect(session.deviceCode).toBe('Z36U-96N7')
  })
})
