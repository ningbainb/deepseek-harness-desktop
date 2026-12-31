import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import electronPath from 'electron'
import { _electron as electron, expect } from 'playwright/test'
import { formatStartupActivity } from '../src/startup-activity.mjs'

const appDir = resolve(import.meta.dirname, '..')
const particlesOnly = process.argv.includes('--particles')
const framesOnly = process.argv.includes('--frames')
const temporary = await mkdtemp(resolve(tmpdir(), 'dsh-startup-voyage-'))
let electronApp

function send(channel, payload) {
  return electronApp.evaluate(({ BrowserWindow }, { channel, payload }) => {
    const shell = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('/startup.html'))
    shell.webContents.send(channel, payload)
  }, { channel, payload })
}

// Read the visual and accessible positions in the same frame. The meter can
// continue easing between milestones while the local runtime is held.
async function checkMeter(page, phase, min, max) {
  await expect.poll(() => page.locator('#startup-progress').evaluate((meter, [min, max]) => {
    const value = Number(meter.getAttribute('aria-valuenow'))
    const track = meter.getBoundingClientRect()
    const tip = meter.querySelector('.meter-tip').getBoundingClientRect()
    const fill = meter.querySelector('.meter-fill').getBoundingClientRect()
    return {
      phase: meter.dataset.phase,
      inRange: value >= min && value <= max,
      labelMatches: document.querySelector('#progress-value').textContent === String(value).padStart(2, '0') + '%',
      aligned: Math.abs(tip.left + tip.width / 2 - fill.right) <= 2,
      atValue: track.width > 0 && Math.abs((fill.right - track.left) / track.width * 100 - value) <= 2,
    }
  }, [min, max]), { timeout: 1_400, intervals: [40, 80, 120] }).toEqual({
    phase: String(phase), inRange: true, labelMatches: true, aligned: true, atValue: true,
  })
}

// The sky has much sparser, translucent highlights than the mascot.
function sampleFrame(canvas, layer = 'mascot') {
  const sample = document.createElement('canvas')
  const size = layer === 'sky' ? 160 : 32
  const minAlpha = layer === 'sky' ? 0 : 100
  sample.width = sample.height = size
  const ctx = sample.getContext('2d')
  ctx.drawImage(canvas, 0, 0, size, size)
  const pixels = ctx.getImageData(0, 0, size, size).data
  return pixels.some((byte, index) => index % 4 === 3 && byte > minAlpha) ? sample.toDataURL() : ''
}

function camera(page) {
  return page.locator('.atmosphere img.skyline').evaluate(image => {
    const transform = getComputedStyle(image).transform
    const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
    return { offset: matrix.m41, scale: matrix.m11 }
  })
}

async function checkSky(page, sky) {
  await expect(sky).toBeVisible()
  await page.locator('.atmosphere img.skyline').evaluate(image => image.decode())
  await expect.poll(() => sky.evaluate(sampleFrame, 'sky')).not.toBe('')
  const before = await sky.evaluate(sampleFrame, 'sky')
  await expect.poll(async () => {
    const frame = await sky.evaluate(sampleFrame, 'sky')
    return frame !== '' && frame !== before
  }).toBe(true)

  // Wait for the inertial camera to follow both directions. A looping
  // background drift alone should not satisfy these checks.
  const { x, y, width, height } = await sky.boundingBox()
  await page.mouse.move(x + width * .1, y + height * .35)
  await expect.poll(async () => (await camera(page)).offset).toBeGreaterThan(2)
  await page.mouse.move(x + width * .9, y + height * .35)
  await expect.poll(async () => (await camera(page)).offset).toBeLessThan(-2)
  return (await camera(page)).scale
}

async function clickSky(page) {
  const { x, y, width, height } = await page.locator('.launch-screen').boundingBox()
  await page.mouse.click(x + width * .78, y + height * .36)
}

