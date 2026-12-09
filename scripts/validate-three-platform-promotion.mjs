import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { classifyDesktopReleaseMetadata } from './desktop-release-metadata.mjs'
import { stableDesktopTagForVersion } from '../website/desktop-release-version.mjs'
import { combinedChecksumFile, nativePlatforms, preflightFile, prepareNativeReleaseAssets } from './finalize-three-platform-receipts.mjs'

const readJson = async file => JSON.parse(await readFile(file, 'utf8'))

export function validatePromotionSource({ run, jobs, repository, commit, runId, version }) {
  const tag = stableDesktopTagForVersion(version)
  assert.ok(tag)
  classifyDesktopReleaseMetadata({ version, eventName: 'push', ref: `refs/tags/${tag}` })
  assert.match(runId, /^[1-9]\d*$/u)
  assert.match(commit, /^[a-f0-9]{40}$/u)
  assert.equal(String(run.id), runId)
  assert.equal(run.path, '.github/workflows/desktop-three-platform-release.yml')
  assert.equal(run.head_repository.full_name, repository)
  assert.equal(run.head_branch, 'main')
  assert.equal(run.head_sha, commit, 'Preflight must match the existing release tag')
  assert.equal(run.event, 'workflow_dispatch')
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success')
  const attempt = run.run_attempt
  assert.ok(Number.isSafeInteger(attempt) && attempt > 0)
  for (const name of [...nativePlatforms, 'verify-artifacts']) {
    const matches = jobs.filter(job => job.name === name)
    assert.equal(matches.length, 1, `${name}: expected one preflight job`)
    const [job] = matches
    assert.equal(job.status, 'completed')
    assert.equal(job.conclusion, 'success', `${name}: preflight job must succeed`)
    assert.equal(job.run_id, run.id)
    assert.equal(job.run_attempt, attempt)
    assert.equal(job.head_sha, commit)
  }
  return { commit, attempt }
}

export async function prepareVerifiedReleaseAssets({ nativeDirectory, qaDirectory, outputDirectory, version, commit, runId, attempt }) {
  const receipt = await readJson(join(qaDirectory, preflightFile))
  assert.equal(receipt.schemaVersion, 1)
  assert.equal(receipt.kind, 'desktop-three-platform-preflight')
  assert.equal(receipt.status, 'passed')
  assert.equal(receipt.version, version)
  assert.equal(receipt.sourceCommit, commit)
  assert.equal(receipt.runId, runId)
  assert.equal(receipt.runAttempt, String(attempt))
  assert.equal(receipt.eventName, 'workflow_dispatch')
  assert.equal(receipt.ref, 'refs/heads/main')
  assert.equal(receipt.publish, false)
  for (const platform of nativePlatforms) assert.equal(receipt.nativeJobs[platform], 'success')

  const checksums = await readFile(join(qaDirectory, combinedChecksumFile))
  await prepareNativeReleaseAssets(nativeDirectory, version, commit, { outputDirectory, preflight: { receipt, checksums } })
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [mode, first, second, outputDirectory] = process.argv.slice(2)
  const { GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output, PREFLIGHT_RUN_ID: runId,
    PREFLIGHT_ATTEMPT: attempt, RELEASE_COMMIT: commit, RELEASE_VERSION: version } = process.env
  if (mode === 'source') {
    const run = await readJson(first)
    const { jobs } = await readJson(second)
    const source = validatePromotionSource({ run, jobs, repository, commit, runId, version })
    await appendFile(output, `commit=${source.commit}\nattempt=${source.attempt}\n`, 'utf8')
    console.log(`Selected successful preflight ${runId} attempt ${source.attempt} for ${source.commit}`)
  } else {
    assert.equal(mode, 'assets')
    await prepareVerifiedReleaseAssets({ nativeDirectory: first, qaDirectory: second, outputDirectory, version, commit, runId, attempt })
    console.log(`Verified the complete release asset set against preflight ${runId} attempt ${attempt}`)
  }
}
