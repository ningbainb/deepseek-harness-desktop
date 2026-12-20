import { createExtensionOperationQueue } from './extension-operation-queue.mjs'
import { bindWorkbenchSuite, workbenchText } from './workbench-suite.mjs'
import { presetExportFailureMessage } from './preset-export-view.mjs'
import {
  communityMarketFailureMessage,
  communityMarketInstallPresentation,
  selectCommunityMarketPlugins,
} from './community-market-view.mjs'
import {
  compatibilityDialogPresentation,
  filterInstalledPlugins,
  pluginCardPresentation,
  pluginEmptyPresentation,
  pluginEnvironmentRepairPresentation,
  pluginInstallPresentation,
} from './plugin-management-view.mjs'
import { normalizeDockTab } from '../dock-pages.mjs'
import { LEGACY_CONTEXT_SUMMARY_PROMPT } from './legacy-context-guide.mjs'

document.querySelector('#desktop-storage-locations')?.addEventListener('toggle', async event => {
  if (!event.currentTarget.open) return
  try {
    const { locations } = await window.dshDesktop.getInfo()
    for (const name of ['program', 'data', 'cache']) {
      document.querySelector(`#desktop-${name}-location`).textContent = locations?.[name] || '位置暂不可用'
    }
  } catch {
    document.querySelector('#desktop-data-location').textContent = '读取失败，请重新展开后重试'
  }
})

const themeQuery = new URLSearchParams(window.location.search).get('theme')
if (themeQuery === 'dark' || themeQuery === 'light') {
  document.documentElement.dataset.dshDesktopTheme = themeQuery
}

const pluginList = document.querySelector('#plugin-list')
const legacyPluginRestore = document.querySelector('#legacy-plugin-restore')
const legacyPluginRestoreList = document.querySelector('#legacy-plugin-restore-list')
const pluginSearch = document.querySelector('#plugin-search')
const pluginDetail = document.querySelector('#plugin-detail')
const pluginInstallSubmit = document.querySelector('#plugin-install-submit')
const pluginInstallState = document.querySelector('#plugin-install-state')
const pluginUpdateSummary = document.querySelector('#plugin-update-summary')
const pluginUpdateSummaryText = document.querySelector('#plugin-update-summary-text')
const updateAllPluginsButton = document.querySelector('#update-all-plugins')
const communityPluginList = document.querySelector('#community-plugin-list')
const skillList = document.querySelector('#skill-list')
const pluginCount = document.querySelector('#plugin-count')
const nativeCount = document.querySelector('#native-count')
const nativeTotal = document.querySelector('#native-total')
const nativeSearch = document.querySelector('#native-search')
const nativePluginGrid = document.querySelector('#native-plugin-grid')
const nativeResultState = document.querySelector('#native-result-state')
const skillCount = document.querySelector('#skill-count')
const marketCount = document.querySelector('#market-count')
const marketBridge = document.querySelector('#market-bridge')
const marketTotal = document.querySelector('#market-total')
const marketUpdated = document.querySelector('#market-updated')
const marketQuery = document.querySelector('#market-query')
const marketCategory = document.querySelector('#market-category')
const marketSort = document.querySelector('#market-sort')
const marketResultState = document.querySelector('#market-result-state')
const marketList = document.querySelector('#market-list')
const marketPagination = document.querySelector('#market-pagination')
const marketPageState = document.querySelector('#market-page-state')
const marketPrevious = document.querySelector('#market-previous')
const marketNext = document.querySelector('#market-next')
const marketReloadButton = document.querySelector('#market-reload')
const toast = document.querySelector('#toast')
const pluginDialog = document.querySelector('#plugin-dialog')
const pluginDialogTitle = document.querySelector('#plugin-dialog-title')
const pluginDialogDescription = document.querySelector('#plugin-dialog-description')
const pluginDialogDetails = document.querySelector('#plugin-dialog-details')
const pluginDialogDetailText = document.querySelector('#plugin-dialog-detail-text')
const pluginDialogCancel = document.querySelector('#plugin-dialog-cancel')
const pluginDialogConfirm = document.querySelector('#plugin-dialog-confirm')
const qqBotCard = document.querySelector('#qqbot-card')
const qqBotStateLabel = document.querySelector('#qqbot-state-label')
const qqBotUnbound = document.querySelector('#qqbot-unbound')
const qqBotScan = document.querySelector('#qqbot-scan')
const qqBotBound = document.querySelector('#qqbot-bound')
const qqBotQr = document.querySelector('#qqbot-qr')
const qqBotQrWait = document.querySelector('#qqbot-qr-wait')
const qqBotAppId = document.querySelector('#qqbot-appid')
const pluginUpdateState = document.querySelector('#plugin-update-state')
const checkPluginUpdatesButton = document.querySelector('#check-plugin-updates')
const refreshButton = document.querySelector('#refresh')
const recoveryCount = document.querySelector('#recovery-count')
const recoveryMode = document.querySelector('#recovery-mode')
const recoveryModeLabel = document.querySelector('#recovery-mode-label')
const restoreSafeMode = document.querySelector('#restore-safe-mode')
const recoveryIncidents = document.querySelector('#recovery-incidents')
const recoverySnapshots = document.querySelector('#recovery-snapshots')
const networkDiagnosticResults = document.querySelector('#network-diagnostic-results')
const activationBanner = document.querySelector('#activation-banner')
const activationMessage = document.querySelector('#activation-message')
const restartRuntimeButton = document.querySelector('#restart-runtime')
const presetPlanElement = document.querySelector('#preset-plan')
const presetProgress = document.querySelector('#preset-progress')
const presetProgressSteps = document.querySelector('#preset-progress-steps')
const presetPackages = document.querySelector('#preset-packages')
const presetConfig = document.querySelector('#preset-config')
const bundledWorkPacks = document.querySelector('#bundled-work-packs')
const bundledWorkPacksStatus = document.querySelector('#bundled-work-packs-status')
let bundledWorkPackCatalog = []
let installedSkillNames = new Set()
let activeWorkPackName
let activePresetPlan
let activeMigrationPlan
let marketCatalog
let marketPage = 1
let marketView
let installedMarketReferences = new Set()
const marketInstallPhases = new Map()
let marketRefreshPromise
let pluginUpdatePromise
let refreshAllPromise
let cachedPlugins = []
let activePluginName
const PLUGIN_SETTINGS_KEY = 'dsh-plugin-settings-v1'
const pluginSettings = { autoUpdate: false, askUnknown: true, developerMode: false }
try {
  Object.assign(pluginSettings, JSON.parse(localStorage.getItem(PLUGIN_SETTINGS_KEY) ?? '{}'))
} catch { /* use safe defaults */ }

function syncPluginSettings() {
  document.querySelector('#plugin-auto-update').checked = pluginSettings.autoUpdate === true
  document.querySelector('#plugin-ask-unknown').checked = pluginSettings.askUnknown !== false
  document.querySelector('#plugin-developer-mode').checked = pluginSettings.developerMode === true
  document.querySelector('#plugin-developer-tools').hidden = pluginSettings.developerMode !== true
}

function savePluginSettings() {
  try { localStorage.setItem(PLUGIN_SETTINGS_KEY, JSON.stringify(pluginSettings)) } catch { /* optional setting persistence */ }
  syncPluginSettings()
}

const MARKET_PAGE_SIZE = 20
const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })

function formatFileSize(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${(value / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function setOperationBusy(busy) {
  document.body.dataset.busy = String(busy)
  document.body.setAttribute('aria-busy', String(busy))
  for (const button of document.querySelectorAll('[data-mutation-control], [data-update-plugin], [data-remove-plugin], [data-toggle-plugin], [data-install-market-plugin], [data-restore-legacy-git]')) button.disabled = busy
  marketReloadButton.disabled = busy || Boolean(marketRefreshPromise)
  checkPluginUpdatesButton.disabled = busy || Boolean(pluginUpdatePromise)
  refreshButton.disabled = busy || Boolean(refreshAllPromise)
  if (!busy) syncMarketPaginationState()
}

const extensionOperations = createExtensionOperationQueue({ onBusyChange: setOperationBusy })

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (ch) => {
    switch (ch) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      case "'": return '&#39;'
      default: return ch
    }
  })
}

function notify(message, error = false, action = undefined) {
  toast.replaceChildren()
  const text = document.createElement('span')
  text.textContent = message
  toast.append(text)
  if (action?.label && typeof action.run === 'function') {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'toast-action'
    button.textContent = action.label
    button.addEventListener('click', action.run, { once: true })
    toast.append(button)
  }
  toast.classList.toggle('error', error)
  toast.hidden = false
  clearTimeout(notify.timer)
  notify.timer = setTimeout(() => { toast.hidden = true }, 4_000)
}

function showActivation(message, activation = { mode: 'refresh' }) {
  activationMessage.textContent = message
  restartRuntimeButton.hidden = activation.mode !== 'restart'
  activationBanner.hidden = false
}

const presetStatusLabels = Object.freeze({
  install: '安装',
  installed: '已安装',
  conflict: '冲突',
  skip: '已满足，跳过',
})

function conflictSelect(attribute, value, conflict) {
  if (!conflict) return '<span class="meta">使用 Preset</span>'
  return `<select class="preset-select" ${attribute}="${escapeHtml(value)}"><option value="cancel">取消导入</option><option value="skip">跳过此项</option><option value="preset">使用 Preset 精确版本</option></select>`
}

function renderPresetPlan(plan) {
  activePresetPlan = plan
  document.querySelector('#preset-name').textContent = plan.manifest.name
  document.querySelector('#preset-description').textContent = plan.manifest.description ?? ''
  const trustLabel = plan.workPack ? '随桌面版提供 · 完整性已验证' : '完整性已验证 · 发布者未信任'
  document.querySelector('#preset-trust').textContent = plan.trust.integrityVerified ? trustLabel : '未验证'
  const missingCapabilities = plan.capabilities.filter((item) => !item.available)
  const facts = [
    `SHA-256 ${plan.sha256.slice(0, 12)}…`,
    `${plan.packages.length} 个插件`,
    `${plan.skills.length} 个技能`,
    `${plan.taskTemplates} 个任务模板`,
    plan.requiredSecrets.length ? `需要 Secret 名称：${plan.requiredSecrets.join(', ')}` : '不需要 Secret',
    missingCapabilities.length ? `缺少能力：${missingCapabilities.map((item) => item.id).join(', ')}` : 'Runtime 能力满足',
  ]
  document.querySelector('#preset-facts').innerHTML = facts
    .map((fact, index) => `<span class="preset-fact${index === facts.length - 1 && missingCapabilities.length ? ' error' : ''}">${escapeHtml(fact)}</span>`)
    .join('')
  presetPackages.innerHTML = plan.packages.length
    ? plan.packages.map((item) => `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(item.name)}</span><span class="badge ${item.status === 'conflict' || item.review.status !== 'compatible' ? 'unknown' : 'compatible'}">${escapeHtml(presetStatusLabels[item.status] ?? item.status)}</span></div><p class="description">Preset v${escapeHtml(item.version)}${item.currentVersion ? ` · 当前 v${escapeHtml(item.currentVersion)}` : ''} · 兼容性 ${escapeHtml(item.review.status)} · Bundle ${item.review.bundle === true ? '已验证' : '未验证'} · Registry integrity ${item.review.integrityVerified === true ? '一致' : '不一致'}${item.review.error ? ` · ${escapeHtml(item.review.error)}` : ''}</p></div>${conflictSelect('data-preset-package', item.name, item.status === 'conflict' || item.review.status !== 'compatible' || item.review.bundle !== true || item.review.integrityVerified !== true)}</article>`).join('')
    : '<p class="empty">Preset 不包含社区插件</p>'
  const skillRows = plan.skills.map((item) => {
    const choice = item.status === 'installed' ? '' : conflictSelect('data-preset-skill', item.name, item.status === 'conflict')
    return `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(item.name)}</span><span class="badge ${item.status === 'conflict' ? 'unknown' : 'compatible'}">${escapeHtml(presetStatusLabels[item.status] ?? item.status)}</span></div><p class="description">技能目录内容，不包含可执行脚本</p></div>${choice}</article>`
  })
  if (!plan.workPack) {
    skillRows.push(`<article class="item"><div><span class="name">Settings</span><p class="description">允许字段：${escapeHtml(plan.settings.join(', ') || '无')}</p></div><select class="preset-select" data-preset-config="settings"><option value="preset">使用 Preset</option><option value="skip">跳过</option><option value="cancel">取消导入</option></select></article>`)
    skillRows.push(`<article class="item"><div><span class="name">Task templates</span><p class="description">${plan.taskTemplates} 项</p></div><select class="preset-select" data-preset-config="taskTemplates"><option value="preset">使用 Preset</option><option value="skip">跳过</option><option value="cancel">取消导入</option></select></article>`)
  }
  presetConfig.innerHTML = skillRows.join('')
  document.querySelector('#preset-confirm-label').textContent = plan.workPack
    ? '我已审阅技能冲突并确认所选操作。设置和任务模板将保留。'
    : '我已确认导入内容，并允许桌面版应用精确插件版本与配置（失败将自动回滚）'
  document.querySelector('#preset-confirm').checked = false
  presetProgress.hidden = true
  presetProgressSteps.innerHTML = ''
  presetPlanElement.hidden = false
}

const WORK_PACK_CATEGORY_LABELS = Object.freeze({
  developer: '开发者',
  office: '办公',
  study: '学习研究',
  creator: '内容创作',
})

function workPackEmblemSvg(category) {
  switch (category) {
    case 'developer':
      return `<svg viewBox="0 0 44 44" width="44" height="44" fill="none" aria-hidden="true">
        <path d="M16 10.5H27.5L32.5 15.5V31.5C32.5 32.6 31.6 33.5 30.5 33.5H16C14.9 33.5 14 32.6 14 31.5V12.5C14 11.4 14.9 10.5 16 10.5Z" fill="var(--harness-bg)" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M27.5 10.5V15.5H32.5" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M11 16H14M11 16V14.5M14 27.5H10.5V30" stroke="var(--harness-accent)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="10.5" cy="13.5" r="2" fill="var(--harness-bg)" stroke="var(--harness-accent)" stroke-width="1.45"/>
        <circle cx="10.5" cy="30.5" r="2" fill="var(--harness-bg)" stroke="var(--harness-accent)" stroke-width="1.45"/>
        <path d="M17.5 19H24.5M17.5 22.5H27M17.5 26H22.5" stroke="var(--harness-text-secondary)" stroke-width="1.45" stroke-linecap="round"/>
        <path d="M31 23.8L36 25.6V29.8C36 32.7 33.8 34.8 31 36C28.2 34.8 26 32.7 26 29.8V25.6L31 23.8Z" fill="color-mix(in srgb, var(--harness-accent) 14%, var(--harness-bg))" stroke="var(--harness-accent)" stroke-width="1.45" stroke-linejoin="round"/>
        <path d="M29.1 29.8L30.5 31.2L33.2 28.4" stroke="var(--harness-accent)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`
    case 'office':
      return `<svg viewBox="0 0 44 44" width="44" height="44" fill="none" aria-hidden="true">
        <path d="M13.5 9.5H26L31.5 15V32.5C31.5 33.6 30.6 34.5 29.5 34.5H13.5C12.4 34.5 11.5 33.6 11.5 32.5V11.5C11.5 10.4 12.4 9.5 13.5 9.5Z" fill="var(--harness-bg)" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M26 9.5V15H31.5" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M15.2 14H22M15.2 16.8H19.5" stroke="var(--harness-text)" stroke-width="1.4" stroke-linecap="round"/>
        <rect x="15" y="19.5" width="13" height="7.5" rx="1.2" fill="color-mix(in srgb, var(--harness-accent) 12%, var(--harness-bg))" stroke="var(--harness-accent)" stroke-width="1.25"/>
        <path d="M15 22.5H28M15 24.8H28M22 19.5V27" stroke="var(--harness-accent)" stroke-width="1.1"/>
        <path d="M15.2 30H20.5" stroke="var(--harness-text-secondary)" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="28" cy="30.5" r="4.5" fill="color-mix(in srgb, var(--harness-success) 16%, var(--harness-bg))" stroke="var(--harness-success)" stroke-width="1.45"/>
        <path d="M26.2 30.5L27.5 31.8L30 29.2" stroke="var(--harness-success)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`
    case 'study':
      return `<svg viewBox="0 0 44 44" width="44" height="44" fill="none" aria-hidden="true">
        <path d="M9.5 15.5C13.5 14 18.8 14.5 22 17.2C25.2 14.5 30.5 14 34.5 15.5V31.5C30.5 30 25.2 30.4 22 32.8C18.8 30.4 13.5 30 9.5 31.5V15.5Z" fill="color-mix(in srgb, var(--harness-accent) 14%, var(--harness-bg))" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M11 14.5C14.8 13.2 19.2 13.8 22 16.5C24.8 13.8 29.2 13.2 33 14.5V29.5C29.2 28.2 24.8 28.8 22 31.2C19.2 28.8 14.8 28.2 11 29.5V14.5Z" fill="var(--harness-bg)" stroke="var(--harness-text)" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M22 16.5V31.2" stroke="var(--harness-text)" stroke-width="1.4"/>
        <path d="M26.8 14V21.5L29 19.8L31.2 21.5V14.2" fill="color-mix(in srgb, var(--harness-accent) 22%, var(--harness-bg))" stroke="var(--harness-accent)" stroke-width="1.3" stroke-linejoin="round"/>
        <path d="M14 19H19M14 22H18.5M14 25H17.5M25 24.2H29.5M25 26.8H28.5" stroke="var(--harness-text-secondary)" stroke-width="1.35" stroke-linecap="round"/>
      </svg>`
    case 'creator':
      return `<svg viewBox="0 0 44 44" width="44" height="44" fill="none" aria-hidden="true">
        <path d="M24 13H15.5C14.4 13 13.5 13.9 13.5 15V31.5C13.5 32.6 14.4 33.5 15.5 33.5H28.5C29.6 33.5 30.5 32.6 30.5 31.5V23.5" fill="var(--harness-bg)" stroke="var(--harness-text)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="16.8" y="17.2" width="9.5" height="7" rx="1.2" stroke="var(--harness-text-secondary)" stroke-width="1.25"/>
        <path d="M16.8 27.5H26.5M16.8 30.2H23.2" stroke="var(--harness-text-secondary)" stroke-width="1.35" stroke-linecap="round"/>
        <path d="M12.2 9.2L13.3 12.1L16.2 13.2L13.3 14.3L12.2 17.2L11.1 14.3L8.2 13.2L11.1 12.1L12.2 9.2Z" fill="color-mix(in srgb, var(--harness-accent) 18%, var(--harness-bg))" stroke="var(--harness-accent)" stroke-width="1.25" stroke-linejoin="round"/>
        <path d="M32.8 11.2L26.5 17.5L29.5 20.5L35.8 14.2" stroke="var(--harness-text)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M25.6 18.4L28.6 21.4L24.2 24.4L21.8 25.4L22.8 23L25.6 18.4Z" fill="color-mix(in srgb, var(--harness-accent) 16%, var(--harness-bg))" stroke="var(--harness-text)" stroke-width="1.4" stroke-linejoin="round"/>
        <path d="M26.5 17.5L29.5 20.5" stroke="var(--harness-accent)" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`
    default:
      return ''
  }
}

