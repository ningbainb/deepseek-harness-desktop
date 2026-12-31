import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import YAML from 'yaml'
import { stableDesktopTagForVersion } from '../src/desktop-release-version.mjs'
import { installedUpdaterVersions } from '../scripts/verify-release-installer.mjs'

const repoRoot = join(import.meta.dirname, '..', '..', '..')
const workflowPath = join(repoRoot, '.github', 'workflows', 'desktop-three-platform-release.yml')

test('Desktop 9.1 uses the stable updater tag and keeps the previous compatibility release for Setup QA', async () => {
  const desktop = YAML.parse(await readFile(workflowPath, 'utf8'))
  const stable = stableDesktopTagForVersion('9.1.0')
  assert.equal(stable, 'desktop-v9.1.0')
  assert.equal(stableDesktopTagForVersion('9.0.0'), 'desktop-v9.0.0')
  assert.equal(stableDesktopTagForVersion('8.0.4'), 'desktop-v8.0.4')
  assert.equal(stableDesktopTagForVersion('8.0.3'), 'desktop-v8.0.3')
  assert.equal(stableDesktopTagForVersion('8.0.2'), 'desktop-v8.0.2')
  assert.ok(!desktop.on.push.tags.includes('!' + stable))
  const tag = stableDesktopTagForVersion('8.0.0')
  assert.equal(tag, 'desktop-v8.0.0')
  assert.ok(desktop.on.push.tags.includes('desktop-v*'))
  assert.ok(!desktop.on.push.tags.includes('!' + tag))
  const setup = desktop.jobs['windows-setup-upgrade']
  assert.deepEqual(installedUpdaterVersions, ['6.0.0', '6.1.0', '6.2.0', '6.2.1', '6.2.2', '7.0.0', '8.0.0', '8.0.1', '8.0.2', '8.0.3', '8.0.4', '9.0.0'])
  for (const version of installedUpdaterVersions) assert.ok(setup.strategy.matrix.previous.includes(version))
  assert.ok(desktop.jobs.windows.needs.includes('windows-setup-upgrade'))
  assert.ok(desktop.jobs['verify-artifacts'].needs.includes('windows'))
})

test('the Desktop 7.0.0 tag triggers the native workflow and excludes npm publication', async () => {
  const desktop = YAML.parse(await readFile(workflowPath, 'utf8'))
  const npm = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'))
  const tag = stableDesktopTagForVersion('7.0.0')
  assert.ok(desktop.on.push.tags.includes(tag))
  assert.deepEqual(npm.on.push.tags, ['v*', `!${tag}`])
})

test('Windows Setup diagnostics accepts the canonical tag of the failed release', async () => {
  const workflow = await readFile(join(repoRoot, '.github', 'workflows', 'windows-setup-diagnostics.yml'), 'utf8')
  assert.match(workflow, /stableDesktopTagForVersion\(process\.argv\[1\]\)/u)
  assert.match(workflow, /\$run\.head_branch -ceq \$releaseTag/u)
})

test('macOS and Linux run all three document scenarios against the packaged executable', async () => {
  const { jobs } = YAML.parse(await readFile(workflowPath, 'utf8'))
  for (const platform of ['macos', 'linux']) {
    const prefix = platform === 'linux' ? 'xvfb-run -a ' : ''
    const command = prefix + 'node apps/dsh-desktop/scripts/verify-scanned-pdf.mjs'
    const runs = jobs[platform].steps.flatMap(step => (step.run ?? '').trim().split(/\r?\n/u)
      .filter(line => line.includes('scripts/verify-scanned-pdf.mjs'))
      .map(line => ({ line, executable: step.env?.DSH_DESKTOP_E2E_EXECUTABLE })))
    assert.deepEqual(runs.map(item => item.line).sort(), [command, command + ' --pdf-attachment-only', command + ' --workbook-read-only'])
    for (const run of runs) assert.ok(run.executable?.includes('/apps/dsh-desktop/dist/'), `${platform} needs a packaged executable`)
  }
})

