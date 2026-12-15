param(
  [ValidateSet('test', 'package')][string]$Mode = 'test',
  [string]$BuildRoot = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) '.desktop-build')
)

$taskBuildRoot = [System.IO.Path]::GetFullPath($BuildRoot)
$taskWorkspaceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskBuildVolume = [System.IO.Path]::GetPathRoot($taskBuildRoot)
$taskWorkspaceVolume = [System.IO.Path]::GetPathRoot($taskWorkspaceRoot)
$taskLocalNodeDirectory = Join-Path $taskBuildRoot 'tools\node-v24.22.3'
$taskLocalPnpmDirectory = Join-Path $taskBuildRoot 'tools\pnpm-11.22.0\node_modules\.bin'

if (-not (Test-Path -LiteralPath $taskBuildVolume)) {
  throw 'Configured build drive is unavailable. Choose a build root on the workspace volume.'
}
if (-not [string]::Equals($taskWorkspaceVolume, $taskBuildVolume, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Desktop $Mode requires the workspace and build root on one volume for dependency hardlinks and native packaging. Current worktree: $taskWorkspaceRoot"
}

if (Test-Path -LiteralPath (Join-Path $taskLocalNodeDirectory 'node.exe')) {
  $env:PATH = "$taskLocalNodeDirectory;$env:PATH"
}
if (Test-Path -LiteralPath (Join-Path $taskLocalPnpmDirectory 'pnpm.cmd')) {
  $env:PATH = "$taskLocalPnpmDirectory;$env:PATH"
}
$taskManifest = Get-Content -Raw -LiteralPath (Join-Path $taskWorkspaceRoot 'package.json') | ConvertFrom-Json
$taskNodeEngine = $taskManifest.engines.node
# Bootstrap runs before installing dependencies. Recognize only the workspace
# minimum or a supported LTS major plus a separate newer-release minimum.
$taskNodeNextFloor = $null
if ($taskNodeEngine -match '^>=\s*(\d+\.\d+\.\d+)$') {
  $taskNodeFloor = [version]$Matches[1]
} elseif ($taskNodeEngine -match '^\^([1-9]\d*\.\d+\.\d+)\s*\|\|\s*>=\s*(\d+\.\d+\.\d+)$') {
  $taskNodeFloor = [version]$Matches[1]
  $taskNodeNextFloor = [version]$Matches[2]
} else {
  throw "Unsupported Node.js range in the workspace package.json engines.node: '$taskNodeEngine'."
}
$taskNodeVersion = & node -p 'process.versions.node'
$taskNodeSupported = $false
if ($taskNodeVersion -match '^(\d+\.\d+\.\d+)(?:\+[0-9A-Za-z.-]+)?$') {
  $taskNodeActual = [version]$Matches[1]
  $taskNodeSupported = $taskNodeActual -ge $taskNodeFloor
  if ($null -ne $taskNodeNextFloor) {
    $taskNodeSupported = ($taskNodeSupported -and $taskNodeActual.Major -eq $taskNodeFloor.Major) -or
      $taskNodeActual -ge $taskNodeNextFloor
  }
}
if (-not $taskNodeSupported) {
  throw "Unsupported Node.js $taskNodeVersion. This workspace requires Node.js $taskNodeEngine."
}

@(
  $taskBuildRoot,
  (Join-Path $taskBuildRoot 'pnpm-store'),
  (Join-Path $taskBuildRoot 'pnpm-cache'),
  (Join-Path $taskBuildRoot 'electron-builder-cache'),
  (Join-Path $taskBuildRoot 'electron-cache'),
  (Join-Path $taskBuildRoot 'npm-cache'),
  (Join-Path $taskBuildRoot 'node-gyp-cache'),
  (Join-Path $taskBuildRoot 'playwright-browsers'),
  (Join-Path $taskBuildRoot 'temp'),
  (Join-Path $taskBuildRoot 'artifacts'),
  (Join-Path $taskBuildRoot 'downloads'),
  (Join-Path $taskBuildRoot 'tools')
) | ForEach-Object { New-Item -ItemType Directory -Path $_ -Force | Out-Null }

$env:PNPM_CONFIG_STORE_DIR = Join-Path $taskBuildRoot 'pnpm-store'
$env:PNPM_CONFIG_CACHE_DIR = Join-Path $taskBuildRoot 'pnpm-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $taskBuildRoot 'electron-builder-cache'
$env:ELECTRON_CACHE = Join-Path $taskBuildRoot 'electron-cache'
$env:electron_config_cache = $env:ELECTRON_CACHE
$env:npm_config_cache = Join-Path $taskBuildRoot 'npm-cache'
$env:npm_config_devdir = Join-Path $taskBuildRoot 'node-gyp-cache'
$env:npm_package_config_node_gyp_devdir = $env:npm_config_devdir
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $taskBuildRoot 'playwright-browsers'
$env:TEMP = Join-Path $taskBuildRoot 'temp'
$env:TMP = $env:TEMP
$env:TMPDIR = $env:TEMP

Write-Host "Desktop $Mode environment uses $taskBuildRoot; workspace $taskWorkspaceRoot"
Write-Host 'Run pnpm commands in this same PowerShell session. Dot-source this script to retain these variables.'
