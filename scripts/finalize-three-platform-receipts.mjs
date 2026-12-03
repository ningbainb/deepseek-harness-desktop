import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { desktopDistributionLayout } from '../apps/dsh-desktop/scripts/desktop-distribution-layout.mjs'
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
  return {
    groups, files, windowsReceipt: groups[0].receipt,
    userInstallers: files.filter(file => file !== darwin.updater), internalUpdaterFiles: [darwin.updater],
    nativeArtifacts: [...files, `${win32.installer}.blockmap`, updaterMetadataFileFor('stable'), manifestFile,
      ...groups.flatMap(group => group.distribution ? [group.sourceChecksum, group.distribution] : [group.sourceChecksum])],
  }
}

const describeBytes = (file, bytes) => ({ file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })

async function describeFile(directory, file) {
  const path = join(directory, file)
  const info = await lstat(path)
  assert.ok(info.isFile(), `${file}: expected a regular file`)
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    size += chunk.length
    hash.update(chunk)
  }
  assert.equal(size, info.size, `${file}: changed during read`)
  return { file, size, sha256: hash.digest('hex') }
}

function verifyChecksumRows(bytes, receipt, files, { canonical = false } = {}) {
  const rows = bytes.toString('utf8').trimEnd().split(/\r?\n/u)
  assert.equal(rows.length, files.length, `${receipt}: native checksum entry count mismatch`)
  const remaining = new Map(files.map(entry => [entry.file, entry.sha256]))
  const rowFormat = canonical ? /^([a-f0-9]{64})  (.+)$/u : /^([a-f0-9]{64}) [ *](.+)$/iu
  for (const row of rows) {
    const match = rowFormat.exec(row)
    assert.ok(match && remaining.has(match[2]), `${receipt}: unexpected or duplicate checksum entry`)
    assert.equal(match[1].toLowerCase(), remaining.get(match[2]), `${match[2]}: ${receipt} checksum mismatch`)
    remaining.delete(match[2])
  }
}

async function reconcileManifest(directory, version, files, windowsChecksum, combined) {
  const manifest = JSON.parse(await readFile(join(directory, manifestFile), 'utf8'))
  assert.equal(manifest.version, version)
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.channel, 'stable')
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0)
  const sums = manifest.files.filter(entry => entry.file === combinedChecksumFile)
  assert.equal(sums.length, 1)
  const observed = new Map(files.map(entry => [entry.file, entry]))
  observed.set(combinedChecksumFile, describeBytes(combinedChecksumFile, windowsChecksum))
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
  Object.assign(sums[0], describeBytes(combinedChecksumFile, combined))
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

// Verify the native cohort before changing any of the downloaded bytes.
export async function prepareNativeReleaseAssets(directory, version, commit, preflight) {
  classifyDesktopReleaseMetadata({ version })
  assert.match(commit, /^[a-f0-9]{40}$/u)
  const inventory = releaseInventory(version)
  const entries = await readdir(directory, { withFileTypes: true })
  assert.ok(entries.every(entry => entry.isFile()), 'Native artifacts must be regular files')
  assert.deepEqual(entries.map(entry => entry.name).sort(), inventory.nativeArtifacts.sort(), 'Missing or unexpected native artifacts')
  const files = []
  const nativeReceipts = []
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
    nativeReceipts.push(describeBytes(group.receipt, checksum))
  }
  const combined = Buffer.from(files.map(({ file, sha256 }) => `${sha256}  ${file}\n`).join(''))
  const manifest = await reconcileManifest(directory, version, files, windowsChecksum, combined)
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  const evidence = { files, nativeReceipts, userInstallers: inventory.userInstallers, internalUpdaterFiles: inventory.internalUpdaterFiles,
    combinedChecksums: describeBytes(combinedChecksumFile, combined), releaseManifest: describeBytes(manifestFile, manifestBytes) }
  if (preflight) {
    for (const key of ['files', 'nativeReceipts', 'combinedChecksums', 'releaseManifest']) {
      assert.deepEqual(evidence[key], preflight.receipt[key], `${key}: does not match the preflight receipt`)
    }
    assert.ok(combined.equals(preflight.checksums), 'Archived combined checksum bytes mismatch')
  }
  await writeFile(join(directory, inventory.windowsReceipt), windowsChecksum)
  await writeFile(join(directory, combinedChecksumFile), combined)
  await writeFile(join(directory, manifestFile), manifestBytes)
  return evidence
}

async function writePreflightReceipt(directory, version, env) {
  const results = JSON.parse(env.DSH_DESKTOP_NATIVE_RESULTS)
  const nativeJobs = {}
  for (const platform of nativePlatforms) {
    assert.equal(results[platform]?.result, 'success', `${platform}: native job must succeed`)
    nativeJobs[platform] = results[platform].result
  }
  const evidence = await prepareNativeReleaseAssets(directory, version, env.GITHUB_SHA)
  const receipt = {
    schemaVersion: 1, kind: 'desktop-three-platform-preflight', status: 'passed', version,
    sourceCommit: env.GITHUB_SHA, eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, publish: env.DSH_DESKTOP_PUBLISH === 'true',
    nativeJobs, ...evidence,
  }
  await writeFile(join(directory, preflightFile), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify(receipt, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [mode, directory, version] = process.argv.slice(2)
  if (version && mode === 'preflight') await writePreflightReceipt(resolve(directory), version, process.env)
  else if (version && mode === 'native') await prepareNativeReleaseAssets(resolve(directory), version, process.env.GITHUB_SHA)
  else await finalizeThreePlatformReceipts(resolve(mode), directory)
  console.log('Verified native receipts and reconciled the public Windows manifest with combined checksums')
}