test('Windows CI prepares confined native storage in its own step before verification', async () => {
  const workflow = YAML.parse(await readFile(workflowPath, 'utf8'))
  const steps = workflow.jobs['windows-build'].steps
  const prepare = steps.findIndex(step => step.run?.trim() === 'node apps/dsh-desktop/scripts/prepare-native-fixture-storage.mjs')
  const verify = steps.findIndex(step => step.run?.trim() === 'pnpm verify')
  assert.ok(prepare >= 0 && prepare < verify, 'GITHUB_ENV must be prepared in a preceding step')
  assert.equal(steps[prepare].shell, 'pwsh')
  for (const jobName of ['windows-setup-upgrade', 'windows-e2e']) {
    const jobSteps = workflow.jobs[jobName].steps
    const jobPrepare = jobSteps.findIndex(step => step.run?.trim() === 'node apps/dsh-desktop/scripts/prepare-native-fixture-storage.mjs')
    assert.ok(jobPrepare >= 0, `${jobName} must prepare confined native storage before running Windows binaries`)
    assert.equal(jobSteps[jobPrepare].shell, 'pwsh')
  }
})

test('native installer cancellation runs after confined storage and before complete verification', async () => {
  const steps = YAML.parse(await readFile(workflowPath, 'utf8')).jobs['windows-build'].steps
  const prepare = steps.findIndex(step => step.run?.trim() === 'node apps/dsh-desktop/scripts/prepare-native-fixture-storage.mjs')
  const installer = steps.findIndex(step => step.run?.trim() === 'node --test apps/dsh-desktop/test/installer-hardening-native.test.mjs')
  const verify = steps.findIndex(step => step.run?.trim() === 'pnpm verify')
  assert.ok(prepare >= 0 && installer > prepare && verify > installer)
})

test('native QA uploads only result directories and preserves existing acceptance evidence', async () => {
  const workflow = YAML.parse(await readFile(workflowPath, 'utf8'))
  const step = workflow.jobs['windows-e2e'].steps.find(step => step.with?.name === 'desktop-native-qa-${{ needs.metadata.outputs.version }}-windows-x64-shard-${{ matrix.shard }}')
  assert.ok(step, 'native source and companion evidence needs its own artifact')
  assert.equal(step.if, 'always()')
  assert.equal(step.with['include-hidden-files'], true)
  assert.deepEqual(step.with.path.trim().split(/\r?\n/u), [
    '${{ runner.temp }}/dsh-native-fixtures/dsh-release-plugins-results/**',
    '${{ runner.temp }}/dsh-native-fixtures/dsh-sidebar-footer-results/**',
    '${{ runner.temp }}/dsh-native-fixtures/dsh-pet-clearance-results-*/**',
    '${{ runner.temp }}/dsh-native-fixtures/dsh-packaged-release-browser-results/**',
    '${{ runner.temp }}/dsh-native-fixtures/dsh-dafeiyu-clearance-results-*/**',
  ])
  assert.ok(workflow.jobs['windows-e2e'].steps.some(step => step.with?.name === 'desktop-qa-${{ needs.metadata.outputs.version }}-windows-x64-shard-${{ matrix.shard }}'))
})

