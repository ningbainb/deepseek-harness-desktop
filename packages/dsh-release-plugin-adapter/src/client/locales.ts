import { islandZh, islandEn } from './whale-island/strings.ts'

export const NS = 'release-plugin-adapter'
export const zh = {
  ...islandZh,
  title: '扩展插件', prompt: '输入建议设置', browser: '共享浏览器设置', back: '返回扩展插件',
  predictionHelp: '回复结束后，输入框可能出现灰色的下一句建议。点击输入框，按 Tab 填入草稿，确认后再发送；直接输入也可以继续自己的话题。',
  predictionShortcut: 'Tab 采纳建议，确认后发送',
  fish: '大肥鱼', visible: '显示大肥鱼',
  displayHelp: '默认显示全身桌宠，并暂停原桌宠的显示与轮询。关闭后，原桌宠按其已保存设置恢复；外观、动作、音效和记账可在挂件菜单调整。',
  whale: '鲸屿捉虫、图鉴与衣橱、3D 工作室',
  hiddenHelp: '关闭显示后仍保留记账和任务联动。可从工具菜单或输入 /whale 打开鲸屿。',
  unavailable: '插件尚未加载，请重新连接，或在插件管理中启用后重试。',
  storageError: '当前页面已更新，但无法保存显示偏好。',
}
export const en: Record<keyof typeof zh, string> = {
  ...islandEn,
  title: 'Extension plugins', prompt: 'Prompt suggestion settings', browser: 'Shared browser settings', back: 'Back to extension plugins',
  predictionHelp: 'After a reply, a grey next-prompt suggestion may appear in the composer. Focus the composer and press Tab to insert it as a draft, then review and send. You can also type your own message.',
  predictionShortcut: 'Tab to accept · Review before sending',
  fish: 'Dafeiyu', visible: 'Show Dafeiyu',
  displayHelp: 'The full-body companion is on by default and pauses the original pet and polling. Turning it off restores the original according to its saved settings. Use the widget menu for appearance, actions, sound and accounting.',
  whale: 'Whale Island, field guide, wardrobe and 3D studio',
  hiddenHelp: 'Accounting and task reactions remain active while hidden. Open Whale Island from Tools or type /whale.',
  unavailable: 'The plugin has not loaded. Reconnect, or enable it in plugin management and try again.',
  storageError: 'This page was updated, but the display preference could not be saved.',
}
export type LocaleKey = keyof typeof zh
