import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fsPromises, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { strFromU8, unzipSync } from 'fflate'

import { withFileLock } from '../src/atomic-write-adapter.mjs'
import { PluginManager } from '../src/extensions/plugins.mjs'
import { PluginRecoveryStore, DesktopPluginRecovery } from '../src/plugin-recovery.mjs'
import {
  collectStartupDiagnostics,
  createDiagnosticBundle,
  diagnosticBundleFilename,
  exportStartupDiagnostics,
  redactDiagnosticText,
  redactDiagnosticValue,
  serializeDiagnosticBundle,
  startupDiagnosticsFilename,
  summarizeDiagnosticLog,
  writeStartupDiagnostics,
} from '../src/startup-diagnostics.mjs'

const aliceDshHome = 'C:\\Users\\Alice\\.dsh'
const redactionRoots = [{ path: aliceDshHome, replacement: '<dsh-home>' }]

test('startup diagnostic redaction removes credentials and account paths from text and structured values', () => {
  const text = redactDiagnosticText(
    'Authorization: Bearer bearer-secret NPM_TOKEN=npm-secret DSH_DESKTOP_WORKSPACE_FILE_OPEN_TOKEN=host-secret token=generic-secret https://alice:pass@example.test/a?api_key=query-secret C:\\Users\\Alice\\.dsh\\profile',
    { redactionRoots },
  )
  assert.match(text, /Authorization: Bearer \[redacted\]/u)
  assert.match(text, /NPM_TOKEN=\[redacted\]/u)
  assert.match(text, /DSH_DESKTOP_WORKSPACE_FILE_OPEN_TOKEN=\[redacted\]/u)
  assert.match(text, /token=\[redacted\]/u)
  assert.match(text, /https:\/\/\[redacted\]@example\.test/u)
  assert.match(text, /api_key=\[redacted\]/u)
  assert.match(text, /<dsh-home>\\profile/u)
  assert.doesNotMatch(text, /bearer-secret|npm-secret|host-secret|generic-secret|query-secret|Alice|pass/u)

  const value = redactDiagnosticValue({
    apiKey: 'key-secret',
    nested: { qqbotSecret: 'qq-secret', path: `${aliceDshHome}\\profiles\\desktop` },
  }, { redactionRoots })
  assert.deepEqual(value.apiKey, '[redacted]')
  assert.deepEqual(value.nested.qqbotSecret, '[redacted]')
  assert.match(value.nested.path, /<dsh-home>/u)
})

test('diagnostic archive excludes user content and carries a local-only manifest with hashes', async () => {
  const diagnostics = await collectStartupDiagnostics({
    controller: { status: { state: 'crashed', error: 'PRIVATE_KEY=private-value' } },
    pluginRecovery: {
      readDiagnosticState: async () => ({
          currentIncident: {
            technicalDetails: 'tool result: do not export this tool output',
            summary: 'prompt: do not export this prompt',
          },
          incidents: [],
          snapshots: [],
          disabledPlugins: [],
      }),
      readDiagnosticProfile: async () => ({
          dependencies: { '@community/example': 'file:C:\\Users\\Alice\\prompt=do-not-export' },
          enabledBundles: ['@community/example'],
        sessionHistory: ['do not export this session'],
        nested: { authorization: 'Bearer no-export' },
      }),
    },
    pluginManager: { inventory: async () => [{ name: '@community/example' }] },
    logStore: { tail: async () => 'tool result: do not export this log payload\nruntime state=crashed' },
  })
  const bundle = createDiagnosticBundle({
    diagnostics,
    now: () => new Date('2026-08-20T01:02:03.000Z'),
  })
  assert.equal(bundle.manifest.kind, 'dsh-diagnostic-bundle')
  assert.equal(bundle.manifest.userInitiated, true)
  assert.equal(bundle.manifest.automaticUpload, false)
  assert.equal(bundle.manifest.files.length, 1)
  assert.match(bundle.manifest.files[0].sha256, /^[a-f0-9]{64}$/u)
  const serialized = JSON.stringify(bundle)
  assert.doesNotMatch(serialized, /private-value|do not export this prompt|do not export this session|do not export this tool output|no-export|do not export this log payload/u)
  assert.match(serialized, /technicalDetailsPresent/u)

  const zip = serializeDiagnosticBundle(bundle, { format: 'zip' })
  const entries = unzipSync(zip)
  const manifest = JSON.parse(strFromU8(entries['manifest.json']))
  const exported = strFromU8(entries['diagnostics.json'])
  assert.equal(manifest.files[0].sha256, bundle.manifest.files[0].sha256)
  assert.equal(manifest.files[0].sha256, createHash('sha256').update(entries['diagnostics.json']).digest('hex'))
  assert.equal(manifest.files[0].size, entries['diagnostics.json'].byteLength)
  assert.doesNotMatch(exported, /private-value|do not export/u)
})

