import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { classifyDesktopBetaReleaseMetadata } from './desktop-release-metadata.mjs'
import { stableDesktopTagForVersion } from '../website/desktop-release-version.mjs'
import { desktopDistributionLayout } from '../apps/dsh-desktop/src/desktop-distribution-layout.mjs'

const moduleURL = new URL('./desktop-release-metadata.mjs', import.meta.url)
const { parse } = createRequire(new URL('../apps/dsh-desktop/package.json', import.meta.url))('yaml')

async function classify(input) {
  let classifier
  try {
    classifier = (await import(moduleURL.href)).classifyDesktopReleaseMetadata
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== moduleURL.href) throw error
  }
  assert.equal(typeof classifier, 'function', 'Desktop release metadata requires a pure event classifier')
  return classifier(input)
}

for (const ref of ['refs/heads/main', 'refs/heads/codex/desktop-5.2.0-preflight',
  'refs/tags/desktop-v5.2.0', 'refs/tags/desktop-v5.1.0', 'refs/tags/desktop-v5.2.0-beta.1']) {
  test(`manual dispatch on ${ref} never publishes`, async () => {
    assert.deepEqual(await classify({ eventName: 'workflow_dispatch', ref, version: '5.2.0' }), {
      version: '5.2.0', publish: false,
    })
  })
}

test('an exact matching stable Desktop tag push may publish', async () => {
  assert.deepEqual(await classify({ eventName: 'push', ref: 'refs/tags/desktop-v5.2.0', version: '5.2.0' }), {
    version: '5.2.0', publish: true,
  })
})

test('v7.0.0 is accepted only for the matching stable Desktop release', async () => {
  const ref = 'refs/tags/v7.0.0'
  assert.deepEqual(await classify({ eventName: 'push', ref, version: '7.0.0' }), { version: '7.0.0', publish: true })
  await assert.rejects(classify({ eventName: 'push', ref, version: '6.2.3' }), /tag version/u)
  await assert.rejects(classify({ eventName: 'push', ref: 'refs/tags/desktop-v7.0.0', version: '7.0.0' }), /canonical/u)
})

test('a stable Desktop tag push with a different package version refuses publication', async () => {
  await assert.rejects(classify({ eventName: 'push', ref: 'refs/tags/desktop-v5.1.0', version: '5.2.0' }), /tag.*version|version.*tag/iu)
})

for (const ref of ['refs/tags/desktop-v5.2.0-beta.1', 'refs/tags/desktop-v05.2.0',
  'refs/tags/desktop-v5.2.0/extra', 'refs/tags/desktop-v5.2.0\npublish=true']) {
  test(`malformed stable Desktop push tag is refused: ${JSON.stringify(ref)}`, async () => {
    await assert.rejects(classify({ eventName: 'push', ref, version: '5.2.0' }), /stable|tag/iu)
  })
}

for (const [eventName, ref] of [['push', 'refs/heads/main'], ['push', 'refs/tags/v5.2.0'],
  ['pull_request', 'refs/tags/desktop-v5.2.0'], ['release', 'refs/tags/desktop-v5.2.0'],
  [undefined, 'refs/tags/desktop-v5.2.0']]) {
  test(`only a stable Desktop push may publish: ${eventName} ${ref}`, async () => {
    assert.equal((await classify({ eventName, ref, version: '5.2.0' })).publish, false)
  })
}

for (const version of ['', '5.2', '05.2.0', '5.2.0-beta.01', '9007199254740993.0.0', '9007199254740993.0.0-rc.1', '5.2.0\npublish=true']) {
  test(`invalid stable package version cannot reach workflow outputs: ${JSON.stringify(version)}`, async () => {
    await assert.rejects(classify({ eventName: 'workflow_dispatch', ref: 'refs/heads/main', version }), /stable.*version|version.*stable/iu)
  })
}

test('preview versions support nonpublishing validation but cannot publish from a Desktop tag', async () => {
  for (const version of ['5.3.0-rc.1', '5.3.0-beta.1', '5.3.0-alpha.0', '5.7.0-test.1']) {
    assert.deepEqual(await classify({ eventName: 'workflow_dispatch', ref: 'refs/heads/main', version }), { version, publish: false })
    assert.deepEqual(await classify({ eventName: 'push', ref: 'refs/heads/main', version }), { version, publish: false })
    await assert.rejects(classify({ eventName: 'push', ref: `refs/tags/desktop-v${version}`, version }), /stable/iu)
    await assert.rejects(classify({ eventName: 'push', ref: 'refs/tags/desktop-v5.3.0', version }), /stable/iu)
  }
})

test('metadata CLI writes nonpublishing dispatch outputs and leaves no outputs on a mismatched push', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'workflow-metadata-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const version = JSON.parse(await readFile(new URL('../apps/dsh-desktop/package.json', import.meta.url), 'utf8')).version
  const output = join(directory, 'github-output')
  const env = { ...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: `refs/tags/desktop-v${version}`, GITHUB_OUTPUT: output }
  const dispatched = spawnSync(process.execPath, [fileURLToPath(moduleURL)], { env, encoding: 'utf8', windowsHide: true })
  assert.equal(dispatched.status, 0, dispatched.stderr)
  assert.equal(await readFile(output, 'utf8'), `version=${version}\npublish=false\ntag=${stableDesktopTagForVersion(version)}\nassets=${JSON.stringify(desktopDistributionLayout(version))}\n`)
  const refusedOutput = join(directory, 'refused-output')
  const refused = spawnSync(process.execPath, [fileURLToPath(moduleURL)], {
    env: { ...env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/desktop-v0.0.0', GITHUB_OUTPUT: refusedOutput },
    encoding: 'utf8', windowsHide: true,
  })
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /tag.*version|version.*tag/iu)
  assert.equal(await readFile(refusedOutput, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error }), '')
})

