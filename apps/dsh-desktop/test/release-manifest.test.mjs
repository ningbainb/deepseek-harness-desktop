import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fsPromises, { copyFile, mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parse } from 'yaml'

import {
  collectReleaseArtifactNames,
  collectWindowsExecutablePaths,
  defaultReleaseChannel,
  defaultReleaseMetadata,
  verifyReleaseManifest,
  writeReleaseMetadata,
  verifyWindowsExecutableSignatures,
  verifyWindowsSignature,
} from '../src/release-manifest.mjs'
import { assertSigningConfiguration, releaseSigningConfiguration } from '../src/release-signing.mjs'

const appDirectory = join(dirname(fileURLToPath(import.meta.url)), '..')

const metadata = {
  version: '3.0.0',
  channel: 'stable',
  runtime: { version: '0.1.0-rc.7', integrity: 'sha512-runtime' },
  provider: 'dsh-cli-provider-v1',
  desktopApi: '1.2.0',
  presetSchema: 'dshpreset-v1',
  taskSchema: 3,
  matrixArtifact: 'apps/dsh-desktop/runtime-support/supported-runtimes.json',
}

function updaterSha512(content) {
  return createHash('sha512').update(content).digest('base64')
}

async function writeReleaseFiles(directory, {
  version = '3.0.0',
  updateMetadataFile = 'latest.yml',
  installerContent = 'installer bytes',
} = {}) {
  const installer = `DeepSeek-Harness-Desktop-Setup-${version}-x64.exe`
  await writeFile(join(directory, installer), installerContent)
  await writeFile(join(directory, `${installer}.blockmap`), 'blockmap bytes')
  await writeFile(join(directory, updateMetadataFile), [
    `version: ${version}`,
    `path: ${installer}`,
    `sha512: ${updaterSha512(installerContent)}`,
    '',
  ].join('\n'))
  return installer
}

const validSignature = async () => ({
  status: 'valid',
  signer: 'CN=DeepSeek Harness Desktop Test',
  timestamp: 'CN=Test Timestamp Authority',
})

async function publishFixtureManifest(directory, releaseMetadata = metadata) {
  const { manifestPath } = await writeReleaseMetadata({ directory, metadata: releaseMetadata, signatureVerifier: validSignature })
  return JSON.parse(await readFile(manifestPath, 'utf8'))
}