test('all Windows-only geometry fixtures use the shared storage boundary before writing output', async () => {
  for (const [name, outputCall] of [
    ['verify-release-plugins.mjs', 'await mkdir(output'],
    ['verify-sidebar-footer.mjs', 'await mkdir(output'],
    ['pet-composer-clearance-fixture.mjs', 'await mkdtemp'],
  ]) {
    const source = await readFile(join(import.meta.dirname, '..', 'scripts', name), 'utf8')
    assert.match(source, /import \{ assertNativeFixtureStorage \} from '\.\/native-fixture-storage\.mjs'/u)
    assert.ok(source.indexOf('await assertNativeFixtureStorage(') < source.indexOf(outputCall), `${name} must validate storage before making output`)
    assert.doesNotMatch(source, /assert\.equal\(resolve\(tmpdir\(\)\)\.slice|assert\.match\(tmpdir\(\),/u)
  }
})

test('three-platform release delegates the stable updater channel to the Windows packer once', async () => {
  const workflow = await readFile(workflowPath, 'utf8')

  assert.match(workflow, /^\s*- run: pnpm --filter @ningbainb\/dsh-desktop pack:win\s*$/mu)
  assert.doesNotMatch(workflow, /pack:win[^\n]*--config\.publish\.channel/u)
  assert.match(workflow, /DSH_DESKTOP_UPDATE_CHANNEL: stable/u)
})

test('packaged Windows regression stops when any native validation command fails', async () => {
  const workflow = YAML.parse(await readFile(workflowPath, 'utf8'))
  const regression = workflow.jobs['windows-e2e'].steps.find(step => step.name === 'Run packaged Windows regression')?.run ?? ''

  assert.match(regression, /\$ErrorActionPreference = 'Stop'/u)
  assert.match(regression, /\$PSNativeCommandUseErrorActionPreference = \$true/u)
  assert.match(regression, /test:regression:e2e:full/u)
})

test('publication verifies each native checksum receipt before generating the combined receipt', async context => {
  for (const receipt of ['SHA256SUMS.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt']) {
    const state = await releaseFixture(context, 'publish')
    const manifest = await readFile(join(state.directory, 'release-manifest.json'))
    const altered = state.receipts[receipt].replace(/^[a-f0-9]{64}/u, '0'.repeat(64))
    await writeFile(join(state.directory, receipt), altered)
    const result = state.run()
    assert.notEqual(result.status, 0, result.stdout)
    assert.match(result.stderr, /checksum/u)
    assert.deepEqual(await readFile(join(state.directory, 'release-manifest.json')), manifest)
    await assert.rejects(readFile(join(state.output, 'SHA256SUMS-windows.txt')), { code: 'ENOENT' })
  }
})

test('Windows release runs physical Setup acceptance and a checksum-pinned previous stable upgrade', async () => {
  const parsed = YAML.parse(await readFile(workflowPath, 'utf8'))
  const setupJob = parsed.jobs['windows-setup-upgrade']
  assert.ok(setupJob.needs.includes('windows-build'), 'windows-setup-upgrade must run after windows-build')
  assert.ok(parsed.jobs['windows-build'].steps.some(step => step.run?.includes('pack:win')))
  assert.deepEqual(setupJob.strategy.matrix.previous, ['5.3.5', '5.5.0', '5.6.0', '6.0.0', '6.1.0', '6.2.0', '6.2.1', '6.2.2', '7.0.0', '8.0.0', '8.0.1', '8.0.2', '8.0.3', '8.0.4', '9.0.0'])
  const previousAssets = setupJob.steps.find(step => step.id === 'previous-assets')
  const setup = setupJob.steps.find(step => step.name === 'Verify production Setup on the disposable Windows Runner')
  assert.ok(setupJob.steps.indexOf(previousAssets) < setupJob.steps.indexOf(setup))
  assert.equal(previousAssets.run, 'node scripts/desktop-release-metadata.mjs --assets $env:PREVIOUS_VERSION')
  assert.equal(previousAssets.env.PREVIOUS_VERSION, '${{ matrix.previous }}')
  assert.equal(setup.env.DSH_DESKTOP_PREVIOUS_SETUP, '${{ fromJSON(steps.previous-assets.outputs.assets).win32.installer }}')
  const setupRun = setup.run
  assert.match(setupRun, /gh release download "desktop-v\$previous"[^\n]*--pattern SHA256SUMS\.txt/u)
  assert.match(setupRun, /node apps\/dsh-desktop\/scripts\/verify-release-installer\.mjs/u)
})

test('failed Windows candidates retain diagnostics without entering the publication artifact set', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const diagnostics = workflow.slice(workflow.indexOf('      - name: Preserve failed Windows candidate diagnostics'), workflow.indexOf('  windows-setup-upgrade:'))
  assert.match(diagnostics, /if: failure\(\)/u)
  assert.match(diagnostics, /include-hidden-files: true/u)
  assert.match(diagnostics, /name: desktop-debug-\$\{\{ needs\.metadata\.outputs\.version \}\}-windows-x64/u)
  assert.match(diagnostics, /\.tmp\/release-qa\/\*\*/u)
  assert.ok(diagnostics.includes('apps/dsh-desktop/dist/${{ fromJSON(needs.metadata.outputs.assets).win32.diagnosticInstallerGlob }}'))
  const publication = workflow.slice(workflow.lastIndexOf('  publish:'))
  assert.match(publication, /pattern: desktop-\$\{\{ needs\.metadata\.outputs\.version \}\}-\*/u)
  assert.doesNotMatch(publication, /desktop-debug/u)
})

test('Windows release tests clean install and emits unique receipts for every selected stable installer', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const setup = workflow.slice(workflow.indexOf('- name: Verify production Setup on the disposable Windows Runner'), workflow.indexOf('- name: Preserve Windows setup acceptance evidence'))
  assert.ok(setup.includes("$env:DSH_DESKTOP_PREVIOUS_RELEASE_VERSION = '${{ matrix.previous }}'"))
  assert.ok(setup.includes('gh release download "desktop-v$previous" --repo ningbainb/deepseek-harness-desktop --pattern $env:DSH_DESKTOP_PREVIOUS_SETUP --pattern SHA256SUMS.txt'))
  assert.ok(setup.includes('setup-from-$previous.json'))
  assert.ok(workflow.includes('windows-x64-setup-${{ matrix.previous }}'))
  assert.equal(setup.match(/^ +node apps\/dsh-desktop\/scripts\/verify-release-installer\.mjs\s*$/gmu)?.length, 1)
})

