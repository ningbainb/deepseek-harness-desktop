import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPO_ROOT, applySync, checkSync, copyEntries, headerFor, renderCopy, stripHeader } from './sync-shared.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))

test('header/strip round-trips every file kind', () => {
  for (const file of ['settings-form.ts', 'PluginSettingsCard.tsx', 'settings-card.module.css']) {
    const source = 'export const x = 1' + String.fromCharCode(10)
    const sourceRel = 'shared/client/settings/' + file
    const rendered = renderCopy(source, file, sourceRel)
    assert.ok(rendered.startsWith(headerFor(file, sourceRel)))
    assert.equal(stripHeader(rendered, file, sourceRel), source)
    assert.equal(stripHeader('mangled ' + rendered.slice(10), file, sourceRel), undefined)
  }
})

test('stripHeader accepts a Windows CRLF separator', () => {
  const file = 'settings-form.ts'
  const sourceRel = 'shared/client/settings/settings-form.ts'
  const source = 'export const x = 1\r\n'
  const rendered = `${headerFor(file, sourceRel)}\r\n${source}`
  assert.equal(stripHeader(rendered, file, sourceRel), source)
})

test('copies cover each client and host helper and its consuming plugins', () => {
  const entries = copyEntries()
  assert.equal(entries.length, 165)
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/relay-delivery.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-web-ui-settings/src/core/relay-delivery.ts'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/relay-delivery.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/relay-response.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-web-ui-settings/src/core/relay-response.ts'),
    join(REPO_ROOT, 'packages/dsh-live-stats/src/relay-response.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/workspace-directory.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-agent-inbox/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-aionui-panel/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-checkpoints/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-doc-ingest/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-git-graph/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-im-hub/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-local-search/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-utility-kit/src/host/workspace-directory.ts'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/workspace-directory.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/request-tariff.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-value-mode/src/core/request-tariff.ts'),
    join(REPO_ROOT, 'packages/dsh-live-stats/src/request-tariff.ts'),
    join(REPO_ROOT, 'packages/dsh-task-board/src/core/request-tariff.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/publish-exclusive-file.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/publish-exclusive-file.mjs'),
    join(REPO_ROOT, 'packages/dsh-ssh/src/publish-exclusive-file.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/client/sse-stream.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-desktop-client-hmr/src/core/sse-stream.ts'),
    join(REPO_ROOT, 'packages/dsh-llm-antigravity/src/client/sse-stream.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/desktop-market-skin-state.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/desktop-market-skin-state.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/desktop-market-skin-state.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/sdk-file-lock-recovery.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/sdk-file-lock-recovery.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/sdk-file-lock-recovery.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/desktop-profile-identity.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/desktop-profile-identity.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/desktop-profile-identity.mjs'),
    join(REPO_ROOT, 'packages/dsh-local-search/src/host/desktop-profile-identity.mjs'),
    join(REPO_ROOT, 'packages/dsh-win-control/src/host/desktop-profile-identity.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/desktop-profile-patch-contract.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/desktop-profile-patch-contract.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/desktop-profile-patch-contract.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/client/model-selection.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-model-preferences/src/core/model-selection.ts'),
    join(REPO_ROOT, 'packages/dsh-remote-web-ui/src/mobile/model-selection.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/desktop/desktop-release-version.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/desktop-release-version.mjs'),
    join(REPO_ROOT, 'website/desktop-release-version.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/desktop/release-downloads.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/release-downloads.mjs'),
    join(REPO_ROOT, 'website/release-downloads.mjs'),
  ])
  for (const [file, directory, consumers] of [
    ['aside-messages.ts', 'client', ['dsh-web-ui-settings', 'dsh-remote-web-ui']],
    ['SessionAside.tsx', 'client', ['dsh-web-ui-settings', 'dsh-remote-web-ui']],
    ['local-host.ts', 'workbench', ['dsh-agent-inbox', 'dsh-remote-web-ui']],
    ['types.ts', 'workbench', ['dsh-agent-inbox', 'dsh-task-board', 'dsh-remote-web-ui', 'dsh-pet']],
    ['use-activity.ts', 'workbench', ['dsh-agent-inbox', 'dsh-remote-web-ui', 'dsh-pet']],
  ]) {
    const targets = consumers.map(pkg => join(REPO_ROOT, 'packages', pkg, 'src', directory, file))
    if (file === 'types.ts') targets.push(join(REPO_ROOT, 'packages/dsh-im-hub/src/core/workbench-contract.ts'))
    assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/workbench/' + file).map(entry => entry.target), targets)
  }
  assert.deepEqual(entries.filter(entry => entry.file === 'plugin-presentation.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-web-ui-settings/src/client/plugin-presentation.ts'),
    join(REPO_ROOT, 'packages/dsh-chat-artifacts/src/client/plugin-presentation.ts'),
    join(REPO_ROOT, 'packages/dsh-remote-web-ui/src/mobile/plugin-presentation.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.file === 'loopback-request.ts').map(entry => entry.target), [
    ...['dsh-aionui-panel', 'dsh-git-graph', 'dsh-task-board', 'dsh-local-search']
      .map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/host/loopback-request.ts')),
    ...['dsh-ssh', 'dsh-desktop-compat', 'dsh-memory'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/loopback-request.ts')),
  ])
  assert.deepEqual(entries.filter(entry => entry.file === 'get-host-service.ts').map(entry => entry.target),
    ['nbfast', 'dsh-im-hub', 'dsh-win-control'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/core/get-host-service.ts')))
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/private-settings-file.ts').map(entry => entry.target),
    ['nbfast', 'dsh-im-hub', 'dsh-win-control'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/host/private-settings-file.ts')))
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/safe-child-environment.ts').map(entry => entry.target), [
    ...['dsh-checkpoints', 'dsh-llm-antigravity'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/core/safe-child-environment.ts')),
    ...['dsh-agent-inbox', 'dsh-win-control', 'nbfast'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/host/safe-child-environment.ts')),
    join(REPO_ROOT, 'packages/dsh-remote-web-ui/src/safe-child-environment.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/native-workspace-watcher.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-aionui-panel/src/host/native-workspace-watcher.ts'),
    join(REPO_ROOT, 'packages/dsh-checkpoints/src/core/native-workspace-watcher.ts'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/folder-watch-native.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/sqlite-worker.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-local-search/src/host/sqlite-worker.ts'),
    join(REPO_ROOT, 'packages/dsh-memory/src/sqlite-worker.ts'),
    join(REPO_ROOT, 'packages/dsh-task-board/src/host/sqlite-worker.ts'),
    join(REPO_ROOT, 'packages/dsh-chat-artifacts/src/host/sqlite-worker.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/private-json-response.ts').map(entry => entry.target),
    ['dsh-live-stats', 'dsh-memory', 'dsh-task-board', 'dsh-web-ui-settings']
      .map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/host/private-json-response.ts')))
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/loopback-hostname.ts').map(entry => entry.target),
    ['dsh-remote-web-ui', 'dsh-web-ui-settings'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/loopback-hostname.ts')))
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/config-field.ts').map(entry => entry.target),
    ['dsh-live-stats', 'dsh-remote-web-ui', 'dsh-task-board'].map(pkg => join(REPO_ROOT, 'packages', pkg, 'src/host/config-field.ts')))
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/task-scheduler-contract.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-task-board/src/core/task-scheduler-contract.ts'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/task-scheduler-contract.ts'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/no-store-json-response.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/json-response.ts'),
    ...['dsh-im-hub', 'dsh-win-control', 'nbfast'].map(pkg =>
      join(REPO_ROOT, 'packages', pkg, 'src/host/no-store-json-response.ts')),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/no-referrer-json-response.ts').map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-remote-web-ui/src/json-response.ts'),
    ...['dsh-web-ui-settings', 'dsh-ssh'].map(pkg =>
      join(REPO_ROOT, 'packages', pkg, 'src/host/no-referrer-json-response.ts')),
  ])
  assert.deepEqual(entries.filter(entry => entry.file === 'repair-path.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/repair-path.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-repair/src/repair-path.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.file === 'plain-record.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/plain-record.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/plain-record.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/agent-shell-permission-contract.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/agent-shell-permission-contract.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/agent-shell-permission-contract.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/ordered-file-operation.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/ordered-file-operation.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/ordered-file-operation.mjs'),
    join(REPO_ROOT, 'packages/dsh-ssh/src/ordered-file-operation.mjs'),
  ])
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/host/file-lock-receipt.mjs').map(entry => entry.target), [
    join(REPO_ROOT, 'apps/dsh-desktop/src/file-lock-receipt.mjs'),
    join(REPO_ROOT, 'packages/dsh-desktop-compat/src/file-lock-receipt.mjs'),
  ])
  const clientTrio = entries.filter(entry => entry.sourceRel.startsWith('shared/client/settings/'))
  assert.equal(clientTrio.length, 18)
  assert.deepEqual(entries.filter(entry => entry.sourceRel === 'shared/client/sidebar-entry-anchor.ts').map(entry => entry.target),
    ['dsh-ssh', 'dsh-task-board', 'dsh-web-ui-all', 'dsh-live-stats'].map(pkg =>
      join(REPO_ROOT, 'packages', pkg, 'src/client/sidebar-entry-anchor.ts')))
  const telemetryCopies = entries.filter(entry => entry.file === 'feature-telemetry.ts')
  assert.deepEqual(telemetryCopies.map(entry => entry.target), [
    join(REPO_ROOT, 'packages/dsh-web-ui-settings/src/client/feature-telemetry.ts'),
    join(REPO_ROOT, 'packages/dsh-aionui-panel/src/client/feature-telemetry.ts'),
  ])
  const hostCopies = entries.filter(entry => /[\\/]src[\\/]host[\\/]/.test(entry.target) || /[\\/]src[\\/]dsh-home\.ts$/.test(entry.target))
  assert.equal(hostCopies.length, 51)
  for (const file of ['preset-schema.ts', 'preset-registry.ts', 'sync.ts']) {
    const copies = entries.filter(entry => entry.sourceRel === `shared/host/presets/${file}`)
    assert.deepEqual(copies.map(copy => copy.target), [
      join(REPO_ROOT, 'packages/dsh-liangshen/src', file),
      join(REPO_ROOT, 'packages/dsh-value-mode/src', file),
    ])
  }
})

