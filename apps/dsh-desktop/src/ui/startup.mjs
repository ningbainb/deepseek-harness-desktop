import {
  advanceStartupProgress,
  clampProgress,
  createStartupMeter,
  createStartupStatusGate,
  initialProgressForState,
  launchHidden,
  progressForActivity,
  progressForDirectState,
} from './startup-progress.mjs'
import { directStartupPresentation } from '../repair-state.mjs'
import { STARTUP_PHASE_LABELS, isStartupPhase } from '../startup-phase.mjs'
import { mountParticleWhale, OFFICIAL_WHALE_PATH } from './whale-particles.mjs'

const title = document.querySelector('#status-title')
const detail = document.querySelector('#status-detail')
const version = document.querySelector('#version')
const meter = document.querySelector('#startup-progress')
const progressValue = document.querySelector('#progress-value')
document.querySelector('#whale').setAttribute('d', OFFICIAL_WHALE_PATH)
const params = new URLSearchParams(window.location.search)
const theme = params.get('theme')
if (theme === 'light' || theme === 'dark') document.documentElement.dataset.dshDesktopTheme = theme

function mountParticles() {
  const display = createStartupMeter(meter, progressValue)
  const canvas = document.querySelector('#whale-canvas')
  let stop
  function dispose() {
    stop?.()
    stop = undefined
  }
  return {
    set(value, blocked) {
      display(value)
      if (blocked || value === 100) dispose()
      else stop ??= mountParticleWhale(canvas)
    },
    dispose,
  }
}

let scene
if (params.get('animation') === 'voyage') {
  document.querySelector('link[rel="stylesheet"]').href = './voyage/voyage.css'
  const { mountVoyage } = await import('./startup-voyage.mjs')
  scene = mountVoyage(meter, progressValue)
} else {
  scene = mountParticles()
}

const startupStepsContainer = document.querySelector('#startup-steps')
const startupSteps = [...document.querySelectorAll('[data-startup-step]')]
const startupGuidance = document.querySelector('#startup-guidance')
const ticker = document.querySelector('#status-ticker')
const phaseLine = document.querySelector('#status-phase')

const STARTUP_STALL_NOTICE_MS = 30_000

const copy = {
  stopped: ['正在准备本地环境', '正在读取本地配置'],
  starting: ['正在启动工作台', '正在加载插件和技能'],
  ready: ['正在打开工作台', ''],
  stopping: ['正在安全停止服务', '正在结束本地任务'],
  restarting: ['正在重新连接', '正在恢复本地运行时'],
  crashed: ['正在自动处理启动问题', '应用会自动重试并保留原有数据'],
}

let currentState = 'stopped'
let progress = 0
let latestStatus = { state: 'stopped' }
let startupStalled = false
let startupStallTimer
// The startup phase is the truth; the percentage is decoration. These track
// which phase the user is waiting on and for how long, so a slow launch can
// say where it is instead of showing a frozen number.
let currentPhase
let phaseStartedAtMs = 0
let elapsedTimer
let progressTimer

function stopElapsedTicker() {
  if (elapsedTimer !== undefined) {
    window.clearInterval(elapsedTimer)
    elapsedTimer = undefined
  }
}

function hidePhase() {
  stopElapsedTicker()
  currentPhase = undefined
  if (!phaseLine) return
  phaseLine.hidden = true
  phaseLine.textContent = ''
}

/**
 * Render the real startup phase.
 *
 * A frozen percentage cannot distinguish "the runtime never spawned" from
 * "the runtime is up but slow to answer". The phase can, so once startup has
 * stalled the phase line also reports how long this particular phase has been
 * open - that is the number a support thread actually needs.
 */
function renderPhase(status, stalled) {
  if (!phaseLine) return
  const phase = status?.phase
  if (!isStartupPhase(phase) || !startingState(currentState)) {
    hidePhase()
    return
  }
  if (phase !== currentPhase) {
    currentPhase = phase
    phaseStartedAtMs = Date.now()
  }
  const label = STARTUP_PHASE_LABELS[phase]
  phaseLine.hidden = false

  if (!stalled) {
    stopElapsedTicker()
    phaseLine.textContent = label
    return
  }

  const update = () => {
    const seconds = Math.max(0, Math.round((Date.now() - phaseStartedAtMs) / 1000))
    phaseLine.textContent = `${label}，已等待 ${seconds} 秒`
  }
  update()
  stopElapsedTicker()
  if (!launchHidden()) elapsedTimer = window.setInterval(update, 1_000)
}

