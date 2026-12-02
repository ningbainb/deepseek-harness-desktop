import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const current = '@ningbainb/dsh-client-ui-task-board'
const legacy = '@linxin666/dsh-client-ui-task-board'
const workspaces: string[] = []

afterEach(() => {
  for (const path of workspaces.splice(0)) rmSync(path, { recursive: true, force: true })
})

function fixture(manifest: object, useCustomHome = false) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'task board cli '))
  workspaces.push(root)
  const store = join(root, useCustomHome ? 'custom home' : '.dsh')
  const profile = join(store, 'profiles', 'web')
  const source = join(root, 'source with spaces')
  const bin = join(root, 'bin')
  const script = join(source, 'scripts', 'dsh-task-board.js')
  const file = join(profile, 'package.json')
  for (const dir of [profile, join(source, 'scripts'), join(source, 'lib'), bin]) mkdirSync(dir, { recursive: true })
  copyFileSync(new URL('../scripts/dsh-task-board.js', import.meta.url), script)
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: current, type: 'module' }))
  writeFileSync(join(source, 'lib', 'client.js'), '')
  writeFileSync(file, JSON.stringify(manifest))
  const fake = join(bin, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm')
  writeFileSync(fake, process.platform === 'win32' ? '@echo off\r\necho %1>>pnpm-calls.log\r\n' : '#!/bin/sh\nprintf "%s\\n" "$1" >>pnpm-calls.log\n')
  chmodSync(fake, 0o755)
  const env = { ...process.env, HOME: root, USERPROFILE: root, PATH: bin + delimiter + (process.env.PATH ?? '') } as NodeJS.ProcessEnv
  // Windows resolves environment keys case-insensitively. Keep the fake pnpm first even in inherited mixed-case environments.
  for (const key of Object.keys(env)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key]
  delete env.DSH_HOME
  if (useCustomHome) env.DSH_HOME = store
  if (process.platform === 'win32') delete env.HOME
  return {
    source, profile,
    read: () => JSON.parse(readFileSync(file, 'utf8')),
    run: (cmd: string) => execFileSync(process.execPath, [script, cmd], { cwd: root, env, encoding: 'utf8', windowsHide: true }),
  }
}

it('mounts a new package using its manifest name, keeping unrelated profile settings', () => {
  const other = { profile: { locale: 'zh-CN' }, services: { shell: true } }
  const f = fixture({ name: 'dsh-profile-web', dependencies: { third: '1.2.3' }, dsh: other }, true)
  f.run('mount')
  f.run('mount')
  expect(f.read()).toEqual({ name: 'dsh-profile-web', dependencies: { third: '1.2.3', [current]: 'link:' + f.source },
    dsh: { ...other, profile: { ...other.profile, bundles: [current] } } })
  expect(readFileSync(join(f.profile, 'pnpm-calls.log'), 'utf8').trim().split(/\r?\n/)).toEqual(['install','install'])
})

it('keeps a published legacy install and reports its actual node_modules entry', () => {
  const manifest = { dependencies: { [legacy]: '0.2.7' }, dsh: { profile: { bundles: ['third', legacy] } } }
  const f = fixture(manifest)
  mkdirSync(join(f.profile, 'node_modules', legacy), { recursive: true })
  expect(f.run('status')).toContain(legacy)
  expect(f.run('status')).toContain('已安装')
  expect(existsSync(join(f.profile, 'pnpm-calls.log'))).toBe(false)
  f.run('mount')
  expect(f.read()).toEqual(manifest)
  f.run('unmount')
  expect(f.read()).toEqual({ dependencies: {}, dsh: { profile: { bundles: ['third'] } } })
})

it('collapses both names to one canonical row and removes either name on unmount', () => {
  const deps = { [legacy]: '0.2.7', [current]: 'file:keep-this.tgz', third: '1' }
  const data = { dependencies: deps, dsh: { profile: { bundles: ['first',legacy,'middle',current,legacy,'last'], extra: 42 } } }
  const f = fixture(data, true)
  f.run('mount')
  expect(f.read()).toEqual({ dependencies: { [current]: 'file:keep-this.tgz', third: '1' },
    dsh: { profile: { bundles: ['first',current,'middle','last'], extra: 42 } } })
  const unmounted = fixture(data, true)
  unmounted.run('unmount')
  expect(unmounted.read()).toEqual({ dependencies: { third: '1' }, dsh: { profile: { bundles: ['first','middle','last'], extra: 42 } } })
})