test('checkSync detects drift and applySync repairs it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sync-shared-test-'))
  try {
    // Give each canonical source distinct content to detect incorrect copies.
    const sources = new Set(copyEntries(root).map(entry => entry.source))
    for (const source of sources) {
      await mkdir(dirname(source), { recursive: true })
      await writeFile(source, `/* ${source} */\n`)
    }
    const targetDir = join(root, 'packages', 'dsh-pet', 'src', 'client')
    await mkdir(targetDir, { recursive: true })
    await writeFile(join(targetDir, 'settings-form.ts'), renderCopy('export const bad = 2' + String.fromCharCode(10), 'settings-form.ts', 'shared/client/settings/settings-form.ts'))

    // checkSync compares all consumers; the missing files count as drift too.
    const before = await checkSync(root)
    assert.ok(before.some(entry => entry.reason === 'content drifted from shared source'))
    assert.ok(before.some(entry => entry.reason === 'missing'))

    await applySync(root)
    const after = await checkSync(root)
    assert.deepEqual(after, [])
    const fixed = await readFile(join(targetDir, 'settings-form.ts'), 'utf8')
    assert.equal(stripHeader(fixed, 'settings-form.ts', 'shared/client/settings/settings-form.ts'),
      await readFile(join(root, 'shared/client/settings/settings-form.ts'), 'utf8'))
    const telemetry = await readFile(join(root, 'packages/dsh-aionui-panel/src/client/feature-telemetry.ts'), 'utf8')
    assert.equal(stripHeader(telemetry, 'feature-telemetry.ts', 'shared/client/feature-telemetry.ts'),
      await readFile(join(root, 'shared/client/feature-telemetry.ts'), 'utf8'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('every generated desktop, plugin and website source copy has a declared owner', () => {
  const paths = execFileSync('git', [
    'grep', '-l', '-z', '--untracked', '-E', '^(/[*]|//) Generated by scripts/sync-shared[.]mjs from ',
    '--', ':(glob)packages/**/src/**', ':(glob)apps/**/src/**', ':(glob)website/**',
  ], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
  const declared = copyEntries().map(entry => entry.target).sort()
  assert.deepEqual(paths.map(path => join(REPO_ROOT, path)).sort(), declared)
})

test('the live tree is in sync', async () => {
  const drift = await checkSync()
  assert.deepEqual(drift, [])
})

test('applySync writes only actual drift and preserves accepted CRLF headers and mtimes', async t => {
  const { stat, utimes } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'sync-shared-incremental-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entries = copyEntries(root)
  const sourceText = 'export const message = "test"\r\n'
  for (const source of new Set(entries.map(entry => entry.source))) {
    await mkdir(dirname(source), { recursive: true })
    await writeFile(source, sourceText)
  }
  assert.equal(await applySync(root), entries.length)
  const [kept, missing, headerDrift, bodyDrift] = entries
  const keptText = headerFor(kept.file, kept.sourceRel) + '\r\n' + sourceText
  await writeFile(kept.target, keptText)
  const priorTime = new Date('2001-01-01T00:00:00Z')
  await Promise.all(entries.map(({ target }) => utimes(target, priorTime, priorTime)))
  await rm(missing.target)
  await writeFile(headerDrift.target, sourceText)
  await writeFile(bodyDrift.target, renderCopy(sourceText.replace('\r\n', '\n'), bodyDrift.file, bodyDrift.sourceRel))
  const drift = [
    { target: missing.target, reason: 'missing' },
    { target: headerDrift.target, reason: 'header missing or mangled' },
    { target: bodyDrift.target, reason: 'content drifted from shared source' },
  ]

  assert.deepEqual(await checkSync(root), drift)
  assert.equal(await applySync(root), drift.length)
  assert.deepEqual(await checkSync(root), [])
  assert.equal(await readFile(kept.target, 'utf8'), keptText)
  const mtimes = await Promise.all(entries.map(async entry => (await stat(entry.target)).mtimeMs))
  assert.deepEqual(entries.filter((_, i) => mtimes[i] !== priorTime.getTime()).map(entry => entry.target), drift.map(entry => entry.target))
  assert.equal(await applySync(root), 0)
  assert.deepEqual(await Promise.all(entries.map(async entry => (await stat(entry.target)).mtimeMs)), mtimes)
})

test('checkSync and applySync propagate target read failures other than a missing path', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sync-shared-read-failure-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entries = copyEntries(root)
  const [{ target }] = entries
  for (const source of new Set(entries.map(entry => entry.source))) {
    await mkdir(dirname(source), { recursive: true })
    await writeFile(source, 'export const x = 1')
  }
  await mkdir(target, { recursive: true })
  // Directories reliably fail file reads even for an elevated Windows or Linux runner.
  for (const inspect of [checkSync, applySync]) {
    await assert.rejects(inspect(root), { code: 'EISDIR' })
  }
})
