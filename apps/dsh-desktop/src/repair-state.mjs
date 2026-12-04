export const REPAIR_STATE_SCHEMA_VERSION = 1

const stateCopy = (summary, heading, message) => Object.freeze({ summary, heading, message })

const startupStates = Object.freeze({
  preparing: stateCopy('正在准备应用', '正在准备本地环境', '正在载入原有数据和全部插件'),
  'starting-full': stateCopy('正在载入原有数据和全部插件', '正在启动全部插件', '原有数据会直接用于当前版本'),
  'retrying-full': stateCopy('正在自动重试启动', '正在自动恢复', '应用正在重新载入全部插件'),
  repairing: stateCopy('正在自动修复插件', '正在自动修复插件', '完成验证后会自动继续启动'),
  verifying: stateCopy('正在验证修复结果', '正在验证修复', '验证通过后会自动继续启动'),
  'ready-full': stateCopy('启动完成', '探索界面已经就绪', '正在进入 DeepSeek Harness'),
  'ready-builtins': stateCopy('已使用内置插件启动', '正在载入内置插件', '原有数据保持不变'),
  'installation-repair-required': stateCopy('正在修复应用安装', '应用安装需要处理', '检测到安装环境或文件完整性异常，请选择操作继续启动'),
  'system-startup-failed': stateCopy('启动未能完成', '启动未能完成', '完整模式和内置模式都无法启动；请查看日志或导出诊断'),
})

const reasonCopy = (heading, message, guidance, {
  notificationBody = message, skipRepair = false, notifyInForeground = false,
} = {}) => Object.freeze({ heading, message, guidance, notificationBody, skipRepair, notifyInForeground })

const rollbackFailedMessage = '部分插件文件未能完全复原。应用已使用内置插件启动。'
const fallbackReasons = Object.freeze({
  'full-retry-failed': reasonCopy('已使用内置插件启动',
    '自动修复未完成，应用已使用内置插件启动；原有对话和设置仍在。',
    '可在设置页查看脱敏修复记录，确认模型配置后再尝试。',
    { notificationBody: '原有对话和设置仍在；应用已跳过本次未能自动修复的插件。' }),
  'missing-credentials': reasonCopy('自动修复未启用',
    '未配置模型 Key，应用已使用内置插件启动。',
    '请在模型设置中填写 Key 并保存，然后点击“保存后重新尝试”。',
    { notificationBody: '未配置模型 Key，应用已使用内置插件启动。请在模型设置中填写 Key，保存后重新启动以重试自动修复。', skipRepair: true }),
  'no-model': reasonCopy('自动修复未启用',
    '未配置可用的修复模型，应用已使用内置插件启动。',
    '请在模型设置中选择修复模型并配置 Key。',
    { notificationBody: '未配置可用的修复模型，应用已使用内置插件启动。请在模型设置中选择模型并配置 Key。', skipRepair: true }),
  'unsupported-tools': reasonCopy('自动修复暂不可用',
    '当前模型不支持自动修复所需的工具，应用已使用内置插件启动。',
    '请改用支持工具调用的模型后再尝试。',
    { notificationBody: '当前模型不支持自动修复所需的工具，应用已使用内置插件启动。请改用支持工具调用的模型。', skipRepair: true }),
  'repair-failed': reasonCopy('自动修复未完成',
    '自动修复未通过验证，应用已使用内置插件启动；原有对话和设置仍在。',
    '可在设置页查看脱敏修复记录，确认模型配置后再尝试。'),
  'budget-exhausted': reasonCopy('自动修复未完成',
    '自动修复达到安全尝试上限，应用已使用内置插件启动。',
    '可在设置页查看脱敏修复记录，稍后再尝试。',
    { notificationBody: '自动修复达到安全尝试上限，应用已使用内置插件启动；原有对话和设置仍在。' }),
  'profile-permission': reasonCopy('正在修复应用安装',
    '应用数据目录权限阻止了完整启动，应用已使用内置插件启动。',
    '请检查应用数据目录权限后再尝试。',
    { notificationBody: '应用数据目录权限阻止了完整启动，应用已使用内置插件启动。请检查目录权限后重试。' }),
  'profile-installation': reasonCopy('正在修复应用安装',
    '应用安装文件阻止了完整启动，应用已使用内置插件启动。',
    '请修复或重新安装应用后再尝试。',
    { notificationBody: '应用安装文件阻止了完整启动，应用已使用内置插件启动。请重新安装或修复应用后重试。' }),
  'profile-failed': reasonCopy('已使用内置插件启动',
    '应用数据目录未能完成启动，应用已使用内置插件启动；原有对话和设置仍在。',
    '可检查本地日志了解安装问题，再尝试启动。'),
  'settings-recovery-required': reasonCopy('设置需要检查',
    '应用已使用内置插件启动，无法确认设置已完整恢复。',
    '请保留现有配置及备份，在设置页导出诊断后再重试。',
    { notificationBody: '应用已使用内置插件启动。无法确认设置已完整恢复，请保留现有配置及备份，在设置页导出诊断后再重试。', notifyInForeground: true }),
  'rollback-failed': reasonCopy('插件回滚未完成', rollbackFailedMessage,
    '可在设置页导出脱敏诊断了解详情，必要时手动恢复插件目录。',
    { notificationBody: `${rollbackFailedMessage}可在设置页导出脱敏诊断了解详情。` }),
  'plugin-archive-blocked': reasonCopy('插件恢复需要处理',
    '无法验证上次插件变更的恢复副本，应用已使用内置插件启动；原有插件文件保持不变。',
    '请在拓展坞的恢复页先导出脱敏诊断，再使用“修复插件环境”；处理前不要继续安装、更新或移除插件。',
    { notificationBody: '无法验证上次插件变更的恢复副本，应用已使用内置插件启动；原有插件文件未被删除。请在拓展坞的恢复页先导出诊断，再使用“修复插件环境”。' }),
})

export const DIRECT_STARTUP_STATES = Object.freeze(Object.keys(startupStates))
export const DIRECT_STARTUP_REASONS = Object.freeze(Object.keys(fallbackReasons))

function lookup(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined
}

export function directStartupFallbackCopy(reason) {
  return lookup(fallbackReasons, reason) ?? fallbackReasons['full-retry-failed']
}

export function directStartupPresentation(state, reason) {
  const copy = lookup(startupStates, state)
  if (state !== 'ready-builtins') return copy
  return lookup(fallbackReasons, reason) ?? { ...copy, guidance: fallbackReasons['full-retry-failed'].guidance }
}

/** Project internal startup progress into a fixed, non-interactive view. */
export function projectDirectStartupState(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('direct startup state input must be an object')
  }
  const state = lookup(startupStates, input.state)
  if (!state) {
    throw new TypeError('invalid startup state')
  }
  const reason = input.reason === undefined ? undefined : String(input.reason)
  if (reason !== undefined && !lookup(fallbackReasons, reason)) {
    throw new TypeError('invalid startup reason')
  }
  return Object.freeze({
    schemaVersion: REPAIR_STATE_SCHEMA_VERSION,
    state: input.state,
    summary: state.summary,
    interactive: false,
    ...(reason === undefined ? {} : { reason }),
  })
}
