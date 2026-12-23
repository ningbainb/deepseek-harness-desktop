import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { windowsInstallerTestOptions } from './fixtures/installer-platform.mjs'

const windowsOnly = windowsInstallerTestOptions()

const desktopRoot = join(import.meta.dirname, '..')
const execFileAsync = promisify(execFile)
const upgradeTransactionScript = join(desktopRoot, 'build', 'installer-upgrade-transaction.ps1')

async function runUpgradeTransactionFrom(
  script,
  mode,
  installDirectory,
  installRegistryKey = '',
  uninstallRegistryKey = '',
  env = process.env,
) {
  return execFileAsync('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-Mode',
    mode,
    '-InstallDirectory',
    installDirectory,
    '-InstallRegistryKey',
    installRegistryKey,
    '-UninstallRegistryKey',
    uninstallRegistryKey,
  ], { timeout: 15_000, windowsHide: true, env })
}

async function runUpgradeTransaction(mode, installDirectory, installRegistryKey = '', uninstallRegistryKey = '') {
  return runUpgradeTransactionFrom(
    upgradeTransactionScript,
    mode,
    installDirectory,
    installRegistryKey,
    uninstallRegistryKey,
  )
}

test('Windows upgrade stages only a proven legacy scoped install and restores it on rollback', windowsOnly, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-scoped-'))
  const localAppData = join(temporary, 'local')
  const legacy = join(localAppData, 'Programs', '@deepseek-aidsh-desktop', 'DeepSeek Harness Desktop')
  const resources = join(legacy, 'resources')
  const target = join(temporary, 'new-install')
  const run = mode => runUpgradeTransactionFrom(upgradeTransactionScript, mode, target, '', '', {
    ...process.env, LOCALAPPDATA: localAppData,
  })
  try {
    await mkdir(resources, { recursive: true })
    await writeFile(join(legacy, 'DeepSeek Harness Desktop.exe'), 'legacy executable')
    await writeFile(join(resources, 'app.asar'), 'legacy application archive')
    const marker = join(resources, 'app-update.yml')
    await writeFile(marker, 'updaterCacheDirName: unrelated-updater\n')
    await run('Begin')
    assert.equal(await readFile(marker, 'utf8'), 'updaterCacheDirName: unrelated-updater\n')
    await run('Rollback')
    await writeFile(marker, "updaterCacheDirName: '@deepseek-aidsh-desktop-updater'\n")
    const { stdout } = await run('Begin')
    assert.ok(stdout.includes(`upgrade-install-staged root=${legacy}`))
    await assert.rejects(readFile(marker), { code: 'ENOENT' })
    await run('Rollback')
    assert.equal(await readFile(marker, 'utf8'), "updaterCacheDirName: '@deepseek-aidsh-desktop-updater'\n")
  } finally {
    await run('Rollback')
    await rm(temporary, { recursive: true, force: true })
  }
})

async function settleWithin(promise, timeoutMs, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function waitUntil(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(50)
  }
  throw new Error(message)
}

async function describeWindowsProcesses(ownedProcesses) {
  const traceCommand = [
    "$rows = foreach ($processId in ($env:DSH_TRACE_PIDS -split ',')) {",
    '  $dotnet = Get-Process -Id ([int] $processId) -ErrorAction SilentlyContinue',
    '  $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue',
    '  [pscustomobject]@{ ProcessId = $processId; ProcessName = $dotnet.ProcessName; DotNetPath = $dotnet.Path; CimName = $cim.Name; CimPath = $cim.ExecutablePath; CimCommandLine = $cim.CommandLine }',
    '}',
    '$rows | ConvertTo-Json -Compress',
  ].join('; ')
  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', traceCommand],
      {
        env: {
          ...process.env,
          DSH_TRACE_PIDS: ownedProcesses.map(({ child }) => child.pid).join(','),
        },
        timeout: 5_000,
        windowsHide: true,
      },
    )
    const expected = ownedProcesses.map(({ child }) => child.spawnfile).join(' | ')
    return `expected=${expected}; observed=${stdout.trim() || '<empty>'}; stderr=${stderr.trim() || '<empty>'}`
  } catch (error) {
    return `process trace unavailable: ${error.message}`
  }
}

async function waitForWindowsProcessCommandLines(processIds) {
  const probeCommand = [
    '$expected = @($env:DSH_EXPECTED_PROCESS_IDS -split "," | ForEach-Object { [uint32] $_ })',
    '$deadline = [DateTime]::UtcNow.AddSeconds(8)',
    'do {',
    '  $rows = @(foreach ($targetId in $expected) { Get-CimInstance Win32_Process -Filter "ProcessId = $targetId" -ErrorAction SilentlyContinue })',
    '  $ready = @($rows | Where-Object { -not [string]::IsNullOrWhiteSpace($_.CommandLine) })',
    '  if ($ready.Count -eq $expected.Count) { exit 0 }',
    '  Start-Sleep -Milliseconds 100',
    '} while ([DateTime]::UtcNow -lt $deadline)',
    'Write-Error "process command lines did not become visible through WMI"',
    'exit 1',
  ].join('\n')
  await execFileAsync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', probeCommand],
    {
      env: {
        ...process.env,
        DSH_EXPECTED_PROCESS_IDS: processIds.join(','),
      },
      timeout: 10_000,
      windowsHide: true,
    },
  )
}

