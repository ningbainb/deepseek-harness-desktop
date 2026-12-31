import { RUNTIME_PIPE_READY_LINE } from './runtime-pipe.mjs'
import { RUNTIME_HTTP_READY_LINE } from './runtime-readiness.mjs'

// Each timing is emitted when the named step has finished. Describe what
// remains, without treating any log line as permission to open the workbench.
const RUNTIME_ACTIVITY = new Map([
  ['entry', '正在读取本机设置'],
  ['environment', '正在解析插件依赖'],
  ['profile', '正在应用工作区配置'],
  ['patches', '正在核对扩展设置'],
  ['legacy-settings', '正在启动插件和本机服务'],
  ['boot', '正在连接工作台'],
  ['transport', '正在确认启动配置'],
  ['settings-commit', '正在准备会话服务'],
  ['sdk-startup', '正在同步界面扩展'],
  ['hmr-settled', '正在打开工作台'],
])

const KNOWN_ACTIVITIES = [
  { pattern: /\[im-qqbot\].*apply/i, text: '正在初始化 QQ 机器人扩展与连接服务...', category: 'qqbot' },
  { pattern: /\[im-qqbot\].*Bot ready/i, text: 'QQ 机器人已就绪', category: 'qqbot' },
  { pattern: /\[ui-skin-center\]/i, text: '正在载入个性化主题与皮肤中心...', category: 'skin' },
  { pattern: /\[plugins\].*compatibility/i, text: '正在校验社区扩展插件兼容性...', category: 'plugins' },
  { pattern: /\[plugins\]/i, text: '正在载入扩展插件...', category: 'plugins' },
  { pattern: /\[managed-git\]/i, text: '正在准备本地 Git 版本控制环境...', category: 'git' },
  { pattern: /\[session\]/i, text: '正在检查历史会话与上下文平衡...', category: 'session' },
  { pattern: /\[workspace\]/i, text: '正在挂载本地工作区...', category: 'workspace' },
  { pattern: /package-resolution.*packages=(\d+)/i, text: '正在解析已安装的扩展组件与插件...', category: 'plugins' },
  { pattern: /profile-ready.*packages=(\d+)/i, text: '已就绪扩展插件运行环境...', category: 'plugins' },
  { pattern: /clean rebuild.*succeeded/i, text: '纯净环境构建就绪...', category: 'recovery' },
  { pattern: /dsh web:\s*https?:\/\//i, text: '本地服务已就绪，正在渲染探索界面...', category: 'ready' },
]

export function formatStartupActivity(stream, line) {
  if (typeof line !== 'string') return undefined
  const trimmed = line.trim()
  if (!trimmed || trimmed === RUNTIME_PIPE_READY_LINE || trimmed === RUNTIME_HTTP_READY_LINE) return undefined
  if (stream === 'stdout' && trimmed.startsWith('[runtime-startup]')) {
    const phase = /^\[runtime-startup\] ([a-z-]+)=\d+ms$/u.exec(trimmed)?.[1]
    const text = RUNTIME_ACTIVITY.get(phase)
    return text ? { text, category: 'runtime', raw: trimmed.slice(0, 80) } : undefined
  }

  for (const item of KNOWN_ACTIVITIES) {
    if (item.pattern.test(trimmed)) {
      return { text: item.text, category: item.category, raw: trimmed.slice(0, 80) }
    }
  }

  // Handle generic plugin loading pattern or clean line
  const pluginMatch = trimmed.match(/(?:loading|applying|starting)\s+([@a-z0-9_./-]+)/i)
  if (pluginMatch) {
    return { text: `正在载入扩展: ${pluginMatch[1]}`, category: 'plugin', raw: trimmed.slice(0, 80) }
  }

  if (stream === 'stdout' && trimmed.length > 3 && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return { text: trimmed.slice(0, 60), category: 'general', raw: trimmed.slice(0, 80) }
  }

  return undefined
}