test('startup diagnostic package combines runtime, startup log, recovery, and plugin inventory without raw private data', async () => {
  const diagnostics = await collectStartupDiagnostics({
    application: {
      productName: 'DeepSeek Harness Desktop',
      version: '2.7.0',
      platform: 'win32',
      runtimeVersion: '0.1.0-rc.7',
    },
    controller: {
      status: {
        state: 'starting',
        error: `Cannot find package at ${aliceDshHome}\\profiles\\desktop; OPENAI_API_KEY=openai-secret`,
        restartAttempt: 2,
        url: 'http://127.0.0.1:43125/',
      },
    },
    pluginRecovery: {
      readDiagnosticState: async () => ({ safeMode: false }),
      readDiagnosticProfile: async () => ({
          dependencies: {
            '@community/broken': `file:${aliceDshHome}\\plugins\\broken`,
          },
          enabledBundles: ['@community/broken'],
      }),
    },
    pluginManager: {
      inventory: async () => [{
        name: '@community/broken',
        requested: `file:${aliceDshHome}\\plugins\\broken`,
        version: '1.0.0',
        enabled: true,
        compatibility: { status: 'unknown', token: 'plugin-token' },
      }],
    },
    logStore: {
      tail: async () => `runtime line Authorization: Bearer log-secret ${aliceDshHome}\\logs\\runtime.log`,
    },
    network: {
      api: { applied: false, status: 'unsupported', reason: 'pac-not-supported-by-runtime-environment' },
      update: { applied: true, summary: 'mode=fixed_servers rules=1 kinds=https bypass=1 pac=no' },
      market: { applied: true, summary: 'mode=direct rules=0 kinds=none bypass=0 pac=no' },
    },
    now: () => new Date('2026-08-20T01:02:03.000Z'),
    redactionRoots,
  })

  assert.equal(diagnostics.schemaVersion, 1)
  assert.equal(diagnostics.generatedAt, '2026-08-20T01:02:03.000Z')
  assert.equal(diagnostics.runtime.state, 'starting')
  assert.equal(diagnostics.runtime.restartAttempt, 2)
  assert.equal(diagnostics.plugins[0].name, '@community/broken')
  assert.equal(diagnostics.network.api.status, 'unsupported')
  assert.equal(diagnostics.network.update.applied, true)
  assert.match(diagnostics.startup.recentRuntimeLog, /\[unclassified\] 1 local event/u)
  const serialized = JSON.stringify(diagnostics)
  assert.doesNotMatch(serialized, /openai-secret|plugin-token|log-secret|Alice|43125/u)
  assert.doesNotMatch(serialized, /<dsh-home>|file:/u)
})

test('startup reports do not count blank log rows as events', async () => {
  assert.equal(summarizeDiagnosticLog(''), '')
  const options = { logStore: { tail: async () => '\n[startup] shell ready\r\n \t\r\n' } }
  const diagnostics = await collectStartupDiagnostics(options)
  assert.equal(diagnostics.startup.recentRuntimeLog, '[startup] 1 local event(s) recorded')
  const empty = await collectStartupDiagnostics({ logStore: { tail: async () => '' } })
  assert.equal(empty.startup.recentRuntimeLog, '')
})

