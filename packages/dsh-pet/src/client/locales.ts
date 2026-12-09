/**
 * dsh-pet locale dictionaries (zh/en).
 * @module @ningbainb/dsh-pet/client/locales
 */

/** Dictionary namespace this package registers. */
export const NS = 'pet'

/** Chinese copy. */
export const zh = {
  'pet.feed': '喂食',
  'pet.hide': '隐藏',
  'pet.rename': '改名',
  'pet.confirm': '确定',
  'pet.companion': '鲸鱼助手', 'pet.close': '关闭', 'pet.task': '关联会话', 'pet.tasks': '任务与审批', 'pet.memory': '搜索项目资料', 'pet.side': '独立旁问', 'pet.btw': '只读快问',
  'pet.pending': '{count} 项待审批', 'pet.off': '关闭', 'pet.minutes': '每 {n} 分钟最多一次', 'pet.reminders': '日间提醒（8–22 时）',
  'pet.unavailable': '暂时无法连接任务中心', 'pet.noAction': '当前会话或插件无法打开此操作', 'pet.completed': '任务已完成', 'pet.failed': '任务执行失败',
  'pet.approvalReminder': '有 {count} 项操作待审批，点此处理',
  'pet.workflowApprovalReminder': '有 {count} 条自动工作流待批准执行，点此处理',
  'pet.workflowBoard': '任务看板与工作流',
  'pet.growthReminder': '有 {count} 条成长建议待查看',
  'pet.growthRow': '本机成长建议',
  'pet.growthCount': '{count} 条待确认',
  'pet.statApproval': '待审批',
  'pet.statGrowth': '成长建议',
  'pet.statDone': '已完成',
  'pet.dismiss': '关闭提醒',
  'pet.namePlaceholder': '输入新名字',
  'pet.summon': '召唤{name}',
  'pet.rank': '亲密度 {rank}',
  'pet.points': '{points} 点',
  'pet.treats': '小鱼干 ×{n}',
  'pet.state.loading': '鲸鱼娘正在赶来…',
  'pet.state.error': '鲸鱼娘迷路了（连接失败）',
  // 插件设置卡片（settings.plugin.item 席位）。
  'settings.title': '宠物',
  'settings.description': '鲸鱼娘的显示布局与名字。',
  'settings.enabled': '启用宠物',
  'settings.enabledHint': '关闭后隐藏宠物并停止轮询，可在设置里重新启用。',
  'settings.visible': '显示宠物',
  'settings.visibleHint': '关闭后宠物隐藏，可从聊天输入区重新召唤。',
  'settings.size': '大小（px）',
  'settings.sizeHint': '精灵单元高度，范围 32–512。',
  'settings.right': '距右侧（px）',
  'settings.rightHint': '距视口右边缘的水平内缩距离。',
  'settings.bottom': '距底部（px）',
  'settings.bottomHint': '距视口底边的垂直内缩距离。',
  'settings.name': '名字',
  'settings.nameHint': '宠物显示名，1–20 个字符。',
  'settings.inherit': '继承',
  'settings.on': '开',
  'settings.off': '关',
  'settings.overridden': '已覆盖',
  'settings.reset': '恢复默认',
  'settings.notExposed': '当前 DSH 版本未向设置页暴露本插件的配置命名空间，表单不可用。可编辑 ~/.dsh/settings.yaml 直接配置，或为 dsh-host-apiproxy 的 WEB_SETTINGS_NAMESPACES 白名单补充本命名空间后重启。',
  'settings.readOnly': '当前部署的设置只读。',
  'settings.expand': '展开设置',
  'settings.collapse': '收起设置',
  'settings.save': '保存',
  'settings.saving': '保存中…',
  'settings.discard': '放弃',
  'settings.unsaved': '未保存',
  'settings.saveFailed': '部署未接受这些值，已保留供你修改。',
  'settings.invalidNumber': '请输入数字，留空则使用默认值。',
} as const

