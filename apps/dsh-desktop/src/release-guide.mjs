import { DESKTOP_MANIFEST_VERSION } from './app-version.mjs'
import { deferModalReveal } from './modal-reveal.mjs'
import { releaseChanges } from './release-guide-6.0.mjs'
import {
  claimVersionPrompt,
  isVersionPromptShown,
  markVersionPromptPending,
  markVersionPromptShown,
} from './version-prompt-state.mjs'

export const RELEASE_GUIDE_VERSION = DESKTOP_MANIFEST_VERSION
export const RELEASE_GUIDE_SURFACE_ID = 'dsh-desktop-release-guide'

const HISTORICAL_RELEASE_GUIDES = Object.freeze({
  '6.0.0': Object.freeze({
    zh: Object.freeze({
      badge: '全量功能指南',
      title: 'Agent 工作台 6.0',
      subtitle: '多助手工作台与侧边栏重构、网页电脑操控与 nbfast、跨设备协作与检查点、增强截屏与全链路隐私；每次升级持续保留全部功能清单。',
      allUpdates: '全部更新（{count}）',
      highlights: '返回亮点',
      topicsSummary: '{topics} 大主题 · 每次升级持续保留',
      jump: '跳转到主题',
      groups: releaseChanges.zh,
      hint: '所有已发布功能将随每次升级持续保留，可随时在顶部「新功能」回顾',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({
          id: 'workbench-and-modes',
          icon: 'sparkles',
          title: '多助手工作台与双模式重构',
          description: '会话内切换 Gemini、Codex、OpenCode 与聚合中转，支持 /acp 并排、专业/办公双模式与全新侧边栏；运行中支持插话、排队、/side 旁问与划词追问。',
          tags: Object.freeze(['多助手 /acp', '插话排队', '旁问划词', '双模式侧栏']),
          actionLabel: '配置模型与助手',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'automation-and-nbfast',
          icon: 'terminal',
          title: '网页电脑操控与 nbfast 加速',
          description: 'ningbaiuse 支持网页表单核对、Windows 窗口防误点控件定位与按需预览；nbfast 提供仓库地图、AST 搜索、批读校验编辑与终端去噪省流。',
          tags: Object.freeze(['表单核对', '防误点校验', 'AST/批读', '去噪省流']),
          actionLabel: '打开拓展坞',
          actionKind: 'dock',
        }),
        Object.freeze({
          id: 'collab-knowledge-recovery',
          icon: 'inbox',
          title: '跨设备协作、文档与安全恢复',
          description: '支持任务动态、审批收件箱、手机 /m 续办、飞书/钉钉/企微通知与桌宠；Ctrl+K 搜知识库、直读 Office/PDF，支持检查点还原、图表、小应用与截屏。',
          tags: Object.freeze(['手机/IM', 'Ctrl+K 检索', '检查点还原', '小应用/截屏']),
          actionLabel: '打开审批收件箱',
          actionKind: 'agent-inbox',
        }),
        Object.freeze({
          id: 'privacy-ssh-performance',
          icon: 'shield',
          title: '全链路隐私防护与桌面升级',
          description: '隐私胶囊实时审计出站域名，发送前拦截疑似密钥，敏感文件单次审批并隔离 Shell/MCP 环境；支持 OpenSSH 跳板机与主机密钥核对、加速更新及启动提速。',
          tags: Object.freeze(['密钥与出站', '子进程隔离', 'OpenSSH', '加速提速']),
          actionLabel: '查看隐私与安全',
          actionKind: 'privacy',
        }),
      ]),
    }),
    en: Object.freeze({
      badge: 'Feature Guide',
      title: 'Agent Workbench 6.0',
      subtitle: 'Multi-agent workbench & sidebar redesign, browser/desktop control with nbfast, cross-device tasks & checkpoints, enhanced capture and privacy — preserved across every upgrade.',
      allUpdates: 'All updates ({count})',
      highlights: 'Back to highlights',
      topicsSummary: '{topics} topics · preserved on every upgrade',
      jump: 'Jump to topic',
      groups: releaseChanges.en,
      hint: "Every shipped capability stays preserved here across upgrades — reopen from What's New anytime",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({
          id: 'workbench-and-modes',
          icon: 'sparkles',
          title: 'Multi-Agent Workbench & Modes',
          description: 'Switch local Gemini, Codex, OpenCode and relays per chat with /acp panels, Pro/Office modes and a cleaner sidebar; steer, queue, /side or quote-ask live.',
          tags: Object.freeze(['/acp agents', 'Steer/queue', 'Side & quote', 'Pro/Office']),
          actionLabel: 'Configure models',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'automation-and-nbfast',
          icon: 'terminal',
          title: 'Browser, Desktop & nbfast',
          description: 'ningbaiuse verifies web forms, guards ambiguous Windows clicks and supports visual previews; nbfast adds repo maps, AST search, safe edits and compact logs.',
          tags: Object.freeze(['Form verify', 'Safe match', 'AST/batch', 'Compact logs']),
          actionLabel: 'Open Extension Dock',
          actionKind: 'dock',
        }),
        Object.freeze({
          id: 'collab-knowledge-recovery',
          icon: 'inbox',
          title: 'Cross-Device, Docs & Recovery',
          description: 'Track Task activity, Approval Inbox, mobile /m, Feishu/DingTalk/WeCom alerts and whale companion; Ctrl+K search, Office/PDF, checkpoints, mini-apps & capture.',
          tags: Object.freeze(['Mobile & IM', 'Ctrl+K docs', 'Checkpoints', 'Apps/capture']),
          actionLabel: 'Open Approval Inbox',
          actionKind: 'agent-inbox',
        }),
        Object.freeze({
          id: 'privacy-ssh-performance',
          icon: 'shield',
          title: 'Privacy Shield, SSH & Speed',
          description: 'Audit outbound domains, catch secrets before sending, approve sensitive reads and isolate subprocesses; adds OpenSSH host-key verification and faster startup.',
          tags: Object.freeze(['DLP & audit', 'Env isolation', 'OpenSSH', 'Faster boot']),
          actionLabel: 'Privacy & Security',
          actionKind: 'privacy',
        }),
      ]),
    }),
  }),
  '5.7.0': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: 'DeepSeek Harness Desktop 5.7.0',
      subtitle: '在「隐私与安全」中查看网络访问，管理模型请求和本地工具可读的信息。',
      hint: '可在帮助菜单中再次打开「本版本新功能」',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({ id: 'prompt-privacy', icon: 'inbox', title: '发送前检查敏感内容',
          description: '草稿命中密钥等规则时，可返回编辑、用占位符替换或原样发送。使用本机模型时可选择免打扰。',
          actionLabel: '查看模型设置', actionKind: 'models' }),
        Object.freeze({ id: 'privacy-audit', icon: 'layout', title: '查看出站域名',
          description: '从拓展坞的隐私胶囊查看出站域名、最近拦截和自检结果，进入设置可单独调整遥测与匿名统计。',
          actionLabel: '打开拓展坞', actionKind: 'dock' }),
        Object.freeze({ id: 'sensitive-files', icon: 'inbox', title: '审批敏感文件读取',
          description: '工具读取 SSH 密钥或环境配置等敏感文件时，可拒绝本次请求或单次放行。' }),
        Object.freeze({ id: 'subprocess-privacy', icon: 'terminal', title: '管理子进程环境和联网',
          description: '查看隐藏的环境变量名并添加豁免。可为遵循代理设置的 Shell 或 MCP 子进程开启域名白名单。' }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'DeepSeek Harness Desktop 5.7.0',
      subtitle: 'Use Privacy & Security to review connections and control what model requests and local tools can read.',
      hint: "Reopen What's New from the Help menu",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({ id: 'prompt-privacy', icon: 'inbox', title: 'Review sensitive text before sending',
          description: 'When a draft contains a possible secret, edit it, replace the match, or send it as written. You can skip these prompts for local models.',
          actionLabel: 'Open Model Settings', actionKind: 'models' }),
        Object.freeze({ id: 'privacy-audit', icon: 'layout', title: 'Inspect outbound connections',
          description: 'Open the privacy badge in the dock to see domains, recent blocks, and self-check results. Adjust telemetry and anonymous statistics separately in settings.',
          actionLabel: 'Open Dock', actionKind: 'dock' }),
        Object.freeze({ id: 'sensitive-files', icon: 'inbox', title: 'Approve sensitive file reads',
          description: 'Deny a request or grant access once when a tool asks to read an SSH key, an environment file, or another protected path.' }),
        Object.freeze({ id: 'subprocess-privacy', icon: 'terminal', title: 'Control subprocess access',
          description: 'Review hidden environment variable names and add exceptions. Enable a domain allowlist for shell and MCP subprocesses that honor proxy settings.' }),
      ]),
    }),
  }),
  '5.7.0-test.1': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: '欢迎使用 DeepSeek Harness Desktop',
      subtitle: '在对话中使用本机 Agent、读取资料和运行工具，并通过检查点审查工作区改动。',
      hint: '可在顶部「帮助 → 本版本新功能」随时查看',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({
          id: 'acp-and-nbfast',
          icon: 'terminal',
          title: '会话级 ACP 与 nbfast',
          description: '在对话中选择本机 Agent。用 nbfast 查看代码大纲、搜索语法结构、预览改写，并按需读取完整命令输出。',
          actionLabel: '查看模型设置',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'documents-and-search',
          icon: 'inbox',
          title: '文档读取与本地搜索',
          description: '拖入 Office 或 PDF 文档，也可提取已授权的网页。按工作区或日期检索记忆、本人会话和选入知识库的资料。',
        }),
        Object.freeze({
          id: 'apps-and-diagrams',
          icon: 'layout',
          title: 'MCP Apps 与图表导出',
          description: '在聊天卡片中与已配置的 MCP 工具交互。Mermaid 图表可离线渲染，并导出 SVG 或 PNG。',
        }),
        Object.freeze({
          id: 'workspace-checkpoints',
          icon: 'sparkles',
          title: '工作区检查点',
          description: '在轮次结束后对比文件改动。确认后可恢复单个文件或整轮改动，也可撤销恢复。',
        }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'Welcome to DeepSeek Harness Desktop',
      subtitle: 'Use local agents, read documents, and run tools in a conversation. Review workspace changes with checkpoints.',
      hint: "Reopen anytime via Help → What's New",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({
          id: 'acp-and-nbfast',
          icon: 'terminal',
          title: 'Per-conversation ACP and nbfast',
          description: 'Choose a local agent for the conversation. Use nbfast to explore code outlines, search syntax, preview rewrites, and retrieve full command output.',
          actionLabel: 'Open Model Settings',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'documents-and-search',
          icon: 'inbox',
          title: 'Document reading and local search',
          description: 'Drop in Office documents and PDFs, or extract a web page you approve. Search memories, your conversations, and selected knowledge sources by workspace or date.',
        }),
        Object.freeze({
          id: 'apps-and-diagrams',
          icon: 'layout',
          title: 'MCP Apps and diagram export',
          description: 'Interact with configured MCP tools in chat cards. Render Mermaid diagrams offline and export them as SVG or PNG.',
        }),
        Object.freeze({
          id: 'workspace-checkpoints',
          icon: 'sparkles',
          title: 'Workspace checkpoints',
          description: 'Compare file changes at the end of a turn. Review and confirm a single-file or whole-turn restore, and undo it if needed.',
        }),
      ]),
    }),
  }),
  '5.6.0': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: '欢迎使用 DeepSeek Harness Desktop 5.6.0',
      subtitle: '多助手同窗协作、读写代码更省额度、Ctrl+K 秒搜历史、改文件自带恢复点，并内置国内加速更新。',
      hint: '可随时点击顶部状态栏「新功能」再次查看',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({
          id: 'acp-and-nbfast',
          icon: 'terminal',
          title: '多助手切换与省流加速',
          description: '在模型菜单或右侧栏随时切换 Gemini、Codex、OpenCode 协作；内置 nbfast 批量读写代码更省额度，底部可查看省流统计。',
          actionLabel: '查看模型设置',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'search-docs-and-office',
          icon: 'search',
          title: 'Ctrl+K 搜索与办公文档直读',
          description: '一键搜遍历史对话与工作区文档；拖入 Word、Excel、PPT、PDF 直接解析，办公模式输入栏更干净专注。',
        }),
        Object.freeze({
          id: 'checkpoints-and-artifacts',
          icon: 'history',
          title: '改文件恢复点与流程图存图',
          description: '每轮修改自动留档，支持左右分栏对比、单文件或整轮还原及撤销；流程图可离线渲染并导出 SVG/PNG 图片。',
        }),
        Object.freeze({
          id: 'cdn-im-and-reliability',
          icon: 'bolt',
          title: '国内加速更新与飞书钉钉企微通知',
          description: '内置国内加速下载线路并在异常时自动切回 GitHub；支持飞书/钉钉/企微通知、按需桌面操控及多项稳定性修复。',
          actionLabel: '打开拓展坞',
          actionKind: 'dock',
        }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'Welcome to DeepSeek Harness Desktop 5.6.0',
      subtitle: 'Switch local AI assistants, save tokens on code edits, search history with Ctrl+K, undo file changes safely, and update faster.',
      hint: "Reopen anytime from What's New in the top bar",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({
          id: 'acp-and-nbfast',
          icon: 'terminal',
          title: 'Local Assistants & Token Savings',
          description: 'Switch between Gemini, Codex, and OpenCode from the model menu or right sidebar; nbfast reads and edits code cleanly while tracking saved tokens.',
          actionLabel: 'Open Model Settings',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'search-docs-and-office',
          icon: 'search',
          title: 'Ctrl+K Search & Office Documents',
          description: 'Search past chats and project docs in seconds, drop in Word/Excel/PPT/PDF files directly, and enjoy a cleaner Office-mode composer.',
        }),
        Object.freeze({
          id: 'checkpoints-and-artifacts',
          icon: 'history',
          title: 'Safe Restore Points & Diagram Export',
          description: 'Compare edits side by side after each turn, restore individual files or whole turns, undo restores, and export Mermaid diagrams to SVG or PNG.',
        }),
        Object.freeze({
          id: 'cdn-im-and-reliability',
          icon: 'bolt',
          title: 'Faster Updates & Team Notifications',
          description: 'Built-in faster update mirror with automatic GitHub fallback, Feishu/DingTalk/WeCom alerts, on-demand desktop control, and key stability fixes.',
          actionLabel: 'Open Extension Dock',
          actionKind: 'dock',
        }),
      ]),
    }),
  }),
  '5.5.0': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: '欢迎使用 DeepSeek Harness Desktop',
      subtitle: '在原生对话中使用办公连接器，并按所在地区选择更新下载线路。',
      hint: '可在顶部「帮助 → 本版本新功能」随时查看',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({
          id: 'work-mode',
          icon: 'layout',
          title: '办公模式',
          description: '在侧边栏切换到办公模式，从输入框上方连接飞书等八款办公应用。',
        }),
        Object.freeze({
          id: 'acp-local',
          icon: 'terminal',
          title: 'ACP v1 与本机 Antigravity',
          description: '支持符合 ACP v1 的本地 Agent。Antigravity 账号授权仅用于本机人工交互。',
          actionLabel: '查看模型设置',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'plugin-attribution',
          icon: 'inbox',
          title: '内置插件归属',
          description: '在拓展坞查看内置插件的来源与维护者。',
          actionLabel: '打开拓展坞',
          actionKind: 'dock',
        }),
        Object.freeze({
          id: 'update-downloads',
          icon: 'sparkles',
          title: '更新下载线路',
          description: '在更新面板自动或手动选线。默认使用 GitHub，配置 CDN 后可按地区优先尝试。',
        }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'Welcome to DeepSeek Harness Desktop',
      subtitle: 'Use office connectors in native conversations and choose an update download route for your region.',
      hint: "Reopen anytime via Help → What's New",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({
          id: 'work-mode',
          icon: 'layout',
          title: 'Work Mode',
          description: 'Switch to Work Mode in the sidebar and connect Feishu and seven other office apps above the composer.',
        }),
        Object.freeze({
          id: 'acp-local',
          icon: 'terminal',
          title: 'ACP v1 and local Antigravity',
          description: 'Connect local ACP v1 agents. Antigravity account authorization requires direct local interaction.',
          actionLabel: 'Open Model Settings',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'plugin-attribution',
          icon: 'inbox',
          title: 'Built-in plugin attribution',
          description: 'Find source and maintainer details for built-in plugins in the Extension Dock.',
          actionLabel: 'Open Extension Dock',
          actionKind: 'dock',
        }),
        Object.freeze({
          id: 'update-downloads',
          icon: 'sparkles',
          title: 'Update download routes',
          description: 'Choose an automatic or manual route in the update panel. GitHub is the default, with regional priority for a configured CDN.',
        }),
      ]),
    }),
  }),
  '5.4.0': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: '欢迎使用 DeepSeek Harness Desktop',
      subtitle: '本次更新围绕模型接入、多 Agent 协作与原生界面一致性做了全面升级。',
      hint: '可在顶部「帮助 → 本版本新功能」随时查看',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({
          id: 'bai-relay',
          icon: 'sparkles',
          title: '聚合模型中转（bai）全新引导',
          description: '支持在登录前预览 Claude / GPT / Gemini / DeepSeek 系列，限流或超时支持一键切到中转继续对话。',
          actionLabel: '查看模型设置',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'agent-inbox',
          icon: 'inbox',
          title: '多 Agent 审批收件箱',
          description: '从顶部「展开工具」一键直达，在居中独立弹窗中集中处理待审批调用与工作区 Git Diff 总览。',
          actionLabel: '打开审批收件箱',
          actionKind: 'agent-inbox',
        }),
        Object.freeze({
          id: 'antigravity-cli',
          icon: 'terminal',
          title: 'Antigravity CLI (Gemini) 接入',
          description: '自动检测本机 agy 环境并同步可用 Gemini 模型，零手动配置即可在模型选择器中直接使用。',
          actionLabel: '前往配置',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'dock-and-window',
          icon: 'layout',
          title: '拓展坞规整与窗口直觉优化',
          description: '拓展坞层级与卡片风格全面统一，支持数据目录迁移；点减号最小化到底部栏，点叉号驻留托盘。',
          actionLabel: '打开拓展坞',
          actionKind: 'dock',
        }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'Welcome to DeepSeek Harness Desktop',
      subtitle: 'Key improvements across multi-model relay onboarding, multi-agent approvals, and native UI consistency.',
      hint: "Reopen anytime via Help → What's New",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({
          id: 'bai-relay',
          icon: 'sparkles',
          title: 'Multi-Model Relay (bai) Onboarding',
          description: 'Preview Claude, GPT, Gemini, and DeepSeek families before signing in, with quick switch recovery on rate limits or timeouts.',
          actionLabel: 'Open Model Settings',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'agent-inbox',
          icon: 'inbox',
          title: 'Multi-Agent Approval Inbox',
          description: 'Launch from "+ Tools" into a clean centered modal to review pending tool approvals and workspace diff summaries.',
          actionLabel: 'Open Approval Inbox',
          actionKind: 'agent-inbox',
        }),
        Object.freeze({
          id: 'antigravity-cli',
          icon: 'terminal',
          title: 'Antigravity CLI (Gemini)',
          description: 'Automatically detects your local agy runtime and syncs available Gemini models with zero manual configuration.',
          actionLabel: 'Configure Provider',
          actionKind: 'models',
        }),
        Object.freeze({
          id: 'dock-and-window',
          icon: 'layout',
          title: 'Extension Dock & Window Polish',
          description: 'Unified navigation and native cards across Extension Dock plus data directory migration; minimize stays on taskbar, close goes to tray.',
          actionLabel: 'Open Extension Dock',
          actionKind: 'dock',
        }),
      ]),
    }),
  }),
})

