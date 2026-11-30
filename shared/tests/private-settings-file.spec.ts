import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readPrivateSettingsOrDefault, replacePrivateJson, updatePrivateSettings } from '../host/private-settings-file.ts'

describe('private settings replacement', () => {
  let home: string
  let target: string
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-private-settings-'))
    target = join(home, 'settings.json')
  })
  afterEach(async () => { await rm(home, { recursive: true, force: true }) })

  it('returns defaults without modifying unreadable settings and reads the preceding queued save', async () => {
    const normalize = (input: unknown) => ({ settings: Number(input) })
    const defaults = () => 42
    const read = () => readPrivateSettingsOrDefault(() => target, normalize, defaults)

    expect(await read()).toBe(42)
    expect(await readdir(home)).toEqual([])
    await writeFile(target, '{broken')
    expect(await read()).toBe(42)
    expect(await readFile(target, 'utf8')).toBe('{broken')

    let finishSave!: () => void
    const hold = new Promise<void>(resolve => { finishSave = resolve })
    const save = updatePrivateSettings(target, process.platform, async () => {
      await hold
      return { settings: '7' }
    })
    const afterSave = read()
    const nextSave = updatePrivateSettings(target, process.platform, () => ({ settings: '11' }))
    finishSave()
    await save
    expect(await afterSave).toBe(7)
    await nextSave
    expect(await read()).toBe(11)
  })

  it('writes a private, complete UTF-8 JSON document and replaces it without moving it away', async () => {
    await writeFile(target, 'previous')
    const value = { text: '上海', count: 3 }
    await replacePrivateJson(target, value, process.platform, async (from, to) => {
      expect(String(from)).toContain('.tmp-')
      expect(to).toBe(target)
      expect(await readFile(target, 'utf8')).toBe('previous')
      await rename(from, to)
    })
    expect(await readFile(target, 'utf8')).toBe(JSON.stringify(value, null, 2) + '\n')
    if (process.platform !== 'win32') expect((await stat(target)).mode & 0o077).toBe(0)
    expect(await readdir(home)).toEqual(['settings.json'])
  })

  it.runIf(process.platform === 'win32')('can replace a read-only Windows destination using its existing recovery path', async () => {
    await writeFile(target, 'previous')
    await chmod(target, 0o444)
    await replacePrivateJson(target, { saved: true }, process.platform)
    expect(await readFile(target, 'utf8')).toBe('{\n  "saved": true\n}\n')
    expect(await readdir(home)).toEqual(['settings.json'])
  })

  it.each([false, true])('restores or commits when Windows requires a backup (fail=%s)', async fail => {
    await writeFile(target, 'previous')
    let installs = 0
    const replace = replacePrivateJson(target, { saved: true }, 'win32', async (from, to) => {
      if (String(from).includes('.tmp-') && to === target) {
        installs++
        if (installs === 1) throw Object.assign(new Error('already exists'), { code: 'EEXIST' })
        if (fail) throw new Error('replacement failed')
      }
      await rename(from, to)
    })
    if (fail) await expect(replace).rejects.toThrow('replacement failed')
    else await replace
    expect(installs).toBe(2)
    expect(await readFile(target, 'utf8')).toBe(fail ? 'previous' : '{\n  "saved": true\n}\n')
    expect(await readdir(home)).toEqual(['settings.json'])
  })

  it('keeps the backup available when a second I/O failure prevents restoration', async () => {
    await writeFile(target, 'previous')
    const operation = replacePrivateJson(target, {}, 'win32', async (from, to) => {
      if (to === target) throw Object.assign(new Error('target unavailable'), { code: 'EEXIST' })
      await rename(from, to)
    })
    await expect(operation).rejects.toThrow('Could not restore settings')
    const [backup, ...rest] = await readdir(home)
    expect(backup).toContain('.backup-')
    expect(rest).toEqual([])
    expect(await readFile(join(home, backup), 'utf8')).toBe('previous')
  })

  it('never moves a directory aside during Windows fallback', async () => {
    await mkdir(target)
    const existing = Object.assign(new Error('already exists'), { code: 'EEXIST' })
    await expect(replacePrivateJson(target, {}, 'win32', async (from) => {
      expect(String(from)).toContain('.tmp-')
      throw existing
    })).rejects.toBe(existing)
    expect((await stat(target)).isDirectory()).toBe(true)
    expect(await readdir(home)).toEqual(['settings.json'])
  })
})
