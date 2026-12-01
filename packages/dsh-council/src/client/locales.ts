const en = {
  title: 'Model council',
  quick: 'Quick synthesis',
  deep: 'Anonymous review',
  debate: 'Red and blue debate',
  pending: 'Gathering model responses',
  failed: 'Council could not finish',
  conclusion: 'Final answer',
  consensus: 'Agreement',
  differences: 'Disagreement',
  proposals: 'Original proposals',
  reviews: 'Anonymous reviews',
  rebuttals: 'Rebuttals',
  proposal: 'Proposal {id}',
  red: 'Red team',
  blue: 'Blue team',
  ranking: 'Ranking',
  single: 'One model filled the available roles.',
  partial: 'One or more calls were unavailable. The card shows the results that arrived.',
  fallback: 'The chair did not return a verdict. The first available proposal is shown above.',
  history: 'Earlier council results',
} as const

export type CouncilKey = keyof typeof en

const zh: Record<CouncilKey, string> = {
  title: '多模型议会',
  quick: '快速综合',
  deep: '匿名评审',
  debate: '红蓝辩论',
  pending: '正在收集模型回复',
  failed: '议会未完成',
  conclusion: '最终结论',
  consensus: '共识',
  differences: '分歧',
  proposals: '各方案原文',
  reviews: '匿名评审',
  rebuttals: '双方反驳',
  proposal: '方案 {id}',
  red: '红方',
  blue: '蓝方',
  ranking: '排名',
  single: '本轮由同一个模型承担所需角色。',
  partial: '部分调用未返回，卡片展示已经收到的结果。',
  fallback: '主席未返回裁决，上方展示首先收到的有效方案。',
  history: '本对话的历史议会结果',
}

export const dictionaries = { en, zh, 'zh-CN': zh, 'en-US': en }
