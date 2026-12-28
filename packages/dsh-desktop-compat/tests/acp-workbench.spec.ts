import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { AcpAgentManager } from '../src/acp/acp-agent-manager.ts'
import { AcpStartupProbes } from '../src/acp/acp-startup-probes.ts'
import { AcpStateStore } from '../src/acp/acp-state-store.ts'
import { AcpTranscriptStore, scopedAcpSessionKey } from '../src/acp/acp-transcript.ts'
import { BUILTIN_ACP_PRESETS, resolveAcpLaunch } from '../src/acp/builtin-presets.ts'

const mockServer = fileURLToPath(new URL('./fixtures/mock-acp-server.mjs', import.meta.url))

it('preserves concurrent transcript entries from two stores sharing a profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-transcript-overlap-'))
  try {
    const stores = [new AcpTranscriptStore(home), new AcpTranscriptStore(home)]
    const turns = Array.from({ length: 8 }, (_, index) => ['Question ' + index, 'Answer ' + index])
    await Promise.all(turns.map(([user, answer], index) => stores[index % 2].append('owner', 'chat', user, answer)))
    const rows = await stores[0].read('owner', 'chat')
    expect(rows.map(row => row.text)).toEqual(turns.flat())
    expect(await stores[1].read('other-owner', 'chat')).toEqual([])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('merges custom profile edits and sees removals across two live ACP managers', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-custom-overlap-'))
  const first = new AcpAgentManager(new Context(), { dshHome: home })
  const second = new AcpAgentManager(new Context(), { dshHome: home })
  const definition = (id: string) => ({ id, name: id, command: process.execPath, args: [mockServer], authMode: 'custom' as const })
  try {
    await Promise.all([first.listAgents(), second.listAgents()])
    await Promise.all([first.upsertCustomAgent(definition('first')), second.upsertCustomAgent(definition('second'))])
    expect((await first.listAgents()).filter(row => row.custom).map(row => row.id)).toEqual(['first', 'second'])
    expect(await second.removeCustomAgent('first')).toBe(true)
    await expect(first.getAgent('first')).rejects.toMatchObject({ code: 'UNKNOWN_AGENT' })
    expect((await first.getAgent('second')).command).toBe(process.execPath)
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
    await rm(home, { recursive: true, force: true })
  }
})