test('session recovery diagnostics are bounded and contain only safe metadata', async () => {
  const diagnostics = await collectStartupDiagnostics({
    sessionRecovery: { skipped: 2_000_000, recovered: 2 },
  })
  assert.deepEqual(diagnostics.sessionRecovery, {
    skipped: 1_000_000,
    recovered: 2,
    kind: 'corrupt-zstd-header',
    originalFilesPreserved: true,
    recoveredKind: 'plaintext-zstd-mismatch',
    originalBackupsPreserved: true,
  })
  assert.doesNotMatch(JSON.stringify(diagnostics.sessionRecovery), /C:\\\\|session\\.jsonl|session-id/u)
})
test('startup diagnostics preserve safe boot and direct-attempt correlation separately from runtime restart attempts', async () => {
  const diagnostics = await collectStartupDiagnostics({
    controller: {
      status: {
        state: 'ready',
        pid: 4321,
        restartAttempt: 2,
      },
    },
    startupAttempt: {
      bootId: 'abcdef0123456789',
      startupAttempt: 3,
      directAttempt: 3,
      profileName: 'desktop',
      runtimePid: 4321,
      phase: 'full-repaired',
      event: 'ready',
      failureCategory: 'PROFILE_REPAIRABLE',
      durationMs: 12_345,
    },
  })

  assert.equal(diagnostics.runtime.pid, 4321)
  assert.equal(diagnostics.runtime.restartAttempt, 2)
  assert.deepEqual(diagnostics.startup.attempt, {
    bootId: 'abcdef0123456789',
    startupAttempt: 3,
    directAttempt: 3,
    profileName: 'desktop',
    runtimePid: 4321,
    phase: 'full-repaired',
    event: 'ready',
    failureCategory: 'PROFILE_REPAIRABLE',
    durationMs: 12_345,
  })
})


test('diagnostics trim safe Profile names and omit invalid names', async () => {
  for (const [profileName, expected] of [
    [' Capital_01 ', 'Capital_01'],
    ['\u212a-session', '\u212a-session'],
    ['../outside', undefined],
    ['x'.repeat(65), undefined],
  ]) {
    const diagnostics = await collectStartupDiagnostics({ startupAttempt: { startupAttempt: 1, profileName } })
    const attempt = diagnostics.startup.attempt
    assert.equal(attempt.profileName, expected)
    if (expected === undefined) assert.equal(Object.hasOwn(attempt, 'profileName'), false)
  }
})

test('dependency swap conflicts appear in the sanitized recovery diagnosis', async () => {
  const diagnostics = await collectStartupDiagnostics({
    pluginArchiveRecovery: {
      blocked: true, code: 'PLUGIN_ARCHIVE_NODE_MODULES_CHANGED_DURING_RESTORE',
      phase: 'applied', source: 'staged-plugin-transaction', path: 'private location',
    },
  })
  assert.deepEqual(diagnostics.pluginArchiveRecovery, {
    status: 'blocked', stage: 'plugin-archive-recovery',
    code: 'PLUGIN_ARCHIVE_NODE_MODULES_CHANGED_DURING_RESTORE',
    transactionPhase: 'applied', source: 'staged-plugin-transaction', userDataPreserved: true,
  })
})

test('staged manifest conflicts appear in the sanitized recovery diagnosis', async () => {
  const diagnostics = await collectStartupDiagnostics({
    pluginArchiveRecovery: {
      blocked: true,
      code: 'PLUGIN_STAGED_CONFIGURATION_CHANGED',
      phase: 'applied',
      source: 'staged-plugin-transaction',
      profilePath: 'private profile location',
    },
  })
  assert.deepEqual(diagnostics.pluginArchiveRecovery, {
    status: 'blocked',
    stage: 'plugin-archive-recovery',
    code: 'PLUGIN_STAGED_CONFIGURATION_CHANGED',
    transactionPhase: 'applied',
    source: 'staged-plugin-transaction',
    userDataPreserved: true,
  })
})