async function checkRuntimeSignal(page, sky, timing, signal) {
  const activity = formatStartupActivity('stdout', `[runtime-startup] ${timing}=25ms`)
  await send('desktop:startup-activity', activity)
  // Wait for the corresponding IPC delivery even when the sky should stay
  // on its current scene, e.g. a late timing from an earlier startup step.
  await expect(page.locator('#status-ticker')).toContainText(activity.text)
  await expect(sky).toHaveAttribute('data-signal', signal)
}

async function checkStarCatch(page) {
  const stage = page.locator('.launch-screen')
  const sample = () => stage.evaluate(screen => {
    const meter = screen.querySelector('#startup-progress')
    const tip = meter.querySelector('.meter-tip')
    return {
      state: screen.dataset.catch,
      progress: Number(meter.getAttribute('aria-valuenow')),
      // Measure the whale relative to its moving anchor, not the window.
      offset: tip.querySelector('svg').getBoundingClientRect().left - tip.getBoundingClientRect().left,
    }
  })
  const start = await sample()
  const states = []
  let travel = 0
  let peak = start.progress
  await clickSky(page)
  await expect.poll(async () => {
    const { state, progress, offset } = await sample()
    if (state && state !== states.at(-1)) states.push(state)
    travel = Math.max(travel, offset - start.offset)
    peak = Math.max(peak, progress)
    return states
  }, { timeout: 1_800, intervals: [32] }).toEqual(['out', 'back', 'caught'])
  expect(travel).toBeGreaterThan(24)
  expect(peak).toBeLessThan(100)
  await expect.poll(() => stage.getAttribute('data-catch'), { timeout: 1_400 }).toBeNull()
}

async function checkNoScrollbars(page) {
  expect(await page.evaluate(() => {
    const root = document.documentElement
    return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight]
  })).toEqual([0, 0])
}

async function checkNoCrossing(page) {
  await expect.poll(() => page.locator('.launch-screen').getAttribute('data-crossing')).toBeNull()
  await expect(page.locator('#crossing')).toBeHidden()
}

async function checkWhaleCrossing(page, stage) {
  await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
  await checkMeter(page, 1, 46, 71)
  await checkNoCrossing(page)

  // Observe the short approach in the renderer, where an IPC round trip
  // cannot miss it. Both steps must follow the visible completion label.
  const trace = await stage.evaluateHandle(screen => {
    const steps = []
    const observer = new MutationObserver(() => {
      const state = screen.dataset.crossing
      if (!state || state === steps.at(-1)?.[0]) return
      steps.push([state, screen.querySelector('#progress-value').textContent])
      if (state === 'cover') observer.disconnect()
    })
    observer.observe(screen, { attributes: true, attributeFilter: ['data-crossing'] })
    return steps
  })
  await send('desktop:status', { state: 'ready', phase: 'ready' })
  await checkMeter(page, 2, 100, 100)
  await expect.poll(() => trace.jsonValue(), { intervals: [16, 32] }).toEqual([
    ['approach', '100%'], ['cover', '100%'],
  ])
  await trace.dispose()

  const canvas = page.locator('canvas#crossing')
  await expect(canvas).toBeVisible()
  await expect(canvas).toHaveCSS('pointer-events', 'none')
  await expect.poll(() => canvas.evaluate(layer => {
    const screen = document.querySelector('.launch-screen')
    const bounds = screen.getBoundingClientRect()
    const rect = layer.getBoundingClientRect()
    const full = rect.left <= bounds.left + 1 && rect.right >= bounds.right - 1 &&
      rect.top <= bounds.top + 1 && rect.bottom >= bounds.bottom - 1
    // Read exact source pixels without acquiring the production context.
    const w = layer.width - 1, h = layer.height - 1
    const points = [[0, 0], [w, 0], [0, h], [w, h], [w >> 1, h >> 1]]
    const sample = document.createElement('canvas')
    sample.width = points.length
    sample.height = 1
    const ctx = sample.getContext('2d')
    points.forEach(([x, y], i) => ctx.drawImage(layer, x, y, 1, 1, i, 0, 1, 1))
    const pixels = ctx.getImageData(0, 0, points.length, 1).data
    return {
      state: screen.dataset.crossing, full,
      opaque: points.every((_, i) => pixels[4 * i + 3] > 246),
      // The shared wake is lit from the upper left. A vertical fallback
      // gradient means the isolated preload never painted the handoff.
      lit: pixels[0] > pixels[4] + 15,
    }
  })).toEqual({ state: 'cover', full: true, opaque: true, lit: true })
}