it('preserves both resume records when preloaded managers start different chats', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-resume-overlap-'))
  const first = new AcpAgentManager(new Context(), { dshHome: home })
  const second = new AcpAgentManager(new Context(), { dshHome: home })
  try {
    const workspaces = [join(home, 'first-workspace'), join(home, 'second-workspace')]
    await Promise.all(workspaces.map(path => mkdir(path)))
    await first.upsertCustomAgent({ id: 'fixture', name: 'Fixture', command: process.execPath, args: [mockServer], authMode: 'custom' })
    await second.listAgents()
    const args = { agentId: 'fixture', invocationSource: 'human-interactive' } as const
    await first.startSession({ ...args, dshSessionId: 'first', cwd: workspaces[0] })
    const last = await second.startSession({ ...args, dshSessionId: 'second', cwd: workspaces[1] })
    const state = JSON.parse(await readFile(join(home, 'acp', 'sessions.json'), 'utf8'))
    expect(Object.keys(state.sessions)).toEqual([
      scopedAcpSessionKey('desktop-profile', 'first'), scopedAcpSessionKey('desktop-profile', 'second'),
    ])
    const resumed = await first.startSession({ ...args, dshSessionId: 'second', cwd: workspaces[1], resume: true })
    expect(resumed.acpSessionId).toBe(last.acpSessionId)
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps legacy resume aliases after a profile rewrite without redirecting new built-in sessions', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-legacy-profiles-'))
  const directory = join(home, 'acp')
  const manager = new AcpAgentManager(new Context(), { dshHome: home })
  try {
    await mkdir(directory)
    const agent = { command: process.execPath, args: [mockServer], authMode: 'custom' }
    await writeFile(join(directory, 'agents.json'), JSON.stringify({ version: 1, agents: [
      { ...agent, id: 'codex', name: 'Old custom Codex' }, { ...agent, id: 'custom-codex', name: 'Existing custom profile' },
    ] }))
    const legacy = { agentId: 'codex', acpSessionId: 'legacy-remote-id', cwd: home }
    await writeFile(join(directory, 'sessions.json'), JSON.stringify({ version: 1, sessions: { legacy } }))
    const state = new AcpStateStore(directory)
    const legacyKey = scopedAcpSessionKey('desktop-profile', 'legacy')
    const builtInKey = scopedAcpSessionKey('desktop-profile', 'built-in')
    expect((await manager.getAgent('custom-codex-2')).name).toBe('Old custom Codex')
    expect(await state.resumeRecord(legacyKey, 'legacy')).toMatchObject({ ...legacy, agentId: 'custom-codex-2' })
    await state.saveResumeRecord(builtInKey, { ...legacy, acpSessionId: 'new-remote-id', updatedAt: new Date().toISOString() })
    await manager.upsertCustomAgent({ id: 'unrelated', name: 'Unrelated', command: process.execPath, args: [], authMode: 'custom' })
    const reopened = new AcpStateStore(directory)
    expect(await reopened.resumeRecord(legacyKey, 'legacy')).toMatchObject({ ...legacy, agentId: 'custom-codex-2' })
    expect(await reopened.resumeRecord(builtInKey, 'built-in')).toMatchObject({ agentId: 'codex', acpSessionId: 'new-remote-id' })
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('leaves an unused ACP directory absent when removing a nonexistent profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-unused-'))
  try {
    const directory = join(home, 'acp')
    expect(await new AcpStateStore(directory).removeAgent('unknown')).toBe(false)
    await expect(realpath(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('invalidates a ready probe when another manager changes the launch arguments', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-probe-refresh-'))
  const first = new AcpAgentManager(new Context(), { dshHome: home })
  const second = new AcpAgentManager(new Context(), { dshHome: home })
  try {
    const base = { id: 'fixture', name: 'Fixture', command: process.execPath, authMode: 'custom' as const }
    await first.upsertCustomAgent({ ...base, args: [mockServer, '--probe-ready'] })
    expect(await first.probeAgent(base.id, { cwd: home })).toMatchObject({ state: 'ready' })
    await second.upsertCustomAgent({ ...base, args: [mockServer, '--probe-signed-out'] })
    expect(await first.probeAgent(base.id, { cwd: home })).toMatchObject({ state: 'not-authenticated' })
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
    await rm(home, { recursive: true, force: true })
  }
})

it('registers four built-ins alongside custom agents and verifies installed agent capabilities', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-workbench-'))
  const manager = new AcpAgentManager(new Context(), { dshHome: home })
  try {
    await manager.upsertCustomAgent({ id: 'configured', name: 'Configured', command: process.execPath, args: [mockServer], authMode: 'custom' })
    await manager.upsertCustomAgent({ id: 'missing', name: 'Missing', command: join(home, 'not-installed.exe'), args: [], authMode: 'custom' })
    expect((await manager.listAgents()).map(agent => agent.id)).toEqual(['antigravity', 'claude-code', 'codex', 'opencode', 'configured', 'missing'])
    expect(await manager.probeAllAgents()).toEqual(expect.arrayContaining([
      { agentId: 'configured', state: 'installed' },
      { agentId: 'missing', state: 'not-installed' },
    ]))
    expect(await manager.probeAgent('configured', { cwd: home })).toMatchObject({
      state: 'ready', capabilities: { protocolVersion: 1, agentInfo: { name: 'Mock ACP Agent' } },
    })
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('resolves a Windows npm command to its JavaScript entry point without executing its shell shim', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-acp-shim-')))
  try {
    const preset = BUILTIN_ACP_PRESETS.find(agent => agent.id === 'codex')!
    const folder = join(home, 'node_modules', '@agentclientprotocol', 'codex-acp')
    await mkdir(join(folder, 'dist'), { recursive: true })
    await writeFile(join(home, 'codex-acp.cmd'), 'This shell script must not run.')
    await writeFile(join(folder, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/codex-acp', bin: { 'codex-acp': 'dist/index.js' } }))
    await writeFile(join(folder, 'dist', 'index.js'), '')
    expect(await resolveAcpLaunch(preset, { platform: 'win32', env: { Path: home } })).toMatchObject({
      command: process.execPath,
      args: [join(folder, 'dist', 'index.js')],
    })
    expect(await resolveAcpLaunch({ ...preset, command: join(home, 'codex-acp.cmd') }, {
      platform: 'win32', env: {},
    })).toMatchObject({ command: process.execPath })
    await expect(resolveAcpLaunch({ ...preset, command: '\\\\server\\share\\codex-acp.exe' }, {
      platform: 'win32', env: {},
    })).resolves.toBeUndefined()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('returns bounded terminal states for ready, missing, signed-out, and stalled local adapters', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-probes-'))
  const children: ChildProcess[] = []
  const launch = ((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args)
    children.push(child)
    return child
  }) as typeof spawn
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch })
  try {
    for (const id of ['ready', 'signed-out', 'timeout', 'missing']) {
      const missing = id === 'missing'
      await manager.upsertCustomAgent({
        id,
        name: id,
        command: missing ? join(home, 'missing.exe') : process.execPath,
        args: missing ? [] : [mockServer, '--probe-' + id],
        authMode: 'custom',
      })
    }
    const start = performance.now()
    const probes = await Promise.all(['ready', 'signed-out', 'timeout', 'missing'].map(id => manager.probeAgent(id, { cwd: home })))
    expect(probes.map(({ state }) => state)).toEqual(['ready', 'not-authenticated', 'error', 'not-installed'])
    expect(probes[2].error).toBe('REQUEST_TIMEOUT')
    expect(performance.now() - start).toBeLessThan(3000)
    expect(children.every(child => child.pid === undefined || child.exitCode !== null || child.signalCode !== null)).toBe(true)
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('coalesces simultaneous forced checks of the same ACP launch', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-duplicate-probe-'))
  const launch = vi.fn<typeof spawn>((...args) => spawn(...args))
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch })
  try {
    await manager.upsertCustomAgent({ id: 'ready', name: 'Ready', command: process.execPath,
      args: [mockServer, '--probe-overlap'], authMode: 'custom' })
    const options = { cwd: home, force: true }
    const results = await Promise.all(Array.from({ length: 6 }, () => manager.probeAgent('ready', options)))
    expect(results.map(result => result.state)).toEqual(Array(6).fill('ready'))
    expect(launch).toHaveBeenCalledTimes(1)
    expect(await manager.probeAgent('ready', options)).toMatchObject({ state: 'ready' })
    expect(launch).toHaveBeenCalledTimes(2)
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('coalesces forced probes before discovery even when one lookup would outlive the first process', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-delayed-discovery-'))
  const launch = vi.fn<typeof spawn>((...args) => spawn(...args))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let resolutions = 0
  const lookup: typeof resolveAcpLaunch = async (...args) => {
    if (++resolutions === 6) await pending
    return resolveAcpLaunch(...args)
  }
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch, resolveLaunch: lookup })
  try {
    await manager.upsertCustomAgent({ id: 'slow', name: 'Slow', command: process.execPath,
      args: [mockServer, '--probe-ready'], authMode: 'custom' })
    const read = vi.spyOn(manager, 'getAgent')
    const probes = Array.from({ length: 6 }, () => manager.probeAgent('slow', { cwd: home, force: true }))
    await Promise.race(probes)
    release()
    expect((await Promise.all(probes)).map(result => result.state)).toEqual(Array(6).fill('ready'))
    expect(launch).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(resolutions).toBe(1)
    expect(await manager.probeAgent('slow', { cwd: home })).toMatchObject({ state: 'ready' })
    expect(launch).toHaveBeenCalledTimes(1)
  } finally {
    release()
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('does not join discovery or reuse a negotiated probe across desktop principals', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-profile-probes-'))
  let owner = 'first'
  const scope = {
    availabilityState: () => 'ready',
    currentScope: () => ({ source: 'desktop', principalId: owner }),
    localPrincipal: () => ({ id: owner }),
  }
  const ctx = { get: (key: string) => key === 'userScope' ? scope : undefined } as unknown as Context
  const launch = vi.fn<typeof spawn>((...args) => spawn(...args))
  const manager = new AcpAgentManager(ctx, { dshHome: home, launch })
  try {
    await manager.upsertCustomAgent({ id: 'local', name: 'Local', command: process.execPath,
      args: [mockServer, '--probe-overlap'], authMode: 'custom' })
    const first = manager.probeAgent('local', { cwd: home })
    owner = 'second'
    const second = manager.probeAgent('local', { cwd: home })
    expect((await Promise.all([first, second])).map(result => result.state)).toEqual(['ready', 'ready'])
    expect(launch).toHaveBeenCalledTimes(2)
    owner = 'third'
    expect(await manager.probeAgent('local', { cwd: home })).toMatchObject({ state: 'ready' })
    expect(launch).toHaveBeenCalledTimes(3)
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('limits deep probe subprocesses and drains them when the manager is disposed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-probe-dispose-'))
  const children: ChildProcess[] = []
  const launch = vi.fn<typeof spawn>((...args) => {
    const child = spawn(...args)
    children.push(child)
    return child
  })
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch })
  const probes = []
  try {
    for (let index = 0; index < 8; index++) {
      await manager.upsertCustomAgent({ id: `stall-${index}`, name: `Stall ${index}`, command: process.execPath,
        args: [mockServer, '--probe-timeout'], authMode: 'custom' })
    }
    for (let index = 0; index < 8; index++) probes.push(manager.probeAgent(`stall-${index}`, { cwd: home }))
    await vi.waitFor(() => expect(children.length).toBeGreaterThanOrEqual(4))
    expect(children).toHaveLength(4)
    await manager.dispose()
    expect(children.every(child => child.exitCode !== null || child.signalCode !== null)).toBe(true)
    expect((await Promise.all(probes)).map(result => result.error)).toEqual(Array(8).fill('PROBE_CANCELLED'))
    expect(launch).toHaveBeenCalledTimes(4)
  } finally {
    await manager.dispose()
    await Promise.allSettled(probes)
    await rm(home, { recursive: true, force: true })
  }
})

it('cancels a stalled probe when its saved launch configuration changes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-edited-probe-'))
  const children: ChildProcess[] = []
  const launch = vi.fn<typeof spawn>((...args) => {
    const child = spawn(...args)
    children.push(child)
    return child
  })
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch })
  try {
    const agent = { id: 'editable', name: 'Editable', command: process.execPath, authMode: 'custom' } as const
    await manager.upsertCustomAgent({ ...agent, args: [mockServer, '--probe-timeout'] })
    const obsolete = manager.probeAgent(agent.id, { cwd: home })
    await vi.waitFor(() => expect(children).toHaveLength(1))
    await manager.upsertCustomAgent({ ...agent, args: [mockServer, '--probe-ready'] })
    const replacement = manager.probeAgent(agent.id, { cwd: home })
    expect(await obsolete).toEqual({ agentId: agent.id, state: 'error', error: 'PROBE_CANCELLED' })
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true)
    expect(await replacement).toMatchObject({ state: 'ready' })
    expect(launch).toHaveBeenCalledTimes(2)
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps separate deadlines for a queued probe and a waiter sharing an active probe', async () => {
  vi.useFakeTimers()
  const scheduler = new AcpStartupProbes()
  const active = vi.fn((signal: AbortSignal) => new Promise<{ agentId: string; state: 'ready' }>(resolve => {
    signal.addEventListener('abort', () => resolve({ agentId: 'owner', state: 'ready' }), { once: true })
  }))
  const unexpected = vi.fn(async () => ({ agentId: 'unexpected', state: 'ready' as const }))
  try {
    const now = Date.now()
    const owners = Array.from({ length: 4 }, (_, index) => scheduler.request({
      key: String(index), agentId: String(index), deadline: now + 1_000, negotiate: active,
    }))
    const shared = scheduler.request({ key: '0', agentId: '0', deadline: now + 20, force: true, negotiate: unexpected })
    const queued = scheduler.request({ key: 'queued', agentId: 'queued', deadline: now + 30, negotiate: unexpected })
    await vi.advanceTimersByTimeAsync(35)
    expect(await shared).toEqual({ agentId: '0', state: 'error', error: 'REQUEST_TIMEOUT' })
    expect(await queued).toEqual({ agentId: 'queued', state: 'error', error: 'REQUEST_TIMEOUT' })
    expect(active).toHaveBeenCalledTimes(4)
    expect(active.mock.calls.every(([signal]) => !signal.aborted)).toBe(true)
    await scheduler.close()
    expect((await Promise.all(owners)).every(result => result.error === 'PROBE_CANCELLED')).toBe(true)
    expect(unexpected).not.toHaveBeenCalled()
  } finally {
    await scheduler.close()
    vi.useRealTimers()
  }
})