const LATEST_CUMULATIVE_GUIDE = HISTORICAL_RELEASE_GUIDES['6.0.0']

function guideWithReleaseHighlights(previous, { id, title, subtitle, topic, allUpdates, topicsSummary, items }) {
  const entries = Object.freeze(items.map(({ id, title, description }) => Object.freeze({ id, title, description })))
  const group = Object.freeze({ id, title: topic, entries })
  return Object.freeze({
    ...previous,
    title, subtitle,
    allUpdates: allUpdates ?? previous.allUpdates,
    topicsSummary: topicsSummary ?? previous.topicsSummary,
    items: Object.freeze(items.map(Object.freeze)),
    groups: Object.freeze([group, ...previous.groups]),
  })
}

const RELEASE_GUIDE_620 = Object.freeze({
  zh: guideWithReleaseHighlights(LATEST_CUMULATIVE_GUIDE.zh, {
    id: 'desktop-6-2',
    title: 'DeepSeek Harness Desktop 6.2.0',
    subtitle: '本次重点改善模型使用、插件安装与恢复、内置升级和默认隐私策略。',
    topic: '6.2.0 修复与改进',
    allUpdates: '功能与更新（{count}）',
    topicsSummary: '{topics} 个功能与更新主题',
    items: [
      { id: 'model-preferences', icon: 'sparkles', title: '模型设置更稳定',
        description: '只保存改过的模型设置，保留随后写入的选择，并统一桌面与手机上的模型选择规则。',
        tags: ['模型偏好', '手机同步', '本机助手'], actionLabel: '查看模型设置', actionKind: 'models' },
      { id: 'extension-recovery', icon: 'layout', title: '插件安装与恢复更可靠',
        description: '预设先核对插件版本和完整性再准备安装。失败可以清理暂存后重试，诊断仍可读取已保存的恢复记录。',
        tags: ['市场安装', '预设导入', '诊断恢复'], actionLabel: '打开拓展坞', actionKind: 'dock' },
      { id: 'desktop-updates', icon: 'terminal', title: '升级与组件下载更稳',
        description: '切换更新频道后只采用当前频道的结果。下载会核对安装包，取消和本地文件错误不会触发不必要的重复下载。',
        tags: ['内置升级', '镜像线路', '组件下载'], actionLabel: '打开拓展坞', actionKind: 'dock' },
      { id: 'privacy-defaults', icon: 'shield', title: '减少隐私确认打扰',
        description: '默认关闭额外会话日志上传、对话 DLP 和敏感路径读取确认。发送给所选模型的内容按正常流程处理。',
        tags: ['默认少打扰', '会话日志', '按需保护'], actionLabel: '查看隐私与安全', actionKind: 'privacy' },
    ],
  }),
  en: guideWithReleaseHighlights(LATEST_CUMULATIVE_GUIDE.en, {
    id: 'desktop-6-2',
    title: 'DeepSeek Harness Desktop 6.2.0',
    subtitle: 'This release improves model settings, plugin recovery, in-app updates, and the default privacy experience.',
    topic: '6.2.0 fixes and improvements',
    allUpdates: 'Features and changes ({count})',
    topicsSummary: '{topics} feature and update topics',
    items: [
      { id: 'model-preferences', icon: 'sparkles', title: 'Reliable Model Settings',
        description: 'Save only edited model preferences, preserve later selections, and use the same model selection rules on Desktop and mobile.',
        tags: ['Model preferences', 'Mobile', 'Local assistants'], actionLabel: 'Open Model Settings', actionKind: 'models' },
      { id: 'extension-recovery', icon: 'layout', title: 'Safer Plugin Installs and Recovery',
        description: 'Preset imports verify plugin versions and integrity before staging. Failed installs can be retried after cleanup, and diagnostics can still read committed recovery records.',
        tags: ['Marketplace', 'Preset import', 'Diagnostics'], actionLabel: 'Open Extension Dock', actionKind: 'dock' },
      { id: 'desktop-updates', icon: 'terminal', title: 'Reliable Updates and Component Downloads',
        description: 'After a channel switch, only the current channel can supply the update. Downloads verify installer integrity and avoid unnecessary retries after cancellation or local file errors.',
        tags: ['In-app updates', 'Mirrors', 'Components'], actionLabel: 'Open Extension Dock', actionKind: 'dock' },
      { id: 'privacy-defaults', icon: 'shield', title: 'Less Intrusive Privacy Defaults',
        description: 'Extra session-log uploads, conversation DLP, and sensitive-path confirmations are off by default. Content sent to your selected model follows the normal request flow.',
        tags: ['Fewer prompts', 'Session logs', 'Opt-in protection'], actionLabel: 'Open Privacy and Security', actionKind: 'privacy' },
    ],
  }),
})

