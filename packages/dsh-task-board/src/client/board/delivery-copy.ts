import { taskBoardLanguage } from '../locales.ts'

const zh = {
  remember: '记住检查项', update: '更新检查项', remembered: '已记住检查项', forget: '忘记检查项',
  reuse: '仅在本机、同一工作区的这个任务中复用。不会自动调用模型。',
  forgotten: '已清除保存的检查项。本次输入仍可使用。',
  checksRemoved: '已清除保存的检查项。', removeFailed: '无法清除检查项，请重新打开任务后重试。',
  conflict: '保存的检查项已变更。已保留本次修改，暂未覆盖。', discard: '放弃本次修改并重新载入检查项',
  fields: '必需的顶层 JSON 字段，每行一个（可选）',
  private: '此清单只在本机核对，不会作为条件发给模型。字段名区分大小写。',
  object: '要核对顶层字段，JSON 必须是对象。',
  missing: '缺少顶层字段',
  invalid: '修订稿无法直接解析为 JSON。',
  check: '模型复核已完成，仍有本机条件未满足。',
  local: '本机修订稿', model: '模型修订稿', manual: '手动修订稿',
  edit: '在本机编辑副本', editOriginal: '在本机修订原答副本', cancel: '放弃手动修订',
  unchanged: '与原答复相同。', endings: '仅换行符格式发生变化。',
  diff: '按行对照原答复', removed: '删除', added: '新增',
  block: '差异范围较大，按整段替换显示。', omitted: '更多改动请查看上方完整原文和修订稿。',
  temporary: '仅供核对和复制，原答复、文件和验收状态保持不变。',
  manualNote: '手动修改只在本机检查，保留原答和验收状态。关闭任务前请复制副本。',
  copyDraft: '复制待核对草稿',
}

const en: Record<keyof typeof zh, string> = {
  remember: 'Remember checks', update: 'Update checks', remembered: 'Checks saved', forget: 'Forget checks',
  reuse: 'Reused locally for this task in this workspace. No automatic model calls.',
  forgotten: 'Saved checks removed. Current inputs are still available.',
  checksRemoved: 'Saved checks removed.', removeFailed: 'Could not remove checks. Reopen the task and try again.',
  conflict: 'Saved checks changed. Your edits are still here and have not overwritten them.', discard: 'Discard edits and reload checks',
  fields: 'Required top-level JSON fields, one per line (optional)',
  private: 'This case-sensitive list is checked locally and excluded from model criteria.',
  object: 'A JSON object is required to check top-level fields.',
  missing: 'Missing top-level fields',
  invalid: 'The revision is not valid JSON.',
  check: 'Model review is complete. Some local checks still fail.',
  local: 'Local revision', model: 'Model revision', manual: 'Manual revision',
  edit: 'Edit a local copy', editOriginal: 'Edit a copy of the original reply', cancel: 'Discard manual edits',
  unchanged: 'Identical to the original reply.', endings: 'Only line endings changed.',
  diff: 'Line changes from the original', removed: 'Removed', added: 'Added',
  block: 'Large change shown as a block replacement.', omitted: 'See the full original and revision above for the remaining changes.',
  temporary: 'Review and copy only. The original reply, files and acceptance decision stay unchanged.',
  manualNote: 'Edits stay local and leave the reply and acceptance decision unchanged. Copy them before closing.',
  copyDraft: 'Copy draft for review',
}

export const deliveryCopy = () => taskBoardLanguage() === 'en' ? en : zh