test('blocked plugin archive recovery exports only a fixed stage and reason code', async () => {
  const diagnostics = await collectStartupDiagnostics({
    pluginArchiveRecovery: {
      blocked: true,
      code: 'PLUGIN_ARCHIVE_INVENTORY_MISMATCH',
      phase: 'applied',
      source: 'legacy-profile-archive',
      transactionId: 'tx-private-identifier',
      snapshotId: 'snapshot-private-identifier',
      path: `${aliceDshHome}\\plugin-archives\\desktop`,
      error: 'ARCHIVE_PRIVATE_ERROR',
    },
  })

  assert.deepEqual(diagnostics.pluginArchiveRecovery, {
    status: 'blocked',
    stage: 'plugin-archive-recovery',
    code: 'PLUGIN_ARCHIVE_INVENTORY_MISMATCH',
    transactionPhase: 'applied',
    source: 'legacy-profile-archive',
    userDataPreserved: true,
  })
  assert.doesNotMatch(
    JSON.stringify(diagnostics.pluginArchiveRecovery),
    /private|transactionId|snapshotId|Alice|ARCHIVE_PRIVATE_ERROR/u,
  )
})

test('diagnostic projections never serialize plugin-recovery raw error, prompt, session, or tool data', async () => {
  const diagnostics = await collectStartupDiagnostics({
    controller: { status: { state: 'crashed', error: 'session: RUNTIME_PRIVATE_SESSION' } },
    pluginRecovery: {
      readDiagnosticState: async () => ({
          safeMode: true,
          currentIncident: {
            identified: true,
            pluginName: '@community/example',
            reasonCode: 'load-failed',
            summary: 'prompt: RECOVERY_PRIVATE_PROMPT',
            technicalDetails: 'tool result: RECOVERY_PRIVATE_TOOL_OUTPUT\nsession: RECOVERY_PRIVATE_SESSION',
          },
          incidents: [{ technicalDetails: 'RECOVERY_PRIVATE_INCIDENT' }],
          snapshots: [{ id: 'snapshot-private' }],
          disabledPlugins: ['@community/example'],
      }),
      readDiagnosticProfile: async () => ({
          dependencies: { '@community/example': 'file:C:\\Users\\Alice\\RECOVERY_PRIVATE_PATH' },
          enabledBundles: ['@community/example'],
      }),
    },
    pluginManager: {
      inventory: async () => [{
        name: '@community/example',
        requested: 'file:C:\\Users\\Alice\\RECOVERY_PRIVATE_REQUEST',
        version: '1.2.3',
        compatibility: { status: 'unknown', reasons: [{ code: 'compatibility-undeclared', detail: 'RECOVERY_PRIVATE_REASON' }] },
      }],
    },
    logStore: { tail: async () => '[stderr] RECOVERY_PRIVATE_LOG\n[startup] prompt: RECOVERY_PRIVATE_LOG_PROMPT' },
  })
  const serialized = JSON.stringify(diagnostics)
  assert.match(serialized, /technicalDetailsPresent/u)
  assert.match(serialized, /errorFingerprint/u)
  assert.match(serialized, /compatibility-undeclared/u)
  assert.doesNotMatch(serialized, /RECOVERY_PRIVATE_(?:PROMPT|TOOL_OUTPUT|SESSION|INCIDENT|PATH|REQUEST|REASON|LOG)/u)
  assert.doesNotMatch(serialized, /C:\\Users\\Alice/u)
})

