const zh = { 'aside.side': '独立旁问', 'aside.btw': '快速只读提问', 'aside.close': '关闭', 'aside.ask': '提问', 'aside.busy': '回答中…',
  'aside.review': '隐私检查发现敏感内容。请编辑问题，或排除较早的消息后重新提问。', 'aside.onlyQuestion': '仅使用当前问题',
  'aside.clearDraft': '清空草稿', 'aside.restored': '已恢复草稿', 'aside.keepDuration': '关闭后暂存 20 分钟',
  'aside.keepDraft': '关闭后，草稿仅在本窗口保留 20 分钟',
  'aside.unavailable': '隐私检查暂不可用，内容尚未发送。请在隐私防护就绪后重试。',
  'aside.info': '最近对话 · 只读', 'aside.question': '问题', 'aside.placeholder': '想问点什么？', 'aside.followUp': '继续追问…',
  'aside.aboutQuote': '关于这段话，你想问什么？', 'aside.removeQuote': '移除引用', 'aside.askSelection': '问这段',
  'aside.finishDraft': '请先处理当前旁问，再打开另一个问题。', 'aside.failed': '未获得回答。请确认会话使用支持的直接推理模型，再手动重试。' }
const en: typeof zh = { 'aside.side': 'Side conversation', 'aside.btw': 'Quick read-only question', 'aside.close': 'Close', 'aside.ask': 'Ask', 'aside.busy': 'Answering…',
  'aside.review': 'Privacy checks found sensitive text. Edit your question or exclude earlier messages, then ask again.', 'aside.onlyQuestion': 'Use only my current question',
  'aside.clearDraft': 'Clear draft', 'aside.restored': 'Draft restored', 'aside.keepDuration': 'Kept for 20 min after closing',
  'aside.keepDraft': 'Close and keep this draft in this window for 20 minutes',
  'aside.unavailable': 'Privacy checks are unavailable. Your content was held. Retry when Privacy Shield is ready.',
  'aside.info': 'Recent chat · Read-only', 'aside.question': 'Question', 'aside.placeholder': 'What would you like to know?', 'aside.followUp': 'Ask a follow-up…',
  'aside.aboutQuote': 'What would you like to know about this passage?', 'aside.removeQuote': 'Remove quote', 'aside.askSelection': 'Ask about selection',
  'aside.finishDraft': 'Finish the open side question first.', 'aside.failed': 'No answer received. Check that the session uses a supported inference provider before retrying.' }

export const asideMessages = { zh, en }
export type AsideMessageKey = keyof typeof zh