function workPackDisplayTitle(pack) {
  const raw = String(pack?.name ?? '')
  const stripped = raw.replace(/^(?:开发者|办公|学生与研究|学习研究|内容创作者|内容创作)\s*[·•]\s*/u, '').trim()
  return stripped || raw
}

function updateWorkPackProgressIndicators() {
  const total = bundledWorkPackCatalog.length
  if (!total) return
  const imported = bundledWorkPackCatalog.filter(pack => installedSkillNames.has(pack.skill)).length
  const badge = document.querySelector('#bundled-work-packs-progress')
  if (badge) {
    badge.textContent = imported > 0 ? `已导入 ${imported} / ${total} 套` : `共 ${total} 套`
    badge.dataset.imported = String(imported > 0)
    badge.hidden = false
  }
  const shortcutDesc = document.querySelector('#work-packs-shortcut-desc')
  if (shortcutDesc) {
    shortcutDesc.textContent = imported > 0
      ? `内置开发者、办公、学习研究与内容创作 ${total} 套（已导入 ${imported}/${total} 套，含技能 + 操作剧本 + 配套小应用）`
      : `内置开发者、办公、学习研究与内容创作 ${total} 套（含技能 + 操作剧本 + 配套小应用）`
  }
}

function renderBundledWorkPacksList() {
  if (!bundledWorkPackCatalog.length) return
  updateWorkPackProgressIndicators()
  const disabled = document.body.dataset.busy === 'true' ? ' disabled' : ''
  bundledWorkPacks.innerHTML = bundledWorkPackCatalog.map(pack => {
    const missing = pack.capabilities.filter(item => !item.available).map(item => item.id)
    const installed = installedSkillNames.has(pack.skill)
    const id = escapeHtml(pack.id)
    const name = escapeHtml(pack.name)
    const displayTitle = escapeHtml(workPackDisplayTitle(pack))
    const categoryLabel = escapeHtml(WORK_PACK_CATEGORY_LABELS[pack.category] ?? pack.category ?? '工作包')
    const action = missing.length ? '查看导入条件' : installed ? '重新检查' : '一键导入'
    const capabilityNote = missing.length ? ` · 缺少能力：${escapeHtml(missing.join(', '))}` : ''
    const includes = [
      `<span class="work-pack-pill">技能 /${escapeHtml(pack.skill)}</span>`,
      ...(pack.playbook ? [`<span class="work-pack-pill">操作剧本</span>`] : []),
      ...(pack.miniApp ? [`<span class="work-pack-pill">配套小应用 · ${escapeHtml(pack.miniApp.title)}</span>`] : []),
    ].join('')
    const stepsHtml = Array.isArray(pack.playbook?.steps) && pack.playbook.steps.length
      ? `<div class="work-pack-preview-block"><strong>操作剧本（${pack.playbook.steps.length} 步）</strong><ol>${pack.playbook.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol></div>`
      : ''
    const miniItemsHtml = Array.isArray(pack.miniApp?.previewItems) && pack.miniApp.previewItems.length
      ? `<div class="work-pack-preview-block"><strong>配套小应用 · ${escapeHtml(pack.miniApp.title)}</strong><ul>${pack.miniApp.previewItems.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`
      : ''
    const previewHtml = (stepsHtml || miniItemsHtml)
      ? `<details class="work-pack-preview"><summary>查看剧本步骤与配套小应用</summary><div class="work-pack-preview-body">${stepsHtml}${miniItemsHtml}<p class="work-pack-novice-tip">新手 3 步上手：① 点右侧「一键导入」 → ② 点「复制示例」 → ③ 回到对话粘贴发送即可体验。</p></div></details>`
      : ''
    const emblemSvg = workPackEmblemSvg(pack.category)
    const emblemHtml = emblemSvg
      ? `<span class="work-pack-emblem" data-work-pack-emblem="${escapeHtml(pack.category ?? '')}" aria-hidden="true">${emblemSvg}</span>`
      : ''
    return `<article class="item work-pack-card" data-work-pack-category="${escapeHtml(pack.category ?? '')}" data-work-pack-installed="${installed ? 'true' : 'false'}">
      <div class="work-pack-head">
        ${emblemHtml}
        <div class="work-pack-title-block">
          <div class="work-pack-meta-row">
            <span class="work-pack-badge">${categoryLabel}</span>
            ${installed ? '<span class="work-pack-installed-badge">已导入</span>' : ''}
          </div>
          <div class="name-row">
            <span class="name">${displayTitle}</span>
            <span class="meta">v${escapeHtml(pack.version)}</span>
          </div>
        </div>
      </div>
      <div class="work-pack-body">
        <p class="description">${escapeHtml(pack.description)}</p>
        <div class="work-pack-pills">${includes}${capabilityNote ? `<span class="meta">${capabilityNote}</span>` : ''}</div>
        ${previewHtml}
      </div>
      <div class="item-actions work-pack-actions">
        <button type="button" class="secondary" aria-label="复制${name}的试用示例" data-copy-work-pack="${id}">复制试用示例</button>
        <button type="button" class="${installed ? 'secondary' : 'primary'}" aria-label="${action}：${name}" data-import-work-pack="${id}" data-mutation-control${disabled}>${action}</button>
      </div>
    </article>`
  }).join('')
}

async function loadBundledWorkPacks() {
  try {
    bundledWorkPackCatalog = await window.dshDesktop.listBundledWorkPacks()
    renderBundledWorkPacksList()
  } catch (error) {
    bundledWorkPacksStatus.textContent = `读取社区工作包失败：${error.message}`
  }
}

bundledWorkPacksStatus.addEventListener('click', (event) => {
  const copyBtn = event.target.closest('[data-copy-work-pack-after-import]')
  if (!copyBtn) return
  const pack = bundledWorkPackCatalog.find(item => item.id === copyBtn.dataset.copyWorkPackAfterImport)
  if (!pack) return
  void window.dshDesktop.copyText(pack.starter)
    .then(() => notify('已复制示例！现在切回对话窗口直接粘贴发送即可使用。'))
    .catch(error => notify(error.message, true))
})

bundledWorkPacks.addEventListener('click', (event) => {
  const button = event.target.closest('[data-copy-work-pack], [data-import-work-pack]')
  if (!button || button.disabled) return
  const pack = bundledWorkPackCatalog.find(item => item.id === (button.dataset.copyWorkPack ?? button.dataset.importWorkPack))
  if (!pack) return
  if (button.dataset.copyWorkPack) {
    void window.dshDesktop.copyText(pack.starter)
      .then(() => notify('已复制示例。导入工作包后，可在对话中粘贴使用。'))
      .catch(error => notify(error.message, true))
    return
  }
  void extensionOperations.run(async () => {
    activeWorkPackName = pack.name
    bundledWorkPacksStatus.textContent = `正在检查${pack.name}的导入条件…`
    try {
      const result = await window.dshDesktop.importBundledWorkPack(pack.id)
      if (result.status === 'review') {
        renderPresetPlan(result.plan)
        await activateTab(document.getElementById('presets-tab'), true)
        presetPlanElement.scrollIntoView({ block: 'nearest' })
        bundledWorkPacksStatus.textContent = result.plan.capabilities.some(item => !item.available)
          ? '导入需要当前 Runtime 提供预览中列出的能力。'
          : '发现同名技能。请在下方预览中选择保留或替换。'
      } else {
        installedSkillNames.add(pack.skill)
        renderBundledWorkPacksList()
        bundledWorkPacksStatus.innerHTML = `<span class="work-pack-status-row"><span>${escapeHtml(pack.name)}已导入成功！可在对话中输入 <code>/${escapeHtml(pack.skill)}</code> 使用。</span><button type="button" class="secondary work-pack-status-btn" data-copy-work-pack-after-import="${escapeHtml(pack.id)}">复制示例去对话</button></span>`
      }
    } catch (error) {
      bundledWorkPacksStatus.textContent = `导入失败：${error.message}`
    } finally {
      activeWorkPackName = undefined
    }
  })
})

const progressLabels = Object.freeze({
  preparing: '解析计划并验证兼容性',
  prefetched: '精确包已预取到本地 store',
  stopping: '正在停止 DeepSeek Harness',
  applying: '正在应用插件与配置',
  starting: '正在启动并进行健康检查',
  committed: '导入成功，事务已提交',
  'rolling-back': '导入失败，正在完整回滚',
  restored: '旧环境与 Runtime 已恢复',
})

function renderProgress(payload) {
  if (payload.operation !== 'preset-import') return
  if (activeWorkPackName) {
    const workPackSteps = { preparing: '正在准备技能', prefetched: '已校验归档', applying: '正在安装技能' }
    const label = workPackSteps[payload.phase] ?? progressLabels[payload.phase] ?? payload.phase
    bundledWorkPacksStatus.textContent = `${activeWorkPackName}：${label}`
    return
  }
  presetProgress.hidden = false
  for (const item of presetProgressSteps.querySelectorAll('li.current')) item.classList.remove('current')
  const item = document.createElement('li')
  item.textContent = progressLabels[payload.phase] ?? payload.phase
  item.classList.add(payload.phase === 'restored' ? 'failed' : 'current')
  presetProgressSteps.append(item)
}

const migrationStatusLabels = Object.freeze({
  install: '可安装',
  update: '可更新',
  unknown: '兼容性未声明',
  incompatible: '不兼容',
  missing: '注册表缺失',
  managed: 'Desktop 管理',
  'already-installed': '已安装相同版本',
})

function renderMigrationPlan(plan) {
  const element = document.querySelector('#migration-plan')
  const list = document.querySelector('#migration-items')
  if (!plan.available) {
    activeMigrationPlan = undefined
    element.hidden = true
    notify('未发现可迁移的 Web Profile')
    return
  }
  activeMigrationPlan = plan
  const configurationNote = `<article class="item"><div><span class="name">相关 Profile 配置</span><p class="description">将迁移 ${plan.configuration?.fragments ?? 0} 个可归属配置片段；已跳过 ${plan.configuration?.skipped ?? 0} 个含敏感字段的片段。配置内容不会发送给 Renderer。</p></div></article>`
  list.innerHTML = configurationNote + (plan.items.length
    ? plan.items.map((item) => {
      const eligible = ['install', 'update', 'unknown'].includes(item.status)
      const detail = [
        item.version ? `目标 v${item.version}` : `请求 ${String(item.requested ?? '未知')}`,
        item.currentVersion ? `Desktop 当前 v${item.currentVersion}` : '',
        item.sourceMissing ? 'Web Profile 本地包缺失，将以注册表精确版本为准' : '',
        item.reason ?? '',
      ].filter(Boolean).join(' · ')
      return `<article class="item"><div><div class="name-row"><label class="risk-check"><input type="checkbox" data-migration-plugin="${escapeHtml(item.name)}"${eligible && item.status !== 'unknown' ? ' checked' : ''}${eligible ? '' : ' disabled'}><span class="name">${escapeHtml(item.name)}</span></label><span class="badge ${eligible ? 'unknown' : 'incompatible'}">${escapeHtml(migrationStatusLabels[item.status] ?? item.status)}</span></div><p class="description">${escapeHtml(detail)}</p></div></article>`
    }).join('')
    : '<p class="empty">Web Profile 没有插件条目</p>')
  document.querySelector('#migration-allow-unknown').checked = false
  element.hidden = false
}

const compatibilityLabels = Object.freeze({
  compatible: '已适配',
  unknown: '未声明适配',
  incompatible: '不兼容',
})

function compatibilityReason(reason) {
  if (!reason) return ''
  const subject = reason.subject ? ` ${reason.subject}` : ''
  const range = reason.required ? `（需要 ${reason.required}${reason.actual ? `，当前 ${reason.actual}` : ''}）` : ''
  const messages = {
    'not-dsh-bundle': '该包不是可用的 DSH 插件',
    'invalid-manifest': '插件清单无法识别',
    'desktop-range': `不支持当前 Desktop 版本${range}`,
    'desktop-api-range': `不支持当前 Desktop API${range}`,
    'runtime-range': `不支持当前 DSH 运行时${range}`,
    'node-range': `不支持当前 Node.js 版本${range}`,
    'capability-missing': `缺少 Desktop 能力${subject}`,
    'surface-unsupported': `当前窗口 Surface 不支持${subject}`,
    'peer-range': `依赖${subject} 版本不匹配${range}`,
    'peer-missing': `缺少必需依赖${subject}${range}`,
    'invalid-range': `插件声明了无效的${subject} 版本范围`,
    'compatibility-undeclared': '作者未声明 Desktop/DSH 适配范围',
    'invalid-compatibility': '插件的适配信息格式无效',
    'invalid-capabilities': '插件声明了无效的 Desktop 能力需求',
    'invalid-surfaces': '插件声明了无效的 Desktop Surface 需求',
    'invalid-runtime-evidence': '插件声明了无效的运行时测试证据',
    'invalid-peer-dependencies': '插件的依赖信息格式无效',
    'known-native-image-drop-conflict': `已验证${subject}会抢占原生图片拖放事件；保留安装状态，请移除或改用后续经验证版本`,
  }
  return messages[reason.code] ?? '插件适配信息异常'
}

function compatibilityFacts(compatibility) {
  const requirements = compatibility?.details?.requirements
  const tested = compatibility?.details?.tested
  if (!requirements && !tested) return []
  const facts = []
  if (typeof requirements?.desktop === 'string') facts.push(`Desktop ${requirements.desktop}`)
  if (typeof requirements?.runtime === 'string') facts.push(`DSH ${requirements.runtime}`)
  if (typeof requirements?.desktopApi === 'string') facts.push(`Desktop API ${requirements.desktopApi}`)
  if (Array.isArray(requirements?.capabilities) && requirements.capabilities.length > 0) {
    facts.push(`需要能力 ${requirements.capabilities.join(', ')}`)
  }
  if (Array.isArray(requirements?.surfaces) && requirements.surfaces.length > 0) {
    facts.push(`需要 Surface ${requirements.surfaces.join(', ')}`)
  }
  if (typeof tested?.runtime === 'string') {
    facts.push(`已测 DSH ${tested.runtime}${typeof tested.desktop === 'string' ? ` / Desktop ${tested.desktop}` : ''}`)
  } else if (typeof tested?.matrixArtifact === 'string') {
    facts.push(`测试矩阵 ${tested.matrixArtifact}`)
  }
  return facts
}

function pluginStatusMarkup(plugin) {
  const presentation = pluginCardPresentation(plugin)
  if (presentation.label === '') return ''
  return `<span class="plugin-status ${presentation.tone}">${escapeHtml(presentation.label)}</span>`
}

function formatInstalledPublisher(plugin) {
  return typeof plugin?.publisher === 'string' ? plugin.publisher.trim() : ''
}

function pluginMarkup(plugin) {
  const publisher = formatInstalledPublisher(plugin)
  const publisherHtml = publisher ? `<span class="plugin-card-publisher">${escapeHtml(publisher)}</span>` : ''
  return `<article class="plugin-card" data-plugin-status="${escapeHtml(plugin.status ?? 'normal')}"><button type="button" class="plugin-card-main" data-open-plugin="${escapeHtml(plugin.name)}" aria-label="查看 ${escapeHtml(plugin.displayName ?? plugin.name)}"><span class="plugin-card-icon">${nativeIconSvg('sparkles')}</span><span class="plugin-card-copy"><span class="plugin-card-title-row"><strong>${escapeHtml(plugin.displayName ?? plugin.name)}</strong>${pluginStatusMarkup(plugin)}</span><span class="plugin-card-description">${escapeHtml(plugin.description ?? '此插件暂未提供说明。')}</span>${publisherHtml}</span></button></article>`
}

