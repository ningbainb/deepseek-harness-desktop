import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV,
  isDesktopWorkspaceFileOpenToken,
} from '@ningbainb/dsh-desktop-compat/workspace-file-open-policy'
import {
  DEFAULT_STARTUP_TIMEOUT_MS,
  DESKTOP_REMOTE_HOST_ENV,
  DshRuntimeController,
  computeRestartDelay,
  createRuntimeInvocation,
  quoteWindowsCommandLineArgument,
  formatRuntimeExit,
  forceKillChildProcessTree,
  parseDshReadyUrl,
  probeHttpReady,
  redactDshReadyUrlToken,
  terminateChildProcessTree,
  resolveDesktopRuntimeHost,
  runtimeEntryPath,
  validateLoopbackUrl,
} from '../src/runtime-controller.mjs'
import { RUNTIME_REVIEW_DEVICE_GATE_ENV } from '../src/runtime-review-device-gate.mjs'
import { listenRuntimeShutdownControl, RUNTIME_SHUTDOWN_CONTROL_ENV } from '../src/runtime-shutdown-control.mjs'

const desktopRequire = createRequire(new URL('../package.json', import.meta.url))

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.exitCode = null
    this.killed = false
  }

  kill() {
    this.killed = true
    this.exitCode = 0
    queueMicrotask(() => this.emit('exit', 0, 'SIGTERM'))
    return true
  }
}

test('stdout and stderr mask split structured credentials independently for logs and observers across child lifetimes', async t => {
  let child
  const lines = []
  const logged = []
  const controller = new DshRuntimeController({
    cliPath: '/runtime/dsh', cwd: process.cwd(), dshHome: '/isolated-home', autoRestart: false,
    spawnProcess: () => { child = new FakeChild(); return child },
    probeReady: async () => {}, terminateProcessTree: async active => active.kill(),
    logStore: { append: async line => { logged.push(line) } },
  })
  controller.on('line', entry => lines.push(entry.line))
  t.after(() => controller.stop())
  async function ready() {
    const pending = controller.start()
    child.stdout.write('dsh web: http://127.0.0.1:43125\ndsh desktop web: ready\n')
    await pending
  }
  await ready()
  child.stdout.write('{"auth_token":\n{"sub": [\n"private-first",\n')
  child.stderr.write('normal diagnostic\n')
  child.stdout.write('{"quoted": "}\\"["}\n]}, "duration": 5}\nnext task complete\n')
  child.stderr.write('"credential": [\n')
  child.stderr.write('[worker] new unrelated diagnostic\n')
  child.stderr.write('{"token"\n :\n ["private-after-colon"], "public": true}\n')
  child.stdout.write('{"password":{\n')
  const previous = child
  await controller.stop()
  await ready()
  child.stdout.write('"public": "new process"\n')
  previous.stdout.write('"private-late"\n')
  for (const records of [lines, logged]) {
    const text = records.join('\n')
    assert.doesNotMatch(text, /private-first|private-late|private-after-colon/u)
    for (const expected of ['normal diagnostic', '"duration": 5', 'next task complete', '[worker] new unrelated diagnostic', '"public": true', '"public": "new process"']) {
      assert.ok(text.includes(expected), expected)
    }
  }
})

test('ready parser accepts only the official loopback URL line', () => {
  assert.equal(parseDshReadyUrl('dsh web: http://127.0.0.1:43125'), 'http://127.0.0.1:43125/')
  assert.equal(
    parseDshReadyUrl('dsh web: http://127.0.0.1:43125/?token=launch_token-123'),
    'http://127.0.0.1:43125/?token=launch_token-123',
  )
  assert.equal(parseDshReadyUrl('prefix dsh web: http://127.0.0.1:43125'), undefined)
  assert.throws(() => validateLoopbackUrl('https://127.0.0.1:43125'), /loopback HTTP/)
  assert.throws(() => validateLoopbackUrl('http://example.com:43125'), /loopback HTTP/)
  assert.throws(() => validateLoopbackUrl('http://user:pass@127.0.0.1:43125'), /credentials/)
  assert.throws(
    () => parseDshReadyUrl('dsh web: http://127.0.0.1:43125/admin?token=launch_token-123'),
    /loopback root/,
  )
  assert.throws(
    () => parseDshReadyUrl('dsh web: http://127.0.0.1:43125/?token=launch_token-123&debug=1'),
    /only one launch token/,
  )
  assert.throws(
    () => parseDshReadyUrl('dsh web: http://127.0.0.1:43125/?token=short'),
    /invalid launch token/,
  )
  assert.equal(
    redactDshReadyUrlToken('dsh web: http://127.0.0.1:43125/?token=launch_token-123'),
    'dsh web: http://127.0.0.1:43125/?token=[redacted]',
  )
})

test('restart schedule is bounded and exponential', () => {
  assert.equal(computeRestartDelay(0), 500)
  assert.equal(computeRestartDelay(1), 1_500)
  assert.equal(computeRestartDelay(2), 4_500)
  assert.equal(computeRestartDelay(3), undefined)
})

test('Windows shutdown terminates the complete runtime process tree', async () => {
  const calls = []
  const child = {
    pid: 43125,
    exitCode: null,
    kill: (signal) => calls.push({ fallback: signal }),
  }
  await terminateChildProcessTree(child, {
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    execFileFn: (executable, args, options, callback) => {
      calls.push({ executable, args, options })
      callback(null)
    },
  })
  assert.deepEqual(calls, [{
    executable: 'C:\\Windows\\System32\\taskkill.exe',
    args: ['/PID', '43125', '/T', '/F'],
    options: { windowsHide: true, timeout: 5_000 },
  }])
})

test('default startup budget tolerates first-run Windows scanning', () => {
  assert.equal(DEFAULT_STARTUP_TIMEOUT_MS, 600_000)
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
  })
  assert.equal(controller.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS)
})