test('Windows acceptance receipts survive successful runs and remain separate from public assets', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  const start = workflow.indexOf('      - name: Preserve Windows acceptance evidence')
  assert.ok(start > 0)
  const evidence = workflow.slice(start, workflow.indexOf('      - name: Preserve native source and companion evidence', start))
  assert.match(evidence, /if: always\(\)/u)
  assert.match(evidence, /name: desktop-qa-\$\{\{ needs\.metadata\.outputs\.version \}\}-windows-x64-shard-\$\{\{ matrix\.shard \}\}/u)
  assert.match(evidence, /include-hidden-files: true/u)
  assert.match(evidence, /\.tmp\/release-qa\/\*\*/u)
  const publication = workflow.slice(workflow.lastIndexOf('  publish:'))
  assert.match(publication, /pattern: desktop-\$\{\{ needs\.metadata\.outputs\.version \}\}-\*/u)
  assert.doesNotMatch(publication, /desktop-qa/u)
})

test('workflow metadata uses the functional classifier and Windows regression fans out across 8 packaged shards', async () => {
  const workflow = YAML.parse(await readFile(workflowPath, 'utf8'))
  const metadata = workflow.jobs.metadata.steps.find(step => step.id === 'meta')
  assert.equal(metadata.run.trim(), 'node scripts/desktop-release-metadata.mjs')
  assert.equal(workflow.jobs['windows-build'].steps.some(step => step.run?.startsWith('pnpm desktop:regression:e2e')), false)
  const candidate = workflow.jobs['windows-build'].steps.find(step => step.name === 'Upload built Windows candidate for parallel verification')
  assert.equal(candidate.with['include-hidden-files'], true, 'unpacked Runtime dependencies include dotfiles')
  assert.deepEqual(workflow.jobs['windows-e2e'].strategy.matrix.shard, [1, 2, 3, 4, 5, 6, 7, 8])
  const regression = workflow.jobs['windows-e2e'].steps.find(step => step.name === 'Run packaged Windows regression')
  assert.match(regression?.run ?? '', /test:regression:e2e:full\s+--shard=\$\{\{ matrix\.shard \}\}\/8\s+--retry-flaky=1\s+--collect-failures/u)
  assert.deepEqual(workflow.jobs.windows.needs, ['metadata', 'windows-build', 'windows-setup-upgrade', 'windows-e2e'])
})