it('an unrelated edit leaves discovery running and disposal cancels a held resolver', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-overlap-discovery-'))
  let finishLookup: (() => void) | undefined
  const lookup = vi.fn<typeof resolveAcpLaunch>((agent, options) => new Promise(resolve => {
    finishLookup = () => resolve(resolveAcpLaunch(agent, options))
  }))
  const launch = vi.fn<typeof spawn>((...args) => spawn(...args))
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch, resolveLaunch: lookup })
  try {
    const command = { command: process.execPath, args: [mockServer, '--probe-ready'], authMode: 'custom' } as const
    await manager.upsertCustomAgent({ ...command, args: [...command.args], id: 'one', name: 'One' })
    const other = manager.probeAgent('one', { cwd: home, force: true })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
    await manager.upsertCustomAgent({ ...command, args: [...command.args], id: 'two', name: 'Two' })
    finishLookup?.()
    expect(await other).toMatchObject({ state: 'ready' })

    const interrupted = manager.probeAgent('one', { cwd: home, force: true })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
    const signal = lookup.mock.calls[1][1]?.signal
    await manager.dispose()
    expect(signal?.aborted).toBe(true)
    expect(await interrupted).toEqual({ agentId: 'one', state: 'error', error: 'PROBE_CANCELLED' })
    expect(await manager.probeAgent('antigravity')).toMatchObject({ state: 'error', error: 'PROBE_CANCELLED' })
    expect(launch).toHaveBeenCalledTimes(1)
  } finally {
    await manager.dispose()
    finishLookup?.()
    await rm(home, { recursive: true, force: true })
  }
})