function pluginDetailMarkup(plugin) {
  const compatibility = plugin.compatibility?.status ?? plugin.advanced?.compatibility ?? 'unknown'
  const compatibilityText = compatibilityLabels[compatibility] ?? compatibilityLabels.unknown
  const facts = compatibilityFacts(plugin.compatibility)
  const updateLine = plugin.updateBlocked
    ? '<span class="plugin-detail-warning">新版本暂不兼容，当前版本仍可继续使用。</span>'
    : plugin.updateAvailable
      ? `<button type="button" class="primary" data-update-plugin="${escapeHtml(plugin.name)}" data-update-compatibility="${escapeHtml(plugin.updateCompatibility?.status ?? 'unknown')}" data-mutation-control>更新到 v${escapeHtml(plugin.latestVersion ?? '')}</button>`
      : '<span class="meta">已是当前可用版本</span>'
  const configuration = `<button type="button" class="primary" data-configure-plugin="${escapeHtml(plugin.name)}">配置插件自带选项</button>`
  const attention = configuration + (plugin.attention
    ? `<section class="plugin-attention"><strong>${escapeHtml(plugin.statusLabel || '需要处理')}</strong><p>${escapeHtml(plugin.attention)}</p><div class="plugin-attention-actions"><button type="button" class="primary" data-restart-plugin="${escapeHtml(plugin.name)}" data-mutation-control>重新启动</button>${plugin.enabled ? `<button type="button" data-disable-plugin="${escapeHtml(plugin.name)}" data-mutation-control>停用</button>` : ''}${plugin.updateAvailable && !plugin.updateBlocked ? `<button type="button" data-update-plugin="${escapeHtml(plugin.name)}" data-update-compatibility="${escapeHtml(plugin.updateCompatibility?.status ?? 'unknown')}" data-mutation-control>检查更新</button>` : ''}<button type="button" data-copy-plugin-diagnostics="${escapeHtml(plugin.name)}">复制诊断信息</button></div></section>`
    : '')
  const permissions = plugin.permissions?.length
    ? plugin.permissions.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
    : '<li>未声明额外权限</li>'
  const settingsAction = plugin.enabled
    ? `<section class="plugin-native-settings"><div><strong>插件自带设置</strong><p>在主界面的原生插件详情中配置此插件提供的选项。</p></div><button type="button" class="primary" data-open-plugin-settings="${escapeHtml(plugin.name)}">打开插件设置</button></section>`
    : '<section class="plugin-native-settings"><div><strong>插件自带设置</strong><p>启用插件后可打开它提供的详细设置。</p></div></section>'
  const publisher = formatInstalledPublisher(plugin)
  const publisherHtml = publisher ? `<p>${escapeHtml(publisher)}</p>` : ''
  return `<button type="button" class="plugin-detail-back" data-close-plugin-detail aria-label="返回已安装插件">返回</button><header class="plugin-detail-header"><span class="plugin-detail-icon">${nativeIconSvg('sparkles')}</span><div><h2>${escapeHtml(plugin.displayName ?? plugin.name)}</h2>${publisherHtml}</div></header><p class="plugin-detail-description">${escapeHtml(plugin.description ?? '此插件暂未提供说明。')}</p>${attention}<label class="plugin-enable-row"><span><strong>启用插件</strong><small>${plugin.enabled ? '插件当前已启用' : '插件当前已停用'}</small></span><input type="checkbox" role="switch" data-toggle-plugin="${escapeHtml(plugin.name)}"${plugin.enabled ? ' checked' : ''} data-mutation-control></label>${settingsAction}<dl class="plugin-detail-facts"><div><dt>版本</dt><dd>${escapeHtml(plugin.version ? `v${plugin.version}` : '未知')}</dd></div><div><dt>更新</dt><dd>${updateLine}</dd></div><div><dt>权限</dt><dd><ul>${permissions}</ul></dd></div></dl><button type="button" class="plugin-uninstall" data-remove-plugin="${escapeHtml(plugin.name)}" data-mutation-control>卸载插件</button><details class="plugin-advanced-information"><summary>高级信息</summary><dl><div><dt>Compatibility</dt><dd>${escapeHtml(compatibilityText)}</dd></div><div><dt>Runtime Range</dt><dd>${escapeHtml(plugin.advanced?.runtimeRange ?? '未声明')}</dd></div><div><dt>Source</dt><dd>${escapeHtml(plugin.advanced?.source ?? plugin.requested ?? '未知')}</dd></div><div><dt>Package Name</dt><dd>${escapeHtml(plugin.name)}</dd></div><div><dt>Integrity</dt><dd>${escapeHtml(plugin.advanced?.integrity ?? '由安装事务校验')}</dd></div></dl>${facts.length ? `<p>${escapeHtml(facts.join(' · '))}</p>` : ''}</details>`
}

const NATIVE_PLUGINS = [
  {
    id: 'context', name: '上下文增强', packageName: 'dsh-context',
    category: 'ai', categoryLabel: 'AI 核心',
    description: '上下文组件 0.87.1；沿用当前会话和项目作用域提供上下文增强。',
    features: ['0.87.1', '上下文增强'], icon: 'brain',
  },
  {
    id: 'context-memory', name: '项目经验记忆 (M2)', packageName: 'dsh-context-memory',
    category: 'ai', categoryLabel: 'AI 核心',
    description: '1.2.0，默认关闭，本轮暂停新启用。设计能力为从项目会话提取经验候选并保留历史，遗忘不同于 M1 的删除。验收发现项目经验可能进入另一用户的模型输入；已有配置和记忆文件保留。上游声明旧 Cordis peer，联合模型输入与隔离验收仍待完成。',
    features: ['隔离待验收', '项目经验候选', '历史保留'], icon: 'brain',
  },
  {
    id: 'prompt-customizer', name: 'Agent 高级提示词 (P2)', packageName: 'dsh-prompt-customizer',
    category: 'ai', categoryLabel: 'AI 核心',
    description: '2.2.0，默认关闭，需明确启用。用于 Agent 高级提示词编辑，不改变普通回复偏好 (P1)。',
    features: ['需明确启用', 'Agent 高级设置', '保留回复偏好'], icon: 'text',
  },
  {
    id: 'prompt-pilot', name: 'Prompt Pilot 输入建议', packageName: '@local/dsh-prompt-pilot',
    settingsOwner: '@local/dsh-prompt-pilot', category: 'ai', categoryLabel: 'AI 核心',
    description: '根据当前会话给出下一句建议，支持指定模型与预算，并可随时关闭自动预测。',
    features: ['会话建议', '预算选择', '跨窗口同步'], icon: 'text',
  },
  {
    id: 'dafeiyu-pet', name: '大肥鱼挂件', packageName: 'dsh-dafeiyu-pet',
    settingsOwner: '@ningbainb/dsh-release-plugin-adapter', category: 'ui', categoryLabel: '界面主题',
    description: '大肥鱼跟随任务切换动作。打开挂件菜单可去鲸屿捉虫、查看图鉴或在 3D 工作室试穿。关闭挂件后仍可从「工具」进入。',
    features: ['鲸屿捉虫', '图鉴与衣橱', '3D 工作室', '角色与动作', '独立显示开关'], icon: 'smile',
  },
  {
    id: 'builtin-browser', name: '共享浏览器', packageName: 'dsh-builtin-browser',
    settingsOwner: 'dsh-builtin-browser', category: 'tools', categoryLabel: '工具协同',
    description: '通过可见浏览器完成网页操作，支持页面接管，并可配置允许执行的动作。',
    features: ['可见浏览器', '页面交互', '动作权限'], icon: 'layout',
  },
  {
    id: 'agent-team',
    name: 'Agent Team（实验）',
    packageName: '@deepseek-ai/dsh-agent-team',
    category: 'ai',
    categoryLabel: 'AI 核心',
    description: '官方多 Agent 协作运行层；成员协作、消息和任务操作位于会话中，原有启用配置保持有效。',
    features: ['成员协作', '共享任务板', '显式启用'],
    icon: 'sparkles',
  },
  {
    id: 'value-mode',
    packageName: '@ningbainb/dsh-value-mode',
    category: 'ai',
    icon: 'sparkles',
  },
  {
    id: 'memory',
    packageName: '@ningbainb/dsh-memory',
    category: 'ai',
    icon: 'brain',
  },
  {
    id: 'data-location',
    packageName: '@ningbainb/dsh-data-location',
    category: 'tools',
    icon: 'hard-drive',
  },
  {
    id: 'agent-inbox',
    packageName: '@ningbainb/dsh-agent-inbox',
    category: 'tools',
    icon: 'inbox',
  },
  {
    id: 'llm-antigravity',
    packageName: '@ningbainb/dsh-llm-antigravity',
    category: 'ai',
    icon: 'terminal',
  },
  {
    id: 'personal-prompt',
    packageName: '@ningbainb/dsh-personal-prompt',
    category: 'ai',
    icon: 'text',
  },
  {
    id: 'model-preferences',
    packageName: '@ningbainb/dsh-client-ui-model-preferences',
    category: 'ai',
    icon: 'sliders',
  },
  {
    id: 'reasoning-slider',
    name: '思考强度控制滑块',
    packageName: 'reasoning-slider',
    category: 'ai',
    categoryLabel: 'AI 核心',
    description: '为支持思考过程的模型提供直观的思考算力强度与上下文预算无级微调。',
    features: ['实时算力调节', '思考预算控制', '原生响应'],
    icon: 'gauge',
  },
  {
    id: 'describe-image',
    packageName: '@ningbainb/dsh-tool-describe-image',
    category: 'ai',
    icon: 'image',
  },
  {
    id: 'desktop-compat',
    packageName: '@ningbainb/dsh-desktop-compat',
    category: 'system',
    icon: 'shield',
  },
  {
    id: 'desktop-repair',
    packageName: '@ningbainb/dsh-desktop-repair',
    category: 'system',
    icon: 'heart-pulse',
  },
  {
    id: 'user-scope',
    packageName: '@ningbainb/dsh-user-scope',
    category: 'system',
    icon: 'lock',
  },
  {
    id: 'dsh-base',
    name: 'DSH 桌面核心基座',
    packageName: '@deepseek-ai/dsh-base',
    category: 'system',
    categoryLabel: '运行守护',
    description: 'Cordis 微内核生命周期控制、插件依赖注入总线与高吞吐 IPC 通道。',
    features: ['Cordis 内核', '生命周期守护', '高性能通信'],
    icon: 'cpu',
  },
  {
    id: 'live-stats',
    packageName: '@ningbainb/dsh-live-stats',
    category: 'system',
    icon: 'activity',
  },
  {
    id: 'qqbot',
    name: 'QQ 机器人官方接入',
    packageName: '@tencent-connect/dsh-qqbot',
    category: 'tools',
    categoryLabel: '工具协同',
    description: '腾讯官方 QQ Bot 协议驱动，支持扫码绑定私聊与群聊并双向流式收发消息。',
    features: ['官方驱动', '安全凭据加密', '扫码一键绑定'],
    icon: 'message',
  },
  {
    id: 'remote-web-ui',
    packageName: '@ningbainb/dsh-remote-web-ui',
    category: 'tools',
    icon: 'smartphone',
  },
  {
    id: 'ssh',
    packageName: '@ningbainb/dsh-ssh',
    category: 'tools',
    icon: 'terminal',
  },
  {
    id: 'git-graph',
    packageName: '@ningbainb/dsh-client-ui-git-graph',
    category: 'tools',
    icon: 'git-branch',
  },
  {
    id: 'task-board',
    packageName: '@ningbainb/dsh-client-ui-task-board',
    category: 'tools',
    icon: 'layout',
  },
  {
    id: 'aionui-panel',
    packageName: '@ningbainb/dsh-client-ui-aionui-panel',
    category: 'tools',
    icon: 'panel',
  },
  {
    id: 'particle-theme',
    name: '动态粒子交互背景',
    packageName: '@linxin666/dsh-particle-theme',
    author: 'ningbainb',
    category: 'ui',
    categoryLabel: '界面主题',
    description: '基于 Canvas 与 WebGL 的流体交互粒子背景，鼠标引力跟随与主题色系联动。',
    features: ['GPU 加速', '粒子引力互动', '主题自适应'],
    icon: 'sparkle',
  },
  {
    id: 'skin-center',
    name: '皮肤中心主题库',
    packageName: '@linxin666/dsh-client-ui-skin-center',
    category: 'ui',
    categoryLabel: '界面主题',
    description: '内置 15 套涵盖二次元、复古、赛博与金融风格的深度定制主题，一键试穿。',
    features: ['15套专属主题', '即时试穿', '沉浸式视效'],
    icon: 'palette',
  },
  {
    id: 'pet',
    packageName: '@linxin666/dsh-pet',
    author: 'ningbainb',
    category: 'ui',
    icon: 'smile',
  },
  {
    id: 'mode-switcher',
    packageName: '@ningbainb/dsh-client-ui-mode-switcher',
    category: 'ui',
    icon: 'toggle',
  },
  {
    id: 'liangshen',
    packageName: '@linxin666/dsh-liangshen',
    category: 'ui',
    icon: 'user-check',
  },
]

function nativeIconSvg(icon) {
  const icons = {
    sparkles: '<path d="M12 2l2.4 5.6L20 10l-5.6 2.4L12 18l-2.4-5.6L4 10l5.6-2.4z"/>',
    brain: '<path d="M9.5 2A4.5 4.5 0 0 0 5 6.5a4.5 4.5 0 0 0 .5 2 4.5 4.5 0 0 0-.5 2 4.5 4.5 0 0 0 4.5 4.5h.5v5a2 2 0 0 0 4 0v-5h.5a4.5 4.5 0 0 0 4.5-4.5 4.5 4.5 0 0 0-.5-2 4.5 4.5 0 0 0 .5-2A4.5 4.5 0 0 0 14.5 2c-1.5 0-2.8.7-3.6 1.8A4.5 4.5 0 0 0 9.5 2z"/>',
    text: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
    sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    gauge: '<circle cx="12" cy="12" r="9"/><path d="M12 12l3-3"/><path d="M8 12a4 4 0 0 1 8 0"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    'heart-pulse': '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    smartphone: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    'git-branch': '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    layout: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>',
    panel: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="3" x2="9" y2="21"/>',
    sparkle: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
    toggle: '<rect x="1" y="5" width="22" height="14" rx="7" ry="7"/><circle cx="16" cy="12" r="3"/>',
    'user-check': '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/>',
    'hard-drive': '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/>',
    inbox: '<path d="M4 13l2.5-7h11l2.5 7v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h5l1 2h4l1-2h5"/>',
  }
  const content = icons[icon] ?? icons.sparkles
  return `<svg class="native-card-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${content}</svg>`
}

const suiteDestinations = new Map([...document.querySelectorAll('[data-workbench-package]')].map(control => [
  control.dataset.workbenchPackage,
  control.dataset.desktopTool ? { tool: control.dataset.desktopTool } : { setting: control.dataset.setting },
]))

function nativeSettings(item) {
  const destination = suiteDestinations.get(item.packageName)
  if (destination) return destination
  if (item.id === 'prompt-customizer') return { setting: 'value-mode' }
  if (item.settingsOwner) return { plugin: item.settingsOwner }
  if (['agent-team', 'value-mode', 'personal-prompt', 'memory', 'particle-theme', 'describe-image', 'data-location', 'agent-inbox', 'llm-antigravity'].includes(item.id)) return { setting: item.id }
}

function openNativeSettings({ setting, plugin, tool }) {
  if (tool) return document.getElementById(`${tool}-tool`)?.click()
  if (plugin) return activateTab(document.getElementById('plugin-options-tab'), true, undefined, plugin)
  const id = setting === 'memory' ? 'personal-prompt' : setting === 'relay' ? 'models' : setting
  const tab = document.getElementById(`${id}-tab`)
  if (tab) return activateTab(tab, true, setting, undefined, Object.hasOwn(tab.dataset, 'nativeOnly'))
}

function nativePluginMarkup(item, installedPlugin) {
  const version = installedPlugin?.version ? `v${installedPlugin.version}` : '内置'
  const settings = nativeSettings(item)
  const english = (globalThis.navigator?.language ?? document.documentElement.lang).startsWith('en')
  let settingsLink = ''
  if (settings) {
    const action = settings.tool ? 'data-open-native-tool' : settings.plugin ? 'data-open-native-plugin-options' : 'data-open-dock-setting'
    const target = settings.tool ?? settings.plugin ?? settings.setting
    let label = english ? 'Open settings' : '打开设置'
    if (settings.tool) label = english ? 'Open tool' : '打开工具'
    if (item.id === 'prompt-customizer') label = english ? 'Open advanced settings' : '打开高级设置'
    settingsLink = `<button type="button" class="secondary" ${action}="${escapeHtml(target)}">${label}</button>`
  }
  const featuresHtml = !item.features?.length ? '' : `<div class="native-features-row">${item.features.map(f => `<span class="native-feature-tag">${escapeHtml(f)}</span>`).join('')}</div>`
  const subtitle = item.suite ? 'ningbainbdsh' : item.author ? `作者：${item.author}` : item.packageName
  const subtitleHtml = subtitle ? `<span class="native-package-name">${escapeHtml(subtitle)}</span>` : ''
  return `<article class="native-card" data-category="${escapeHtml(item.category)}" data-id="${escapeHtml(item.id)}"><div class="native-card-header"><div class="native-card-icon-wrap">${nativeIconSvg(item.icon)}</div><div class="native-card-title-group"><div class="native-card-name-row"><h3 class="native-card-title">${escapeHtml(item.name ?? item.packageName.split('/').at(-1))}</h3><span class="badge builtin">原生内置</span></div>${subtitleHtml}</div></div><p class="native-card-desc">${escapeHtml(item.description ?? '')}</p>${featuresHtml}<div class="native-card-footer"><div class="native-status-pill"><span class="status-dot"></span><span>随桌面版维护 (${escapeHtml(version)})</span></div>${settingsLink}<span class="native-safe-badge" title="受保护的桌面级原生能力">内置</span></div></article>`
}

let currentNativeCategory = 'all'
let cachedInstalledPlugins = []
let catalogRequest
let nativeComponents
let nativeRenderRevision = 0

function loadWorkbenchCatalog() {
  if (!catalogRequest) {
    catalogRequest = Promise.resolve().then(() => window.dshDesktop.getWorkbenchSuite()).then(catalog => {
      if (!Array.isArray(catalog?.members) || !catalog.members.length) throw new TypeError('Empty suite catalog')
      const members = new Map(catalog.members.map(member => [member.name, member]))
      nativeComponents = NATIVE_PLUGINS.map(item => {
        const member = members.get(item.packageName)
        if (!member) return item
        return { ...item, suite: true, name: workbenchText(member.displayName, navigator.language),
          description: workbenchText(member.description, navigator.language), searchNames: [...Object.values(member.displayName), member.legacyName].filter(Boolean).join(' ') }
      })
      return catalog
    }).catch(error => { catalogRequest = undefined; throw error })
  }
  return catalogRequest
}