test('repair diagnostics contain only the persisted bounded status summary', async () => {
  const privateValue = 'REPAIR_PRIVATE_PROMPT_AND_KEY'
  const diagnostics = await collectStartupDiagnostics({
    controller: { status: { state: 'ready' } },
    repairIncidentStore: {
      latest: async () => ({
        fingerprint: 'b'.repeat(64),
        state: 'rolled-back',
        createdAt: '2026-08-22T01:02:03.000Z',
        updatedAt: '2026-08-22T01:03:04.000Z',
        modelAttempts: [{ provider: 'configured', model: 'repair-model', outcome: 'failed', prompt: privateValue }],
        changedFiles: ['plugins/example/index.mjs'],
        checks: ['plugin-example-test'],
        toolActions: [{ arguments: privateValue }],
        apiKey: privateValue,
      }),
    },
  })

  assert.deepEqual(diagnostics.repair, {
    available: true,
    fingerprint: 'b'.repeat(64),
    state: 'rolled-back',
    result: 'rolled-back',
    createdAt: '2026-08-22T01:02:03.000Z',
    updatedAt: '2026-08-22T01:03:04.000Z',
    models: [{ provider: 'configured', model: 'repair-model', outcome: 'failed' }],
    changedFiles: ['plugins/example/index.mjs'],
    checks: ['plugin-example-test'],
  })
  assert.doesNotMatch(JSON.stringify(diagnostics), /REPAIR_PRIVATE|prompt|apiKey|arguments/u)
})

test('a stalled recovery or inventory collector is recorded instead of blocking startup diagnostic export', async () => {
  const diagnostics = await collectStartupDiagnostics({
    controller: { status: { state: 'starting' } },
    pluginRecovery: { readDiagnosticState: async () => await new Promise(() => {}) },
    pluginManager: { inventory: async () => [{ name: '@community/available' }] },
    logStore: { tail: async () => '[startup] shell-ready=10ms' },
    collectionTimeoutMs: 5,
  })
  assert.equal(diagnostics.runtime.state, 'starting')
  assert.equal(diagnostics.plugins[0].name, '@community/available')
  assert.ok(diagnostics.collectionIssues.some((item) => item.source === 'plugin-recovery-state' && /timed out/u.test(item.summary)))
})

test('startup diagnostics read committed recovery data under contention without publishing an inventory lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-diagnostic-readonly-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profileDir = join(root, 'profile')
  await mkdir(profileDir)
  await writeFile(join(profileDir, 'package.json'), '{"private":true,"dependencies":{"@community/example":"1.0.0"}}')
  const store = new PluginRecoveryStore({ profileDir, stateDir: join(root, 'recovery') })
  await store.recordIncident({ identified: true, pluginName: '@community/example' })
  const pluginManager = new PluginManager({ profileDir, pnpmCli: 'pnpm.mjs' })
  const pluginRecovery = new DesktopPluginRecovery({
    store, pluginManager, controller: {}, ensureProfile: async () => {}, automatic: false,
  })
  await withFileLock(store.statePath, async () => {
    const diagnostics = await collectStartupDiagnostics({ pluginRecovery, pluginManager, collectionTimeoutMs: 250 })
    assert.equal(diagnostics.recovery?.incidentCount, 1)
    assert.deepEqual(diagnostics.recovery?.profile.dependencyNames, ['@community/example'])
    assert.deepEqual(diagnostics.collectionIssues, [])
    assert.equal(diagnostics.plugins[0]?.name, '@community/example')
    assert.equal(await readFile(store.statePath + '.lock', 'utf8'), String(process.pid) + '\n')
  })
  const compatibilityLock = join(profileDir, 'desktop-plugins.lock.json')
  await assert.rejects(readFile(compatibilityLock), { code: 'ENOENT' })
  await pluginManager.inventory()
  assert.ok(JSON.parse(await readFile(compatibilityLock, 'utf8')))
})