test('cold startup still loading after three minutes reaches readiness without killing or respawning its Runtime', async context => {
  const child = new FakeChild()
  const timers = new Set()
  let elapsed = 0, spawns = 0, terminations = 0
  const controller = new DshRuntimeController({
    cliPath: '/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js',
    cwd: process.cwd(), dshHome: '/isolated-home', platform: 'linux', autoRestart: false,
    now: () => elapsed,
    spawnProcess: () => { spawns++; return child },
    probeReady: async () => {},
    terminateProcessTree: async () => { terminations++; child.kill() },
    schedule: (callback, delay) => {
      const timer = { callback, deadline: elapsed + delay }
      timers.add(timer)
      return timer
    },
    cancelSchedule: timer => timers.delete(timer),
  })
  context.after(() => controller.stop())
  const pending = controller.start()
  pending.catch(() => {})
  elapsed = 240_000
  for (const timer of [...timers]) {
    if (timer.deadline <= elapsed) { timers.delete(timer); timer.callback() }
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(controller.status.state, 'starting', 'Disk loading after the old deadline must retain its Runtime')
  assert.equal(terminations, 0)
  child.stdout.write('dsh web: http://127.0.0.1:43125\ndsh desktop web: ready\n')
  assert.equal(await pending, 'http://127.0.0.1:43125/')
  assert.equal(controller.status.state, 'ready')
  assert.equal(spawns, 1)
  assert.equal(terminations, 0)
  assert.equal(timers.size, 0, 'Successful readiness cancels its bounded startup timer')
})

test('Desktop HTTP startup waits for completion after the official Web URL before probing', async context => {
  const child = new FakeChild()
  const probes = []
  const controller = new DshRuntimeController({
    cliPath: '/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js',
    cwd: process.cwd(), dshHome: '/isolated-home', platform: 'linux', autoRestart: false,
    spawnProcess: () => child,
    probeReady: async url => { probes.push(url) },
    terminateProcessTree: async () => child.kill(),
  })
  context.after(() => controller.stop())
  const pending = controller.start()
  pending.catch(() => {})
  child.stdout.write('dsh web: http://127.0.0.1:43125/?token=launch_token-123\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(controller.status.state, 'starting')
  assert.deepEqual(probes, [])
  child.stderr.write('dsh desktop web: ready\n')
  child.stdout.write('prefix dsh desktop web: ready\n')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(probes, [])
  child.stdout.write('dsh desktop web: rea')
  child.stdout.write('dy\n')
  assert.equal(await pending, 'http://127.0.0.1:43125/?token=launch_token-123')
  assert.deepEqual(probes, ['http://127.0.0.1:43125/?token=launch_token-123'])
})

test('Desktop HTTP exit before completion cannot become successful readiness', async context => {
  const child = new FakeChild()
  const controller = new DshRuntimeController({
    cliPath: '/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js',
    cwd: process.cwd(), dshHome: '/isolated-home', platform: 'linux', autoRestart: false,
    spawnProcess: () => child, probeReady: async () => {},
    terminateProcessTree: async () => child.kill(),
  })
  context.after(() => controller.stop())
  const pending = controller.start()
  pending.catch(() => {})
  child.stdout.write('dsh web: http://127.0.0.1:43125\n')
  await new Promise(resolve => setImmediate(resolve))
  child.exitCode = 1
  child.emit('exit', 1, null)
  await assert.rejects(pending)
  assert.equal(controller.status.state, 'crashed')
})

test('Windows runtime wrapper waits for the GUI child and preserves its hidden console host', () => {
  const invocation = createRuntimeInvocation({
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    executable: "C:\\Program Files\\DeepSeek's Harness\\DeepSeek Harness Desktop.exe",
    cliPath: 'C:\\Program Files\\DeepSeek Harness\\resources\\app.asar.unpacked\\dsh\\bin.js',
  })

  assert.equal(
    invocation.executable,
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  )
  assert.deepEqual(invocation.args.slice(0, 4), [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
  ])
  assert.equal(invocation.args.includes('-WindowStyle'), false)
  assert.equal(invocation.args.includes('Hidden'), false)
  assert.match(invocation.runtimeControlToken, /^[a-f0-9]{48}$/u)
  const script = Buffer.from(invocation.args[4], 'base64').toString('utf16le')
  assert.match(script, /DeepSeek''s Harness/u)
  assert.match(script, /\[System\.Diagnostics\.ProcessStartInfo\]::new\(\)/u)
  assert.match(script, /\[System\.Diagnostics\.Process\]::new\(\)/u)
  assert.doesNotMatch(script, /\bNew-Object\b/u)
  assert.match(script, /\$startInfo\.FileName = /u)
  assert.match(script, /\$startInfo\.Arguments = '--expose-internals --require (?:"[^"]+"|\S*windows-console-preload\.cjs)/u)
  assert.match(script, /--profile desktop/u)
  assert.match(script, /--port 0/u)
  assert.match(script, /--no-open/u)
  assert.match(script, /\$startInfo\.UseShellExecute = \$false/u)
  assert.match(script, /\$startInfo\.CreateNoWindow = \$false/u)
  assert.match(script, /ProcessWindowStyle\]::Hidden/u)
  assert.match(script, /\$runtime\.WaitForExit\(\)/u)
  assert.match(script, new RegExp(`dsh desktop runtime pid ${invocation.runtimeControlToken}:`, 'u'))
  assert.match(script, /exit \$runtime\.ExitCode/u)
})

test('Windows ProcessStartInfo argv quoting preserves spaces, quotes, empty values, and trailing slashes', () => {
  assert.equal(quoteWindowsCommandLineArgument('plain'), 'plain')
  assert.equal(quoteWindowsCommandLineArgument(''), '""')
  assert.equal(quoteWindowsCommandLineArgument('two words'), '"two words"')
  assert.equal(quoteWindowsCommandLineArgument('say"hello'), '"say\\"hello"')
  assert.equal(quoteWindowsCommandLineArgument('C:\\two words\\'), '"C:\\two words\\\\"')
})

test('non-Windows runtime launch remains a direct argv spawn', () => {
  const invocation = createRuntimeInvocation({
    platform: 'linux',
    executable: '/opt/deepseek-harness',
    cliPath: '/opt/dsh/bin.js',
    preferredPort: 43_125,
  })
  assert.deepEqual(invocation, {
    executable: '/opt/deepseek-harness',
    args: ['--expose-internals', '/opt/dsh/bin.js', '--profile', 'desktop', '--port', '43125', '--no-open'],
  })
  assert.equal(invocation.args.filter((argument) => argument === '--no-open').length, 1)
})

test('desktop LAN binding is explicit, validated, and appended after the default launcher flags', () => {
  assert.equal(DESKTOP_REMOTE_HOST_ENV, 'DSH_DESKTOP_REMOTE_HOST')
  assert.equal(resolveDesktopRuntimeHost(undefined), undefined)
  assert.equal(resolveDesktopRuntimeHost(''), undefined)
  assert.equal(resolveDesktopRuntimeHost('127.0.0.1'), '127.0.0.1')
  assert.equal(resolveDesktopRuntimeHost('0.0.0.0'), '0.0.0.0')
  assert.throws(() => resolveDesktopRuntimeHost('192.168.225.105'), /runtime host/u)
  const invocation = createRuntimeInvocation({
    platform: 'linux',
    executable: '/opt/deepseek-harness',
    cliPath: '/opt/dsh/bin.js',
    runtimeHost: '0.0.0.0',
  })
  assert.deepEqual(invocation.args.slice(-2), ['--host', '0.0.0.0'])
  assert.equal(invocation.args.at(-3), '--no-open')
  assert.throws(
    () => createRuntimeInvocation({
      platform: 'linux',
      executable: '/opt/deepseek-harness',
      cliPath: '/opt/dsh/bin.js',
      runtimeHost: '192.168.225.105',
    }),
    /runtime host/u,
  )
})

test('runtime invocation passes only validated main-process patch overlays after the selected profile', () => {
  const invocation = createRuntimeInvocation({
    executable: 'node',
    cliPath: 'dsh-bin.js',
    profileName: 'free-session-001',
    patchFiles: ['C:\\isolated-home\\.desktop-free-full-user-overlay.yml'],
    platform: 'linux',
  })
  const profileAt = invocation.args.indexOf('--profile')
  const patchAt = invocation.args.indexOf('--patch')
  assert.ok(patchAt > profileAt)
  assert.equal(invocation.args[patchAt + 1], 'C:\\isolated-home\\.desktop-free-full-user-overlay.yml')
  assert.throws(
    () => createRuntimeInvocation({
      executable: 'node',
      cliPath: 'dsh-bin.js',
      patchFiles: ['unsafe\npath'],
      platform: 'linux',
    }),
    /patch file path is invalid/u,
  )
})

test('runtime launch accepts a validated session profile without changing the desktop default', () => {
  assert.deepEqual(createRuntimeInvocation({
    platform: 'linux',
    executable: '/opt/deepseek-harness',
    cliPath: '/opt/dsh/bin.js',
    profileName: 'free-session-001',
  }), {
    executable: '/opt/deepseek-harness',
    args: ['--expose-internals', '/opt/dsh/bin.js', '--profile', 'free-session-001', '--port', '0', '--no-open'],
  })
  for (const profileName of ['', '../desktop', 'desktop/profile', 'desktop profile', 'x'.repeat(65)]) {
    assert.throws(
      () => createRuntimeInvocation({
        platform: 'linux',
        executable: '/opt/deepseek-harness',
        cliPath: '/opt/dsh/bin.js',
        profileName,
      }),
      /runtime profile name/u,
    )
  }
})


test('the material Runtime launcher preserves the Profile grammar before touching DSH Home', () => {
  const launcher = fileURLToPath(new URL('../src/runtime-launcher.mjs', import.meta.url))
  for (const [profile, diagnostic] of [
    ['Capital_01', /DSH_HOME is required/u],
    ['\u212a-session', /DSH_HOME is required/u],
    ['x'.repeat(64), /DSH_HOME is required/u],
    ['x'.repeat(65), /profile name is invalid/u],
    [' desktop ', /profile name is invalid/u],
    ['../desktop', /profile name is invalid/u],
    ['', /--profile needs a value/u],
  ]) {
    const result = spawnSync(process.execPath, [launcher, '--profile', profile, '--dump-config'], {
      env: { ...process.env, DSH_HOME: '', [RUNTIME_SHUTDOWN_CONTROL_ENV]: '' },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    })
    assert.equal(result.status, 1, result.error?.message ?? result.stderr)
    assert.match(result.stderr, diagnostic)
  }
})

test('hidden Windows runtime wrapper preserves runtime output and exit status', {
  skip: process.platform !== 'win32',
}, () => {
  const invocation = createRuntimeInvocation({
    executable: process.execPath,
    cliPath: fileURLToPath(new URL('./fixtures/runtime-child.mjs', import.meta.url)),
  })
  const result = spawnSync(invocation.executable, invocation.args, {
    encoding: 'utf8',
    env: { ...process.env, DSH_TEST_RUNTIME_EXIT_CODE: '23' },
    timeout: 10_000,
    windowsHide: true,
  })

  assert.equal(result.status, 23, result.stderr)
  assert.match(result.stdout, /dsh web: http:\/\/127\.0\.0\.1:43125/u)
})

test('packaged console host preserves argv, separate pipes, authenticated PID and exit status', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dsh-console-'))
  // Windows can briefly retain the executable mapping after the process exits.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }))
  const executable = join(root, 'DSH test.exe')
  const resources = join(root, 'resources')
  await mkdir(resources)
  await copyFile(process.execPath, executable)
  const host = desktopRequire('./scripts/build-windows-runtime-console.cjs')(resources)
  const cliPath = join(root, "测试 & 'child.mjs")
  await writeFile(cliPath, 'console.log(JSON.stringify([process.pid, ...process.argv.slice(2)])); console.error("probe stderr"); process.exitCode = 23')
  const patchFiles = ['with spaces and a trailing slash\\', 'quoted "value"', 'x&y']
  const invocation = createRuntimeInvocation({ executable, cliPath, patchFiles, transport: 'pipe' })
  assert.equal(invocation.executable, host)
  const options = { encoding: 'utf8', windowsHide: true, timeout: 15_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
  const child = spawnSync(host, invocation.args, options)
  assert.equal(child.status, 23, child.stderr)
  assert.equal(child.stderr.trim(), 'probe stderr')
  const [pid, ...argv] = JSON.parse(child.stdout.split(/\r?\n/u).find(line => line.startsWith('[')))
  assert.ok(child.stdout.includes(`dsh desktop runtime pid ${invocation.runtimeControlToken}: ${pid}`))
  assert.deepEqual(argv, ['--profile', 'desktop', ...patchFiles.flatMap(path => ['--patch', path])])
  const invalid = spawnSync(host, ['bad-token', ...invocation.args.slice(1)], options)
  assert.equal(invalid.status, 2)
  assert.equal(invalid.stdout, '')
})

test('Windows preload attaches the GUI-subsystem runtime to its hidden parent console', {
  skip: process.platform !== 'win32',
}, () => {
  const electronExecutable = desktopRequire('electron')
  const preloadPath = fileURLToPath(new URL('../src/windows-console-preload.cjs', import.meta.url))
  const probe = [
    'const koffi = require("koffi")',
    'const kernel32 = koffi.load("kernel32.dll")',
    'const getConsoleProcessList = kernel32.func("__stdcall", "GetConsoleProcessList", "uint32", ["uint32*", "uint32"])',
    'process.stdout.write(String(getConsoleProcessList(Buffer.alloc(16), 4)))',
  ].join(';')
  const environment = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  const desktopDirectory = fileURLToPath(new URL('..', import.meta.url))
  const detached = spawnSync(electronExecutable, ['-e', probe], {
    cwd: desktopDirectory,
    encoding: 'utf8',
    env: environment,
    windowsHide: true,
  })
  const attached = spawnSync(electronExecutable, ['--require', preloadPath, '-e', probe], {
    cwd: desktopDirectory,
    encoding: 'utf8',
    env: environment,
    windowsHide: true,
  })

  assert.equal(detached.status, 0, detached.stderr)
  assert.equal(detached.stdout, '0')
  assert.equal(attached.status, 0, attached.stderr)
  assert.ok(Number.parseInt(attached.stdout, 10) > 0, attached.stdout)
})

test('HTTP readiness probe waits through a short bind race', async () => {
  let calls = 0
  await probeHttpReady('http://127.0.0.1:43125/', {
    attempts: 3,
    delayMs: 0,
    schedule: (callback) => callback(),
    fetchImpl: async () => {
      calls += 1
      if (calls < 3) throw new Error('connection refused')
      return { ok: true }
    },
  })
  assert.equal(calls, 3)
})

test('desktop launcher receives the exact official DSH installation anchor', () => {
  const invocation = createRuntimeInvocation({
    platform: 'linux',
    executable: '/opt/deepseek-harness',
    cliPath: '/opt/desktop/runtime-launcher.mjs',
    dshCliPath: '/opt/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js',
  })
  assert.deepEqual(invocation.args.slice(0, 5), [
    '--expose-internals',
    '/opt/desktop/runtime-launcher.mjs',
    '--dsh-cli',
    '/opt/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js',
    '--profile',
  ])
  assert.throws(() => createRuntimeInvocation({
    platform: 'linux',
    executable: '/opt/deepseek-harness',
    cliPath: '/opt/desktop/runtime-launcher.mjs',
    dshCliPath: '',
  }), /official DSH CLI path/u)
})

test('official runtime starts the physical unpacked launcher across packaged path formats', () => {
  const cliPath = '/opt/resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh/lib/bin.js'
  for (const [launcherPath, expected] of [
    ['/opt/resources/app.asar/src/runtime-launcher.mjs', '/opt/resources/app.asar.unpacked/src/runtime-launcher.mjs'],
    ['C:\\Program Files\\Desktop\\resources\\app.asar\\src\\runtime-launcher.mjs', 'C:\\Program Files\\Desktop\\resources\\app.asar.unpacked\\src\\runtime-launcher.mjs'],
    ['C:/Program Files/Desktop/resources/APP.ASAR/src/runtime-launcher.mjs', 'C:/Program Files/Desktop/resources/app.asar.unpacked/src/runtime-launcher.mjs'],
    ['/opt/resources/app.asar.unpacked/src/runtime-launcher.mjs', '/opt/resources/app.asar.unpacked/src/runtime-launcher.mjs'],
    ['/opt/app.asar.backup/src/runtime-launcher.mjs', '/opt/app.asar.backup/src/runtime-launcher.mjs'],
    ['/opt/desktop/src/runtime-launcher.mjs', '/opt/desktop/src/runtime-launcher.mjs'],
  ]) {
    assert.equal(runtimeEntryPath(cliPath, launcherPath), expected)
  }
  assert.equal(runtimeEntryPath(cliPath), fileURLToPath(new URL('../src/runtime-launcher.mjs', import.meta.url)))
  assert.equal(runtimeEntryPath('C:\\runtime\\@deepseek-ai\\dsh\\lib\\bin.js'), runtimeEntryPath(cliPath))
  assert.equal(runtimeEntryPath('/opt/custom/bin.js', '/opt/resources/app.asar/src/runtime-launcher.mjs'), '/opt/custom/bin.js')
})

test('controller uses typed duplex for every IPC endpoint without invoking legacy openStream', () => {
  const controller = new DshRuntimeController({ cliPath: 'dsh-bin.js', cwd: process.cwd(), dshHome: '/isolated-home' })
  const source = { write: async () => {}, close: async () => {}, cancel: () => {}, async *[Symbol.asyncIterator]() {} }
  const calls = []
  const payload = { sessionId: 'session-1' }
  const signal = new AbortController().signal
  const endpoints = ['websocket', 'events', 'sessions/send', 'terminal/connect', 'remote/connect']
  assert.throws(() => controller.openDuplex('events', payload, signal), /runtime pipe is not ready/u)
  controller.status = { ...controller.status, state: 'ready' }
  assert.throws(() => controller.openDuplex('events', payload, signal), /runtime pipe is not ready/u)
  controller.pipeClient = {
    openDuplex: (...args) => { calls.push(args); return source },
    openStream: () => { throw new Error('typed IPC must not use legacy stream-open') },
  }
  for (const endpoint of endpoints) assert.equal(controller.openDuplex(endpoint, payload, signal), source)
  assert.deepEqual(calls, endpoints.map(endpoint => [endpoint, payload, signal]))
})

test('Windows packaged controller preserves the private graceful shutdown channel and process-tree fallback after launcher materialization', { skip: process.platform !== 'win32' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-packaged-controller-stop-')))
  try {
    for (const layout of ['app.asar', 'app.asar.unpacked']) {
      const appRoot = join(root, layout)
      const sourceRoot = join(appRoot, 'src')
      await mkdir(sourceRoot, { recursive: true })
      const scopeRoot = join(appRoot, 'node_modules', '@ningbainb')
      await mkdir(scopeRoot, { recursive: true })
      const compatRoot = dirname(desktopRequire.resolve('@ningbainb/dsh-desktop-compat/package.json'))
      await symlink(compatRoot, join(scopeRoot, 'dsh-desktop-compat'), 'junction')
      const sdkScope = join(appRoot, 'node_modules', '@deepseek-ai')
      await mkdir(sdkScope, { recursive: true })
      await symlink(dirname(desktopRequire.resolve('@deepseek-ai/dsh-atomic-write/package.json')), join(sdkScope, 'dsh-atomic-write'), 'junction')
      await mkdir(join(sourceRoot, 'connectors'))
      for (const name of ['runtime-controller.mjs', 'desktop-profile-identity.mjs', 'runtime-privacy-policy.mjs', 'atomic-write-adapter.mjs', 'file-lock-receipt.mjs', 'ordered-file-operation.mjs', 'log-redaction.mjs', 'runtime-readiness.mjs', 'runtime-review-device-gate.mjs', 'best-effort-events.mjs', 'runtime-shutdown-control.mjs', 'startup-phase.mjs', 'runtime-pipe.mjs', 'runtime-pipe-framing.mjs', 'connectors/runtime-credential-storage.mjs', 'read-file-if-present.mjs', 'safe-storage-envelope.mjs']) {
        await copyFile(new URL(`../src/${name}`, import.meta.url), join(sourceRoot, name))
      }
      const packaged = await import(pathToFileURL(join(sourceRoot, 'runtime-controller.mjs')).href)
      const cliPath = join(root, 'app.asar.unpacked', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
      const launcherPath = join(root, 'app.asar.unpacked', 'src', 'runtime-launcher.mjs')
      assert.equal(packaged.runtimeEntryPath(cliPath), launcherPath)
      for (const available of [true, false]) {
        const child = new FakeChild()
        const logs = []
        let environment
        let cleanupCalls = 0
        let fallbackCalls = 0
        let dispose = () => {}
        const controller = new packaged.DshRuntimeController({
          cliPath,
          cwd: process.cwd(),
          dshHome: join(root, 'home'),
          platform: 'win32',
          probeReady: async () => {},
          logStore: { append: async line => logs.push(line) },
          spawnProcess: (_executable, args, options) => {
            environment = options.env
            const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
            assert.ok(script.includes(launcherPath))
            assert.equal(script.includes(join(root, 'app.asar', 'src', 'runtime-launcher.mjs')), false)
            assert.equal(args.join(' ').includes(environment[RUNTIME_SHUTDOWN_CONTROL_ENV]), false)
            return child
          },
          terminateProcessTree: async target => { fallbackCalls += 1; target.kill() },
        })
        try {
          const ready = controller.start()
          const control = JSON.parse(environment[RUNTIME_SHUTDOWN_CONTROL_ENV])
          assert.match(control.path, /^\\\\\.\\pipe\\dsh-stop-[a-f0-9]{32}$/u)
          assert.match(control.token, /^[a-f0-9]{64}$/u)
          child.stdout.write('dsh web: http://127.0.0.1:43125\n')
          child.stdout.write('dsh desktop web: ready\n')
          await ready
          if (available) dispose = await listenRuntimeShutdownControl(control, () => {
            cleanupCalls += 1
            setTimeout(() => child.kill(), 20)
          })
          await controller.stop()
          assert.equal(controller.status.state, 'stopped')
          assert.equal(cleanupCalls, available ? 1 : 0)
          assert.equal(fallbackCalls, available ? 0 : 1)
          assert.ok(logs.some(line => line.includes(available ? 'graceful shutdown acknowledged' : 'process-tree fallback')))
          assert.equal(JSON.stringify(logs).includes(control.token), false)
          assert.equal(JSON.stringify(controller.status).includes(control.token), false)
        } finally {
          dispose()
          if (child.exitCode === null) child.kill()
          await controller.stop()
        }
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('HTTP readiness probe accepts the 1.1.5 launch-token cookie exchange', async () => {
  let options
  await probeHttpReady('http://127.0.0.1:43125/?token=launch-token', {
    attempts: 1,
    fetchImpl: async (_url, init) => {
      options = init
      return {
        ok: false,
        status: 303,
        headers: new Headers({ location: '/', 'set-cookie': 'dsh_session=signed; HttpOnly' }),
      }
    },
  })
  assert.equal(options.redirect, 'manual')
})

test('controller reaches ready state from streamed output and stops cleanly', async () => {
  const child = new FakeChild()
  const logLines = []
  const states = []
  let childArguments
  let childEnvironment
  const readyPorts = []
  const profileName = 'free-session-001'
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    profileName,
    spawnProcess: (_executable, arguments_, options) => {
      childArguments = arguments_
      childEnvironment = options.env
      return child
    },
    logStore: { append: async (line) => logLines.push(line) },
    probeReady: async () => {},
    startupTimeoutMs: 2_000,
    pathEntries: ['C:\\desktop-runtime-bin'],
    environmentProvider: () => ({
      QQBOT_APPID: 'desktop-app',
      QQBOT_SECRET: 'runtime-only',
      // This is the exact additional environment supplied by the confirmed
      // primary Runtime launch path. It must survive the
      // controller's child-environment construction rather than merely being
      // recorded in Desktop state.
      DSH_PERMISSION_MODE: 'danger-full-access',
    }),
    platform: 'linux',
    preferredPort: 43_124,
    onReadyPort: (port) => readyPorts.push(port),
  })
  controller.on('status', (status) => states.push(status.state))

  const ready = controller.start()
  child.stdout.write('booting\r\ndsh web: http://127.0.0.1:43125 (LAN: http://10.0.0.2:43125)\r\n')
  assert.equal(await ready, 'http://127.0.0.1:43125/')
  assert.equal(controller.status.state, 'ready')
  assert.deepEqual(states.slice(0, 2), ['starting', 'ready'])
  assert.ok(logLines.some((line) => line.includes('booting')))
  assert.equal(childEnvironment.DSH_PROFILE, profileName)
  assert.equal(childEnvironment.DSH_SKIN_PROFILE, profileName)
  assert.equal(childArguments[childArguments.indexOf('--profile') + 1], profileName)
  assert.equal(childArguments[childArguments.indexOf('--port') + 1], '43124')
  assert.deepEqual(readyPorts, [43_125])
  assert.equal(
    childEnvironment.DSH_SKINS_DIR,
    join('C:\\isolated-home', 'skins'),
  )
  assert.equal(childEnvironment.QQBOT_APPID, 'desktop-app')
  assert.equal(childEnvironment.QQBOT_SECRET, 'runtime-only')
  assert.equal(childEnvironment.DSH_PERMISSION_MODE, 'danger-full-access')
  assert.equal(isDesktopWorkspaceFileOpenToken(childEnvironment[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV]), true)
  assert.equal(controller.getWorkspaceFileOpenToken(), childEnvironment[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV])
  assert.equal(logLines.some((line) => line.includes(childEnvironment[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV])), false)
  assert.ok(childEnvironment.PATH.startsWith(`C:\\desktop-runtime-bin${process.platform === 'win32' ? ';' : ':'}`))

  await controller.stop()
  assert.equal(controller.status.state, 'stopped')
  assert.equal(controller.getWorkspaceFileOpenToken(), undefined)
  assert.equal(child.killed, true)
})

test('forceStop reclaims a partially started child without waiting for normal shutdown', async () => {
  const child = new FakeChild()
  let terminated = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\same-home',
    spawnProcess: () => child,
    terminateProcessTree: async target => {
      terminated += 1
      target.kill('SIGKILL')
    },
    startupTimeoutMs: 2_000,
    platform: 'linux',
  })

  const starting = controller.start()
  await controller.forceStop()
  await assert.rejects(starting, /cancelled by force stop/u)
  assert.equal(controller.status.state, 'stopped')
  assert.equal(terminated, 1)
  assert.equal(child.killed, true)
})

test('controller rejects an invalid runtime profile name before spawning', () => {
  for (const profileName of ['', '../desktop', 'desktop/profile', 'desktop profile', 'x'.repeat(65)]) {
    assert.throws(
      () => new DshRuntimeController({
        cliPath: 'dsh-bin.js',
        cwd: process.cwd(),
        dshHome: 'C:\\isolated-home',
        profileName,
      }),
      /runtime profile name/u,
    )
  }
})

test('runtime capability is redacted from child logs, errors, status, and line observers', async () => {
  const child = new FakeChild()
  const token = 'r'.repeat(43)
  const diagnostics = []
  const observedLines = []
  const observedStatuses = []
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    platform: 'linux',
    spawnProcess: () => child,
    logStore: { append: async (line) => diagnostics.push(line) },
    workspaceFileOpenTokenFactory: () => token,
    startupTimeoutMs: 2_000,
  })
  controller.on('line', (entry) => observedLines.push(entry))
  controller.on('status', (status) => observedStatuses.push(status))

  const ready = controller.start()
  child.stdout.write(`runtime stdout token=${token}\n`)
  child.stderr.write(`runtime stderr token=${token}\n`)
  child.emit('error', new Error(`runtime child failure token=${token}`))
  await assert.rejects(ready, /runtime child failure/u)
  await new Promise((resolve) => setImmediate(resolve))

  // Stdio can still flush after the capability field is cleared during failed
  // startup. The per-child redactor must cover that race too.
  assert.equal(controller.getWorkspaceFileOpenToken(), undefined)
  child.stderr.write(`late runtime stderr token=${token}\n`)
  await new Promise((resolve) => setImmediate(resolve))

  assert.ok(diagnostics.some((line) => line.includes('runtime stdout token=[redacted]')))
  assert.ok(diagnostics.some((line) => line.includes('runtime stderr token=[redacted]')))
  assert.ok(diagnostics.some((line) => line.includes('runtime child failure token=[redacted]')))
  assert.ok(diagnostics.some((line) => line.includes('late runtime stderr token=[redacted]')))
  assert.equal(diagnostics.some((line) => line.includes(token)), false)
  assert.equal(observedLines.some((entry) => entry.line.includes(token)), false)
  assert.equal(JSON.stringify(observedStatuses).includes(token), false)
  assert.ok(observedStatuses.some((status) => status.error?.includes('[redacted]')))
})

test('the review device capability reaches only the primary Desktop Host from its explicit launch environment', async t => {
  const previous = process.env[RUNTIME_REVIEW_DEVICE_GATE_ENV]
  process.env[RUNTIME_REVIEW_DEVICE_GATE_ENV] = 'ambient-review-device-fixture'
  t.after(() => {
    if (previous === undefined) delete process.env[RUNTIME_REVIEW_DEVICE_GATE_ENV]
    else process.env[RUNTIME_REVIEW_DEVICE_GATE_ENV] = previous
  })
  const explicit = 'explicit-review-device-fixture'
  const officialCli = '/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js'
  for (const [cliPath, profileName, capability, expected] of [
    [officialCli, undefined, explicit, explicit],
    [officialCli, undefined, undefined, undefined],
    [officialCli, 'desktop-builtins', explicit, undefined],
    ['synthetic-cli.js', undefined, explicit, undefined],
  ]) {
    const child = new FakeChild()
    let environment
    const controller = new DshRuntimeController({
      cliPath, profileName, cwd: process.cwd(), dshHome: '/isolated-home', platform: 'linux',
      environmentProvider: () => ({ [RUNTIME_REVIEW_DEVICE_GATE_ENV]: capability }),
      spawnProcess: (_executable, _arguments, options) => { environment = options.env; return child },
      logStore: { append: async () => {} },
    })
    const ready = controller.start()
    child.emit('error', new Error('Fixture complete'))
    await assert.rejects(ready, /Fixture complete/u)
    assert.equal(environment[RUNTIME_REVIEW_DEVICE_GATE_ENV], expected)
  }
})

test('runtime restarts mint a fresh workspace-file capability and expose only the current ready token', async () => {
  const children = [new FakeChild(), new FakeChild()]
  const environments = []
  const tokens = ['a'.repeat(43), 'b'.repeat(43)]
  let spawnIndex = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    platform: 'linux',
    spawnProcess: (_executable, _arguments, options) => {
      environments.push(options.env)
      return children[spawnIndex++]
    },
    workspaceFileOpenTokenFactory: () => tokens.shift(),
    logStore: { append: async () => {} },
    probeReady: async () => {},
  })

  const firstReady = controller.start()
  assert.equal(controller.getWorkspaceFileOpenToken(), undefined)
  children[0].stdout.write('dsh web: http://127.0.0.1:43125\n')
  await firstReady
  assert.equal(controller.getWorkspaceFileOpenToken(), 'a'.repeat(43))

  await controller.stop()
  assert.equal(controller.getWorkspaceFileOpenToken(), undefined)
  const secondReady = controller.start()
  children[1].stdout.write('dsh web: http://127.0.0.1:43126\n')
  await secondReady
  assert.equal(controller.getWorkspaceFileOpenToken(), 'b'.repeat(43))
  assert.notEqual(
    environments[0][DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV],
    environments[1][DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV],
  )
  await controller.stop()
})