const RELEASE_GUIDE_621 = Object.freeze({
  zh: guideWithReleaseHighlights(RELEASE_GUIDE_620.zh, {
    id: 'desktop-6-2-1',
    title: 'DeepSeek Harness Desktop 6.2.1',
    subtitle: '本次修复市场皮肤切换、配置恢复和 Windows 更新校验。',
    topic: '6.2.1 修复与改进',
    items: [
      { id: 'market-skin-preferences', icon: 'layout', title: '切换市场皮肤保留背景设置',
        description: '从市场切换皮肤时保留皮肤中心的背景和其他偏好。',
        actionLabel: '打开拓展坞', actionKind: 'dock' },
      { id: 'profile-recovery', icon: 'sparkles', title: '配置恢复保留现有设置',
        description: '配置恢复记录异常时保留现有文件，并在启动时提示检查。',
        actionLabel: '查看模型设置', actionKind: 'models' },
      { id: 'windows-update-verification', icon: 'terminal', title: 'Windows 更新核验更可靠',
        description: '已完成的更新会保留成功结果，发布流程核对实际安装包及更新文件的一致性。' },
    ],
  }),
  en: guideWithReleaseHighlights(RELEASE_GUIDE_620.en, {
    id: 'desktop-6-2-1',
    title: 'DeepSeek Harness Desktop 6.2.1',
    subtitle: 'Fixes marketplace skin switching, profile recovery, and Windows update verification.',
    topic: '6.2.1 fixes and improvements',
    items: [
      { id: 'market-skin-preferences', icon: 'layout', title: 'Keep Backgrounds When Switching Skins',
        description: 'Switching marketplace skins preserves your Skin Center backgrounds and other preferences.',
        actionLabel: 'Open Extension Dock', actionKind: 'dock' },
      { id: 'profile-recovery', icon: 'sparkles', title: 'Preserve Profile Settings During Recovery',
        description: 'Invalid recovery records leave current files in place and surface a review prompt at startup.',
        actionLabel: 'Open Model Settings', actionKind: 'models' },
      { id: 'windows-update-verification', icon: 'terminal', title: 'More Reliable Windows Update Verification',
        description: 'Completed updates retain their success result, and release checks compare the actual installer and its update metadata.' },
    ],
  }),
})

