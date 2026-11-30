import { Context } from '@deepseek-ai/cordis'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultSettings, SETTINGS_FILE } from '../src/core/settings.ts'
import { WinControlGate } from '../src/host/tool-gate.ts'
import { PROFILE_BLOCK_BEGIN, PROFILE_BLOCK_END, buildBridgeOverrideBlock, managedToolchainRoot, toolDirectoryFor, upsertBridgeOverride, writeBridgeOverrideFile } from '../src/host/toolchain.ts'
import { apply } from '../src/index.ts'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync), linkSync: vi.fn(fs.linkSync) }
})
const native = await vi.importActual<typeof import('node:fs')>('node:fs')
let home: string
let profile: string
let file: string
const otherPlugin = '\uFEFF# Profile\r\n- id: community-reader  \r\n  disabled: false\r\n'
const exe = 'C:\\local\\windows-mcp.exe'
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'win-control-profile-'))
  profile = join(home, 'profiles', 'desktop')
  mkdirSync(profile, { recursive: true })
  file = join(profile, 'cordis.patch.yml')
  writeFileSync(file, otherPlugin)
  vi.stubEnv('DSH_HOME', home)
})
afterEach(() => {
  vi.mocked(renameSync).mockReset()
  vi.mocked(linkSync).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function refuseFirstMoves(code: string, count: number, refuseRestore = false) {
  let attempts = 0
  const failIfRequested = (from: import('node:fs').PathLike, to: import('node:fs').PathLike) => {
    if (to === file && String(from).includes('.tmp-') && attempts++ < count) throw Object.assign(new Error('busy profile'), { code })
    if (refuseRestore && to === file && String(from).includes('.backup-')) throw new Error('recovery destination unavailable')
  }
  vi.mocked(renameSync).mockImplementation((from, to) => { failIfRequested(from, to); native.renameSync(from, to) })
  vi.mocked(linkSync).mockImplementation((from, to) => { failIfRequested(from, to); native.linkSync(from, to) })
}

it('preserves exact unmanaged bytes, styles the managed block to match CRLF and makes retries idempotent', () => {
  const tail = '\r\n\r\n# User plugin\r\n- id: another\r\n  disabled: false  \r\n'
  const prefix = otherPlugin + '\r\n'
  writeFileSync(file, prefix + PROFILE_BLOCK_BEGIN + '\r\n# previous\r\n' + PROFILE_BLOCK_END + tail)
  const settings = defaultSettings()
  const expected = prefix + buildBridgeOverrideBlock(exe, settings).replace(/\n/gu, '\r\n') + tail
  expect(writeBridgeOverrideFile(profile, exe, settings)).toBe(file)
  expect(readFileSync(file, 'utf8')).toBe(expected)
  expect(writeBridgeOverrideFile(profile, exe, settings)).toBe(file)
  expect(readFileSync(file, 'utf8')).toBe(expected)
  expect(readdirSync(profile)).toEqual(['cordis.patch.yml'])
})

it('continues to normalize every line when the public YAML helper receives an explicit EOL', () => {
  const old = '# User settings\r\n- id: reader\r\n  disabled: false\r\n'
  const block = buildBridgeOverrideBlock(exe, defaultSettings())
  const lf = upsertBridgeOverride(old, block, '\n')
  expect(lf).not.toContain('\r')
  expect(lf).toContain('# User settings\n- id: reader\n  disabled: false\n')
  expect(upsertBridgeOverride(lf, block, '\r\n')).toBe(lf.replace(/\n/gu, '\r\n'))
})

it('preserves the original patch after an unrelated I/O error', () => {
  refuseFirstMoves('EIO', 1)
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow('busy profile')
  expect(readFileSync(file, 'utf8')).toBe(otherPlugin)
  expect(readdirSync(profile)).toEqual(['cordis.patch.yml'])
})

it.runIf(process.platform === 'win32').each([1, 2])('handles %i Windows replacement failures without losing the user patch', count => {
  refuseFirstMoves('EPERM', count)
  if (count === 1) {
    expect(writeBridgeOverrideFile(profile, exe, defaultSettings())).toBe(file)
    expect(readFileSync(file, 'utf8')).toContain(otherPlugin)
  } else {
    expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow('busy profile')
    expect(readFileSync(file, 'utf8')).toBe(otherPlugin)
  }
  expect(readdirSync(profile)).toEqual(['cordis.patch.yml'])
})

it.runIf(process.platform === 'win32')('leaves the previous bytes in the backup if recovery itself fails', () => {
  refuseFirstMoves('EPERM', 2, true)
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow()
  const files = readdirSync(profile)
  expect(files).toEqual([expect.stringContaining('.backup-')])
  expect(readFileSync(join(profile, files[0]), 'utf8')).toBe(otherPlugin)
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow(files[0])
  expect(readdirSync(profile)).toEqual(files)
})

it.runIf(process.platform === 'win32')('retains both versions if another writer saves during Windows recovery', () => {
  const newer = '- id: separately-saved\n  disabled: true\n'
  refuseFirstMoves('EPERM', 1)
  vi.mocked(linkSync).mockImplementation((from, to) => {
    if (to === file && String(from).includes('.tmp-')) writeFileSync(file, newer)
    native.linkSync(from, to)
  })
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow()
  expect(readFileSync(file, 'utf8')).toBe(newer)
  const backups = readdirSync(profile).filter(path => path.includes('.backup-'))
  expect(backups).toHaveLength(1)
  expect(readFileSync(join(profile, backups[0]), 'utf8')).toBe(otherPlugin)
})

it('creates a new patch on filesystems without hard links and keeps a competing first save', () => {
  rmSync(file)
  let race = false
  vi.mocked(linkSync).mockImplementation((from, to) => {
    if (to === file && String(from).includes('.tmp-')) {
      if (race) writeFileSync(file, otherPlugin)
      throw Object.assign(new Error('hard links unavailable'), { code: 'ENOTSUP' })
    }
    native.linkSync(from, to)
  })
  expect(writeBridgeOverrideFile(profile, exe, defaultSettings())).toBe(file)
  expect(readFileSync(file, 'utf8')).toContain(PROFILE_BLOCK_BEGIN)
  rmSync(file)
  race = true
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow()
  expect(readFileSync(file, 'utf8')).toBe(otherPlugin)
  expect(readdirSync(profile)).toEqual(['cordis.patch.yml'])
})

it('keeps comments around an empty YAML list and refuses a nonempty flow list without changing it', () => {
  writeFileSync(file, '# local preferences\r\n[] # existing profile\r\n')
  writeBridgeOverrideFile(profile, exe, defaultSettings())
  const saved = readFileSync(file, 'utf8')
  expect(saved).toContain('# local preferences\r\n')
  expect(saved).toContain('# existing profile\r\n')
  expect(saved).not.toContain('[] # existing profile')
  const flow = '[{ id: reader, disabled: false }]\n'
  writeFileSync(file, flow)
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow()
  expect(readFileSync(file, 'utf8')).toBe(flow)
})

it('retains a linked patch inside the active profile when this runner allows file symlinks', ({ skip }) => {
  const target = join(profile, 'user-overrides.yml')
  native.renameSync(file, target)
  try { native.symlinkSync(target, file, 'file') } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      skip('This Windows account cannot create file symlinks.')
      return
    }
    throw error
  }
  writeBridgeOverrideFile(profile, exe, defaultSettings())
  expect(native.lstatSync(file).isSymbolicLink()).toBe(true)
  expect(readFileSync(target, 'utf8')).toContain(otherPlugin)
  expect(readFileSync(target, 'utf8')).toContain(PROFILE_BLOCK_BEGIN)
})

