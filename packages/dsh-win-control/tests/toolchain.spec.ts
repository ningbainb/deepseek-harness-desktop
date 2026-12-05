import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/core/settings.ts'
import { writeSettingsAtomic } from '../src/host/settings-store.ts'
import {
  PROFILE_BLOCK_BEGIN,
  PROFILE_BLOCK_END,
  buildBridgeOverrideBlock,
  createToolchainInstaller,
  executableIn,
  managedExecutable,
  parseProcessLines,
  processesUnder,
  resolveActiveProfileDirectory,
  toolDirectoryFor,
  upsertBridgeOverride,
} from '../src/host/toolchain.ts'

describe('dsh-win-control toolchain', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('prefers the Desktop Profile and retains standalone profile discovery', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-win-control-profile-'))
    dirs.push(home)
    const profiles = join(home, 'profiles')
    const desktop = join(profiles, 'desktop')
    const standalone = join(profiles, 'legacy profile')

    expect(resolveActiveProfileDirectory(home)).toBeNull()
    mkdirSync(join(profiles, 'incomplete'), { recursive: true })
    expect(resolveActiveProfileDirectory(home)).toBe(desktop)
    mkdirSync(standalone)
    writeFileSync(join(standalone, 'package.json'), '{}')
    expect(resolveActiveProfileDirectory(home)).toBe(standalone)
    mkdirSync(desktop)
    writeFileSync(join(desktop, 'package.json'), '{}')
    expect(resolveActiveProfileDirectory(home)).toBe(desktop)
  })

  it('discovers executables and parses running process locks', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-win-control-tc-'))
    dirs.push(root)
    const toolDir = toolDirectoryFor(root, '0.8.8')
    const scriptsDir = join(toolDir, 'Scripts')
    mkdirSync(scriptsDir, { recursive: true })
    const exe = join(scriptsDir, 'windows-mcp.exe')
    writeFileSync(exe, '')

    expect(executableIn(toolDir)).toBe(exe)
    expect(managedExecutable(root, '0.8.8')).toBe(exe)

    const entries = parseProcessLines(`101|C:\\Windows\\System32\\cmd.exe\n202|${exe}\n`)
    expect(processesUnder(join(root, '0.8.8'), entries, 'win32')).toEqual([{ pid: 202, path: exe }])
  })

  it('idempotently inserts and updates managed profile patch block', () => {
    const block1 = buildBridgeOverrideBlock('C:\\tools\\windows-mcp.exe', defaultSettings(), '0.8.8')
    const initial = upsertBridgeOverride('- id: custom-plugin\n  disabled: false\n', block1)
    expect(initial).toContain('- id: custom-plugin')
    expect(initial).toContain(PROFILE_BLOCK_BEGIN)
    expect(initial).toContain(PROFILE_BLOCK_END)
    expect(initial).toContain('disabled: false')

    const updatedSettings = defaultSettings()
    updatedSettings.bridge.screenshotScale = 0.5
    const block2 = buildBridgeOverrideBlock('C:\\tools\\windows-mcp.exe', updatedSettings, '0.8.8')
    const replaced = upsertBridgeOverride(initial, block2)
    expect(replaced.split(PROFILE_BLOCK_BEGIN)).toHaveLength(2)
    expect(replaced).toContain('"0.5"')
    expect(replaced).toContain('- id: custom-plugin')
  })

  it('refuses install when windows-mcp process is locked and supports cancellation', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-win-control-inst-'))
    dirs.push(home)
    const lockedInstaller = createToolchainInstaller({
      home,
      listProcessesImpl: async () => [{ pid: 999, path: join(home, 'win-control', 'toolchain', '0.8.8', 'windows-mcp', 'Scripts', 'windows-mcp.exe') }],
    })
    const locked = await lockedInstaller.start({ version: '0.8.8', settings: defaultSettings(), profileDir: null })
    expect(locked.state).toBe('failed')
    expect(locked.error).toContain('999')

    class FakeChild extends EventEmitter {
      stdout = new EventEmitter()
      stderr = new EventEmitter()
      killed = false
      kill() {
        this.killed = true
        this.emit('close', null)
      }
    }
    const child = new FakeChild()
    const scanEnvironments: Array<NodeJS.ProcessEnv | undefined> = []
    let installEnvironment: NodeJS.ProcessEnv | undefined
    const installer = createToolchainInstaller({
      home,
      getEnvironment: () => ({ PATH: 'isolated-tool-path' }),
      listProcessesImpl: async options => { scanEnvironments.push(options?.environment); return [] },
      probeMirrorsImpl: async () => [{ id: 'ustc', label: 'USTC', indexUrl: 'https://mirrors.ustc.edu.cn/pypi/simple', official: false, ok: true }],
      spawnImpl: ((_bin: unknown, _args: unknown, options: { env: NodeJS.ProcessEnv }) => {
        installEnvironment = options.env
        return child
      }) as unknown as typeof import('node:child_process').spawn,
    })

    const run = installer.start({ version: '0.8.8', settings: defaultSettings(), profileDir: null })
    await new Promise(resolve => setTimeout(resolve, 15))
    installer.cancel()
    const outcome = await run
    expect(child.killed).toBe(true)
    expect(scanEnvironments).toEqual([{ PATH: 'isolated-tool-path' }])
    expect(installEnvironment).toEqual({ PATH: 'isolated-tool-path', UV_TOOL_DIR: expect.any(String), UV_PYTHON_INSTALL_DIR: expect.any(String) })
    expect(outcome.state).toBe('cancelled')
  })

  it.each(['host', 'standalone'] as const)('publishes the applicable bridge settings after a pending %s install', async (owner) => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-win-control-publish-'))
    dirs.push(home)
    const version = '0.8.8'
    const profileDir = join(home, 'profiles', 'desktop')
    const initial = defaultSettings()
    initial.bridge.excludeTools = ['PowerShell']
    let cachedSettings = initial

    const child = new EventEmitter()
    const started = new Promise<void>(resolve => child.once('spawn', resolve))
    const installer = createToolchainInstaller({
      home,
      ...(owner === 'host' ? { getSettings: () => cachedSettings } : {}),
      listProcessesImpl: async () => [],
      probeMirrorsImpl: async () => [{ id: 'ustc', label: 'USTC', indexUrl: 'https://mirror.invalid/simple', official: false, ok: true }],
      spawnImpl: (() => {
        child.emit('spawn')
        return child
      }) as unknown as typeof import('node:child_process').spawn,
    })
    const run = installer.start({ version, settings: initial, profileDir })
    await started
    const updated = defaultSettings()
    updated.bridge.screenshotScale = 0.5
    cachedSettings = (await writeSettingsAtomic(updated, home)).settings
    const scriptsDir = join(toolDirectoryFor(installer.toolchainRoot, version), 'Scripts')
    mkdirSync(scriptsDir, { recursive: true })
    const executable = join(scriptsDir, 'windows-mcp.exe')
    writeFileSync(executable, '')
    child.emit('close', 0)

    expect((await run).state).toBe('succeeded')
    const expected = owner === 'host' ? cachedSettings : initial
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8').trimEnd())
      .toBe(buildBridgeOverrideBlock(executable, expected, version))
  })
})
