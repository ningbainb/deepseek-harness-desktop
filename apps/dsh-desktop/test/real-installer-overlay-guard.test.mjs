import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/verify-real-installer-overlay.ps1', import.meta.url))
const powershellArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
const base = [...powershellArgs, '-File', script]
test('real installer preflight is read-only and reports the isolation boundary', { skip: process.platform !== 'win32' }, async () => {
  const { stdout } = await exec('powershell.exe', [...base, '-PreflightOnly'], { windowsHide: true, timeout: 30000 })
  const report = JSON.parse(stdout.replace(/^\uFEFF/u, ''))
  assert.equal(typeof report.readyForDisposableTest, 'boolean')
  assert.equal(report.readyForDisposableTest, report.existingInstallCount === 0 && !report.defaultHomeExists && report.activeApplicationCount === 0)
})
test('real installer refuses execution without explicit disposable-machine confirmation', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(exec('powershell.exe', base, { windowsHide: true, timeout: 30000 }), error => {
    assert.notEqual(error.code, 0)
    assert.match(error.stderr, /Refusing installation: explicitly confirm/u)
    assert.doesNotMatch(error.stdout, /Evidence retained:/u)
    return true
  })
})

test('real overlay verifies the installed uninstaller against split and legacy NSIS registrations', { skip: process.platform !== 'win32' }, async () => {
  const fixture = String.raw`
    $ErrorActionPreference = 'Stop'
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($env:DSH_OVERLAY_VERIFIER_SCRIPT, [ref] $tokens, [ref] $errors)
    if ($errors.Count) { throw ($errors | Out-String) }
    $assertion = $ast.Find({ $args[0] -is [Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -ceq 'Assert-Installed' }, $false)
    . ([scriptblock]::Create($assertion.Extent.Text))

    $install = "C:\installer-fixture\用户's Desktop"
    $exe = Join-Path $install 'DeepSeek Harness Desktop.exe'
    $archive = Join-Path $install 'resources\app.asar'
    $uninstaller = Join-Path $install 'Uninstall DeepSeek Harness Desktop.exe'
    $currentGuid = '88abe781-9bbf-5b27-9200-c24696774d39'
    $currentInstallKey = "Microsoft.PowerShell.Core\Registry::HKEY_CURRENT_USER\Software\$currentGuid"
    $current = @{
      PSPath = "Microsoft.PowerShell.Core\Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\$currentGuid"
      DisplayVersion = '6.2.3'
      UninstallString = '"{0}" /currentuser' -f $uninstaller
    }
    $legacy = @{
      PSPath = 'Microsoft.PowerShell.Core\Registry::HKEY_LOCAL_MACHINE\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\6d90015c-c2fd-5312-844b-e2226e35e28f'
      DisplayVersion = '3.3.0'
      InstallLocation = $install
      UninstallString = '"{0}" /allusers' -f $uninstaller
    }

    function Read-ProductRegistrations { $fixtureRegistrations }
    function Test-Path([string] $LiteralPath, [string] $PathType) {
      ($LiteralPath -in @($exe, $archive)) -or
        ($fixtureHasUninstaller -and $LiteralPath -eq $uninstaller) -or
        $fixtureKeys.ContainsKey($LiteralPath)
    }
    function Get-ItemProperty([string] $LiteralPath) { $fixtureKeys[$LiteralPath] }
    function Get-Item([string] $LiteralPath) { @{ VersionInfo = @{ ProductVersion = "$fixtureVersion.0" } } }
    function Get-FileHash([string] $LiteralPath, [string] $Algorithm) { @{ Hash = 'archive-hash' } }
    function Check-Fixture([string] $fixtureVersion) {
      try { Assert-Installed $fixtureVersion } catch { $_.Exception.Message }
    }

    $results = [ordered]@{}
    $fixtureHasUninstaller = $true
    $fixtureKeys = @{ $currentInstallKey = @{ InstallLocation = "$install\" } }
    $fixtureRegistrations = @($current)
    $results.splitLayout = Check-Fixture '6.2.3'

    $fixtureRegistrations = @($legacy)
    $results.inlineLayout = Check-Fixture '3.3.0'

    $fixtureRegistrations = @($current, $legacy)
    $results.duplicate = Check-Fixture '6.2.3'

    $fixtureRegistrations = @($current)
    $results.otherVersion = Check-Fixture '6.2.2'
    $fixtureHasUninstaller = $false
    $results.missingUninstaller = Check-Fixture '6.2.3'
    $fixtureHasUninstaller = $true

    $current.InstallLocation = $install
    $fixtureKeys[$currentInstallKey].InstallLocation = "$install-other"
    $results.conflictingLocation = Check-Fixture '6.2.3'
    $fixtureKeys[$currentInstallKey].InstallLocation = $install

    $current.UninstallString = '"{0}\other.exe" /currentuser' -f $install
    $results.otherUninstaller = Check-Fixture '6.2.3'
    $current.UninstallString = '"{0}" /currentuser _?=C:\unrelated' -f $uninstaller
    $results.redirectedUninstaller = Check-Fixture '6.2.3'
    $results | ConvertTo-Json -Compress
  `
  const { stdout } = await exec('powershell.exe', [...powershellArgs, '-EncodedCommand', Buffer.from(fixture, 'utf16le').toString('base64')], {
    env: { ...process.env, DSH_OVERLAY_VERIFIER_SCRIPT: script }, windowsHide: true, timeout: 30000,
  })
  const mismatch = 'Uninstall registration did not match the installed version and directory.'
  assert.deepEqual(JSON.parse(stdout), {
    splitLayout: 'archive-hash',
    inlineLayout: 'archive-hash',
    duplicate: mismatch,
    otherVersion: mismatch,
    missingUninstaller: 'Installed payload is incomplete.',
    conflictingLocation: mismatch,
    otherUninstaller: mismatch,
    redirectedUninstaller: mismatch,
  })
})
