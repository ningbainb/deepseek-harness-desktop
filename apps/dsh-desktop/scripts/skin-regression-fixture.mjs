import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { BUILTIN_SKIN_IDS } from '../src/profile-bundle-catalog.mjs'

const SKIN_ASSET_PATHS = [
  'apps/dsh-desktop/build/skin-center-v2-assets',
  'apps/dsh-desktop/build/skin-center-v2-assets.sha256.json',
  'packages/skins',
  'packages/dsh-skins',
  ':(glob)packages/*skin*/**',
]

const SKIN_SUITES = new Set([
  'scripts/verify-privacy-surface.mjs',
  'scripts/verify-skin-caption.mjs',
  'scripts/verify-sidebar-footer.mjs',
  'scripts/verify-skin-center.mjs',
])

export function skinRegressionBaseRef(env) {
  if (env.DSH_DESKTOP_E2E_SKIN_BASE) return env.DSH_DESKTOP_E2E_SKIN_BASE
  if (env.GITHUB_EVENT_PATH) {
    try {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
      const sha = event.pull_request?.base?.sha ?? event.before
      if (typeof sha === 'string' && /^[a-f0-9]{40}$/u.test(sha) && !/^0+$/u.test(sha)) return sha
    } catch { /* The branch reference remains available for a local checkout. */ }
  }
  return env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : undefined
}

export function skinAssetsChangedInWorktree(cwd, baseRef) {
  try {
    const git = args => execFileSync('git', args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (git(['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--', ...SKIN_ASSET_PATHS]).length) return true
    if (!baseRef) return false
    const baseCommit = git(['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`]).toString().trim()
    return git(['diff', '--name-only', '-z', `${baseCommit}...HEAD`, '--', ...SKIN_ASSET_PATHS]).length > 0
  } catch {
    // An unverified checkout falls back to complete coverage.
    return true
  }
}

export function selectSkinRegression(args, { worktree, baseRef, release = false } = {}) {
  const daily = !release && !args.includes('--release') && !args.includes('--full') && !args.includes('--skin-assets-changed')
    && !(worktree && skinAssetsChangedInWorktree(worktree, baseRef))
  return {
    mode: daily ? 'daily' : 'full',
    skins: daily ? [null, 'blue-fantasy', 'xp', 'miku'] : [null, ...BUILTIN_SKIN_IDS],
    scales: daily ? [1, 1.5] : [1, 1.25, 1.5, 1.25, 1],
    saveSnapshots: args.includes('--save-snapshots'),
  }
}

export function skinRegressionSuiteArgs(script, regression) {
  const snapshotArgs = regression.saveSnapshots ? ['--save-snapshots'] : []
  if (script === 'scripts/verify-account-skin-chrome.mjs') return snapshotArgs
  if (!SKIN_SUITES.has(script)) return []
  return [regression.mode === 'daily' ? '--daily-skins' : '--full', ...snapshotArgs]
}

export function assertRegressionSkinCatalog(page) {
  return page.evaluate(async ids => {
    const runtime = window.__skinRuntime
    await runtime.refreshCatalog()
    for (const id of ids) if (!runtime.find(id)) throw new Error(`Missing preserved skin: ${id}`)
  }, BUILTIN_SKIN_IDS)
}

export async function switchToRegressionSkin(page, id) {
  await page.evaluate(async target => {
    const runtime = window.__skinRuntime
    if (target !== null && !runtime.find(target)) await runtime.refreshCatalog()
    const entry = target === null ? null : runtime.find(target)
    if (target !== null && !entry) throw new Error(`missing preserved skin ${target}: ${JSON.stringify({ catalog: runtime.catalog()?.map(item => item.manifest.id), diagnostics: runtime.diagnostics(), replaced: window.__skinRuntime !== runtime })}`)
    if (await runtime.controller.switchTo(target, entry) !== target) throw new Error(`skin ${target} did not activate: ${JSON.stringify(runtime.controller.getState())}`)
  }, id)
  await page.waitForFunction(target => document.documentElement.getAttribute('data-dsh-skin') === target, id)
}

export function waitForSkinFrame(page) {
  return page.evaluate(() => new Promise(resolve => {
    const sample = () => resolve(document.getAnimations().some(animation =>
      animation instanceof CSSTransition && (animation.pending || animation.playState === 'running')))
    // Hidden or occluded Electron windows may throttle animation frames.
    const timeout = setTimeout(() => { cancelAnimationFrame(frame); sample() }, 125)
    const frame = requestAnimationFrame(() => { clearTimeout(timeout); sample() })
  }))
}

export async function waitForStableSkinGeometry(page, inspect, { samples = 2, timeoutMs = 15_000 } = {}) {
  let geometry, previous, consecutive = 0
  const deadline = Date.now() + timeoutMs
  do {
    const transitioning = await waitForSkinFrame(page)
    geometry = await page.evaluate(inspect)
    const key = JSON.stringify(geometry)
    if (transitioning) consecutive = 0
    else consecutive = key === previous && consecutive > 0 ? consecutive + 1 : 1
    previous = key
  } while (consecutive < samples && Date.now() < deadline)
  return { stable: consecutive >= samples, geometry }
}
