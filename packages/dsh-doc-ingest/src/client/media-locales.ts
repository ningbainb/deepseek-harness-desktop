export const MEDIA_LOCALE = 'dsh-doc-media' as const

const en = {
  merge: 'Merged PDF', split: 'Split PDF', 'delete-pages': 'PDF pages removed', rotate: 'Rotated PDF',
  'page-numbers': 'Numbered PDF', watermark: 'Watermarked PDF', compress: 'Compressed PDF', encrypt: 'Encrypt PDF',
  decrypt: 'Decrypt PDF', 'to-images': 'Rendered PDF pages', 'from-images': 'PDF from images', image: 'Processed images',
  before: 'Original', after: 'Output', pageCount: '{pages} pages', reveal: 'Show in folder',
  undo: 'Delete generated files', undone: 'Generated files deleted', busy: 'Processing',
  password: 'PDF password', passwordHelp: 'Enter the password for local processing.',
  finish: 'Run locally', unavailable: 'This action is unavailable. The file may have changed or the request may have expired.',
  failed: 'Could not complete the action. Check the file and workspace permissions.',
  passwordFailed: 'Could not process the PDF. Check the password and try again.',
} as const
export type MediaLocaleKey = keyof typeof en

const zh: Record<MediaLocaleKey, string> = {
  merge: '已合并 PDF', split: '已拆分 PDF', 'delete-pages': '已删除 PDF 页面', rotate: '已旋转 PDF',
  'page-numbers': '已添加页码', watermark: '已添加 PDF 水印', compress: '已压缩 PDF', encrypt: '加密 PDF',
  decrypt: '解密 PDF', 'to-images': '已将 PDF 转为图片', 'from-images': '已将图片转为 PDF', image: '图片处理完成',
  before: '原文件', after: '处理结果', pageCount: '{pages} 页', reveal: '打开所在目录',
  undo: '删除产物', undone: '已删除生成的文件', busy: '正在处理',
  password: 'PDF 密码', passwordHelp: '请输入密码，仅用于本机处理。',
  finish: '开始处理', unavailable: '此操作不可用。文件可能已更改，或请求已过期。',
  failed: '操作未完成，请检查文件和工作区权限。',
  passwordFailed: 'PDF 处理失败，请核对密码后重试。',
}

export const dictionaries = { zh, en }