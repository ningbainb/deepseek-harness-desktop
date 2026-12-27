/**
 * Cumulative Desktop Feature Catalog (永续全量功能目录).
 *
 * Maintainer contract:
 * - Every desktop release MUST preserve previously shipped capabilities here
 *   and append/update new features instead of replacing prior entries.
 * - Each entry keeps a stable ID in both zh and en locales so release-guide
 *   navigation, tests, and future version upgrades remain deterministic.
 */

const cumulativeTopics = [
  {
    id: 'workbench',
    zh: '对话与多助手工作台',
    en: 'Chat & Multi-Agent Workbench',
    entries: [
      {
        id: 'agents',
        zh: ['在会话里切换本机助手', '在模型菜单选择已安装并登录的 Gemini、Codex 或 OpenCode，支持用 /acp 在右侧栏并排打开多助手协作。'],
        en: ['Choose a local agent per conversation', 'Choose an installed, signed-in Gemini, Codex or OpenCode agent from the model menu. Open /acp to work with agents side by side.'],
      },
      {
        id: 'local-login',
        zh: ['自动识别本机 Codex 与 Antigravity CLI (Gemini)', '在设置中复用本机 Codex 登录并自动检测本机 agy 环境同步可用 Gemini 模型，独立面板可在同一工作台展开。'],
        en: ['Local Codex sign-in & Antigravity CLI (Gemini)', 'Reuse an available local Codex sign-in and auto-detect local agy environments for Gemini models, with an expandable panel in the same workbench.'],
      },
      {
        id: 'relay',
        zh: ['聚合模型中转（bai）一键接入', '支持登录前预览 Claude / GPT / Gemini / DeepSeek 系列，完成授权回到原窗口选默认模型，限流或超时时可快速切换继续对话。'],
        en: ['Multi-Model Relay (bai) quick onboarding', 'Preview Claude, GPT, Gemini and DeepSeek families before sign-in, authorize and return to choose a default model, with fast fallback on rate limits or timeouts.'],
      },
      {
        id: 'value-mode',
        zh: ['切换性价比模式，查看实际用量与缓存', '在空白会话切换性价比模式后下一条请求即刻生效；底部用量卡片与悬停明细可查看消费、Token 及缓存命中/写入。'],
        en: ['Switch Value Mode and inspect usage & cache', 'Switch Value Mode in a blank chat so the next turn follows the preset. Inspect spend, tokens, and cache read/write breakdowns in usage surfaces.'],
      },
      {
        id: 'delivery',
        zh: ['运行中随时插话或排队', '空闲时直接发送；Agent 运行中可把补充要求插入后续步骤，或排入下一轮自动执行，也可随时停止检查队列。'],
        en: ['Steer a running task or queue the next one', 'Send immediately when idle. While an agent works, add guidance to its next step or queue a separate turn, and inspect the queue anytime.'],
      },
      {
        id: 'session-review',
        zh: ['处理待确认事项后回到原会话', '当前工作区有其他会话等你处理时，点击会话上方的「待确认」。多条请求可用方向键选择，按 Esc 关闭。处理完点击「返回原会话」，接着编辑草稿。'],
        en: ['Return to your draft after a review', 'Choose Needs review above a conversation to open a waiting chat in the same workspace. Use the arrow keys to choose from several chats or Esc to dismiss the list. Choose Back to chat to continue editing.'],
      },
      {
        id: 'desktop-drafts',
        zh: ['打开草稿箱，回到原对话接着写', '按 Ctrl+K 打开「草稿箱」，按项目或会话名找回文字草稿。侧栏会标记草稿，空白页的「继续草稿」优先打开当前工作区的草稿。旁问关闭后在本窗口保留 20 分钟，可随时清空。办公模板追加前会先请你确认。'],
        en: ['Find an unfinished message in Drafts', 'Press Ctrl+K and choose Drafts to find a text draft by project or conversation. Look for Draft in the sidebar or choose Resume draft for this workspace. Side questions stay in this window for 20 minutes after closing and can be cleared at any time. Office templates ask before appending.'],
      },
      {
        id: 'project-activity',
        zh: ['单独查看闲置项目', '「选择工作区」会把 30 天没有活动的项目归入「闲置项目」。当前项目、置顶会话所在的项目，以及有任务运行或等待确认的项目会保留。分组不会移动文件或归档会话。'],
        en: ['Find inactive projects', 'In the workspace picker, select Inactive to see projects with no activity for 30 days. Current projects and those with pinned chats, running tasks or pending requests stay active. Grouping leaves files and conversations in place.'],
      },
      {
        id: 'resume-work',
        zh: ['恢复上次工作', '在空白页或 Ctrl+K 搜索框下点「恢复上次工作」，回到上次查看的项目、对话和页签。后台任务的更新时间不会改变你的浏览顺序。'],
        en: ['Resume previous work', 'Select Resume previous work in a blank conversation or press Ctrl+K and choose Resume work. This reopens the previous project, chat and tab. Background updates do not change your viewing order.'],
      },
      {
        id: 'branch-message',
        zh: ['从历史消息创建分支', '在已发送的问题旁点「从这条消息创建分支」，或从已完成的回复继续。原会话保留，新分支不会自动重发问题，也不会撤销已发生的文件改动。'],
        en: ['Branch from a message', 'Select Branch from this message next to a sent prompt or branch from a completed reply. The original chat stays intact. Branching does not resend the prompt or undo file changes.'],
      },
      {
        id: 'asides',
        zh: ['主任务旁独立提问（/side 与 /btw）', '从输入栏旁问菜单或指令发起 /side 多轮旁问、/btw 单次快问，只读可见上下文而不打断主任务执行。'],
        en: ['Ask alongside a running task (/side & /btw)', 'Use the composer aside menu or /side and /btw for quick side questions using visible chat context without interrupting the main task.'],
      },
      {
        id: 'quote',
        zh: ['选中文字直接「问这段」', '选中任意消息片段点击「问这段」，可在桌面输入框旁或手机底部面板补充追问、移除引用并随时返回主对话。'],
        en: ['Ask about selected text', 'Select text in any message and choose Ask about this to refine your follow-up beside the desktop composer or in the mobile sheet.'],
      },
      {
        id: 'composer',
        zh: ['专业模式 / 办公模式与八款办公连接器', '侧边栏一键切换专业模式与办公模式；办公模式可连接飞书、钉钉、企微等八款办公应用，工具栏按模式精简显示。'],
        en: ['Pro / Office modes & office app connectors', 'Switch between Pro and Office modes in the sidebar; connect Feishu and seven other office apps in Office mode while keeping the composer focused.'],
      },
      {
        id: 'sidebar-pro-ui',
        zh: ['原生专业工作台与侧边栏结构优化', '侧边栏采用原生分段模式切换、精准计数的防裁切工具收纳抽屉与底部三层分区（用量、拓展坞与私人小应用快捷栏、系统操作）；输入栏配齐原生快捷提示胶囊。'],
        en: ['Refined native workbench & sidebar architecture', 'Native segmented mode switcher, an unclipped collapsible tool drawer with accurate counts, a three-tier footer pairing Extension Dock and Private Apps, and native composer starters.'],
      },
    ],
  },
  {
    id: 'devices',
    zh: '任务与跨设备协作',
    en: 'Tasks & Connected Devices',
    entries: [
      {
        id: 'activity',
        zh: ['AI 工作收件箱与跨会话审批', '在任务动态筛选待处理事项与交付，查看审批、自动化建议和工作区 Git 变更，直达任务详情或原会话。'],
        en: ['AI work inbox and cross-session approvals', 'Filter pending work and deliveries, review approvals, suggested schedules and Git changes, then open a task or its original session.'],
      },
      {
        id: 'approval',
        zh: ['配对设备核对完整参数并同步审批', '在手机端查看完整工具参数后再批准或拒绝，多设备共享主机权威结果，网络波动后自动重核待办状态。'],
        en: ['Review full approvals on paired devices', 'Inspect full tool arguments on your phone before deciding. Devices share one authoritative host decision and reconcile after drops.'],
      },
      {
        id: 'mobile',
        zh: ['手机 /m 远程续办桌面任务', '扫码配对后在移动端 /m 工作区查看任务进度、插话、排队或旁问，断线重连自动同步进度与待审批项。'],
        en: ['Continue desktop tasks on mobile /m', 'Scan to pair and check tasks, steer, queue or ask side questions from the /m mobile workspace with automatic reconnect sync.'],
      },
      {
        id: 'im',
        zh: ['飞书 / 钉钉 / 企业微信与 Webhook 通知', '支持配置主流办公 IM 与自定义 Webhook，及时推送任务完成或等待审批提醒，授权通道支持直接查任务与核对审批。'],
        en: ['Feishu, DingTalk, WeCom & Webhook alerts', 'Configure team messaging channels or webhooks for task notifications, status queries and supported full-argument approvals.'],
      },
      {
        id: 'task-board',
        zh: ['任务看板与工作首页', '并行跟踪任务、继续原会话、记录决策和资料，基于已验收的工作规律设置定时任务，核对交付或创建工作流模板。'],
        en: ['Task Board and Work home', 'Track parallel tasks, resume sessions, save decisions and references, schedule recurring accepted work, review deliveries or share a workflow template.'],
      },
      {
        id: 'hosts',
        zh: ['本机、远程主机与配对设备统一管理', '从会话标题旁打开主机列表，查看本机能力、登记远程 HTTPS 主机地址，并与独立 SSH 连接清晰区分。'],
        en: ['Unified hosts & paired device directory', 'Inspect local capabilities or bookmark remote HTTPS hosts beside the session title, cleanly separated from dedicated SSH connections.'],
      },
      {
        id: 'companion',
        zh: ['鲸鱼桌宠快捷接办待办', '从桌面鲸鱼桌宠一键打开任务动态与审批、搜索项目资料或向指定会话旁问，支持按日间频率开启主动提醒。'],
        en: ['Whale companion quick pickup', 'Open tasks and approvals, search project knowledge or send a side question from the desktop companion with optional daytime reminders.'],
      },
    ],
  },
  {
    id: 'knowledge',
    zh: '资料、产物与文件恢复',
    en: 'Knowledge, Artifacts & Recovery',
    entries: [
      {
        id: 'search',
        zh: ['Ctrl+K 搜索项目、对话和功能', '输入项目名、路径、对话标题或功能名，用方向键选择，按回车打开。也可以搜索中英文和代码标识符，查找历史消息、项目文档和可访问的记忆。macOS 使用 Cmd+K。'],
        en: ['Ctrl+K for projects, conversations and features', 'Find a project by name or path, a conversation by title or a feature by name. Use the arrow keys and Enter to open it. Search history, documents and accessible memories with Chinese, English or code identifiers. On macOS use Cmd+K.'],
      },
      {
        id: 'knowledge-import',
        zh: ['自主可控的项目知识库', '从工作区文件列表勾选需要纳入知识库的资料，检索按工作区与权限隔离，支持随时审查或移除已收录内容。'],
        en: ['User-controlled project knowledge sources', 'Select workspace files to index into project knowledge with workspace and permission scoping, plus full review and removal controls.'],
      },
      {
        id: 'office',
        zh: ['拖入 Office / PDF 直读与网页提取', '拖入 Word、Excel、PPT 或 PDF 可按章节、工作表或页码提取；办公模式支持逐次确认转写最多 4 页扫描 PDF，并可授权读取公开网页。'],
        en: ['Drop-in Office / PDF reading & web extraction', 'Drop Word, Excel, PowerPoint or PDF files to read sections, sheets or pages; transcribe up to four scanned PDF pages in Office mode after approval, or approve public web reads.'],
      },
      {
        id: 'checkpoint',
        zh: ['工作区检查点：差异对比与安全还原', '每轮文件修改自动生成独立检查点（不污染项目 Git 历史），支持分栏差异对比、单文件或整轮预览还原及撤销恢复。'],
        en: ['Workspace checkpoints & safe restore', 'Every edited turn captures an isolated checkpoint without polluting Git history; preview side-by-side diffs, restore a file or whole turn, and undo restores.'],
      },
      {
        id: 'exports',
        zh: ['脱敏预览后再分享导出对话', '支持选择单条、片段或整场对话，在本地预览脱敏结果后导出 Markdown、HTML、JSON 或含时间轴数据的独立 HTML 包。'],
        en: ['Redacted preview & multi-format chat export', 'Export one answer, a range or a full chat as Markdown, HTML, JSON or a standalone timeline HTML bundle after previewing automatic redaction.'],
      },
      {
        id: 'replay',
        zh: ['沿执行时间轴只读回放', '按时间轴回看可见回答、工具调用结果与检查点摘要，需要回滚文件时进入检查点预览单独确认。'],
        en: ['Read-only conversation timeline replay', 'Step through visible answers, tool outcomes and checkpoint summaries on a timeline, opening checkpoint previews separately before restoring files.'],
      },
      {
        id: 'artifacts',
        zh: ['对话内交互产物、可视化图表与 Word 导出', '原生预览 HTML、SVG、思维导图、ECharts 图表与 Excalidraw 白板并查看迭代版本；Mermaid 离线渲染导出 SVG/PNG，支持生成可编辑 Word 文档。'],
        en: ['Interactive artifacts, visualizations & Word export', 'Preview HTML, SVG, mindmaps, ECharts and Excalidraw with revision history; export offline Mermaid diagrams as SVG/PNG or generate editable Word files.'],
      },
      {
        id: 'private-apps',
        zh: ['私人小应用与 .dshapp 导入导出', '在对话中创建自定义表格、本地清单、账本、看板、计时器与 FSRS 间隔复习闪卡，固定到侧栏，导入社区工作包模板或通过 .dshapp 备份。'],
        en: ['Private mini-apps with .dshapp import/export', 'Create custom tables, checklists, ledgers, kanban boards, timers and FSRS flashcards in chat, pin them to the sidebar, import work pack templates and back up .dshapp bundles.'],
      },
      {
        id: 'mcp-apps',
        zh: ['对话卡片内运行 MCP Apps', '已配置的 MCP Apps 可在隔离聊天卡片中安全交互，支持按设备与区域声明原生能力并优雅回退。'],
        en: ['Isolated MCP Apps inside chat cards', 'Interact with configured MCP Apps inside isolated chat cards with surface-aware native rendering and clean fallbacks.'],
      },
    ],
  },
  {
    id: 'nbfast',
    zh: 'nbfast 代码与数据工具',
    en: 'Code & Data with nbfast',
    entries: [
      {
        id: 'find-follow',
        zh: ['先找候选，再追到具体代码', '用 fast_find 找到候选文件，再用 fast_follow 取指定命中、行号和上下文。单个明确命中可直接给出片段。'],
        en: ['Find candidates, then follow one match', 'Use fast_find for candidate files, then fast_follow for the selected match, line numbers and context. A unique match can return its snippet immediately.'],
      },
      {
        id: 'code-map',
        zh: ['按需查看仓库地图与语法树', 'fast_discover 可按任务启用工具。仓库地图与代码大纲先列路径和声明，需要时再展开语法匹配、预览改写。'],
        en: ['Explore a repository or syntax tree on demand', 'Use fast_discover to enable tools for a task. Start with paths and declarations in the repository map or outline, then inspect syntax matches and preview a rewrite.'],
      },
      {
        id: 'batch-read',
        zh: ['一次读多个文件范围', '批读按范围返回行号、续读位置和文件版本。同一批里同一文件的多个范围共用一次文件读取。'],
        en: ['Read several file ranges at once', 'Batch reads return line ranges, continuation positions and file revisions. Multiple ranges from the same file share one read in that batch.'],
      },
      {
        id: 'safe-edit',
        zh: ['带版本校验的精准编辑', '预览差异、字面替换或 AST 改写，再提交编辑。文件版本已变化时停止写入，提示重新读取。'],
        en: ['Apply revision-checked edits', 'Preview a diff, literal replacement or syntax rewrite before applying it. A changed revision stops the write and requires a fresh read.'],
      },
      {
        id: 'pages',
        zh: ['分段读完整个超长字段', 'fast_result 保留按行分页，也可按字段游标读完超过 64 KiB 的单个值。CSV、TSV 可先选行列再逐页读取。'],
        en: ['Read an oversized field to the end', 'Use fast_result to page by row or follow a field cursor through a value larger than 64 KiB. Select the rows and columns you need from CSV or TSV.'],
      },
      {
        id: 'output',
        zh: ['精简终端输出，保留失败细节', '长测试、构建与 Git 输出可折叠重复内容。结果缓存内可按引用查看原文，用量面板显示节省估算和缓存统计。'],
        en: ['Compact terminal output and keep diagnostics', 'Collapse repeated test, build and Git output. Follow cached references to inspect the original, and review estimated savings and cache statistics.'],
      },
    ],
  },
  {
    id: 'ningbaiuse',
    zh: 'ningbaiuse 网页与电脑操控',
    en: 'Browser & Desktop Control (ningbaiuse)',
    entries: [
      {
        id: 'browser',
        zh: ['按分组填写网页并核对保存结果', '可要求 Agent 翻页、填写指定分组、选择选项并保存。它在操作后重新观察页面，以实际显示的结果核对任务。'],
        en: ['Complete a web form and verify the result', 'Ask the agent to navigate, fill a named group, select an option and save. It observes the page again after acting and checks the visible result.'],
      },
      {
        id: 'control-match',
        zh: ['找不到控件时停止点击', '控件定位结合可见名称、角色与所属分组。目标缺失、不唯一或编号过期时，Host 会在操作前校验并拦截误点。'],
        en: ['Stop when a target cannot be identified', 'Control matching uses visible names, roles and groups. The host validates the target before acting when a match is missing, ambiguous or stale.'],
      },
      {
        id: 'windows',
        zh: ['在指定 Windows 窗口内操作', '按需启用 Windows 桌面操控并检查驱动。可在目标窗口内按名称与分组填写字段、点击按钮，再读取控件状态确认效果。'],
        en: ['Work inside the intended Windows window', 'Enable Windows control when needed and check driver status. Target fields and buttons by name and group inside a specific window, then read their state back.'],
      },
      {
        id: 'vision',
        zh: ['按需查看网页或窗口缩略图', '需要判断布局时，可让支持图像输入的模型查看当前网页或窗口的有界缩略图（需启用相应原生截图工具）。'],
        en: ['Request a visual preview on demand', 'When layout matters, ask an image-capable model to inspect a bounded thumbnail of the current page or window with the capture tool enabled.'],
      },
    ],
  },
  {
    id: 'privacy',
    zh: '隐私防护与环境隔离',
    en: 'Privacy Shield & Process Isolation',
    entries: [
      {
        id: 'audit',
        zh: ['隐私胶囊实时查看出站审计', '顶部隐私胶囊可查看观察到的出站域名、拦截与清洗记录，一键运行隐私自检或直达完整「隐私与安全」设置。'],
        en: ['Review outbound connections from the privacy badge', 'Open the privacy badge to review observed outbound domains, blocks and redactions, run a self-check or open Privacy & Security settings.'],
      },
      {
        id: 'telemetry',
        zh: ['分别控制遥测与匿名统计', '在「隐私与安全」单独设置产品遥测、会话日志、插件清单、社区匿名统计和匿名标识轮换策略。'],
        en: ['Fine-grained telemetry controls', 'Configure product telemetry, session log uploads, plugin inventory, community statistics and anonymous identifier policy independently.'],
      },
      {
        id: 'draft',
        zh: ['发送前拦截疑似密钥与敏感信息', '草稿命中密钥或口令规则时可返回编辑、替换为占位符或原样发送；旁问同步检查引用上下文并支持仅发送当前问题。'],
        en: ['Review possible secrets before sending', 'Edit a flagged draft, replace suspected secrets with placeholders or confirm sending; side questions also inspect quoted context.'],
      },
      {
        id: 'protected',
        zh: ['对受保护敏感文件单次审批', '工具读取 SSH 私钥、凭据或 .env 等敏感路径时可拒绝或单次放行，审批精确绑定当次读取请求。'],
        en: ['One-time approval for protected files', 'Deny a tool reading SSH keys, credentials or .env files, or grant single-request access bound to that exact read.'],
      },
      {
        id: 'environment',
        zh: ['子进程环境变量防火墙与域名白名单', '查看隐藏的环境变量名并添加豁免，诊断日志自动遮盖凭据；遵循代理设置的 Shell 与 MCP 子进程支持域名白名单。'],
        en: ['Subprocess env firewall & domain allowlist', 'Review stripped environment variable names and add exceptions, mask credentials in diagnostics, and enable proxy domain allowlists for Shell/MCP subprocesses.'],
      },
      {
        id: 'offline',
        zh: ['严格离线模式与路径隐私保护', '可设置禁止访问域名、严格离线例外项，并支持在远程模型上下文中自动折叠本机用户主目录路径。'],
        en: ['Strict offline exceptions & path folding', 'Configure blocked domains, strict offline exceptions and optional home-directory folding in remote model prompts.'],
      },
    ],
  },
  {
    id: 'desktop',
    zh: '连接、截屏、皮肤与桌面体验',
    en: 'Connections, Capture, Skins & Desktop',
    entries: [
      {
        id: 'screenshot',
        zh: ['增强框选截屏（准星、像素标尺、全屏与隐藏主窗）', '点击输入栏截屏按钮或按 Alt+Shift+S 启动，并可在「拓展坞 → 桌面设置」自由录制自定义全局快捷键或切换快捷预设；支持对齐准星、实时像素尺寸、一键全屏与「隐藏主窗重截」直接插入对话。'],
        en: ['Enhanced region screenshot (crosshair, live size, full-screen & hide-window)', 'Start from the composer or Alt+Shift+S, or customize the global shortcut in Extension Dock → Desktop Settings; supports alignment crosshairs, live pixel dimensions, full-screen capture, and Hide DSH capture.'],
      },
      {
        id: 'ssh-config',
        zh: ['导入 OpenSSH 别名、通配默认值与跳板机', 'SSH 主机设置支持多 Host 别名、通配默认值与排除项，连接跳板机与目标主机时分别独立核对身份。'],
        en: ['Import OpenSSH aliases, defaults & jump hosts', 'SSH settings read multiple Host aliases, wildcard defaults and exclusions, verifying jump hosts and destinations individually.'],
      },
      {
        id: 'ssh-auth',
        zh: ['支持 PAM 键盘交互认证与私钥自动解析', '密码主机可按需回退 PAM 键盘交互认证，导入支持带引号的 IdentityFile、Windows 用户目录及同目录默认私钥。'],
        en: ['SSH keyboard-interactive auth & key discovery', 'Fall back to PAM keyboard-interactive authentication and parse quoted IdentityFile paths, Windows home paths and default keys cleanly.'],
      },
      {
        id: 'ssh-trust',
        zh: ['SSH 主机密钥核对与系统级凭据保护', '匹配 known_hosts 哈希记录并在首次连接核对 SHA-256 指纹，密钥变更或撤销即阻断；使用操作系统加密保护 SSH 与 IM 凭据。'],
        en: ['SSH host-key verification & OS credential storage', 'Verify hashed known_hosts entries and SHA-256 fingerprints on connect, blocking changed keys, with OS-protected storage for SSH and IM credentials.'],
      },
      {
        id: 'suite',
        zh: ['拓展坞统一目录、插件归属与创意工坊', '在拓展坞一站管理内置组件、查看插件来源归属、发现创意工坊扩展并支持场景预设包快速导入，新旧包名均可搜索。'],
        en: ['Extension Dock, plugin attribution & Workshop', 'Browse built-in components, inspect plugin maintainers, discover Creative Workshop extensions and import scene presets from one dock.'],
      },
      {
        id: 'whale-island',
        zh: ['大肥鱼、鲸屿捉虫与 3D 工作室', '从大肥鱼或「工具」菜单进入，也可以输入 /whale。图鉴和衣橱无需加载 3D 模型。在岛上按 G 选择待办或记录交接，按 M 看地图、E 挥网、R 查看待确认会话、Esc 暂停。'],
        en: ['Dafeiyu, Whale Island and the 3D studio', 'Open Whale Island from the companion menu, Tools or /whale. The guide and wardrobe load without 3D models. Press G to pick a task or add a handoff, M for the map, E to catch, R to review waiting chats, and Esc to pause.'],
      },
      {
        id: 'skins-and-terminal',
        zh: ['15 套主题皮肤、粒子效果与内置终端', '内置皮肤中心提供 15 套风格皮肤与可选动态粒子背景；支持 Ctrl+Alt+T 唤起内置终端，并可在拓展坞迁移数据目录。'],
        en: ['15 built-in skins, particle themes & terminal', 'Choose from 15 built-in skins and optional particle effects, open the built-in terminal with Ctrl+Alt+T, and migrate your data directory safely.'],
      },
      {
        id: 'defaults',
        zh: ['内置自研插件默认启用并记忆选择', '自研功能插件默认随桌面加载，在原生设置关闭支持切换的组件后重启仍记忆你的选择；涉及设备与受保护操作仍按需授权。'],
        en: ['First-party plugins enabled by default', 'First-party functional plugins load out of the box and persist your toggle preferences across restarts while preserving permission prompts.'],
      },
      {
        id: 'navigation',
        zh: ['鼠标侧键导航与托盘驻留直觉', '鼠标侧键在工作台历史内安全前进后退；点最小化停留在任务栏，点关闭优雅驻留托盘；帮助菜单可随时回顾本指南。'],
        en: ['Mouse side-button navigation & tray behavior', 'Navigate workbench history with mouse Back/Forward; minimize stays on taskbar while close rests cleanly in the tray.'],
      },
      {
        id: 'updates',
        zh: ['国内加速更新线路与自动回退', 'Windows 默认启用内置加速下载线路，遇到异常自动切回 GitHub；模型目录读取超时后支持一键重试。'],
        en: ['Accelerated update routes with GitHub fallback', 'Windows uses the built-in regional update route with automatic GitHub fallback, plus retry recovery for model catalog timeouts.'],
      },
      {
        id: 'recovery',
        zh: ['意外退出配置恢复与平滑升级迁移', '配置写入前自动核对并留存备份，断电或中断后自动恢复；版本升级无缝迁移旧包名与已有设置。'],
        en: ['Crash-safe config recovery & upgrade migration', 'Settings writes verify files and keep recoverable backups after power loss or interruption, while upgrades migrate legacy names smoothly.'],
      },
      {
        id: 'startup',
        zh: ['启动预检复用与更低常驻开销', '启动复用环境预检并按需加载 SSH/MCP 传输，大前端资源流式读取，Windows 后台任务采用轻量控制台宿主。'],
        en: ['Faster startup & lower resident memory', 'Reuses runtime checks, lazy-loads SSH/MCP transports, streams large frontend assets and uses a lighter Windows background job host.'],
      },
    ],
  },
  {
    id: 'local-workflows',
    zh: '本地交付、自动化与恢复',
    en: 'Local Deliverables, Automation & Recovery',
    entries: [
      {
        id: 'capability-consent',
        zh: ["对话内按需启用工具","能力未启用时在当前会话确认授权，随后可使用对应的文件、办公和本地工具。"],
        en: ["Consent to tools in the conversation","Authorize a capability in the current chat before using the matching file, office, or local tools."],
      },
      {
        id: 'council',
        zh: ["多模型匿名议会","使用 /council 启动快速综合、匿名交叉评审或正反辩论，并在裁决卡查看共识和分歧。"],
        en: ["Anonymous model council","Use /council for quick synthesis, anonymous peer review, or a debate. Open the decision card to inspect agreements and disagreements."],
      },
      {
        id: 'pdf-local',
        zh: ["本地 PDF 处理","PDF 可合并、拆分页、旋转、加页码和中文水印，还可压缩、加密、用已知密码解密，或与图片互转。原件保留。"],
        en: ["Local PDF processing","Merge, split, remove or rotate pages, add numbers or watermarks, compress, encrypt, unlock with a known password, or convert images. Originals are retained."],
      },
      {
        id: 'image-local',
        zh: ["本地图片处理","批量转换格式、缩放、裁剪或添加水印，可另存去除 EXIF 和 GPS 信息的副本。"],
        en: ["Local image processing","Convert, resize, crop, or watermark images in batches and save copies with EXIF and GPS data removed."],
      },
      {
        id: 'editable-spreadsheet',
        zh: ["生成可编辑 Excel","生成包含真实公式和数据验证的 XLSX；读取工作表时保留公式空格、原始编号和下拉标签。"],
        en: ["Create editable Excel workbooks","Create XLSX workbooks with formulas and data validation. Reading sheets preserves formula whitespace, identifiers, and dropdown labels."],
      },
      {
        id: 'organizer-undo',
        zh: ["文件整理预览和一键撤回","先看整理计划再确认移动。对话卡提供撤回，已手工放回的文件或被占用的位置会单独核对。"],
        en: ["Preview and undo file organization","Review the plan before moving files. The chat card offers undo and checks manually restored files or occupied paths individually."],
      },
      {
        id: 'conversation-import',
        zh: ["导入其他助手的会话","导入支持的 Claude、Codex 等历史记录。重复导入沿用已有会话，重启后仍可继续对话。"],
        en: ["Import chats from other assistants","Import supported Claude and Codex histories. Repeated imports reuse the existing session, which can be continued after restarting."],
      },
      {
        id: 'routines',
        zh: ["一句话安排个人定时任务","提醒和个人日程可在没有项目的情况下创建。任务取消或失败时按实际状态通知。"],
        en: ["Schedule personal routines in chat","Create reminders and personal schedules without a project. Notifications reflect the actual cancelled or failed outcome."],
      },
      {
        id: 'folder-watch',
        zh: ["持续整理指定文件夹","建立目录规则后，等待文件写入稳定再执行整理，并保存操作记录。"],
        en: ["Watch a folder for completed files","A folder rule waits for writes to settle before organizing files and records the completed operations."],
      },
      {
        id: 'web-watch',
        zh: ["监测公开网页变化","定期检查指定公开网页的正文变化，并保留变化记录。"],
        en: ["Track changes to public web pages","Periodically check the text of a selected public web page and retain a history of changes."],
      },
      {
        id: 'replay-script',
        zh: ["保存和复用桌面操作剧本","成功的工作流程可沉淀为本地 .dshplay；再次操作优先复用定位，敏感动作仍需审批。"],
        en: ["Save and reuse desktop workflows","Successful workflows can be stored as local .dshplay files. Replays reuse saved locators and still ask for approval for sensitive actions."],
      },
      {
        id: 'mcp-sync',
        zh: ["跨 CLI 同步 MCP 配置","预览后同步允许的非敏感 MCP 配置到 Claude Code、Codex 或 OpenCode，并支持事务回滚。"],
        en: ["Sync MCP configuration across CLIs","Preview and sync supported, non-sensitive MCP settings across Claude Code, Codex, and OpenCode with rollback."],
      },
      {
        id: 'encrypted-backup',
        zh: ["加密备份和跨设备同步","可按配置备份记忆、剧本和私人小应用，通过自有 WebDAV 或 S3 保存加密副本。"],
        en: ["Encrypted backup and sync","Back up selected memory, workflows, and private apps to encrypted storage on your own WebDAV or S3 endpoint."],
      },
      {
        id: 'portable-pack',
        zh: ["制作便携预设包","可将支持的设置、插件清单和技能导出为便携预设。覆盖导出采用原子替换，导入会复核同名技能是否被编辑。"],
        en: ["Create portable preset packs","Export supported settings, plugin manifests, and skills. Exports replace the destination atomically, and imports recheck conflicting skills for edits."],
      },
      {
        id: 'utilities',
        zh: ["轻量本地交付工具","可以创建 EPUB、日历 ICS、二维码、ZIP 归档和 SKILL.md 草稿。"],
        en: ["Local delivery utilities","Create EPUBs, ICS calendars, QR codes, ZIP archives, and SKILL.md drafts."],
      },
      {
        id: 'preserve-recovery',
        zh: ["恢复时保护用户的新修改","迁移数据目录或恢复插件配置失败时会保留可恢复资料。同名技能、文件和配置发生并行修改时保留原始记录或提示冲突。"],
        en: ["Preserve user changes during recovery","Data relocation and plugin recovery keep recoverable data on failure. Concurrent changes to skills, files, or settings are preserved or reported as conflicts."],
      },
    ],
  },
]

function localizeCatalog(language) {
  return Object.freeze(cumulativeTopics.map(topic => Object.freeze({
    id: topic.id,
    title: topic[language],
    entries: Object.freeze(topic.entries.map(entry => Object.freeze({
      id: entry.id,
      title: entry[language][0],
      description: entry[language][1],
    }))),
  })))
}

export const CORE_FEATURE_CATALOG = Object.freeze({
  zh: localizeCatalog('zh'),
  en: localizeCatalog('en'),
})