test('release manifest hashes every publishable artifact and retains release compatibility evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-manifest-'))
  try {
    const installer = await writeReleaseFiles(directory)
    const finalManifest = await publishFixtureManifest(directory)

    assert.equal(finalManifest.schemaVersion, 1)
    assert.equal(finalManifest.version, '3.0.0')
    assert.equal(finalManifest.channel, 'stable')
    assert.equal(finalManifest.runtime.version, '0.1.0-rc.7')
    assert.equal(finalManifest.provider, 'dsh-cli-provider-v1')
    assert.equal(finalManifest.files.length, 4)
    assert.deepEqual(finalManifest.files.find((entry) => entry.file === installer).signature, {
      status: 'valid',
      signer: 'CN=DeepSeek Harness Desktop Test',
      timestamp: 'CN=Test Timestamp Authority',
    })

    await verifyReleaseManifest({
      directory,
      manifest: finalManifest,
      requireSigning: true,
      signatureVerifier: validSignature,
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})


test('release manifest writer regenerates SHA256SUMS before writing the manifest', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-checksums-'))
  try {
    const installer = await writeReleaseFiles(directory)
    const { checksumPath } = await writeReleaseMetadata({ directory, metadata, signatureVerifier: validSignature })
    assert.equal(checksumPath, join(directory, 'SHA256SUMS.txt'))
    await writeFile(checksumPath, 'stale checksum')
    const manifest = await publishFixtureManifest(directory)
    const checksum = (await readFile(checksumPath, 'utf8')).trim()
    const expectedDigest = createHash('sha256').update(await readFile(join(directory, installer))).digest('hex')
    assert.equal(checksum, expectedDigest + '  ' + installer)

    await verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('release artifact collection rejects multiple setup installers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-multiple-installers-'))
  try {
    await writeReleaseFiles(directory)
    await writeFile(join(directory, 'DeepSeek-Harness-Desktop-Setup-3.0.1-x64.exe'), 'stale installer')
    await assert.rejects(
      collectReleaseArtifactNames(directory),
      /expected exactly one top-level Setup installer/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
test('release artifact collection rejects a bare unpacked application copied beside the installer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-bare-app-'))
  try {
    await writeReleaseFiles(directory)
    await writeFile(join(directory, 'DeepSeek Harness Desktop.exe'), 'incomplete unpacked application')
    await assert.rejects(
      collectReleaseArtifactNames(directory),
      /unexpected top-level Windows executable/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('release manifest verification rejects a changed artifact and a required unsigned build', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-manifest-tamper-'))
  try {
    const installer = await writeReleaseFiles(directory)
    const finalManifest = await publishFixtureManifest(directory)
    await writeFile(join(directory, installer), 'xnstaller bytes')
    await assert.rejects(
      verifyReleaseManifest({ directory, manifest: finalManifest, signatureVerifier: validSignature }),
      /sha256 mismatch/u,
    )
    await writeFile(join(directory, installer), 'installer bytes')
    await assert.rejects(
      verifyReleaseManifest({
        directory,
        manifest: finalManifest,
        requireSigning: true,
        signatureVerifier: async () => ({ status: 'unsigned' }),
      }),
      /signature verification failed/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('release manifest verification rejects a stale but syntactically valid updater SHA-512', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-manifest-updater-tamper-'))
  try {
    const installer = await writeReleaseFiles(directory)
    await writeFile(join(directory, 'latest.yml'), [
      'version: 3.0.0',
      `path: ${installer}`,
      `sha512: ${updaterSha512('other installer bytes')}`,
      '',
    ].join('\n'))
    const manifest = await publishFixtureManifest(directory)

    await assert.rejects(
      verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature }),
      /sha512 does not match/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('beta release manifests require beta updater metadata rather than stable metadata', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-manifest-beta-'))
  try {
    const betaMetadata = { ...metadata, version: '3.1.0-beta.1', channel: 'beta' }
    await writeReleaseFiles(directory, {
      version: betaMetadata.version,
      updateMetadataFile: 'beta.yml',
    })
    const manifest = await publishFixtureManifest(directory, betaMetadata)

    assert.ok(manifest.files.some((entry) => entry.file === 'beta.yml'))
    assert.ok(!manifest.files.some((entry) => entry.file === 'latest.yml'))
    await verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('signing configuration permits unsigned development but requires a certificate when requested', () => {
  assert.deepEqual(releaseSigningConfiguration({}), {
    required: false,
    configured: false,
    source: undefined,
  })
  assert.doesNotThrow(() => assertSigningConfiguration({}))
  assert.deepEqual(releaseSigningConfiguration({ REQUIRE_SIGNING: 'true', CSC_LINK: 'base64-certificate' }), {
    required: true,
    configured: true,
    source: 'CSC_LINK',
  })
  assert.throws(
    () => assertSigningConfiguration({ REQUIRE_SIGNING: 'true' }),
    /REQUIRE_SIGNING=true/u,
  )
})

test('Beta signing selection runs through a directory alias without dependencies and writes only a boolean', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-signing-policy-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const tools = join(directory, 'tools')
  const alias = join(directory, 'alias')
  await mkdir(tools)
  await symlink(tools, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const cli = join(alias, 'release-signing.mjs')
  await copyFile(new URL('../src/release-signing.mjs', import.meta.url), cli)
  const githubOutput = join(directory, 'github-output')
  const systemEnv = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
  const secret = 'synthetic-certificate-value'
  const fixtures = [
    [{ REQUIRE_SIGNING: 'true' }, false],
    [{ CSC_LINK: ' \t ', WIN_CSC_LINK: '', CSC_NAME: ' ', CSC_KEY_PASSWORD: secret }, false],
    [{ CSC_LINK: secret }, true],
    [{ WIN_CSC_LINK: secret, REQUIRE_SIGNING: 'false' }, true],
    [{ CSC_NAME: secret }, true],
  ]
  const expected = []
  for (const [env, required] of fixtures) {
    const result = spawnSync(process.execPath, [cli], {
      cwd: directory, encoding: 'utf8',
      env: { ...systemEnv, GITHUB_OUTPUT: githubOutput, ...env },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout + result.stderr, '')
    expected.push('required=' + required + '\n')
  }
  assert.equal(await readFile(githubOutput, 'utf8'), expected.join(''))
  const missingOutput = spawnSync(process.execPath, [cli], {
    cwd: directory, encoding: 'utf8', env: { ...systemEnv, CSC_LINK: secret },
  })
  assert.equal(missingOutput.status, 1)
  assert.match(missingOutput.stderr, /GITHUB_OUTPUT is required/u)
  assert.doesNotMatch(missingOutput.stdout + missingOutput.stderr, /synthetic-certificate-value/u)
})

test('Windows packaging honors the explicit signing policy passed by CI', () => {
  const cli = fileURLToPath(new URL('../src/release-manifest.mjs', import.meta.url))
  const systemEnv = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
  const fixture = 'synthetic-certificate-value'
  const check = (env) => spawnSync(process.execPath, [cli, '--assert-signing'], {
    cwd: appDirectory, encoding: 'utf8', env: { ...systemEnv, ...env },
  })

  const optional = check({ REQUIRE_SIGNING: '0', CSC_NAME: fixture })
  assert.equal(optional.status, 0, optional.stderr)
  assert.equal(optional.stdout.trim(), 'signing configuration: optional (CSC_NAME)')
  const required = check({ REQUIRE_SIGNING: '1', WIN_CSC_LINK: fixture })
  assert.equal(required.status, 0, required.stderr)
  assert.equal(required.stdout.trim(), 'signing configuration: required (WIN_CSC_LINK)')
  const missing = check({ REQUIRE_SIGNING: 'true', WIN_CSC_LINK: '  ' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /REQUIRE_SIGNING=true requires/u)
})

test('official Desktop tag releases require signing only when certificate material is configured', async () => {
  const desktopPackage = JSON.parse(await readFile(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  const workflow = await readFile(
    join(import.meta.dirname, '..', '..', '..', '.github', 'workflows', 'desktop-release.yml'),
    'utf8',
  )
  const { steps } = parse(workflow).jobs.build
  const policy = steps.find(step => step.id === 'signing')
  assert.equal(policy.run, 'node apps/dsh-desktop/src/release-signing.mjs')
  assert.deepEqual(policy.env, {
    CSC_LINK: '${{ secrets.CSC_LINK }}',
    WIN_CSC_LINK: '${{ secrets.WIN_CSC_LINK }}',
    CSC_NAME: '${{ vars.CSC_NAME }}',
  })
  const policyIndex = steps.indexOf(policy)
  const nodeSetup = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'))
  assert.ok(nodeSetup >= 0 && nodeSetup < policyIndex)
  assert.ok(policyIndex < steps.findIndex(step => step.run?.startsWith('pnpm install')))
  assert.deepEqual(steps
    .filter(step => step.env?.REQUIRE_SIGNING === '${{ steps.signing.outputs.required }}')
    .map(step => step.run.split(' ').at(-1)), ['pack:win', 'release:signatures:verify', 'release:manifest:verify'])
  assert.equal(steps.find(step => step.name === 'Package unsigned direct-start candidate').env.REQUIRE_SIGNING, 'false')
  assert.doesNotMatch(workflow, /REQUIRE_SIGNING: 'true'/u)
  assert.match(workflow, /pack:win/u)
  assert.doesNotMatch(workflow, /- name: Write checksums/u)
  assert.doesNotMatch(workflow, /- name: Write release manifest/u)
  assert.match(workflow, /- name: Write release notes with verified signing status/u)
  assert.match(workflow, /release-manifest\.json/u)
  assert.match(workflow, /\.signature\.status/u)
  assert.match(workflow, /body_path: apps\/dsh-desktop\/dist\/release-notes\.md/u)
  assert.match(workflow, /apps\/dsh-desktop\/dist\/\$\{\{ steps\.release\.outputs\.updater_channel \}\}\.yml/u)
  assert.doesNotMatch(workflow, /apps\/dsh-desktop\/dist\/\*\.yml/u)
  const unsignedCandidate = workflow.indexOf('- name: Package unsigned direct-start candidate')
  const directStartGate = workflow.indexOf('- name: Verify direct-start matrix before signing')
  const signedPackage = workflow.indexOf('- name: Package the selected release channel')
  assert.ok(unsignedCandidate >= 0 && unsignedCandidate < directStartGate && directStartGate < signedPackage)
  const packagedEnvironment = workflow.indexOf('- name: Select packaged executable for release verification')
  const packagedGate = workflow.indexOf('- name: Verify packaged directory picker')
  assert.ok(signedPackage < packagedEnvironment && packagedEnvironment < packagedGate,
    'every post-package gate must receive the freshly built executable')
  const environmentStep = workflow.slice(packagedEnvironment, packagedGate)
  assert.match(environmentStep, /Resolve-Path 'apps\/dsh-desktop\/dist\/win-unpacked\/DeepSeek Harness Desktop\.exe'/u)
  assert.match(environmentStep, /"DSH_DESKTOP_E2E_EXECUTABLE=\$packagedExecutable" \| Out-File -FilePath \$env:GITHUB_ENV/u,
    'a step-local PowerShell variable does not reach the shutdown verification step')
  assert.match(workflow, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/u)
  assert.equal(
    desktopPackage.scripts['test:fresh-relaunch:e2e'],
    'node scripts/verify-packaged-fresh-second-launch.mjs',
  )
  for (const releaseGate of [
    'test:directory-picker:e2e',
    'test:terminal:e2e',
    'test:window-chrome:e2e',
    'test:profile-reset:e2e',
    'test:update-shutdown:e2e',
    'test:direct-start-matrix:e2e',
    'test:fresh-relaunch:e2e',
    'verify-packaged-orphaned-managed-link.mjs',
  ]) {
    assert.equal(workflow.includes(releaseGate), true, `release workflow is missing ${releaseGate}`)
  }
})

test('default release metadata uses the packaged runtime support matrix reference', async () => {
  const resolved = await defaultReleaseMetadata({ channel: 'beta' })

  assert.equal(resolved.channel, 'beta')
  assert.equal(resolved.matrixArtifact, 'runtime-support/supported-runtimes.json')
  assert.match(resolved.runtime.integrity, /^sha512-/u)
  assert.equal(resolved.provider, 'dsh-cli-provider-v1')
})

test('release metadata defaults prereleases to beta without changing stable releases', () => {
  assert.equal(defaultReleaseChannel({ version: '4.0.0-rc.2' }), 'beta')
  assert.equal(defaultReleaseChannel({ version: '4.0.0' }), 'stable')
  assert.equal(defaultReleaseChannel({ version: '4.0.0-rc.2', configuredChannel: 'stable' }), 'stable')
})

test('Windows packaging gives electron-builder and the release manifest one explicit channel', async () => {
  const source = await readFile(join(appDirectory, 'scripts', 'package-win.mjs'), 'utf8')
  assert.match(source, /--config\.publish\.channel=\$\{UPDATER_CHANNEL\}/u)
  assert.match(source, /--channel', RELEASE_CHANNEL/u)
})

test('Windows packaging validates runtime evidence and matrix before replacing generated output', async () => {
  const source = await readFile(join(appDirectory, 'scripts', 'package-win.mjs'), 'utf8')
  const evidenceCheck = source.indexOf("'../../scripts/generate-runtime-support.mjs'")
  const matrixCheck = source.indexOf("'../../scripts/generate-runtime-support-matrix.mjs'")
  const cleanup = source.indexOf('await prepareReleaseDirectory()')
  assert.ok(evidenceCheck > 0)
  assert.ok(matrixCheck > evidenceCheck)
  assert.ok(cleanup > matrixCheck)
  assert.match(source.slice(evidenceCheck, matrixCheck), /'--check'[\s\S]*'--support-status'[\s\S]*runtimeSupportEvidence\.supportStatus/u)
  assert.match(source.slice(matrixCheck, cleanup), /'--check'/u)
})

test('Windows signature verification is injectable and requires signer plus timestamp for signed artifacts', async () => {
  const verified = await verifyWindowsSignature('C:\\release\\desktop.exe', {
    runPowerShell: async () => JSON.stringify({
      status: 'Valid',
      signer: 'CN=DeepSeek Harness Desktop',
      timestamp: 'CN=Timestamp Authority',
    }),
  })
  assert.deepEqual(verified, {
    status: 'valid',
    signer: 'CN=DeepSeek Harness Desktop',
    timestamp: 'CN=Timestamp Authority',
  })
  await assert.rejects(
    verifyWindowsSignature('C:\\release\\desktop.exe', {
      requireTimestamp: true,
      runPowerShell: async () => JSON.stringify({ status: 'Valid', signer: 'CN=Desktop' }),
    }),
    /timestamp/u,
  )
})

test('release signing verification includes the installer and unpacked Windows application executable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-signatures-'))
  try {
    const installer = await writeReleaseFiles(directory)
    await assert.rejects(
      verifyWindowsExecutableSignatures({ directory, requireSigning: true, signatureVerifier: validSignature }),
      /unpacked Windows application executable/u,
    )

    await mkdir(join(directory, 'win-unpacked'))
    await writeFile(join(directory, 'win-unpacked', 'DeepSeek Harness Desktop.exe'), 'desktop executable bytes')
    const executables = await collectWindowsExecutablePaths(directory)
    assert.deepEqual(executables.map((entry) => entry.file), [
      installer,
      'win-unpacked/DeepSeek Harness Desktop.exe',
    ])

    const calls = []
    const signatures = await verifyWindowsExecutableSignatures({
      directory,
      requireSigning: true,
      signatureVerifier: async (path) => {
        calls.push(path)
        return validSignature()
      },
    })
    assert.deepEqual(signatures.map((entry) => entry.file), [
      installer,
      'win-unpacked/DeepSeek Harness Desktop.exe',
    ])
    assert.equal(calls.length, 2)
    await assert.rejects(
      verifyWindowsExecutableSignatures({
        directory,
        requireSigning: true,
        signatureVerifier: async (path) => (
          path.includes('win-unpacked') ? { status: 'unsigned' } : validSignature()
        ),
      }),
      /valid timestamped signatures/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Windows release manifest rejects a stale Setup even when updater metadata gives the current version', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-stale-setup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory, { version: '2.9.0' })
  await writeFile(join(directory, 'latest.yml'), [
    'version: ' + metadata.version,
    'path: ' + installer,
    'sha512: ' + updaterSha512('installer bytes'),
    '',
  ].join('\n'))
  const historical = await publishFixtureManifest(directory, { ...metadata, version: '2.9.0' })
  await assert.rejects(
    publishFixtureManifest(directory),
    /Setup installer does not match release version/u,
  )
  await assert.rejects(
    verifyReleaseManifest({ directory, manifest: { ...historical, version: metadata.version }, signatureVerifier: validSignature }),
    /Setup installer does not match release version/u,
  )
})

test('Windows release artifact collection rejects a stale Setup blockmap beside the current installer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-stale-blockmap-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeReleaseFiles(directory)
  await writeFile(join(directory, 'DeepSeek-Harness-Desktop-Setup-2.9.0-x64.exe.blockmap'), 'stale blockmap')
  await assert.rejects(collectReleaseArtifactNames(directory), /Setup blockmap does not match the installer/u)
})

test('Windows release verification compares the current publishable directory with the manifest', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-artifact-inventory-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory)
  await rm(join(directory, installer + '.blockmap'))
  const manifest = await publishFixtureManifest(directory)
  const verify = () => verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
  await verify()

  await writeFile(join(directory, installer + '.blockmap'), 'late matching blockmap')
  await assert.rejects(verify(), /does not match the publishable files/u)
  await rm(join(directory, installer + '.blockmap'))

  const wrongArch = 'DeepSeek-Harness-Desktop-Setup-3.0.0-arm64.exe.blockmap'
  await writeFile(join(directory, wrongArch), 'wrong architecture blockmap')
  await assert.rejects(verify(), /Setup blockmap does not match the installer/u)
  await rm(join(directory, wrongArch))

  await writeFile(join(directory, 'DeepSeek-Harness-Desktop-Setup-2.9.0-x64.exe.blockmap'), 'old version blockmap')
  await assert.rejects(verify(), /Setup blockmap does not match the installer/u)
})

test('Windows release verification binds the updater file row to the same Setup as the legacy fields', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-updater-row-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory)
  const legacy = await readFile(join(directory, 'latest.yml'), 'utf8')
  const currentHash = updaterSha512('installer bytes')
  const currentSize = Buffer.byteLength('installer bytes')
  const verifyRow = async (url, hash, size) => {
    await writeFile(join(directory, 'latest.yml'), legacy + [
      'files:', '  - url: ' + url, '    sha512: ' + hash, '    size: ' + size, '',
    ].join('\n'))
    const manifest = await publishFixtureManifest(directory)
    return verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
  }

  await verifyRow(installer, currentHash, currentSize)
  await assert.rejects(
    verifyRow('DeepSeek-Harness-Desktop-Setup-2.9.0-x64.exe', currentHash, currentSize),
    /files entry does not match the installer/u,
  )
  await assert.rejects(verifyRow(installer, updaterSha512('stale bytes'), currentSize), /files entry checksum/u)
  await assert.rejects(verifyRow(installer, currentHash, currentSize + 1), /files entry size/u)
})

test('manifest creation and verification reject an installer changed during signature inspection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-changed-installer-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory)
  const manifest = await publishFixtureManifest(directory)
  const compareAfterRewrite = async path => {
    assert.equal(path, join(directory, installer))
    await writeFile(path, 'rewritten bytes')
    await utimes(path, 1700000000, 1700000000)
    return validSignature()
  }
  await assert.rejects(
    writeReleaseMetadata({ directory, metadata, signatureVerifier: compareAfterRewrite }),
    /changed during read/u,
  )
  await writeFile(join(directory, installer), 'installer bytes')
  await assert.rejects(
    verifyReleaseManifest({ directory, manifest, signatureVerifier: compareAfterRewrite }),
    /changed during read/u,
  )
})

test('Windows manifest checksums and updater digests agree across stream chunks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-multi-chunk-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installerContent = Buffer.concat([Buffer.alloc(1024 * 1024, 7), Buffer.from('last bytes')])
  const installer = await writeReleaseFiles(directory, { installerContent })
  const manifest = await publishFixtureManifest(directory)
  const observed = manifest.files.find(artifact => artifact.file === installer)
  assert.equal(observed.size, installerContent.length)
  assert.equal(observed.sha256, createHash('sha256').update(installerContent).digest('hex'))
  assert.equal(await readFile(join(directory, 'SHA256SUMS.txt'), 'utf8'), observed.sha256 + '  ' + installer + '\n')
  await verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
})

test('combined release metadata publishes exact manifest and checksum bytes and preserves them on signature failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-write-metadata-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory)
  const checksumPath = join(directory, 'SHA256SUMS.txt')
  const manifestPath = join(directory, 'release-manifest.json')
  const paths = [checksumPath, manifestPath]
  const installerBytes = await readFile(join(directory, installer))
  const checksum = `${createHash('sha256').update(installerBytes).digest('hex')}  ${installer}\n`
  const artifacts = [
    { file: installer, bytes: installerBytes, signature: await validSignature() },
    { file: installer + '.blockmap', bytes: Buffer.from('blockmap bytes') },
    { file: 'latest.yml', bytes: await readFile(join(directory, 'latest.yml')) },
    { file: 'SHA256SUMS.txt', bytes: Buffer.from(checksum) },
  ]
  const expectedManifest = {
    schemaVersion: 1,
    ...metadata,
    files: artifacts.map(({ file, bytes, signature = { status: 'not-applicable' } }) => ({
      file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), signature,
    })),
  }
  const expected = [Buffer.from(checksum), Buffer.from(`${JSON.stringify(expectedManifest, null, 2)}\n`)]

  assert.deepEqual(await writeReleaseMetadata({ directory, metadata, signatureVerifier: validSignature }), {
    checksumPath, manifestPath,
  })
  const previous = await Promise.all(paths.map(path => readFile(path)))
  assert.deepEqual(previous, expected)
  await verifyReleaseManifest({ directory, manifest: expectedManifest, signatureVerifier: validSignature })

  const signingFailure = new Error('fixture: signature inspection failed')
  const writeWithFailedSignature = () => writeReleaseMetadata({
    directory, metadata, signatureVerifier: async () => { throw signingFailure },
  })
  await assert.rejects(writeWithFailedSignature(), error => error === signingFailure)
  assert.deepEqual(await Promise.all(paths.map(path => readFile(path))), previous)

  const realRm = fsPromises.rm
  const cleanupFailure = new Error('fixture: release metadata lock cleanup failed')
  const lockRemoval = t.mock.method(fsPromises, 'rm', async (target, options) => {
    await realRm(target, options)
    if (target === `${manifestPath}.lock`) throw cleanupFailure
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(writeWithFailedSignature(), error => error === signingFailure)
    await assert.rejects(writeReleaseMetadata({ directory, metadata, signatureVerifier: validSignature }), error => error === cleanupFailure)
    assert.deepEqual(await Promise.all(paths.map(path => readFile(path))), previous)
  } finally {
    lockRemoval.mock.restore()
    syncBuiltinESMExports()
  }
})

test('failed manifest replacement rolls back the checksum file before releasing the write lock', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-metadata-rollback-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeReleaseFiles(directory)
  const manifestPath = join(directory, 'release-manifest.json')
  const checksumPath = join(directory, 'SHA256SUMS.txt')
  await mkdir(manifestPath)
  await writeFile(checksumPath, 'existing checksum fixture\n')

  const write = () => writeReleaseMetadata({ directory, metadata, signatureVerifier: validSignature })
  await assert.rejects(write())
  assert.equal(await readFile(checksumPath, 'utf8'), 'existing checksum fixture\n')
  assert.ok((await readdir(directory)).every(file => !file.endsWith('.tmp') && !file.endsWith('.lock')))

  await rm(checksumPath)
  await assert.rejects(write())
  await assert.rejects(readFile(checksumPath), { code: 'ENOENT' })

  await rmdir(manifestPath)
  await write()
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature })
})

test('release metadata writer leaves an unknown output directory absent', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'dsh-release-missing-output-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const directory = join(parent, 'missing')
  await assert.rejects(writeReleaseMetadata({ directory, metadata, signatureVerifier: validSignature }), { code: 'ENOENT' })
  assert.deepEqual(await readdir(parent), [])
})

test('Windows manifest verification accepts a combined receipt and rejects duplicate Setup rows', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-checksum-rows-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const installer = await writeReleaseFiles(directory)
  const manifest = await publishFixtureManifest(directory)
  const digest = manifest.files.find(entry => entry.file === installer).sha256
  const receiptName = 'SHA256SUMS.txt'
  const otherRow = `${'0'.repeat(64)}  unrelated.zip\r\n`
  const installerRow = `${digest.toUpperCase()}\t*${installer}  \r\n`
  const verify = async receipt => {
    const bytes = Buffer.from(receipt)
    await writeFile(join(directory, receiptName), bytes)
    const files = manifest.files.map(entry => entry.file === receiptName
      ? { ...entry, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
      : entry)
    return verifyReleaseManifest({ directory, manifest: { ...manifest, files }, signatureVerifier: validSignature })
  }
  await verify(otherRow + installerRow)
  await assert.rejects(verify(otherRow + `${'1'.repeat(64)}  ${installer}\r\n` + installerRow), /exactly one checksum/u)
  await assert.rejects(verify(otherRow + installerRow.repeat(2)), /exactly one checksum/u)
})

for (const [filename, invalidContent, expectedError] of [
  ['latest.yml', content => content.replace('version: 3.0.0', 'version: 3.0.1'), /latest.yml version does not match/u],
  ['SHA256SUMS.txt', content => content.replace(/^[a-f0-9]{64}/u, '0'.repeat(64)), /SHA256SUMS.txt does not match/u],
]) {
  test(`release verification checks the recorded bytes of ${filename}`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-release-metadata-snapshot-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    await writeReleaseFiles(directory)
    const manifest = await publishFixtureManifest(directory)
    const path = join(directory, filename)
    const valid = await readFile(path, 'utf8')
    const recorded = Buffer.from(invalidContent(valid))
    const artifact = manifest.files.find(entry => entry.file === filename)
    assert.notEqual(recorded.toString('utf8'), valid)
    await writeFile(path, recorded)
    artifact.sha256 = createHash('sha256').update(recorded).digest('hex')
    artifact.size = recorded.length

    // A later open must see different bytes regardless of which read API it uses.
    const realOpen = fsPromises.open
    let replaced = false
    const opener = t.mock.method(fsPromises, 'open', async (target, ...options) => {
      const handle = await realOpen(target, ...options)
      if (target === path && !replaced) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          await close()
          await writeFile(path, valid)
          replaced = true
        }
      }
      return handle
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature }), expectedError)
      assert.ok(replaced)
      assert.equal(await readFile(path, 'utf8'), valid)
    } finally {
      opener.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

test('verification reports missing checksum metadata before parsing recorded updater content', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-release-missing-checksum-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeReleaseFiles(directory)
  await writeFile(join(directory, 'latest.yml'), 'version: invalid\n')
  const manifest = await publishFixtureManifest(directory)
  manifest.files = manifest.files.filter(entry => entry.file !== 'SHA256SUMS.txt')
  await rm(join(directory, 'SHA256SUMS.txt'))
  await assert.rejects(verifyReleaseManifest({ directory, manifest, signatureVerifier: validSignature }),
    /release manifest is missing SHA256SUMS.txt/u)
})
