import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { TerminalShellPreferencesStore } from '../src/terminal-shell-preferences.mjs'

test('terminal shell preference persists a fixed choice and rejects executable input', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-terminal-shell-'))
  try {
    const path = join(directory, 'terminal-shell.json')
    const store = new TerminalShellPreferencesStore(path)
    assert.equal(await store.load(), 'auto')
    assert.equal(await store.save('wsl'), 'wsl')
    assert.equal(await new TerminalShellPreferencesStore(path).load(), 'wsl')
    assert.equal(await readFile(path, 'utf8'), '{"shellId":"wsl"}\n')
    assert.throws(() => store.save('powershell.exe -Command evil'), /invalid/u)
    assert.equal(await store.load(), 'wsl')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('separate shell preference stores can save in the same clock tick', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-terminal-shell-overlap-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  t.mock.method(Date, 'now', () => 1_700_000_000_000)
  const path = join(directory, 'terminal-shell.json')
  const first = new TerminalShellPreferencesStore(path)
  const second = new TerminalShellPreferencesStore(path)
  const writes = await Promise.allSettled([first.save('wsl'), second.save('pwsh')])

  assert.deepEqual(writes.map(result => result.status), ['fulfilled', 'fulfilled'])
  assert.ok(['wsl', 'pwsh'].includes(await first.load()))
  assert.deepEqual(await readdir(directory), ['terminal-shell.json'])
})