function renderProgress(value) {
  progress = clampProgress(value)
  const blocked = currentState === 'crashed' || document.body.dataset.directState === 'installation-repair-required'
  scene.set(progress, blocked)
}

function hideDirectProcess() {
  if (startupStepsContainer) startupStepsContainer.hidden = true
  for (const step of startupSteps) {
    step.removeAttribute('aria-current')
    delete step.dataset.status
  }
  if (startupGuidance) {
    startupGuidance.hidden = true
    startupGuidance.textContent = ''
  }
  document.body.removeAttribute('data-direct-state')
}

function renderDirectProcess(state, { guidance = '', skipRepair = false }) {
  if (!startupStepsContainer) return
  startupStepsContainer.hidden = state === 'preparing' || state === 'system-startup-failed'
  const currentStep = {
    'starting-full': 0,
    'retrying-full': 1,
    repairing: 2,
    verifying: 3,
    'installation-repair-required': 0,
  }[state] ?? -1
  const completedThrough = {
    'retrying-full': 0,
    repairing: 1,
    verifying: 2,
    'ready-full': 3,
    'ready-builtins': 4,
  }[state] ?? -1
  startupSteps.forEach((step, index) => {
    let status = index <= completedThrough ? 'done' : 'pending'
    if (index === currentStep) status = 'current'
    if (skipRepair && (index === 2 || index === 3)) status = 'skipped'
    if (state === 'ready-full' && index === 4) status = 'skipped'
    step.dataset.status = status
    if (status === 'current') step.setAttribute('aria-current', 'step')
    else step.removeAttribute('aria-current')
  })
  if (startupGuidance) {
    startupGuidance.hidden = state !== 'ready-builtins'
    startupGuidance.textContent = guidance
  }
  document.body.dataset.directState = state
}
function startingState(state) {
  return state === 'starting' || state === 'restarting' || state === 'ready'
}

function updateStartupStall(state, stateChanged) {
  if (!startingState(state)) {
    startupStalled = false
    if (startupStallTimer !== undefined) {
      window.clearTimeout(startupStallTimer)
      startupStallTimer = undefined
    }
    return
  }
  if (!stateChanged) return
  startupStalled = false
  if (startupStallTimer !== undefined) window.clearTimeout(startupStallTimer)
  startupStallTimer = window.setTimeout(() => {
    startupStallTimer = undefined
    if (!startingState(currentState)) return
    startupStalled = true
    render(latestStatus)
  }, STARTUP_STALL_NOTICE_MS)
}

function renderActivity(activity) {
  if (!ticker) return
  if (!activity?.text || currentState === 'ready' || currentState === 'crashed') {
    ticker.hidden = true
    ticker.textContent = ''
    return
  }
  const next = progressForActivity(activity, progress)
  scene.notify?.({ activity })
  if (next > progress) {
    renderProgress(next)
    scheduleProgress()
  }
  const text = activity.text
  if (ticker.hidden || ticker.textContent !== text) {
    ticker.hidden = false
    ticker.textContent = text
  }
}

function render(status) {
  hideDirectProcess()
  const state = copy[status?.state] ? status.state : 'crashed'
  const [heading, message] = copy[state]
  const stateChanged = currentState !== state
  latestStatus = status ?? { state }
  currentState = state
  scene.notify?.({ state, phase: status?.phase })
  if (state === 'ready' || state === 'crashed') renderActivity(null)
  updateStartupStall(state, stateChanged || (startupStallTimer === undefined && !startupStalled))
  document.body.dataset.state = state
  const stalled = startupStalled && startingState(state)
  title.textContent = stalled ? '启动时间比平时更长' : heading
  document.body.toggleAttribute('data-stalled', stalled)
  renderPhase(status, stalled)
  detail.textContent = status?.restartBlocked === 'repeated-crash'
    ? '已停止重复启动，应用正在准备下一步自动处理'
    : stalled
    ? '应用仍在启动，原有数据会保留'
    : message

  if (Number.isFinite(status?.previewProgress)) renderProgress(status.previewProgress)
  else renderProgress(initialProgressForState(state, progress, status?.phase))
  scheduleProgress()
}

