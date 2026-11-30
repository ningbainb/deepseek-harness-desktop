#!/usr/bin/env node
'use strict'

/**
 * dsh-task-board — one-command mount/unmount for the task-board GUI plugin.
 *
 * The plugin ships in the official profile-bundle shape: the repo's
 * package.json declares `dsh.bundle.patch` (this repo's cordis.patch.yml)
 * and `dsh.client`; mounting registers it in the web profile manifest
 * (~/.dsh/profiles/web/package.json, dependencies + dsh.profile.bundles)
 * and runs pnpm install in the profile directory. Restarting the dsh web
 * GUI makes the bundle layer load; a page refresh then shows the sidebar
 * entry.
 *
 * mount   : add the profile-manifest dependency + bundle row, pnpm install.
 * unmount : remove both rows, pnpm install — the GUI fully reverts; task
 *           data stays in the browser (localStorage).
 * status  : report the current mount state.
 *
 * Only the profile manifest rows owned by this plugin are touched; other
 * profile rows (skins, git-graph, pet, …) are left alone.
 */

import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const dshHome = process.env.DSH_HOME || path.join(process.env.HOME || homedir(), '.dsh')
const PROFILE_DIR = path.join(dshHome, 'profiles', 'web')
const PROFILE_MANIFEST = path.join(PROFILE_DIR, 'package.json')
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const currentName = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).name
const packageNames = [...new Set([currentName, '@linxin666/dsh-client-ui-task-board'])]

function readManifest() {
  return JSON.parse(fs.readFileSync(PROFILE_MANIFEST, 'utf8'))
}

function writeManifest(manifest) {
  fs.writeFileSync(PROFILE_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
}

function checkBuilt() {
  const client = path.join(REPO, 'lib', 'client.js')
  if (!fs.existsSync(client)) {
    console.warn(`[!] ${client} 不存在——请先在仓库里运行 npm run build（构建出 lib/client.js）再挂载。`)
    return false
  }
  return true
}

function ensureProfile() {
  if (!fs.existsSync(PROFILE_MANIFEST)) {
    throw new Error(`web profile manifest 不存在：${PROFILE_MANIFEST}（先运行 dsh web 或 dsh plugin --profile web 初始化）`)
  }
}

function installProfile() {
  execSync('pnpm install', { cwd: PROFILE_DIR, stdio: 'inherit' })
}

function mount() {
  checkBuilt()
  ensureProfile()

  const manifest = readManifest()
  const deps = manifest.dependencies ??= {}
  const profile = (manifest.dsh ??= {}).profile ??= {}
  const bundles = profile.bundles ??= []
  // Keep an installed registry or file dependency at its original locator.
  const name = packageNames.find(id => Object.hasOwn(deps, id))
    ?? packageNames.find(id => bundles.includes(id)) ?? currentName
  if (!Object.hasOwn(deps, name)) deps[name] = `link:${REPO}`
  for (const id of packageNames) if (id !== name) delete deps[id]
  const first = bundles.findIndex(id => packageNames.includes(id))
  if (first === -1) bundles.push(name)
  else {
    // Keep the original mount position even when a partially migrated profile has both names.
    bundles[first] = name
    profile.bundles = bundles.filter((id, index) => index === first || !packageNames.includes(id))
  }
  console.log(`[ok] ${name} (${deps[name]})`)
  writeManifest(manifest)
  installProfile()

  console.log('\n完成。重启 dsh web GUI（profile 层变更需要重启加载），刷新页面即可看到侧边栏「任务看板」入口。')
}

function unmount() {
  ensureProfile()
  const manifest = readManifest()
  const deps = manifest.dependencies ?? {}
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const changed = packageNames.some(id => Object.hasOwn(deps, id) || bundles.includes(id))
  if (changed) {
    for (const id of packageNames) delete deps[id]
    if (manifest.dsh?.profile?.bundles) manifest.dsh.profile.bundles = bundles.filter(id => !packageNames.includes(id))
    writeManifest(manifest)
    installProfile()
  }

  console.log('\n完成。重启 dsh web GUI 后恢复原状；任务数据保留在浏览器 localStorage（如需清除：浏览器控制台执行 localStorage.removeItem("dsh.taskBoard.v1")）。')
}

function status() {
  ensureProfile()
  const manifest = readManifest()
  const deps = manifest.dependencies ?? {}
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const installedPath = id => path.join(PROFILE_DIR, 'node_modules', id)
  const present = packageNames.filter(id => Object.hasOwn(deps, id) || bundles.includes(id) || fs.existsSync(installedPath(id)))
  console.log(`仓库       : ${REPO}`)
  for (const id of present.length ? present : [currentName]) {
    console.log(`插件 id    : ${id}`)
    console.log(`dependencies: ${Object.hasOwn(deps, id) ? `已声明 (${deps[id]})` : '未声明'}`)
    console.log(`bundles     : ${bundles.includes(id) ? '已列入 dsh.profile.bundles' : '未列入'}`)
    console.log(`node_modules: ${fs.existsSync(installedPath(id)) ? '已安装' : '未安装'} (${installedPath(id)})`)
  }
  console.log(`lib/client.js: ${fs.existsSync(path.join(REPO, 'lib', 'client.js')) ? '已构建' : '未构建'}`)
}

const command = process.argv[2]
if (command === 'mount') mount()
else if (command === 'unmount') unmount()
else if (command === 'status') status()
else {
  console.error('用法: node scripts/dsh-task-board.js <mount|unmount|status>')
  process.exit(1)
}
