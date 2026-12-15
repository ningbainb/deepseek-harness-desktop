import { phaseIndexForProgress } from './startup-progress.mjs'
import { mountGuide } from './voyage/guide.mjs'
import { mountSky } from './voyage/sky.mjs'
import { createFrameClock } from './voyage/clock.mjs'
import { createGraphics, loadAtlas } from './voyage/graphics.mjs'

// Each sheet holds twenty 320 by 400 orthographic renders of the rigged
// Dafeiyu Studio v3 maid. The shoes meet the water at row 392. Only this
// small area, including the reflection, needs to be redrawn as she moves.
const COLS = 5
const FRAMES = 20
const HOP_MS = 610

function paint(ctx, sheet, frame, lift, seconds, moving, burst) {
  const sx = frame % COLS * 320
  const sy = Math.floor(frame / COLS) * 400
  ctx.clearRect(-340, -536, 680, 640)
  ctx.drawImage(sheet, sx, sy, 320, 400, -160, -392 - lift, 320, 400)
  // All strips come from the same read-only pose. Avoid snapshotting the
  // entire destination whenever a strip reads pixels it is about to paint.
  ctx.save()
  ctx.scale(1, -1)
  for (let i = 0; i < 8; i++) {
    const ripple = Math.sin(i * 5.4 + seconds * 5) * (1 + i * .56)
    ctx.globalAlpha = .32 * (1 - i / 8) ** 2
    ctx.drawImage(sheet, sx, sy + 368 - i * 24, 320, 24, -160 + ripple, -i * 12 - 12 - lift / 2, 320, 12)
  }
  ctx.restore()
  ctx.lineWidth = 1.5
  for (let i = 0; i < 2; i++) {
    const t = (seconds * (moving ? 1.38 : .63) + i / 2) % 1
    ctx.beginPath()
    ctx.ellipse(moving ? -t * 78 : 0, 1, 32 + t * 134, 4 + t * 15, 0, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(187,243,255,${.72 * (1 - t)})`
    ctx.stroke()
  }
  if (moving) {
    for (let i = 0; i < 22; i++) {
      const t = (seconds * 1.45 + i * .618) % 1
      const height = 13 + (i * 37) % 79
      const x = -23 - t * (125 + i % 7 * 28)
      const y = -4 * t * (1 - t) * height
      ctx.globalAlpha = (1 - t) * .94
      ctx.fillStyle = i % 3 ? '#d2faff' : '#ffe195'
      ctx.beginPath()
      ctx.arc(x, y, 1.9 + i % 4, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  if (burst >= 0 && burst < 1) {
    const r = 1 - (1 - burst) ** 3
    for (let i = 0; i < 19; i++) {
      const a = i * 2.4
      const x = Math.cos(a) * (130 + i % 6 * 22) * r
      const y = -92 - (Math.sin(a) * 182 + 153) * r + 60 * burst * burst
      const s = (6 + i % 5 * 3) * (1 - burst)
      ctx.globalAlpha = Math.min(1, (1 - burst) * 2)
      ctx.fillStyle = i % 3 ? '#ffebae' : '#d7fcff'
      ctx.beginPath()
      ctx.moveTo(x, y - s * 1.6)
      ctx.lineTo(x + s * .25, y - s * .25)
      ctx.lineTo(x + s, y)
      ctx.lineTo(x + s * .25, y + s * .25)
      ctx.lineTo(x, y + s * 1.6)
      ctx.lineTo(x - s * .25, y + s * .25)
      ctx.lineTo(x - s, y)
      ctx.lineTo(x - s * .25, y - s * .25)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
}

export function launchHidden() {
  return document.hidden || document.documentElement.hasAttribute('data-launch-paused')
}

export function mountVoyage(meter, output) {
  const fill = meter.querySelector('.meter-fill')
  const tip = meter.querySelector('.meter-tip')
  const stage = meter.closest('.launch-screen')
  const canvas = meter.querySelector('canvas')
  const poster = meter.querySelector('.poster')
  const ctx = canvas.getContext('2d')
  ctx?.translate(340, 536)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const sheets = new Map()
  const lifetime = new AbortController()
  let motion, rig, fallback = false
  let stopped = false
  let failed = false
  let target = 8
  let position = 8
  let origin = 8
  let start = 0
  let duration = 0
  let hopAt = -Infinity
  let runUntil = -Infinity
  let arrivedAt = -Infinity
  let burstAt = -Infinity
  let lastPaint = -Infinity
  const sample = createFrameClock()
  let frameId, restTimer, resting = false
  let run = 0, stride = 0
  const interactive = () => !failed && !reduced.matches && target < 100 && !launchHidden()
  const guide = mountGuide(meter, interactive, wake, lifetime.signal)
  const sky = mountSky(meter, interactive, wake, lifetime.signal)

  function display(value) {
    // Transform the bar and its tip together without invalidating layout.
    fill.style.transform = `scaleX(${value/100})`
    tip.style.transform = `translate3d(${value}cqw,0,0)`
    const phase = String(phaseIndexForProgress(value))
    if (meter.dataset.phase !== phase) meter.dataset.phase = phase
    const percent = value < 100 ? Math.min(99, Math.round(value)) : 100
    if (meter.getAttribute('aria-valuenow') === String(percent)) return
    meter.setAttribute('aria-valuenow', String(percent))
    meter.setAttribute('aria-valuetext', `启动进度 ${percent}%`)
    output.value = String(percent).padStart(2, '0') + '%'
  }

  function load(name) {
    if (!motion || sheets.has(name)) return
    // Idle and running are reused. The jump and finish clips share one slot.
    const replace = name === 'finish' ? 'jump' : name === 'jump' ? 'finish' : undefined
    if (replace && sheets.has(replace)) {
      sheets.get(replace).close()
      sheets.delete(replace)
    }
    sheets.set(name, loadAtlas(new URL(`./voyage/${name}.webp`, import.meta.url).href, motion.signal))
  }

  function startMotion() {
    motion = new AbortController()
    const { signal } = motion
    const graphics = createGraphics(signal)
    sky.start(graphics, signal)
    if (!ctx) return
    graphics.character()
      .then(render => { if (!signal.aborted) rig = render })
      .catch(() => {
        if (signal.aborted) return
        fallback = true
        load('idle')
      })
  }

  function releaseMotion(covered = false) {
    if (!motion && !stage.dataset.crossing) return
    motion?.abort()
    motion = rig = undefined
    fallback = false
    sheets.clear()
    sky.release(covered)
  }

  function pause() {
    clearTimeout(restTimer)
    restTimer = undefined
    cancelAnimationFrame(frameId)
    frameId = undefined
  }

  function tick(now) {
    frameId = undefined
    if (launchHidden() || stopped) return
    const still = reduced.matches || failed
    if (!still && !motion) startMotion()
    const cadence = sample(now, resting && !still)
    if (!still && !cadence) {
      frameId = requestAnimationFrame(tick)
      return
    }
    const canCross = !still && target >= 72 && sky.prepare(motion.signal)
    const before = position
    if (position !== target) {
      const t = still || !duration ? 1 : Math.min(1, Math.max(0, (now - start) / duration))
      position = t === 1 ? target : origin + (target - origin) * t * (2 - t)
      display(position)
    }
    if (!still && target < 100) {
      for (const star of [34, 72]) {
        if (target >= star && before < star && position >= star - 5 && now - hopAt >= HOP_MS) {
          hopAt = now
          burstAt = now + 110
        }
      }
    }
    const jumping = now - hopAt < HOP_MS
    const finishing = target === 100
    const moving = now < runUntil && !finishing
    const jump = jumping ? Math.max(0, (now-hopAt)/HOP_MS) : 0
    const u = Math.max(0, Math.min(1, (jump-.16)/.6))
    const lift = still || finishing ? 0 : 4*u*(1-u)*96
    const guidePose = interactive() ? guide.update(now, position, lift/400) : {}
    const { active, lookX = 0, lookY = 0, reach = 0, joy = 0, pat = 0, caught } = guidePose
    if (caught) burstAt = now
    const busy = active || moving || jumping || now - burstAt < 730 || now - arrivedAt < 850
    resting = !busy && !finishing && !still
    sky.update(still ? now : sample.time, position, still, caught, cadence === 2, start+duration)
    const obscured = sky.obscured
    if (ctx && !obscured && (still || cadence === 2 || busy)) {
      const dt = Math.min(.12,(now-lastPaint)/1000)
      lastPaint = now
      run += (Number(moving)-run)*(1-Math.exp(-dt*12))
      stride = (stride + dt*(1.25+.38*run)) % 1
      let clip = 'idle'
      let phase = now / 2350 % 1
      const arrival = Math.max(0,Math.min(.999,(now-arrivedAt)/520))
      if (still) {
        phase = 0
      } else if (finishing || reach > .1 || joy > .1) {
        clip = 'finish'
        phase = finishing ? arrival : .3*reach+.5*joy
      } else if (jumping) {
        clip = 'jump'
        phase = jump
      } else if (moving) {
        clip = 'run'
        phase = stride
      }
      let sheet
      if (rig && !still) {
        const air = Math.min(1,jump*5,(1-jump)*5)
        const wave = finishing ? Math.min(1,arrival*4) : reach
        const wink = finishing ? Math.max(0,1-Math.abs(arrival-.51)*4) : 0
        const smile = Math.max(joy, air, finishing ? Math.min(1,Math.max(0,(arrival-.7)*5)) : 0)
        const blink = Math.max(0,1-Math.abs(now%3190-2010)/96)*(1-smile)*(1-wink)
        const time = now/1000
        sheet = rig({
          time, run, stride, jump, air, wave, wavePhase: finishing ? arrival*.74 : .29,
          heading: (.22+.61*run)*(1-air)*(1-wave) + .23*lookX,
          yaw: .41*lookX-.25*run-.08*wave,
          pitch: .285*lookY-.085*run-.07*joy+.23*Math.abs(pat),
          tilt: -.085*lookX+.05*Math.sin(time*2.1)+.1*joy+.24*pat,
          face: [blink, smile, wink, .35*run*(1-smile)],
        })
        if (sheet === null) {
          rig = null
          fallback = true
          load('idle')
        }
      }
      const live = !!sheet
      if (fallback && !still) load(clip)
      const atlas = !still && !live && (sheets.get(clip)?.source || sheets.get('idle')?.source)
      sheet ||= atlas || (poster.naturalWidth ? poster : null)
      if (sheet) {
        paint(ctx, sheet, atlas ? Math.floor(phase * FRAMES) : 0, lift, still ? 0 : now / 1000,
          moving && !still, still ? -1 : (now - burstAt) / 730)
        const renderer = live ? '3d' : atlas ? 'frames' : 'poster'
        if (canvas.dataset.renderer !== renderer) canvas.dataset.renderer = renderer
        if (!poster.hidden) poster.hidden = true
      }
    }
    if (stage.dataset.crossing === 'cover') return releaseMotion(true)
    // A missing or undecodable close-up must not keep the rig running after
    // the finish pose, even when a preview holds the startup document open.
    if (!still && finishing && !canCross && now-arrivedAt >= 850) return releaseMotion()
    if (still || (!ctx && position === target)) return
    if (resting) {
      // Sleep through most of the gap rather than polling on every refresh.
      // A timer never paints. The display clock still owns presentation.
      const delay = Math.max(0, sample.time + 44 - performance.now())
      restTimer = setTimeout(() => {
        restTimer = undefined
        frameId ??= requestAnimationFrame(tick)
      }, delay)
    } else frameId = requestAnimationFrame(tick)
  }

  function wake() {
    resting = false
    clearTimeout(restTimer)
    restTimer = undefined
    if (!interactive()) guide.reset()
    if (launchHidden() || stopped || reduced.matches || failed) releaseMotion()
    if (launchHidden() || stopped) return pause()
    if (stage.dataset.crossing === 'cover') {
      if (target === 100) return
      releaseMotion()
    }
    frameId ??= requestAnimationFrame(tick)
  }

  document.addEventListener('visibilitychange', wake)
  document.addEventListener('dsh-launch-visibility', wake, { signal:lifetime.signal })
  reduced.addEventListener('change', wake)
  poster.addEventListener('load', wake, { signal:lifetime.signal })
  wake()

  return {
    notify(event) {
      if (sky.notify(event)) wake()
    },
    set(value, blocked) {
      if (target === value && failed === blocked) return
      const now = performance.now()
      failed = blocked
      if (value === 100 && target !== 100) {
        arrivedAt = now
        burstAt = now + 50
        // The workbench can commit before another refresh. Only a real
        // completion signal may expose the final number.
        position = 100
        display(position)
      }
      if (value < target || failed) hopAt = arrivedAt = burstAt = runUntil = -Infinity
      // Short timer ticks only drift the waterline. Larger strides keep the
      // run cycle continuous across successive IPC messages.
      if (value - target >= 1 && !failed) runUntil = now + Math.min(1160, 510 + (value - position) * 24)
      const drift = value > target && value - target < 1 && value !== 100 && failed === false && motion
      target = value
      origin = position
      start = now
      // Navigation is independent. Complete the visible meter promptly.
      duration = value <= position ? 0 : Math.min(970, 220 + (value - position) * 23)
      // A fractional estimate must not wake a sleeping frame. Real changes
      // (including a failure or completion) are delivered immediately.
      if (!drift || !resting || restTimer === undefined) wake()
    },
    dispose() {
      stopped = true
      pause()
      guide.reset()
      releaseMotion()
      document.removeEventListener('visibilitychange', wake)
      reduced.removeEventListener('change', wake)
      lifetime.abort()
    },
  }
}