test('NSIS preflight cleans only stale processes owned by the previous install', async () => {
  const config = await readFile(join(desktopRoot, 'electron-builder.yml'), 'utf8')
  const include = await readFile(join(desktopRoot, 'build', 'installer.nsh'), 'utf8')
  const cleanup = await readFile(join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'), 'utf8')
  const transaction = await readFile(upgradeTransactionScript, 'utf8')

  assert.match(config, /include: build\/installer\.nsh/u)
  assert.match(config, /oneClick: false/u)
  assert.match(config, /perMachine: false/u)
  assert.match(config, /allowElevation: false/u)
  assert.match(config, /allowToChangeInstallationDirectory: true/u)
  assert.match(config, /packElevateHelper: false/u)
  assert.match(config, /from: build\/update-shutdown-v1[\s\S]*to: update-shutdown-v1/u)
  assert.match(config, /from: build\/update-shutdown-v2[\s\S]*to: update-shutdown-v2/u)
  assert.match(config, /from: build\/installer-upgrade-v3[\s\S]*to: installer-upgrade-v3/u)
  assert.match(include, /customCheckAppRunning/u)
  const customInit = include.match(/!macro customInit([\s\S]*?)!macroend/u)?.[1] ?? ''
  assert.match(customInit, /ReadRegStr \$DshLegacyInstallDirectory HKCU "\$\{DSH_LEGACY_INSTALL_REGISTRY_KEY\}" InstallLocation/u)
  assert.match(customInit, /IfFileExists "\$DshLegacyInstallDirectory\\resources\\update-shutdown-v1"/u)
  assert.match(customInit, /IfFileExists "\$DshLegacyInstallDirectory\\\$\{APP_EXECUTABLE_FILENAME\}"/u)
  assert.match(customInit, /StrCpy \$INSTDIR \$DshLegacyInstallDirectory/u)
  assert.doesNotMatch(customInit, /cleanup-stale-processes\.ps1|installer-upgrade-transaction\.ps1|nsExec::|ExecShell|Delete(?:RegKey)?|RMDir/u)
  assert.match(include, /cleanup-stale-processes\.ps1/u)
  assert.match(include, /installer-upgrade-transaction\.ps1/u)
  assert.match(include, /SetOutPath "\$TEMP"/u)
  assert.doesNotMatch(include, /SetOutPath "\$PLUGINSDIR"/u)
  assert.match(include, /payload_staging_failed:\s+SetOutPath "\$TEMP"/u)
  assert.match(include, /!define DSH_UPGRADE_HELPER_DIR "\$TEMP\\dsh-desktop-installer-support"/u)
  assert.match(include, /Function StageUpgradeTransactionScript[\s\S]*File \/oname=installer-upgrade-transaction\.ps1/u)
  assert.match(include, /Function RemoveUpgradeTransactionScript[\s\S]*Delete "\$\{DSH_UPGRADE_HELPER_SCRIPT\}"/u)
  assert.doesNotMatch(include, /\$PLUGINSDIR\\installer-upgrade-transaction\.ps1/u)
  assert.match(include, /-InstallRegistryKey "\$\{INSTALL_REGISTRY_KEY\}"/u)
  assert.match(include, /-UninstallRegistryKey "\$\{UNINSTALL_REGISTRY_KEY\}"/u)
  assert.match(include, /-PrepareExistingUpgrade/u)
  assert.match(include, /-UpgradeTransactionScript "\$\{DSH_UPGRADE_HELPER_SCRIPT\}"/u)
  assert.match(include, /!ifdef BUILD_UNINSTALLER[\s\S]*!else[\s\S]*-PrepareExistingUpgrade/u)
  assert.match(include, /!macro customInstall[\s\S]*Call StageUpgradeTransactionScript[\s\S]*-Mode Commit/u)
  assert.match(include, /!macro customInstall[\s\S]*-Mode Commit[\s\S]*-Mode Rollback[\s\S]*上一版本已恢复/u)
  const failedCommit = include.slice(include.indexOf('!insertmacro DshLog "commit-rollback"'), include.indexOf('upgrade_commit_done:'))
  assert.match(failedCommit, /DshInstallerLogAvailable[\s\S]*DshInstallerLogPath/u)
  assert.match(failedCommit, /MessageBox [^\n]*保留[^\n]*\$DshCommitHelp/u)
  assert.match(failedCommit, /upgrade_commit_rolled_back:\s+Call RemoveUpgradeTransactionScript\s+MessageBox [^\n]*\$DshCommitHelp/u)
  assert.match(include, /Function \.onInstFailed[\s\S]*Call StageUpgradeTransactionScript[\s\S]*-Mode Rollback/u)
  assert.match(transaction, /ValidateSet\('Begin', 'ValidatePayload', 'PreparePayload', 'PromotePayload', 'Commit', 'Rollback', 'Cleanup'\)/u)
  assert.match(transaction, /Start-DeferredCommittedCleanup/u)
  assert.match(transaction, /Start-Process[\s\S]*-WindowStyle Hidden/u)
  assert.match(transaction, /upgrade-transaction-cleanup-deferred/u)
  assert.match(cleanup, /DeepSeek Harness Desktop\.exe/u)
  assert.match(cleanup, /Registry::\$hive\\\$InstallRegistryKey/u)
  assert.match(cleanup, /Get-UninstallerDirectory/u)
  assert.match(cleanup, /StartsWith\(\$resourcePrefix, \$comparison\)/u)
  assert.doesNotMatch(cleanup, /Add-Type|DshInstaller\.ProcessPath|QueryFullProcessImageName|GetLongPathNameW/u)
  assert.match(cleanup, /function Get-CanonicalPath/u)
  assert.match(cleanup, /Get-Item -LiteralPath \$fullPath -Force -ErrorAction Stop/u)
  assert.match(cleanup, /\$path = \[string\] \$process\.ExecutablePath/u)
  assert.match(cleanup, /\$installRootReferences\.Add\(\$fullPath\)/u)
  assert.match(cleanup, /foreach \(\$reference in \$installRootReferences\)/u)
  assert.match(cleanup, /update-shutdown-v1/u)
  assert.match(cleanup, /update-shutdown-v2/u)
  assert.match(cleanup, /dsh-desktop-update-shutdown-receipt=2/u)
  assert.match(cleanup, /--shutdown-for-update/u)
  assert.match(cleanup, /--shutdown-token=\$token/u)
  assert.match(cleanup, /RandomNumberGenerator/u)
  assert.match(cleanup, /dsh-desktop-shutdown-\$token\.json/u)
  assert.match(cleanup, /schemaVersion -isnot \[int\]/u)
  assert.match(cleanup, /\[int64\] \$receipt\.schemaVersion -ne 2/u)
  assert.match(cleanup, /extensionsQuiesced -ne \$true/u)
  assert.match(cleanup, /receipt-fallback/u)
  assert.match(cleanup, /Test-IsDesktopBrowserProcess/u)
  assert.match(cleanup, /--expose-internals/u)
  assert.match(cleanup, /Start-Process[\s\S]*-WindowStyle Hidden/u)
  assert.match(cleanup, /Get-CimInstance Win32_Process/u)
  assert.equal(cleanup.match(/Get-CimInstance Win32_Process(?! -Filter)/gu)?.length, 1,
    'Ancestor and ownership checks must share one unfiltered process census')
  assert.match(cleanup, /\.Name\.Equals\(\$mainExecutableName, \$comparison\)/u)
  assert.match(cleanup, /\$selfPid/u)
  assert.match(cleanup, /Get-AncestorProcessIds/u)
  assert.match(cleanup, /\$excludedProcessIds\.Contains\(\$processId\)/u)
  assert.doesNotMatch(cleanup, /Test-InstallerUpgradeMarker|installerUpgradeMarker/u)
  assert.match(cleanup, /Stage-UpgradeInstalls/u)
  assert.match(cleanup, /-Mode Begin/u)
  assert.match(cleanup, /UpgradeTransactionScript/u)
  assert.match(transaction, /state = 'prepared'/u)
  assert.match(transaction, /state = 'committed'/u)
  assert.match(transaction, /registry import failed/u)
  assert.match(transaction, /upgrade-install-restored/u)
  assert.match(transaction, /\[System\.IO\.Directory\]::Move/u)
  assert.match(transaction, /\.dsh-desktop-update-old-/u)
  assert.doesNotMatch(transaction, /[^\x00-\x7F]/u)
  assert.match(cleanup, /Test-RunnerArguments/u)
  assert.doesNotMatch(cleanup, /IndexOf\(\$root, \$comparison\)/u)
  assert.match(cleanup, /Get-CommandLineVariants/u)
  assert.match(cleanup, /\\u62D2\\u7EDD\\u8BBF\\u95EE/u)
  assert.doesNotMatch(cleanup, /[^\x00-\x7F]/u)
  assert.match(cleanup, /FromBase64String/u)
  assert.match(cleanup, /\[System\.Text\.Encoding\]::Unicode/u)
  assert.doesNotMatch(cleanup, /\.MainModule|\$process\.Path/u)
  assert.doesNotMatch(cleanup, /CreateToolhelp32Snapshot/u)
  assert.doesNotMatch(cleanup, /Get-ChildItem -LiteralPath \$resourceRoot/u)
  assert.match(cleanup, /for \(\$attempt = 0; \$attempt -lt \$forceAttempts/u)
  assert.match(cleanup, /Start-Sleep -Milliseconds/u)
  assert.match(cleanup, /exit 32/u)
  assert.match(cleanup, /exit 33/u)
  assert.match(cleanup, /exit 34/u)
  assert.match(cleanup, /exit 35/u)
  assert.match(cleanup, /exit 36/u)
  assert.match(include, /IDRETRY cleanup_retry/u)
  assert.match(include, /StrCmp \$0 "0" cleanup_done/u)
  assert.match(include, /StrCmp \$0 "32" cleanup_busy/u)
  assert.match(include, /StrCmp \$0 "34" cleanup_permission/u)
  assert.match(include, /StrCmp \$0 "35" cleanup_protocol/u)
  assert.match(include, /StrCmp \$0 "36" cleanup_locked/u)
  assert.match(include, /StrCmp \$0 "33" cleanup_script_error/u)
  assert.doesNotMatch(include, /Download the installer again|请重新下载安装包|暂停实时扫描/u)
  for (const messageBox of include.split(/\r?\n/u).filter(line => line.trimStart().startsWith('MessageBox '))) {
    assert.match(messageBox, /\/SD (?:IDCANCEL|IDOK)/u)
  }
  assert.doesNotMatch(cleanup, /taskkill|\/IM\s|ProcessName/u)
})

test('Windows installer reports a replacement-file lock separately from a running PID', {
  skip: process.platform !== 'win32',
  timeout: 30_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-lock-'))
  const installDirectory = join(temporary, 'previous-install')
  const executable = join(installDirectory, 'DeepSeek Harness Desktop.exe')
  let locker
  try {
    await mkdir(installDirectory, { recursive: true })
    await writeFile(executable, 'locked fixture', 'utf8')
    locker = spawn('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$stream = [IO.File]::Open($env:DSH_LOCK_PATH, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None); Write-Output ready; try { Start-Sleep -Seconds 60 } finally { $stream.Dispose() }',
    ], {
      env: { ...process.env, DSH_LOCK_PATH: executable },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    await once(locker, 'spawn')
    const [ready] = await once(locker.stdout, 'data')
    assert.match(ready.toString('utf8'), /ready/u)

    await assert.rejects(
      execFileAsync('powershell.exe', [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
        '-InstallDirectory',
        installDirectory,
      ], { timeout: 20_000, windowsHide: true }),
      error => error?.code === 36 && /locked path=/u.test(error.stdout ?? ''),
    )
  } finally {
    if (locker?.exitCode === null) {
      const exit = once(locker, 'exit')
      locker.kill('SIGKILL')
      await settleWithin(exit, 2_000, 'file-lock fixture did not exit').catch(() => {})
    }
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer waits for a transient post-exit file lock without skipping replacement checks', {
  skip: process.platform !== 'win32',
  timeout: 30_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-transient-lock-'))
  const installDirectory = join(temporary, 'previous-install')
  const executable = join(installDirectory, 'DeepSeek Harness Desktop.exe')
  const marker = join(temporary, 'probe-started')
  const instrumentedScript = join(temporary, 'cleanup-observed.ps1')
  let locker
  try {
    await mkdir(installDirectory, { recursive: true })
    await writeFile(executable, 'transient fixture', 'utf8')
    const source = await readFile(join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'), 'utf8')
    const entry = 'function Get-ReplacementFileBlockers {'
    assert.equal(source.split(entry).length, 2, 'expected one real file-probe entry')
    // Signal the first real probe so PowerShell startup latency cannot release the
    // fixture before the code under test actually encounters its file lock.
    await writeFile(instrumentedScript, source.replace(entry, `${entry}
    if (-not [IO.File]::Exists($env:DSH_LOCK_OBSERVATION_MARKER)) {
      [IO.File]::WriteAllText($env:DSH_LOCK_OBSERVATION_MARKER, 'started')
    }`), 'utf8')
    locker = spawn('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      [
        '$stream = [IO.File]::Open($env:DSH_LOCK_PATH, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)',
        'Write-Output ready',
        'try { $wait = [Diagnostics.Stopwatch]::StartNew(); while (-not [IO.File]::Exists($env:DSH_LOCK_OBSERVATION_MARKER)) { if ($wait.ElapsedMilliseconds -gt 20000) { throw "probe did not start" }; Start-Sleep -Milliseconds 25 }; Start-Sleep -Milliseconds 3000 } finally { $stream.Dispose() }',
      ].join('; '),
    ], {
      env: { ...process.env, DSH_LOCK_PATH: executable, DSH_LOCK_OBSERVATION_MARKER: marker },
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    })
    const exited = once(locker, 'exit')
    const [ready] = await once(locker.stdout, 'data')
    assert.match(ready.toString('utf8'), /ready/u)
    const { stdout, stderr } = await execFileAsync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', instrumentedScript, '-InstallDirectory', installDirectory,
    ], {
      timeout: 20_000, windowsHide: true,
      env: { ...process.env, DSH_LOCK_OBSERVATION_MARKER: marker },
    })
    assert.equal(await readFile(marker, 'utf8'), 'started')
    assert.equal(await readFile(executable, 'utf8'), 'transient fixture')
    assert.doesNotMatch(stdout, /locked path=|stop-error|busy pid=/u)
    assert.equal(stderr.trim(), '')
    const [code] = await settleWithin(exited, 2_000, 'transient locker did not exit')
    assert.equal(code, 0)
  } finally {
    if (locker?.exitCode === null) {
      const exited = once(locker, 'exit')
      locker.kill('SIGKILL')
      await settleWithin(exited, 2_000, 'transient fixture did not stop').catch(() => {})
    }
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows 2.3 v1 shutdown marker falls back to exact-path cleanup', {
  skip: process.platform !== 'win32',
  timeout: 25_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-v23-'))
  const installDirectory = join(temporary, '2.3.0')
  const resources = join(installDirectory, 'resources')
  const executable = join(installDirectory, 'DeepSeek Harness Desktop.exe')
  const systemPing = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE')
  let legacy
  try {
    await mkdir(resources, { recursive: true })
    await copyFile(systemPing, executable)
    await writeFile(join(resources, 'update-shutdown-v1'), 'dsh-desktop-update-shutdown-protocol=1\n', 'utf8')
    legacy = spawn(executable, ['-t', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' })
    const legacyExit = once(legacy, 'exit')
    await once(legacy, 'spawn')

    await execFileAsync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
      '-InstallDirectory',
      installDirectory,
    ], { timeout: 20_000, windowsHide: true })
    await settleWithin(legacyExit, 2_000, '2.3 legacy process survived installer cleanup')
  } finally {
    if (legacy?.exitCode === null) {
      const exit = once(legacy, 'exit')
      legacy.kill('SIGKILL')
      await settleWithin(exit, 2_000, '2.3 fixture did not exit').catch(() => {})
    }
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer preflight accepts a missing previous install directory', {
  skip: process.platform !== 'win32',
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-missing-'))
  const missingInstallDirectory = join(temporary, 'already-removed')
  const registryRoot = `Software\\DeepSeekHarnessDesktopTests\\missing-${process.pid}-${Date.now()}`
  const uninstallRegistryKey = `${registryRoot}\\Uninstall`
  try {
    await execFileAsync('reg.exe', [
      'ADD',
      `HKCU\\${uninstallRegistryKey}`,
      '/v',
      'UninstallString',
      '/t',
      'REG_SZ',
      '/d',
      `"${join(missingInstallDirectory, 'Uninstall DeepSeek Harness Desktop.exe')}" /currentuser`,
      '/f',
    ], { timeout: 5_000, windowsHide: true })
    await execFileAsync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
        '-InstallDirectory',
        missingInstallDirectory,
        '-UninstallRegistryKey',
        uninstallRegistryKey,
        '-PrepareExistingUpgrade',
      ],
      { timeout: 10_000, windowsHide: true },
    )
    await assert.rejects(
      execFileAsync('reg.exe', ['QUERY', `HKCU\\${uninstallRegistryKey}`], { windowsHide: true }),
      error => error?.code === 1,
    )
  } finally {
    await runUpgradeTransaction('Rollback', missingInstallDirectory, '', uninstallRegistryKey).catch(() => {})
    await execFileAsync('reg.exe', ['DELETE', `HKCU\\${registryRoot}`, '/f'], {
      timeout: 5_000,
      windowsHide: true,
    }).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer preflight excludes its installer and uninstaller ancestor chain', {
  skip: process.platform !== 'win32',
  timeout: 20_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-parent-'))
  const installDirectory = join(temporary, 'previous-install')
  const cleanupScript = join(desktopRoot, 'build', 'cleanup-stale-processes.ps1')
  const wrapper = [
    "const { spawnSync } = require('node:child_process')",
    'const installDirectory = process.argv[1]',
    'const cleanupScript = process.argv[2]',
    "const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', cleanupScript, '-InstallDirectory', installDirectory], { windowsHide: true, encoding: 'utf8' })",
    "if (result.stdout) process.stdout.write(result.stdout)",
    "if (result.stderr) process.stderr.write(result.stderr)",
    'process.exit(result.status ?? 1)',
  ].join('; ')
  try {
    await mkdir(installDirectory, { recursive: true })
    await execFileAsync(process.execPath, [
      '-e',
      wrapper,
      installDirectory,
      cleanupScript,
    ], { timeout: 15_000, windowsHide: true })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer stages an unmarked legacy install before electron-builder invokes its broken uninstaller', {
  skip: process.platform !== 'win32',
  timeout: 20_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-legacy-stage-'))
  const installDirectory = join(temporary, 'DeepSeek Harness Desktop')
  const resources = join(installDirectory, 'resources')
  const preservedUserData = join(temporary, 'user-data', 'settings.json')
  const registryRoot = `Software\\DeepSeekHarnessDesktopTests\\legacy-${process.pid}-${Date.now()}`
  const installRegistryKey = `${registryRoot}\\Install`
  const uninstallRegistryKey = `${registryRoot}\\Uninstall`
  try {
    await mkdir(resources, { recursive: true })
    await mkdir(join(temporary, 'user-data'), { recursive: true })
    await writeFile(join(installDirectory, 'DeepSeek Harness Desktop.exe'), 'legacy executable', 'utf8')
    await writeFile(join(resources, 'app.asar'), 'legacy app archive', 'utf8')
    await writeFile(join(installDirectory, 'Uninstall DeepSeek Harness Desktop.exe'), 'broken legacy uninstaller', 'utf8')
    await writeFile(preservedUserData, '{"preserved":true}\n', 'utf8')
    await execFileAsync('reg.exe', [
      'ADD',
      `HKCU\\${installRegistryKey}`,
      '/v',
      'InstallLocation',
      '/t',
      'REG_SZ',
      '/d',
      installDirectory,
      '/f',
    ], { timeout: 5_000, windowsHide: true })
    await execFileAsync('reg.exe', [
      'ADD',
      `HKCU\\${uninstallRegistryKey}`,
      '/v',
      'UninstallString',
      '/t',
      'REG_SZ',
      '/d',
      `"${join(installDirectory, 'Uninstall DeepSeek Harness Desktop.exe')}" /currentuser`,
      '/f',
    ], { timeout: 5_000, windowsHide: true })

    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
      '-InstallDirectory',
      installDirectory,
      '-InstallRegistryKey',
      installRegistryKey,
      '-UninstallRegistryKey',
      uninstallRegistryKey,
      '-PrepareExistingUpgrade',
    ], { timeout: 15_000, windowsHide: true })

    assert.match(stdout, /upgrade-install-staged root=/u)
    await assert.rejects(readFile(join(resources, 'app.asar')), error => error?.code === 'ENOENT')
    assert.equal(await readFile(preservedUserData, 'utf8'), '{"preserved":true}\n')
    await assert.rejects(
      execFileAsync('reg.exe', ['QUERY', `HKCU\\${installRegistryKey}`], { windowsHide: true }),
      error => error?.code === 1,
    )
    await assert.rejects(
      execFileAsync('reg.exe', ['QUERY', `HKCU\\${uninstallRegistryKey}`], { windowsHide: true }),
      error => error?.code === 1,
    )
    assert.equal(
      (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')).length,
      1,
    )
    await runUpgradeTransaction('Rollback', installDirectory, installRegistryKey, uninstallRegistryKey)
    assert.equal(await readFile(join(resources, 'app.asar'), 'utf8'), 'legacy app archive')
    assert.equal(await readFile(preservedUserData, 'utf8'), '{"preserved":true}\n')
    await execFileAsync('reg.exe', ['QUERY', `HKCU\\${installRegistryKey}`], { windowsHide: true })
    await execFileAsync('reg.exe', ['QUERY', `HKCU\\${uninstallRegistryKey}`], { windowsHide: true })
    assert.deepEqual(
      (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')),
      [],
    )
  } finally {
    await runUpgradeTransaction('Rollback', installDirectory, installRegistryKey, uninstallRegistryKey).catch(() => {})
    await execFileAsync('reg.exe', ['DELETE', `HKCU\\${registryRoot}`, '/f'], {
      timeout: 5_000,
      windowsHide: true,
    }).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer stages a marked 2.5 install instead of trusting its old uninstaller', {
  skip: process.platform !== 'win32',
  timeout: 15_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-modern-stage-'))
  const installDirectory = join(temporary, 'DeepSeek Harness Desktop')
  const resources = join(installDirectory, 'resources')
  try {
    await mkdir(resources, { recursive: true })
    await writeFile(join(installDirectory, 'DeepSeek Harness Desktop.exe'), 'modern executable', 'utf8')
    await writeFile(join(resources, 'app.asar'), 'modern app archive', 'utf8')
    await writeFile(join(resources, 'installer-upgrade-v3'), 'dsh-desktop-installer-upgrade=3\n', 'utf8')
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
      '-InstallDirectory',
      installDirectory,
      '-PrepareExistingUpgrade',
    ], { timeout: 10_000, windowsHide: true })
    assert.match(stdout, /upgrade-install-staged root=/u)
    await assert.rejects(readFile(join(resources, 'app.asar')), error => error?.code === 'ENOENT')
    assert.equal(
      (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')).length,
      1,
    )
    await runUpgradeTransaction('Rollback', installDirectory)
    assert.equal(await readFile(join(resources, 'app.asar'), 'utf8'), 'modern app archive')
    assert.deepEqual(
      (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')),
      [],
    )
  } finally {
    await runUpgradeTransaction('Rollback', installDirectory).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows upgrade transaction helper survives NSIS plugin cleanup for commit and rollback', {
  skip: process.platform !== 'win32',
  timeout: 35_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-stable-helper-'))
  const installDirectory = join(temporary, '用户升级 3.4.0')
  const resources = join(installDirectory, 'resources')
  const supportDirectory = join(temporary, 'dsh-desktop-installer-support')
  const stableTransactionScript = join(supportDirectory, 'installer-upgrade-transaction.ps1')

  async function writeInstall(version, { complete = true } = {}) {
    await mkdir(resources, { recursive: true })
    await writeFile(join(installDirectory, 'DeepSeek Harness Desktop.exe'), `desktop-${version}\n`, 'utf8')
    await writeFile(join(resources, 'app.asar'), `runtime-${version}\n`, 'utf8')
    if (complete) {
      await writeFile(join(resources, 'installer-upgrade-v3'), 'dsh-desktop-installer-upgrade=3\n', 'utf8')
    }
  }

  async function beginFromEphemeralPlugin(name) {
    const pluginDirectory = join(temporary, name)
    const cleanupScript = join(pluginDirectory, 'cleanup-stale-processes.ps1')
    await mkdir(pluginDirectory, { recursive: true })
    await copyFile(join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'), cleanupScript)
    await execFileAsync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      cleanupScript,
      '-InstallDirectory',
      installDirectory,
      '-PrepareExistingUpgrade',
      '-UpgradeTransactionScript',
      stableTransactionScript,
    ], { timeout: 15_000, windowsHide: true })
    await rm(pluginDirectory, { recursive: true, force: true })
    await assert.rejects(readFile(cleanupScript), error => error?.code === 'ENOENT')
    assert.match(await readFile(stableTransactionScript, 'utf8'), /function Commit-Transaction/u)
  }

  try {
    await mkdir(supportDirectory, { recursive: true })
    await copyFile(upgradeTransactionScript, stableTransactionScript)
    await copyFile(join(desktopRoot, 'build', 'installer-runtime-restore.ps1'), join(supportDirectory, 'installer-runtime-restore.ps1'))
    await writeInstall('3.3.0')

    await beginFromEphemeralPlugin('nsm51FB.tmp')
    await writeInstall('3.4.0')
    await runUpgradeTransactionFrom(stableTransactionScript, 'Commit', installDirectory)
    await waitUntil(
      async () => (await readdir(temporary)).every(name => !name.startsWith('.dsh-desktop-update-old-')),
      8_000,
      'stable helper commit did not clean the previous install backup',
    )
    assert.equal(await readFile(join(resources, 'app.asar'), 'utf8'), 'runtime-3.4.0\n')

    await beginFromEphemeralPlugin('nsmA21C.tmp')
    await writeInstall('3.4.1', { complete: false })
    await assert.rejects(
      runUpgradeTransactionFrom(stableTransactionScript, 'Commit', installDirectory),
      error => /upgrade marker/u.test(error.stderr ?? ''),
    )
    await runUpgradeTransactionFrom(stableTransactionScript, 'Rollback', installDirectory)
    assert.equal(await readFile(join(resources, 'app.asar'), 'utf8'), 'runtime-3.4.0\n')
    assert.deepEqual(
      (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')),
      [],
    )
  } finally {
    await runUpgradeTransaction('Rollback', installDirectory).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})

test('Windows installer transaction commits two upgrades and restores the prior version after a failed third upgrade', {
  skip: process.platform !== 'win32',
  timeout: 45_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-transaction-'))
  const installDirectory = join(temporary, 'DeepSeek Harness Desktop')
  const resources = join(installDirectory, 'resources')
  const preservedSession = join(temporary, 'user-data', 'session.jsonl')
  const registryRoot = `Software\\DeepSeekHarnessDesktopTests\\transaction-${process.pid}-${Date.now()}`
  const installRegistryKey = `${registryRoot}\\Install`
  const uninstallRegistryKey = `${registryRoot}\\Uninstall`

  async function writeInstall(version, { complete = true } = {}) {
    await mkdir(resources, { recursive: true })
    await writeFile(join(installDirectory, 'DeepSeek Harness Desktop.exe'), `desktop-${version}\n`, 'utf8')
    await writeFile(join(resources, 'app.asar'), `runtime-${version}\n`, 'utf8')
    if (complete) {
      await writeFile(join(resources, 'installer-upgrade-v3'), 'dsh-desktop-installer-upgrade=3\n', 'utf8')
    }
  }

  async function writeRegistry(version) {
    await execFileAsync('reg.exe', [
      'ADD', `HKCU\\${installRegistryKey}`, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', installDirectory, '/f',
    ], { timeout: 5_000, windowsHide: true })
    await execFileAsync('reg.exe', [
      'ADD', `HKCU\\${uninstallRegistryKey}`, '/v', 'UninstallString', '/t', 'REG_SZ', '/d',
      `"${join(installDirectory, 'Uninstall DeepSeek Harness Desktop.exe')}" /currentuser`, '/f',
    ], { timeout: 5_000, windowsHide: true })
    await execFileAsync('reg.exe', [
      'ADD', `HKCU\\${uninstallRegistryKey}`, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f',
    ], { timeout: 5_000, windowsHide: true })
  }

  async function assertVersion(version) {
    assert.equal(await readFile(join(installDirectory, 'DeepSeek Harness Desktop.exe'), 'utf8'), `desktop-${version}\n`)
    assert.equal(await readFile(join(resources, 'app.asar'), 'utf8'), `runtime-${version}\n`)
    const { stdout } = await execFileAsync('reg.exe', [
      'QUERY', `HKCU\\${uninstallRegistryKey}`, '/v', 'DisplayVersion',
    ], { timeout: 5_000, windowsHide: true })
    assert.match(stdout, new RegExp(`DisplayVersion\\s+REG_SZ\\s+${version.replaceAll('.', '\\.')}`, 'u'))
    await waitUntil(
      async () => (await readdir(temporary)).every(name => !name.startsWith('.dsh-desktop-update-old-')),
      8_000,
      'deferred installer cleanup did not remove the previous install backup',
    )
  }

  try {
    await mkdir(join(temporary, 'user-data'), { recursive: true })
    await writeFile(preservedSession, '{"session":"original"}\n', 'utf8')
    await writeInstall('1.0.0')
    await writeRegistry('1.0.0')

    for (const version of ['2.0.0', '3.0.0']) {
      await runUpgradeTransaction('Begin', installDirectory, installRegistryKey, uninstallRegistryKey)
      assert.equal(
        (await readdir(temporary)).filter(name => name.startsWith('.dsh-desktop-update-old-')).length,
        1,
      )
      await writeInstall(version)
      await writeRegistry(version)
      const { stdout } = await runUpgradeTransaction('Commit', installDirectory, installRegistryKey, uninstallRegistryKey)
      assert.match(stdout, /upgrade-transaction-cleanup-deferred/u)
      await assertVersion(version)
    }

    await runUpgradeTransaction('Begin', installDirectory, installRegistryKey, uninstallRegistryKey)
    await writeInstall('4.0.0', { complete: false })
    await writeRegistry('4.0.0')
    await assert.rejects(
      runUpgradeTransaction('Commit', installDirectory, installRegistryKey, uninstallRegistryKey),
      error => /upgrade marker/u.test(error.stderr ?? ''),
    )
    await runUpgradeTransaction('Rollback', installDirectory, installRegistryKey, uninstallRegistryKey)

    await assertVersion('3.0.0')
    assert.equal(await readFile(preservedSession, 'utf8'), '{"session":"original"}\n')
  } finally {
    await runUpgradeTransaction('Rollback', installDirectory, installRegistryKey, uninstallRegistryKey).catch(() => {})
    await execFileAsync('reg.exe', ['DELETE', `HKCU\\${registryRoot}`, '/f'], {
      timeout: 5_000,
      windowsHide: true,
    }).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})

test('independent Node and encoded PowerShell processes only mentioning an install survive cleanup', { ...windowsOnly, timeout: 30_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-cleanup-reference-'))
  const install = join(temporary, 'desktop')
  const sibling = join(temporary, 'desktop-tools', 'worker.js')
  const children = []
  const externalChildPids = []
  t.after(async () => {
    for (const processId of externalChildPids) { try { process.kill(processId) } catch {} }
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill()
    await Promise.all(children.map(child => child.exitCode !== null || child.signalCode !== null ? undefined : once(child, 'exit')))
    await rm(temporary, { recursive: true, force: true })
  })
  await mkdir(install)
  await mkdir(join(sibling, '..'))
  await writeFile(sibling, 'setInterval(() => {}, 1000)\n')
  const cli = join(install, 'resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh/lib/bin.js')
  await mkdir(join(cli, '..'), { recursive: true })
  await writeFile(cli, 'setInterval(() => {}, 1000)\n')
  for (const args of [['-e', 'setInterval(() => {}, 1000)', install], [sibling],
    ['-e', 'setInterval(() => {}, 1000)', cli, '--profile', 'desktop', '--port', '0']]) {
    const child = spawn(process.execPath, args, { windowsHide: true, stdio: 'ignore' })
    children.push(child)
    await once(child, 'spawn')
  }
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(`Write-Output '${install.replaceAll("'", "''")}'; Start-Sleep -Seconds 300`, 'utf16le').toString('base64')],
  { windowsHide: true, stdio: 'ignore' })
  children.push(child)
  await once(child, 'spawn')
  const literal = value => "'" + value.replaceAll("'", "''") + "'"
  const decoyArguments = `--expose-internals "${cli}" --profile desktop --port 0`
  const overrideScript = [
    "$ErrorActionPreference = 'Stop'", '$startInfo = New-Object System.Diagnostics.ProcessStartInfo',
    `$startInfo.FileName = ${literal(process.execPath)}`, `$startInfo.Arguments = ${literal(decoyArguments)}`,
    // The SDK arguments are data only: this actual write starts an unrelated Node.
    `$startInfo.Arguments = ${literal('-e "setInterval(() => {}, 1000)"')}`,
    '$startInfo.CreateNoWindow = $false', '$startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden',
    '$runtime = New-Object System.Diagnostics.Process', '$runtime.StartInfo = $startInfo', '[void] $runtime.Start()',
    "[Console]::Out.WriteLine('fixture-independent-pid:' + $runtime.Id)", '$runtime.WaitForExit()', 'exit $runtime.ExitCode',
  ].join('\n')
  const decoy = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(overrideScript, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(decoy)
  await once(decoy, 'spawn')
  const [pidLine] = await once(decoy.stdout, 'data')
  const independentChild = Number(/fixture-independent-pid:(\d+)/u.exec(pidLine.toString())?.[1])
  assert.ok(independentChild > 0)
  externalChildPids.push(independentChild)
  await waitForWindowsProcessCommandLines(children.map(child => child.pid))
  await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(desktopRoot, 'build/cleanup-stale-processes.ps1'), '-InstallDirectory', install], { windowsHide: true, timeout: 15_000 })
  for (const child of children) assert.doesNotThrow(() => process.kill(child.pid, 0), `independent PID ${child.pid} was killed for only mentioning an install`)
})

test('the installer continues when the owned process exits on the final cleanup attempt', { ...windowsOnly, timeout: 30_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-cleanup-final-attempt-'))
  const original = join(desktopRoot, 'build', 'cleanup-stale-processes.ps1')
  const oneAttemptScript = join(temporary, 'cleanup.ps1')
  let child
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    await rm(temporary, { recursive: true, force: true })
  })
  const source = await readFile(original, 'utf8')
  assert.match(source, /\$forceAttempts = 12/u)
  await writeFile(oneAttemptScript, source.replace('$forceAttempts = 12', '$forceAttempts = 1'))
  const executable = join(temporary, 'DeepSeek Harness Desktop.exe')
  await copyFile(join(process.env.SystemRoot, 'System32', 'PING.EXE'), executable)
  child = spawn(executable, ['-t', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' })
  await once(child, 'spawn')
  await waitForWindowsProcessCommandLines([child.pid])
  await execFileAsync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', oneAttemptScript, '-InstallDirectory', temporary], { windowsHide: true, timeout: 15_000 })
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' })
})

for (const mode of ['-File', '-f', '-Command', '-c']) test(`PowerShell ${mode} script arguments cannot impersonate a host EncodedCommand runner`, { ...windowsOnly, timeout: 30_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-cleanup-file-boundary-'))
  const install = join(temporary, 'desktop')
  const cli = join(install, 'resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh/lib/bin.js')
  const audit = join(temporary, 'audit.ps1'), receipt = join(temporary, 'received-base64.txt')
  await mkdir(join(cli, '..'), { recursive: true })
  await writeFile(cli, 'setInterval(() => {}, 1000)\n')
  const literal = value => "'" + value.replaceAll("'", "''") + "'"
  const script = `& ${literal(process.execPath)} '--expose-internals' ${literal(cli)} '--profile' 'desktop' '--port' '0' | ForEach-Object { [Console]::Out.WriteLine($_) }\nexit $LASTEXITCODE`
  const base64 = Buffer.from(script, 'utf16le').toString('base64')
  await writeFile(audit, `param([string] $EncodedCommand)\n[IO.File]::WriteAllText(${literal(receipt)}, $EncodedCommand)\nStart-Sleep -Seconds 300\n`)
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const entry = mode.toLowerCase().startsWith('-c') ? `& ${literal(audit)}` : audit
  const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', mode, entry, '-EncodedCommand', base64],
    { windowsHide: true, stdio: 'ignore' })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited }
    await rm(temporary, { recursive: true, force: true })
  })
  await once(child, 'spawn')
  await waitUntil(() => readFile(receipt, 'utf8').then(value => value === base64, () => false), 8_000, 'independent audit script did not save its argument')
  assert.equal(await readFile(receipt, 'utf8'), base64, `The real ${mode} script must receive the encoded text only as data`)
  await waitForWindowsProcessCommandLines([child.pid])
  await execFileAsync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', join(desktopRoot, 'build/cleanup-stale-processes.ps1'), '-InstallDirectory', install], { windowsHide: true, timeout: 15_000 })
  assert.doesNotThrow(() => process.kill(child.pid, 0), `Independent ${mode} script was killed because its data parameter resembled a host flag`)
  assert.equal(await readFile(receipt, 'utf8'), base64)
})

