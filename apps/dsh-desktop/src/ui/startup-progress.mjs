const STATE_RANGES = Object.freeze({
  stopped: Object.freeze({ floor: 8, ceiling: 8 }),
  starting: Object.freeze({ floor: 18, ceiling: 88 }),
  ready: Object.freeze({ floor: 100, ceiling: 100 }),
  stopping: Object.freeze({ floor: 76, ceiling: 76 }),
  restarting: Object.freeze({ floor: 32, ceiling: 90 }),
  crashed: Object.freeze({ floor: 58, ceiling: 100 }),
})

const DIRECT_PROGRESS = new Map([
  ['preparing', 8],
  ['starting-full', 24],
  ['retrying-full', 39],
  ['repairing', 56],
  ['verifying', 78],
  ['ready-builtins', 100],
  ['ready-full', 100],
  ['installation-repair-required', 18],
  ['system-startup-failed', 58],
])

// These are visual anchors, not completion signals. One starting status can
// span the entire runtime launch, so use its subsequent timing events too.
const PHASE_PROGRESS = new Map([
  ['runtime-resolve', 34],
  ['runtime-spawn', 40],
  ['runtime-ready', 46],
])
const ACTIVITY_PROGRESS = new Map([
  ['entry', 50],
  ['environment', 54],
  ['profile', 58],
  ['patches', 62],
  ['legacy-settings', 66],
  ['boot', 72],
  ['transport', 76],
  ['settings-commit', 80],
  ['sdk-startup', 84],
  ['hmr-settled', 88],
])

export function clampProgress(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0
  return Math.max(0, Math.min(100, numeric))
}

// A new launch after ready starts fresh. Within a launch, retries, status
// snapshots and out-of-order milestones must never move the mascot backwards.
function progressAt(current, floor) {
  const value = clampProgress(current)
  return Math.round(value) === 100 ? floor : Math.max(floor, value)
}

export function progressForDirectState(state, current = 0) {
  return progressAt(current, DIRECT_PROGRESS.get(state) ?? STATE_RANGES.stopped.floor)
}

export function runtimeActivityPhase(activity) {
  return activity?.category === 'runtime' && typeof activity.raw === 'string'
    ? /^\[runtime-startup\] ([a-z-]+)=\d+ms$/u.exec(activity.raw)?.[1]
    : undefined
}

export function progressForActivity(activity, current) {
  const phase = runtimeActivityPhase(activity)
  return Math.max(clampProgress(current), ACTIVITY_PROGRESS.get(phase) ?? 0)
}

export function initialProgressForState(state, current = 0, phase) {
  const range = Object.hasOwn(STATE_RANGES, state) ? STATE_RANGES[state] : STATE_RANGES.crashed
  const anchor = state === 'starting' || state === 'restarting' ? PHASE_PROGRESS.get(phase) : undefined
  return progressAt(current, Math.max(range.floor, anchor ?? 0))
}

export function advanceStartupProgress(state, current) {
  const range = STATE_RANGES[state]
  if (!range) return initialProgressForState('crashed', current)
  const value = initialProgressForState(state, current)
  if (state !== 'starting' && state !== 'restarting') return value
  if (value >= range.ceiling) return value
  const step = Math.max(0.08, (range.ceiling - value) * 0.012)
  return Math.min(range.ceiling, value + step)
}

export function phaseIndexForProgress(progress) {
  const value = clampProgress(progress)
  if (value < 34) return 0
  if (value < 72) return 1
  return 2
}

export function launchHidden() {
  return document.hidden || document.documentElement.hasAttribute('data-launch-paused')
}

export function createStartupMeter(meter, output) {
  const fill = meter.querySelector('.meter-fill')
  const tip = meter.querySelector('.meter-tip')

  return function display(value) {
    // Transform the bar and its tip together without invalidating layout.
    fill.style.transform = `scaleX(${value / 100})`
    tip.style.transform = `translate3d(${value}cqw,0,0)`
    const phase = String(phaseIndexForProgress(value))
    if (meter.dataset.phase !== phase) meter.dataset.phase = phase
    const percent = value < 100 ? Math.min(99, Math.round(value)) : 100
    if (meter.getAttribute('aria-valuenow') === String(percent) && meter.hasAttribute('aria-valuetext')) return
    meter.setAttribute('aria-valuenow', String(percent))
    meter.setAttribute('aria-valuetext', `启动进度 ${percent}%`)
    output.value = String(percent).padStart(2, '0') + '%'
  }
}

/** Prevent an earlier IPC snapshot from overwriting a newer live status event. */
export function createStartupStatusGate(renderStatus) {
  if (typeof renderStatus !== 'function') throw new TypeError('startup status renderer must be a function')
  let receivedLiveStatus = false
  return Object.freeze({
    initial(status) {
      if (receivedLiveStatus) return false
      renderStatus(status)
      return true
    },
    live(status) {
      receivedLiveStatus = true
      renderStatus(status)
    },
  })
}