function scheduleProgress() {
  window.clearTimeout(progressTimer)
  if (launchHidden() || (currentState !== 'starting' && currentState !== 'restarting')) return
  // Only a real startup event can pass the next milestone.
  const ceiling = progress < 34 ? 33 : progress < 72 ? 71 : 90
  const next = Math.min(ceiling, advanceStartupProgress(currentState, progress))
  if (next <= progress) return
  progressTimer = window.setTimeout(() => {
    renderProgress(next)
    scheduleProgress()
  }, 220)
}

function handleVisibility() {
  scheduleProgress()
  if (launchHidden()) stopElapsedTicker()
  else if (!phaseLine?.hidden && startupStalled) renderPhase(latestStatus, true)
}
document.addEventListener('visibilitychange', handleVisibility)
document.addEventListener('dsh-launch-visibility', handleVisibility)

// Electron fires beforeunload at the start of navigation. The previous
// document can still be visible while the local workbench loads.
window.addEventListener('pagehide', () => {
  scene.dispose()
  window.clearTimeout(progressTimer)
  if (startupStallTimer !== undefined) window.clearTimeout(startupStallTimer)
  stopElapsedTicker()
})

function renderDirectState(directState, directReasonKey) {
  const presentation = directStartupPresentation(directState, directReasonKey)
  if (!presentation) return
  const { heading, message } = presentation
  // Do not let a stalled runtime timer overwrite a newer repair message.
  if (startupStallTimer !== undefined) window.clearTimeout(startupStallTimer)
  startupStallTimer = undefined
  startupStalled = false
  if (directState === 'installation-repair-required') {
    currentState = 'stopped'
  } else if (directState === 'system-startup-failed') {
    currentState = 'crashed'
  } else {
    currentState = directState.startsWith('ready-')
      ? 'ready'
      : 'starting'
  }
  renderActivity(null)
  document.body.dataset.state = currentState
  title.textContent = heading
  detail.textContent = message
  // The direct-start flow renders its own step list; a runtime phase line
  // would compete with it, so keep it hidden in this mode.
  hidePhase()
  document.body.removeAttribute('data-stalled')
  renderDirectProcess(directState, presentation)
  scene.notify?.({ directState })
  renderProgress(progressForDirectState(directState, progress))
  scheduleProgress()
}

const previewState = params.get('preview')
const initialDirectState = params.get('directState')
const initialDirectReasonKey = params.get('directReason')

renderProgress(initialProgressForState(currentState))

if (initialDirectState) {
  renderDirectState(initialDirectState, initialDirectReasonKey)
}

if (previewState && copy[previewState]) {
  try {
    const info = await window.dshDesktop.getInfo()
    version.textContent = `DESKTOP ${info.version}`
  } catch {
    // Preview capture can still render when the desktop bridge is unavailable.
  }
  render({ state: previewState, previewProgress: previewState === 'starting' ? 46 : undefined })
} else {
  try {
    const statusGate = createStartupStatusGate(render)
    window.dshDesktop?.onStatus?.(statusGate.live)
    if (typeof window.dshDesktop?.onStartupActivity === 'function') {
      window.dshDesktop.onStartupActivity(renderActivity)
    }
    if (typeof window.dshDesktop?.onDirectState === 'function') {
      window.dshDesktop.onDirectState(({ directState, directReason }) => {
        renderDirectState(directState, directReason)
      })
    }
    const getInfo = window.dshDesktop?.getInfo
    const getStatus = window.dshDesktop?.getStatus
    const [info, initialStatus] = await Promise.all([
      typeof getInfo === 'function' ? getInfo().catch(() => undefined) : undefined,
      typeof getStatus === 'function' ? getStatus().catch(() => undefined) : undefined,
    ])
    if (info?.version) version.textContent = `DESKTOP ${info.version}`
    if (!initialDirectState && initialStatus) {
      statusGate.initial(initialStatus)
    }
  } catch (error) {
    if (!initialDirectState) {
      render({ state: 'stopped' })
    }
  }
}