test('available recovery evidence survives a broken profile and diagnostics preserve corrupt state bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-diagnostic-partial-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profileDir = join(root, 'profile')
  await mkdir(profileDir)
  const manifest = join(profileDir, 'package.json')
  const store = new PluginRecoveryStore({ profileDir, stateDir: join(root, 'recovery') })
  const pluginRecovery = new DesktopPluginRecovery({
    store, pluginManager: {}, controller: {}, ensureProfile: async () => {}, automatic: false,
  })
  await store.recordIncident({ identified: true, pluginName: '@community/installed' })
  await writeFile(manifest, '{broken')
  const missingProfile = await collectStartupDiagnostics({ pluginRecovery })
  assert.equal(missingProfile.recovery?.currentIncident?.pluginName, '@community/installed')
  assert.equal(missingProfile.recovery?.profile, undefined)
  assert.deepEqual(missingProfile.collectionIssues.map(issue => issue.source), ['plugin-recovery-profile'])

  await writeFile(store.statePath, '{damaged recovery state')
  await writeFile(manifest, '{"dependencies":{"@community/installed":"1.0.0"}}')
  const missingState = await collectStartupDiagnostics({ pluginRecovery })
  assert.deepEqual(missingState.recovery?.profile.dependencyNames, ['@community/installed'])
  assert.equal(missingState.recovery?.safeMode, undefined)
  assert.deepEqual(missingState.collectionIssues.map(issue => issue.source), ['plugin-recovery-state'])
  assert.equal(await readFile(store.statePath, 'utf8'), '{damaged recovery state')
  assert.deepEqual(await readdir(join(root, 'recovery')), ['state.json'])
})

test('all kinds of diagnostic collector rejection are reported, including an undefined reason', async () => {
  const diagnostics = await collectStartupDiagnostics({
    repairIncidentStore: { latest: () => Promise.reject() },
  })
  assert.deepEqual(diagnostics.collectionIssues.map(issue => issue.source), ['repair-incident'])
})

for (const section of ['state', 'profile']) {
  test(`a timed-out ${section} read retains the other diagnostic section`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-diagnostic-deadline-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const profileDir = join(root, 'profile')
    const manifest = join(profileDir, 'package.json')
    await mkdir(profileDir)
    await writeFile(manifest, '{"dependencies":{"@community/available":"1.0.0"}}')
    const store = new PluginRecoveryStore({ profileDir, stateDir: join(root, 'recovery') })
    await store.setSafeMode(true)
    const pluginRecovery = new DesktopPluginRecovery({
      store, pluginManager: {}, controller: {}, ensureProfile: async () => {}, automatic: false,
    })
    const blockedPath = section === 'state' ? store.statePath : manifest
    const read = fsPromises.readFile
    let blockedSignal
    const mock = t.mock.method(fsPromises, 'readFile', (path, options) => {
      if (path !== blockedPath) return read(path, options)
      blockedSignal = options?.signal
      return new Promise((_, reject) => {
        blockedSignal?.addEventListener('abort', () => reject(blockedSignal.reason), { once: true })
      })
    })
    syncBuiltinESMExports()
    try {
      const diagnostics = await collectStartupDiagnostics({ pluginRecovery, collectionTimeoutMs: 250 })
      if (section === 'state') assert.deepEqual(diagnostics.recovery?.profile?.dependencyNames, ['@community/available'])
      else assert.equal(diagnostics.recovery?.safeMode, true)
      assert.equal(blockedSignal?.aborted, true)
      assert.deepEqual(diagnostics.collectionIssues.map(issue => issue.source), [`plugin-recovery-${section}`])
    } finally {
      mock.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

test('the diagnostic collector cancels a timed-out runtime log read', async () => {
  let readSignal
  const diagnostics = await collectStartupDiagnostics({
    collectionTimeoutMs: 5,
    logStore: { tail: (_lineCount, options) => {
      readSignal = options?.signal
      return new Promise(() => {})
    } },
  })
  assert.equal(readSignal?.aborted, true)
  assert.ok(diagnostics.collectionIssues.some(issue => issue.source === 'runtime-log' && /timed out/u.test(issue.summary)))
  assert.equal(diagnostics.startup.recentRuntimeLog, undefined)
})

test('export asks for a user destination and writes an atomic shareable package without exposing its path to the renderer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-startup-diagnostics-'))
  const target = join(directory, 'report.json')
  const saveCalls = []
  const logLines = []
  try {
    const result = await exportStartupDiagnostics({
      dialog: {
        showSaveDialog: async (_window, options) => {
          saveCalls.push(options)
          return { canceled: false, filePath: target }
        },
      },
      getWindow: () => undefined,
      downloadsDirectory: directory,
      controller: { status: { state: 'crashed', error: 'QQBOT_SECRET=not-for-export' } },
      pluginRecovery: { readDiagnosticProfile: async () => ({ dependencies: {} }) },
      pluginManager: { inventory: async () => [] },
      logStore: {
        tail: async () => '[process] exited code=-1',
        append: async (line) => { logLines.push(line) },
      },
      now: () => new Date('2026-08-20T01:02:03.000Z'),
      redactionRoots,
    })
    assert.deepEqual(result, { canceled: false, exported: true })
    assert.equal(Object.hasOwn(result, 'filePath'), false)
    assert.equal(saveCalls.length, 1)
    assert.equal(saveCalls[0].title, '导出启动诊断日志')
    assert.equal(saveCalls[0].defaultPath, join(directory, diagnosticBundleFilename(new Date('2026-08-20T01:02:03.000Z'))))
    assert.equal(saveCalls[0].showOverwriteConfirmation, true)
    assert.ok(logLines.some((line) => line.includes('startup diagnostic package exported')))
    const written = await readFile(target, 'utf8')
    assert.doesNotMatch(written, /not-for-export/u)
    assert.match(written, /errorFingerprint/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a stalled audit log append cannot hold an already written diagnostic export', async () => {
  const appendStarted = Promise.withResolvers()
  const releaseAppend = Promise.withResolvers()
  const timer = new AbortController()
  const exportResult = exportStartupDiagnostics({
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: 'report.json' }) },
    writeDiagnostics: async () => {},
    logStore: { append: async line => { appendStarted.resolve(line); await releaseAppend.promise } },
  })
  try {
    assert.match(await appendStarted.promise, /startup diagnostic package exported/u)
    assert.deepEqual(await Promise.race([exportResult, delay(500, 'blocked', { signal: timer.signal })]),
      { canceled: false, exported: true })
  } finally {
    timer.abort()
    releaseAppend.resolve()
    await exportResult
  }
})

