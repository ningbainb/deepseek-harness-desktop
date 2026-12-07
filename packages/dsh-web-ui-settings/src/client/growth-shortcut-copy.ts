export const growthShortcutCopy = {
  zh: {
    growthShortcutLabel: '成长中心',
    growthShortcutPin: '将成长中心固定到侧栏',
    growthShortcutUnpin: '从侧栏取消固定成长中心',
    growthShortcutLoadFailed: '无法读取成长中心快捷入口设置。',
    growthShortcutSaveFailed: '无法保存成长中心快捷入口设置，请重试。',
  },
  en: {
    growthShortcutLabel: 'Growth Center',
    growthShortcutPin: 'Pin Growth Center to sidebar',
    growthShortcutUnpin: 'Unpin Growth Center from sidebar',
    growthShortcutLoadFailed: 'Could not read the Growth Center shortcut setting.',
    growthShortcutSaveFailed: 'Could not save the Growth Center shortcut setting. Try again.',
  },
} as const

export type GrowthShortcutKey = keyof typeof growthShortcutCopy.zh