test('the actual Beta workflow command resolves a prerelease with no installed dependencies', async context => {
  const workflow = parse(await readFile(new URL('../.github/workflows/desktop-release.yml', import.meta.url), 'utf8'))
  const steps = workflow.jobs.build.steps
  const metadata = steps.find(step => step.id === 'release')
  assert.deepEqual(workflow.on.push.tags, ['desktop-beta-v*'])
  const setup = steps.findIndex(step => step.uses === 'actions/setup-node@v4')
  assert.ok(setup >= 0 && setup < steps.indexOf(metadata))
  const command = /^node (scripts\/desktop-release-metadata\.mjs) --beta$/u.exec(metadata.run)
  assert.ok(command, 'the Beta job must run the shared release metadata CLI')
  const packages = steps.find(step => step.name === 'Package the selected release channel')
  assert.equal(packages.run.trim(), 'pnpm --filter @ningbainb/dsh-desktop pack:win')
  assert.equal(packages.env.DSH_DESKTOP_UPDATE_CHANNEL, '${{ steps.release.outputs.channel }}')
  const publish = steps.find(step => step.uses === 'softprops/action-gh-release@v2')
  assert.deepEqual(publish.with.files.trim().split(/\r?\n/u), [
    'apps/dsh-desktop/dist/${{ fromJSON(steps.release.outputs.assets).win32.installer }}',
    'apps/dsh-desktop/dist/${{ fromJSON(steps.release.outputs.assets).win32.blockmap }}',
    'apps/dsh-desktop/dist/${{ steps.release.outputs.updater_channel }}.yml',
    'apps/dsh-desktop/dist/SHA256SUMS.txt',
    'apps/dsh-desktop/dist/release-manifest.json',
  ])

  const directory = await mkdtemp(join(tmpdir(), 'desktop-beta-metadata-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  for (const folder of ['scripts', 'website', 'apps/dsh-desktop/src']) await mkdir(join(directory, folder), { recursive: true })
  for (const file of ['scripts/desktop-release-metadata.mjs', 'website/desktop-release-version.mjs', 'apps/dsh-desktop/src/release-channel-contract.mjs',
    'apps/dsh-desktop/src/desktop-distribution-layout.mjs']) {
    await copyFile(new URL('../' + file, import.meta.url), join(directory, file))
  }
  const version = '6.1.0-preview.2'
  await writeFile(join(directory, 'apps/dsh-desktop/package.json'), JSON.stringify({ version }))
  const stableRef = 'refs/tags/desktop-v6.1.0'
  const betaRef = `refs/tags/desktop-beta-v${version}`
  const launch = (eventName, ref, output) => spawnSync(process.execPath, [command[1], '--beta'], {
    cwd: directory, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GITHUB_EVENT_NAME: eventName, GITHUB_REF: ref, GITHUB_OUTPUT: output },
  })
  const output = join(directory, 'valid-output')
  const result = launch('push', betaRef, output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(await readFile(output, 'utf8'), `version=${version}\nchannel=beta\nupdater_channel=beta\nprerelease=true\nassets=${JSON.stringify(desktopDistributionLayout(version))}\n`)
  const previewOutput = join(directory, 'preview-output')
  const preview = spawnSync(process.execPath, [command[1], '--assets'], {
    cwd: directory, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GITHUB_OUTPUT: previewOutput },
  })
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(await readFile(previewOutput, 'utf8'), `version=${version}\nassets=${JSON.stringify(desktopDistributionLayout(version))}\n`)
  for (const [event, ref] of [['workflow_dispatch', betaRef], ['push', stableRef],
    ['push', 'refs/tags/desktop-beta-v6.1.0-PREVIEW.2'], ['push', 'refs/tags/desktop-beta-v6.1.0-preview.3']]) {
    const refused = join(directory, 'no-release-output')
    const result = launch(event, ref, refused)
    assert.notEqual(result.status, 0, result.stdout)
    await assert.rejects(readFile(refused), { code: 'ENOENT' })
  }
})

test('Beta publication accepts exact prerelease versions and rejects malformed versions', () => {
  for (const version of ['6.1.0-rc.0', '6.1.0-beta.2', '6.1.0-test.1', '6.1.0-RC.2', '6.1.0-preview.3']) {
    const result = classifyDesktopBetaReleaseMetadata({ eventName: 'push', ref: `refs/tags/desktop-beta-v${version}`, version })
    assert.deepEqual(result, { version, channel: 'beta', updater_channel: 'beta', prerelease: true })
  }
  for (const version of ['6.1.0', '06.1.0-beta.1', '6.1.0-beta.01', '6.1.0-beta..1', '6.1.0-beta.1+build']) {
    assert.throws(() => classifyDesktopBetaReleaseMetadata({ eventName: 'push', ref: `refs/tags/desktop-beta-v${version}`, version }),
      /exact prerelease version/u)
  }
})

test('asset-only metadata accepts a Preview version and emits no publication flag', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-assets-metadata-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const version = '6.1.0-preview.2'
  const invoke = (value, output) => spawnSync(process.execPath, [fileURLToPath(moduleURL), '--assets', value], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/desktop-v0.0.0', GITHUB_OUTPUT: output },
  })
  const output = join(directory, 'github-output')
  const result = invoke(version, output)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(await readFile(output, 'utf8'), `version=${version}\nassets=${JSON.stringify(desktopDistributionLayout(version))}\n`)
  const refused = join(directory, 'refused-output')
  assert.notEqual(invoke('../6.1.0', refused).status, 0)
  await assert.rejects(readFile(refused), { code: 'ENOENT' })
})