test('runtime fails closed before spawn when a workspace-file capability is invalid', async () => {
  let spawnCalls = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    platform: 'linux',
    spawnProcess: () => {
      spawnCalls += 1
      return new FakeChild()
    },
    workspaceFileOpenTokenFactory: () => 'not-a-runtime-secret',
    logStore: { append: async () => {} },
  })
  await assert.rejects(controller.start(), /workspace file open token factory returned an invalid token/u)
  assert.equal(spawnCalls, 0)
  assert.equal(controller.getWorkspaceFileOpenToken(), undefined)
})

test('large Windows runtime exit codes are rendered as actionable diagnostics', () => {
  assert.equal(
    formatRuntimeExit(4_294_930_438, null, { platform: 'win32' }),
    'runtime exited unexpectedly with Windows code 0xFFFF7006 (signed -36858)',
  )
  assert.equal(
    formatRuntimeExit(null, 'SIGTERM', { platform: 'linux' }),
    'runtime exited unexpectedly from signal SIGTERM',
  )
})

test('identical runtime crashes stop automatic restart after one retry', async () => {
  const children = [new FakeChild(), new FakeChild()]
  const scheduled = []
  const cancelled = new Set()
  let spawns = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    platform: 'win32',
    autoRestart: true,
    spawnProcess: () => children[spawns++],
    logStore: { append: async () => {} },
    probeReady: async () => {},
    schedule: (callback, delay) => {
      const timer = { callback, delay }
      scheduled.push(timer)
      return timer
    },
    cancelSchedule: (timer) => cancelled.add(timer),
    startupTimeoutMs: 2_000,
  })

  const firstReady = controller.start()
  children[0].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
  await firstReady
  children[0].exitCode = 4_294_930_438
  children[0].emit('exit', 4_294_930_438, null)
  assert.equal(controller.status.state, 'restarting')

  const firstRestart = scheduled.find((timer) => timer.delay === 500 && !cancelled.has(timer))
  assert.ok(firstRestart)
  firstRestart.callback()
  await new Promise((resolve) => setImmediate(resolve))
  children[1].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(controller.status.state, 'ready')

  children[1].exitCode = 4_294_930_438
  children[1].emit('exit', 4_294_930_438, null)
  assert.equal(controller.status.state, 'crashed')
  assert.equal(controller.status.restartBlocked, 'repeated-crash')
  assert.match(controller.status.error, /automatic restart stopped/iu)
  assert.match(controller.status.error, /0xFFFF7006/u)
  assert.equal(spawns, 2)
  assert.equal(scheduled.filter((timer) => timer.delay === 1_500 && !cancelled.has(timer)).length, 0)
})