test('native artifact verification runs on dispatch and publication depends on its success', async () => {
  const workflow = YAML.parse(await readFile(workflowPath, 'utf8'))
  const verification = workflow.jobs['verify-artifacts']
  assert.ok(verification, 'nonpublishing candidates must also verify the complete native artifact set')
  assert.deepEqual(verification.needs, ['metadata', 'windows', 'macos', 'linux'])
  assert.equal(verification.if, undefined, 'artifact verification must not depend on publish=true')
  assert.equal(verification.permissions.contents, 'read')
  assert.equal(workflow.permissions.contents, 'read')
  const download = verification.steps.find(step => step.uses === 'actions/download-artifact@v4')
  assert.equal(download.with.pattern, 'desktop-${{ needs.metadata.outputs.version }}-*')
  assert.equal(download.with['merge-multiple'], true)
  const upload = verification.steps.find(step => step.uses === 'actions/upload-artifact@v4')
  assert.equal(upload.with.name, 'desktop-qa-${{ needs.metadata.outputs.version }}-three-platform')
  assert.equal(upload.with['if-no-files-found'], 'error')
  for (const file of ['preflight-receipt.json', 'SHA256SUMS-windows.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt', 'SHA256SUMS.txt', 'release-manifest.json']) {
    assert.ok(upload.with.path.split('\n').includes(`preflight-assets/${file}`), `${file} must survive as QA evidence`)
  }
  const publication = workflow.jobs.publish
  assert.deepEqual(publication.needs, ['metadata', 'windows', 'macos', 'linux', 'verify-artifacts'])
  assert.match(publication.if, /github\.event_name == 'push'/u)
  assert.match(publication.if, /needs\.metadata\.outputs\.publish == 'true'/u)
  assert.match(publication.if, /needs\.verify-artifacts\.result == 'success'/u)
  assert.equal(publication.permissions.contents, 'write')
  const publishing = publication.steps.find(step => step.uses === 'softprops/action-gh-release@v2')
  assert.equal(publishing.with.overwrite_files, false)
  const verifyNative = publication.steps.findIndex(step => step.run?.includes('finalize-three-platform-receipts.mjs'))
  assert.ok(verifyNative >= 0 && verifyNative < publication.steps.indexOf(publishing))
})

test('verified promotion downloads the exact preflight assets and publishes the tagged notes after verification', async () => {
  const { jobs, on } = YAML.parse(await readFile(workflowPath, 'utf8'))
  assert.equal(on.workflow_dispatch.inputs.verified_run.type, 'string')
  for (const platform of ['windows', 'macos', 'linux']) {
    assert.equal(jobs[platform].if, "github.event_name != 'workflow_dispatch' || inputs.verified_run == ''")
  }
  const promotion = jobs['promote-verified']
  assert.match(promotion.if, /github\.ref == 'refs\/heads\/main' && inputs\.verified_run != ''/u)
  const selection = promotion.steps.findIndex(step => step.id === 'preflight')
  const downloads = promotion.steps.filter(step => step.uses === 'actions/download-artifact@v4')
  assert.equal(downloads.length, 2)
  assert.ok(downloads.every(step => promotion.steps.indexOf(step) > selection && step.with['run-id'] === '${{ inputs.verified_run }}'))
  const verification = promotion.steps.findIndex(step => step.run?.includes('validate-three-platform-promotion.mjs assets'))
  const publication = promotion.steps.find(step => step.uses === 'softprops/action-gh-release@v2')
  assert.ok(verification > promotion.steps.indexOf(downloads[1]) && verification < promotion.steps.indexOf(publication))
  assert.deepEqual(downloads.map(step => step.with.path), ['native-assets', 'preflight-qa'])
  assert.equal(promotion.steps[verification].run, 'node scripts/validate-three-platform-promotion.mjs assets native-assets preflight-qa release-assets')
  assert.equal(publication.with.files, 'release-assets/*')
  assert.equal(publication.with.body_path, 'verified-release-source/docs/launch/release-notes.md')
  assert.equal(publication.with.overwrite_files, false)
})

