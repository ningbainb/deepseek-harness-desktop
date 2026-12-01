// Each entry keeps the same stable ID in both locales and in the published notes.
const topics = [
  {
    id: "workbench", zh: "对话与工作台", en: "Chat and workbench",
    entries: [
      {
        id: "agents",
        zh: ["在会话里切换本机助手", "在模型菜单选择已安装并登录的 Gemini、Codex 或 OpenCode。用 /acp 在侧栏并排打开助手。"],
        en: ["Choose a local agent per conversation", "Choose an installed, signed-in Gemini, Codex or OpenCode agent from the model menu. Open /acp to work with agents side by side."],
      },
      {
        id: "local-login",
        zh: ["识别本机 Codex 登录与 Gemini 面板", "在设置中检查可复用的本机 Codex 登录；Gemini 的独立面板可在同一工作台中展开。"],
        en: ["Use local Codex sign-in and the Gemini panel", "Check settings for an available local Codex sign-in. Expand the Gemini panel in the same workbench."],
      },
      {
        id: "value-mode",
        zh: ["切换性价比模式，查看实际用量", "在空白会话切换性价比模式后，下一条请求采用当前预设。悬停用量行可查看 Token 和可用的缓存命中、写入明细。"],
        en: ["Switch Value Mode and inspect usage", "Switch Value Mode in an empty conversation and the next request follows the active preset. Hover over usage to see tokens and available cache read and write counts."],
      },
      {
        id: "delivery",
        zh: ["工作中插话或排队", "空闲时直接发送。运行中可把要求加入后续步骤，也可排到下一轮。需要优先换任务时，先停止并检查队列。"],
        en: ["Steer a running task or queue the next one", "Send immediately when idle. While an agent works, add guidance to its next step or queue a separate turn. To change priority, stop the task and review its queue."],
      },
      {
        id: "asides",
        zh: ["主任务旁边提问", "用 /side 单独追问几轮，或用 /btw 就当前进度快问一次。旁问使用支持的 HTTP 模型，只读可见对话。"],
        en: ["Ask alongside a running task", "Use /side for a short separate conversation or /btw for a one-off question about current progress. Both use a supported HTTP model and read only visible chat context."],
      },
      {
        id: "quote",
        zh: ["选中文字直接追问", "选中消息里的文字，点「问这段」。可在桌面输入框旁或手机底部面板补充问题、移除引用，并随时回到主对话。"],
        en: ["Ask about selected text", "Select text in a message and choose Ask about this. Edit the question or remove the quotation beside the desktop composer or in the mobile sheet."],
      },
      {
        id: "composer",
        zh: ["输入栏跟随工作模式", "办公与专业模式按需显示操作。可从原生工具栏进入办公应用、切换 Git 分支，或从命令菜单打开 ACP 工作台。"],
        en: ["Use the composer in office or professional mode", "The composer adapts to office and professional modes. Open office apps and switch Git branches from the toolbar, or open the ACP workbench from the command menu."],
      },
    ],
  },
  {
    id: "devices", zh: "任务与跨设备协作", en: "Tasks and connected devices",
    entries: [
      {
        id: "activity",
        zh: ["跨会话查看任务进度", "打开「任务动态」查看运行、等待审批、等待回答、完成、失败及中断的任务，点一条即可返回原会话。"],
        en: ["Track tasks across conversations", "Open Task activity to find running, blocked, completed, failed or interrupted work. Select a row to return to its conversation."],
      },
      {
        id: "approval",
        zh: ["在配对设备上核对审批", "在手机查看完整工具参数再决定。多台设备使用同一个主机结果，回执丢失后会重新核对待办状态。"],
        en: ["Review approvals on a paired device", "Review the full tool arguments on your phone before deciding. Devices share the host decision and check its status again after a lost receipt."],
      },
      {
        id: "mobile",
        zh: ["手机接着桌面的任务走", "在配对后的 /m 工作区查看任务、插话、排队或旁问。重连时重新核对会话进度与待处理请求。"],
        en: ["Continue a desktop task on your phone", "Use the paired /m workspace to check tasks, steer, queue or ask a side question. Reconnecting reconciles session progress and pending requests."],
      },
      {
        id: "im",
        zh: ["让任务提醒抵达常用聊天工具", "可配置飞书、钉钉、企业微信及 Webhook。已授权接收方可查询任务，能核对完整参数的审批可在受支持通道内处理。"],
        en: ["Receive task updates in your messaging app", "Configure Feishu, DingTalk, WeCom or a webhook. Authorized recipients can query tasks. Supported channels can present approvals whose arguments can be fully reviewed."],
      },
      {
        id: "hosts",
        zh: ["区分本机、远程主机与配对设备", "从会话标题旁打开主机列表，查看本机能力或登记远程 HTTPS 地址。远程执行仍需受信任的 DSH 传输，SSH 连接单独管理。"],
        en: ["Identify hosts and paired devices", "Open the host list beside the session title to inspect local capabilities or register a remote HTTPS bookmark. Remote execution requires a trusted DSH transport. SSH has its own connections."],
      },
      {
        id: "companion",
        zh: ["从鲸鱼桌宠接手待办", "从桌宠打开任务与审批、搜索项目资料或向指定会话旁问。主动提醒可按日间频率开启。"],
        en: ["Pick up work from the whale companion", "Open tasks and approvals, search project knowledge or ask a side question from the companion. Enable daytime reminders at your preferred interval."],
      },
    ],
  },
  {
    id: "knowledge", zh: "资料、回放与文件恢复", en: "Knowledge, replay and recovery",
    entries: [
      {
        id: "search",
        zh: ["从历史对话搜到项目资料", "按 Ctrl+K（macOS 用 Cmd+K）搜索历史对话、项目文档和可访问的记忆。支持中英文和代码名称，可跳回来源。"],
        en: ["Search conversations and project knowledge", "Press Ctrl+K (Cmd+K on macOS) to search chat history, project documents and accessible memories. Search Chinese, English or a code identifier and open its source."],
      },
      {
        id: "knowledge-import",
        zh: ["自己决定哪些资料进入知识库", "从文件列表选取要加入项目知识库的文件。检索按工作区与权限限定范围，可审查和移除已收录内容。"],
        en: ["Choose project knowledge sources", "Choose files in the workspace to include in project knowledge. Search respects workspace scope and permissions, and indexed content can be reviewed and removed."],
      },
      {
        id: "office",
        zh: ["拖入办公文档或读取公开网页", "拖入 Word、Excel、PPT 或 PDF，可只传路径，也可按章节、工作表或页码提取内容。扫描 PDF 可在办公模式下指定最多四页，逐次确认后由已配置的视觉服务转写。也可授权读取公开网页。"],
        en: ["Read office files and public pages", "Drop a Word, Excel, PowerPoint or PDF file. Share its path or read a section, sheet or page range where available. In Office mode, select up to four scanned PDF pages to transcribe with your configured vision service after approval. You can also approve reading public pages."],
      },
      {
        id: "checkpoint",
        zh: ["预览并恢复 Agent 的文件修改", "在有改动的轮次下打开差异，按文件或整轮恢复。独立检查点保留项目 Git 历史，恢复前可预览，恢复后仍可撤销。"],
        en: ["Review and restore agent edits", "Open the diff beneath a changed turn and restore individual files or the whole turn. Checkpoints have their own history. Preview a restore and undo it afterward."],
      },
      {
        id: "exports",
        zh: ["预览脱敏内容后再分享", "从回答菜单选择单条、一段或整场对话，在本地预览并导出 Markdown、HTML、JSON 或含时间轴数据的独立 HTML 包。导出会筛除隐藏内容并处理已识别的敏感字段。"],
        en: ["Preview a redacted conversation before sharing", "Select an answer, a range or a full conversation. Preview and export locally as Markdown, HTML, JSON or a standalone HTML package with timeline data. Export filters hidden content and redacts recognized sensitive fields."],
      },
      {
        id: "replay",
        zh: ["沿时间轴回看执行过程", "只读时间轴展示可见回答、工具状态和可用的检查点摘要。如需恢复文件，进入检查点预览并另行确认。"],
        en: ["Replay a conversation timeline", "Follow visible responses, tool outcomes and available checkpoint summaries on a read-only timeline. Open the checkpoint preview and confirm separately to restore files."],
      },
      {
        id: "artifacts",
        zh: ["在对话里迭代产物、导出图表", "预览 HTML 或 SVG，按版本查看产物更新。Mermaid 可离线渲染并导出 SVG 或 PNG。对话也可生成可编辑的 Word 文档，重开会话后仍能下载。"],
        en: ["Revise artifacts and export diagrams in chat", "Preview HTML or SVG and inspect artifact revisions. Render Mermaid diagrams offline and export them as SVG or PNG. Generate an editable Word document and download it again after reopening the conversation."],
      },
      {
        id: "mcp-apps",
        zh: ["在对话卡片里操作工具", "已配置的 MCP Apps 可在隔离卡片中交互。插件可按设备和界面区域声明原生显示能力，复杂界面沿用受支持的回退视图。"],
        en: ["Interact with tools inside chat cards", "Configured MCP Apps run inside isolated chat cards. Plugins can declare native coverage by device and surface, with supported fallback views for more complex interactions."],
      },
    ],
  },
  {
    id: "nbfast", zh: "nbfast 代码与数据工具", en: "Code and data with nbfast",
    entries: [
      {
        id: "find-follow",
        zh: ["先找候选，再追到具体代码", "用 fast_find 找到候选文件，再用 fast_follow 取指定命中、行号和上下文。单个明确命中可直接给出片段。"],
        en: ["Find candidates, then follow one match", "Use fast_find for candidate files, then fast_follow for the selected match, line numbers and context. A unique match can return its snippet immediately."],
      },
      {
        id: "code-map",
        zh: ["按需查看仓库地图与语法树", "fast_discover 可按任务启用工具。仓库地图与代码大纲先列路径和声明，需要时再展开语法匹配、预览改写。"],
        en: ["Explore a repository or syntax tree on demand", "Use fast_discover to enable tools for a task. Start with paths and declarations in the repository map or outline, then inspect syntax matches and preview a rewrite."],
      },
      {
        id: "batch-read",
        zh: ["一次读多个文件范围", "批读按范围返回行号、续读位置和文件版本。同一批里同一文件的多个范围共用一次文件读取。"],
        en: ["Read several file ranges at once", "Batch reads return line ranges, continuation positions and file revisions. Multiple ranges from the same file share one read in that batch."],
      },
      {
        id: "safe-edit",
        zh: ["带版本校验的精准编辑", "预览差异、字面替换或 AST 改写，再提交编辑。文件版本已变化时停止写入，提示重新读取。"],
        en: ["Apply revision-checked edits", "Preview a diff, literal replacement or syntax rewrite before applying it. A changed revision stops the write and requires a fresh read."],
      },
      {
        id: "pages",
        zh: ["分段读完整个超长字段", "fast_result 保留按行分页，也可按字段游标读完超过 64 KiB 的单个值。CSV、TSV 可先选行列再逐页读取。"],
        en: ["Read an oversized field to the end", "Use fast_result to page by row or follow a field cursor through a value larger than 64 KiB. Select the rows and columns you need from CSV or TSV."],
      },
      {
        id: "output",
        zh: ["精简终端输出，保留失败细节", "长测试、构建与 Git 输出可折叠重复内容。结果缓存内可按引用查看原文，用量面板显示节省估算和缓存统计。"],
        en: ["Compact terminal output and keep diagnostics", "Collapse repeated test, build and Git output. Follow cached references to inspect the original, and review estimated savings and cache statistics in the relevant panels."],
      },
    ],
  },
  {
    id: "ningbaiuse", zh: "ningbaiuse 网页与电脑操控", en: "Browser and desktop control with ningbaiuse",
    entries: [
      {
        id: "browser",
        zh: ["按分组填写网页并核对保存结果", "可要求 Agent 翻页、填写指定分组、选择选项并保存。它在操作后重新观察页面，以实际显示的结果核对任务。"],
        en: ["Complete a web form and verify the result", "Ask the agent to navigate, fill a named group, select an option and save. It observes the page again after acting and checks the visible result."],
      },
      {
        id: "control-match",
        zh: ["找不到控件时停止点击", "控件定位结合可见名称、角色与所属分组。目标缺失、不唯一或编号过期时，Host 会在操作前校验。"],
        en: ["Stop when a target cannot be identified", "Control matching uses visible names, roles and groups. The host validates the target before acting when a match is missing, ambiguous or stale."],
      },
      {
        id: "windows",
        zh: ["在指定 Windows 窗口内操作", "按需启用 Windows 桌面操控并检查驱动。可在目标窗口内按名称与分组填写字段、点击按钮，再读取控件状态确认效果。"],
        en: ["Work inside the intended Windows window", "Enable Windows control when needed and check the driver status. Target fields and buttons by name and group inside a specific window, then read their state back."],
      },
      {
        id: "vision",
        zh: ["按需查看网页或窗口缩略图", "需要判断布局时，可让支持图像输入的模型查看当前网页或窗口的有界缩略图。需启用相应原生截图工具。"],
        en: ["Request a visual preview on demand", "When layout matters, ask an image-capable model to inspect a bounded thumbnail of the current page or window. The corresponding native capture tool must be enabled."],
      },
    ],
  },
  {
    id: "privacy", zh: "隐私与环境隔离", en: "Privacy and process isolation",
    entries: [
      {
        id: "audit",
        zh: ["在拓展坞查看出站记录", "隐私胶囊可查看观察到的出站域名、拦截与清洗记录，运行自检或打开完整设置。"],
        en: ["Review outbound connections from the dock", "Open the privacy badge to review observed outbound domains, blocks and redactions, run a self-check or open settings."],
      },
      {
        id: "telemetry",
        zh: ["分别控制遥测与匿名统计", "在「隐私与安全」单独设置产品遥测、会话日志、插件清单、社区匿名统计和匿名标识策略。"],
        en: ["Choose which telemetry to allow", "Review product telemetry, session log and plugin inventory controls, community statistics and anonymous identifier options in Privacy & Security."],
      },
      {
        id: "draft",
        zh: ["发送前处理疑似密钥", "草稿命中规则时可编辑、替换为占位符或确认发送。旁问也检查引用与上下文，必要时可仅发送当前问题。"],
        en: ["Review possible secrets before sending", "Edit a flagged draft, replace suspected secrets with placeholders or confirm sending. Side questions also check quoted context and can be retried with just the current question."],
      },
      {
        id: "protected",
        zh: ["对受保护文件单次放行", "工具读取 SSH 私钥或环境配置等敏感路径时可拒绝或单次允许，审批与具体读取请求关联。"],
        en: ["Grant one-time access to a protected file", "Deny a tool access to a sensitive path, such as an SSH key or environment file, or grant access for that request."],
      },
      {
        id: "environment",
        zh: ["限制子进程继承的信息与联网范围", "可查看被移除的环境变量名并设置例外，桌面诊断日志会遮盖识别出的凭据。遵循代理设置的 Shell 与 MCP 子进程可使用域名白名单。"],
        en: ["Limit subprocess credentials and network access", "Review removed environment variable names and add exceptions. Desktop diagnostics mask recognized credentials. Shell and MCP processes that honor proxy settings can use a domain allowlist."],
      },
      {
        id: "offline",
        zh: ["设置离线例外与外发域名", "可设置禁止访问的域名及严格离线模式的例外项，并可在远程模型上下文中缩短用户主目录路径。"],
        en: ["Set offline exceptions and blocked domains", "Configure blocked domains and exceptions for strict offline mode. Optionally shorten home directory paths in remote model context."],
      },
    ],
  },
  {
    id: "desktop", zh: "连接、内置能力与桌面体验", en: "Connections, built-ins and desktop improvements",
    entries: [
      {
        id: "ssh-config",
        zh: ["导入 OpenSSH 别名与默认值", "SSH 主机设置支持多个 Host 别名、通配默认值和排除项。连接跳板与目标主机时分别核对身份。"],
        en: ["Import OpenSSH aliases and defaults", "SSH settings read multiple Host aliases, wildcard defaults and exclusions. The connection verifies jump hosts and destinations individually."],
      },
      {
        id: "ssh-auth",
        zh: ["连接使用键盘交互认证的 SSH 主机", "密码主机可按需使用 PAM 键盘交互认证。配置导入支持带引号的 IdentityFile、Windows 用户目录及同目录的默认私钥。"],
        en: ["Connect to SSH hosts using keyboard-interactive authentication", "Password hosts can fall back to PAM keyboard-interactive authentication. Config imports handle quoted IdentityFile paths, Windows home paths and default keys in the config directory."],
      },
      {
        id: "ssh-trust",
        zh: ["连接与重连时核对 SSH 主机密钥", "可匹配 known_hosts 中的哈希主机记录，首次连接可核对 SHA-256 指纹。密钥变化或撤销会阻止连接。桌面使用操作系统保护所选数据目录中的 SSH 和 IM 凭据。"],
        en: ["Check SSH host keys on connection and reconnect", "Match hashed entries in known_hosts and review the SHA-256 fingerprint on first connection. Changed or revoked host keys block the connection. Desktop uses operating system protection for SSH and IM credentials in the selected data directory."],
      },
      {
        id: "relay",
        zh: ["连接聚合中转", "从模型列表的「连接聚合中转」或拓展坞找到入口。完成浏览器授权后回到原窗口，查看实际模型列表并选择新会话默认模型。"],
        en: ["Connect an aggregator relay", "Open Connect an aggregator relay in the model list or find it in the dock. Return from browser authorization to the original window, review the available models and choose a default for new chats."],
      },
      {
        id: "suite",
        zh: ["从一个目录找到内置能力", "ningbainbdsh 在拓展坞集中展示组件，可直接打开任务看板、SSH 或相应设置。新旧包名都能用于查找。"],
        en: ["Find built-in capabilities in one directory", "Browse components in the ningbainbdsh dock directory and open the task board, SSH or the relevant settings. Both current and legacy package names are searchable."],
      },
      {
        id: "defaults",
        zh: ["内置插件默认启用并记住选择", "自研功能插件默认随桌面加载。在原生设置中关闭支持切换的组件后，重启仍沿用你的选择。涉及设备、通道或受保护操作的功能仍需相应授权。"],
        en: ["Start with first-party features enabled", "First-party functional plugins load by default. Supported toggles retain your choice after restart. Device access, messaging channels and protected operations still require their respective permissions."],
      },
      {
        id: "navigation",
        zh: ["鼠标侧键安全前进和后退", "鼠标侧键在工作台历史内移动，走到边界时留在当前窗口。帮助菜单可随时重开本版本的更新说明。"],
        en: ["Navigate with mouse Back and Forward", "Mouse side buttons move through workbench history and keep the window open at either end. Reopen the version guide from Help at any time."],
      },
      {
        id: "updates",
        zh: ["加速检查与下载更新", "Windows 默认使用内置加速线路，遇到线路故障可回退到 GitHub。模型目录读取超时后，也可重新发起读取。"],
        en: ["Use the regional update route", "Windows uses the built-in accelerated update route with GitHub fallback. A model catalog request can also be retried after a timeout."],
      },
      {
        id: "recovery",
        zh: ["意外退出后恢复本地配置", "配置保存和恢复会核对现有文件。断电或写入中断后可沿用可恢复的备份，升级时迁移旧包名与已有设置。"],
        en: ["Recover local settings after an interrupted startup", "Settings recovery checks the current files and uses recoverable backups after an interrupted write or power loss. Upgrades migrate legacy package names and existing settings."],
      },
      {
        id: "startup",
        zh: ["缩短启动等待并降低常驻开销", "启动时复用环境预检，SSH 与 MCP 传输按需加载。大前端资源改为流式读取，Windows 后台任务使用轻量控制台宿主。"],
        en: ["Reduce startup work and resident memory", "Startup reuses runtime checks and loads SSH and MCP transports on demand. Large frontend assets stream in chunks, and Windows background jobs use a smaller console host."],
      },
    ],
  },
]

function localize(language) {
  return topics.map(topic => ({
    id: topic.id,
    title: topic[language],
    entries: topic.entries.map(entry => ({
      id: entry.id,
      title: entry[language][0],
      description: entry[language][1],
    })),
  }))
}

export const releaseChanges = Object.freeze({ zh: localize('zh'), en: localize('en') })