test('a stable runtime resets the repeated-crash circuit', async () => {
  const children = [new FakeChild(), new FakeChild()]
  const scheduled = []
  let now = 0
  let spawns = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    autoRestart: true,
    spawnProcess: () => children[spawns++],
    logStore: { append: async () => {} },
    probeReady: async () => {},
    now: () => now,
    schedule: (callback, delay) => {
      const timer = { callback, delay }
      scheduled.push(timer)
      return timer
    },
    cancelSchedule: () => {},
    startupTimeoutMs: 2_000,
  })

  const firstReady = controller.start()
  children[0].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
  await firstReady
  children[0].exitCode = 1
  children[0].emit('exit', 1, null)
  scheduled.find((timer) => timer.delay === 500).callback()
  await new Promise((resolve) => setImmediate(resolve))
  children[1].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
  await new Promise((resolve) => setImmediate(resolve))

  now = 60_000
  children[1].exitCode = 1
  children[1].emit('exit', 1, null)
  assert.equal(controller.status.state, 'restarting')
  assert.equal(controller.status.restartBlocked, undefined)
  assert.equal(scheduled.some((timer) => timer.delay === 1_500), true)
})

test('runtime readiness does not wait for queued diagnostic log writes', async () => {
  const child = new FakeChild()
  let releaseLog
  const blockedLog = new Promise((resolve) => { releaseLog = resolve })
  let probes = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => child,
    logStore: { append: () => blockedLog },
    probeReady: async () => { probes += 1 },
    startupTimeoutMs: 2_000,
  })

  const ready = controller.start()
  try {
    child.stdout.write('dsh web: http://127.0.0.1:43125\r\n')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(probes, 1)
    assert.equal(await ready, 'http://127.0.0.1:43125/')
  } finally {
    releaseLog()
    await controller.stop()
  }
})