test('the 7.0.0 compatibility release reuses verified artifacts and publishes only after validating the draft', async () => {
  const { jobs, on } = YAML.parse(await readFile(workflowPath, 'utf8'))
  assert.equal(on.workflow_dispatch.inputs.compatibility_700.type, 'boolean')
  assert.ok(on.push.tags.includes('!desktop-v7.0.0'))
  const steps = jobs['promote-verified'].steps
  const verification = steps.findIndex(step => step.run?.includes('validate-three-platform-promotion.mjs assets'))
  const canonical = steps.find(step => step.uses === 'softprops/action-gh-release@v2')
  const compatibility = steps.find(step => step.name === 'Publish the verified 7.0.0 compatibility release')
  assert.ok(verification >= 0 && steps.indexOf(compatibility) > verification)
  assert.equal(canonical.if, '${{ !inputs.compatibility_700 }}')
  assert.equal(compatibility.if, 'inputs.compatibility_700')
  assert.match(compatibility.run, /gh release create .*--draft --verify-tag/u)
  assert.match(compatibility.run, /gh release edit .*--draft=false --latest/u)
  assert.ok(compatibility.run.indexOf('verify_assets "$draft_id"') < compatibility.run.indexOf('gh release edit'))
})

const artifactNames = [
  'DeepSeek-Harness-Desktop-Setup-5.2.0-x64.exe',
  'DeepSeek-Harness-Desktop-5.2.0-arm64.dmg',
  'DeepSeek-Harness-Desktop-5.2.0-arm64.zip',
  'DeepSeek-Harness-Desktop-5.2.0-amd64.deb',
]
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

