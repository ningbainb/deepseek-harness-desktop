import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { desktopDistributionLayout } from '../apps/dsh-desktop/src/desktop-distribution-layout.mjs'
import { formatReleaseChecksumRow, parseReleaseChecksumRow } from '../apps/dsh-desktop/src/release-checksum-rows.mjs'
import { describeReleaseBytes, readReleaseFileDigests } from '../apps/dsh-desktop/src/release-file-digests.mjs'
import { updaterMetadataFileFor } from '../apps/dsh-desktop/src/release-channel-contract.mjs'
import { classifyDesktopReleaseMetadata } from './desktop-release-metadata.mjs'

export const nativePlatforms = Object.freeze(['windows', 'macos', 'linux'])
export const combinedChecksumFile = 'SHA256SUMS.txt'
export const preflightFile = 'preflight-receipt.json'
const manifestFile = 'release-manifest.json'

function releaseInventory(version, legacyAppImage = false) {
  const { win32, darwin, linux } = desktopDistributionLayout(version)
  const groups = [
    { files: [win32.installer], sourceChecksum: combinedChecksumFile, receipt: 'SHA256SUMS-windows.txt' },
    { files: [darwin.installer, darwin.updater], sourceChecksum: 'SHA256SUMS-macos.txt', receipt: 'SHA256SUMS-macos.txt',
      distribution: darwin.receipt },
    { files: [...(legacyAppImage ? [linux.legacyInstaller] : []), linux.installer],
      sourceChecksum: 'SHA256SUMS-linux.txt', receipt: 'SHA256SUMS-linux.txt', distribution: linux.receipt },
  ]
  const files = groups.flatMap(group => group.files)
  const windowsFiles = [win32.installer, win32.blockmap, updaterMetadataFileFor('stable'), combinedChecksumFile]
  return {
    groups, files, windowsFiles, windowsReceipt: groups[0].receipt,
    userInstallers: files.filter(file => file !== darwin.updater), internalUpdaterFiles: [darwin.updater],
    nativeArtifacts: [...windowsFiles, manifestFile,
      ...groups.slice(1).flatMap(group => [...group.files, group.sourceChecksum, group.distribution])],
  }
}

async function describeFile(directory, file) {
  return { file, ...await readReleaseFileDigests(join(directory, file)) }
}

function verifyChecksumRows(bytes, receipt, files, { canonical = false } = {}) {
  const rows = bytes.toString('utf8').trimEnd().split(/\r?\n/u)
  assert.equal(rows.length, files.length, `${receipt}: native checksum entry count mismatch`)
  const remaining = new Map(files.map(entry => [entry.file, entry.sha256]))
  const format = canonical ? 'canonical' : 'native'
  for (const line of rows) {
    const row = parseReleaseChecksumRow(line, format)
    assert.ok(row && remaining.has(row.file), `${receipt}: unexpected or duplicate checksum entry`)
    assert.equal(row.sha256, remaining.get(row.file), `${row.file}: ${receipt} checksum mismatch`)
    remaining.delete(row.file)
  }
}

async function reconcileManifest(directory, version, files, windowsChecksum, combined, windowsFiles) {
  const manifest = JSON.parse(await readFile(join(directory, manifestFile), 'utf8'))
  assert.equal(manifest.version, version)
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.channel, 'stable')
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0)
  if (windowsFiles) {
    assert.deepEqual(manifest.files.map(entry => entry.file).toSorted(), windowsFiles.toSorted(),
      'Windows manifest must include the exact publishable files')
  }
  const sums = manifest.files.filter(entry => entry.file === combinedChecksumFile)
  assert.equal(sums.length, 1)
  const observed = new Map(files.map(entry => [entry.file, entry]))
  observed.set(combinedChecksumFile, describeReleaseBytes(combinedChecksumFile, windowsChecksum))
  const seen = new Set()
  for (const entry of manifest.files) {
    const { file } = entry
    assert.ok(typeof file === 'string' && basename(file) === file && !file.includes('\\') && !['.', '..'].includes(file))
    assert.equal(seen.has(file), false)
    seen.add(file)
    const actual = observed.get(file) ?? await describeFile(directory, file)
    assert.equal(actual.size, entry.size, `${file}: native receipt size mismatch`)
    assert.equal(actual.sha256, entry.sha256, `${file}: native receipt checksum mismatch`)
  }
  Object.assign(sums[0], describeReleaseBytes(combinedChecksumFile, combined))
  return manifest
}

