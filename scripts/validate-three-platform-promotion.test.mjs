import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { validatePromotionSource, prepareVerifiedReleaseAssets } from './validate-three-platform-promotion.mjs'

const repository = 'ningbainb/deepseek-harness-desktop'
const commit = 'c0711f974b159ad930cc7d1a6da0826fca3c6d2f'
const runId = '44649325773'
const version = '5.3.5'
const platformJobs = ['windows', 'macos', 'linux']
const runNode = promisify(execFile)
const finalizeScript = fileURLToPath(new URL('./finalize-three-platform-receipts.mjs', import.meta.url))
const promotionScript = fileURLToPath(new URL('./validate-three-platform-promotion.mjs', import.meta.url))

function sourceFixture() {
  return {
    repository, commit, runId, version,
    run: { id: Number(runId), head_sha: commit, head_branch: 'main', head_repository: { full_name: repository },
      path: '.github/workflows/desktop-three-platform-release.yml', event: 'workflow_dispatch',
      status: 'completed', conclusion: 'success', run_attempt: 1 },
    jobs: [...platformJobs, 'verify-artifacts'].map(name => ({ name, status: 'completed', conclusion: 'success',
      run_id: Number(runId), run_attempt: 1, head_sha: commit })),
  }
}

test('promotion selects only the completed native preflight for the exact release tag', () => {
  assert.deepEqual(validatePromotionSource(sourceFixture()), { commit, attempt: 1 })
  for (const mutate of [
    fixture => { fixture.run.path = '.github/workflows/ci.yml' },
    fixture => { fixture.run.head_repository.full_name = 'fork/desktop' },
    fixture => { fixture.run.head_sha = 'a'.repeat(40) },
    fixture => { fixture.run.conclusion = 'failure' },
    fixture => { fixture.jobs[1].run_attempt = 2 },
    fixture => { fixture.jobs[2].conclusion = 'skipped' },
    fixture => { fixture.jobs.pop() },
  ]) {
    const fixture = sourceFixture()
    mutate(fixture)
    assert.throws(() => validatePromotionSource(fixture))
  }
})