test('Windows 2.2 installer check terminates owned processes and legacy same-name app copies without killing unrelated runtimes', {
  skip: process.platform !== 'win32',
  timeout: 30_000,
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-installer-cleanup-'))
  const installDirectory = join(temporary, "用户's Desktop")
  const selectedInstallDirectory = join(temporary, 'new-empty-location')
  const unrelatedDirectory = join(temporary, 'unrelated')
  const registryKey = `Software\\DeepSeekHarnessDesktopTests\\${process.pid}-${Date.now()}`
  const executable = join(installDirectory, 'DeepSeek Harness Desktop.exe')
  const resourceExecutable = join(installDirectory, 'resources', 'bin', 'dsh-runtime-helper.exe')
  const pluginHostExecutable = join(installDirectory, 'resources', 'bin', 'plugin-prepare-host.exe')
  const unrelatedExecutable = join(unrelatedDirectory, 'DeepSeek Harness Desktop.exe')
  const systemPing = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE')
  const ownedProcesses = []
  let unrelatedProcess
  let unrelatedExit
  let pluginDescendantPid
  let encodedUnrelatedProcess
  let officialWebProcess
  try {
    await mkdir(join(installDirectory, 'resources', 'bin'), { recursive: true })
    await mkdir(unrelatedDirectory, { recursive: true })
    await copyFile(systemPing, executable)
    await copyFile(systemPing, resourceExecutable)
    await copyFile(process.execPath, pluginHostExecutable)
    await copyFile(systemPing, unrelatedExecutable)
    await execFileAsync('reg.exe', [
      'ADD',
      `HKCU\\${registryKey}`,
      '/v',
      'InstallLocation',
      '/t',
      'REG_SZ',
      '/d',
      installDirectory,
      '/f',
    ], { timeout: 5_000, windowsHide: true })
    for (const target of [executable, resourceExecutable]) {
      const child = spawn(target, ['-t', '127.0.0.1'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      const exit = once(child, 'exit')
      ownedProcesses.push({ child, exit })
      await once(child, 'spawn')
      assert.equal(child.exitCode, null)
    }
    const pluginHost = spawn(pluginHostExecutable, [
      '-e',
      "const { spawn } = require('node:child_process'); const child = spawn(process.env.SystemRoot + '\\\\System32\\\\PING.EXE', ['-t', '127.0.0.1'], { detached: true, stdio: 'ignore', windowsHide: true }); child.unref(); process.stdout.write(String(child.pid) + '\\n'); setInterval(() => {}, 1000)",
    ], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const pluginHostExit = once(pluginHost, 'exit')
    ownedProcesses.push({ child: pluginHost, exit: pluginHostExit })
    await once(pluginHost, 'spawn')
    const [pidChunk] = await once(pluginHost.stdout, 'data')
    pluginDescendantPid = Number.parseInt(pidChunk.toString('utf8').trim(), 10)
    assert.equal(Number.isInteger(pluginDescendantPid), true)
    assert.doesNotThrow(() => process.kill(pluginDescendantPid, 0))
    const legacyCli = join(installDirectory, 'resources', 'app.asar.unpacked', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    await mkdir(join(legacyCli, '..'), { recursive: true })
    await writeFile(legacyCli, 'setInterval(() => {}, 1000)\n')
    const attributedProcess = spawn(process.execPath, [
      '--expose-internals', legacyCli, '--profile', 'desktop', '--port', '0',
    ], {
      windowsHide: true,
      stdio: 'ignore',
    })
    const attributedExit = once(attributedProcess, 'exit')
    ownedProcesses.push({ child: attributedProcess, exit: attributedExit })
    await once(attributedProcess, 'spawn')
    const powershellExecutable = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const encodedAttributed = spawn(powershellExecutable, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      Buffer.from(`& '${process.execPath.replaceAll("'", "''")}' '--expose-internals' '${legacyCli.replaceAll("'", "''")}' '--profile' 'desktop' '--port' '0' | ForEach-Object { [Console]::Out.WriteLine($_) }\nexit $LASTEXITCODE`, 'utf16le').toString('base64'),
    ], {
      windowsHide: true,
      stdio: 'ignore',
    })
    const encodedAttributedExit = once(encodedAttributed, 'exit')
    ownedProcesses.push({ child: encodedAttributed, exit: encodedAttributedExit })
    await once(encodedAttributed, 'spawn')
    const psLiteral = value => "'" + value.replaceAll("'", "''") + "'"
    const modernArguments = ['--expose-internals', legacyCli, '--profile', 'desktop', '--port', '0']
      .map(value => /\s/u.test(value) ? '"' + value + '"' : value).join(' ')
    const modernScript = [
      "$ErrorActionPreference = 'Stop'",
      '$startInfo = New-Object System.Diagnostics.ProcessStartInfo',
      `$startInfo.FileName = ${psLiteral(process.execPath)}`,
      `$startInfo.Arguments = ${psLiteral(modernArguments)}`,
      '$startInfo.UseShellExecute = $false', '$startInfo.CreateNoWindow = $false',
      '$startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden',
      '$runtime = New-Object System.Diagnostics.Process', '$runtime.StartInfo = $startInfo',
      '[void] $runtime.Start()', "[Console]::Out.WriteLine('dsh desktop runtime pid aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: ' + $runtime.Id)",
      '$runtime.WaitForExit()', 'exit $runtime.ExitCode',
    ].join('\n')
    const modernWrapper = spawn(powershellExecutable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(modernScript, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' })
    ownedProcesses.push({ child: modernWrapper, exit: once(modernWrapper, 'exit') })
    await once(modernWrapper, 'spawn')
    const typedScript = modernScript
      .replace('New-Object System.Diagnostics.ProcessStartInfo', '[System.Diagnostics.ProcessStartInfo]::new()')
      .replace('New-Object System.Diagnostics.Process', '[System.Diagnostics.Process]::new()')
    const typedWrapper = spawn(powershellExecutable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(typedScript, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' })
    ownedProcesses.push({ child: typedWrapper, exit: once(typedWrapper, 'exit') })
    await once(typedWrapper, 'spawn')
    encodedUnrelatedProcess = spawn(powershellExecutable, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      Buffer.from('Start-Sleep -Seconds 300', 'utf16le').toString('base64'),
    ], {
      windowsHide: true,
      stdio: 'ignore',
    })
    await once(encodedUnrelatedProcess, 'spawn')
    officialWebProcess = spawn(process.execPath, [
      '-e',
      'setInterval(() => {}, 1000)',
      join(temporary, 'official-web-home'),
    ], {
      windowsHide: true,
      stdio: 'ignore',
    })
    await once(officialWebProcess, 'spawn')
    await waitForWindowsProcessCommandLines([
      attributedProcess.pid,
      encodedAttributed.pid,
      modernWrapper.pid,
      typedWrapper.pid,
      encodedUnrelatedProcess.pid,
      officialWebProcess.pid,
    ])
    unrelatedProcess = spawn(unrelatedExecutable, ['-t', '127.0.0.1'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    unrelatedExit = once(unrelatedProcess, 'exit')
    await once(unrelatedProcess, 'spawn')
    await execFileAsync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(desktopRoot, 'build', 'cleanup-stale-processes.ps1'),
        '-InstallDirectory',
        selectedInstallDirectory,
        '-InstallRegistryKey',
        registryKey,
      ],
      { timeout: 15_000, windowsHide: true },
    )
    let ownedExits
    try {
      ownedExits = await settleWithin(
        Promise.all(ownedProcesses.map(({ exit }) => exit)),
        3_000,
        'installer cleanup returned without terminating every owned process',
      )
    } catch (error) {
      const trace = await describeWindowsProcesses(ownedProcesses)
      throw new Error(`${error.message}; ${trace}`)
    }
    for (const [ownedExitCode] of ownedExits) {
      assert.notEqual(ownedExitCode, 0)
    }
    assert.doesNotThrow(() => process.kill(pluginDescendantPid, 0), 'external plugin descendant was killed')
    assert.doesNotThrow(() => process.kill(encodedUnrelatedProcess.pid, 0), 'encoded PowerShell without an install-root reference was killed')
    assert.doesNotThrow(() => process.kill(officialWebProcess.pid, 0), 'official web runtime without an install-root reference was killed')
    await settleWithin(
      unrelatedExit,
      3_000,
      'legacy same-name app outside the registered install root survived cleanup',
    )
  } finally {
    for (const { child } of ownedProcesses) {
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    try {
      await settleWithin(
        Promise.allSettled(ownedProcesses.map(({ exit }) => exit)),
        2_000,
        'owned process teardown did not settle',
      )
    } catch {}
    if (Number.isInteger(pluginDescendantPid)) {
      try { process.kill(pluginDescendantPid, 'SIGKILL') } catch {}
    }
    if (encodedUnrelatedProcess?.exitCode === null) encodedUnrelatedProcess.kill('SIGKILL')
    if (officialWebProcess?.exitCode === null) officialWebProcess.kill('SIGKILL')
    if (unrelatedProcess?.exitCode === null) unrelatedProcess.kill('SIGKILL')
    if (unrelatedExit) await settleWithin(unrelatedExit, 2_000, 'unrelated process teardown did not settle').catch(() => {})
    await execFileAsync('reg.exe', ['DELETE', `HKCU\\${registryKey}`, '/f'], {
      timeout: 5_000,
      windowsHide: true,
    }).catch(() => {})
    await rm(temporary, { recursive: true, force: true })
  }
})