it('keeps an outside junction and the linked user data intact', () => {
  const outside = join(home, 'other-profile')
  mkdirSync(outside)
  const sentinel = join(outside, 'user.yml')
  writeFileSync(sentinel, otherPlugin)
  rmSync(file)
  native.symlinkSync(outside, file, process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => writeBridgeOverrideFile(profile, exe, defaultSettings())).toThrow(/profile link/i)
  expect(native.lstatSync(file).isSymbolicLink()).toBe(true)
  expect(readFileSync(sentinel, 'utf8')).toBe(otherPlugin)
})

it('reports a committed settings save, reapplies grants and retries profile sync at the same Host route', async () => {
  const ctx = new Context() as Context & Record<string, any>
  let route: any
  ctx.webServer = { register: (spec: any) => { route = spec } }
  const reapply = vi.spyOn(WinControlGate.prototype, 'reapply')
  writeFileSync(join(profile, 'package.json'), '{}')
  apply(ctx)
  async function request(method: string, input?: unknown) {
    let status = 0
    let body: any
    await route.handler(
      { method, url: '/api/dsh-win-control/settings', headers: { 'x-dsh-win-control': '1' }, socket: { remoteAddress: '127.0.0.1' },
        async *[Symbol.asyncIterator]() { if (input) yield JSON.stringify(input) } },
      { writeHead: (code: number) => { status = code }, end: (raw: string) => { body = JSON.parse(raw) } },
      { principal: { kind: 'owner' } })
    return { status, body }
  }
  const settings = defaultSettings()
  settings.plugin.lazyTools = false
  expect(await request('POST', settings)).toEqual({ status: 200, body: { settings, problems: [] } })
  expect(readFileSync(file, 'utf8')).toBe(otherPlugin)
  const installed = join(toolDirectoryFor(managedToolchainRoot(home), '0.8.8'), 'Scripts')
  mkdirSync(installed, { recursive: true })
  writeFileSync(join(installed, 'windows-mcp.exe'), '')
  settings.bridge.screenshotScale = 0.5
  refuseFirstMoves('EIO', 3)
  reapply.mockClear()
  const partial = await request('POST', settings)
  expect(partial).toMatchObject({ status: 500, body: { error: 'bridge-profile-sync-pending', settings, problems: [] } })
  expect(reapply).toHaveBeenCalled()
  expect(JSON.parse(readFileSync(join(home, SETTINGS_FILE), 'utf8'))).toEqual(settings)
  expect(await request('GET')).toEqual({ status: 200, body: { settings } })
  expect(readFileSync(file, 'utf8')).toBe(otherPlugin)
  vi.mocked(renameSync).mockImplementation(native.renameSync)
  expect(await request('POST', partial.body.settings)).toEqual({ status: 200, body: { settings, problems: [] } })
  expect(readFileSync(file, 'utf8').split(PROFILE_BLOCK_BEGIN)).toHaveLength(2)
  expect(existsSync(join(profile, 'package.json'))).toBe(true)

  if (process.platform === 'win32') {
    settings.bridge.screenshotScale = 1
    refuseFirstMoves('EPERM', 2, true)
    const recovery = await request('POST', settings)
    expect(recovery).toMatchObject({ status: 500, body: { error: 'bridge-profile-sync-pending', reason: 'profile-backup-retained', settings } })
    const retained = recovery.body.backupFile
    expect(retained).toMatch(/^cordis\.patch\.yml\.backup-[a-f0-9-]+$/u)
    expect(readFileSync(join(profile, retained), 'utf8')).toContain(otherPlugin)
    expect(await request('POST', settings)).toEqual(recovery)
    native.renameSync(join(profile, retained), file)
    vi.mocked(renameSync).mockImplementation(native.renameSync)
    vi.mocked(linkSync).mockImplementation(native.linkSync)
  }

  rmSync(file)
  const outside = join(home, 'other')
  mkdirSync(outside)
  native.symlinkSync(outside, file, process.platform === 'win32' ? 'junction' : 'dir')
  expect(await request('POST', settings)).toMatchObject({ status: 500, body: { error: 'bridge-profile-sync-pending', reason: 'profile-link-unavailable', settings } })
  expect(native.lstatSync(file).isSymbolicLink()).toBe(true)

  const settingsFile = join(home, SETTINGS_FILE)
  rmSync(settingsFile)
  mkdirSync(settingsFile)
  reapply.mockClear()
  const failed = await request('POST', settings)
  expect(failed.status).toBe(500)
  expect(failed.body.error).not.toBe('bridge-profile-sync-pending')
  expect(failed.body).not.toHaveProperty('settings')
  expect(reapply).not.toHaveBeenCalled()
})
