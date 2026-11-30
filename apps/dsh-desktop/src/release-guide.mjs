import { DESKTOP_MANIFEST_VERSION } from './app-version.mjs'
import { deferModalReveal } from './modal-reveal.mjs'
import {
  claimVersionPrompt,
  isVersionPromptShown,
  markVersionPromptPending,
  markVersionPromptShown,
} from './version-prompt-state.mjs'

export const RELEASE_GUIDE_VERSION = DESKTOP_MANIFEST_VERSION
export const RELEASE_GUIDE_SURFACE_ID = 'dsh-desktop-release-guide'

export const RELEASE_GUIDES = Object.freeze({
  '6.0.0': Object.freeze({
    zh: Object.freeze({
      badge: '版本新功能',
      title: '在对话里操作网页和窗口',
      subtitle: '告诉 ningbaiuse 要完成什么，也可以指定哪些内容要保持原样。',
      hint: '可在帮助菜单中再次打开「本版本新功能」',
      done: '开始使用',
      closeLabel: '关闭版本新功能引导',
      items: Object.freeze([
        Object.freeze({ id: 'browser-workflow', icon: 'layout', title: '填写网页表单并核对结果',
          description: '试试说“把 Production 的通知频率改成每周，保存后告诉我结果，保留 Staging”。',
          actionLabel: '选择模型', actionKind: 'models' }),
        Object.freeze({ id: 'window-controls', icon: 'inbox', title: '点对同名按钮',
          description: '可以说“保存项目分组，个人设置保持原样”。找不到目标或有多个相同候选时，ningbaiuse 会拦下点击。' }),
        Object.freeze({ id: 'visual-preview', icon: 'layout', title: '按需看一眼画面',
          description: '用支持图像输入的模型要求预览当前网页或窗口。日常操作使用控件文本，点击前会重新定位。' }),
        Object.freeze({ id: 'nbfast-follow', icon: 'terminal', title: '只读需要的搜索结果',
          description: '用 nbfast 搜索代码，选中命中项再读上下文。长字段可以分段读完，原有按行分页仍可用。' }),
      ]),
    }),
    en: Object.freeze({
      badge: "What's New",
      title: 'Work with pages and windows from chat',
      subtitle: 'Tell ningbaiuse what to do and which settings to leave alone.',
      hint: "Reopen What's New from the Help menu",
      done: 'Get started',
      closeLabel: "Close What's New guide",
      items: Object.freeze([
        Object.freeze({ id: 'browser-workflow', icon: 'layout', title: 'Fill a web form and check the result',
          description: 'Try “Set Production notifications to Weekly, save, and tell me what changed. Leave Staging untouched.”',
          actionLabel: 'Choose a model', actionKind: 'models' }),
        Object.freeze({ id: 'window-controls', icon: 'inbox', title: 'Choose the right Save button',
          description: 'Ask to save Project and leave Personal untouched. ningbaiuse blocks the click if the target is missing or multiple controls match.' }),
        Object.freeze({ id: 'visual-preview', icon: 'layout', title: 'Request a visual preview',
          description: 'Ask an image-capable model to preview the current page or window. Routine actions use control text and locate the target again before clicking.' }),
        Object.freeze({ id: 'nbfast-follow', icon: 'terminal', title: 'Read the search results you need',
          description: 'Search with nbfast, then open a match for context. Read long fields in chunks or use the existing row-based pagination.' }),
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

export function getReleaseGuide(version = RELEASE_GUIDE_VERSION) {
  return typeof version === 'string' && Object.hasOwn(RELEASE_GUIDES, version) ? RELEASE_GUIDES[version] : undefined
}

export class ReleaseGuideStore {
  #operation = Promise.resolve()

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
    const operation = this.#operation.then(() => {
      if (currentVersion !== this.targetVersion || !getReleaseGuide(currentVersion)) return false
      return update()
    })
    this.#operation = operation.catch(() => {})
    return operation
  }
}

export const RELEASE_GUIDE_CSS = `
#${RELEASE_GUIDE_SURFACE_ID} {
  --rg-paper: #fff;
  --rg-ink: #15171b;
  --rg-subtle: #59606b;
  --rg-rule: #e1e3e7;
  --rg-brand: #416bd4;
  --rg-mask: rgb(15 20 30 / 24%);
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
  }

  & .dsh-rg-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: min(100%, 560px);
    max-height: 100%;
    overflow: hidden;
    border: 1px solid var(--rg-border);
    border-radius: 12px;
    outline: none;
    background: var(--dsw-alias-bg-overlay, var(--rg-paper));
    box-shadow: 0 6px 24px rgb(0 0 0 / 12%);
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
    padding-block: 18px 14px;
    border-bottom: 1px solid var(--rg-border);
  }

  & .dsh-rg-badge {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 5px;
    color: var(--rg-secondary);
    font-size: 12px;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
  }

  & .dsh-rg-badge-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--rg-accent);
  }

  & .dsh-rg-title {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.3;
  }

  & .dsh-rg-subtitle,
  & .dsh-rg-card p,
  & .dsh-rg-hint {
    color: var(--rg-secondary);
    font-size: 13px;
    line-height: 1.5;
  }

  & .dsh-rg-subtitle { margin: 5px 0 0; }

  & .dsh-rg-grid {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding-inline: var(--rg-pad);
  }

  & .dsh-rg-card {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    align-items: start;
    column-gap: 10px;
    padding-block: 12px;
  }

  & .dsh-rg-card + .dsh-rg-card { border-top: 1px solid var(--rg-border); }
  & .dsh-rg-icon {
    display: flex;
    justify-content: center;
    margin-top: 2px;
    color: var(--rg-secondary);
  }

  & .dsh-rg-card h3 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; }
  & .dsh-rg-card p { margin: 3px 0 0; }
  & .dsh-rg-copy:last-child { grid-column: 2 / -1; }
  & button {
    border: 0;
    border-radius: 5px;
    padding: 4px 6px;
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    cursor: pointer;
  }
  & button:focus-visible { outline: 2px solid var(--rg-accent); outline-offset: 2px; }

  & .dsh-rg-close,
  & .dsh-rg-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
  }
  & .dsh-rg-close { flex: none; width: 28px; height: 28px; color: var(--rg-secondary); }
  & .dsh-rg-action { align-self: center; gap: 4px; color: var(--rg-accent); }
  & .dsh-rg-action svg { flex: none; }
  & .dsh-rg-close:hover,
  & .dsh-rg-action:hover { background: color-mix(in srgb, currentColor 8%, transparent); }

  & .dsh-rg-footer {
    align-items: center;
    padding-block: 11px;
    border-top: 1px solid var(--rg-border);
  }
  & .dsh-rg-hint { margin: 0; font-size: 12px; }
  & .dsh-rg-primary {
    flex: none;
    padding: 6px 14px;
    color: var(--dsw-alias-button-primary-label, white);
    background: var(--dsw-alias-button-primary-fill, #385fc4);
    font-weight: 500;
  }
  & .dsh-rg-primary:hover { background: var(--dsw-alias-button-primary-hover, #3053ae); }
}

html[data-dsh-desktop-chrome-theme="dark"] #${RELEASE_GUIDE_SURFACE_ID} {
  --rg-paper: #1b1d22;
  --rg-ink: #eceef1;
  --rg-subtle: #b2b7c1;
  --rg-rule: #393d45;
  --rg-brand: #83a3ff;
  --rg-mask: rgb(0 0 0 / 45%);
}

@media (max-width: 520px) {
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-card { grid-template-columns: 18px minmax(0, 1fr); }
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-action { grid-column: 2; justify-self: start; margin: 4px 0 0 -6px; }
}

@media (max-height: 400px) {
  #${RELEASE_GUIDE_SURFACE_ID} .dsh-rg-panel { display: block; overflow-y: auto; overscroll-behavior: contain; }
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
    panel.setAttribute('aria-modal', 'true');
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
      if (kind === 'models') {
        void api?.openExtensionDock?.({ setting: 'models' })?.catch(() => {});
        return;
      }
      if (kind === 'dock') {
        void api?.openExtensionDock?.()?.catch(() => {});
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
      const text = document.createElement('div');
      text.className = 'dsh-rg-copy';
      const iconBox = document.createElement('span');
      iconBox.className = 'dsh-rg-icon';
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (options.icons[item.icon] || options.icons.sparkles) + '</svg>';
      const h3 = document.createElement('h3');
      h3.id = 'dsh-rg-item-' + index;
      h3.textContent = item.title;
      const desc = document.createElement('p');
      desc.textContent = item.description;
      text.append(h3, desc);
      card.setAttribute('aria-labelledby', h3.id);
      card.append(iconBox, text);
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

    panel.append(header, grid, footer);
    root.append(mask, panel);
    document.body.append(root);

    let previousFocus;
    let hideTimer;
    let cancelReveal;
    const hide = () => {
      if (root.dataset.open !== 'true') return;
      root.dataset.open = 'false';
      root.inert = true;
      document.removeEventListener('keydown', handleKey);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      hideTimer = setTimeout(() => {
        root.hidden = true;
      }, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 120);
    };
    const show = () => {
      if (!root.isConnected || root.dataset.open === 'true') return;
      previousFocus = document.activeElement;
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
        const focusable = [close, ...actionButtons, primary];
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