async function renderNativePlugins(installedPlugins = cachedInstalledPlugins) {
  if (installedPlugins) cachedInstalledPlugins = installedPlugins
  if (!nativePluginGrid) return
  const revision = ++nativeRenderRevision
  if (nativeTotal) nativeTotal.textContent = NATIVE_PLUGINS.length
  if (nativeCount) nativeCount.textContent = NATIVE_PLUGINS.length
  if (nativePluginGrid.closest('details')?.open === false) {
    if (nativePluginGrid.childElementCount) nativePluginGrid.replaceChildren()
    return
  }
  if (!nativeComponents) {
    try { await loadWorkbenchCatalog() } catch { /* Retain local actions and allow a fresh read on the next interaction. */ }
    if (revision !== nativeRenderRevision || nativePluginGrid.closest('details')?.open === false) return
  }
  const pluginMap = new Map((cachedInstalledPlugins || []).map((p) => [p.name, p]))
  const q = (nativeSearch?.value || '').trim().toLowerCase()

  const filtered = (nativeComponents ?? NATIVE_PLUGINS).filter((item) => {
    if (currentNativeCategory !== 'all' && item.category !== currentNativeCategory) return false
    if (!q) return true
    const haystack = [item.id, item.name, item.packageName, item.suite && 'ningbainbdsh', item.description, item.searchNames, ...(item.features ?? [])].filter(Boolean).join(' ').toLowerCase()
    return haystack.includes(q)
  })

  if (nativeResultState) {
    nativeResultState.textContent = filtered.length === NATIVE_PLUGINS.length
      ? `已加载全部 ${NATIVE_PLUGINS.length} 项原生核心能力`
      : `找到 ${filtered.length} 项原生能力`
    if (!nativeComponents) {
      const english = (globalThis.navigator?.language ?? document.documentElement.lang).startsWith('en')
      nativeResultState.textContent = english ? 'Suite names are unavailable. ' : '暂时无法读取套件名称。'
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.className = 'secondary'
      retry.textContent = english ? 'Retry' : '重新读取'
      retry.addEventListener('click', () => renderNativePlugins(), { once: true })
      nativeResultState.append(retry)
    }
  }

  nativePluginGrid.innerHTML = filtered.length
    ? filtered.map((item) => nativePluginMarkup(item, pluginMap.get(item.packageName))).join('')
    : '<p class="native-empty">未搜索到匹配的原生核心能力</p>'
}

function skillMarkup(skill) {
  const shadow = skill.shadowed ? '<span class="badge shadowed">SHADOWED</span>' : ''
  const sourceLabels = {
    'project-dsh': '项目 · .dsh',
    'project-agents': '项目 · .agents',
    'user-dsh': '用户 · .dsh',
    'user-agents': '用户 · .agents',
  }
  const source = sourceLabels[skill.source] ?? skill.source
  return `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(skill.name)}</span>${shadow}</div><p class="description">${escapeHtml(skill.description)}</p></div><button type="button" class="item-action skill-source" data-open-skill="${escapeHtml(skill.id)}" title="打开 ${escapeHtml(skill.source)} 技能目录">${escapeHtml(source)}</button></article>`
}

function communityPluginMarkup(plugin) {
  const state = plugin.enabled ? '已启用' : '未启用'
  return `<article class="community-plugin-card"><div><div class="name-row"><span class="name">${escapeHtml(plugin.name)}</span><span class="badge">社区</span><span class="badge inactive">${state}</span></div><p class="description">${escapeHtml(plugin.description)}</p><p class="community-author">作者：${escapeHtml(plugin.author)} · 第三方插件与素材由作者仓库说明负责</p></div><div class="item-actions"><button type="button" class="item-action community-open" data-open-community-plugin="${escapeHtml(plugin.id)}">查看作者仓库</button></div></article>`
}

function marketDescription(plugin) {
  const description = plugin.description?.zh ?? plugin.description?.en ?? '社区目录暂未提供说明。'
  if (!plugin.deprecated) return description
  return `${description}${plugin.replacement ? ` 已停止维护，建议改用 ${plugin.replacement}。` : ' 已停止维护。'}`
}

function marketPluginMarkup(plugin) {
  const sourceBadge = plugin.sourceKind === 'npm' ? 'Registry' : 'Git'
  const verificationLabels = {
    registry: 'Registry 校验',
    required: '实验性，安装前验证',
    passed: '已通过验证',
    incompatible: '与当前运行时不兼容',
    failed: '验证失败',
  }
  const verificationBadge = `<span class="badge${['incompatible', 'failed'].includes(plugin.verification) ? ' inactive' : ''}">${escapeHtml(verificationLabels[plugin.verification] ?? '待验证')}</span>`
  const deprecatedBadge = plugin.deprecated ? '<span class="badge inactive">已弃用</span>' : ''
  const presentation = communityMarketInstallPresentation({
    installed: plugin.installed,
    phase: marketInstallPhases.get(plugin.id),
  })
  const action = presentation.kind === 'installed'
    ? '<span class="market-installed">已安装</span>'
    : `<button type="button" class="primary market-install" data-install-market-plugin="${escapeHtml(plugin.id)}" data-state="${escapeHtml(presentation.kind)}" aria-busy="${presentation.kind === 'installing' ? 'true' : 'false'}"${presentation.disabled ? ' disabled' : ''}>${escapeHtml(presentation.label)}</button>`
  const operationState = presentation.status
    ? `<p class="market-operation-state ${escapeHtml(presentation.kind)}" role="status">${escapeHtml(presentation.status)}</p>`
    : ''
  const downloads = Number.isSafeInteger(plugin.downloads) ? compactNumber.format(plugin.downloads) : '--'
  const stars = Number.isSafeInteger(plugin.stars) ? compactNumber.format(plugin.stars) : '--'
  const author = plugin.owner ? `by ${plugin.owner}` : ''
  const authorHtml = author ? `<p>${escapeHtml(author)}</p>` : ''
  const failure = plugin.failureCategory ? `<p class="market-operation-state error" role="status">失败分类：${escapeHtml(plugin.failureCategory)}</p>` : ''
  return `<article class="market-card"><div class="market-card-head"><div class="market-card-title"><h3 title="${escapeHtml(plugin.name)}">${escapeHtml(plugin.displayName)}</h3>${authorHtml}</div><div class="name-row"><span class="badge">${sourceBadge}</span>${verificationBadge}${deprecatedBadge}</div></div><p class="description">${escapeHtml(marketDescription(plugin))}</p><div class="market-source" title="${escapeHtml(plugin.installSpec)}">${escapeHtml(plugin.installSpec)}</div>${operationState}${failure}<div class="market-card-foot"><div class="market-stats"><span>DL ${escapeHtml(downloads)}</span><span>STAR ${escapeHtml(stars)}</span><span>${escapeHtml(plugin.category)}</span></div>${action}</div></article>`
}

function renderLegacyPluginRestore(state) {
  const plugins = Array.isArray(state?.plugins)
    ? state.plugins.filter((plugin) => plugin.status !== 'installed')
    : []
  legacyPluginRestore.hidden = plugins.length === 0
  legacyPluginRestoreList.innerHTML = plugins.map((plugin) => {
    const status = {
      pending: '等待自动恢复',
      installing: '正在恢复',
      failed: '恢复失败',
      'awaiting-confirmation': '等待确认',
    }[plugin.status] ?? plugin.status
    const action = plugin.sourceKind === 'git' && ['awaiting-confirmation', 'failed'].includes(plugin.status)
      ? `<button type="button" class="item-action update" data-restore-legacy-git="${escapeHtml(plugin.id)}">确认并恢复</button>`
      : ''
    const detail = plugin.error ? `<p class="recovery-time">${escapeHtml(plugin.error)}</p>` : ''
    return `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(plugin.name)}</span><span class="badge">${plugin.sourceKind === 'npm' ? 'Registry' : 'Git'}</span><span class="badge inactive">${escapeHtml(status)}</span></div><p class="description">原状态：${plugin.enabled ? '已启用' : '已停用'}${plugin.failureCategory ? `；${escapeHtml(plugin.failureCategory)}` : ''}</p>${detail}</div><div class="item-actions">${action}</div></article>`
  }).join('')
}

function syncMarketPaginationState() {
  if (!marketView) return
  marketPrevious.disabled = extensionOperations?.busy === true || marketView.page <= 1
  marketNext.disabled = extensionOperations?.busy === true || marketView.page >= marketView.pages
}

function renderMarket() {
  if (!marketCatalog) return
  marketView = selectCommunityMarketPlugins(marketCatalog.plugins, {
    query: marketQuery.value,
    category: marketCategory.value,
    sort: marketSort.value,
    page: marketPage,
    pageSize: MARKET_PAGE_SIZE,
    installed: installedMarketReferences,
  })
  marketPage = marketView.page
  marketResultState.textContent = marketView.total === marketCatalog.count
    ? `显示全部 ${marketView.total} 个条目`
    : `找到 ${marketView.total} 个条目`
  marketList.innerHTML = marketView.items.length
    ? marketView.items.map(marketPluginMarkup).join('')
    : '<p class="market-empty">没有符合当前条件的插件</p>'
  marketPagination.hidden = marketView.pages <= 1
  marketPageState.textContent = `${marketView.page} / ${marketView.pages}`
  syncMarketPaginationState()
  if (extensionOperations.busy) setOperationBusy(true)
}

function showMarketCatalog(catalog) {
  marketCatalog = catalog
  marketCount.textContent = compactNumber.format(catalog.count)
  marketTotal.textContent = compactNumber.format(catalog.count)
  marketUpdated.textContent = catalog.source === 'curated' ? '随本版提供' : catalog.updated ?? '未提供'
  const selectedCategory = marketCategory.value
  marketCategory.innerHTML = '<option value="all">全部分类</option>' + catalog.categories.map((category) => {
    const label = category.label?.zh ?? category.label?.en ?? category.id
    return `<option value="${escapeHtml(category.id)}">${escapeHtml(label)}</option>`
  }).join('')
  if ([...marketCategory.options].some((option) => option.value === selectedCategory)) {
    marketCategory.value = selectedCategory
  }
  renderMarket()
}

function refreshMarket({ force = false } = {}) {
  if (marketRefreshPromise) return marketRefreshPromise
  marketReloadButton.disabled = true
  marketRefreshPromise = (async () => {
    try {
      if (!marketCatalog) {
        try {
          showMarketCatalog(await window.dshDesktop.listCommunityMarket(false, 'available'))
        } catch {
          // The full request remains available when the preview cannot be read.
        }
      }
      marketBridge.textContent = marketCatalog?.source === 'curated'
        ? '当前显示本版精选，正在读取完整社区目录。'
        : '正在读取完整社区目录。'
      const catalog = await window.dshDesktop.listCommunityMarket(force)
      showMarketCatalog(catalog)
      marketBridge.textContent = catalog.bridge?.provider === 'dshmarket' && catalog.bridge?.installation === 'desktop-managed'
        ? '已接入 dshmarket 兼容目录；安装、卸载和回滚由 Desktop 安全事务接管。'
        : '社区目录已接入；安装、卸载和回滚由 Desktop 安全事务接管。'
    } catch (error) {
      marketBridge.textContent = communityMarketFailureMessage(error, marketCatalog?.source)
      if (marketCatalog) {
        renderMarket()
        return
      }
      marketView = undefined
      marketCount.textContent = '--'
      marketTotal.textContent = '--'
      marketUpdated.textContent = '--'
      marketResultState.textContent = '社区目录暂时不可用'
      marketList.innerHTML = '<p class="market-empty">暂时无法读取目录，可重试或在诊断与恢复中检查连通性。</p>'
      marketPagination.hidden = true
    } finally {
      marketRefreshPromise = undefined
      marketReloadButton.disabled = extensionOperations.busy
    }
  })()
  return marketRefreshPromise
}

function normalizedErrorMessage(error) {
  return String(error?.message ?? error)
    .replace(/^Error invoking remote method '[^']+': Error:\s*/u, '')
    .slice(0, 2_000)
}

function showPluginDialog({ title, description, details = '', confirmLabel = '继续', cancelLabel = '取消', cancelHidden = false, returnValue = false }) {
  pluginDialogTitle.textContent = title
  pluginDialogDescription.textContent = description
  pluginDialogDetails.hidden = details === ''
  pluginDialogDetails.open = false
  pluginDialogDetailText.textContent = details
  pluginDialogConfirm.textContent = confirmLabel
  pluginDialogCancel.textContent = cancelLabel
  pluginDialogCancel.hidden = cancelHidden
  pluginDialog.showModal()
  pluginDialogConfirm.focus()
  return new Promise((resolve) => {
    const onClose = () => {
      pluginDialog.removeEventListener('close', onClose)
      resolve(returnValue ? pluginDialog.returnValue : pluginDialog.returnValue === 'confirm')
    }
    pluginDialog.addEventListener('close', onClose)
  })
}

pluginDialog.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    pluginDialog.close('dismiss')
    return
  }
  if (event.key !== 'Tab') return
  const controls = [...pluginDialog.querySelectorAll('button:not([hidden]), summary, [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.disabled)
  if (controls.length === 0) return
  const first = controls[0]
  const last = controls.at(-1)
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
})

function showPluginFailure(error, fallback = '插件安装失败') {
  const details = normalizedErrorMessage(error)
  const incompatible = details.includes('此插件暂不兼容') || error?.code === 'PLUGIN_INCOMPATIBLE'
  if (incompatible) {
    const presentation = compatibilityDialogPresentation('incompatible')
    return showPluginDialog({
      ...presentation,
      details,
      confirmLabel: '知道了',
      cancelHidden: true,
    })
  }
  notify(fallback, true, {
    label: '查看',
    run: () => { void showPluginDialog({ title: fallback, description: '原有插件环境没有改变。', details, confirmLabel: '知道了', cancelHidden: true }) },
  })
  return Promise.resolve(false)
}

const recoveryResolutionLabels = Object.freeze({
  'auto-disabled': '已自动停用',
  'disabled-by-user': '已手动停用',
  'safe-mode-auto': '已自动进入安全模式',
  'safe-mode': '已进入安全模式',
  'baseline-quarantine-auto': '已切换桌面基线',
  'baseline-quarantine-bootstrap': '已在启动前切换桌面基线',
  'baseline-quarantine-active': '桌面基线仍在使用',
  'legacy-false-positive-repaired': '2.2 已自动修复误判',
  'restored-by-user': '已由用户恢复',
  'restored-by-direct-start': '已在启动时恢复全部插件',
})

function incidentMarkup(incident) {
  const plugin = incident.pluginName ? `<span class="name">${escapeHtml(incident.pluginName)}</span>` : '<span class="name">未定位插件</span>'
  const resolution = recoveryResolutionLabels[incident.resolution] ?? '待处理'
  const actions = incident.pluginName
    ? `<button type="button" class="item-action update" data-reenable-plugin="${escapeHtml(incident.pluginName)}">重新启用</button><button type="button" class="item-action danger" data-recovery-remove="${escapeHtml(incident.pluginName)}">卸载</button>`
    : ''
  const details = incident.technicalDetails
    ? `<details class="incident-details"><summary>技术详情</summary><pre>${escapeHtml(incident.technicalDetails)}</pre></details>`
    : ''
  return `<article class="recovery-item"><div><div class="name-row">${plugin}<span class="badge inactive">${escapeHtml(resolution)}</span></div><p class="description">${escapeHtml(incident.summary ?? '插件启动失败')}</p><p class="recovery-time">${escapeHtml(incident.createdAt ?? '')}</p>${details}</div><div class="item-actions">${actions}</div></article>`
}

function snapshotMarkup(snapshot) {
  return `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(snapshot.label ?? 'Profile 配置')}</span><span class="badge">${escapeHtml(snapshot.kind ?? 'snapshot')}</span></div><p class="description">${escapeHtml(snapshot.createdAt ?? '')}</p></div><button type="button" class="item-action update" data-restore-snapshot="${escapeHtml(snapshot.id)}">恢复并重启</button></article>`
}

const networkSurfaceLabels = Object.freeze({
  api: '模型 API',
  update: '应用更新',
  market: '社区目录',
  pluginRegistry: 'NPM 清单',
  pluginInstaller: '插件安装子进程',
})

const networkStatusLabels = Object.freeze({
  reachable: '可连接',
  blocked: '不可连接',
  'not-probed': '未探测',
})

const networkReasonLabels = Object.freeze({
  'proxy-authentication-required': '代理需要认证',
  timeout: '检查超时，连接已重置',
  'dns-failed': 'DNS 解析失败',
  unreachable: '连接失败',
  'endpoint-http-error': '目标返回异常状态',
  'official-provider-endpoint-not-exposed': '官方 Provider 未向 Desktop 暴露当前 API 探测端点',
  'pnpm-child-runs-only-during-user-install': '仅在用户确认安装时启动，不执行额外安装探测',
  'pnpm-proxy-transport-unverified': '当前代理模式无法映射到 pnpm 子进程',
})

function networkDiagnosticMarkup(key, result) {
  const connectivity = result?.connectivity ?? {}
  const status = networkStatusLabels[connectivity.status] ?? '未知'
  const reason = networkReasonLabels[connectivity.reason]
  const elapsed = Number.isFinite(connectivity.elapsedMs) ? `，${Math.max(0, Math.round(connectivity.elapsedMs))} ms` : ''
  const configuration = result?.configuration?.summary ?? '未提供配置摘要'
  return `<article class="item"><div><div class="name-row"><span class="name">${escapeHtml(networkSurfaceLabels[key] ?? key)}</span><span class="badge${connectivity.status === 'blocked' ? ' inactive' : ''}">${escapeHtml(status)}</span></div><p class="description">${escapeHtml(`${reason ?? '检查完成'}${elapsed}`)}</p><p class="recovery-time">${escapeHtml(configuration)}</p></div></article>`
}

