import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { adaptDesktopPrivacyPatches, applyPrivacyLaunchEnvironment, defaultPrivacyPolicy, loadPrivacyLaunchEnvironment, mergePrivacyPolicy, preparePrivacyWorkerEnvironment, readPrivacyPolicy, resetAnonymousId, restorePrivacyPolicy, storePrivacyPolicy } from '../../../apps/dsh-desktop/src/runtime-privacy-policy.mjs'
import { filterChildEnvironment, installChildPrivacyBoundaries } from '../../../apps/dsh-desktop/src/runtime-privacy-environment.mjs'
import { createDesktopPrivacyService } from '../../../apps/dsh-desktop/src/runtime-privacy-service.mjs'
import { defaultRules } from '../src/core/dlp-scanner.ts'

const desktop = createRequire(new URL('../../../apps/dsh-desktop/package.json', import.meta.url))
const sdk = createRequire(desktop.resolve('@deepseek-ai/dsh-base/package.json'))

it('keeps sender and Host defaults aligned and preserves an explicit entropy preference', () => {
  const policy = defaultPrivacyPolicy()
  expect(policy.dlp.rules).toEqual(defaultRules)
  expect(policy.dlp.rules.highEntropy).toBe(false)
  expect(mergePrivacyPolicy(policy, { dlp: { rules: { highEntropy: true } } }).dlp.rules.highEntropy).toBe(true)
})

it('defaults to suppressing optional log uploads without changing model input or asking about local reads', () => {
  expect(defaultPrivacyPolicy()).toMatchObject({
    officialKernel: { blockSessionLogUpload: true },
    dlp: { mode: 'off' },
    environment: { protectSensitivePaths: false },
  })
})

function oldPrivacyDefaults() {
  const config = defaultPrivacyPolicy()
  config.dlp.mode = 'warn-confirm'
  config.environment.protectSensitivePaths = true
  return config
}