test('runtime observer failures cannot interrupt startup or later observers', async () => {
  const child = new FakeChild()
  const diagnostics = []
  const states = []
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => child,
    logStore: { append: async (line) => diagnostics.push(line) },
    probeReady: async () => {},
    startupTimeoutMs: 2_000,
  })
  controller.once('status', () => { throw new Error('renderer status send failed') })
  controller.on('status', (status) => states.push(status.state))
  controller.on('line', () => { throw new Error('line observer failed') })

  const ready = controller.start()
  child.stdout.write('dsh web: http://127.0.0.1:43125\r\n')

  assert.equal(await ready, 'http://127.0.0.1:43125/')
  assert.deepEqual(states.slice(0, 2), ['starting', 'ready'])
  assert.equal(
    diagnostics.filter((line) => line.includes('status observer failed: renderer status send failed')).length,
    1,
  )
  assert.ok(diagnostics.some((line) => line.includes('line observer failed: line observer failed')))
  await controller.stop()
})

test('failed-startup force cleanup does not wait for diagnostic log persistence', async () => {
  const child = new FakeChild()
  let releaseLog
  const blockedLog = new Promise((resolve) => { releaseLog = resolve })
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => child,
    logStore: { append: () => blockedLog },
    terminateProcessTree: async () => { throw new Error('taskkill unavailable') },
    startupTimeoutMs: 2_000,
    shutdownTimeoutMs: 10_000,
  })

  try {
    const ready = controller.start()
    child.stdout.write('dsh web: http://example.com:43125\r\n')
    await assert.rejects(ready, /loopback HTTP/u)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(child.killed, true)
  } finally {
    releaseLog()
    if (child.exitCode === null) child.kill()
  }
})

