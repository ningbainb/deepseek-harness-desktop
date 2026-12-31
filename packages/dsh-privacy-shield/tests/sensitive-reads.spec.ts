import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { installSensitiveReads } from '../src/sensitive-reads.ts'

function fixture() {
  const performRead = vi.fn(async () => 'fixture contents')
  const files = { read: performRead, readBytes: performRead }
  const request = vi.fn(async () => 'rejected')
  const record = vi.fn()
  const services = {
    workspaceFiles: files,
    approval: { request, config: { policy: 'ask' }, overrideOf: () => undefined },
    sessionController: { resolveAgent: async () => ({ agent: {} }) },
    workingDirectory: { get: () => process.cwd() },
  }
  const releases: (() => void)[] = []
  const events = new Map<string, Function>()
  const ctx = {
    desktopPrivacyShield: { record, getConfig: () => ({ environment: { protectSensitivePaths: true } }) },
    get: (key: keyof typeof services) => services[key],
    waterfall: request,
    on: (name: string, listener: Function) => events.set(name, listener),
    inject: (_deps: string[], activate: (child: object) => void) => activate(ctx),
    effect: (create: () => () => void) => releases.push(create()),
  }
  installSensitiveReads(ctx as unknown as Context)
  return { files, performRead, record, request, events, releases }
}

describe('sensitive read approval boundary', () => {
  it('requires a fresh native approval before every file preview and restores the service on disposal', async () => {
    const test = fixture()
    const preview = test.files.read as (...args: unknown[]) => Promise<unknown>
    const args = [{workspaceRoot: process.cwd(), sessionId: 'fixture'}, '.env', {}, new AbortController().signal]
    await expect(preview(...args)).rejects.toThrow('not approved')
    expect(test.performRead).not.toHaveBeenCalled()
    test.request.mockResolvedValueOnce('allowed-once')
    await expect(preview(...args)).resolves.toBe('fixture contents')
    await expect(preview(...args)).rejects.toThrow()
    expect(test.performRead).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(test.record.mock.calls)).not.toContain(process.cwd())
    for (const dispose of test.releases.reverse()) dispose()
    expect(test.files.read).toBe(test.performRead)
  })
  it('checks the RC2 local location and forwards the original byte range and base file', async () => {
    const test = fixture()
    const root = process.cwd()
    const scope = { sessionId: 'fixture', roots: [{ host: { kind: 'local' }, rootDir: root }] }
    const location = { path: '.env' }
    const options = { baseFile: join(root, 'package.json'), range: { offset: 0, length: 8 } }
    const signal = new AbortController().signal
    const preview = test.files.readBytes as (...args: unknown[]) => Promise<unknown>
    await expect(preview(scope, location, options, signal)).rejects.toThrow('not approved')
    expect(test.performRead).not.toHaveBeenCalled()
    test.request.mockResolvedValueOnce('allowed-once')
    await expect(preview(scope, location, options, signal)).resolves.toBe('fixture contents')
    expect(test.performRead).toHaveBeenCalledExactlyOnceWith(scope, location, options, signal)
  })

  it('never treats an execution host as a local directory or accepts a mismatched host', async () => {
    const test = fixture()
    const scope = { sessionId: 'fixture', roots: [{ host: { kind: 'exec-host', id: 'fixture-host' }, rootDir: '/project' }] }
    const preview = test.files.read as (...args: unknown[]) => Promise<unknown>
    const signal = new AbortController().signal
    for (const location of [{ path: '/project/.env' }, { hostId: 'another', path: '/project/.env' }]) {
      await expect(preview(scope, location, {}, signal)).rejects.toThrow(/not authorized/i)
    }
    expect(test.request).not.toHaveBeenCalled()
    const remote = { hostId: 'fixture-host', path: '/project/.env' }
    await expect(preview(scope, remote, {}, signal)).rejects.toThrow('not approved')
    expect(test.performRead).not.toHaveBeenCalled()
    test.request.mockResolvedValueOnce('allowed-once')
    await expect(preview(scope, remote, {}, signal)).resolves.toBe('fixture contents')
    expect(test.performRead).toHaveBeenCalledExactlyOnceWith(scope, remote, {}, signal)
  })

  it('does not check an execution host tool against a same-named local path', async () => {
    const test = fixture()
    const dispatch = vi.fn(async () => 'done')
    const exec = { agent: { session: {} }, name: 'read', host: { id: 'fixture-host', cwd: '/project' },
      signal: new AbortController().signal, arguments: { file_path: 'notes.txt' } }
    await expect(test.events.get('tools/execute')!(exec, dispatch)).rejects.toThrow('not approved')
    expect(dispatch).not.toHaveBeenCalled()
    test.request.mockResolvedValueOnce('allowed-once')
    await expect(test.events.get('tools/execute')!(exec, dispatch)).resolves.toBe('done')
    expect(dispatch).toHaveBeenCalledOnce()
    expect(JSON.stringify(test.record.mock.calls)).not.toMatch(/fixture-host|notes\.txt/)
  })

  it('holds the entire batch until every protected input has been granted', async () => {
    const test = fixture()
    const dispatch = vi.fn(async () => 'done')
    const exec = { agent: { session: {} }, name: 'fast_read_files', signal: new AbortController().signal,
      arguments: { files: [{path: '.env'}, {path: 'cert.key'}] } }
    test.request.mockResolvedValueOnce('allowed-once')
    await expect(test.events.get('tools/execute')!(exec, dispatch)).rejects.toThrow()
    expect(dispatch).not.toHaveBeenCalled()
    test.request.mockResolvedValue('allowed-once')
    await test.events.get('tools/execute')!(exec, dispatch)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('checks localPath and compareWith fields for sensitive files', async () => {
    const test = fixture()
    const dispatch = vi.fn(async () => 'done')
    for (const args of [{ localPath: '.env' }, { compareWith: '.env' }]) {
      const exec = { agent: { session: {} }, name: 'ssh_upload', signal: new AbortController().signal, arguments: args }
      await expect(test.events.get('tools/execute')!(exec, dispatch)).rejects.toThrow('not approved')
    }
    expect(dispatch).not.toHaveBeenCalled()
  })
})