it('restores sanitized transcript summaries only inside the original desktop profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-transcript-'))
  let principal = 'profile-a'
  const scope = {
    availabilityState: () => 'ready',
    currentScope: () => ({ principalId: principal, source: 'desktop' }),
    localPrincipal: () => ({ id: principal }),
  }
  const ctx = { get: () => scope } as unknown as Context
  const manager = new AcpAgentManager(ctx, { dshHome: home })
  const args = { dshSessionId: 'same-visible-id', cwd: home, agentId: 'configured', invocationSource: 'human-interactive' } as const
  try {
    await writeFile(join(home, 'note.txt'), 'ACP transcript fixture\n')
    await manager.upsertCustomAgent({
      id: 'configured', name: 'Configured', command: process.execPath, args: [mockServer], authMode: 'custom',
    })
    const initial = await manager.startSession(args)
    await manager.sendPrompt({
      sessionId: initial.sessionId, invocationSource: 'human-interactive', text: 'hello api_key=local-secret-value',
    })
    principal = 'profile-b'
    expect(manager.getSessionInfo(initial.sessionId)).toBeUndefined()
    expect(await manager.startSession({ ...args, resume: true })).not.toHaveProperty('transcript')

    principal = 'profile-a'
    const resumed = await manager.startSession({ ...args, resume: true })
    expect(resumed.acpSessionId).toBe(initial.acpSessionId)
    expect(resumed.transcript).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', text: 'hello api_key=[redacted]' }),
    ]))
    expect(JSON.stringify(resumed.transcript)).not.toContain('local-secret-value')
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('limits direct and all-engine discovery of interactive-only agents to filesystem metadata', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-passive-'))
  const launch = vi.fn<typeof spawn>(() => { throw new Error('interactive agent must not be launched by discovery') })
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch })
  const opts = { commandOverride: process.execPath, cwd: home, force: true }
  try {
    await manager.upsertCustomAgent({
      id: 'interactive', name: 'Interactive oauth', command: process.execPath,
      args: [mockServer], authMode: 'oauth-personal',
    })
    expect(await manager.probeAgent('antigravity', opts)).toEqual({ agentId: 'antigravity', state: 'installed' })
    expect(await manager.probeAgent('interactive', opts)).toEqual({ agentId: 'interactive', state: 'installed' })
    expect((await manager.probeAllAgents()).filter(probe => probe.agentId === 'interactive'))
      .toEqual([{ agentId: 'interactive', state: 'installed' }])
    expect(launch).not.toHaveBeenCalled()
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

it('includes asynchronous executable lookup in the probe deadline', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acp-probe-lookup-'))
  const launch = vi.fn<typeof spawn>(() => { throw new Error('unresolved agent must not be launched') })
  const resolveLaunch: typeof resolveAcpLaunch = (agent, options) => new Promise((_, reject) => {
    options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
  })
  const manager = new AcpAgentManager(new Context(), { dshHome: home, launch, resolveLaunch })
  try {
    const start = performance.now()
    expect(await manager.probeAgent('codex', { cwd: home }))
      .toEqual({ agentId: 'codex', state: 'error', error: 'REQUEST_TIMEOUT' })
    expect(performance.now() - start).toBeLessThan(3000)
    expect(launch).not.toHaveBeenCalled()
  } finally {
    await manager.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