/** English copy. */
export const en = {
  'pet.feed': 'Feed',
  'pet.hide': 'Hide',
  'pet.rename': 'Rename',
  'pet.confirm': 'OK',
  'pet.companion': 'Whale assistant', 'pet.close': 'Close', 'pet.task': 'Session', 'pet.tasks': 'Tasks and approvals', 'pet.memory': 'Search project knowledge', 'pet.side': 'Side chat', 'pet.btw': 'Read-only question',
  'pet.pending': '{count} pending approvals', 'pet.off': 'Off', 'pet.minutes': 'At most once per {n} minutes', 'pet.reminders': 'Daytime reminders (08–22)',
  'pet.unavailable': 'Task activity is unavailable', 'pet.noAction': 'This action is unavailable for the current session or plugin', 'pet.completed': 'Task completed', 'pet.failed': 'Task failed',
  'pet.approvalReminder': '{count} pending approvals — click to review',
  'pet.workflowApprovalReminder': '{count} automated workflows waiting for approval',
  'pet.workflowBoard': 'Task Board & workflows',
  'pet.growthReminder': '{count} growth suggestions ready to review',
  'pet.growthRow': 'Local growth suggestions',
  'pet.growthCount': '{count} pending',
  'pet.statApproval': 'Approvals',
  'pet.statGrowth': 'Growth',
  'pet.statDone': 'Completed',
  'pet.dismiss': 'Dismiss reminder',
  'pet.namePlaceholder': 'Enter a new name',
  'pet.summon': 'Summon {name}',
  'pet.rank': 'Affinity {rank}',
  'pet.points': '{points} pts',
  'pet.treats': 'Treats ×{n}',
  'pet.state.loading': 'The whale girl is on her way…',
  'pet.state.error': 'The whale girl is lost (connection failed)',
  // Plugin settings card (the `settings.plugin.item` seat).
  'settings.title': 'Pet',
  'settings.description': 'The whale girl\u2019s display layout and name.',
  'settings.enabled': 'Enable the pet',
  'settings.enabledHint': 'When off, the pet hides and polling stops; re-enable it here.',
  'settings.visible': 'Show the pet',
  'settings.visibleHint': 'When off, the pet hides; summon it again from the input row.',
  'settings.size': 'Size (px)',
  'settings.sizeHint': 'Sprite cell height, 32\u2013512.',
  'settings.right': 'Right inset (px)',
  'settings.rightHint': 'Horizontal inset from the viewport right edge.',
  'settings.bottom': 'Bottom inset (px)',
  'settings.bottomHint': 'Vertical inset from the viewport bottom edge.',
  'settings.name': 'Name',
  'settings.nameHint': 'The pet\u2019s display name, 1\u201320 characters.',
  'settings.inherit': 'Inherit',
  'settings.on': 'On',
  'settings.off': 'Off',
  'settings.overridden': 'Overridden',
  'settings.reset': 'Reset to default',
  'settings.notExposed': 'This DSH version does not expose this plugin\'s settings namespace to the configuration page, so the form is unavailable. Edit ~/.dsh/settings.yaml directly, or add the namespace to dsh-host-apiproxy\'s WEB_SETTINGS_NAMESPACES allowlist and restart.',
  'settings.readOnly': 'This deployment stores settings read-only.',
  'settings.expand': 'Show settings',
  'settings.collapse': 'Hide settings',
  'settings.save': 'Save',
  'settings.saving': 'Saving\u2026',
  'settings.discard': 'Discard',
  'settings.unsaved': 'Unsaved',
  'settings.saveFailed': 'The deployment did not accept these values; they were left for you to correct.',
  'settings.invalidNumber': 'Enter a number, or leave blank to use the default.',
} as const

/** Key union for this namespace. */
export type PetKey = keyof typeof zh

/** The settings-card slice of the pet dictionary. */
export type SettingsCardKey = PetKey

/**
 * Active dictionary, picked by the document language at call time. The pet
 * mounts as a global floating surface (not a session-scoped slot), so it has
 * no framework locale seat and resolves its copy the same tiny way the
 * task-board's DOM-injected surface does.
 */
export function dictionary(): Record<PetKey, string> {
  const lang = typeof document !== 'undefined' ? document.documentElement.lang : 'zh'
  return lang.toLowerCase().startsWith('en') ? en : zh
}

/**
 * Translate a key with optional `{name}` template params. Mirrors the slot
 * `Translate` contract `(key, params?) => string` so it can be handed to the
 * same components that used to receive the framework-injected `t` seat. The
 * key is typed loosely (`string`) so the function is assignable to the slot's
 * `TranslateNS<'pet'>` (whose key domain also spans the shared common
 * vocabulary); a missing key degrades to the key itself rather than throwing.
 */
export function t(key: string, params?: Record<string, unknown>): string {
  let text: string = (dictionary() as Record<string, string>)[key] ?? key
  if (params !== undefined) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value))
    }
  }
  return text
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** dsh-pet UI copy. */
    pet: PetKey
  }
}