test('controller rejects startup when the child exits before readiness', async () => {
  const child = new FakeChild()
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => child,
    logStore: { append: async () => {} },
    probeReady: async () => {},
    startupTimeoutMs: 2_000,
  })
  const ready = controller.start()
  child.emit('exit', 1, null)
  await assert.rejects(ready, /before readiness/)
  assert.equal(controller.status.state, 'crashed')
})

test('retry waits for the failed startup process tree to exit before spawning a replacement', async () => {
  const children = [new FakeChild(), new FakeChild()]
  let spawnCalls = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => children[spawnCalls++],
    logStore: { append: async () => {} },
    probeReady: async () => {},
    terminateProcessTree: async (child) => {
      if (child === children[1]) child.kill()
    },
    startupTimeoutMs: 2_000,
    shutdownTimeoutMs: 10_000,
  })

  let first
  let retry
  try {
    first = controller.start()
    children[0].stdout.write('dsh web: http://example.com:43125\r\n')
    await assert.rejects(first, /loopback HTTP/u)

    retry = controller.start()
    const duplicateRetry = controller.start()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(spawnCalls, 1)

    children[0].exitCode = 1
    children[0].emit('exit', 1, null)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(spawnCalls, 2)

    children[1].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
    assert.equal(await retry, 'http://127.0.0.1:43125/')
    assert.equal(await duplicateRetry, 'http://127.0.0.1:43125/')
    await controller.stop()
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill()
    }
    await Promise.allSettled([first, retry].filter(Boolean))
  }
})