function renderNetworkDiagnostics(results) {
  networkDiagnosticResults.innerHTML = Object.entries(networkSurfaceLabels)
    .map(([key]) => networkDiagnosticMarkup(key, results?.[key]))
    .join('')
}

async function refreshRecovery() {
  const state = await window.dshDesktop.getPluginRecoveryState()
  recoveryCount.textContent = state.incidents.length
  recoveryCount.hidden = state.incidents.length === 0
  recoveryMode.dataset.safe = String(state.safeMode)
  const baselineQuarantineAvailable = state.baselineQuarantineAvailable === true
  recoveryModeLabel.textContent = !state.safeMode
    ? '正常模式'
    : baselineQuarantineAvailable
      ? '桌面基线模式，已隔离无法识别的用户加载配置'
      : '检测到旧版本留下的插件停用状态'
  restoreSafeMode.hidden = !state.safeMode
  restoreSafeMode.textContent = baselineQuarantineAvailable
    ? '恢复原始加载配置并重启'
    : state.disabledPlugins.length > 0
    ? `恢复全部（${state.disabledPlugins.length}）并重启`
    : '恢复历史停用插件并重启'
  recoveryIncidents.innerHTML = state.incidents.length
    ? state.incidents.map(incidentMarkup).join('')
    : '<p class="empty">没有记录到插件启动故障</p>'
  recoverySnapshots.innerHTML = state.snapshots.length
    ? state.snapshots.map(snapshotMarkup).join('')
    : '<p class="empty">启动成功后会在这里保存最近三份可用配置</p>'
  document.querySelector('#plugin-environment-repair').hidden = !pluginEnvironmentRepairPresentation(state).visible
}

function renderQqBot(status, eventType) {
  const bound = Boolean(status?.bound)
  const binding = Boolean(status?.binding)
  const pending = Boolean(status?.pending) || eventType === 'saving' || eventType === 'restarting'
  qqBotUnbound.hidden = bound || binding || pending
  qqBotScan.hidden = !binding
  qqBotBound.hidden = !bound
  qqBotCard.dataset.state = eventType === 'error' ? 'error' : bound ? 'bound' : binding || pending ? 'binding' : 'unbound'
  qqBotStateLabel.textContent = bound
    ? (eventType === 'restarting' ? '正在重启' : '已绑定')
    : binding
      ? (status.qrImage ? '等待扫码' : '获取二维码')
      : eventType === 'saving' ? '正在保存' : eventType === 'restarting' ? '正在重启' : eventType === 'error' ? '绑定失败' : '未绑定'
  qqBotAppId.textContent = status?.appId ?? '--'
  qqBotQr.hidden = !status?.qrImage
  qqBotQrWait.hidden = Boolean(status?.qrImage)
  if (status?.qrImage) qqBotQr.src = status.qrImage
  else qqBotQr.removeAttribute('src')
}

async function refresh() {
  try {
    const [inventory] = await Promise.all([
      window.dshDesktop.listExtensions(),
      refreshRecovery(),
    ])
    pluginCount.textContent = inventory.plugins.length
    skillCount.textContent = inventory.skills.length
    renderQqBot(inventory.qqbot)
    renderLegacyPluginRestore(inventory.legacyPluginRestore)
    installedMarketReferences = new Set(inventory.plugins.flatMap((plugin) => [plugin.name, plugin.requested].filter(Boolean)))
    communityPluginList.innerHTML = inventory.communityPlugins?.length
      ? inventory.communityPlugins.map(communityPluginMarkup).join('')
      : '<p class="empty">暂无社区推荐</p>'
    renderPlugins(inventory.plugins)
    renderNativePlugins(inventory.plugins)
    skillList.innerHTML = inventory.skills.length ? inventory.skills.map(skillMarkup).join('') : '<p class="empty">尚未发现技能</p>'
    installedSkillNames = new Set(inventory.skills.map(skill => skill.name).filter(Boolean))
    if (bundledWorkPackCatalog.length) renderBundledWorkPacksList()
    else void loadBundledWorkPacks()
    renderMarket()
    if (extensionOperations.busy) setOperationBusy(true)
  } catch (error) {
    notify(error.message, true)
  }
}

function renderPlugins(plugins) {
  cachedPlugins = plugins
  const communityPlugins = filterInstalledPlugins(plugins)
  const query = pluginSearch.value
  const visiblePlugins = filterInstalledPlugins(plugins, query)
  const empty = pluginEmptyPresentation({ installedCount: communityPlugins.length, query })
  pluginCount.textContent = communityPlugins.length
  pluginList.innerHTML = visiblePlugins.length
    ? visiblePlugins.map(pluginMarkup).join('')
    : `<div class="plugin-empty"><strong>${escapeHtml(empty.title)}</strong><p>${escapeHtml(empty.description)}</p>${empty.action ? `<button type="button" class="primary" data-open-discover>${escapeHtml(empty.action)}</button>` : ''}</div>`
  const available = communityPlugins.filter((plugin) => plugin.updateAvailable && !plugin.updateBlocked)
  pluginUpdateSummary.hidden = available.length === 0
  pluginUpdateSummaryText.textContent = `${available.length} 个插件有更新`
  updateAllPluginsButton.dataset.updateNames = available.map((plugin) => plugin.name).join('\n')
  if (activePluginName) {
    const active = communityPlugins.find((plugin) => plugin.name === activePluginName)
    if (active) pluginDetail.innerHTML = pluginDetailMarkup(active)
    else closePluginDetail()
  }
  if (extensionOperations.busy) setOperationBusy(true)
}

function openPluginDetail(name) {
  const plugin = cachedPlugins.find((item) => item.name === name && !item.builtIn)
  if (!plugin) return
  activePluginName = name
  pluginDetail.innerHTML = pluginDetailMarkup(plugin)
  pluginList.hidden = true
  pluginSearch.closest('label').hidden = true
  pluginUpdateSummary.hidden = true
  document.querySelector('#install-plugin').hidden = true
  document.querySelector('.plugin-tools').hidden = true
  pluginDetail.hidden = false
  pluginDetail.querySelector('[data-close-plugin-detail]')?.focus()
}

function closePluginDetail() {
  activePluginName = undefined
  pluginDetail.hidden = true
  pluginDetail.replaceChildren()
  pluginList.hidden = false
  pluginSearch.closest('label').hidden = false
  document.querySelector('#install-plugin').hidden = false
  document.querySelector('.plugin-tools').hidden = false
  renderPlugins(cachedPlugins)
  pluginSearch.focus()
}

async function updatePluginBatch(plugins, { allowUnknown = false } = {}) {
  if (plugins.length === 0) return undefined
  return extensionOperations.run(async () => {
    const result = await window.dshDesktop.installPluginBatch(
      plugins.map((plugin) => `${plugin.name}@${plugin.latestVersion}`),
      allowUnknown,
    )
    notify(plugins.length === 1 ? '插件已更新' : `${plugins.length} 个插件已更新`)
    await refresh()
    return result
  })
}

function checkPluginUpdates({ silent = false, skipAutoUpdate = false } = {}) {
  if (pluginUpdatePromise) return pluginUpdatePromise
  checkPluginUpdatesButton.disabled = true
  pluginUpdateState.textContent = '正在检查社区插件更新…'
  pluginUpdatePromise = (async () => {
    try {
      const plugins = await window.dshDesktop.checkPluginUpdates()
      renderPlugins(plugins)
      const available = plugins.filter((plugin) => plugin.updateAvailable).length
      pluginUpdateState.textContent = available > 0
        ? `发现 ${available} 个社区插件更新；不兼容版本已拦截。`
        : '社区插件已检查；内置插件随 Desktop 更新。'
      if (!silent) notify(available > 0 ? `发现 ${available} 个插件更新` : '插件已是最新状态')
      const automatic = plugins.filter((plugin) => plugin.updateAvailable && plugin.updateCompatibility?.status === 'compatible')
      if (!skipAutoUpdate && pluginSettings.autoUpdate && automatic.length > 0) {
        pluginUpdateState.textContent = `正在安全更新 ${automatic.length} 个插件…`
        await updatePluginBatch(automatic)
      }
    } catch (error) {
      pluginUpdateState.textContent = '插件更新源暂时不可用，已安装版本未改变。'
      if (!silent) notify(error.message, true)
    } finally {
      pluginUpdatePromise = undefined
      checkPluginUpdatesButton.disabled = extensionOperations.busy
    }
  })()
  return pluginUpdatePromise
}

pluginSearch.addEventListener('input', () => renderPlugins(cachedPlugins))

updateAllPluginsButton.addEventListener('click', async () => {
  const names = new Set(updateAllPluginsButton.dataset.updateNames?.split('\n').filter(Boolean) ?? [])
  const plugins = cachedPlugins.filter((plugin) => names.has(plugin.name) && plugin.updateAvailable && !plugin.updateBlocked)
  const unknown = plugins.some((plugin) => plugin.updateCompatibility?.status === 'unknown')
  if (unknown && !await confirmUnknownCompatibility('所有更新会作为一个整体应用；任何一项失败都会保留当前版本。')) return
  try {
    await updatePluginBatch(plugins, { allowUnknown: unknown })
    await checkPluginUpdates({ silent: true, skipAutoUpdate: true })
  } catch (error) {
    await showPluginFailure(error, '插件更新失败')
  }
})

for (const [id, key] of [
  ['plugin-auto-update', 'autoUpdate'],
  ['plugin-ask-unknown', 'askUnknown'],
  ['plugin-developer-mode', 'developerMode'],
]) {
  document.querySelector(`#${id}`).addEventListener('change', (event) => {
    pluginSettings[key] = event.currentTarget.checked
    savePluginSettings()
  })
}
syncPluginSettings()

document.querySelector('#repair-plugin-environment').addEventListener('click', () => {
  document.querySelector('#reset-profile-env').click()
})
document.querySelector('#developer-runtime-info').addEventListener('click', async () => {
  try {
    const info = await window.dshDesktop.getInfo()
    document.querySelector('#developer-result').textContent = `Desktop ${info?.version ?? '未知'} · Runtime ${info?.runtimeVersion ?? info?.runtime ?? '由 Desktop 管理'}`
  } catch (error) {
    document.querySelector('#developer-result').textContent = normalizedErrorMessage(error)
  }
})
document.querySelector('#developer-export-diagnostics').addEventListener('click', () => {
  document.querySelector('#export-diagnostics').click()
})
document.querySelector('#developer-open-profile').addEventListener('click', async () => {
  try { await window.dshDesktop.openProfileDirectory() } catch (error) { await showPluginFailure(error, '无法打开依赖环境') }
})
document.querySelector('#developer-open-logs').addEventListener('click', async () => {
  try { await window.dshDesktop.openLogs() } catch (error) { await showPluginFailure(error, '无法打开日志') }
})
document.querySelector('#developer-copy-environment').addEventListener('click', async () => {
  try {
    const info = await window.dshDesktop.getInfo()
    const payload = JSON.stringify({
      desktopVersion: info?.version,
      runtimeVersion: info?.runtimeVersion ?? info?.runtime,
      platform: info?.platform,
    }, null, 2)
    if (typeof window !== 'undefined' && typeof window.dshDesktop?.copyText === 'function') {
      await window.dshDesktop.copyText(payload)
    } else if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(payload)
      } catch (error) {
        if (typeof document === 'undefined' || typeof document.execCommand !== 'function') throw error
        const textarea = document.createElement('textarea')
        textarea.value = payload
        textarea.style.position = 'fixed'
        textarea.style.left = '-9999px'
        textarea.style.top = '-9999px'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        try {
          textarea.focus()
          textarea.select()
          document.execCommand('copy')
        } finally {
          textarea.remove()
        }
      }
    }
    notify('环境信息已复制')
  } catch (error) {
    await showPluginFailure(error, '复制环境信息失败')
  }
})

document.querySelector('#qqbot-bind').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      renderQqBot(await window.dshDesktop.startQqBotBinding())
    } catch (error) {
      notify(error.message, true)
    }
  })
})

document.querySelector('#qqbot-cancel').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      renderQqBot(await window.dshDesktop.cancelQqBotBinding())
    } catch (error) {
      notify(error.message, true)
    }
  })
})

document.querySelector('#qqbot-unbind').addEventListener('click', () => {
  if (!window.confirm('解除 QQ 机器人绑定并清除本机加密凭据？')) return
  void extensionOperations.run(async () => {
    try {
      renderQqBot({ bound: false, binding: false }, 'restarting')
      renderQqBot(await window.dshDesktop.unbindQqBot())
      notify('QQ 机器人已解绑，DSH 已重启')
    } catch (error) {
      notify(error.message, true)
      await refresh()
    }
  })
})

const removeQqBotEventListener = window.dshDesktop.onQqBotEvent((payload) => {
  renderQqBot(payload.status, payload.type)
  if (payload.type === 'bound') notify('QQ 机器人绑定成功，DSH 已重启')
  if (payload.type === 'error') notify(payload.error ?? 'QQ 机器人绑定失败', true)
})
const removeProgressListener = window.dshDesktop.onExtensionProgress(renderProgress)

