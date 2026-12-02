import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { readPresetFile } from '../src/presets/preset-archive.mjs'
import { PresetService } from '../src/presets/preset-service.mjs'

function exporter(dshHome) {
  return new PresetService({
    dshHome, desktopVersion: '6.0.0', runtimeVersion: '0.2.3',
    pluginManager: { inventory: async () => [], portablePackages: async () => [] },
    runtimeProvider: { probe: () => ({}) },
  })
}

if (process.argv[2] === '--interrupt-export') {
  const [, , , timing, root, output] = process.argv
  const rename = fs.rename
  fs.rename = async (from, to) => {
    const publishing = from === output || to === output
    if (publishing && timing === 'before') process.exit(73)
    await rename(from, to)
    if (publishing && timing === 'after') process.exit(73)
  }
  syncBuiltinESMExports()
  await exporter(root).exportFile(output, { name: 'Replacement' })
  throw new Error('preset export interruption point was not reached')
} else {
  for (const timing of ['before', 'after']) {
    test(`existing preset remains readable when export exits ${timing} the first rename touching its path`, async () => {
      const root = await fs.mkdtemp(join(tmpdir(), 'dsh-preset-interrupted-export-'))
      try {
        const output = join(root, 'exports', 'saved.dshpreset')
        await exporter(root).exportFile(output, { name: 'Original' })
        const original = await fs.readFile(output)
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--interrupt-export', timing, root, output], {
          encoding: 'utf8', timeout: 15_000, windowsHide: true,
        })
        assert.equal(child.status, 73, child.stderr || child.error?.message)
        assert.equal((await readPresetFile(output)).manifest.name, timing === 'before' ? 'Original' : 'Replacement')
        if (timing === 'before') assert.deepEqual(await fs.readFile(output), original)
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    })
  }
}