export async function finalizeThreePlatformReceipts(directory, version, { legacyAppImage = false } = {}) {
  const inventory = releaseInventory(version, legacyAppImage)
  const files = []
  for (const file of inventory.files) files.push(await describeFile(directory, file))
  const windows = await readFile(join(directory, inventory.windowsReceipt))
  const combined = await readFile(join(directory, combinedChecksumFile))
  verifyChecksumRows(combined, combinedChecksumFile, files, { canonical: true })
  const manifest = await reconcileManifest(directory, version, files, windows, combined)
  await writeFile(join(directory, manifestFile), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

async function checkedNativeInventory(directory, version, commit) {
  classifyDesktopReleaseMetadata({ version })
  assert.match(commit, /^[a-f0-9]{40}$/u)
  const inventory = releaseInventory(version)
  const entries = await readdir(directory, { withFileTypes: true })
  assert.ok(entries.every(entry => entry.isFile()), 'Native artifacts must be regular files')
  assert.deepEqual(entries.map(entry => entry.name).sort(), inventory.nativeArtifacts.toSorted(), 'Missing or unexpected native artifacts')
  return inventory
}

async function validateNativeReleaseAssets(directory, inventory, version, commit, preflight) {
  const files = []
  const nativeReceipts = []
  const outputFiles = new Map()
  let windowsChecksum
  for (const group of inventory.groups) {
    const groupFiles = []
    for (const file of group.files) {
      const entry = await describeFile(directory, file)
      assert.ok(entry.size > 0, `${file}: installation asset must be nonempty`)
      groupFiles.push(entry)
    }
    const checksum = await readFile(join(directory, group.sourceChecksum))
    verifyChecksumRows(checksum, group.sourceChecksum, groupFiles)
    if (group.distribution) {
      const receipt = JSON.parse(await readFile(join(directory, group.distribution), 'utf8'))
      assert.equal(receipt.sourceCommit, commit)
      assert.equal(receipt.version, version)
      assert.deepEqual(receipt.files.map(({ file, size, sha256 }) => ({ file, size, sha256 })), groupFiles)
    }
    if (group.sourceChecksum === combinedChecksumFile) windowsChecksum = checksum
    files.push(...groupFiles)
    nativeReceipts.push(describeReleaseBytes(group.receipt, checksum))
    outputFiles.set(group.receipt, checksum)
  }
  const combined = Buffer.from(files.map(formatReleaseChecksumRow).join(''))
  const manifest = await reconcileManifest(directory, version, files, windowsChecksum, combined, inventory.windowsFiles)
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  const evidence = { files, nativeReceipts, userInstallers: inventory.userInstallers, internalUpdaterFiles: inventory.internalUpdaterFiles,
    combinedChecksums: describeReleaseBytes(combinedChecksumFile, combined), releaseManifest: describeReleaseBytes(manifestFile, manifestBytes) }
  if (preflight) {
    for (const key of ['files', 'nativeReceipts', 'combinedChecksums', 'releaseManifest']) {
      assert.deepEqual(evidence[key], preflight.receipt[key], `${key}: does not match the preflight receipt`)
    }
    assert.ok(combined.equals(preflight.checksums), 'Archived combined checksum bytes mismatch')
  }
  outputFiles.set(combinedChecksumFile, combined)
  outputFiles.set(manifestFile, manifestBytes)
  return { evidence, outputFiles }
}

async function assertOutputAbsent(path) {
  const existing = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  assert.ok(!existing, `Release output already exists: ${basename(path)}`)
}

async function stageReleaseDirectory(nativeDirectory, outputDirectory, prepare) {
  assert.ok(typeof outputDirectory === 'string' && outputDirectory.length > 0, 'Release output directory is required')
  const absoluteOutput = resolve(outputDirectory)
  const parent = await realpath(dirname(absoluteOutput))
  const output = join(parent, basename(absoluteOutput))
  const fromNative = relative(await realpath(nativeDirectory), output)
  assert.ok(isAbsolute(fromNative) || fromNative === '..' || fromNative.startsWith('..' + sep),
    'Release output must be outside the downloaded native directory')
  await assertOutputAbsent(output)
  const staging = await mkdtemp(join(parent, '.' + basename(output) + '.staging-'))
  let committed = false
  try {
    const prepared = await prepare(staging)
    await assertOutputAbsent(output)
    await rename(staging, output)
    committed = true
    return prepared
  } finally {
    if (!committed) await rm(staging, { recursive: true, force: true })
  }
}

async function writeOutputFiles(directory, files) {
  for (const [file, content] of files) await writeFile(join(directory, file), content)
}

/** Stage the exact cohort, verify the staged bytes, and expose the finished directory. */
export async function prepareNativeReleaseAssets(directory, version, commit, { outputDirectory, preflight } = {}) {
  const inventory = await checkedNativeInventory(directory, version, commit)
  return stageReleaseDirectory(directory, outputDirectory, async staging => {
    for (const file of inventory.nativeArtifacts) {
      await copyFile(join(directory, file), join(staging, file), constants.COPYFILE_FICLONE)
    }
    const { evidence, outputFiles } = await validateNativeReleaseAssets(staging, inventory, version, commit, preflight)
    await writeOutputFiles(staging, outputFiles)
    return evidence
  })
}

async function writePreflightReceipt(directory, version, outputDirectory, env) {
  const results = JSON.parse(env.DSH_DESKTOP_NATIVE_RESULTS)
  const nativeJobs = {}
  for (const platform of nativePlatforms) {
    assert.equal(results[platform]?.result, 'success', `${platform}: native job must succeed`)
    nativeJobs[platform] = results[platform].result
  }
  const inventory = await checkedNativeInventory(directory, version, env.GITHUB_SHA)
  const receipt = await stageReleaseDirectory(directory, outputDirectory, async staging => {
    const { evidence, outputFiles } = await validateNativeReleaseAssets(directory, inventory, version, env.GITHUB_SHA)
    const record = {
      schemaVersion: 1, kind: 'desktop-three-platform-preflight', status: 'passed', version,
      sourceCommit: env.GITHUB_SHA, eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF,
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, publish: env.DSH_DESKTOP_PUBLISH === 'true',
      nativeJobs, ...evidence,
    }
    outputFiles.set(preflightFile, JSON.stringify(record, null, 2) + '\n')
    await writeOutputFiles(staging, outputFiles)
    return record
  })
  console.log(JSON.stringify(receipt, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [mode, directory, version, outputDirectory] = process.argv.slice(2)
  if (version && mode === 'preflight') await writePreflightReceipt(resolve(directory), version, outputDirectory, process.env)
  else if (version && mode === 'native') await prepareNativeReleaseAssets(resolve(directory), version, process.env.GITHUB_SHA, { outputDirectory })
  else await finalizeThreePlatformReceipts(resolve(mode), directory)
  console.log('Verified native receipts and reconciled the public Windows manifest with combined checksums')
}
