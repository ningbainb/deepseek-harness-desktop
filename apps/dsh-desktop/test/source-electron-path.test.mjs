import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { resolveSourceElectronPath } from '../scripts/source-electron-path.mjs'

test('source Electron prefers its existing path and resolves a Windows override without path metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-source-electron-path-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bare = join(root, 'electron')
  const executable = `${bare}.exe`

  assert.equal(resolveSourceElectronPath(bare), bare, 'a missing binary keeps its original diagnostic path')
  await writeFile(executable, '')
  assert.equal(resolveSourceElectronPath(bare), process.platform === 'win32' ? executable : bare)
  assert.equal(resolveSourceElectronPath(executable), executable)
  await writeFile(bare, '')
  assert.equal(resolveSourceElectronPath(bare), bare, 'an exact existing path takes precedence')
})