try {
  electronApp = await electron.launch({
    executablePath: electronPath,
    args: [resolve(appDir, 'src/main.mjs')],
    cwd: appDir,
    env: {
      ...process.env,
      DSH_HOME: resolve(temporary, 'dsh-home'),
      DSH_AGENTS_HOME: resolve(temporary, 'agents-home'),
      DSH_DESKTOP_USER_DATA: resolve(temporary, 'user-data'),
      DSH_DESKTOP_DISABLE_UPDATES: '1',
      DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_DESKTOP_STARTUP_ANIMATION: particlesOnly ? '' : 'voyage',
      DSH_DESKTOP_HOLD_STARTUP: '1',
      DSH_DESKTOP_STARTUP_PREVIEW_STATE: '',
    },
  })
  const voyageRequests = []
  electronApp.context().on('request', request => {
    if (/\/(voyage\/|startup-voyage\.)/u.test(request.url())) voyageRequests.push(request.url())
  })
  const page = await electronApp.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForURL(/\/startup\.html\?directState=preparing/u)
  if (particlesOnly) {
    await verifyParticles(page)
    expect(voyageRequests).toEqual([])
    expect(errors).toEqual([])
  } else {
    await verifyVoyage(page, errors)
  }
} finally {
  await electronApp?.close()
  await rm(temporary, { recursive: true, force: true, maxRetries: 5 })
}

async function verifyParticles(page) {
  const whale = page.locator('#whale-canvas')
  const workerCount = () => page.workers().length
  const moving = async () => {
    await expect.poll(workerCount).toBe(1)
    await expect.poll(() => whale.evaluate(sampleFrame, 'sky')).not.toBe('')
    const before = await whale.evaluate(sampleFrame, 'sky')
    await expect.poll(async () => {
      const pixels = await whale.evaluate(sampleFrame, 'sky')
      return pixels !== '' && pixels !== before
    }).toBe(true)
  }

  await expect(whale).toBeAttached()
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await moving()
  expect(page.workers()[0].url()).toMatch(/\/whale-renderer\.mjs$/u)
  await expect(page.locator('[src*="voyage/"], #firmament, #tide, #dafeiyu')).toHaveCount(0)
  await expect(whale).toHaveCSS('pointer-events', 'none')
  await expect(page.locator('h1')).toHaveText('探索未至之境')
  await checkMeter(page, 0, 8, 33)
  await checkNoScrollbars(page)
  await clickSky(page)
  await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
  await checkMeter(page, 1, 46, 71)
  await expect(page.locator('#status-phase')).toBeVisible()
  const activity = formatStartupActivity('stdout', '[runtime-startup] boot=25ms')
  await send('desktop:startup-activity', activity)
  await checkMeter(page, 2, 72, 90)
  await expect(page.locator('#status-ticker')).toHaveText(activity.text)
  await expect(page.locator('#status-ticker')).toBeVisible()

  const shell = await electronApp.browserWindow(page)
  await shell.evaluate(win => win.setContentSize(800, 600))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await expect.poll(workerCount).toBe(0)
  await expect(page.locator('.whale-still')).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  await checkNoScrollbars(page)
  await send('desktop:direct-state', { directState: 'repairing' })
  await expect(page.locator('#startup-steps [aria-current]')).toHaveAttribute('data-startup-step', 'repair')
  await expect(page.locator('#startup-steps [aria-current]')).toBeInViewport()
  await send('desktop:direct-state', { directState: 'ready-builtins', directReason: 'missing-credentials' })
  await expect(page.locator('#startup-guidance')).toContainText('填写 Key')
  await expect(page.locator('#startup-guidance')).toBeInViewport({ ratio: 1 })
  await checkMeter(page, 2, 100, 100)
  // A long actionable hint and the tip at the end of the track must both fit.
  await send('desktop:direct-state', { directState: 'ready-builtins', directReason: 'plugin-archive-blocked' })
  await expect(page.locator('#startup-guidance')).toContainText('修复插件环境')
  await expect(page.locator('#startup-guidance')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.meter-tip')).toBeInViewport({ ratio: 1 })
  expect(await page.locator('.hero').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
  await moving()
  for (const [pause, resume] of [['hide', 'show'], ['minimize', 'restore']]) {
    await shell.evaluate((win, action) => win[action](), pause)
    await expect.poll(workerCount).toBe(0)
    await shell.evaluate((win, action) => win[action](), resume)
    await moving()
  }
  await send('desktop:direct-state', { directState: 'installation-repair-required' })
  await expect.poll(workerCount).toBe(0)
  await send('desktop:direct-state', { directState: 'retrying-full' })
  await moving()
  await send('desktop:status', { state: 'crashed' })
  await expect.poll(workerCount).toBe(0)
  await send('desktop:status', { state: 'starting' })
  await moving()
  await send('desktop:status', { state: 'ready' })
  await checkMeter(page, 2, 100, 100)
  await expect.poll(workerCount).toBe(0)

  // A refused worker must leave a readable, fully functional startup surface.
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() {
        window.workerAttempts = (window.workerAttempts ?? 0) + 1
        throw new Error('Worker unavailable')
      }
    }
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => window.workerAttempts)).toBe(1)
  await expect(page.locator('.whale-still')).toBeVisible()
  await send('desktop:status', { state: 'ready' })
  await checkMeter(page, 2, 100, 100)
  expect(await page.evaluate(() => window.workerAttempts)).toBe(1)
  console.log('Particle whale verified with live IPC, theme changes, native pause, repair, worker fallback and handoff.')
}