test('stop joins an in-flight failed-startup cleanup instead of terminating the tree twice', async () => {
  const child = new FakeChild()
  let spawns = 0
  let terminations = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => {
      spawns += 1
      return child
    },
    logStore: { append: async () => {} },
    terminateProcessTree: async () => { terminations += 1 },
    startupTimeoutMs: 2_000,
    shutdownTimeoutMs: 10_000,
  })

  let stopped
  let retry
  try {
    const ready = controller.start()
    child.stdout.write('dsh web: http://example.com:43125\r\n')
    await assert.rejects(ready, /loopback HTTP/u)
    await new Promise((resolve) => setImmediate(resolve))

    retry = controller.start()
    stopped = controller.stop()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(terminations, 1)
    assert.equal(controller.status.state, 'stopping')

    child.exitCode = 1
    child.emit('exit', 1, null)
    await stopped
    await assert.rejects(retry, /cancelled because shutdown is in progress/u)
    assert.equal(spawns, 1)
    assert.equal(controller.status.state, 'stopped')
  } finally {
    if (child.exitCode === null) child.kill()
    await Promise.allSettled([stopped, retry].filter(Boolean))
  }
})

test('concurrent stops coalesce and a start during stopping waits for the old child exit', async () => {
  const children = [new FakeChild(), new FakeChild()]
  let spawns = 0
  let terminations = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => children[spawns++],
    logStore: { append: async () => {} },
    probeReady: async () => {},
    terminateProcessTree: async (child) => {
      terminations += 1
      if (child === children[1]) child.kill()
    },
    schedule: (callback, delay) => {
      const timer = setTimeout(callback, delay)
      timer.unref()
      return timer
    },
    cancelSchedule: clearTimeout,
    startupTimeoutMs: 2_000,
    shutdownTimeoutMs: 10_000,
  })

  const initial = controller.start()
  const initialCancelled = assert.rejects(initial, /startup cancelled by stop/u)
  let firstStop
  let secondStop
  let queuedStart
  try {
    firstStop = controller.stop()
    secondStop = controller.stop()
    queuedStart = controller.start()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(firstStop, secondStop)
    assert.equal(terminations, 1)
    assert.equal(spawns, 1)
    await initialCancelled

    children[0].exitCode = 0
    children[0].emit('exit', 0, 'SIGTERM')
    await Promise.all([firstStop, secondStop])
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(spawns, 2)

    children[1].stdout.write('dsh web: http://127.0.0.1:43125\r\n')
    assert.equal(await queuedStart, 'http://127.0.0.1:43125/')
    await controller.stop()
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill()
    }
  }
})

test('startup timeout terminates the complete runtime tree with a bounded force fallback', async () => {
  const child = new FakeChild()
  const scheduled = []
  const cancelled = []
  const terminated = []
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    spawnProcess: () => child,
    logStore: { append: async () => {} },
    startupTimeoutMs: 2_000,
    shutdownTimeoutMs: 500,
    schedule: (callback, delay) => {
      const timer = { callback, delay }
      scheduled.push(timer)
      return timer
    },
    cancelSchedule: (timer) => cancelled.push(timer),
    terminateProcessTree: async (target) => terminated.push(target),
  })

  const ready = controller.start()
  assert.equal(scheduled[0].delay, 2_000)
  scheduled[0].callback()
  await assert.rejects(ready, /did not become ready/u)
  await Promise.resolve()

  assert.deepEqual(terminated, [child])
  assert.equal(scheduled[1].delay, 500)
  assert.equal(child.killed, false)
  scheduled[1].callback()
  assert.equal(child.killed, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(cancelled.includes(scheduled[1]))
})

test('controller fails preflight without spawning or scheduling an automatic restart', async () => {
  let spawnCalls = 0
  let scheduleCalls = 0
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: 'C:\\isolated-home',
    autoRestart: true,
    preflight: () => {
      const error = new Error('安装不完整，请重新安装 Desktop')
      error.code = 'DSH_DESKTOP_INSTALLATION_INCOMPLETE'
      throw error
    },
    spawnProcess: () => {
      spawnCalls += 1
      throw new Error('unexpected spawn')
    },
    schedule: () => {
      scheduleCalls += 1
      return 1
    },
  })

  await assert.rejects(controller.start(), /重新安装 Desktop/u)
  assert.equal(controller.status.state, 'crashed')
  assert.equal(spawnCalls, 0)
  assert.equal(scheduleCalls, 0)
})

test('POSIX shutdown signals the runtime process group, not just the direct child', async () => {
  const signals = []
  const child = {
    pid: 43125,
    exitCode: null,
    kill: (signal) => signals.push({ direct: signal }),
  }
  await terminateChildProcessTree(child, {
    platform: 'darwin',
    processKill: (pid, signal) => signals.push({ pid, signal }),
  })
  // The negated pid is the whole group: the runtime plus everything it spawned.
  assert.deepEqual(signals, [{ pid: -43125, signal: 'SIGTERM' }])
})

test('POSIX shutdown falls back to the direct child when the group cannot be signalled', async () => {
  for (const code of ['ESRCH', 'EPERM']) {
    const signals = []
    const child = {
      pid: 43125,
      exitCode: null,
      kill: (signal) => signals.push({ direct: signal }),
    }
    await terminateChildProcessTree(child, {
      platform: 'darwin',
      processKill: () => {
        const error = new Error(code)
        error.code = code
        throw error
      },
    })
    // A group that cannot be signalled must never become no signal at all.
    assert.deepEqual(signals, [{ direct: 'SIGTERM' }], `fallback for ${code}`)
  }
})