// Reuse the product's existing icon set across both navigation and catalog.
const navigationIcons = { 'control-center-tab': 'sliders', 'models-tab': 'cpu', 'value-mode-tab': 'cpu', 'personal-prompt-tab': 'user-check', 'describe-image-tab': 'image', 'usage-tab': 'gauge', 'sessions-tab': 'message', 'data-location-tab': 'hard-drive', 'agent-inbox-tab': 'inbox', 'llm-antigravity-tab': 'terminal', 'plugins-hub-tab': 'layout', 'skills-tab': 'sparkles', 'qqbot-tab': 'message', 'appearance-tab': 'palette', 'particle-theme-tab': 'palette', 'backup-tab': 'git-branch', 'recovery-tab': 'activity' }
for (const [id, icon] of Object.entries(navigationIcons)) document.querySelector(`#${id} .tab-title`)?.insertAdjacentHTML('afterbegin', nativeIconSvg(icon))
for (const destination of document.querySelectorAll('.dock-destination[data-destination-icon]')) {
  destination.insertAdjacentHTML('afterbegin', `<span class="dock-destination-icon" aria-hidden="true">${nativeIconSvg(destination.dataset.destinationIcon)}</span>`)
}
for (const capability of document.querySelectorAll('.dock-capability-card[data-capability-icon]')) {
  capability.insertAdjacentHTML('afterbegin', `<span class="dock-capability-icon" aria-hidden="true">${nativeIconSvg(capability.dataset.capabilityIcon)}</span>`)
}
for (const spotlight of document.querySelectorAll('.dock-relay-spotlight[data-spotlight-icon]')) {
  spotlight.insertAdjacentHTML('afterbegin', `<span class="dock-relay-spotlight-icon" aria-hidden="true">${nativeIconSvg(spotlight.dataset.spotlightIcon)}</span>`)
}
const tabs = Array.from(document.querySelectorAll('[data-tab]'))
let settingsRequest = 0
let navigationRequest = 0
let activeSettings
const groupTitles = {
  plugins: ['扩展能力', '插件'], skills: ['扩展能力', '技能中心'], qqbot: ['扩展能力', 'QQ 机器人'],
  'desktop-settings': ['拓展坞', '桌面设置'], appearance: ['拓展坞', '外观'], 'more-tools': ['拓展坞', '更多工具'],
  backup: ['维护与迁移', '备份与迁移'], recovery: ['维护与迁移', '诊断与恢复'],
}
async function activateTab(tab, focus = false, settingOverride, plugin, userAction = false, nativeDestination) {
  const navigation = ++navigationRequest
  const nativePage = nativeDestination ?? (settingOverride === 'prompt-customizer' ? undefined : settingOverride ?? tab.dataset.nativePage)
  if (Object.hasOwn(tab.dataset, 'nativeOnly')) {
    if (!userAction) return activateTab(document.getElementById('models-tab'), focus)
    try {
      if (await window.dshDesktop.openNativePage?.(nativePage)) return
    } catch (error) {
      if (navigation === navigationRequest) notify(error.message || '页面未能打开，请重试。', true)
      return
    }
    if (navigation === navigationRequest) notify('请打开桌面主窗口后重试。', true)
    return
  }
  if (userAction && tab.dataset.nativePage && nativePage && typeof window.dshDesktop.openNativePage === 'function') {
    try {
      if (await window.dshDesktop.openNativePage(nativePage)) return
    } catch (error) { notify(error.message || '页面未能打开，请重试。', true) }
    if (navigation !== navigationRequest) return
  }
  if ((settingOverride ?? tab.dataset.setting) === 'skill-market') {
    try {
      const status = await window.dshDesktop.getSkillMarketStatus()
      if (navigation !== navigationRequest) return
      if (status.enabled && status.available === false) throw new Error('技能市场配置已启用但服务不可用，请到「诊断与恢复」检查插件环境后重试。')
      if (!status.enabled) {
        if (!userAction) return activateTab(document.getElementById('skills-tab'), focus)
        tab.disabled = true
        notify('请阅读原生窗口中的技能市场启用说明。')
        const result = await window.dshDesktop.activateSkillMarket(status.revision)
        if (result.canceled) return
        if (!result.enabled) throw new Error('技能市场尚未启用，请刷新状态后重试。')
        if (navigation !== navigationRequest) return
      }
    } catch (error) {
      notify(`技能市场启用未完成或状态未知：${error.message || '请刷新后检查状态，再重试。'}`)
      if (!userAction && navigation === navigationRequest) return activateTab(document.getElementById('skills-tab'), focus)
      return
    } finally {
      tab.disabled = false
    }
  }
  try { localStorage.setItem('dsh-dock-tab', tab.id) } catch { /* storage may be unavailable */ }
  const request = ++settingsRequest
  const requestedSetting = settingOverride ?? tab.dataset.setting
  const setting = requestedSetting === 'relay' ? 'models' : requestedSetting
  activeSettings = setting ? { tab, setting, plugin } : undefined
  document.querySelector('#workspace-heading').hidden = Boolean(setting)
  document.querySelector('.content-toolbar').hidden = Boolean(setting) || ['plugins-home', 'settings-home'].includes(tab.dataset.tab)
  const searchActive = Boolean(document.querySelector('#dock-search')?.value.trim())
  for (const nav of document.querySelectorAll('.settings-sidebar > nav')) {
    nav.hidden = searchActive || Boolean(nav.dataset.tabGroup && nav.dataset.tabGroup !== tab.dataset.group)
  }
  const storageLocations = document.querySelector('#desktop-storage-locations')
  if (storageLocations) storageLocations.hidden = tab.dataset.group !== 'desktop-settings'
  const [group, title] = groupTitles[tab.dataset.group] ?? ['', '']
  const tabTitleClone = (tab.querySelector('.tab-title') ?? tab).cloneNode(true)
  tabTitleClone.querySelectorAll?.('small, svg').forEach(el => el.remove())
  const leafTitle = tabTitleClone.textContent?.trim() || title
  const isHomePanel = ['plugins-home', 'settings-home'].includes(tab.dataset.tab) || tab.id === 'skills-tab'
  document.querySelector('#workspace-breadcrumb').textContent = isHomePanel ? '' : (title || group)
  document.querySelector('#workspace-title').textContent = isHomePanel ? title : leafTitle
  const subtitleEl = document.querySelector('#workspace-subtitle')
  if (subtitleEl) {
    const homeSubtitles = {
      'plugins-home': '管理已安装插件与创意工坊，或一键直达核心桌面能力',
      'settings-home': '按功能分组配置模型策略、工作偏好、审批与数据备份',
    }
    const subtitle = homeSubtitles[tab.dataset.tab] ?? ''
    subtitleEl.textContent = subtitle
    subtitleEl.hidden = !subtitle
  }
  document.querySelector('main').scrollTop = 0
  try { localStorage.setItem('dsh-dock-setting', setting ?? '') } catch { /* optional navigation state */ }
  const settingState = document.querySelector('#dock-settings-state')
  const settingRetry = document.querySelector('#dock-settings-retry')
  document.querySelector('#dock-settings').setAttribute('aria-labelledby', tab.id)
  settingState.textContent = '正在加载设置…'
  settingState.hidden = !setting
  settingRetry.hidden = true
  const applyPanels = () => {
    for (const panel of document.querySelectorAll('.panel')) {
      const active = panel.id === tab.dataset.tab
      panel.hidden = !active
      panel.classList.toggle('active', active)
    }
    if ((tab.dataset.tab === 'work-packs' || tab.dataset.tab === 'presets') && typeof loadBundledWorkPacks === 'function') void loadBundledWorkPacks()
  }
  if (setting) applyPanels()
  else {
    delete document.body.dataset.dockSettingsViewVisible
    for (const panel of document.querySelectorAll('.panel')) {
      panel.hidden = true
      panel.classList.remove('active')
    }
  }
  void Promise.resolve().then(() => window.dshDesktop.selectDockSetting?.(setting ?? null, plugin)).then(() => {
    if (request !== settingsRequest) return
    settingState.hidden = true
    if (setting) document.body.dataset.dockSettingsViewVisible = 'true'
    else {
      delete document.body.dataset.dockSettingsViewVisible
      applyPanels()
    }
  }).catch(error => {
    if (request === settingsRequest) {
      delete document.body.dataset.dockSettingsViewVisible
      settingState.hidden = false
      settingState.textContent = error.message || '设置加载失败，请重试。'
      settingRetry.hidden = false
      if (!setting) applyPanels()
    }
  })
  for (const item of tabs) {
    const sidebarItem = item.closest('.settings-sidebar > nav:not([data-tab-group])')
    const exactSidebarDestination = sidebarItem && tabs.some((candidate) => {
      if (!candidate.closest('.settings-sidebar > nav:not([data-tab-group])')) return false
      return candidate.dataset.tab === tab.dataset.tab && (candidate.dataset.setting ?? '') === (tab.dataset.setting ?? '')
    })
    const active = sidebarItem
      ? (exactSidebarDestination
          ? item.dataset.tab === tab.dataset.tab && (item.dataset.setting ?? '') === (tab.dataset.setting ?? '')
          : item.dataset.group === tab.dataset.group)
      : item.dataset.tab === tab.dataset.tab && (item.dataset.setting ?? '') === (tab.dataset.setting ?? '')
    item.classList.toggle('active', active)
    item.setAttribute('aria-selected', String(active))
    item.tabIndex = active ? 0 : -1
  }
  if (focus) tab.focus()
  if (tab.dataset.tab === 'market') void refreshMarket()
}
document.querySelector('#dock-settings-retry').addEventListener('click', () => {
  if (activeSettings) {
    const { tab, setting, plugin } = activeSettings
    activateTab(tab, false, setting, plugin, true)
  }
})

for (const entry of document.querySelectorAll('[data-desktop-tool]')) {
  entry.addEventListener('click', async () => {
    entry.disabled = true
    try { await window.dshDesktop.openDesktopTool(entry.dataset.desktopTool) }
    catch (error) { notify(error.message || '工具未能打开，请重试。', true) }
    finally { entry.disabled = false }
  })
}

for (const tab of tabs) {
  tab.addEventListener('click', () => { activateTab(tab, false, undefined, undefined, true) })
  tab.addEventListener('keydown', (event) => {
    const peers = [...tab.closest('[role="tablist"]').querySelectorAll('[data-tab]')]
    const index = peers.indexOf(tab)
    let nextIndex
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % peers.length
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = (index - 1 + peers.length) % peers.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = peers.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    activateTab(peers[nextIndex], true, undefined, undefined, true)
  })
}
for (const button of document.querySelectorAll('[data-open-dock-tab], [data-open-legacy-dock-tab]')) {
  button.addEventListener('click', () => {
    const target = document.getElementById(button.dataset.openDockTab ?? button.dataset.openLegacyDockTab)
    if (!target) return
    if (target.dataset.desktopTool) {
      target.click()
      return
    }
    const scrollTargetId = button.dataset.scrollTarget
    void Promise.resolve(activateTab(target, true, undefined, undefined, button.hasAttribute('data-open-dock-tab'), button.dataset.nativeDestination)).then(() => {
      if (!scrollTargetId) return
      setTimeout(() => {
        document.getElementById(scrollTargetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 80)
    })
  })
}
const searchEntries = [
  ['社区工作包', '工作包 场景工作包 开发者 办公 学习研究 内容创作 发布前变更审阅 费用明细核对 来源证据笔记 可发布内容审稿 操作剧本 小应用 模板 场景', 'work-packs-tab'],
  ['本机成长中心', '成长 成长中心 本机成长概览 成长报告 复盘 记忆复盘 任务复盘 技能草案 30天 趋势 失败归因', 'personal-prompt-tab', 'personal-prompt'],
  ['皮肤与壁纸', '外观 试穿 配色 背景 Wallpaper 主题 15套皮肤 赛博 二次元', 'skins-page-tab'],
  ['模型与能力', '模型目录 图片输入 推理档位 供应商 bai 中转站 连接聚合中转 聚合模型中转 聚合中转 Model Relay Claude GPT Gemini DeepSeek 一键接入 一键登录 登录 账号 充值 API Key Codex ChatGPT 启用 停用 模型接入', 'models-page-tab'],
  ['用量与余额', '统计 token 额度 套餐 费用 供应商 缓存命中 消费 省流 对话缓存 重复操作防护 死循环 效率 委派费用', 'usage-tab'],
  ['会话管理', '聊天历史 搜索 归档 恢复 清理 检查点 导出 回放', 'sessions-tab'],
  ['共享浏览器', '独立组件 下载 取消 重试 浏览器权限 网页抓取', 'shared-browser-tab'],
  ['ningbaiuse', '智能操控 Smart Control Browser Use Computer Use 浏览器 电脑 Playwright Cua 网页操控 填表', 'control-page-tab'],
  ['Windows 桌面操控', 'Windows-MCP Win Control 桌面自动化 截屏 工具门控 窗口操控', 'win-control-tab'],
  ['nbfast', 'fastops fast-ops Fast Ops 省 Token 省token 批量操作 Token-Efficient Batch Toolkit 批量读取 搜索 CAS 编辑 表格 结果缓存 仓库地图 代码大纲', 'fast-ops-tab'],
  ['IM 远程通道中心', 'IM Hub 飞书 钉钉 企业微信 企微 Webhook 双端审批 通知 手机远程', 'im-hub-tab'],
  ['团队功能开关', 'Agent Team 协作 多智能体 团队', 'agent-team-tab'],
  ['任务看板', '任务 管理 进度 Task Board Kanban 定时 自动化 工作流 自动工作流 主动工作流 文件监听 网页监控 联动触发 验收 复盘 Pilot', 'task-board-tool'],
  ['SSH 远程开发', '服务器 连接 终端 Remote 主机 OpenSSH', 'ssh-tool'],
  ['模型高级 (Value Mode)', '模型协作 性价比模式 Value Mode 主控 执行模型 成本 策略 提示词定制', 'value-mode-tab'],
  ['回复偏好', '个人偏好 Prompt 提示词 全局 工作区 办公模式 专业模式', 'personal-prompt-tab', 'personal-prompt'],
  ['记忆', '个人偏好 本地记忆 待确认建议 全局 项目 会话 Memory 知识库 复盘', 'personal-prompt-tab', 'memory'],
  ['图像理解', '视觉模型 图片 端点 截屏 框选截图 扫描 PDF', 'describe-image-tab'],
  ['已安装插件', '社区扩展 更新 卸载 本地目录 办公连接器 隐私防护 私人小应用', 'plugins-tab'],
  ['创意工坊', '创意工坊 插件市场 社区 群友作品 发现', 'market-tab'],
  ['插件设置', '自动更新 未知兼容 开发者 内置能力 维护', 'plugin-settings-tab'],
  ['插件自带配置', '插件选项 参数 原生设置 隐私 桌宠 鲸鱼 桌面宠物 大肥鱼 鲸屿 捉虫 图鉴 衣橱 3D 工作室 智能下一句', 'plugin-options-tab'],
  ['本地技能', '技能中心 导入技能 Skill 工作包', 'skills-local-tab'],
  ['技能市场', 'Skills MCP Hooks 套件 来源', 'skill-market-tab'],
  ['QQ 机器人', '绑定 扫码 私聊 群聊', 'qqbot-tab'],
  ['外观与动效', '鲸鱼粒子 主题 粒子背景 动效', 'particle-theme-tab'],
  ['环境预设', '备份与迁移 导入 导出 Preset dshpack 场景套装 社区工作包', 'presets-tab'],
  ['对话导入', 'Claude Codex 历史 导入', 'conversation-tab'],
  ['旧配置迁移', 'Web Profile 网页版 迁移 旧配置', 'migration-tab'],
  ['诊断与恢复', '故障 隔离 网络 检查 重置 快照 隐私自检', 'recovery-tab'],
  ['数据目录迁移', '迁移 数据目录 缓存 磁盘 Data Location', 'data-location-tab'],
  ['审批收件箱', '多 Agent 待审批 工具调用 Git Diff 工作区变更 Approval Inbox 任务动态', 'agent-inbox-tab'],
  ['Antigravity CLI (Gemini)', '模型 Google Gemini 订阅 agy 供应商 本地助手', 'llm-antigravity-tab'],
  ['截屏快捷键', '框选截屏 截图 全局快捷键 自定义快捷键 Alt+Shift+S Alt+X F1 shortcut screenshot', 'models-tab', undefined, 'desktop-shortcuts-section'],
  ['存储位置', '程序目录 安装路径 数据 缓存 文件夹', 'desktop-storage-locations'],
]
const dockSearch = document.querySelector('#dock-search')
const searchResults = document.querySelector('#dock-search-results')
const searchItems = document.querySelector('#dock-search-items')
const searchStatus = document.querySelector('#dock-search-status')
function syncFeatureSearchNavigation() {
  const group = document.querySelector('.settings-sidebar > nav:not([data-tab-group]) [data-group][aria-selected="true"]')?.dataset.group
  for (const nav of document.querySelectorAll('.settings-sidebar > nav')) {
    nav.hidden = Boolean(dockSearch.value.trim()) || Boolean(nav.dataset.tabGroup && nav.dataset.tabGroup !== group)
  }
}
function resetFeatureSearch() {
  dockSearch.value = ''
  renderFeatureSearch()
}

function searchRank(title, keywords, query, terms) {
  if (title === query) return 0
  if (title.startsWith(query)) return 1
  if (keywords.split(/\s+/u).includes(query)) return 1.5
  if (title.includes(query)) return 2
  if (keywords.includes(query)) return 3
  if (terms.every(term => title.includes(term) || keywords.includes(term))) return 4
  return Infinity
}

function renderFeatureSearch() {
  const query = dockSearch.value.normalize('NFKC').trim().toLowerCase()
  searchItems.replaceChildren()
  searchStatus.textContent = ''
  searchResults.hidden = !query
  syncFeatureSearchNavigation()
  if (!query) return
  const terms = query.split(/\s+/u)
  const matches = []
  for (const [title, aliases, id, setting, scrollTargetId] of searchEntries) {
    const target = document.getElementById(id)
    if (!target) continue
    const group = target.dataset.group ?? target.closest('[data-tab-group]')?.dataset.tabGroup ?? 'desktop-settings'
    const path = setting === 'memory'
      ? `${groupTitles[group][1]} › 个人偏好`
      : groupTitles[group][1]
    const score = searchRank(title.toLowerCase(), `${path} ${aliases}`.toLowerCase(), query, terms)
    if (Number.isFinite(score)) matches.push({ title, id, setting, scrollTargetId, target, path, score })
  }
  matches.sort((left, right) => left.score - right.score)
  for (const { title, id, setting, scrollTargetId, target, path } of matches) {
    const button = document.createElement('button')
    button.type = 'button'
    const label = document.createElement('span')
    label.id = `dock-result-${id}-${setting ?? scrollTargetId ?? 'page'}`
    label.textContent = title
    const location = document.createElement('small')
    location.id = `${label.id}-location`
    location.textContent = path
    button.setAttribute('aria-labelledby', label.id)
    button.setAttribute('aria-describedby', location.id)
    button.append(label, location)
    button.addEventListener('click', () => {
      if (target.disabled) return
      resetFeatureSearch()
      if (target.dataset.desktopTool) {
        dockSearch.focus()
        target.click()
      } else if (id === 'desktop-storage-locations') {
        activateTab(document.getElementById('models-tab'))
        target.open = true
        target.querySelector('summary')?.focus()
      } else {
        void Promise.resolve(activateTab(target, true, setting, undefined, true)).then(() => {
          if (!scrollTargetId) return
          setTimeout(() => {
            document.getElementById(scrollTargetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }, 80)
        })
      }
    })
    searchItems.append(button)
  }
  searchStatus.classList.toggle('sr-only', matches.length > 0)
  searchStatus.textContent = matches.length ? `找到 ${matches.length} 个结果` : '没有匹配的设置或工具'
}
dockSearch.addEventListener('input', renderFeatureSearch)
dockSearch.addEventListener('keydown', event => {
  if (searchResults.hidden || event.isComposing) return
  if (event.key === 'Escape') { event.preventDefault(); resetFeatureSearch() }
  if (event.key === 'ArrowDown') { event.preventDefault(); searchItems.firstElementChild?.focus() }
  if (event.key === 'Enter') { event.preventDefault(); searchItems.firstElementChild?.click() }
})
searchItems.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault()
    resetFeatureSearch()
    dockSearch.focus()
  }
  if (event.key === 'ArrowUp') { event.preventDefault(); (event.target.previousElementSibling ?? dockSearch).focus() }
  if (event.key === 'ArrowDown') { event.preventDefault(); event.target.nextElementSibling?.focus() }
})

nativePluginGrid?.addEventListener('click', event => {
  const tool = event.target.closest('[data-open-native-tool]')
  if (tool) return openNativeSettings({ tool: tool.dataset.openNativeTool })
  const pluginOptions = event.target.closest('[data-open-native-plugin-options]')
  if (pluginOptions) {
    void openNativeSettings({ plugin: pluginOptions.dataset.openNativePluginOptions })
    return
  }
  const button = event.target.closest('[data-open-dock-setting]')
  if (!button) return
  void openNativeSettings({ setting: button.dataset.openDockSetting })
})

nativePluginGrid?.closest('details')?.addEventListener('toggle', () => renderNativePlugins())
nativeSearch?.addEventListener('input', () => {
  renderNativePlugins()
})

document.querySelectorAll('.native-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.native-chip').forEach((c) => c.classList.remove('active'))
    chip.classList.add('active')
    currentNativeCategory = chip.dataset.nativeCategory || 'all'
    renderNativePlugins()
  })
})

