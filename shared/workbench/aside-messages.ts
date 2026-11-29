const zh = { 'aside.side': '独立旁问', 'aside.btw': '快速只读提问', 'aside.close': '关闭', 'aside.ask': '提问', 'aside.busy': '回答中…',
  'aside.review': '隐私检查发现敏感内容。请编辑问题，或排除较早的消息后重新提问。', 'aside.onlyQuestion': '仅使用当前问题',
  'aside.unavailable': '隐私检查暂不可用，内容尚未发送。请在隐私防护就绪后重试。',
  'aside.info': '取最近的可见消息作为背景，不调用工具。', 'aside.question': '问题', 'aside.failed': '未获得回答。请确认会话使用支持的直接推理模型，再手动重试。' }
const en: typeof zh = { 'aside.side': 'Side conversation', 'aside.btw': 'Quick read-only question', 'aside.close': 'Close', 'aside.ask': 'Ask', 'aside.busy': 'Answering…',
  'aside.review': 'Privacy checks found sensitive text. Edit your question or exclude earlier messages, then ask again.', 'aside.onlyQuestion': 'Use only my current question',
  'aside.unavailable': 'Privacy checks are unavailable. Your content was held. Retry when Privacy Shield is ready.',
  'aside.info': 'Uses recent visible messages. Tools are disabled.', 'aside.question': 'Question', 'aside.failed': 'No answer received. Check that the session uses a supported inference provider before retrying.' }

export const asideMessages = { zh, en }
export type AsideMessageKey = keyof typeof zh
