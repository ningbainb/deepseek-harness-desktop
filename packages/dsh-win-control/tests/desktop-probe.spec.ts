import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { describeProbe, parseProbeOutput, probeDesktop } from '../src/host/desktop-probe.ts'
import { listProcesses } from '../src/host/toolchain.ts'

describe('dsh-win-control desktop probe', () => {
  it('parses the last JSON line while ignoring PowerShell warnings', () => {
    const raw = [
      'WARNING: some banner line',
      '{"uia":0,"windows":7,"scale":1.5}',
    ].join('\r\n')
    expect(parseProbeOutput(raw)).toEqual({
      uiaWindows: 0,
      windowHandles: 7,
      displayScale: 1.5,
    })
    expect(parseProbeOutput('not json')).toBeNull()
  })

  it('emits actionable advisories for empty UIA and high DPI', () => {
    const outcome = describeProbe({ uiaWindows: 0, windowHandles: 6, displayScale: 1.5 })
    expect(outcome.line).toContain('UI Automation 可见 0 个顶层窗口')
    expect(outcome.line).toContain('系统缩放 150%')
    expect(outcome.notes).toHaveLength(2)
    expect(outcome.notes[0]).toContain('issues/607')
    expect(outcome.notes[1]).toContain('Snapshot')
  })

  it('passes a clean environment to standalone PowerShell probes', async () => {
    const environments: Array<NodeJS.ProcessEnv | undefined> = []
    const spawnImpl = ((_command: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      environments.push(options.env)
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() })
      queueMicrotask(() => child.emit('close', 0))
      return child
    }) as never
    try {
      vi.stubEnv('DSH_TEST_AMBIENT_SECRET', 'fixture-secret')
      await probeDesktop({ platform: 'win32', spawnImpl })
      await listProcesses({ platform: 'win32', spawnImpl })
      expect(environments).toHaveLength(2)
      for (const env of environments) {
        expect(Object.keys(env ?? {}).some(key => key.toUpperCase() === 'PATH')).toBe(true)
        expect(env).not.toHaveProperty('DSH_TEST_AMBIENT_SECRET')
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
