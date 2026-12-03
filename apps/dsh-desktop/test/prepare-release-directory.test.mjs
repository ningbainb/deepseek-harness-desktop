import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { prepareReleaseDirectory } from '../scripts/prepare-release-directory.mjs'

test('release directory preparation removes generated outputs but preserves unrelated directories', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-directory-'))
  try {
    await Promise.all([
      writeFile(join(directory, 'DeepSeek-Harness-Desktop-Setup-3.0.0-x64.exe'), 'stale installer'),
      writeFile(join(directory, 'dsh-latest.exe'), 'custom-named stale installer'),
      writeFile(join(directory, 'DeepSeek-Harness-Desktop-Setup-3.0.0-x64.exe.blockmap'), 'stale blockmap'),
      writeFile(join(directory, 'latest.yml'), 'stale metadata'),
      writeFile(join(directory, 'latest-mac.yml'), 'stale mac metadata'),
      writeFile(join(directory, 'SHA256SUMS.txt'), 'stale checksums'),
      writeFile(join(directory, 'SHA256SUMS-macos.txt'), 'stale mac checksums'),
      writeFile(join(directory, 'DeepSeek-Harness-Desktop-3.0.0-arm64.dmg'), 'stale mac image'),
      writeFile(join(directory, 'DeepSeek-Harness-Desktop-3.0.0-arm64.dmg.blockmap'), 'stale mac blockmap'),
      writeFile(join(directory, 'DeepSeek-Harness-Desktop-3.0.0-arm64.zip'), 'stale mac archive'),
      writeFile(join(directory, 'release-manifest.json'), 'stale manifest'),
      writeFile(join(directory, 'acceptance-evidence.json'), 'stale receipt'),
      writeFile(join(directory, 'acceptance-evidence-deadbee.json'), 'stale commit receipt'),
      writeFile(join(directory, 'acceptance-evidence-not-a-commit.json'), 'keep named evidence'),
      writeFile(join(directory, 'keep.txt'), 'keep'),
      mkdir(join(directory, 'win-unpacked'), { recursive: true }),
      mkdir(join(directory, 'previous-artifacts'), { recursive: true }),
    ])
    await writeFile(join(directory, 'win-unpacked', 'DeepSeek Harness Desktop.exe'), 'stale unpacked app')
    await writeFile(join(directory, 'previous-artifacts', 'old.exe'), 'preserve')

    const removed = await prepareReleaseDirectory(directory)

    assert.deepEqual(removed.toSorted(), [
      'DeepSeek-Harness-Desktop-Setup-3.0.0-x64.exe',
      'DeepSeek-Harness-Desktop-Setup-3.0.0-x64.exe.blockmap',
      'DeepSeek-Harness-Desktop-3.0.0-arm64.dmg',
      'DeepSeek-Harness-Desktop-3.0.0-arm64.dmg.blockmap',
      'DeepSeek-Harness-Desktop-3.0.0-arm64.zip',
      'SHA256SUMS.txt',
      'SHA256SUMS-macos.txt',
      'acceptance-evidence-deadbee.json',
      'acceptance-evidence.json',
      'dsh-latest.exe',
      'latest.yml',
      'latest-mac.yml',
      'release-manifest.json',
      'win-unpacked',
    ].toSorted())
    assert.equal(await readFile(join(directory, 'acceptance-evidence-not-a-commit.json'), 'utf8'), 'keep named evidence')
    assert.equal(await readFile(join(directory, 'keep.txt'), 'utf8'), 'keep')
    assert.equal(await readFile(join(directory, 'previous-artifacts', 'old.exe'), 'utf8'), 'preserve')
    await assert.rejects(readFile(join(directory, 'win-unpacked', 'DeepSeek Harness Desktop.exe')), { code: 'ENOENT' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('release cleanup preserves unversioned archives beside versioned native outputs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-archive-cleanup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const generated = [
    'DeepSeek-Harness-Desktop-6.0.0-rc.3-arm64.zip.blockmap',
    'DeepSeek-Harness-Desktop-6.0.0-rc.3-amd64.deb',
    'DeepSeek-Harness-Desktop-5.0.0-x86_64.AppImage',
    'distribution-artifacts-linux-x64.json',
    'distribution-artifacts-macos-arm64.json',
  ]
  const unrelated = [
    'DeepSeek-Harness-Desktop-local-arm64.zip',
    'DeepSeek-Harness-Desktop-6.0.0-arm64.deb',
    'distribution-artifacts-local.json',
  ]
  for (const file of [...generated, ...unrelated]) await writeFile(join(directory, file), 'fixture')
  assert.deepEqual((await prepareReleaseDirectory(directory)).toSorted(), generated.toSorted())
  for (const file of unrelated) assert.equal(await readFile(join(directory, file), 'utf8'), 'fixture')
})