const describe = (file, data) => ({ file, size: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex') })

async function assetFixture(context) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-release-promotion-')))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const nativeDirectory = join(directory, 'native')
  const qaDirectory = join(directory, 'qa')
  await Promise.all([mkdir(nativeDirectory), mkdir(qaDirectory)])
  const setup = `DeepSeek-Harness-Desktop-Setup-${version}-x64.exe`
  const installerNames = [setup, `DeepSeek-Harness-Desktop-${version}-arm64.dmg`,
    `DeepSeek-Harness-Desktop-${version}-arm64.zip`, `DeepSeek-Harness-Desktop-${version}-amd64.deb`]
  const files = installerNames.map(file => describe(file, file))
  const rows = files.map(({ file, sha256 }) => `${sha256}  ${file}\n`)
  const checksum = 'SHA256SUMS.txt'
  const nativeReceipts = [describe('SHA256SUMS-windows.txt', rows[0]), describe('SHA256SUMS-macos.txt', rows.slice(1, 3).join('')),
    describe('SHA256SUMS-linux.txt', rows[3])]
  const feed = `version: ${version}\n`
  const blockmap = `${setup}.blockmap`
  const manifest = { schemaVersion: 1, version, channel: 'stable', files: [
    files[0], describe(checksum, rows[0]), describe('latest.yml', feed), describe(blockmap, 'blockmap'),
  ] }
  const nativeManifest = JSON.stringify(manifest, null, 2) + '\n'
  manifest.files[1] = describe(checksum, rows.join(''))
  const combinedManifest = JSON.stringify(manifest, null, 2) + '\n'
  const receipt = { schemaVersion: 1, kind: 'desktop-three-platform-preflight', status: 'passed', version,
    sourceCommit: commit, runId, runAttempt: '1', eventName: 'workflow_dispatch', ref: 'refs/heads/main', publish: false,
    nativeJobs: Object.fromEntries(platformJobs.map(name => [name, 'success'])), files, nativeReceipts,
    combinedChecksums: describe(checksum, rows.join('')), releaseManifest: describe('release-manifest.json', combinedManifest) }
  await Promise.all([
    ...installerNames.map(file => writeFile(join(nativeDirectory, file), file)),
    writeFile(join(nativeDirectory, 'latest.yml'), feed),
    writeFile(join(nativeDirectory, blockmap), 'blockmap'),
    writeFile(join(nativeDirectory, checksum), rows[0]),
    writeFile(join(nativeDirectory, nativeReceipts[1].file), rows.slice(1, 3).join('')),
    writeFile(join(nativeDirectory, nativeReceipts[2].file), rows[3]),
    writeFile(join(nativeDirectory, 'release-manifest.json'), nativeManifest),
    writeFile(join(nativeDirectory, 'distribution-artifacts-macos-arm64.json'), JSON.stringify({ sourceCommit: commit, version, files: files.slice(1, 3) })),
    writeFile(join(nativeDirectory, 'distribution-artifacts-linux-x64.json'), JSON.stringify({ sourceCommit: commit, version, files: files.slice(3) })),
    writeFile(join(qaDirectory, checksum), rows.join('')),
    writeFile(join(qaDirectory, 'preflight-receipt.json'), JSON.stringify(receipt)),
  ])
  return { nativeDirectory, qaDirectory, outputDirectory: join(directory, 'promoted'), installerNames, version, commit, runId, attempt: 1, rows }
}

test('promotion verifies exact preflight bytes and preserves original checksums', async context => {
  const fixture = await assetFixture(context)
  await prepareVerifiedReleaseAssets(fixture)
  assert.equal(await readFile(join(fixture.outputDirectory, 'SHA256SUMS-windows.txt'), 'utf8'), fixture.rows[0])
  assert.equal(await readFile(join(fixture.outputDirectory, 'SHA256SUMS.txt'), 'utf8'), fixture.rows.join(''))
  assert.equal(await readFile(join(fixture.nativeDirectory, 'SHA256SUMS.txt'), 'utf8'), fixture.rows[0])
})

test('preflight, tag publication and verified promotion produce the same public manifest', async context => {
  const fixture = await assetFixture(context)
  const preflightDirectory = join(fixture.qaDirectory, '..', 'preflight')
  const tagDirectory = join(fixture.qaDirectory, '..', 'tag')
  const env = { ...process.env, GITHUB_SHA: commit, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: '1',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', DSH_DESKTOP_PUBLISH: 'false',
    DSH_DESKTOP_NATIVE_RESULTS: JSON.stringify(Object.fromEntries(platformJobs.map(platform => [platform, { result: 'success' }]))) }
  await runNode(process.execPath, [finalizeScript, 'preflight', fixture.nativeDirectory, version, preflightDirectory], { env })
  await runNode(process.execPath, [finalizeScript, 'native', fixture.nativeDirectory, version, tagDirectory], {
    env: { ...env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: `refs/tags/desktop-v${version}`, DSH_DESKTOP_PUBLISH: 'true' },
  })
  const receipt = JSON.parse(await readFile(join(preflightDirectory, 'preflight-receipt.json'), 'utf8'))
  assert.deepEqual(receipt.userInstallers, [fixture.installerNames[0], fixture.installerNames[1], fixture.installerNames[3]])
  assert.deepEqual(receipt.internalUpdaterFiles, [fixture.installerNames[2]])
  assert.deepEqual((await readdir(preflightDirectory)).toSorted(), [
    'SHA256SUMS-linux.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-windows.txt',
    'SHA256SUMS.txt', 'preflight-receipt.json', 'release-manifest.json',
  ].toSorted())
  await runNode(process.execPath, [promotionScript, 'assets', fixture.nativeDirectory, preflightDirectory, fixture.outputDirectory], {
    env: { ...env, RELEASE_VERSION: version, RELEASE_COMMIT: commit, PREFLIGHT_RUN_ID: runId, PREFLIGHT_ATTEMPT: '1' },
  })
  for (const file of ['release-manifest.json', 'SHA256SUMS.txt', 'SHA256SUMS-windows.txt']) {
    const expected = await readFile(join(fixture.outputDirectory, file))
    assert.deepEqual(await readFile(join(preflightDirectory, file)), expected)
    assert.deepEqual(await readFile(join(tagDirectory, file)), expected)
  }
})

test('native finalization rejects a partial platform checksum before editing public files', async context => {
  const fixture = await assetFixture(context)
  const manifest = await readFile(join(fixture.nativeDirectory, 'release-manifest.json'))
  await writeFile(join(fixture.nativeDirectory, 'SHA256SUMS-macos.txt'), fixture.rows[1])
  await assert.rejects(runNode(process.execPath, [finalizeScript, 'native', fixture.nativeDirectory, version, fixture.outputDirectory], {
    env: { ...process.env, GITHUB_SHA: commit },
  }), /native checksum entry count mismatch/u)
  assert.deepEqual(await readFile(join(fixture.nativeDirectory, 'release-manifest.json')), manifest)
  assert.equal(await readFile(join(fixture.nativeDirectory, 'SHA256SUMS.txt'), 'utf8'), fixture.rows[0])
  assert.deepEqual((await readdir(join(fixture.nativeDirectory, '..'))).toSorted(), ['native', 'qa'])
  const macosChecksums = fixture.rows.slice(1, 3).map(row =>
    row.replace(/^([a-f0-9]{64})  /u, (_, sha256) => `${sha256.toUpperCase()} *`)).join('')
  await writeFile(join(fixture.nativeDirectory, 'SHA256SUMS-macos.txt'), macosChecksums)
  await runNode(process.execPath, [finalizeScript, 'native', fixture.nativeDirectory, version, fixture.outputDirectory], {
    env: { ...process.env, GITHUB_SHA: commit },
  })
  assert.equal(await readFile(join(fixture.outputDirectory, 'SHA256SUMS.txt'), 'utf8'), fixture.rows.join(''))
  assert.equal(await readFile(join(fixture.outputDirectory, 'SHA256SUMS-macos.txt'), 'utf8'), macosChecksums)
})

test('promotion with corrupt archived checksums leaves the downloaded manifest and Windows checksums intact', async context => {
  const fixture = await assetFixture(context)
  const manifest = await readFile(join(fixture.nativeDirectory, 'release-manifest.json'))
  await writeFile(join(fixture.qaDirectory, 'SHA256SUMS.txt'), fixture.rows[0])
  await assert.rejects(prepareVerifiedReleaseAssets(fixture), /Archived combined checksum bytes mismatch/u)
  assert.deepEqual(await readFile(join(fixture.nativeDirectory, 'release-manifest.json')), manifest)
  assert.equal(await readFile(join(fixture.nativeDirectory, 'SHA256SUMS.txt'), 'utf8'), fixture.rows[0])
})

for (const mutation of ['wrong commit', 'other attempt', 'tampered installer', 'tampered native checksum', 'unexpected asset']) {
  test(`promotion rejects ${mutation}`, async context => {
    const fixture = await assetFixture(context)
    if (mutation === 'wrong commit') fixture.commit = 'a'.repeat(40)
    if (mutation === 'other attempt') fixture.attempt = 2
    if (mutation === 'tampered installer') await writeFile(join(fixture.nativeDirectory, fixture.installerNames[1]), 'wrong')
    if (mutation === 'tampered native checksum') await writeFile(join(fixture.nativeDirectory, 'SHA256SUMS-linux.txt'), 'wrong')
    if (mutation === 'unexpected asset') await writeFile(join(fixture.nativeDirectory, 'extra.zip'), 'unexpected')
    await assert.rejects(prepareVerifiedReleaseAssets(fixture))
  })
}

test('tag finalization keeps downloaded assets unchanged and writes a separate complete output', async context => {
  const fixture = await assetFixture(context)
  const output = join(fixture.nativeDirectory, '..', 'published')
  const names = (await readdir(fixture.nativeDirectory)).toSorted()
  const source = await Promise.all(names.map(file => readFile(join(fixture.nativeDirectory, file))))
  const run = () => runNode(process.execPath, [finalizeScript, 'native', fixture.nativeDirectory, version, output], {
    env: { ...process.env, GITHUB_SHA: commit },
  })

  await run()
  assert.deepEqual((await readdir(fixture.nativeDirectory)).toSorted(), names)
  assert.deepEqual(await Promise.all(names.map(file => readFile(join(fixture.nativeDirectory, file)))), source)
  assert.deepEqual((await readdir(output)).toSorted(), [...names, 'SHA256SUMS-windows.txt'].toSorted())
  assert.equal(await readFile(join(output, 'SHA256SUMS.txt'), 'utf8'), fixture.rows.join(''))
  for (const file of names.filter(file => !['SHA256SUMS.txt', 'release-manifest.json'].includes(file))) {
    assert.deepEqual(await readFile(join(output, file)), await readFile(join(fixture.nativeDirectory, file)))
  }

  await assert.rejects(run(), /already exists/u)
  assert.deepEqual(await Promise.all(names.map(file => readFile(join(fixture.nativeDirectory, file)))), source)
})

test('a failed publication rename discards staging and can retry without re-downloading', async context => {
  const fixture = await assetFixture(context)
  const nativeFiles = (await readdir(fixture.nativeDirectory)).toSorted()
  const original = await Promise.all(nativeFiles.map(file => readFile(join(fixture.nativeDirectory, file))))
  const filename = 'release-manifest.json'
  const env = { ...process.env, GITHUB_SHA: commit, FIXTURE_RELEASE_OUTPUT: fixture.outputDirectory }
  const args = [finalizeScript, 'native', fixture.nativeDirectory, version, fixture.outputDirectory]
  const hook = [
    'import { createRequire, syncBuiltinESMExports } from "node:module"',
    'import { execPath } from "node:process"',
    'const fs = createRequire(execPath)("node:fs/promises")',
    'const rename = fs.rename',
    'fs.rename = (from, to) => to === process.env.FIXTURE_RELEASE_OUTPUT',
    '  ? Promise.reject(new Error("fixture: unable to commit release directory"))',
    '  : rename(from, to)',
    'syncBuiltinESMExports()',
  ].join('\n')
  const loader = 'data:text/javascript;base64,' + Buffer.from(hook).toString('base64')

  await assert.rejects(runNode(process.execPath, ['--import', loader, ...args], { env }),
    /fixture: unable to commit release directory/u)
  assert.deepEqual((await readdir(join(fixture.nativeDirectory, '..'))).toSorted(), ['native', 'qa'])
  assert.deepEqual(await Promise.all(nativeFiles.map(file => readFile(join(fixture.nativeDirectory, file)))), original)
  await runNode(process.execPath, args, { env })
  assert.equal(JSON.parse(await readFile(join(fixture.outputDirectory, filename), 'utf8')).version, version)
})

test('native finalization requires the Windows manifest to bind the updater feed and blockmap', async context => {
  const fixture = await assetFixture(context)
  const manifestPath = join(fixture.nativeDirectory, 'release-manifest.json')
  const { files, ...metadata } = JSON.parse(await readFile(manifestPath, 'utf8'))
  const run = () => runNode(process.execPath, [finalizeScript, 'native', fixture.nativeDirectory, version, fixture.outputDirectory], {
    env: { ...process.env, GITHUB_SHA: commit },
  })
  for (const file of ['latest.yml', fixture.installerNames[0] + '.blockmap']) {
    await writeFile(manifestPath, JSON.stringify({ ...metadata, files: files.filter(entry => entry.file !== file) }))
    await assert.rejects(run(), /Windows manifest must include the exact publishable files/u)
    await assert.rejects(readFile(join(fixture.outputDirectory, 'release-manifest.json')), { code: 'ENOENT' })
    const path = join(fixture.nativeDirectory, file)
    const bytes = await readFile(path)
    await writeFile(manifestPath, JSON.stringify({ ...metadata, files }))
    await writeFile(path, Buffer.alloc(bytes.length, 1))
    await assert.rejects(run(), /native receipt checksum mismatch/u)
    await writeFile(path, bytes)
  }
})