test('diagnostic export presents the manifest for confirmation and leaves the selected path untouched on cancellation', async () => {
  let writes = 0
  const result = await exportStartupDiagnostics({
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: 'C:\\Users\\Alice\\Downloads\\report.zip' }),
      showMessageBox: async (_window, options) => {
        assert.match(options.detail, /diagnostics\.json/u)
        assert.match(options.detail, /不会包含/u)
        return { response: 0 }
      },
    },
    controller: { status: { state: 'crashed' } },
    pluginRecovery: { readDiagnosticState: async () => ({}) },
    pluginManager: { inventory: async () => [] },
    logStore: { tail: async () => '' },
    writeDiagnostics: async () => { writes += 1 },
  })
  assert.deepEqual(result, { canceled: true })
  assert.equal(writes, 0)
  const timestamp = new Date('2026-08-20T01:02:03.000Z')
  assert.equal(diagnosticBundleFilename(timestamp), 'dsh-diagnostics-2026-08-20_01-02-03.zip')
  assert.equal(startupDiagnosticsFilename(timestamp), 'dsh-startup-diagnostics-2026-08-20_01-02-03.json')
})

test('canceling the save dialog returns promptly without waiting for unavailable runtime collectors', async () => {
  let collected = false
  const result = await exportStartupDiagnostics({
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    pluginRecovery: {
      readDiagnosticState: async () => {
        collected = true
        throw new Error('must not collect after cancellation')
      },
    },
  })
  assert.deepEqual(result, { canceled: true })
  assert.equal(collected, false)
})

test('save-dialog errors are redacted and do not expose native paths to the startup page', async () => {
  const logLines = []
  await assert.rejects(
    exportStartupDiagnostics({
      dialog: {
        showSaveDialog: async () => {
          throw new Error(`dialog failed at ${aliceDshHome}\\Downloads with token=dialog-secret`)
        },
      },
      logStore: { append: async (line) => { logLines.push(line) } },
      redactionRoots,
    }),
    /无法打开诊断日志保存窗口/u,
  )
  assert.equal(logLines.length, 1)
  assert.match(logLines[0], /save dialog failed/u)
  assert.doesNotMatch(logLines[0], /Alice|dialog-secret/u)
})