async function verifyVoyage(page, errors) {
  if (framesOnly) {
    // Electron can still expose software WebGL when launched with GPU flags.
    // Simulate the actual API result on a machine with no WebGL2 context.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'OffscreenCanvas', {value:undefined})
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (kind, ...options) {
        return kind === 'webgl2' ? null : original.call(this, kind, ...options)
      }
    })
  }
  await page.addInitScript(() => {
    window.voyageProbe = { sheets: [], whaleWidth: 0, skyFrames: 0 }
    const clear = CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.id === 'firmament') window.voyageProbe.skyFrames++
      return clear.apply(this, args)
    }
    const fetchSheet = window.fetch
    window.fetch = function (input, init) {
      if (String(input).endsWith('/whale-pass.webp')) window.voyageProbe.sheets.push('whale-pass.webp')
      return fetchSheet.call(this, input, init)
    }
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = function () {
      const name = this.src.split('/').at(-1)
      if (/^(sky-whale|whale-pass|idle|run|jump|finish)\.webp$/u.test(name)) window.voyageProbe.sheets.push(name)
      return decode.call(this)
    }
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...rect) {
      if (source.className === 'sky-whale') window.voyageProbe.whaleWidth = Math.max(window.voyageProbe.whaleWidth, rect.at(-2))
      return draw.call(this, source, ...rect)
    }
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await page.locator('body[data-state]').waitFor()
  const mascot = page.locator('#dafeiyu')
  await expect(mascot).toBeVisible()
  await expect.poll(() => mascot.evaluate(sampleFrame)).not.toBe('')
  await expect(mascot).toHaveAttribute('data-renderer', 'poster')
  expect(await page.evaluate(() => window.voyageProbe.sheets)).toEqual([])
  expect(page.workers()).toHaveLength(0)
  expect(await page.locator('.sky-whale').getAttribute('src')).toBeNull()

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await send('desktop:direct-state', { directState: 'starting-full' })
  await checkMeter(page, 0, 24, 33)
  await expect(mascot).toHaveAttribute('data-renderer', framesOnly ? 'frames' : /^(3d|frames)$/u)
  console.log('Mascot renderer', await mascot.getAttribute('data-renderer'))
  const sky = page.locator('.atmosphere #firmament')
  const startingScale = await checkSky(page, sky)
  await expect(sky).toHaveAttribute('data-signal', 'shell')
  const sea = page.locator('.atmosphere #tide')
  if (framesOnly) {
    await expect(sea).toBeHidden()
  } else if (await mascot.getAttribute('data-renderer') === '3d') {
    await expect(sea).toBeVisible()
    await expect(sea).toHaveCSS('opacity', '1')
    console.log('Accelerated ocean surface ready.')
  }
  await checkStarCatch(page)
  await checkMeter(page, 0, 24, 33)
  await checkNoScrollbars(page)
  const box = await mascot.boundingBox()
  await page.mouse.click(box.x + box.width * .55, box.y + box.height * .45)
  const stage = page.locator('.launch-screen')
  await expect(stage).toHaveAttribute('data-pat', 'true')
  await expect.poll(() => stage.getAttribute('data-pat')).toBeNull()
  await page.mouse.click(box.x + box.width * .9, box.y + box.height * .85)
  await expect(stage).toHaveAttribute('data-catch', 'out')
  expect(await page.locator('.water-ring').evaluate(ring => ring.getAnimations().length)).toBe(1)
  await expect(stage).toHaveAttribute('data-catch', 'caught')
  const first = await mascot.evaluate(sampleFrame)
  await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
  await checkMeter(page, 1, 46, 71)
  await expect(sky).toHaveAttribute('data-signal', 'runtime')
  await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(startingScale + .005)
  const runtimeScale = (await camera(page)).scale
  await expect.poll(async () => {
    const frame = await mascot.evaluate(sampleFrame)
    return frame !== '' && frame !== first
  }).toBe(true)

  await checkRuntimeSignal(page, sky, 'profile', 'workspace')
  await checkRuntimeSignal(page, sky, 'patches', 'plugins')
  await checkRuntimeSignal(page, sky, 'legacy-settings', 'plugins')
  const sheets = await page.evaluate(() => window.voyageProbe.sheets)
  expect(sheets).toContain('sky-whale.webp')
  expect(sheets).not.toContain('whale-pass.webp')
  if (await mascot.getAttribute('data-renderer') === '3d') expect(sheets).toEqual(['sky-whale.webp'])

  await page.setViewportSize({ width: 800, height: 600 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const activity = formatStartupActivity('stdout', '[runtime-startup] boot=25ms')
  await send('desktop:startup-activity', activity)
  await checkMeter(page, 2, 72, 88)
  await expect(page.locator('#status-ticker')).toContainText(activity.text)
  await expect(sky).toHaveAttribute('data-signal', 'workbench')
  await expect.poll(() => page.workers().length).toBe(0)
  expect(await page.evaluate(() => window.voyageProbe.sheets)).toEqual(sheets)
  for (const selector of ['#status-title', '#progress-value', '#startup-progress', '#status-ticker', '#dafeiyu']) {
    await expect(page.locator(selector)).toBeInViewport({ ratio: 0.99 })
  }
  await checkNoScrollbars(page)
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation =>
    animation.playState === 'running' && animation.effect.getTiming().iterations === Infinity,
  ).length)).toBe(0)
  const still = await mascot.evaluate(sampleFrame)
  expect(still).not.toBe('')
  const stillSky = await sky.evaluate(sampleFrame, 'sky')
  expect(stillSky).not.toBe('')
  const fixedCamera = await camera(page)
  await expect(sea).toBeHidden()
  await clickSky(page)
  expect(await page.locator('.launch-screen').getAttribute('data-catch')).toBeNull()
  await page.waitForTimeout(300)
  expect(await page.locator('.launch-screen').getAttribute('data-catch')).toBeNull()
  expect(await mascot.evaluate(sampleFrame)).toBe(still)
  expect((await sky.evaluate(sampleFrame, 'sky')) === stillSky, 'Reduced motion keeps the sky still').toBe(true)
  expect(await camera(page)).toEqual(fixedCamera)

  // Reduced motion allows a new still image on a real startup event.
  await checkRuntimeSignal(page, sky, 'transport', 'workbench')
  await checkRuntimeSignal(page, sky, 'sdk-startup', 'session')
  await expect.poll(async () => {
    const frame = await sky.evaluate(sampleFrame, 'sky')
    return frame !== '' && frame !== stillSky
  }).toBe(true)
  await checkRuntimeSignal(page, sky, 'profile', 'session')
  await checkRuntimeSignal(page, sky, 'hmr-settled', 'session')
  await checkMeter(page, 2, 88, 99)

  await send('desktop:direct-state', { directState: 'system-startup-failed' })
  await expect(page.locator('body')).toHaveAttribute('data-direct-state', 'system-startup-failed')
  await expect(sky).toHaveAttribute('data-signal', 'recovery')
  await checkMeter(page, 2, 72, 99)
  await checkNoCrossing(page)
  await send('desktop:status', { state: 'ready', phase: 'ready' })
  await checkMeter(page, 2, 100, 100)
  await expect(sky).toHaveAttribute('data-signal', 'ready')
  await checkNoCrossing(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(runtimeScale + .01)
  // Exercise recovery independently of the reduced-motion preference.
  await send('desktop:status', { state: 'crashed', phase: 'failed' })
  await expect(sky).toHaveAttribute('data-signal', 'recovery')
  await checkNoCrossing(page)
  await checkWhaleCrossing(page, stage)
  await expect.poll(() => page.workers().length).toBe(0)
  await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
  await checkMeter(page, 1, 46, 71)
  await checkNoCrossing(page)
  await page.evaluate(() => { window.voyageProbe.whaleWidth = 0 })
  await checkRuntimeSignal(page, sky, 'boot', 'workbench')
  await expect.poll(() => page.evaluate(() => window.voyageProbe.whaleWidth)).toBeGreaterThan(800 * .25)
  await checkNoCrossing(page)
  await send('desktop:status', { state: 'crashed', phase: 'failed' })
  await expect(sky).toHaveAttribute('data-signal', 'recovery')
  await expect.poll(() => page.workers().length).toBe(0)
  expect(await page.locator('.sky-whale').getAttribute('src')).toBeNull()
  // Native Windows hide/minimize can leave document.hidden false. Verify
  // actual canvas work and worker disposal, then a usable resumed scene.
  if (process.platform === 'win32' && !framesOnly) {
    await send('desktop:status', { state: 'starting', phase: 'runtime-ready' })
    await expect(sky).toHaveAttribute('data-signal', 'runtime')
    const shell = await electronApp.browserWindow(page)
    for (const [suspend, resume] of [['hide', 'show'], ['minimize', 'restore']]) {
      await shell.evaluate((win, action) => win[action](), suspend)
      await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-launch-paused'))).toBe(true)
      await expect.poll(() => page.workers().length).toBe(0)
      const previous = await page.evaluate(() => window.voyageProbe.skyFrames)
      await page.waitForTimeout(350)
      expect(await page.evaluate(() => window.voyageProbe.skyFrames)).toBe(previous)
      await shell.evaluate((win, action) => win[action](), resume)
      await expect.poll(() => page.evaluate(() => window.voyageProbe.skyFrames)).toBeGreaterThan(previous)
      await expect(mascot).toHaveAttribute('data-renderer', /^(3d|frames)$/u)
    }
    console.log('Native hide and minimize release the graphics worker and stop drawing until restored.')
  }
  console.log('Whale approach and opaque, click-through coverage verified after completion.')
  console.log('Motion, parallax, DSH startup signals, progress zoom and input checks passed at two window sizes.')
  expect(errors).toEqual([])
  console.log('Startup voyage verified: live IPC, mascot, star catch, milestones, compact layout, reduced motion, failure and readiness.')
}