test('POSIX shutdown propagates unexpected process-kill failures instead of swallowing them', () => {
  const child = { pid: 43125, exitCode: null, kill: () => {} }
  // Only ESRCH and EPERM mean "no group to signal". Anything else is a real
  // fault and must surface, not be mistaken for a completed shutdown. The throw
  // is synchronous because the POSIX branch never awaits anything.
  assert.throws(
    () => terminateChildProcessTree(child, {
      platform: 'darwin',
      processKill: () => {
        const error = new Error('EINVAL')
        error.code = 'EINVAL'
        throw error
      },
    }),
    /EINVAL/,
  )
})

test('force kill surfaces an unexpected errno rather than reporting a completed kill', () => {
  const seen = []
  assert.throws(() => forceKillChildProcessTree(
    { pid: 43125, exitCode: null, kill: (signal) => seen.push(signal) },
    {
      platform: 'darwin',
      processKill: () => {
        const error = new Error('EINVAL')
        error.code = 'EINVAL'
        throw error
      },
    },
  ), /EINVAL/)
  // The direct kill is the controller's fallback, not this function's: the
  // caller has to decide whether an unexpected errno is recoverable.
  assert.deepEqual(seen, [])
})

test('a failing force kill is contained: the controller logs it and still kills the child', async () => {
  const diagnostics = []
  const child = new FakeChild()
  const controller = new DshRuntimeController({
    cliPath: 'dsh-bin.js',
    cwd: process.cwd(),
    dshHome: '/isolated-home',
    platform: 'darwin',
    spawnProcess: () => child,
    logStore: { append: async (line) => { diagnostics.push(line) } },
    probeReady: async () => {},
    // The graceful path fails, so the escalation runs; the escalation then
    // throws the way an unexpected errno would.
    terminateProcessTree: async () => { throw new Error('group shutdown unavailable') },
    forceTerminateProcessTree: () => {
      const error = new Error('EINVAL')
      error.code = 'EINVAL'
      throw error
    },
  })
  const ready = controller.start()
  child.stdout.write('dsh web: http://127.0.0.1:43125\n')
  await ready
  // A throwing escalation must not reject stop(): timers and catch blocks are
  // the only callers, and an escape there would take down the app.
  await controller.stop()
  assert.equal(child.killed, true)
  assert.ok(
    diagnostics.some((line) => line.includes('force kill failed') && line.includes('EINVAL')),
    `expected a contained force-kill diagnostic, saw ${JSON.stringify(diagnostics)}`,
  )
})

test('POSIX shutdown skips the group signal when the child has no usable pid', async () => {
  for (const pid of [undefined, 0, -1, 1.5]) {
    const signals = []
    const child = { pid, exitCode: null, kill: (signal) => signals.push({ direct: signal }) }
    await terminateChildProcessTree(child, {
      platform: 'darwin',
      processKill: () => { throw new Error('process group must not be signalled') },
    })
    assert.deepEqual(signals, [{ direct: 'SIGTERM' }], `pid ${String(pid)}`)
  }
})

test('Windows shutdown never reaches for a POSIX process group', async () => {
  const calls = []
  const child = { pid: 43125, exitCode: null, kill: (signal) => calls.push({ direct: signal }) }
  await terminateChildProcessTree(child, {
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    execFileFn: (executable, args, options, callback) => {
      calls.push({ executable, args })
      callback(null)
    },
    // Reaching for a process group on Windows would be the regression this
    // whole change has to avoid, so the injected kill is a tripwire.
    processKill: () => { throw new Error('taskkill owns the Windows tree') },
  })
  assert.equal(calls.length, 1)
  // The path separator is whatever `path.join` produces on the host, which is
  // why only the executable name is asserted here.
  assert.match(calls[0].executable, /taskkill\.exe$/)
  assert.deepEqual(calls[0].args, ['/PID', '43125', '/T', '/F'])
})

test('Windows shutdown targets the registered GUI runtime instead of only its wrapper', async () => {
  const calls = []
  const child = { pid: 43125, exitCode: null, kill: () => {} }
  await terminateChildProcessTree(child, {
    platform: 'win32',
    rootPid: 43126,
    execFileFn: (executable, args, options, callback) => {
      calls.push({ executable, args, options })
      callback(null)
    },
  })
  assert.deepEqual(calls[0].args, ['/PID', '43126', '/T', '/F'])
  assert.equal(calls[0].options.windowsHide, true)
})

test('force kill escalates to the POSIX process group and keeps the Windows direct kill', () => {
  const posix = []
  forceKillChildProcessTree(
    { pid: 43125, exitCode: null, kill: (signal) => posix.push({ direct: signal }) },
    { platform: 'darwin', processKill: (pid, signal) => posix.push({ pid, signal }) },
  )
  assert.deepEqual(posix, [{ pid: -43125, signal: 'SIGKILL' }])

  const windows = []
  forceKillChildProcessTree(
    { pid: 43125, exitCode: null, kill: (signal) => windows.push({ direct: signal }) },
    { platform: 'win32', processKill: () => { throw new Error('not on Windows') } },
  )
  assert.deepEqual(windows, [{ direct: 'SIGKILL' }])

  const windowsRuntime = []
  forceKillChildProcessTree(
    { pid: 43125, exitCode: null, kill: (signal) => windowsRuntime.push({ direct: signal }) },
    {
      platform: 'win32',
      rootPid: 43126,
      processKill: (pid, signal) => windowsRuntime.push({ pid, signal }),
    },
  )
  assert.deepEqual(windowsRuntime, [{ pid: 43126, signal: 'SIGKILL' }])

  const fallback = []
  forceKillChildProcessTree(
    { pid: 43125, exitCode: null, kill: (signal) => fallback.push({ direct: signal }) },
    {
      platform: 'darwin',
      processKill: () => {
        const error = new Error('ESRCH')
        error.code = 'ESRCH'
        throw error
      },
    },
  )
  assert.deepEqual(fallback, [{ direct: 'SIGKILL' }])
})

test('force kill leaves an already exited child alone', () => {
  let touched = false
  forceKillChildProcessTree(
    { pid: 43125, exitCode: 0, kill: () => { touched = true } },
    { platform: 'darwin', processKill: () => { touched = true } },
  )
  forceKillChildProcessTree(undefined, { platform: 'darwin' })
  assert.equal(touched, false)
})

test('runtime child becomes a process-group leader on POSIX but not on Windows', async () => {
  const observed = []
  const run = async (platform) => {
    const child = new FakeChild()
    const controller = new DshRuntimeController({
      cliPath: 'dsh-bin.js',
      cwd: process.cwd(),
      dshHome: platform === 'win32' ? 'C:\\isolated-home' : '/isolated-home',
      platform,
      spawnProcess: (_executable, _arguments, options) => {
        observed.push({ platform, detached: options.detached })
        return child
      },
      logStore: { append: async () => {} },
      probeReady: async () => {},
      // Terminate for real so stop() resolves on the child's exit instead of
      // waiting out the shutdown timeout on every platform under test.
      terminateProcessTree: async (target) => { target.kill() },
    })
    const ready = controller.start()
    child.stdout.write('dsh web: http://127.0.0.1:43125\n')
    await ready
    await controller.stop()
  }
  await run('darwin')
  await run('linux')
  await run('win32')
  assert.deepEqual(observed, [
    { platform: 'darwin', detached: true },
    { platform: 'linux', detached: true },
    // `detached` on Windows means a new console, and `taskkill /T` already
    // walks the tree, so the Windows spawn must stay attached.
    { platform: 'win32', detached: false },
  ])
})