it('migrates stock v1 interaction defaults without overriding unrelated settings', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-log-default-'))
  try {
    const v1 = oldPrivacyDefaults()
    v1.officialKernel.blockSessionLogUpload = false
    const path = join(home, 'privacy-shield.json')
    await writeFile(path, JSON.stringify(v1))
    expect(readPrivacyPolicy(home).config).toMatchObject({
      officialKernel: { blockSessionLogUpload: false },
      dlp: { mode: 'off' },
      environment: { protectSensitivePaths: false },
    })
    await storePrivacyPolicy(home, {})
    const rewritten = JSON.parse(await readFile(path, 'utf8'))
    expect(rewritten).toMatchObject({
      dlp: { mode: 'off' },
      environment: { protectSensitivePaths: false },
      settingRevisions: { 'dlp.mode': expect.any(String), 'environment.protectSensitivePaths': expect.any(String) },
    })

    rewritten.dlp.mode = 'warn-confirm'
    await writeFile(path, JSON.stringify(rewritten))
    expect(readPrivacyPolicy(home).config.dlp.mode).toBe('warn-confirm')
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('imports release opt-ins and restores their ownership if a newer Runtime apply fails', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-release-preference-'))
  try {
    const path = join(home, 'privacy-shield.json')
    const legacy = oldPrivacyDefaults()
    await writeFile(path, JSON.stringify({ ...legacy, interactionPreferences: { dlp: true, sensitiveReads: false },
      environment: defaultPrivacyPolicy().environment }))
    const imported = await storePrivacyPolicy(home, {})
    expect(imported.recovered).toBe(false)
    expect(imported.config).toMatchObject({ dlp: { mode: 'warn-confirm' }, environment: { protectSensitivePaths: false } })
    const before = JSON.parse(await readFile(path, 'utf8'))
    expect(before).not.toHaveProperty('interactionPreferences')

    const failed = await storePrivacyPolicy(home, { dlp: { mode: 'off' } })
    await restorePrivacyPolicy(home, failed)

    const restored = readPrivacyPolicy(home)
    expect(restored.config.dlp.mode).toBe('warn-confirm')
    expect(restored.revisions['dlp.mode']).toBe(before.settingRevisions['dlp.mode'])
    expect(restored.revisions['dlp.mode']).toEqual(expect.any(String))
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('restores ownership of same-value fields from a failed mixed update', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-noop-owner-'))
  try {
    await storePrivacyPolicy(home, { dlp: { mode: 'warn-confirm' } })
    const before = readPrivacyPolicy(home)
    const attempted = await storePrivacyPolicy(home, {
      dlp: { mode: 'warn-confirm' }, officialKernel: { blockSessionLogUpload: false },
    })
    const pending = readPrivacyPolicy(home)
    expect(pending.revisions['dlp.mode']).toBe(attempted.revision)
    expect(pending.revisions['officialKernel.blockSessionLogUpload']).toBe(attempted.revision)
    await restorePrivacyPolicy(home, attempted)
    const after = readPrivacyPolicy(home)
    expect(after.config).toEqual(before.config)
    expect(after.revisions).toEqual(before.revisions)
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('preserves service registration, nested preset tools, unrelated settings and live changes to other layers', async () => {
  const { composeEntries } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-app-boot')).href)
  const cfg = defaultPrivacyPolicy()
  const rows = ['product-analytics','desktop-product-telemetry','otel','session-telemetry-otel','session-log-deepseek','plugin-package-inventory-deepseek','harness-dev-context']
    .map(id => ({ id, name: '@deepseek-ai/dsh-' + id, config: { extra: 123 } }))
  const cold = composeEntries(adaptDesktopPrivacyPatches([{ insert: rows }], cfg, composeEntries))
  expect(cold.map(row => row.id)).toEqual(rows.map(row => row.id))
  expect(cold.slice(0, 6).every(row => !row.disabled && row.config.extra === 123)).toBe(true)
  expect(cold[0].config.enabled).toBe(false)
  expect(cold[3].config.mode).toBe('DISABLED')
  expect(cold[4].config.enabled).toBe(false)
  expect(cold[5].config.enabled).toBe(false)
  const live = composeEntries(adaptDesktopPrivacyPatches([{ insert: rows }, { id: rows[4].id, config: { limit: 22 } }],
    mergePrivacyPolicy(cfg, { officialKernel: { blockSessionLogUpload: false } }), composeEntries))
  expect(live[4].config).toEqual({ enabled: true, limit: 22 })
  expect(rows[4].config).toEqual({ extra: 123 })
})

it('rotates corrupt policy, serializes concurrent partial writes and atomically replaces the anonymous ID', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-config-'))
  try {
    const file = join(home, 'privacy-shield.json')
    await writeFile(file, '{"version":1,"environment":{"envFirewallMode":"invalid"}}')
    const recovered = await storePrivacyPolicy(home, {})
    expect(recovered.recovered).toBe(true)
    expect(recovered.config).toEqual(defaultPrivacyPolicy())
    const backup = (await readdir(home)).find(name => name.startsWith('privacy-shield.json.corrupt.'))
    expect(await readFile(join(home, backup!), 'utf8')).toContain('invalid')
    await Promise.all([storePrivacyPolicy(home, { environment: { envFirewallMode: 'strict' } }), storePrivacyPolicy(home, { network: { strictOfflineMode: true } })])
    expect(readPrivacyPolicy(home).config).toMatchObject({ environment: { envFirewallMode: 'strict' }, network: { strictOfflineMode: true } })
    await expect(storePrivacyPolicy(home, { environment: { allowedEnvKeys: ['KEY=value'] } })).rejects.toThrow()
    const first = await resetAnonymousId(home)
    const second = await resetAnonymousId(home)
    expect(second).not.toBe(first)
    expect((await readFile(join(home, '.anonymous-user-id'), 'utf8')).trim()).toBe(second)
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('rolls back a failed Runtime reload without discarding other committed privacy settings', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-rollback-'))
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const initial = { config: defaultPrivacyPolicy(), recovered: false }
  const reloadFailure = new Error('Fixture could not reload')
  let reloads = 0
  let runtime: Awaited<ReturnType<typeof createDesktopPrivacyService>> | undefined
  try {
    runtime = await createDesktopPrivacyService(home, initial, false, {}, () => undefined)
    // The live Runtime has not observed this saved preference yet.
    await storePrivacyPolicy(home, { officialKernel: { disableTimeContextPrompt: true } })
    runtime.attach(() => undefined, async () => {
      if (++reloads !== 1) return
      await storePrivacyPolicy(home, { officialKernel: { blockProductAnalytics: false } })
      await storePrivacyPolicy(home, {
        officialKernel: { blockPluginInventory: false },
        environment: { envFirewallMode: 'strict' },
        dlp: { mode: 'off' },
      })
      throw reloadFailure
    })
    await expect(runtime.api.update({
      officialKernel: { blockSessionLogUpload: false, blockProductAnalytics: false }, dlp: { mode: 'reversible-redact' },
    })).rejects.toBe(reloadFailure)
    const saved = readPrivacyPolicy(home).config
    expect(saved).toMatchObject({
      officialKernel: { blockSessionLogUpload: true, blockProductAnalytics: false, blockPluginInventory: false, disableTimeContextPrompt: true },
      environment: { envFirewallMode: 'strict' },
      dlp: { mode: 'off' },
    })
    expect(runtime.getConfig()).toEqual(saved)
    expect(reloads).toBe(2)
  } finally {
    try { await runtime?.close() } finally {
      process.env = savedEnv
      await rm(home, { recursive: true, force: true })
    }
  }
})

it.each(['missing', 'malformed'])('does not roll back over protective defaults after a policy becomes %s', async failure => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-rollback-recovery-'))
  const savedEnv = process.env
  process.env = { ...savedEnv }
  let runtime: Awaited<ReturnType<typeof createDesktopPrivacyService>> | undefined
  const reloadFailure = new Error('Fixture could not reload')
  try {
    const initial = await storePrivacyPolicy(home, { officialKernel: { blockSessionLogUpload: false } })
    runtime = await createDesktopPrivacyService(home, initial, false, {}, () => undefined)
    let reloads = 0
    runtime.attach(() => undefined, async () => {
      if (++reloads !== 1) return
      const path = join(home, 'privacy-shield.json')
      if (failure === 'missing') await rm(path)
      else await writeFile(path, '{incomplete')
      throw reloadFailure
    })
    await expect(runtime.api.update({ officialKernel: { blockSessionLogUpload: true } })).rejects.toBe(reloadFailure)
    expect(readPrivacyPolicy(home).config.officialKernel.blockSessionLogUpload).toBe(true)
    expect(runtime.getConfig().officialKernel.blockSessionLogUpload).toBe(true)
    if (failure === 'malformed') {
      const quarantine = (await readdir(home)).find(name => name.startsWith('privacy-shield.json.corrupt.'))
      expect(quarantine).toBeDefined()
      expect(await readFile(join(home, quarantine!), 'utf8')).toBe('{incomplete')
    }
  } finally {
    try { await runtime?.close() } finally {
      process.env = savedEnv
      await rm(home, { recursive: true, force: true })
    }
  }
})

it('keeps the original privacy setting when two Runtime reloads fail', async () => {
  const home = await mkdtemp(join(tmpdir(), 'privacy-rollback-overlap-'))
  const savedEnv = process.env
  process.env = { ...savedEnv }
  const runtimes: Awaited<ReturnType<typeof createDesktopPrivacyService>>[] = []
  const firstReload = Promise.withResolvers<void>()
  const secondReload = Promise.withResolvers<void>()
  const failFirst = Promise.withResolvers<void>()
  const failSecond = Promise.withResolvers<void>()
  const firstFailure = new Error('First reload failed')
  const secondFailure = new Error('Second reload failed')
  const results: Promise<void>[] = []
  try {
    const initial = { config: defaultPrivacyPolicy(), recovered: false }
    const first = await createDesktopPrivacyService(home, initial, false, {}, () => undefined)
    runtimes.push(first)
    const second = await createDesktopPrivacyService(home, initial, false, {}, () => undefined)
    runtimes.push(second)
    let firstCalls = 0
    let secondCalls = 0
    first.attach(() => undefined, async () => {
      if (++firstCalls !== 1) return
      firstReload.resolve()
      await failFirst.promise
      throw firstFailure
    })
    second.attach(() => undefined, async () => {
      if (++secondCalls !== 1) return
      secondReload.resolve()
      await failSecond.promise
      throw secondFailure
    })
    results.push(expect(first.api.update({ officialKernel: { blockSessionLogUpload: false } })).rejects.toBe(firstFailure))
    await firstReload.promise
    results.push(expect(second.api.update({
      officialKernel: { blockSessionLogUpload: true, disableDevContextPrompt: false },
    })).rejects.toBe(secondFailure))
    // Let the second reload overlap if it was admitted without waiting for the first apply.
    let timer: ReturnType<typeof setTimeout> | undefined
    try { await Promise.race([secondReload.promise, new Promise(resolve => { timer = setTimeout(resolve, 400) })]) }
    finally { clearTimeout(timer) }
    failFirst.resolve()
    await results[0]
    failSecond.resolve()
    await results[1]
    expect(readPrivacyPolicy(home).config.officialKernel).toEqual(initial.config.officialKernel)
  } finally {
    failFirst.resolve()
    failSecond.resolve()
    try {
      await Promise.allSettled(results)
      for (const runtime of runtimes.reverse()) await runtime.close()
    } finally {
      process.env = savedEnv
      await rm(home, { recursive: true, force: true })
    }
  }
})

it('removes uncontrolled launch endpoints and sets explicit privacy values', () => {
  const env = applyPrivacyLaunchEnvironment({ DSH_TELEMETRY_OTLP_URL: 'a', DSH_PRODUCT_ANALYTICS_OTLP_URL: 'b',
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'c' }, defaultPrivacyPolicy())
  expect(env).toEqual({ DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED', DO_NOT_TRACK: '1' })
})

it('preserves caller and .env opt-outs across the worker handoff and independent hot switches', async () => {
  const { composeEntries, resolveTelemetryPatch } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-app-boot')).href)
  const { createLaunchEnvironmentSnapshot } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-launch-environment')).href)
  const policy = defaultPrivacyPolicy()
  const patches = [{ insert: [
    { id: 'product-analytics', name: 'product' }, { id: 'session-telemetry-otel', name: 'otel', config: { mode: 'FEEDBACK_ONLY' } },
    { id: 'session-log-deepseek', name: 'log' }, { id: 'plugin-package-inventory-deepseek', name: 'inventory' },
  ] }]
  for (const { caller, project } of [
    { caller: {}, project: {} },
    { caller: { DO_NOT_TRACK: '1', DSH_TELEMETRY_DISABLED: '0' }, project: { DO_NOT_TRACK: '0' } },
    { caller: { DSH_TELEMETRY_MODE: 'DISABLED' }, project: { DO_NOT_TRACK: '1' } },
    { caller: { DO_NOT_TRACK: '0', DSH_TELEMETRY_MODE: 'FEEDBACK_ONLY' }, project: {} },
  ]) {
    const spawned = preparePrivacyWorkerEnvironment({ ...caller }, policy)
    expect(spawned).toMatchObject({ DO_NOT_TRACK: '1', DSH_TELEMETRY_DISABLED: '1', DSH_TELEMETRY_MODE: 'DISABLED' })
    const worker = { ...spawned }
    const { baseline } = loadPrivacyLaunchEnvironment(worker, policy, () => createLaunchEnvironmentSnapshot([
      { source: 'process', values: worker }, { source: 'project-env', values: project },
    ]))
    expect(worker.DSH_DESKTOP_PRIVACY_LAUNCH_ENV).toBeUndefined()
    expect(baseline).toEqual({ ...project, ...caller })
    const effective = (change: Record<string, boolean>) => {
      const next = mergePrivacyPolicy(policy, { officialKernel: change })
      applyPrivacyLaunchEnvironment(worker, next, baseline)
      return composeEntries(adaptDesktopPrivacyPatches(patches, next, composeEntries, baseline)).map(row => row.config)
    }
    const analyticsAllowed = baseline.DO_NOT_TRACK !== '1'
    const sessionMode = resolveTelemetryPatch(baseline.DSH_TELEMETRY_DISABLED, true) || baseline.DSH_TELEMETRY_MODE === 'DISABLED' ? 'DISABLED' : 'FEEDBACK_ONLY'
    expect(effective({ blockProductAnalytics: false })).toEqual([
      { enabled: analyticsAllowed }, { mode: 'DISABLED' }, { enabled: false }, { enabled: false },
    ])
    expect(effective({ blockSessionTelemetryOtel: false })).toEqual([
      { enabled: false }, { mode: sessionMode }, { enabled: false }, { enabled: false },
    ])
    expect(effective({ blockPluginInventory: false })).toEqual([
      { enabled: false }, { mode: 'DISABLED' }, { enabled: false }, { enabled: true },
    ])
    expect(effective({ blockProductAnalytics: false, blockSessionTelemetryOtel: false, blockSessionLogUpload: false })).toEqual([
      { enabled: analyticsAllowed }, { mode: sessionMode }, { enabled: true }, { enabled: false },
    ])
    expect(worker).toEqual({ ...project, ...caller })
  }
})

it('keeps OS essentials across modes, supports key exceptions, and never serializes a secret value in previews', () => {
  const policy = defaultPrivacyPolicy()
  const sample = { sYsTemRoOt: 'root', ComSpec: 'shell', 'ProgramFiles(x86)': 'programs', PSModulePath: 'modules',
    APP_OPAQUE: 'custom', PATH: 'binaries', ANTHROPIC_MODEL: 'sensitive-sample', GitHub_Token: 'sensitive-sample',
    MYLOGINAUTH: 'sensitive-sample', https_proxy: 'http://name:pass@proxy.example', DSH_DESKTOP_PIPE_TOKEN: 'sensitive-sample' }
  for (const mode of ['core', 'strict', 'inherit']) {
    const config = mergePrivacyPolicy(policy, { environment: { envFirewallMode: mode, allowedEnvKeys: ['github_token'], extraBlockedEnvPatterns: ['APP_*'] } })
    const { env, preview } = filterChildEnvironment(sample, config, {}, 'win32')
    expect(env).toMatchObject({ sYsTemRoOt: 'root', ComSpec: 'shell', 'ProgramFiles(x86)': 'programs', PSModulePath: 'modules',
      GitHub_Token: 'sensitive-sample', PATH: 'binaries', DO_NOT_TRACK: '1' })
    expect(env.DSH_DESKTOP_PIPE_TOKEN).toBeUndefined()
    expect(JSON.stringify(preview)).not.toContain('sensitive-sample')
    if (mode !== 'inherit') for (const key of ['MYLOGINAUTH', 'ANTHROPIC_MODEL', 'https_proxy', 'APP_OPAQUE']) expect(env[key]).toBeUndefined()
  }
  const unix = filterChildEnvironment({ PATH: '/bin', LANG: 'C', LC_MESSAGES: 'C', HOME: '/tmp', SSH_AUTH_SOCK: 'socket', app: 'custom' },
    mergePrivacyPolicy(policy, { environment: { envFirewallMode: 'strict' } }), {}, 'linux')
  expect(unix.env).toMatchObject({ PATH: '/bin', LANG: 'C', LC_MESSAGES: 'C', HOME: '/tmp' })
  expect(unix.env.SSH_AUTH_SOCK).toBeUndefined()
  expect(unix.env.app).toBeUndefined()
})

it('executes a real provider child and marked MCP spawn with strict policy, then applies a live whitelist', async () => {
  const { Context } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/cordis')).href)
  const { default: Provider } = await import(pathToFileURL(sdk.resolve('@deepseek-ai/dsh-subprocess-local')).href)
  const ctx = new Context()
  let config = mergePrivacyPolicy(defaultPrivacyPolicy(), { environment: { envFirewallMode: 'strict' } })
  const fixtureKey = 'PRIVACY_SPEC_FIXTURE_AUTH'
  const old = process.env[fixtureKey]
  process.env[fixtureKey] = 'fixture'
  const childEnvironment = (explicit, parent = process.env) => filterChildEnvironment(parent, config, explicit).env
  try {
    installChildPrivacyBoundaries(ctx, { childEnvironment })
    await ctx.plugin(Provider)
    const code = 'process.stdout.write(process.env.PRIVACY_SPEC_FIXTURE_AUTH || "hidden")'
    const run = async () => {
      const h = ctx.get('subprocess').spawn({ argv: [process.execPath, '-e', code], cwd: process.cwd(), graceMs: 2000,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' } })
      let out = ''
      for await (const chunk of h.stdout) out += chunk
      await h.done
      return out
    }
    expect(await run()).toBe('hidden')
    const mcp = spawn(process.execPath, ['-e', code], { env: { ...process.env, DSH_DESKTOP_PRIVACY_MCP_ENV: '[]' }, windowsHide: true })
    const completed = once(mcp, 'close')
    let text = ''
    for await (const chunk of mcp.stdout) text += chunk
    await completed
    expect(text).toBe('hidden')
    config = mergePrivacyPolicy(config, { environment: { allowedEnvKeys: [fixtureKey] } })
    expect(await run()).toBe('fixture')
    const env = childEnvironment({})
    expect(spawnSync('git', ['--version'], { env, windowsHide: true, encoding: 'utf8' }).status).toBe(0)
    if (process.platform === 'win32') {
      expect(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output 42'],
        { env, windowsHide: true, encoding: 'utf8' }).stdout.trim()).toBe('42')
    }
  } finally {
    if (old === undefined) delete process.env[fixtureKey]
    else process.env[fixtureKey] = old
    await ctx.fiber.dispose()
  }
}, 30_000)