async function releaseFixture(context, jobName = 'verify-artifacts') {
  const { jobs } = YAML.parse(await readFile(workflowPath, 'utf8'))
  const job = jobs[jobName]
  const step = job.steps.find(step => step.run?.startsWith('node scripts/finalize-three-platform-receipts.mjs '))
  assert.ok(step, `${jobName} must run the native artifact verifier`)
  const [, script, mode, target, versionArg, output] = step.run.trim().split(/\s+/u)
  assert.equal(versionArg, '"$DSH_DESKTOP_VERSION"')
  const download = job.steps.find(step => step.uses === 'actions/download-artifact@v4')
  assert.equal(target, download.with.path)
  assert.equal(output, jobName === 'verify-artifacts' ? 'preflight-assets' : 'release-assets')
  assert.notEqual(target, output)
  assert.ok(job.steps.indexOf(download) < job.steps.indexOf(step))
  const root = await mkdtemp(join(tmpdir(), 'workflow-native-artifacts-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, target)
  await mkdir(directory)
  const files = artifactNames.map((file, index) => ({ file, bytes: Buffer.from(`synthetic installation asset ${index}\n`) }))
  for (const { file, bytes } of files) await writeFile(join(directory, file), bytes)
  const sums = rows => rows.map(({ file, bytes }) => `${digest(bytes)}  ${file}\n`).join('')
  const receipts = {
    'SHA256SUMS.txt': sums(files.slice(0, 1)),
    'SHA256SUMS-macos.txt': sums(files.slice(1, 3)),
    'SHA256SUMS-linux.txt': sums(files.slice(3, 5)),
  }
  for (const [file, content] of Object.entries(receipts)) await writeFile(join(directory, file), content)
  const feed = 'version: 5.2.0\n'
  const blockmap = files[0].file + '.blockmap'
  const manifest = { schemaVersion: 1, version: '5.2.0', channel: 'stable', files: [
    { file: files[0].file, size: files[0].bytes.length, sha256: digest(files[0].bytes), signature: { status: 'unsigned' } },
    ...[['SHA256SUMS.txt', receipts['SHA256SUMS.txt']], ['latest.yml', feed], [blockmap, 'blockmap']]
      .map(([file, bytes]) => ({ file, size: Buffer.byteLength(bytes), sha256: digest(bytes), signature: { status: 'not-applicable' } })),
  ] }
  await writeFile(join(directory, 'release-manifest.json'), JSON.stringify(manifest))
  const env = {
    ...process.env,
    DSH_DESKTOP_VERSION: '5.2.0', DSH_DESKTOP_PUBLISH: 'false',
    DSH_DESKTOP_NATIVE_RESULTS: JSON.stringify({ windows: { result: 'success' }, macos: { result: 'success' }, linux: { result: 'success' } }),
    GITHUB_SHA: '1234567890123456789012345678901234567890', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/tags/desktop-v5.2.0', GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '2',
  }
  await Promise.all([
    writeFile(join(directory, 'latest.yml'), feed),
    writeFile(join(directory, blockmap), 'blockmap'),
    ...[['distribution-artifacts-macos-arm64.json', files.slice(1, 3)], ['distribution-artifacts-linux-x64.json', files.slice(3)]]
      .map(([file, assets]) => writeFile(join(directory, file), JSON.stringify({ sourceCommit: env.GITHUB_SHA,
        version: env.DSH_DESKTOP_VERSION, files: assets.map(({ file, bytes }) => ({ file, size: bytes.length, sha256: digest(bytes) })) }))),
  ])
  return { directory, output: join(root, output), files, receipts, manifest, env,
    run: () => spawnSync(process.execPath, [join(repoRoot, script), mode, target, env.DSH_DESKTOP_VERSION, output],
      { cwd: root, env, encoding: 'utf8', windowsHide: true }),
  }
}

test('dispatch verifies three user installers and the internal macOS updater ZIP at the exact run without publishing', async context => {
  const state = await releaseFixture(context)
  const result = state.run()
  assert.equal(result.status, 0, result.stderr)
  const receipt = JSON.parse(await readFile(join(state.output, 'preflight-receipt.json'), 'utf8'))
  assert.equal(receipt.status, 'passed')
  assert.equal(receipt.version, '5.2.0')
  assert.equal(receipt.publish, false)
  assert.equal(receipt.eventName, 'workflow_dispatch')
  assert.equal(receipt.ref, 'refs/tags/desktop-v5.2.0')
  assert.equal(receipt.sourceCommit, state.env.GITHUB_SHA)
  assert.equal(receipt.runId, '12345')
  assert.equal(receipt.runAttempt, '2')
  assert.deepEqual(receipt.nativeJobs, { windows: 'success', macos: 'success', linux: 'success' })
  assert.deepEqual(receipt.files, state.files.map(({ file, bytes }) => ({ file, size: bytes.length, sha256: digest(bytes) })))
  assert.deepEqual(receipt.userInstallers, [artifactNames[0], artifactNames[1], artifactNames[3]])
  assert.deepEqual(receipt.internalUpdaterFiles, [artifactNames[2]])
  assert.deepEqual(receipt.nativeReceipts.map(row => row.file), ['SHA256SUMS-windows.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt'])
  assert.equal(await readFile(join(state.output, 'SHA256SUMS-windows.txt'), 'utf8'), state.receipts['SHA256SUMS.txt'])
  for (const file of ['SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt']) {
    assert.equal(await readFile(join(state.output, file), 'utf8'), state.receipts[file])
  }
  const combined = await readFile(join(state.output, 'SHA256SUMS.txt'))
  const manifest = JSON.parse(await readFile(join(state.output, 'release-manifest.json'), 'utf8'))
  assert.deepEqual(manifest.files[0], state.manifest.files[0], 'preflight must preserve Windows installer evidence')
  assert.equal(manifest.files[1].sha256, digest(combined))
  assert.equal(manifest.files[1].size, combined.length)
  assert.equal(receipt.combinedChecksums.sha256, digest(combined))
  assert.equal(receipt.releaseManifest.sha256, digest(await readFile(join(state.output, 'release-manifest.json'))))
  assert.equal(await readFile(join(state.directory, 'SHA256SUMS.txt'), 'utf8'), state.receipts['SHA256SUMS.txt'])
})

for (const file of artifactNames) {
  for (const mutation of ['missing', 'tampered']) {
    test(`preflight refuses a ${mutation} native installation asset: ${file}`, async context => {
      const state = await releaseFixture(context)
      if (mutation === 'missing') await rm(join(state.directory, file))
      else await writeFile(join(state.directory, file), 'tampered native asset')
      const result = state.run()
      assert.notEqual(result.status, 0, result.stdout)
      assert.match(result.stderr, /checksum|missing|ENOENT/iu)
      await assert.rejects(readFile(join(state.output, 'preflight-receipt.json')), { code: 'ENOENT' })
    })
  }
}

for (const receiptFile of ['SHA256SUMS.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux.txt']) {
  test(`preflight refuses an altered original native receipt: ${receiptFile}`, async context => {
    const state = await releaseFixture(context)
    await writeFile(join(state.directory, receiptFile), state.receipts[receiptFile].replace(/^[a-f0-9]{64}/u, '0'.repeat(64)))
    const result = state.run()
    assert.notEqual(result.status, 0, result.stdout)
    assert.match(result.stderr, /checksum/iu)
    await assert.rejects(readFile(join(state.output, 'preflight-receipt.json')), { code: 'ENOENT' })
  })
}

for (const mutation of ['duplicate-checksum', 'unexpected-checksum', 'malformed-checksum', 'wrong-manifest-version', 'tampered-manifest', 'failed-native-job']) {
  test(`preflight refuses ${mutation} instead of writing a successful QA receipt`, async context => {
    const state = await releaseFixture(context)
    if (mutation === 'duplicate-checksum') await writeFile(join(state.directory, 'SHA256SUMS.txt'), state.receipts['SHA256SUMS.txt'].repeat(2))
    if (mutation === 'unexpected-checksum') await writeFile(join(state.directory, 'SHA256SUMS.txt'), `${digest(state.files[0].bytes)}  unexpected.exe\n`)
    if (mutation === 'malformed-checksum') await writeFile(join(state.directory, 'SHA256SUMS.txt'), state.receipts['SHA256SUMS.txt'].replace('  ', ' '))
    if (mutation === 'wrong-manifest-version') {
      state.manifest.version = '5.1.0'
      await writeFile(join(state.directory, 'release-manifest.json'), JSON.stringify(state.manifest))
    }
    if (mutation === 'tampered-manifest') {
      state.manifest.files[0].sha256 = '0'.repeat(64)
      await writeFile(join(state.directory, 'release-manifest.json'), JSON.stringify(state.manifest))
    }
    if (mutation === 'failed-native-job') state.env.DSH_DESKTOP_NATIVE_RESULTS = JSON.stringify({ windows: { result: 'success' }, macos: { result: 'failure' }, linux: { result: 'success' } })
    const result = state.run()
    assert.notEqual(result.status, 0, result.stdout)
    assert.match(result.stderr, /checksum|version|native|success|5\.1\.0/iu)
    await assert.rejects(readFile(join(state.output, 'preflight-receipt.json')), { code: 'ENOENT' })
  })
}

test('native Preview jobs run shared packer tests before invoking the native builder', async () => {
  for (const [system, target] of [['macos', 'mac'], ['linux', 'linux']]) {
    const workflow = join(repoRoot, '.github', 'workflows', system + '-preview.yml')
    const { steps } = YAML.parse(await readFile(workflow, 'utf8')).jobs.build
    const check = steps.findIndex(step => step.run?.includes('apps/dsh-desktop/test/package-command.test.mjs'))
    const build = steps.findIndex(step => step.run?.trim().endsWith('pack:' + target))
    assert.ok(check >= 0 && check < build, system + ' must validate the shared packer before packaging')
    assert.ok(steps[check].run.includes('apps/dsh-desktop/test/package-' + target + '.test.mjs'))
  }
})