const removeNavigationListener = window.dshDesktop.onExtensionNavigate((payload) => {
  if (payload?.setting === 'prompt-customizer') {
    resetFeatureSearch()
    void activateTab(document.getElementById('value-mode-tab'), false, 'prompt-customizer')
    return
  }
  if (payload?.setting === 'agent-inbox') {
    resetFeatureSearch()
    void activateTab(document.getElementById('agent-inbox-tab'), true, 'agent-inbox', undefined, true)
    return
  }
  if (['control-center', 'win-control', 'fast-ops', 'im-hub', 'value-mode', 'models', 'usage', 'plugin-options'].includes(payload?.setting)) {
    const tab = tabs.find(item => item.dataset.setting === payload.setting)
    if (!tab) return
    resetFeatureSearch()
    void activateTab(tab, payload.setting === 'plugin-options', undefined, payload.plugin)
    return
  }
  const tab = tabs.find((item) => item.dataset.tab === payload?.tab)
  if (tab) {
    resetFeatureSearch()
    activateTab(tab)
  }
})
const removePresetPreviewListener = window.dshDesktop.onPresetPreview((plan) => {
  const tab = tabs.find((item) => item.dataset.tab === 'presets')
  if (tab) activateTab(tab)
  renderPresetPlan(plan)
})
const removePluginPrefillListener = window.dshDesktop.onPluginInstallPrefill?.((payload) => {
  const spec = typeof payload?.spec === 'string' ? payload.spec : ''
  if (spec === '' || spec.length > 2_048) return
  const tab = tabs.find((item) => item.dataset.tab === 'plugins')
  if (tab) activateTab(tab)
  const input = document.querySelector('#plugin-spec')
  document.querySelector('#install-plugin').open = true
  input.value = spec
  input.focus()
  notify('已从外部请求填入安装来源，请确认后点击「安装并重启」。')
})

async function confirmUnknownCompatibility(details) {
  if (pluginSettings.askUnknown === false) return false
  const presentation = compatibilityDialogPresentation('unknown')
  return showPluginDialog({
    ...presentation,
    details,
  })
}

async function confirmIncompatibleCompatibility(details) {
  const presentation = compatibilityDialogPresentation('incompatible')
  return showPluginDialog({
    ...presentation,
    details,
  })
}

function isUnknownCompatibilityError(error) {
  const message = normalizedErrorMessage(error)
  return error?.code === 'PLUGIN_COMPATIBILITY_CONFIRMATION_REQUIRED' || message.includes('无法确认兼容性')
}

function isIncompatibleCompatibilityError(error) {
  const message = normalizedErrorMessage(error)
  return error?.code === 'PLUGIN_INCOMPATIBLE'
    || message.includes('此插件暂不兼容')
    || message.includes('这个插件与当前版本不兼容')
    || message.includes('这个插件尚未适配当前版本')
}

async function installPluginWithAdmission(spec, { fullAccess = false, button = pluginInstallSubmit } = {}) {
  const originalLabel = button.textContent
  button.textContent = pluginInstallPresentation('installing').button
  button.setAttribute('aria-busy', 'true')
  pluginInstallState.hidden = true
  const preparingTimer = setTimeout(() => {
    pluginInstallState.textContent = pluginInstallPresentation('preparing').message
    pluginInstallState.hidden = false
  }, 1_200)
  const finishingTimer = setTimeout(() => {
    pluginInstallState.textContent = pluginInstallPresentation('finishing').message
    pluginInstallState.hidden = false
  }, 5_000)
  try {
    try {
      return await window.dshDesktop.installPlugin(spec, false, fullAccess, false)
    } catch (error) {
      if (isUnknownCompatibilityError(error)) {
        const approved = await confirmUnknownCompatibility(normalizedErrorMessage(error))
        if (!approved) return undefined
        return window.dshDesktop.installPlugin(spec, true, fullAccess, false)
      }
      if (isIncompatibleCompatibilityError(error)) {
        const approved = await confirmIncompatibleCompatibility(normalizedErrorMessage(error))
        if (!approved) return undefined
        return window.dshDesktop.installPlugin(spec, true, fullAccess, true)
      }
      throw error
    }
  } finally {
    clearTimeout(preparingTimer)
    clearTimeout(finishingTimer)
    button.textContent = originalLabel
    button.removeAttribute('aria-busy')
    pluginInstallState.hidden = true
  }
}

document.querySelector('#plugin-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.currentTarget
  const data = new FormData(form)
  const spec = String(data.get('spec') ?? '').trim()
  const fullAccess = data.get('fullAccess') === 'on'
  if (spec === '') return
  if (fullAccess) {
    const presentation = compatibilityDialogPresentation('full-access')
    const approved = await showPluginDialog({
      ...presentation,
    })
    if (!approved) return
  }
  pluginInstallSubmit.textContent = pluginInstallPresentation(extensionOperations.busy ? 'queued' : 'installing').button
  await extensionOperations.run(async () => {
    try {
      const result = await installPluginWithAdmission(spec, { fullAccess })
      if (!result) return
      notify('插件已安装')
      form.reset()
      await refresh()
    } catch (error) {
      await showPluginFailure(error)
    }
  })
})

window.addEventListener('beforeunload', () => {
  removeQqBotEventListener()
  removeProgressListener()
  removeNavigationListener()
  removePresetPreviewListener()
  removePluginPrefillListener?.()
}, { once: true })

document.querySelector('#plugins').addEventListener('click', async (event) => {
  const configurationButton = event.target.closest('[data-configure-plugin]')
  if (configurationButton) {
    activateTab(document.querySelector('#plugin-options-tab'), true, undefined, configurationButton.dataset.configurePlugin)
    return
  }
  const openButton = event.target.closest('[data-open-plugin]')
  if (openButton) {
    openPluginDetail(openButton.dataset.openPlugin)
    return
  }
  if (event.target.closest('[data-close-plugin-detail]')) {
    closePluginDetail()
    return
  }
  if (event.target.closest('[data-open-discover]')) {
    activateTab(document.querySelector('#market-tab'), true)
    return
  }
  const pluginSettingsButton = event.target.closest('[data-open-plugin-settings]')
  if (pluginSettingsButton) {
    try {
      const result = await window.dshDesktop.openPluginSettings(pluginSettingsButton.dataset.openPluginSettings)
      if (result?.opened !== true) notify('暂时无法打开插件设置，请返回主界面重试。', true)
    } catch (error) {
      notify(error?.message || '暂时无法打开插件设置，请返回主界面重试。', true)
    }
    return
  }
  const restartPluginButton = event.target.closest('[data-restart-plugin]')
  if (restartPluginButton) {
    await extensionOperations.run(async () => {
      try {
        await window.dshDesktop.restartRuntime()
        notify('插件已重新启动')
        await refresh()
      } catch (error) {
        await showPluginFailure(error, '插件重新启动失败')
      }
    })
    return
  }
  const disablePluginButton = event.target.closest('[data-disable-plugin]')
  if (disablePluginButton) {
    await extensionOperations.run(async () => {
      try {
        await window.dshDesktop.setPluginEnabled(disablePluginButton.dataset.disablePlugin, false)
        notify('插件已停用')
        await refresh()
      } catch (error) {
        await showPluginFailure(error, '插件停用失败')
      }
    })
    return
  }
  const copyDiagnosticsButton = event.target.closest('[data-copy-plugin-diagnostics]')
  if (copyDiagnosticsButton) {
    const plugin = cachedPlugins.find((item) => item.name === copyDiagnosticsButton.dataset.copyPluginDiagnostics)
    if (plugin) {
      const diagnostics = {
        plugin: plugin.name,
        version: plugin.version,
        status: plugin.status,
        compatibility: plugin.compatibility?.status,
        runtimeRange: plugin.advanced?.runtimeRange,
        attention: plugin.attention,
      }
      try {
        const payload = JSON.stringify(diagnostics, null, 2)
        if (typeof window !== 'undefined' && typeof window.dshDesktop?.copyText === 'function') {
          await window.dshDesktop.copyText(payload)
        } else if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(payload)
          } catch (error) {
            if (typeof document === 'undefined' || typeof document.execCommand !== 'function') throw error
            const textarea = document.createElement('textarea')
            textarea.value = payload
            textarea.style.position = 'fixed'
            textarea.style.left = '-9999px'
            textarea.style.top = '-9999px'
            textarea.style.opacity = '0'
            document.body.appendChild(textarea)
            try {
              textarea.focus()
              textarea.select()
              document.execCommand('copy')
            } finally {
              textarea.remove()
            }
          }
        }
        notify('诊断信息已复制')
      } catch (error) {
        await showPluginFailure(error, '复制诊断信息失败')
      }
    }
    return
  }
  const updateButton = event.target.closest('[data-update-plugin]')
  if (updateButton) {
    const allowUnknown = updateButton.dataset.updateCompatibility === 'unknown'
    if (allowUnknown && !await confirmUnknownCompatibility('更新失败时，当前版本会继续保留。')) return
    const updated = await extensionOperations.run(async () => {
      try {
        const result = await window.dshDesktop.updatePlugin(updateButton.dataset.updatePlugin, allowUnknown)
        notify(`${result.name} 已更新`)
        await refresh()
        return true
      } catch (error) {
        await showPluginFailure(error, '插件更新失败')
        await refresh()
        return false
      }
    })
    // An existing check can be waiting for automatic updates on this queue.
    // Release the manual operation before joining that check.
    if (updated) await checkPluginUpdates({ silent: true, skipAutoUpdate: true })
    return
  }
  const button = event.target.closest('[data-remove-plugin]')
  if (!button) return
  const approved = await showPluginDialog({
    title: '卸载插件？',
    description: '插件代码会被移除，聊天、设置和个人数据不会受影响。',
    confirmLabel: '卸载',
  })
  if (!approved) return
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.removePlugin(button.dataset.removePlugin)
      notify('插件已卸载')
      activePluginName = undefined
      await refresh()
    } catch (error) {
      await showPluginFailure(error, '插件卸载失败')
    }
  })
})

document.querySelector('#plugins').addEventListener('change', async (event) => {
  const toggle = event.target.closest('[data-toggle-plugin]')
  if (!toggle) return
  const enabled = toggle.checked
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.setPluginEnabled(toggle.dataset.togglePlugin, enabled)
      notify(enabled ? '插件已启用' : '插件已停用')
      await refresh()
    } catch (error) {
      toggle.checked = !enabled
      await showPluginFailure(error, enabled ? '插件启用失败' : '插件停用失败')
    }
  })
})

communityPluginList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-open-community-plugin]')
  if (!button) return
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.openCommunityPlugin(button.dataset.openCommunityPlugin)
    } catch (error) {
      notify(error.message, true)
    }
  })
})

for (const control of [marketQuery, marketCategory, marketSort]) {
  control.addEventListener(control === marketQuery ? 'input' : 'change', () => {
    marketPage = 1
    renderMarket()
  })
}
marketPrevious.addEventListener('click', () => {
  if (!marketView || marketView.page <= 1) return
  marketPage = marketView.page - 1
  renderMarket()
  document.querySelector('#market').scrollIntoView({ block: 'start', behavior: 'smooth' })
})
marketNext.addEventListener('click', () => {
  if (!marketView || marketView.page >= marketView.pages) return
  marketPage = marketView.page + 1
  renderMarket()
  document.querySelector('#market').scrollIntoView({ block: 'start', behavior: 'smooth' })
})
marketReloadButton.addEventListener('click', () => {
  void refreshMarket({ force: true })
})
marketList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-install-market-plugin]')
  if (!button) return
  const pluginId = button.dataset.installMarketPlugin
  if (!pluginId) return
  await extensionOperations.run(async () => {
    const plugin = marketCatalog?.plugins.find((candidate) => candidate.id === pluginId)
    marketInstallPhases.set(pluginId, 'installing')
    renderMarket()
    marketResultState.textContent = `正在安装 ${plugin?.displayName ?? '插件'}，首次构建可能需要一些时间`
    try {
      let result
      try {
        result = await window.dshDesktop.installMarketPlugin(pluginId, false)
      } catch (error) {
        if (!isIncompatibleCompatibilityError(error)) throw error
        const approved = await confirmIncompatibleCompatibility(normalizedErrorMessage(error))
        if (!approved) {
          marketInstallPhases.delete(pluginId)
          renderMarket()
          marketResultState.textContent = '已取消风险安装，原插件环境没有改变'
          return
        }
        result = await window.dshDesktop.installMarketPlugin(pluginId, true)
      }
      marketInstallPhases.delete(pluginId)
      installedMarketReferences.add(pluginId)
      if (plugin) {
        for (const value of [plugin.name, plugin.npm, plugin.displayName, plugin.installSpec]) {
          if (value) installedMarketReferences.add(value)
        }
      }
      notify(`${result.name} 已安装，DSH 已重启`)
      showActivation(`${result.name} 已安装并通过启动检查，无需再次重启。`, { mode: 'refresh' })
      await refresh()
    } catch (error) {
      const message = normalizedErrorMessage(error)
      if (message.includes('was not approved')) marketInstallPhases.delete(pluginId)
      else marketInstallPhases.set(pluginId, 'error')
      renderMarket()
      await refreshMarket().catch(() => {})
      if (message.includes('was not approved')) notify('已取消安装')
      else if (message.startsWith('[PLUGIN_ENVIRONMENT_REPAIR_REQUIRED] ')) {
        const detail = message.slice('[PLUGIN_ENVIRONMENT_REPAIR_REQUIRED] '.length)
        const openRecovery = () => document.getElementById('recovery-tab').click()
        const recoveryButton = document.createElement('button')
        recoveryButton.type = 'button'
        recoveryButton.className = 'market-reload'
        recoveryButton.textContent = '诊断与恢复'
        recoveryButton.addEventListener('click', openRecovery)
        marketResultState.replaceChildren(detail, ' ', recoveryButton)
        notify(detail, true, { label: '诊断与恢复', run: openRecovery })
      } else notify(message, true)
    }
  })
})

legacyPluginRestoreList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-restore-legacy-git]')
  if (!button) return
  await extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.restoreLegacyGitPlugin(button.dataset.restoreLegacyGit)
      notify(`${result.name} 已恢复`)
      await refresh()
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), true)
      await refresh()
    }
  })
})

skillList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-open-skill]')
  if (!button) return
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.openSkill(button.dataset.openSkill)
    } catch (error) {
      notify(error.message, true)
    }
  })
})

recoveryIncidents.addEventListener('click', async (event) => {
  const enableButton = event.target.closest('[data-reenable-plugin]')
  if (enableButton) {
    await extensionOperations.run(async () => {
      try {
        await window.dshDesktop.setPluginEnabled(enableButton.dataset.reenablePlugin, true)
        notify(`${enableButton.dataset.reenablePlugin} 已重新启用，DSH 已重启`)
        await refresh()
      } catch (error) {
        notify(error.message, true)
      }
    })
    return
  }
  const removeButton = event.target.closest('[data-recovery-remove]')
  if (!removeButton) return
  if (!window.confirm(`卸载 ${removeButton.dataset.recoveryRemove}？聊天记录和个人设置不会被删除。`)) return
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.removePlugin(removeButton.dataset.recoveryRemove)
      notify(`${removeButton.dataset.recoveryRemove} 已卸载`)
      await refresh()
    } catch (error) {
      notify(error.message, true)
    }
  })
})

recoverySnapshots.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-restore-snapshot]')
  if (!button) return
  if (!window.confirm('恢复这份插件配置并重启 DSH？聊天记录和个人设置不会受影响。')) return
  await extensionOperations.run(async () => {
    try {
      await window.dshDesktop.restorePluginSnapshot(button.dataset.restoreSnapshot)
      notify('插件配置已恢复，DSH 已重启')
      await refresh()
    } catch (error) {
      notify(error.message, true)
    }
  })
})

restoreSafeMode.addEventListener('click', async () => {
  if (!window.confirm('恢复旧版本停用的全部插件并重启 DSH？')) return
  await extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.restoreDisabledPlugins()
      const count = result.restored?.length ?? 0
      notify(count > 0 ? `已恢复 ${count} 个插件，DSH 已重启` : '旧停用状态已清除，DSH 已重启')
      await refresh()
    } catch (error) {
      notify(error.message, true)
      await refresh()
    }
  })
})

document.querySelector('#export-diagnostics').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.exportPluginDiagnostics()
      if (!result.canceled) notify('插件诊断包已导出')
    } catch (error) {
      notify(error.message, true)
    }
  })
})

document.querySelector('#run-network-diagnostics').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    networkDiagnosticResults.innerHTML = '<p class="empty">正在逐项检查网络连通性</p>'
    try {
      renderNetworkDiagnostics(await window.dshDesktop.runNetworkDiagnostics())
      notify('网络连通性检查已完成')
    } catch (error) {
      networkDiagnosticResults.innerHTML = '<p class="empty">网络连通性检查未完成，请导出诊断包查看配置状态</p>'
      notify(error.message, true)
    }
  })
})

async function importLocalSkill(source) {
  await extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.importSkill(source)
      if (!result.canceled) {
        notify(`${result.skill.name} 已导入`)
        showActivation(`${result.skill.name} 已导入。技能 watcher 会自动加载，也可手动刷新确认。`, { mode: 'refresh' })
        await refresh()
      }
    } catch (error) {
      notify(error.message, true)
    }
  })
}
document.querySelector('#import-skill').addEventListener('click', () => importLocalSkill('directory'))
document.querySelector('#import-skill-draft').addEventListener('click', () => importLocalSkill('draft'))
document.querySelector('#open-skill-root').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      await window.dshDesktop.openSkillRoot()
    } catch (error) {
      notify(error.message, true)
    }
  })
})
document.querySelector('#open-conversation-import')?.addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      await window.dshDesktop.openConversationImport()
    } catch (error) {
      notify(error.message, true)
    }
  })
})
const legacyContextPrompt = document.querySelector('#legacy-context-prompt')
if (legacyContextPrompt) legacyContextPrompt.value = LEGACY_CONTEXT_SUMMARY_PROMPT
document.querySelector('#copy-legacy-context-prompt')?.addEventListener('click', async () => {
  if (!legacyContextPrompt) return
  try {
    await navigator.clipboard.writeText(legacyContextPrompt.value)
    notify('提示词已复制；请先审阅并脱敏旧会话，再手动发送给你信任的模型')
  } catch {
    legacyContextPrompt.focus()
    legacyContextPrompt.select()
    notify('自动复制失败，提示词已选中，请按 Ctrl+C 手动复制', true)
  }
})