const RELEASE_GUIDE_622 = Object.freeze({
  zh: guideWithReleaseHighlights(RELEASE_GUIDE_621.zh, {
    id: 'desktop-6-2-2',
    title: 'DeepSeek Harness Desktop 6.2.2',
    subtitle: '本次修复市场皮肤切换中断后的恢复和重试，并统一启动时的配置名称校验。',
    topic: '6.2.2 修复与改进',
    items: [
      { id: 'market-skin-interruption', icon: 'layout', title: '换肤中断后保护现有设置',
        description: '切换市场皮肤时意外退出，下次启动会恢复未完成的修改，并保留后来保存的设置。',
        actionLabel: '打开拓展坞', actionKind: 'dock' },
      { id: 'market-skin-retry', icon: 'sparkles', title: '重试换肤与配置恢复更可靠',
        description: '恢复时可识别并清理已退出进程留下的文件锁，仍在使用的锁会继续保护配置。' },
      { id: 'profile-name-validation', icon: 'terminal', title: '配置名称校验保持一致',
        description: '桌面启动、内核运行、配置恢复和诊断使用同一套名称校验规则，兼容现有配置。',
        actionLabel: '查看模型设置', actionKind: 'models' },
    ],
  }),
  en: guideWithReleaseHighlights(RELEASE_GUIDE_621.en, {
    id: 'desktop-6-2-2',
    title: 'DeepSeek Harness Desktop 6.2.2',
    subtitle: 'Improves recovery and retries after interrupted marketplace skin changes and unifies profile name validation.',
    topic: '6.2.2 fixes and improvements',
    items: [
      { id: 'market-skin-interruption', icon: 'layout', title: 'Keep Settings After Interrupted Skin Changes',
        description: 'After an unexpected exit during a marketplace skin change, startup recovers the unfinished change and preserves settings saved later.',
        actionLabel: 'Open Extension Dock', actionKind: 'dock' },
      { id: 'market-skin-retry', icon: 'sparkles', title: 'Reliable Skin Retries and Profile Recovery',
        description: 'Recovery can clear file locks left behind by an exited process. Active locks continue to protect your settings.' },
      { id: 'profile-name-validation', icon: 'terminal', title: 'Consistent Profile Name Validation',
        description: 'Desktop startup, the runtime, profile recovery and diagnostics share the same name validation rules and continue to support existing profiles.',
        actionLabel: 'Open Model Settings', actionKind: 'models' },
    ],
  }),
})

const RELEASE_GUIDE_623 = Object.freeze({
  zh: guideWithReleaseHighlights(RELEASE_GUIDE_622.zh, {
    id: 'desktop-6-2-3',
    title: 'DeepSeek Harness Desktop 6.2.3',
    subtitle: '本次统一配置目录规则、强化启动修复验证，并同步记忆组件构建产物。',
    topic: '6.2.3 修复与改进',
    items: [
      { id: 'managed-profile-paths', icon: 'layout', title: '桌面和插件使用同一套配置目录规则', description: '桌面启动、运行时和恢复流程共用配置目录规则。独立运行的本地搜索和 Windows 控制插件也遵循这套默认规则。', actionLabel: '打开拓展坞', actionKind: 'dock' },
      { id: 'startup-repair', icon: 'sparkles', title: '强化启动自动修复验证', description: '自动修复使用同一套运行时支持规则。新增场景覆盖实际的启动、修复和重试链路。', actionLabel: '查看模型设置', actionKind: 'models' },
      { id: 'memory-runtime-build', icon: 'terminal', title: '记忆组件与源码保持同步', description: '补齐记忆组件在构建产物中的既有逻辑，并增加产物契约检查，避免安装包继续使用旧实现。' },
    ],
  }),
  en: guideWithReleaseHighlights(RELEASE_GUIDE_622.en, {
    id: 'desktop-6-2-3',
    title: 'DeepSeek Harness Desktop 6.2.3',
    subtitle: 'Consistent profile paths, stronger startup repair verification, and a current Memory build.',
    topic: '6.2.3 fixes and improvements',
    items: [
      { id: 'managed-profile-paths', icon: 'layout', title: 'Consistent Profile Paths Across Desktop and Plugins', description: 'Startup, runtime and recovery share the same profile path rules. Standalone Local Search and Windows Control use the same defaults.', actionLabel: 'Open Extension Dock', actionKind: 'dock' },
      { id: 'startup-repair', icon: 'sparkles', title: 'Stronger Startup Repair Verification', description: 'Automatic repair shares the runtime support rules. New scenarios cover the actual startup, repair and retry path.', actionLabel: 'Open Model Settings', actionKind: 'models' },
      { id: 'memory-runtime-build', icon: 'terminal', title: 'Memory Build Matches Its Source', description: 'The packaged Memory component includes its existing source behavior. An artifact contract check guards against shipping an older implementation.' },
    ],
  }),
})

const RELEASE_GUIDE_700 = Object.freeze({
  zh: guideWithReleaseHighlights(RELEASE_GUIDE_623.zh, {
    id: 'desktop-7-0-0',
    title: 'DeepSeek Harness Desktop 7.0.0',
    subtitle: '7.0 新能力：本机自主成长、效率与省流优化、Pilot 主动工作流及桌宠热启停修复。',
    topic: '7.0 新能力与体验优化',
    items: [
      {
        id: 'evolution-growth',
        icon: 'sparkles',
        title: '本机成长中心、记忆复用证据与技能提炼',
        description: '对话内展示可核对的记忆与技能复用来源，空闲复盘纳入用户纠偏，并将记忆与技能趋势合并至近 30 天成长报告。',
        actionLabel: '打开拓展坞',
        actionKind: 'dock',
      },
      {
        id: 'efficiency-and-value',
        icon: 'layout',
        title: '对话缓存省流、Loop Guard 与性价比自适应推理',
        description: '按模型真实上下文窗口动态控制注入与预算，拦截重复读/失败重试/重复派发，支持按任务复杂度自适应调节推理档位并接入 bai 实时费率。',
        actionLabel: '查看模型设置',
        actionKind: 'models',
      },
      {
        id: 'pilot-workflows-and-packs',
        icon: 'terminal',
        title: 'Pilot 主动工作流与四套社区工作包',
        description: '支持目录变动、网页更新与任务状态触发自动执行并受预算与审批约束；拓展坞预置开发者、办公、研究与创作四套开箱即用工作包。',
        actionLabel: '打开拓展坞',
        actionKind: 'dock',
      },
      {
        id: 'pet-and-native-ui',
        icon: 'shield',
        title: '原生极简界面打磨与桌宠生命周期修复',
        description: '统一拓展坞与各设置卡片原生风格，彻底修复大肥鱼与 Q 版鲸鱼桌宠重启自动关闭、切换回弹及热加载失效问题。',
      },
    ],
  }),
  en: guideWithReleaseHighlights(RELEASE_GUIDE_623.en, {
    id: 'desktop-7-0-0',
    title: 'DeepSeek Harness Desktop 7.0.0',
    subtitle: '7.0 brings local growth, efficiency and caching optimizations, Pilot proactive workflows, and pet lifecycle fixes.',
    topic: '7.0 highlights and refinements',
    items: [
      {
        id: 'evolution-growth',
        icon: 'sparkles',
        title: 'Local Growth Center, Reuse Evidence & Skill Distillation',
        description: 'Shows verifiable memory and skill reuse evidence in chat, includes user corrections in idle review, and merges memory and skill reuse into 30-day growth trends.',
        actionLabel: 'Open Extension Dock',
        actionKind: 'dock',
      },
      {
        id: 'efficiency-and-value',
        icon: 'layout',
        title: 'Prompt Cache Savings, Loop Guard & Adaptive Reasoning',
        description: 'Tracks real per-model context windows and prompt-prefix stability, blocks redundant tool loops, adapts Value Mode reasoning effort by complexity, and bridges live bai pricing.',
        actionLabel: 'Open Model Settings',
        actionKind: 'models',
      },
      {
        id: 'pilot-workflows-and-packs',
        icon: 'terminal',
        title: 'Pilot Proactive Workflows & 4 Community Work Packs',
        description: 'Runs budget- and approval-gated workflows on folder, web, or task-state events, alongside 4 ready-to-import work packs in the Extension Dock.',
        actionLabel: 'Open Extension Dock',
        actionKind: 'dock',
      },
      {
        id: 'pet-and-native-ui',
        icon: 'shield',
        title: 'Native UI Polish & Companion Pet Lifecycle Fix',
        description: 'Unifies Extension Dock and settings surfaces with native minimalism, and fixes restart persistence and hot-toggle visibility for both Dafeiyu and Q-version pets.',
      },
    ],
  }),
})

