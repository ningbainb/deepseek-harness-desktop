import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { replaceMarketSkinState } from '../src/desktop-market-skin-state.mjs'
import {
  DesktopSkinStateStore,
  SKIN_STATE_END,
  SKIN_STATE_START,
} from '../src/skin-state.ts'

function fixture({
  bundles = ['dsh-liquid-glass', 'dsh-solarized'],
  dependencies = {},
}: {
  bundles?: string[]
  dependencies?: Record<string, string>
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-skin-state-'))
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    dependencies,
    dsh: { profile: { bundles } },
  }))
  for (const [name, id] of [['dsh-liquid-glass', 'liquid-glass'], ['dsh-solarized', 'solarized']]) {
    const packageDir = join(profileDir, 'node_modules', name)
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'cordis.patch.yml'), `- insert:\n    - id: ${id}\n      name: '${name}'\n`)
  }
  return {
    home,
    patch: join(profileDir, 'cordis.patch.yml'),
    globalPatch: join(home, 'cordis.patch.yml'),
    store: new DesktopSkinStateStore(home, 'desktop'),
  }
}

describe('desktop skin state', () => {
  for (const lockedFile of ['cordis.patch.yml', 'package.json']) {
    it(`preserves both skin stores while ${lockedFile} is locked`, () => {
      const { home, patch, store } = fixture()
      try {
        const activeState = join(home, 'skin-center-active.json')
        const original = '- id: unrelated\n  config: {saved: true}\n'
        const updatedByDesktop = '- id: unrelated\n  config: {saved: newer}\n'
        writeFileSync(patch, original)
        writeFileSync(activeState, '{"skin":"blue-fantasy"}\n')
        const lock = join(dirname(patch), `${lockedFile}.lock`)
        writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
        try {
          expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], []))
            .toThrow(expect.objectContaining({ code: 'FILE_LOCK_TIMEOUT' }))
          expect(() => store.migrateLegacy(['dsh-solarized'], []))
            .toThrow(expect.objectContaining({ code: 'FILE_LOCK_TIMEOUT' }))
          expect(readFileSync(patch, 'utf8')).toBe(original)
          expect(readFileSync(activeState, 'utf8')).toBe('{"skin":"blue-fantasy"}\n')
          writeFileSync(patch, updatedByDesktop)
        } finally {
          rmSync(lock)
        }
        expect(store.migrateLegacy(['dsh-solarized'], [])).toEqual(new Set(['dsh-solarized']))
        store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass', 'dsh-solarized'], [])
        expect(readFileSync(patch, 'utf8')).toContain(updatedByDesktop)
        expect(JSON.parse(readFileSync(activeState, 'utf8'))).toEqual({ skin: 'blue-fantasy', active: null, initialized: true })
        expect(existsSync(`${patch}.lock`)).toBe(false)
        expect(existsSync(join(dirname(patch), 'package.json.lock'))).toBe(false)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })
  }


  for (const [scenario, title] of [
    ['retry', 'retries releasing its own lock before a later operation'],
    ['replace', 'preserves a replacement lock carrying the same PID'],
    ['change-pid', 'preserves a lock whose PID changed in place'],
  ]) {
    it(title, () => {
      const { home, patch, store } = fixture()
      const lock = join(dirname(patch), 'package.json.lock')
      const realRemove = fs.rmSync
      const cleanup = Object.assign(new Error('fixture lock is temporarily busy'), { code: 'EBUSY' })
      let didFail = false
      const remove = vi.spyOn(fs, 'rmSync').mockImplementation((path, options) => {
        if (path === lock && !didFail) {
          didFail = true
          throw cleanup
        }
        return realRemove(path, options)
      })
      const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
      syncBuiltinESMExports()
      try {
        expect(store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])).toBeUndefined()
        expect(existsSync(lock)).toBe(true)
        expect(warn).toHaveBeenCalledWith(expect.any(String), { code: 'DSH_PROFILE_LOCK_CLEANUP' })
        const retry = () => new DesktopSkinStateStore(home, 'desktop')
          .activateBundleTheme('dsh-solarized', ['dsh-liquid-glass', 'dsh-solarized'], [])
        if (scenario !== 'retry') {
          let currentRecord = String(process.pid) + '\n'
          if (scenario === 'replace') {
            fs.renameSync(lock, lock + '.original')
            writeFileSync(lock, currentRecord, { flag: 'wx', mode: 0o600 })
          } else {
            currentRecord = '0\n'
            writeFileSync(lock, currentRecord)
          }
          expect(retry).toThrow(expect.objectContaining({ code: 'FILE_LOCK_TIMEOUT' }))
          expect(readFileSync(lock, 'utf8')).toBe(currentRecord)
          expect(readFileSync(patch, 'utf8')).toContain('- id: liquid-glass\n  disabled: false')
        } else {
          expect(retry).not.toThrow()
          expect(existsSync(lock)).toBe(false)
          expect(readFileSync(patch, 'utf8')).toContain('- id: solarized\n  disabled: false')
        }
      } finally {
        remove.mockRestore()
        warn.mockRestore()
        syncBuiltinESMExports()
        rmSync(home, { recursive: true, force: true })
      }
    })
  }


  it('keeps the SDK PID record on filesystems without hard links', () => {
    const { home, patch, globalPatch, store } = fixture()
    const link = vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('fixture filesystem has no hard links'), { code: 'ENOTSUP' })
    })
    syncBuiltinESMExports()
    try {
      const paths = [join(dirname(patch), 'package.json'), globalPatch, patch]
      const themes = {
        *[Symbol.iterator]() {
          for (const path of paths) expect(readFileSync(path + '.lock', 'utf8')).toBe(String(process.pid) + '\n')
          yield 'dsh-solarized'
        },
      }
      store.activateBundleTheme('dsh-solarized', themes, [])
      expect(readFileSync(patch, 'utf8')).toContain('- id: solarized\n  disabled: false')
      for (const path of paths) expect(existsSync(path + '.lock')).toBe(false)
    } finally {
      link.mockRestore()
      syncBuiltinESMExports()
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps the synchronous migration contract for an absent profile', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-uninitialized-skin-profile-'))
    const store = new DesktopSkinStateStore(home, 'desktop')
    try {
      expect(store.migrateLegacy(['dsh-removed'], [])).toEqual(new Set())
      expect(existsSync(join(home, 'profiles'))).toBe(false)
      const entries = [{ options: { name: 'dsh-solarized', id: 'solarized' } }]
      expect(store.migrateLegacy(['dsh-solarized'], entries)).toEqual(new Set(['dsh-solarized']))
      expect(readFileSync(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'))
        .toContain('- id: solarized\n  disabled: true')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('holds all three SDK lock records while planning activation and releases them on failure', () => {
    const { home, patch, globalPatch, store } = fixture()
    try {
      const manifestLock = join(dirname(patch), 'package.json.lock')
      const patchLock = `${patch}.lock`
      const homeLock = `${globalPatch}.lock`
      const failure = new Error('theme enumeration failed')
      const themes = {
        [Symbol.iterator](): Iterator<string> {
          expect(readFileSync(manifestLock, 'utf8')).toBe(`${process.pid}\n`)
          expect(readFileSync(homeLock, 'utf8')).toBe(`${process.pid}\n`)
          expect(readFileSync(patchLock, 'utf8')).toBe(`${process.pid}\n`)
          throw failure
        },
      }
      expect(() => store.activateBundleTheme('dsh-liquid-glass', themes, [])).toThrow(failure)
      expect(existsSync(manifestLock)).toBe(false)
      expect(existsSync(homeLock)).toBe(false)
      expect(existsSync(patchLock)).toBe(false)
      expect(existsSync(patch)).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('persists a bundle theme without carrying a retired Skin Center loader into market state', () => {
    const { globalPatch, patch, store } = fixture()
    writeFileSync(patch, `- id: retained\n  disabled: false\n\n${SKIN_STATE_START}\n- insert:\n    - id: ui-skin-xp\n      name: '@linxin666/dsh-client-ui-skin-xp'\n${SKIN_STATE_END}\n`)

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass', 'dsh-solarized'], [])

    const content = readFileSync(patch, 'utf8')
    expect(content).toContain('- id: retained\n  disabled: false')
    expect(content).toContain('- id: liquid-glass\n  disabled: false')
    expect(content).toContain('- id: solarized\n  disabled: true')
    expect(content).not.toContain('ui-skin-')
    expect(content).not.toContain('name:')
    expect(content).not.toContain('- insert:')
    expect(content.split(SKIN_STATE_START)).toHaveLength(2)
    expect(store.disabledNames(['dsh-liquid-glass', 'dsh-solarized'], [])).toEqual(new Set(['dsh-solarized']))
    expect(() => readFileSync(globalPatch, 'utf8')).toThrow()
  })

  it('removes a complete market section when explicitly cleared', () => {
    const userPatch = '- id: outside\n  config: {retained: true}\n'
    const section = [SKIN_STATE_START, '# no managed switches', SKIN_STATE_END, ''].join('\n')
    expect(replaceMarketSkinState(section + userPatch, new Map())).toBe(userPatch)
  })

  it('reasserts an explicit activation when a later override disables the theme', () => {
    const { patch, store } = fixture({ bundles: ['dsh-liquid-glass'] })
    writeFileSync(patch, [
      SKIN_STATE_START,
      '- id: liquid-glass',
      '  disabled: false',
      SKIN_STATE_END,
      '- id: liquid-glass',
      '  disabled: true',
      '',
    ].join('\n'))

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])

    const written = readFileSync(patch, 'utf8')
    expect(written.lastIndexOf('disabled: false')).toBeGreaterThan(written.indexOf('disabled: true'))
  })

  it('preserves authored rows inside market sections when activating or clearing a theme', () => {
    const { patch, store } = fixture()
    const mixedSetting = [
      '- id: solarized',
      '  disabled: false',
      '  config: {palette: custom}',
    ].join('\n')
    const unrelated = [
      '- id: independent-plugin',
      '  disabled: true',
      '  config: &userConfig {note: retained}',
    ].join('\n')
    const linkedSetting = '- id: another-plugin\n  config: *userConfig\n'
    const original = [
      SKIN_STATE_START,
      '- id: liquid-glass',
      '  disabled: true',
      mixedSetting,
      unrelated,
      SKIN_STATE_END,
      linkedSetting,
    ].join('\n')
    writeFileSync(patch, original)

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass', 'dsh-solarized'], [])

    const updated = readFileSync(patch, 'utf8')
    expect(updated).toContain(mixedSetting)
    expect(updated).toContain(unrelated)
    expect(updated).toContain(linkedSetting)
    expect(parse(updated).find((row: { id: string }) => row.id === 'another-plugin')?.config).toEqual({ note: 'retained' })
    expect(store.disabledNames(['dsh-liquid-glass', 'dsh-solarized'], [])).toEqual(new Set(['dsh-solarized']))
    expect(updated.match(/- id: independent-plugin/gu)).toHaveLength(1)
    expect(updated.indexOf(linkedSetting)).toBeGreaterThan(updated.indexOf(unrelated))
    expect(updated).not.toContain('- id: liquid-glass\n  disabled: true')
    const cleared = replaceMarketSkinState(updated, new Map())
    expect(cleared).toContain(mixedSetting)
    expect(cleared).toContain(unrelated)
    expect(cleared).toContain(linkedSetting)
    expect(cleared).not.toContain(SKIN_STATE_START)
  })


  it('clears historical loader rows while retaining authored rows with a similar ID', () => {
    const original = [
      SKIN_STATE_START,
      '- id: ui-skin-xp',
      '  disabled: true',
      '- id: ui-skin-center',
      '  disabled: false',
      '- id: ui-skin-qq98',
      '  disabled: true',
      '  config: {source: user}',
      SKIN_STATE_END,
      '',
    ].join('\n')

    expect(parse(replaceMarketSkinState(original, new Map()))).toEqual([
      { id: 'ui-skin-center', disabled: false },
      { id: 'ui-skin-qq98', disabled: true, config: { source: 'user' } },
    ])
  })

  it('accepts a market theme wired only through profile dependencies', () => {
    const { patch, store } = fixture({
      bundles: [],
      dependencies: {
        'dsh-liquid-glass': '^1.0.0',
        'dsh-solarized': '^1.0.0',
      },
    })

    expect(() => store.activateBundleTheme(
      'dsh-liquid-glass',
      ['dsh-liquid-glass', 'dsh-solarized'],
      [],
    )).not.toThrow()
    expect(readFileSync(patch, 'utf8')).toContain('- id: liquid-glass\n  disabled: false')
  })

  it('does not copy a retired Skin Center marker after runtime startup has begun', () => {
    const { home, patch } = fixture()
    const legacyMarker = [
      '# --- dsh-skin managed (auto-generated; do not edit) ---',
      '- insert:',
      '    - id: ui-skin-xp',
      `      name: '@linxin666/dsh-client-ui-skin-xp'`,
      '# --- end dsh-skin managed ---',
      '',
    ].join('\n')
    writeFileSync(patch, legacyMarker)

    new DesktopSkinStateStore(home, 'desktop')

    const content = readFileSync(patch, 'utf8')
    expect(content).toBe(legacyMarker)
    expect(content).not.toContain(SKIN_STATE_START)
  })

  it('migrates legacy market disables without rewriting a Skin Center loader', () => {
    const { patch, store } = fixture()
    const originalMarketState = '- id: solarized\n  disabled: false'
    writeFileSync(patch, `${SKIN_STATE_START}\n${originalMarketState}\n${SKIN_STATE_END}\n`)

    expect(store.migrateLegacy(['dsh-liquid-glass'], [])).toEqual(new Set(['dsh-liquid-glass']))

    const content = readFileSync(patch, 'utf8')
    expect(content).toContain(originalMarketState)
    expect(content).toContain('- id: liquid-glass\n  disabled: true')
  })

  it('keeps existing market sections in place when adding disabled defaults', () => {
    const { patch, store } = fixture()
    const original = [
      SKIN_STATE_START,
      '- id: solarized',
      '  disabled: true',
      SKIN_STATE_END,
      '- id: solarized',
      '  disabled: false',
      SKIN_STATE_START,
      '# Retain this separately authored section.',
      SKIN_STATE_END,
      '- id: liquid-glass',
      '  disabled: false',
      '',
    ].join('\n')
    writeFileSync(patch, original)

    expect(store.migrateLegacy(['dsh-liquid-glass'], [])).toEqual(new Set(['dsh-liquid-glass']))

    const written = readFileSync(patch, 'utf8')
    const insertion = original.lastIndexOf(SKIN_STATE_END)
    expect(written).toBe(original.slice(0, insertion)
      + '- id: liquid-glass\n  disabled: true\n' + original.slice(insertion))
  })


  it('retains an already explicit market preference written with a quoted loader ID', () => {
    const { patch, store } = fixture()
    const original = `${SKIN_STATE_START}\n- id: "liquid-glass"\n  # keep active selection\n  disabled: false\n${SKIN_STATE_END}\n`
    writeFileSync(patch, original)

    expect(store.migrateLegacy(['dsh-liquid-glass'], [])).toEqual(new Set(['dsh-liquid-glass']))
    expect(readFileSync(patch, 'utf8')).toBe(original)
    expect(store.disabledNames(['dsh-liquid-glass'], [])).toEqual(new Set())
  })

  it('does not promote nested loader rows into market disable overrides', () => {
    const { patch, store } = fixture()
    writeFileSync(patch, [
      SKIN_STATE_START,
      '- insert:',
      '    - id: nested-addon',
      '      disabled: false',
      '- id: nested-config',
      '  "config":',
      '    disabled: true',
      SKIN_STATE_END,
      '',
    ].join('\n'))

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])

    const updated = readFileSync(patch, 'utf8')
    const [retained, market] = updated.split(SKIN_STATE_START)
    expect(retained).toContain('- insert:\n    - id: nested-addon\n      disabled: false')
    expect(retained).toContain('- id: nested-config\n  "config":\n    disabled: true')
    expect(market).not.toMatch(/^- id: nested-(?:addon|config)$/mu)
  })

  it('replaces an empty YAML list instead of appending a second root value', () => {
    const { patch, store } = fixture()
    writeFileSync(patch, '[]\n')

    store.migrateLegacy(['dsh-liquid-glass'], [])

    const content = readFileSync(patch, 'utf8')
    expect(content).not.toContain('[]')
    expect(content).toContain('- id: liquid-glass\n  disabled: true')
  })

  it.each(['[]', '[] # retain inline note', '[ ]', '--- []'])(
    'validates a default added to the empty list %s inside an old market section',
    empty => {
      const { patch, store } = fixture()
      writeFileSync(patch, [SKIN_STATE_START, '# Keep this note.', empty, SKIN_STATE_END, ''].join('\n'))

      store.migrateLegacy(['dsh-liquid-glass'], [])

      const updated = readFileSync(patch, 'utf8')
      expect(updated).toContain('# Keep this note.')
      if (empty.includes('#')) expect(updated).toContain('# retain inline note')
      expect(parse(updated)).toEqual([{ id: 'liquid-glass', disabled: true }])
    },
  )

  it('keeps an authored mixed row as an existing selection when migrating defaults', () => {
    const { patch, store } = fixture()
    const original = [SKIN_STATE_START, '- id: liquid-glass', '  disabled: false',
      '  config: {palette: custom}', SKIN_STATE_END, ''].join('\n')
    writeFileSync(patch, original)

    store.migrateLegacy(['dsh-liquid-glass'], [])

    expect(readFileSync(patch, 'utf8')).toBe(original)
    expect(store.disabledNames(['dsh-liquid-glass'], [])).toEqual(new Set())
    writeFileSync(patch, original.replace('disabled: false', 'disabled: true'))
    expect(store.disabledNames(['dsh-liquid-glass'], [])).toEqual(new Set(['dsh-liquid-glass']))
  })

  it('keeps a block scalar and the adjacent flow-row note unchanged when clearing', () => {
    const original = [
      SKIN_STATE_START, '- id: user-option', '  config: |+', '    retained',
      '- {id: liquid-glass, disabled: true}    # keep adjacent note', SKIN_STATE_END, '',
    ].join('\n')
    const updated = replaceMarketSkinState(original, new Map())

    expect(parse(updated)).toEqual([{ id: 'user-option', config: 'retained\n' }])
    expect(updated).toContain('\n# keep adjacent note\n')
  })

  it.each(['\n', '\r\n'])('keeps a block scalar separate from an indented blank line when clearing (%j)', newline => {
    const original = [
      SKIN_STATE_START, '- id: user-option', '  config: |+', '    retained',
      '- id: liquid-glass', '  disabled: true', '    ', SKIN_STATE_END, '',
    ].join(newline)
    const updated = replaceMarketSkinState(original, new Map())

    expect(parse(updated)).toEqual(parse(original).slice(0, 1))
  })

  it.each(['    ', '    # authored'])('keeps the block scalar before a cleared section unchanged (%j)', trailingLine => {
    const original = [
      '- id: user-option', '  config: |+', '    retained',
      SKIN_STATE_START, '- id: liquid-glass', '  disabled: true', SKIN_STATE_END, trailingLine, '',
    ].join('\n')
    const updated = replaceMarketSkinState(original, new Map())

    expect(updated).toContain('\n' + trailingLine + '\n')
    expect(parse(updated)).toEqual(parse(original).slice(0, 1))
  })

  it('drops a bare empty list even when comments surround it', () => {
    const { patch, store } = fixture()
    writeFileSync(
      patch,
      '# cleaned by an earlier tool\n# keep this note\n[]\n',
    )

    store.migrateLegacy(['dsh-liquid-glass'], [])

    const content = readFileSync(patch, 'utf8')
    expect(content).not.toContain('[]')
    expect(content).toContain('# cleaned by an earlier tool')
    expect(content).toContain('# keep this note')
    expect(content).toContain('- id: liquid-glass\n  disabled: true')
    // The managed section must be the only root value: comments are fine,
    // but a second YAML document (the bare `[]`) must not survive.
    expect(content).toMatch(/^\S/u)
  })

  it('preserves unrelated non-empty outside content', () => {
    const { patch, store } = fixture()
    writeFileSync(patch, '- id: retained\n  disabled: false\n')

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass', 'dsh-solarized'], [])

    const content = readFileSync(patch, 'utf8')
    expect(content).toContain('- id: retained\n  disabled: false')
    expect(content).toContain('- id: liquid-glass\n  disabled: false')
  })

  it('leaves nested empty options and marker text in a user setting intact', () => {
    const { patch, store } = fixture()
    const userPatch = `- id: retained\n  config:\n    filters:\n      []\n    text: |\n      ${SKIN_STATE_START}\n`
    writeFileSync(patch, userPatch)

    store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])

    expect(readFileSync(patch, 'utf8')).toContain(userPatch)
  })

  it('clears the Skin Center v2 selection while preserving the background and other preferences', () => {
    const { home, store } = fixture()
    try {
      const activeSelection = join(home, 'skin-center-active.json')
      const background = { imageId: 'fixture-artwork', blur: 2 }
      const document = { active: 'xp', background, extension: { retained: true } }
      writeFileSync(activeSelection, JSON.stringify(document) + '\n')

      store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass', 'dsh-solarized'], [])

      expect(JSON.parse(readFileSync(activeSelection, 'utf8'))).toEqual({ ...document, active: null, initialized: true })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('preserves the old market patch when the V2 state path is a directory', () => {
    const { home, patch, store } = fixture()
    try {
      const activeSelection = join(home, 'skin-center-active.json')
      mkdirSync(activeSelection)
      const original = '- id: retained\n  disabled: false\n'
      writeFileSync(patch, original)
      expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])).toThrow()
      expect(readFileSync(patch, 'utf8')).toBe(original)
      expect(fs.lstatSync(activeSelection).isDirectory()).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps invalid V2 bytes available for recovery before publishing market changes', () => {
    const { home, patch, store } = fixture()
    try {
      const selected = join(home, 'skin-center-active.json')
      const invalid = Buffer.from('{"active":')
      writeFileSync(selected, invalid)
      expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], []))
        .toThrow('invalid Skin Center selection document')
      expect(readFileSync(selected)).toEqual(invalid)
      expect(existsSync(patch)).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('preserves a newer V2 write and rolls back the market selection when its snapshot changes', () => {
    const { home, patch, store } = fixture()
    try {
      const activeSelection = join(home, 'skin-center-active.json')
      const originalPatch = '- id: retained\n  disabled: true\n'
      const newerState = { active: 'miku', initialized: true, background: { blur: 3 } }
      writeFileSync(patch, originalPatch)
      writeFileSync(activeSelection, '{"active":"xp"}\n')
      const rename = fs.renameSync
      let updated = false
      const race = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        rename(from, to)
        if (to === patch && !updated) {
          updated = true
          const next = join(home, 'v2-next.json')
          writeFileSync(next, JSON.stringify(newerState) + '\n')
          rename(next, activeSelection)
        }
      })
      syncBuiltinESMExports()
      try {
        expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], []))
          .toThrow('settings changed during market skin selection')
      } finally {
        race.mockRestore()
        syncBuiltinESMExports()
      }
      expect(updated).toBe(true)
      expect(readFileSync(patch, 'utf8')).toBe(originalPatch)
      expect(JSON.parse(readFileSync(activeSelection, 'utf8'))).toEqual(newerState)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('preserves the exact V2 bytes when stock was already explicitly selected', () => {
    const { home, store } = fixture()
    try {
      const selected = join(home, 'skin-center-active.json')
      const original = Buffer.from('{ "active":null, "initialized":true, "background":{"blur":5} }\r\n')
      writeFileSync(selected, original)
      store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])
      expect(readFileSync(selected)).toEqual(original)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  for (const startsWithPatch of [true, false]) {
    it(`restores the ${startsWithPatch ? 'existing' : 'absent'} market patch when the V2 state cannot be replaced`, () => {
      const { home, patch, store } = fixture()
      try {
        const activeSelection = join(home, 'skin-center-active.json')
        const originalState = Buffer.from('{"active":"xp","initialized":true}\n')
        const originalPatch = Buffer.from('# retained desktop settings\r\n- id: retained\r\n  disabled: false\r\n')
        if (startsWithPatch) writeFileSync(patch, originalPatch)
        writeFileSync(activeSelection, originalState)
        const failure = Object.assign(new Error('fixture failed to replace the V2 selection'), { code: 'EPERM' })
        const rename = fs.renameSync
        let attemptedWithMarketPatch = false
        const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (to === activeSelection) {
            attemptedWithMarketPatch = readFileSync(patch, 'utf8').includes('- id: liquid-glass')
            throw failure
          }
          rename(from, to)
        })
        syncBuiltinESMExports()
        try {
          expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])).toThrow(failure)
          expect(attemptedWithMarketPatch).toBe(true)
          if (startsWithPatch) expect(readFileSync(patch)).toEqual(originalPatch)
          else expect(existsSync(patch)).toBe(false)
          expect(readFileSync(activeSelection)).toEqual(originalState)
        } finally {
          fault.mockRestore()
          syncBuiltinESMExports()
        }

        store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], [])
        expect(readFileSync(patch, 'utf8')).toContain('- id: liquid-glass')
        expect(JSON.parse(readFileSync(activeSelection, 'utf8'))).toEqual({ active: null, initialized: true })
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })
  }

  it('reports a failed rollback and preserves a newer Profile write', () => {
    const { home, patch, store } = fixture()
    try {
      const activeSelection = join(home, 'skin-center-active.json')
      const originalState = '{"active":"xp"}\n'
      const newerPatch = '- id: user-edit\n  disabled: true\n'
      writeFileSync(patch, '- id: retained\n  disabled: false\n')
      writeFileSync(activeSelection, originalState)
      const failure = Object.assign(new Error('fixture failed to replace the V2 selection'), { code: 'EPERM' })
      const rename = fs.renameSync
      const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === activeSelection) {
          writeFileSync(patch, newerPatch)
          throw failure
        }
        rename(from, to)
      })
      syncBuiltinESMExports()
      try {
        expect(() => store.activateBundleTheme('dsh-liquid-glass', ['dsh-liquid-glass'], []))
          .toThrow(expect.objectContaining({
            errors: [failure, expect.objectContaining({ message: 'desktopSkinState: settings changed during market skin selection' })],
          }))
      } finally {
        fault.mockRestore()
        syncBuiltinESMExports()
      }
      expect(readFileSync(patch, 'utf8')).toBe(newerPatch)
      expect(readFileSync(activeSelection, 'utf8')).toBe(originalState)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('refuses to persist a non-bundle skin through the market channel', () => {
    const { store } = fixture()
    expect(() => store.activateBundleTheme('@linxin666/dsh-client-ui-skin-xp', [], [])).toThrow('not wired through the active profile')
  })
})