document.querySelector('#reset-profile-env')?.addEventListener('click', async () => {
  await extensionOperations.run(async () => {
    for (;;) {
      try {
        const preview = await window.dshDesktop.previewProfileReset()
        const confirmed = await showPluginDialog({
          title: '修复插件环境？',
          description: '修复只会重建插件运行环境，不会删除聊天、设置、模型服务商、API 配置或个人数据。',
          details: `当前环境约 ${formatFileSize(preview.currentProfileBytes)}，所需可用空间 ${formatFileSize(preview.requiredFreeBytes)}。原环境会先安全备份。`,
          confirmLabel: '修复',
        })
        if (!confirmed) return
        await window.dshDesktop.resetProfile({ timestamp: preview.timestamp })
        notify('插件环境已修复')
        await refresh()
        return
      } catch (error) {
        const action = await showPluginDialog({
          title: '插件环境修复失败',
          description: '原有聊天、设置和个人数据没有改变。你可以重试，或导出诊断信息用于反馈。',
          details: normalizedErrorMessage(error),
          confirmLabel: '重试',
          cancelLabel: '导出诊断信息',
          returnValue: true,
        })
        // Retry the operation directly; its mutation button is still disabled.
        if (action === 'confirm') continue
        if (action === 'cancel') document.querySelector('#export-diagnostics').click()
        return
      }
    }
  })
})
checkPluginUpdatesButton.addEventListener('click', () => {
  void checkPluginUpdates()
})
function refreshAll() {
  if (refreshAllPromise) return refreshAllPromise
  refreshButton.disabled = true
  refreshAllPromise = Promise.all([refresh(), ...(marketCatalog || document.querySelector('#market')?.classList.contains('active') ? [refreshMarket({ force: true })] : [])])
    .then(() => checkPluginUpdates({ silent: true }))
    .finally(() => {
      refreshAllPromise = undefined
      refreshButton.disabled = extensionOperations.busy
    })
  return refreshAllPromise
}
refreshButton.addEventListener('click', () => { void refreshAll() })

document.querySelector('#activation-refresh').addEventListener('click', () => {
  void refreshAll().then(() => {
    activationBanner.hidden = true
  })
})
restartRuntimeButton.addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      await window.dshDesktop.restartRuntime()
      notify('DeepSeek Harness 已完整重启')
      activationBanner.hidden = true
      await refresh()
    } catch (error) {
      notify(error.message, true)
    }
  })
})
function exportPortablePreset(button, format) {
  void extensionOperations.run(async () => {
    const savedLabel = format === 'dshpack' ? '场景套装' : 'Preset'
    const status = document.querySelector('#preset-export-status')
    const details = document.querySelector('#preset-export-details')
    const errorText = document.querySelector('#preset-export-error')
    const label = button.textContent
    button.textContent = '正在导出…'
    status.hidden = false
    status.dataset.state = 'pending'
    status.textContent = '请选择保存位置；确认后将校验并导出，请稍候。'
    details.hidden = true
    details.open = false
    errorText.textContent = ''
    try {
      const result = await window.dshDesktop.exportPreset(format)
      status.dataset.state = result.canceled ? 'canceled' : 'success'
      status.textContent = result.canceled
        ? '已取消导出，未保存文件。'
        : `${savedLabel} 已保存到所选位置（${result.packages} 个社区插件，${result.skills} 个技能，跳过 ${result.skipped?.length ?? 0} 项本机或敏感设置）。桌面版内置组件由软件提供，无需放入预设。`
      if (!result.canceled) notify(`${savedLabel} 已导出，校验通过。`)
    } catch (error) {
      status.dataset.state = 'error'
      status.textContent = presetExportFailureMessage(error)
      errorText.textContent = String(error?.message ?? error).slice(0, 2_000)
      details.hidden = false
      notify(status.textContent, true)
    } finally {
      button.textContent = label
    }
  })
}
document.querySelector('#export-scene-pack').addEventListener('click', (event) => exportPortablePreset(event.currentTarget, 'dshpack'))
document.querySelector('#export-preset').addEventListener('click', (event) => exportPortablePreset(event.currentTarget, 'dshpreset'))
document.querySelector('#select-preset').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.selectPreset()
      if (!result.canceled) renderPresetPlan(result.plan)
    } catch (error) {
      activePresetPlan = undefined
      presetPlanElement.hidden = true
      notify(error.message, true)
    }
  })
})
document.querySelector('#preview-migration').addEventListener('click', () => {
  void extensionOperations.run(async () => {
    try {
      renderMigrationPlan(await window.dshDesktop.previewWebProfileMigration())
    } catch (error) {
      notify(error.message, true)
    }
  })
})
document.querySelector('#apply-migration').addEventListener('click', () => {
  if (!activeMigrationPlan) return
  const names = [...document.querySelectorAll('[data-migration-plugin]:checked')]
    .map((element) => element.dataset.migrationPlugin)
  if (names.length === 0) {
    notify('请选择至少一个可迁移插件', true)
    return
  }
  if (!window.confirm(`将 ${names.length} 个 Web Profile 插件迁移到隔离的 Desktop Profile？`)) return
  void extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.applyWebProfileMigration({
        id: activeMigrationPlan.id,
        names,
        allowUnknown: document.querySelector('#migration-allow-unknown').checked,
      })
      notify(`已迁移 ${result.plugins?.length ?? names.length} 个插件和 ${result.configurationFragments ?? 0} 个配置片段`)
      showActivation('Web Profile 的所选插件及相关 Profile 配置已迁移到 Desktop Profile。刷新查看结果；必要时可完整重启 Harness。', { mode: result.restartRequired ? 'restart' : 'refresh' })
      activeMigrationPlan = undefined
      document.querySelector('#migration-plan').hidden = true
      await refresh()
    } catch (error) {
      notify(error.message, true)
    }
  })
})
document.querySelector('#import-preset').addEventListener('click', () => {
  if (!activePresetPlan) return
  if (!document.querySelector('#preset-confirm').checked) {
    notify('请先审阅并勾选导入确认', true)
    return
  }
  const confirmation = activePresetPlan.workPack
    ? '按所选操作导入工作包并重启？导入失败时会恢复原有技能。'
    : '应用此 Preset？插件将使用精确版本，任何失败都会恢复旧环境。'
  if (!window.confirm(confirmation)) return
  const packages = Object.fromEntries([...document.querySelectorAll('[data-preset-package]')]
    .map((element) => [element.dataset.presetPackage, element.value]))
  const skills = Object.fromEntries([...document.querySelectorAll('[data-preset-skill]')]
    .map((element) => [element.dataset.presetSkill, element.value]))
  const config = Object.fromEntries([...document.querySelectorAll('[data-preset-config]')]
    .map((element) => [element.dataset.presetConfig, element.value]))
  void extensionOperations.run(async () => {
    try {
      const result = await window.dshDesktop.importPreset({
        id: activePresetPlan.id,
        confirmed: true,
        decisions: { packages, skills, ...config },
      })
      notify(`${result.preset.name} 已导入，DSH 已重启`)
      showActivation('Preset 环境已应用。刷新查看清单；如页面状态未同步，可完整重启 Harness。', result.activation)
      activePresetPlan = undefined
      presetPlanElement.hidden = true
      await refresh()
    } catch (error) {
      notify(error.message, true)
    }
  })
})

let initialTab = document.querySelector('#plugins-hub-tab')
let initialSetting
try {
  const requestedTab = normalizeDockTab(new URLSearchParams(window.location.search).get('tab'))
  if (requestedTab) {
    const requested = tabs.find(tab => tab.dataset.tab === requestedTab)
    if (requested) initialTab = requested
  } else {
    const previousId = localStorage.getItem('dsh-dock-tab')
    initialTab = tabs.find(tab => tab.id === previousId)
      ?? (previousId === 'memory-tab' ? document.querySelector('#personal-prompt-tab') : previousId === 'relay-tab' ? document.querySelector('#models-tab') : initialTab)
    const previousSetting = previousId === 'memory-tab' ? 'memory' : localStorage.getItem('dsh-dock-setting')
    if (initialTab.dataset.setting === 'personal-prompt' && ['personal-prompt', 'memory'].includes(previousSetting)) initialSetting = previousSetting
  }
} catch { /* first visit opens plugins */ }
renderNativePlugins()
bindWorkbenchSuite(document.getElementById('workbench-suite'), {
  language: navigator.language,
  load: loadWorkbenchCatalog,
  nativeEntry: member => {
    const item = NATIVE_PLUGINS.find(entry => entry.packageName === member.name)
    return { settings: nativeSettings(item ?? { packageName: member.name }) }
  },
  configure: openNativeSettings,
})
activateTab(initialTab, false, initialSetting)
await refresh()
void checkPluginUpdates({ silent: true })

{
  const recorder = document.getElementById('screenshot-shortcut-recorder')
  const valueEl = document.getElementById('screenshot-shortcut-value')
  const hintEl = document.getElementById('screenshot-shortcut-hint')
  const statusEl = document.getElementById('screenshot-shortcut-status')
  const resetBtn = document.getElementById('screenshot-shortcut-reset')
  const clearBtn = document.getElementById('screenshot-shortcut-clear')
  const feedbackEl = document.getElementById('screenshot-shortcut-feedback')
  const presetChips = Array.from(document.querySelectorAll('[data-shortcut-preset]'))

  if (recorder && valueEl && hintEl && statusEl && resetBtn && clearBtn && feedbackEl) {
    const isDarwin = /Mac|Darwin/i.test(navigator.platform || navigator.userAgent || '')
    const SHORTCUT_ERROR_COPY = {
      'shortcut-unavailable': '该快捷键已被其他软件占用，已保留原快捷键。',
      'reserved-shortcut': '为避免与系统或复制粘贴等常用快捷键冲突，不支持该组合键。',
      'modifier-required': '普通按键请搭配 Ctrl 或 Alt 使用，或直接使用 F1–F12 功能键。',
      'invalid-shortcut': '暂不支持该按键组合，请换一个组合重试。',
    }
    const SPECIAL_CODE_KEYS = new Map([
      ['PrintScreen', 'PrintScreen'],
      ['Space', 'Space'],
      ['Tab', 'Tab'],
      ['Insert', 'Insert'],
      ['Delete', 'Delete'],
      ['Home', 'Home'],
      ['End', 'End'],
      ['PageUp', 'PageUp'],
      ['PageDown', 'PageDown'],
      ['ArrowUp', 'Up'],
      ['ArrowDown', 'Down'],
      ['ArrowLeft', 'Left'],
      ['ArrowRight', 'Right'],
      ['Minus', 'Minus'],
      ['Equal', 'Equal'],
      ['BracketLeft', 'BracketLeft'],
      ['BracketRight', 'BracketRight'],
      ['Backslash', 'Backslash'],
      ['Semicolon', 'Semicolon'],
      ['Quote', 'Quote'],
      ['Comma', 'Comma'],
      ['Period', 'Period'],
      ['Slash', 'Slash'],
      ['Backquote', 'Backquote'],
    ])
    const MODIFIER_CODES = new Set([
      'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
      'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
    ])

    let recording = false
    let saving = false
    let currentState = {
      shortcut: 'Alt+Shift+S',
      defaultShortcut: 'Alt+Shift+S',
      registered: false,
    }

    function formatShortcutForDisplay(accelerator) {
      if (!accelerator) return ''
      return accelerator
        .split('+')
        .map(part => {
          if (part === 'CommandOrControl') return isDarwin ? 'Cmd' : 'Ctrl'
          if (part === 'Control') return 'Ctrl'
          if (part === 'Alt') return isDarwin ? 'Option' : 'Alt'
          if (part === 'Super') return isDarwin ? 'Cmd' : 'Win'
          return part
        })
        .join('+')
    }

    function keyTokenFromEvent(event) {
      const code = event.code || ''
      if (MODIFIER_CODES.has(code)) return undefined
      if (/^Key([A-Z])$/u.test(code)) return code.slice(3)
      if (/^Digit([0-9])$/u.test(code)) return code.slice(5)
      if (/^F([1-9]|1[0-9]|2[0-4])$/u.test(code)) return code
      if (SPECIAL_CODE_KEYS.has(code)) return SPECIAL_CODE_KEYS.get(code)
      const key = event.key || ''
      if (/^[a-z]$/iu.test(key)) return key.toUpperCase()
      if (/^[0-9]$/u.test(key)) return key
      if (/^F([1-9]|1[0-9]|2[0-4])$/iu.test(key)) return key.toUpperCase()
      return undefined
    }

    function acceleratorFromKeyEvent(event) {
      const token = keyTokenFromEvent(event)
      if (!token) return undefined
      const mods = []
      if (event.ctrlKey || event.metaKey) mods.push('CommandOrControl')
      if (event.altKey) mods.push('Alt')
      if (event.shiftKey) mods.push('Shift')
      return mods.length > 0 ? `${mods.join('+')}+${token}` : token
    }

    function showFeedback(text, tone = 'muted') {
      if (!text) {
        feedbackEl.hidden = true
        feedbackEl.textContent = ''
        feedbackEl.removeAttribute('data-tone')
        return
      }
      feedbackEl.textContent = text
      feedbackEl.dataset.tone = tone
      feedbackEl.hidden = false
    }

    function renderShortcutState(state) {
      if (state) currentState = state
      const active = currentState.shortcut || ''
      const display = formatShortcutForDisplay(active)
      valueEl.textContent = recording ? '请按下组合键…' : (display || '已禁用')
      hintEl.textContent = recording ? 'Esc 取消 · Backspace 禁用' : '点击录制'
      recorder.dataset.recording = recording ? 'true' : 'false'
      if (!active) {
        statusEl.textContent = '已禁用'
        statusEl.dataset.tone = 'muted'
      } else if (recording) {
        statusEl.textContent = '录制中'
        statusEl.dataset.tone = 'muted'
      } else if (currentState.registered) {
        statusEl.textContent = '已生效'
        statusEl.dataset.tone = 'ok'
      } else {
        statusEl.textContent = '已被占用'
        statusEl.dataset.tone = 'warn'
      }
      resetBtn.disabled = saving || active === (currentState.defaultShortcut || 'Alt+Shift+S')
      clearBtn.disabled = saving || active === ''
      for (const chip of presetChips) {
        const preset = chip.dataset.shortcutPreset || ''
        chip.setAttribute('aria-pressed', active === preset ? 'true' : 'false')
        chip.disabled = saving
        if (preset === 'Alt+Shift+S') chip.textContent = `默认 ${formatShortcutForDisplay(preset)}`
        else if (preset === 'Alt+X') chip.textContent = `双键 ${formatShortcutForDisplay(preset)}`
        else if (preset === 'F1') chip.textContent = '单键 F1'
        else chip.textContent = formatShortcutForDisplay(preset)
      }
    }

    async function setRecordingMode(next) {
      const target = next === true
      if (target === recording) return
      recording = target
      renderShortcutState()
      try {
        const state = await window.dshDesktop?.setScreenshotShortcutRecording?.(target)
        if (state && !recording) renderShortcutState(state)
      } catch {}
    }

    async function applyShortcut(nextShortcut, successNote) {
      if (saving) return
      saving = true
      recording = false
      renderShortcutState()
      try {
        const result = await window.dshDesktop?.setScreenshotShortcut?.(nextShortcut)
        if (!result) {
          showFeedback('当前桌面版本不支持修改全局快捷键。', 'error')
          return
        }
        renderShortcutState(result)
        if (result.ok) {
          showFeedback(successNote || (result.shortcut ? `已启用截屏快捷键 ${formatShortcutForDisplay(result.shortcut)}` : '已禁用全局截屏快捷键'), 'ok')
        } else {
          showFeedback(SHORTCUT_ERROR_COPY[result.error] || '快捷键设置失败，已保留原设置。', 'error')
        }
      } catch (error) {
        showFeedback(error instanceof Error ? error.message : '快捷键设置失败。', 'error')
      } finally {
        saving = false
        renderShortcutState()
      }
    }

    recorder.addEventListener('click', () => {
      if (saving) return
      showFeedback('')
      void setRecordingMode(!recording)
    })

    recorder.addEventListener('keydown', (event) => {
      if (!recording || saving) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        void setRecordingMode(false)
        showFeedback('已取消录制', 'muted')
        return
      }
      if (MODIFIER_CODES.has(event.code)) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if ((event.key === 'Backspace' || event.code === 'Backspace') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        void applyShortcut('', '已禁用全局截屏快捷键')
        return
      }
      const accelerator = acceleratorFromKeyEvent(event)
      if (!accelerator) {
        showFeedback(SHORTCUT_ERROR_COPY['invalid-shortcut'], 'error')
        return
      }
      void applyShortcut(accelerator)
    })

    recorder.addEventListener('blur', () => {
      if (recording) void setRecordingMode(false)
    })
    window.addEventListener('blur', () => {
      if (recording) void setRecordingMode(false)
    })
    window.addEventListener('pagehide', () => {
      if (recording) void setRecordingMode(false)
    })

    resetBtn.addEventListener('click', () => {
      void applyShortcut(currentState.defaultShortcut || 'Alt+Shift+S', `已恢复默认快捷键 ${formatShortcutForDisplay(currentState.defaultShortcut || 'Alt+Shift+S')}`)
    })
    clearBtn.addEventListener('click', () => {
      void applyShortcut('', '已禁用全局截屏快捷键')
    })
    for (const chip of presetChips) {
      chip.addEventListener('click', () => {
        const preset = chip.dataset.shortcutPreset
        if (preset) void applyShortcut(preset)
      })
    }

    if (typeof window.dshDesktop?.onScreenshotShortcutChanged === 'function') {
      window.dshDesktop.onScreenshotShortcutChanged(state => {
        if (!recording && !saving && state) renderShortcutState(state)
      })
    }
    if (typeof window.dshDesktop?.getScreenshotShortcut === 'function') {
      void window.dshDesktop.getScreenshotShortcut()
        .then(state => renderShortcutState(state))
        .catch(() => renderShortcutState())
    } else {
      renderShortcutState()
    }
  }
}