const PREVIOUS_RELEASE_GUIDES = Object.freeze({
  ...HISTORICAL_RELEASE_GUIDES,
  '6.1.0': LATEST_CUMULATIVE_GUIDE,
  '6.2.0': RELEASE_GUIDE_620,
  '6.2.1': RELEASE_GUIDE_621,
  '6.2.2': RELEASE_GUIDE_622,
  '6.2.3': RELEASE_GUIDE_623,
  '7.0.0': RELEASE_GUIDE_700,
  '7.1.0': Object.freeze({
    zh: Object.freeze({ ...RELEASE_GUIDE_700.zh, title: 'DeepSeek Harness Desktop 7.1.0' }),
    en: Object.freeze({ ...RELEASE_GUIDE_700.en, title: 'DeepSeek Harness Desktop 7.1.0' }),
  }),
  '8.0.0': Object.freeze({
    zh: guideWithReleaseHighlights(RELEASE_GUIDE_700.zh, {
      id: 'desktop-8-0-0', title: 'DeepSeek Harness Desktop 8.0.0',
      subtitle: 'ningbainb 社区版 · 从上次停下的地方继续，在工作收件箱查看结果。',
      topic: '8.0 个人 AI 工作系统',
      items: [
        { id: 'work-home', icon: 'layout', title: '在工作首页接续项目', description: '从空白会话或任务看板打开工作首页，记录项目决定与资料，起草下一步。启用本机任务复盘后，可查看重复工作的时间规律并确认定时执行。', actionLabel: '打开工作首页', actionKind: 'work-home' },
        { id: 'trusted-delivery', icon: 'shield', title: '集中处理交付与复核', description: '从 AI 工作收件箱查看待办和交付。在任务详情检查必含文字和 JSON 字段，可记住或清除检查项。另行授权后，模型可分工复核、修订并复验文字。', actionLabel: '打开工作收件箱', actionKind: 'work-inbox' },
        { id: 'local-apps', icon: 'terminal', title: '用对话创建私人表格', description: '说明所需的字段，创建能搜索和汇总的本地表格。核对 AI 起草的记录后再保存，支持撤销与模板分享。', actionLabel: '打开私人应用', actionKind: 'private-apps' },
        { id: 'model-efficiency', icon: 'sparkles', title: '看懂模型状态与缓存费用', description: '查看模型能力检测与异常恢复情况。用量页按请求记录的费率和币种展示缓存费用差额，分开标记缺少计价依据的请求。', actionLabel: '查看模型设置', actionKind: 'models' },
      ],
    }),
    en: guideWithReleaseHighlights(RELEASE_GUIDE_700.en, {
      id: 'desktop-8-0-0', title: 'DeepSeek Harness Desktop 8.0.0',
      subtitle: 'ningbainb Community Edition · Resume a project and review deliveries in your work inbox.',
      topic: '8.0 Personal AI workspace',
      items: [
        { id: 'work-home', icon: 'layout', title: 'Pick up a project in Work home', description: 'Open Work home from a blank conversation or Task Board to record decisions and references or draft a follow-up. Enable local review to discover recurring work and confirm a schedule.', actionLabel: 'Open Work home', actionKind: 'work-home' },
        { id: 'trusted-delivery', icon: 'shield', title: 'Review deliveries in one place', description: 'Open the AI work inbox to review results. Save or forget local checks for required text and JSON fields. Model review, revision and verification require separate approval.', actionLabel: 'Open work inbox', actionKind: 'work-inbox' },
        { id: 'local-apps', icon: 'terminal', title: 'Describe a private table in chat', description: 'Choose fields for a searchable local table with totals. Review AI drafts before saving, undo an edit and share a template.', actionLabel: 'Open private apps', actionKind: 'private-apps' },
        { id: 'model-efficiency', icon: 'sparkles', title: 'Understand model health and cache costs', description: 'Inspect capability checks and recovery. Usage shows cache cost differences by currency using recorded request rates and identifies requests without pricing evidence.', actionLabel: 'Model settings', actionKind: 'models' },
      ],
    }),
  }),
})

const RELEASE_GUIDE_900 = Object.freeze({
  zh: guideWithReleaseHighlights(PREVIOUS_RELEASE_GUIDES['8.0.0'].zh, {
    id: 'desktop-9-0-0', title: 'DeepSeek Harness Desktop 9.0.0',
    subtitle: '用 Ctrl+K 找回草稿、对话和常用功能。从历史消息创建分支，原对话仍在。',
    topic: '9.0 项目与对话',
    items: [
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh.items[0], id: 'resume-drafts', title: '找回没写完的消息', description: '按 Ctrl+K 打开草稿箱，按项目或会话名称查找。重启后仍可接着写已保存的文字。点「恢复上次工作」可返回上次的项目、对话和页签。' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh.items[1], id: 'workspace-activity', title: '让常用项目更好找', description: '「选择工作区」把 30 天无活动的项目单独列出，不移动文件。当前项目和有置顶、运行中或待确认任务的项目仍在手边。' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh.items[2], id: 'try-a-branch', title: '从原问题试另一种方案', description: '在问题或已完成的回复旁创建分支，原对话和草稿都保留，问题不会自动重发。例如，设计私人表格时可以另试一套字段。' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh.items[3], id: 'jump-to-tools', title: '用键盘直达常用功能', description: '按 Ctrl+K 输入项目路径、对话标题或功能名，例如「模型设置」。用方向键选择，按回车打开。并发检查同一个外部助手只启动一次。' },
    ],
  }),
  en: guideWithReleaseHighlights(PREVIOUS_RELEASE_GUIDES['8.0.0'].en, {
    id: 'desktop-9-0-0', title: 'DeepSeek Harness Desktop 9.0.0',
    subtitle: 'Use Ctrl+K to find drafts, chats and tools. Branch from an earlier message and keep the original conversation.',
    topic: '9.0 Projects and conversations',
    items: [
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en.items[0], id: 'resume-drafts', title: 'Pick up an unfinished message', description: 'Open Drafts with Ctrl+K and search by project or chat name. Saved text survives a restart. Choose Resume previous work to reopen your last project, chat and tab.' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en.items[1], id: 'workspace-activity', title: 'Keep active projects close', description: 'The workspace picker groups projects after 30 days of inactivity without moving files. Your current project and projects with pins, running tasks or pending requests stay active.' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en.items[2], id: 'try-a-branch', title: 'Explore another approach', description: 'Create a branch from a question or a completed reply. The original chat and draft stay intact, and the question is not resent. Try a second set of fields for a private table, for example.' },
      { ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en.items[3], id: 'jump-to-tools', title: 'Open tools from the keyboard', description: 'Press Ctrl+K and type a project path, chat title or feature such as Model settings. Use the arrow keys and Enter to open a result. Concurrent checks of the same external assistant share one launch.' },
    ],
  }),
})

export const RELEASE_GUIDES = Object.freeze({
  ...PREVIOUS_RELEASE_GUIDES,
  '9.0.0': RELEASE_GUIDE_900,
  '9.1.0': Object.freeze({
    zh: guideWithReleaseHighlights(RELEASE_GUIDE_900.zh, {
      id: 'desktop-9-1-0', title: 'DeepSeek Harness Desktop 9.1.0',
      subtitle: '粒子鲸鱼回到启动页。电脑按 Ctrl+K 找回草稿，手机也能搜索历史消息。',
      topic: '9.1 启动、手机与隐私',
      items: [
        { ...RELEASE_GUIDE_900.zh.items[0], id: 'whale-startup', title: '启动时看见熟悉的鲸鱼', description: '粒子鲸鱼回到启动页。使用系统的减少动态效果设置时显示静态图。修复页面加载后主窗口偶尔没有显示的问题。' },
        { ...RELEASE_GUIDE_900.zh.items[1], id: 'phone-search', title: '在手机上查找历史消息', description: '手机配对后可以搜索已授权的对话。修复了时间和工具提示被显示成用户消息的问题。撤销授权后设备不能再读取对话。' },
        { ...RELEASE_GUIDE_900.zh.items[2], id: 'host-file-access', title: '切换工作环境时保护文件', description: '处理文档和批量修改文件前会重新核对执行位置。开启敏感路径保护后，无法在本机核实的远程文件访问需要单次确认。' },
        { ...RELEASE_GUIDE_900.zh.items[3], id: 'plugin-stability', title: '更稳地切换插件和设置', description: '修复扫描插件时切换功能可能导致应用退出的问题。保存隐私设置时，后台刷新会等待保存结果。' },
      ],
    }),
    en: guideWithReleaseHighlights(RELEASE_GUIDE_900.en, {
      id: 'desktop-9-1-0', title: 'DeepSeek Harness Desktop 9.1.0',
      subtitle: 'The particle whale returns. Find drafts with Ctrl+K and search past messages on your phone.',
      topic: '9.1 Startup, mobile search and privacy',
      items: [
        { ...RELEASE_GUIDE_900.en.items[0], id: 'whale-startup', title: 'A familiar start', description: 'The particle whale is back on the startup screen. Reduced motion shows a still image. A startup fix brings the main window into view if it stays hidden after loading.' },
        { ...RELEASE_GUIDE_900.en.items[1], id: 'phone-search', title: 'Find messages on your phone', description: 'A paired phone can search authorized conversations. Clock and tool notices no longer appear as your messages. Revoking the device ends its access.' },
        { ...RELEASE_GUIDE_900.en.items[2], id: 'host-file-access', title: 'Check file access when switching hosts', description: 'Document tools and batch edits recheck where work runs. With sensitive path protection on, remote file access that cannot be verified locally requires one-time approval.' },
        { ...RELEASE_GUIDE_900.en.items[3], id: 'plugin-stability', title: 'Switch plugins and save settings reliably', description: 'Fixed a possible exit when switching features during a plugin scan. Privacy settings now wait for the save result before refreshing.' },
      ],
    }),
  }),
  '8.0.4': Object.freeze({
    zh: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh, title: 'DeepSeek Harness Desktop 8.0.4',
      subtitle: '修复聚合模型中转（bai）一键登录在 Windows 系统代理下的连接失败，透出具体错误原因并识别隐私护盾严格离线模式。' }),
    en: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en, title: 'DeepSeek Harness Desktop 8.0.4',
      subtitle: 'Supports Windows system proxies during bai relay sign-in and runtime requests, surfaces actionable sign-in error feedback, and detects Privacy Shield strict offline mode.' }),
  }),
  '8.0.3': Object.freeze({
    zh: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh, title: 'DeepSeek Harness Desktop 8.0.3',
      subtitle: 'Windows 更新遇到短暂文件占用时会自动重试。升级中断后，可在原安装目录继续恢复旧版。' }),
    en: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en, title: 'DeepSeek Harness Desktop 8.0.3',
      subtitle: 'Windows Setup retries temporary file locks and can resume recovery in the original installation folder after an interrupted upgrade.' }),
  }),
  '8.0.2': Object.freeze({
    zh: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh, title: 'DeepSeek Harness Desktop 8.0.2',
      subtitle: '改善 SSH 主机读取、模型切换和记忆加载。优化电脑操控、启动恢复和 nbfast 工具选择。' }),
    en: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en, title: 'DeepSeek Harness Desktop 8.0.2',
      subtitle: 'Improved SSH settings, model switching and memory loading, plus fixes for computer control, startup recovery and nbfast tool selection.' }),
  }),
  '8.0.1': Object.freeze({
    zh: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].zh, title: 'DeepSeek Harness Desktop 8.0.1',
      subtitle: '切换模型后，旧请求停止自动重试。确认新模型后，可手动重试失败的消息。' }),
    en: Object.freeze({ ...PREVIOUS_RELEASE_GUIDES['8.0.0'].en, title: 'DeepSeek Harness Desktop 8.0.1',
      subtitle: 'Switching models stops retries on the old model. Confirm your selection and retry the failed message.' }),
  }),
})

