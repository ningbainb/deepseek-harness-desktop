import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('Windows bootstrap enforces the current worktree Node engine before dependencies are installed', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-build-env-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  copyFileSync(new URL('./use-build-env.ps1', import.meta.url), join(root, 'scripts/use-build-env.ps1'))
  const { engines } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const minimum = engines.node.match(/^(?:>=|\^)(\d+\.\d+\.\d+)(?:\s*\|\|\s*>=\s*\d+\.\d+\.\d+)?$/u)[1]
  const [major, minor, patch] = minimum.split('.').map(Number)
  const below = patch > 0 ? `${major}.${minor}.${patch - 1}` : minor > 0 ? `${major}.${minor - 1}.99` : `${major - 1}.99.99`
  function run(range, version) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ engines: { node: range } }))
    // A function takes precedence over node.exe for boundary cases. The final case uses the real executable.
    const command = [
      "$ErrorActionPreference = 'Stop'",
      ...(version ? ['function node { $env:DSH_FIXTURE_NODE }'] : []),
      ". ./scripts/use-build-env.ps1 -BuildRoot (Join-Path (Get-Location) 'cache')",
    ].join('\n')
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      cwd: root, encoding: 'utf8', windowsHide: true, env: { ...process.env, DSH_FIXTURE_NODE: version || '' },
    })
  }
  const older = run(engines.node, below)
  assert.equal(older.status, 1, older.stdout)
  assert.ok(older.stderr.includes(engines.node), older.stderr)
  assert.equal(run(engines.node, minimum).status, 0)
  assert.equal(run(engines.node, minimum + '-rc.1').status, 1)
  assert.equal(run('>=99.2.1', minimum).status, 1)
  const supported = '^24.22.3 || >=26.13.1'
  for (const version of ['24.22.2', '25.0.0', '26.13.0', '26.13.1-rc.1']) {
    const check = run(supported, version)
    assert.equal(check.status, 1, version)
    assert.ok(check.stderr.includes(supported), check.stderr)
  }
  for (const version of ['24.22.3', '24.23.0', '26.13.1', '27.0.0']) {
    const check = run(supported, version)
    assert.equal(check.status, 0, check.stderr)
  }
  assert.equal(run(engines.node).status, 0)
})
