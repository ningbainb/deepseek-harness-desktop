import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stageHistorySources } from './evolution-history-sources.mjs'

const repository = fileURLToPath(new URL('../', import.meta.url))

async function temporaryOutput(t) {
  const parent = await realpath(tmpdir())
  const output = await mkdtemp(join(parent, 'dsh-history-sources-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(output)), parent)
    await rm(output, { recursive: true })
  })
  return output
}

test('refuses a populated output directory and preserves existing data', async t => {
  const output = await temporaryOutput(t)
  const existing = join(output, 'existing.txt')
  await writeFile(existing, 'keep this receipt')
  await assert.rejects(stageHistorySources(repository, output), /empty output directory/i)
  assert.equal(await readFile(existing, 'utf8'), 'keep this receipt')
})

test('refuses an output directory link and preserves its target', async t => {
  const parent = await temporaryOutput(t)
  const target = join(parent, 'target')
  const output = join(parent, 'output')
  await mkdir(target)
  await symlink(target, output, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(stageHistorySources(repository, output), /empty output directory/i)
  assert.deepEqual(await readdir(target), [])
})