export function getReleaseGuide(version = RELEASE_GUIDE_VERSION) {
  if (typeof version !== 'string') return undefined
  if (Object.hasOwn(RELEASE_GUIDES, version)) return RELEASE_GUIDES[version]
  // When the desktop package bumps to a newer release without defining a
  // bespoke entry yet, retain the full cumulative feature catalog automatically.
  if (version === RELEASE_GUIDE_VERSION) return LATEST_CUMULATIVE_GUIDE
  return undefined
}

export class ReleaseGuideStore {
  constructor({ path, targetVersion = RELEASE_GUIDE_VERSION } = {}) {
    if (!path) throw new TypeError('release guide state path is required')
    this.path = path
    this.targetVersion = targetVersion
  }

  claim(currentVersion, options = {}) {
    return this.#update(currentVersion, () => claimVersionPrompt(this.path, currentVersion, options))
  }

  markPending(currentVersion) {
    return this.#update(currentVersion, () => markVersionPromptPending(this.path, currentVersion))
  }

  isUnread(currentVersion) {
    return this.#update(currentVersion, async () => !(await isVersionPromptShown(this.path, currentVersion)))
  }

  markSeen(currentVersion) {
    return this.#update(currentVersion, () => markVersionPromptShown(this.path, currentVersion))
  }

  #update(currentVersion, update) {
    if (currentVersion !== this.targetVersion || !getReleaseGuide(currentVersion)) return Promise.resolve(false)
    return update()
  }
}

export const RELEASE_GUIDE_CSS = `
#${RELEASE_GUIDE_SURFACE_ID} {
  --rg-paper: #fff;
  --rg-card: #f7f8fb;
  --rg-ink: #10131a;
  --rg-subtle: #5d6472;
  --rg-rule: #e4e7ef;
  --rg-brand: #3370ff;
  --rg-mask: rgb(15 23 42 / 34%);
  --rg-shadow: 0 24px 60px -12px rgb(15 23 42 / 22%), 0 2px 10px rgb(15 23 42 / 8%);
  --rg-pad: clamp(14px, 4vw, 24px);
  --rg-text: var(--dsw-alias-label-primary, var(--rg-ink));
  --rg-secondary: var(--dsw-alias-label-secondary, var(--rg-subtle));
  --rg-border: var(--dsw-alias-border-l2, var(--rg-rule));
  --rg-accent: var(--dsw-alias-state-business-primary, var(--rg-brand));
  position: fixed;
  z-index: 2147483640;
  inset: var(--dsh-desktop-window-chrome-height, 32px) 0 0;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  box-sizing: border-box;
  padding: clamp(8px, 3vw, 20px);
  color: var(--rg-text);
  font-family: var(--dsw-font-family, inherit);
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;

  &[hidden] { display: none; }
  &[data-open="true"] { opacity: 1; pointer-events: auto; }

  & .dsh-rg-mask {
    position: absolute;
    inset: 0;
    background: var(--rg-mask);
    backdrop-filter: blur(6px);
  }

  & .dsh-rg-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: min(100%, 780px);
    max-height: 100%;
    overflow: hidden;
    border: 1px solid var(--rg-border);
    border-radius: var(--dsw-radius-panel, 20px);
    outline: none;
    background: var(--dsw-alias-bg-layer-2, var(--rg-paper));
    box-shadow: var(--dsw-elevation-prominent, var(--rg-shadow));
    text-align: start;
    overflow-wrap: anywhere;
  }

  & .dsh-rg-header,
  & .dsh-rg-footer {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding-inline: var(--rg-pad);
  }

  & .dsh-rg-header {
    align-items: flex-start;
    padding-block: 16px 12px;
    border-bottom: 1px solid color-mix(in srgb, var(--rg-border) 68%, transparent);
    background: radial-gradient(ellipse 75% 120% at 10% 0%, color-mix(in srgb, var(--rg-accent) 8%, transparent), transparent 72%);
  }

  & .dsh-rg-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 6px;
    padding: 2px 10px;
    border: 1px solid color-mix(in srgb, var(--rg-accent) 22%, transparent);
    border-radius: 999px;
    background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--rg-accent) 10%, transparent));
    color: var(--rg-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 18px;
    font-variant-numeric: tabular-nums;
  }

  & .dsh-rg-badge-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--rg-accent);
  }

  & .dsh-rg-title {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.35;
  }

  & .dsh-rg-subtitle,
  & .dsh-rg-card p,
  & .dsh-rg-hint {
    color: var(--rg-secondary);
    font-size: 12.5px;
    line-height: 1.5;
  }

  & .dsh-rg-subtitle { margin: 4px 0 0; }

  & .dsh-rg-grid,
  & .dsh-rg-changes {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding-inline: var(--rg-pad);
  }

  & .dsh-rg-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-content: start;
    gap: 10px;
    padding-block: 12px 14px;
  }

  & .dsh-rg-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px var(--rg-pad);
    border-bottom: 1px solid color-mix(in srgb, var(--rg-border) 72%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-bg-layer-1, var(--rg-card)) 48%, transparent);
    flex: none;
  }
  & .dsh-rg-toolbar-meta {
    color: var(--dsw-alias-label-tertiary, var(--rg-secondary));
    font-size: 12px;
    line-height: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  & .dsh-rg-all-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: var(--dsw-radius-sm, 8px);
    font-size: 12.5px;
    font-weight: 500;
    color: var(--rg-accent);
    background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--rg-accent) 10%, transparent));
    transition: background-color 120ms ease;
  }
  & .dsh-rg-all-toggle:hover {
    background: color-mix(in srgb, var(--rg-accent) 16%, transparent);
  }
  & .dsh-rg-jump {
    min-width: 0;
    max-width: 58%;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--rg-border);
    border-radius: var(--dsw-radius-sm, 8px);
    color: var(--rg-text);
    background: var(--dsw-alias-bg-layer-1, var(--rg-paper));
    font: inherit;
    font-size: 12.5px;
  }
  & .dsh-rg-changes { scrollbar-gutter: stable; padding-block: 6px 14px; }
  & .dsh-rg-changes section { padding-block: 12px; }
  & .dsh-rg-changes section + section { border-top: 1px solid var(--rg-border); }
  & .dsh-rg-changes h3 { margin: 0 0 10px; font-size: 14px; font-weight: 600; line-height: 1.4; color: var(--rg-text); }
  & .dsh-rg-changes ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  & .dsh-rg-changes li {
    padding: 9px 12px;
    border-radius: var(--dsw-radius-md, 10px);
    background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08)) 55%, transparent);
  }
  & .dsh-rg-changes strong { display: block; font-size: 13px; font-weight: 600; color: var(--rg-text); }
  & .dsh-rg-changes p { margin: 3px 0 0; font-size: 12.5px; line-height: 1.55; color: var(--rg-secondary); }
  & .dsh-rg-jump:focus-visible,
  & .dsh-rg-changes:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--rg-accent)); outline-offset: -2px; }
  & .dsh-rg-panel [hidden] { display: none; }

  & .dsh-rg-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 13px 14px;
    border: 1px solid var(--rg-border);
    border-radius: var(--dsw-radius-lg, 14px);
    background: var(--dsw-alias-bg-layer-1, var(--rg-card));
    transition: border-color 140ms ease, box-shadow 140ms ease;
  }
  & .dsh-rg-card:hover {
    border-color: color-mix(in srgb, var(--rg-accent) 34%, var(--rg-border));
    box-shadow: var(--dsw-elevation-soft, 0 6px 18px -6px rgb(15 23 42 / 10%));
  }
  & .dsh-rg-card-head { display: flex; align-items: center; gap: 10px; }
  & .dsh-rg-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    border: 1px solid color-mix(in srgb, var(--rg-accent) 18%, transparent);
    border-radius: var(--dsw-radius-sm, 8px);
    color: var(--rg-accent);
    background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--rg-accent) 10%, transparent));
  }

  & .dsh-rg-card h3 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; }
  & .dsh-rg-card p { margin: 0; font-size: 12.5px; line-height: 1.58; }
  & .dsh-rg-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: auto;
    padding-top: 2px;
  }
  & .dsh-rg-tag {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.09));
    color: var(--rg-secondary);
    font-size: 11px;
    font-weight: 500;
    line-height: 16px;
    white-space: nowrap;
  }
  & button {
    border: 0;
    border-radius: var(--dsw-radius-sm, 8px);
    padding: 4px 6px;
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    cursor: pointer;
  }
  & button:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--rg-accent)); outline-offset: 2px; }

  & .dsh-rg-close,
  & .dsh-rg-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
  }
  & .dsh-rg-close { flex: none; width: 28px; height: 28px; border-radius: var(--dsw-radius-sm, 8px); color: var(--rg-secondary); }
  & .dsh-rg-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); color: var(--rg-text); }
  & .dsh-rg-card .dsh-rg-action {
    align-self: flex-start;
    gap: 4px;
    padding: 4px 10px;
    border-radius: var(--dsw-radius-sm, 8px);
    color: var(--rg-accent);
    background: var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--rg-accent) 10%, transparent));
    font-size: 12px;
    font-weight: 500;
    transition: background-color 120ms ease;
  }
  & .dsh-rg-action svg { flex: none; }
  & .dsh-rg-card .dsh-rg-action:hover { background: color-mix(in srgb, var(--rg-accent) 18%, transparent); }

  & .dsh-rg-footer {
    align-items: center;
    padding-block: 10px 13px;
    border-top: 1px solid var(--rg-border);
    background: color-mix(in srgb, var(--dsw-alias-bg-layer-1, var(--rg-card)) 55%, transparent);
  }
  & .dsh-rg-hint { margin: 0; font-size: 12px; }
  & .dsh-rg-primary {
    flex: none;
    min-height: 34px;
    padding: 6px 20px;
    border-radius: var(--dsw-radius-md, 10px);
    color: var(--dsw-alias-label-primary-inverted, #ffffff);
    background: var(--dsw-alias-button-primary-fill, #385fc4);
    font-weight: 500;
  }
  & .dsh-rg-primary:hover { background: var(--dsw-alias-button-primary-hover, #3053ae); }
}

html[data-dsh-desktop-chrome-theme="dark"] #${RELEASE_GUIDE_SURFACE_ID},
body[data-ds-dark-theme] #${RELEASE_GUIDE_SURFACE_ID} {
  --rg-paper: #232324;
  --rg-card: #1b1b1c;
  --rg-ink: #e8eef5;
  --rg-subtle: #9aa7b8;
  --rg-rule: #323336;
  --rg-brand: #6390ff;
  --rg-mask: rgb(3 7 15 / 56%);
  --rg-shadow: 0 28px 68px -12px rgb(0 0 0 / 56%), 0 0 0 1px rgb(255 255 255 / 4%) inset;
}

@media (max-width: 580px) {
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-grid { grid-template-columns: minmax(0, 1fr); }
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-footer { flex-direction: column; align-items: stretch; }
}

@media (max-height: 400px) {
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-panel:not([data-has-changes]) { display: block; overflow-y: auto; overscroll-behavior: contain; }
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-panel[data-has-changes] .dsh-rg-header,
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-panel[data-has-changes] .dsh-rg-footer { padding-block: 6px; }
}

@media (prefers-reduced-motion: reduce) {
  #${RELEASE_GUIDE_SURFACE_ID} { transition: none; }
}
`