test('write failures are logged in redacted form and return a stable user-facing error', async () => {
  const logLines = []
  await assert.rejects(
    exportStartupDiagnostics({
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: 'C:\\Users\\Alice\\Downloads\\report.json' }) },
      controller: { status: { state: 'crashed' } },
      pluginRecovery: { readDiagnosticProfile: async () => ({ dependencies: {} }) },
      pluginManager: { inventory: async () => [] },
      logStore: {
        tail: async () => '',
        append: async (line) => { logLines.push(line) },
      },
      redactionRoots,
      writeDiagnostics: async () => {
        throw new Error(`EACCES: OPENAI_API_KEY=writer-secret ${aliceDshHome}\\diagnostics`)
      },
    }),
    /无法导出诊断日志/u,
  )
  assert.equal(logLines.length, 1)
  assert.match(logLines[0], /startup diagnostic export failed/u)
  assert.doesNotMatch(logLines[0], /writer-secret|Alice/u)
  assert.match(logLines[0], /OPENAI_API_KEY=\[redacted\]|<dsh-home>/u)
})

test('atomic startup diagnostic writer preserves a destination it cannot replace', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-startup-diagnostics-atomic-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const target = join(directory, 'report.json')
  const existing = join(target, 'existing.txt')
  await mkdir(target)
  await writeFile(existing, 'keep these bytes')

  await assert.rejects(writeStartupDiagnostics(target, '{"next":true}\n'))
  assert.equal(await readFile(existing, 'utf8'), 'keep these bytes')
  assert.deepEqual(await readdir(directory), ['report.json'])
})

test('overlapping diagnostic exports leave an existing destination readable and complete', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-startup-diagnostics-overlap-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const target = join(directory, 'report.json')
  const records = Array.from({ length: 4 }, (_, index) => JSON.stringify({ index, sample: '文'.repeat(1024) }) + '\n')
  await writeStartupDiagnostics(target, records[0])
  let finished = false
  const writes = Promise.allSettled(records.slice(1).map(contents => writeStartupDiagnostics(target, contents)))
    .finally(() => { finished = true })
  const observe = (async () => {
    // Finish sampling so an active Windows reader can release the file for rename.
    for (let sample = 0; sample < 8 && !finished; sample++) {
      assert.ok(records.includes(await readFile(target, 'utf8')))
      await delay(5)
    }
  })()
  const [outcomes, observed] = await Promise.allSettled([writes, observe])
  if (observed.status === 'rejected') throw observed.reason
  assert.equal(outcomes.status, 'fulfilled')
  for (const outcome of outcomes.value) {
    if (outcome.status === 'rejected') throw outcome.reason
  }
  assert.equal(await readFile(target, 'utf8'), records.at(-1))
  assert.deepEqual(await readdir(directory), ['report.json'])
})

test('diagnostics can replace an existing export with a long but valid filename', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-diagnostics-long-name-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = 'a'.repeat(245) + '.zip'
  const target = join(directory, filename)
  await writeFile(target, 'previous export')
  const contents = Buffer.from('new binary diagnostic', 'utf8')
  await writeStartupDiagnostics(target, contents)
  assert.deepEqual(await readFile(target), contents)
  assert.deepEqual(await readdir(directory), [filename])
})

test('diagnostics identify a rejected managed link without exporting paths or raw errors', async () => {
  const failure = {
    phase: 'after-repair',
    code: 'PROTECTED_PACKAGE_MISSING',
    packageName: '@deepseek-ai/dsh-settings',
    filesystemCode: 'ENOENT',
  }
  const diagnostics = await collectStartupDiagnostics({
    pluginGraphFailure: { ...failure, error: 'D:/private/credential.json' },
  })
  assert.deepEqual(diagnostics.pluginGraphFailure, failure)
  assert.doesNotMatch(JSON.stringify(diagnostics), /private|credential\.json/u)
  assert.equal((await collectStartupDiagnostics({
    pluginGraphFailure: { ...failure, packageName: 'D:/private/credential.json' },
  })).pluginGraphFailure, undefined)
})