const FEATURE_ICON_PATHS = {
  sparkles: '<path d="M12 2l2.1 5.2L19.5 9.3l-5.4 2.1L12 16.5l-2.1-5.1L4.5 9.3l5.4-2.1z" />',
  inbox: '<path d="M4 13l2.4-6.5h11.2L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /><path d="M4 13h5l1 2h4l1-2h5" />',
  terminal: '<polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="9" y1="21" x2="9" y2="9" />',
  search: '<circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />',
  bolt: '<path d="M13 2L4.5 13.5H12L11 22L19.5 10.5H12L13 2Z" />',
  shield: '<path d="M12 3l7 3v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6l7-3z" /><path d="M9.5 12.2l1.8 1.8 3.6-3.8" />',
}

// Serialized with the guide script and executed in the Runtime document.
function createReleaseChangesView(document, copy, grid) {
  if (!copy.groups?.length) return
  const toolbar = document.createElement('div')
  toolbar.className = 'dsh-rg-toolbar'
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'dsh-rg-all-toggle'
  const count = copy.groups.reduce((total, group) => total + group.entries.length, 0)
  const allUpdates = copy.allUpdates.replace('{count}', String(count))
  toggle.textContent = allUpdates
  toggle.setAttribute('aria-expanded', 'false')

  const meta = document.createElement('span')
  meta.className = 'dsh-rg-toolbar-meta'
  meta.textContent = typeof copy.topicsSummary === 'string'
    ? copy.topicsSummary.replace('{topics}', String(copy.groups.length))
    : ''
  meta.hidden = !meta.textContent

  const jump = document.createElement('select')
  jump.className = 'dsh-rg-jump'
  jump.setAttribute('aria-label', copy.jump)
  jump.hidden = true
  toolbar.append(toggle, meta, jump)

  const list = document.createElement('div')
  list.className = 'dsh-rg-changes'
  list.id = 'dsh-rg-changes'
  list.hidden = true
  list.tabIndex = 0
  list.setAttribute('role', 'region')
  list.setAttribute('aria-label', allUpdates)
  toggle.setAttribute('aria-controls', list.id)
  jump.setAttribute('aria-controls', list.id)
  const sections = new Map()
  function populate() {
    for (const group of copy.groups) {
      const section = document.createElement('section')
      section.dataset.topic = group.id
      const heading = document.createElement('h3')
      heading.textContent = group.title
      const rows = document.createElement('ul')
      for (const entry of group.entries) {
        const row = document.createElement('li')
        row.dataset.change = entry.id
        const title = document.createElement('strong')
        title.textContent = entry.title
        const description = document.createElement('p')
        description.textContent = entry.description
        row.append(title, description)
        rows.append(row)
      }
      section.append(heading, rows)
      sections.set(group.id, section)
      list.append(section)
      const option = document.createElement('option')
      option.value = group.id
      option.textContent = group.title
      jump.append(option)
    }
  }
  jump.addEventListener('change', () => {
    sections.get(jump.value)?.scrollIntoView({ block: 'start', inline: 'nearest', container: 'nearest' })
  })
  toggle.addEventListener('click', () => {
    const expand = list.hidden
    if (expand && !sections.size) populate()
    list.hidden = jump.hidden = !expand
    meta.hidden = expand || !meta.textContent
    grid.hidden = expand
    toggle.setAttribute('aria-expanded', String(expand))
    toggle.textContent = expand ? copy.highlights : allUpdates
    if (expand) {
      list.scrollTop = 0
      jump.selectedIndex = 0
      jump.focus({ preventScroll: true })
    } else {
      toggle.focus({ preventScroll: true })
    }
  })
  return { toolbar, list, focusable: () => list.hidden ? [toggle] : [toggle, jump, list] }
}

export function createReleaseGuideSurfaceScript({
  version = RELEASE_GUIDE_VERSION,
  forceVisible = false,
  showDelayMs = 1_400,
} = {}) {
  const guide = getReleaseGuide(version)
  if (!guide) return 'false'
  const payload = JSON.stringify({
    version,
    forceVisible,
    showDelayMs,
    guide,
    icons: FEATURE_ICON_PATHS,
  })
  return `(() => {
    const id = '${RELEASE_GUIDE_SURFACE_ID}';
    const api = window.dshDesktop;
    const options = ${payload};
    const english = document.documentElement.lang.toLowerCase().startsWith('en');
    const isHarnessPage = location.protocol === 'dsh-runtime:' || location.protocol === 'http:' || location.protocol === 'https:';
    if (!options.forceVisible && (!isHarnessPage || typeof api?.claimReleaseGuide !== 'function')) return false;

    const copy = english ? options.guide.en : options.guide.zh;
    const existing = document.getElementById(id);
    if (existing) {
      if (existing.dataset.open === 'true' && existing.dataset.version === options.version && existing.lang === (english ? 'en' : 'zh')) return true;
      existing.dispatchEvent(new window.Event('dsh-release-guide-dispose'));
      existing.remove();
    }
    const root = document.createElement('div');
    root.id = id;
    root.lang = english ? 'en' : 'zh';
    root.dataset.version = options.version;
    root.hidden = true;
    const mask = document.createElement('div');
    mask.className = 'dsh-rg-mask';
    const panel = document.createElement('section');
    panel.className = 'dsh-rg-panel';
    panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog');
    // A hidden guide must yield input to the native composer.
    panel.setAttribute('aria-labelledby', 'dsh-rg-title');
    panel.setAttribute('aria-describedby', 'dsh-rg-subtitle');

    const header = document.createElement('header');
    header.className = 'dsh-rg-header';
    const headingGroup = document.createElement('div');
    const badge = document.createElement('p');
    badge.className = 'dsh-rg-badge';
    const badgeDot = document.createElement('span');
    badgeDot.className = 'dsh-rg-badge-dot';
    badgeDot.setAttribute('aria-hidden', 'true');
    badge.append(badgeDot, document.createTextNode('v' + options.version + ' · ' + copy.badge));
    const title = document.createElement('h2');
    title.id = 'dsh-rg-title';
    title.className = 'dsh-rg-title';
    title.textContent = copy.title;
    const subtitle = document.createElement('p');
    subtitle.id = 'dsh-rg-subtitle';
    subtitle.className = 'dsh-rg-subtitle';
    subtitle.textContent = copy.subtitle;
    headingGroup.append(badge, title, subtitle);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dsh-rg-close';
    close.setAttribute('aria-label', copy.closeLabel);
    close.setAttribute('title', copy.closeLabel);
    close.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    header.append(headingGroup, close);

    const grid = document.createElement('div');
    grid.className = 'dsh-rg-grid';
    const actionButtons = [];

    const runAction = (kind) => {
      hide();
      if (kind === 'work-home' || kind === 'work-inbox' || kind === 'private-apps') {
        if (kind === 'work-home' && !window.dispatchEvent(new window.CustomEvent('dsh:task-board:open', { detail: { home: true }, cancelable: true }))) return;
        if (kind === 'work-inbox' && !window.dispatchEvent(new window.Event('dsh:workbench:open', { cancelable: true }))) return;
        if (kind === 'private-apps') {
          const entry = document.querySelector('[data-private-app-sidebar]');
          if (entry instanceof HTMLElement) { entry.click(); return; }
        }
        void api?.openExtensionDock?.()?.catch(() => {});
        return;
      }
      if (kind === 'models') {
        void api?.openExtensionDock?.({ setting: 'models' })?.catch(() => {});
        return;
      }
      if (kind === 'dock') {
        void api?.openExtensionDock?.()?.catch(() => {});
        return;
      }
      if (kind === 'privacy') {
        window.dispatchEvent(new window.Event('dsh-privacy-shield:open-settings'));
        return;
      }
      if (kind === 'agent-inbox') {
        const direct = document.querySelector('[data-agent-inbox-entry]');
        if (direct instanceof HTMLElement) {
          direct.click();
          return;
        }
        const toggle = document.querySelector('[data-dsh-tools-toggle]');
        if (toggle instanceof HTMLElement) {
          toggle.click();
          setTimeout(() => {
            const entry = document.querySelector('[data-agent-inbox-entry]');
            if (entry instanceof HTMLElement) entry.click();
          }, 80);
          return;
        }
        void api?.openExtensionDock?.({ setting: 'models' })?.catch(() => {});
      }
    };

    for (const [index, item] of copy.items.entries()) {
      const card = document.createElement('article');
      card.className = 'dsh-rg-card';
      const cardHead = document.createElement('div');
      cardHead.className = 'dsh-rg-card-head';
      const iconBox = document.createElement('span');
      iconBox.className = 'dsh-rg-icon';
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (options.icons[item.icon] || options.icons.sparkles) + '</svg>';
      const h3 = document.createElement('h3');
      h3.id = 'dsh-rg-item-' + index;
      h3.textContent = item.title;
      const desc = document.createElement('p');
      desc.className = 'dsh-rg-copy';
      desc.textContent = item.description;
      cardHead.append(iconBox, h3);
      card.setAttribute('aria-labelledby', h3.id);
      card.append(cardHead, desc);
      if (Array.isArray(item.tags) && item.tags.length) {
        const tagList = document.createElement('div');
        tagList.className = 'dsh-rg-tags';
        for (const tag of item.tags) {
          const chip = document.createElement('span');
          chip.className = 'dsh-rg-tag';
          chip.textContent = tag;
          tagList.append(chip);
        }
        card.append(tagList);
      }
      if (item.actionKind) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dsh-rg-action';
        btn.textContent = item.actionLabel;
        btn.setAttribute('aria-describedby', h3.id);
        btn.insertAdjacentHTML('beforeend', '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m4.5 2.75 3.25 3.25L4.5 9.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>');
        btn.addEventListener('click', () => runAction(item.actionKind));
        actionButtons.push(btn);
        card.append(btn);
      }
      grid.append(card);
    }

    const footer = document.createElement('footer');
    footer.className = 'dsh-rg-footer';
    const hint = document.createElement('p');
    hint.className = 'dsh-rg-hint';
    hint.textContent = copy.hint;
    const primary = document.createElement('button');
    primary.type = 'button';
    primary.className = 'dsh-rg-primary';
    primary.textContent = copy.done;
    footer.append(hint, primary);

    const updates = (${createReleaseChangesView.toString()})(document, copy, grid);
    panel.append(header);
    if (updates) {
      panel.dataset.hasChanges = '';
      panel.append(updates.toolbar);
    }
    panel.append(grid);
    if (updates) panel.append(updates.list);
    panel.append(footer);
    root.append(mask, panel);
    document.body.append(root);

    let previousFocus;
    let hideTimer;
    let cancelReveal;
    const hide = () => {
      if (root.dataset.open !== 'true') return;
      root.dataset.open = 'false';
      panel.removeAttribute('aria-modal');
      root.inert = true;
      document.removeEventListener('keydown', handleKey);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      hideTimer = setTimeout(() => {
        root.hidden = true;
      }, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 120);
    };
    const show = () => {
      if (!root.isConnected || root.dataset.open === 'true') return;
      clearTimeout(hideTimer);
      previousFocus = document.activeElement;
      panel.setAttribute('aria-modal', 'true');
      root.hidden = false;
      root.inert = false;
      root.dataset.open = 'true';
      document.addEventListener('keydown', handleKey);
      panel.focus({ preventScroll: true });
      if (typeof window.CustomEvent === 'function') {
        window.dispatchEvent(new window.CustomEvent('dsh-release-guide-seen', {
          detail: { version: options.version },
        }));
      }
    };

    close.addEventListener('click', hide);
    mask.addEventListener('click', hide);
    primary.addEventListener('click', hide);
    function handleKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        hide();
        return;
      }
      if (event.key === 'Tab') {
        const focusable = [close, ...(updates?.focusable() ?? []), ...(grid.hidden ? [] : actionButtons), primary];
        const current = focusable.indexOf(document.activeElement);
        const next = event.shiftKey
          ? (current <= 0 ? focusable.length - 1 : current - 1)
          : (current === focusable.length - 1 ? 0 : current + 1);
        event.preventDefault();
        focusable[next].focus();
      }
    }

    const delayMs = Math.max(0, Number(options.showDelayMs) || 0);
    root.addEventListener('dsh-release-guide-dispose', () => {
      cancelReveal?.();
      hide();
      clearTimeout(hideTimer);
    }, { once: true });
    if (options.forceVisible) {
      const timer = setTimeout(show, delayMs);
      cancelReveal = () => clearTimeout(timer);
    } else cancelReveal = (${deferModalReveal.toString()})({
      root,
      document,
      window,
      delayMs,
      claim: () => api.claimReleaseGuide(),
      reveal: show,
      onError: () => root.remove(),
    });
    return true;
  })()`
}

export async function applyReleaseGuideSurface({ webContents, version = RELEASE_GUIDE_VERSION, forceVisible = false, showDelayMs } = {}) {
  if (!webContents || webContents.isDestroyed?.()) return false
  if (!getReleaseGuide(version)) return false
  await webContents.insertCSS(RELEASE_GUIDE_CSS, { cssOrigin: 'author' })
  if (webContents.isDestroyed?.()) return false
  return webContents.executeJavaScript(createReleaseGuideSurfaceScript({ version, forceVisible, showDelayMs }), true)
}

export function installReleaseGuideSurface({ browserWindow, version = RELEASE_GUIDE_VERSION, forceVisible = false, onError = () => {} }) {
  const { webContents } = browserWindow
  const apply = () => {
    void applyReleaseGuideSurface({ webContents, version, forceVisible }).catch(onError)
  }
  webContents.on('did-finish-load', apply)
  return () => webContents.removeListener('did-finish-load', apply)
}
