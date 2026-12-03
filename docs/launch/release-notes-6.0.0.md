# DeepSeek Harness Desktop 6.0.0

## 中文

### 本次亮点

- 在对话里给 ningbaiuse 一个完整的网页任务。指定目标分组、字段和期望结果后，Agent 可翻页、填写、选择并保存。每次操作后重新观察页面，最后根据实际显示的结果确认。
- 在 Windows 窗口里可按分组区分同名按钮。目标缺失、控件有歧义或模型猜测旧编号时，Host 会在点击前拦下操作。需要观察布局时，可向支持图像输入的模型请求当前网页或窗口的视觉预览。
- nbfast 先列出匹配项，再按需展开上下文。超过 64 KiB 的单个字段可用 `fast_result` 的字段游标继续读到结尾，同一份结果也可以按行分页。参见 [nbfast 使用说明](../../packages/nbfast/README.zh.md)。

### 6.0.0 功能清单

本目录共 68 项，覆盖本版功能、修复及 5.6.0 已发布的能力。

#### 对话与多助手工作台

- **在会话里切换本机助手** 在模型菜单选择已安装并登录的 Gemini、Codex 或 OpenCode，支持用 /acp 在右侧栏并排打开多助手协作。
- **自动识别本机 Codex 与 Antigravity CLI (Gemini)** 在设置中复用本机 Codex 登录并自动检测本机 agy 环境同步可用 Gemini 模型，独立面板可在同一工作台展开。
- **聚合模型中转（bai）一键接入** 支持登录前预览 Claude / GPT / Gemini / DeepSeek 系列，完成授权回到原窗口选默认模型，限流或超时时可快速切换继续对话。
- **切换性价比模式，查看实际用量与缓存** 在空白会话切换性价比模式后下一条请求即刻生效；底部用量卡片与悬停明细可查看消费、Token 及缓存命中/写入。
- **运行中随时插话或排队** 空闲时直接发送；Agent 运行中可把补充要求插入后续步骤，或排入下一轮自动执行，也可随时停止检查队列。
- **主任务旁独立提问（/side 与 /btw）** 从输入栏旁问菜单或指令发起 /side 多轮旁问、/btw 单次快问，只读可见上下文而不打断主任务执行。
- **选中文字直接「问这段」** 选中任意消息片段点击「问这段」，可在桌面输入框旁或手机底部面板补充追问、移除引用并随时返回主对话。
- **专业模式 / 办公模式与八款办公连接器** 侧边栏一键切换专业模式与办公模式；办公模式可连接飞书、钉钉、企微等八款办公应用，工具栏按模式精简显示。
- **原生专业工作台与侧边栏结构优化** 侧边栏采用原生分段模式切换、精准计数的防裁切工具收纳抽屉与底部三层分区（用量、拓展坞与私人小应用快捷栏、系统操作）；输入栏配齐原生快捷提示胶囊。

#### 任务与跨设备协作

- **跨会话任务动态与审批收件箱** 打开「任务动态 / 审批收件箱」集中查看运行中、待审批、待回答与已完成的跨会话任务，以及工作区 Git Diff 总览，一点即回原会话。
- **配对设备核对完整参数并同步审批** 在手机端查看完整工具参数后再批准或拒绝，多设备共享主机权威结果，网络波动后自动重核待办状态。
- **手机 /m 远程续办桌面任务** 扫码配对后在移动端 /m 工作区查看任务进度、插话、排队或旁问，断线重连自动同步进度与待审批项。
- **飞书 / 钉钉 / 企业微信与 Webhook 通知** 支持配置主流办公 IM 与自定义 Webhook，及时推送任务完成或等待审批提醒，授权通道支持直接查任务与核对审批。
- **任务看板与自动化定时任务** 内置任务看板与自动化计划面板，支持多任务并行跟踪、定时触发与工作区协同管理。
- **本机、远程主机与配对设备统一管理** 从会话标题旁打开主机列表，查看本机能力、登记远程 HTTPS 主机地址，并与独立 SSH 连接清晰区分。
- **鲸鱼桌宠快捷接办待办** 从桌面鲸鱼桌宠一键打开任务动态与审批、搜索项目资料或向指定会话旁问，支持按日间频率开启主动提醒。

#### 资料、产物与文件恢复

- **Ctrl+K 全局搜索对话、文档与记忆** 按 Ctrl+K（macOS 用 Cmd+K）秒搜历史对话、项目文档与可访问记忆，支持中英文及代码标识符并一键跳回来源。
- **自主可控的项目知识库** 从工作区文件列表勾选需要纳入知识库的资料，检索按工作区与权限隔离，支持随时审查或移除已收录内容。
- **拖入 Office / PDF 直读与网页提取** 拖入 Word、Excel、PPT 或 PDF 可按章节、工作表或页码提取；办公模式支持逐次确认转写最多 4 页扫描 PDF，并可授权读取公开网页。
- **工作区检查点：差异对比与安全还原** 每轮文件修改自动生成独立检查点（不污染项目 Git 历史），支持分栏差异对比、单文件或整轮预览还原及撤销恢复。
- **脱敏预览后再分享导出对话** 支持选择单条、片段或整场对话，在本地预览脱敏结果后导出 Markdown、HTML、JSON 或含时间轴数据的独立 HTML 包。
- **沿执行时间轴只读回放** 按时间轴回看可见回答、工具调用结果与检查点摘要，需要回滚文件时进入检查点预览单独确认。
- **对话内交互产物、可视化图表与 Word 导出** 原生预览 HTML、SVG、思维导图、ECharts 图表与 Excalidraw 白板并查看迭代版本；Mermaid 离线渲染导出 SVG/PNG，支持生成可编辑 Word 文档。
- **私人小应用与 .dshapp 导入导出** 在对话中创建本地清单、账本、看板、计时器与 FSRS 间隔复习闪卡，固定到侧栏底部随时打开，并支持 .dshapp 备份导入导出。
- **对话卡片内运行 MCP Apps** 已配置的 MCP Apps 可在隔离聊天卡片中安全交互，支持按设备与区域声明原生能力并优雅回退。

#### nbfast 代码与数据工具

- **先找候选，再追到具体代码** 用 fast_find 找到候选文件，再用 fast_follow 取指定命中、行号和上下文。单个明确命中可直接给出片段。
- **按需查看仓库地图与语法树** fast_discover 可按任务启用工具。仓库地图与代码大纲先列路径和声明，需要时再展开语法匹配、预览改写。
- **一次读多个文件范围** 批读按范围返回行号、续读位置和文件版本。同一批里同一文件的多个范围共用一次文件读取。
- **带版本校验的精准编辑** 预览差异、字面替换或 AST 改写，再提交编辑。文件版本已变化时停止写入，提示重新读取。
- **分段读完整个超长字段** fast_result 保留按行分页，也可按字段游标读完超过 64 KiB 的单个值。CSV、TSV 可先选行列再逐页读取。
- **精简终端输出，保留失败细节** 长测试、构建与 Git 输出可折叠重复内容。结果缓存内可按引用查看原文，用量面板显示节省估算和缓存统计。

#### ningbaiuse 网页与电脑操控

- **按分组填写网页并核对保存结果** 可要求 Agent 翻页、填写指定分组、选择选项并保存。它在操作后重新观察页面，以实际显示的结果核对任务。
- **找不到控件时停止点击** 控件定位结合可见名称、角色与所属分组。目标缺失、不唯一或编号过期时，Host 会在操作前校验并拦截误点。
- **在指定 Windows 窗口内操作** 按需启用 Windows 桌面操控并检查驱动。可在目标窗口内按名称与分组填写字段、点击按钮，再读取控件状态确认效果。
- **按需查看网页或窗口缩略图** 需要判断布局时，可让支持图像输入的模型查看当前网页或窗口的有界缩略图（需启用相应原生截图工具）。

#### 隐私防护与环境隔离

- **隐私胶囊实时查看出站审计** 顶部隐私胶囊可查看观察到的出站域名、拦截与清洗记录，一键运行隐私自检或直达完整「隐私与安全」设置。
- **分别控制遥测与匿名统计** 在「隐私与安全」单独设置产品遥测、会话日志、插件清单、社区匿名统计和匿名标识轮换策略。
- **发送前拦截疑似密钥与敏感信息** 草稿命中密钥或口令规则时可返回编辑、替换为占位符或原样发送；旁问同步检查引用上下文并支持仅发送当前问题。
- **对受保护敏感文件单次审批** 工具读取 SSH 私钥、凭据或 .env 等敏感路径时可拒绝或单次放行，审批精确绑定当次读取请求。
- **子进程环境变量防火墙与域名白名单** 查看隐藏的环境变量名并添加豁免，诊断日志自动遮盖凭据；遵循代理设置的 Shell 与 MCP 子进程支持域名白名单。
- **严格离线模式与路径隐私保护** 可设置禁止访问域名、严格离线例外项，并支持在远程模型上下文中自动折叠本机用户主目录路径。

#### 连接、截屏、皮肤与桌面体验

- **增强框选截屏（准星、像素标尺、全屏与隐藏主窗）** 点击输入栏截屏按钮或按 Ctrl+Alt+Shift+4 启动：提供高精度对齐准星、实时物理像素尺寸、一键截取全屏，以及「隐藏主窗重截」抓取底层窗口并直接插入对话。
- **导入 OpenSSH 别名、通配默认值与跳板机** SSH 主机设置支持多 Host 别名、通配默认值与排除项，连接跳板机与目标主机时分别独立核对身份。
- **支持 PAM 键盘交互认证与私钥自动解析** 密码主机可按需回退 PAM 键盘交互认证，导入支持带引号的 IdentityFile、Windows 用户目录及同目录默认私钥。
- **SSH 主机密钥核对与系统级凭据保护** 匹配 known_hosts 哈希记录并在首次连接核对 SHA-256 指纹，密钥变更或撤销即阻断；使用操作系统加密保护 SSH 与 IM 凭据。
- **拓展坞统一目录、插件归属与创意工坊** 在拓展坞一站管理内置组件、查看插件来源归属、发现创意工坊扩展并支持场景预设包快速导入，新旧包名均可搜索。
- **15 套主题皮肤、粒子效果与内置终端** 内置皮肤中心提供 15 套风格皮肤与可选动态粒子背景；支持 Ctrl+Alt+T 唤起内置终端，并可在拓展坞迁移数据目录。
- **内置自研插件默认启用并记忆选择** 自研功能插件默认随桌面加载，在原生设置关闭支持切换的组件后重启仍记忆你的选择；涉及设备与受保护操作仍按需授权。
- **鼠标侧键导航与托盘驻留直觉** 鼠标侧键在工作台历史内安全前进后退；点最小化停留在任务栏，点关闭优雅驻留托盘；帮助菜单可随时回顾本指南。
- **国内加速更新线路与自动回退** Windows 默认启用内置加速下载线路，遇到异常自动切回 GitHub；模型目录读取超时后支持一键重试。
- **意外退出配置恢复与平滑升级迁移** 配置写入前自动核对并留存备份，断电或中断后自动恢复；版本升级无缝迁移旧包名与已有设置。
- **启动预检复用与更低常驻开销** 启动复用环境预检并按需加载 SSH/MCP 传输，大前端资源流式读取，Windows 后台任务采用轻量控制台宿主。

#### 本地交付、自动化与恢复

- **对话内按需启用工具** 能力未启用时在当前会话确认授权，随后可使用对应的文件、办公和本地工具。
- **多模型匿名议会** 使用 /council 启动快速综合、匿名交叉评审或正反辩论，并在裁决卡查看共识和分歧。
- **本地 PDF 处理** PDF 可合并、拆分页、旋转、加页码和中文水印，还可压缩、加密、用已知密码解密，或与图片互转。原件保留。
- **本地图片处理** 批量转换格式、缩放、裁剪或添加水印，可另存去除 EXIF 和 GPS 信息的副本。
- **生成可编辑 Excel** 生成包含真实公式和数据验证的 XLSX；读取工作表时保留公式空格、原始编号和下拉标签。
- **文件整理预览和一键撤回** 先看整理计划再确认移动。对话卡提供撤回，已手工放回的文件或被占用的位置会单独核对。
- **导入其他助手的会话** 导入支持的 Claude、Codex 等历史记录。重复导入沿用已有会话，重启后仍可继续对话。
- **一句话安排个人定时任务** 提醒和个人日程可在没有项目的情况下创建。任务取消或失败时按实际状态通知。
- **持续整理指定文件夹** 建立目录规则后，等待文件写入稳定再执行整理，并保存操作记录。
- **监测公开网页变化** 定期检查指定公开网页的正文变化，并保留变化记录。
- **保存和复用桌面操作剧本** 成功的工作流程可沉淀为本地 .dshplay；再次操作优先复用定位，敏感动作仍需审批。
- **跨 CLI 同步 MCP 配置** 预览后同步允许的非敏感 MCP 配置到 Claude Code、Codex 或 OpenCode，并支持事务回滚。
- **加密备份和跨设备同步** 可按配置备份记忆、剧本和私人小应用，通过自有 WebDAV 或 S3 保存加密副本。
- **制作便携预设包** 可将支持的设置、插件清单和技能导出为便携预设。覆盖导出采用原子替换，导入会复核同名技能是否被编辑。
- **轻量本地交付工具** 可以创建 EPUB、日历 ICS、二维码、ZIP 归档和 SKILL.md 草稿。
- **恢复时保护用户的新修改** 迁移数据目录或恢复插件配置失败时会保留可恢复资料。同名技能、文件和配置发生并行修改时保留原始记录或提示冲突。

### 验证

在相同的八道题和真实 Chromium、Windows 窗口上，Qwen2.5-0.5B 的原始回答从 6/8 提高到 8/8，达到预期界面结果的题目从 7/8 提高到 8/8。另测的缺失或歧义题上，小模型仍有猜编号的情况，Host 拦下了这些点击。OpenCode Go 的 DeepSeek V4.1 Flash 在一条完整指令下翻页、修改指定分组并核对了保存回执。[测评方法](../../scripts/bench-ningbaiuse/README.md)

在本次 Windows 测试中，OpenCode Go 的 `deepseek-v4.1-flash` 完成了 5 道 Chromium 与 3 道原生控件题。另一次连续表单任务只保存指定分组。模型从真实网页截图读对随机四位数，也从指定 Excel 工作表读回标记。在两份近似源码的搜索中，首次最终回答引用了未提供的工具，明确要求根据已返回的片段作答后，复测给出了正确值。nbfast 的超长字段测试由模型选择首段，随后程序沿返回的游标读完 120,028 字节，8 段拼接后的 SHA-256 与原文一致。模型和本地验收均使用合成资料。

在同一个 Windows 深层测试目录上，修复前 Git 无法读取长度 276 字符的检查点对象路径。修复后，用真实模型修改过的合成文件重新建立检查点，差异预览、恢复与撤销均按字节核对通过。检查点沿用私有对象库，Git 长路径设置只作用于插件启动的进程。

### 下载与校验

Windows x64 提供 EXE，macOS arm64 Preview 提供 DMG 和 ZIP，Linux x64 Preview 提供 DEB。Windows 安装包未签名，macOS 预览包未签名及公证。下载后可核对 [6.0.0 发布页](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.0.0)中的 [SHA-256 校验文件](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v6.0.0/SHA256SUMS.txt)。

三端原生测试、启动冒烟和安装包核验通过。Windows 覆盖安装验证了 5.3.5、5.5.0 和 5.6.0。发布使用同一批经验证的产物。[原生验收记录](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46942726496)

官网提供国内 CDN 下载。镜像的 13 个公开文件均与 GitHub 对应文件的 SHA-256 一致。五个中国大陆节点完成了 Windows 安装包的分段请求检查。[官方下载](https://1521003.xyz/#download) · [大陆节点记录](https://api.globalping.io/v1/measurements/2S8AGU0rcyZAyNFQW00021c4c)

### 说明

桌面版使用官方 DSH 0.2.3-alpha.2 SDK。视觉预览按需提供，有界缩略图需要已启用的原生截图工具与支持图像的模型。macOS 和 Linux 的验收由各自原生 Runner 执行。[5.7.0 隐私与工作台说明](./release-notes-5.7.0.md)

## English

### Highlights

- Give ningbaiuse a complete browser task in chat. Specify the group, fields, and expected result. The agent can navigate between pages, fill a form, select an option, and save. It reads the page after each action and checks the visible result.
- Identify Windows controls by group when several buttons share a label. The host blocks clicks on missing, ambiguous, or stale targets. Ask an image-capable model for a visual preview of the current browser viewport or window when its layout matters.
- Search with nbfast, then follow a specific result for context. A field larger than 64 KiB can be read to the end with a `fast_result` field cursor. The same snapshot also supports row-based pagination. [nbfast guide](../../packages/nbfast/README.md)

### Features in 6.0.0

The 68 entries cover features and fixes in this release, including capabilities already available in 5.6.0.

#### Chat & Multi-Agent Workbench

- **Choose a local agent per conversation** Choose an installed, signed-in Gemini, Codex or OpenCode agent from the model menu. Open /acp to work with agents side by side.
- **Local Codex sign-in & Antigravity CLI (Gemini)** Reuse an available local Codex sign-in and auto-detect local agy environments for Gemini models, with an expandable panel in the same workbench.
- **Multi-Model Relay (bai) quick onboarding** Preview Claude, GPT, Gemini and DeepSeek families before sign-in, authorize and return to choose a default model, with fast fallback on rate limits or timeouts.
- **Switch Value Mode and inspect usage & cache** Switch Value Mode in a blank chat so the next turn follows the preset. Inspect spend, tokens, and cache read/write breakdowns in usage surfaces.
- **Steer a running task or queue the next one** Send immediately when idle. While an agent works, add guidance to its next step or queue a separate turn, and inspect the queue anytime.
- **Ask alongside a running task (/side & /btw)** Use the composer aside menu or /side and /btw for quick side questions using visible chat context without interrupting the main task.
- **Ask about selected text** Select text in any message and choose Ask about this to refine your follow-up beside the desktop composer or in the mobile sheet.
- **Pro / Office modes & office app connectors** Switch between Pro and Office modes in the sidebar; connect Feishu and seven other office apps in Office mode while keeping the composer focused.
- **Refined native workbench & sidebar architecture** Native segmented mode switcher, an unclipped collapsible tool drawer with accurate counts, a three-tier footer pairing Extension Dock and Private Apps, and native composer starters.

#### Tasks & Connected Devices

- **Cross-session Task Activity & Approval Inbox** Track running, awaiting-approval, blocked and completed tasks plus workspace Git diffs in one modal, and jump straight back to any session.
- **Review full approvals on paired devices** Inspect full tool arguments on your phone before deciding. Devices share one authoritative host decision and reconcile after drops.
- **Continue desktop tasks on mobile /m** Scan to pair and check tasks, steer, queue or ask side questions from the /m mobile workspace with automatic reconnect sync.
- **Feishu, DingTalk, WeCom & Webhook alerts** Configure team messaging channels or webhooks for task notifications, status queries and supported full-argument approvals.
- **Task Board & scheduled automations** Track parallel tasks on the built-in Task Board and manage recurring scheduled automations directly from the workbench.
- **Unified hosts & paired device directory** Inspect local capabilities or bookmark remote HTTPS hosts beside the session title, cleanly separated from dedicated SSH connections.
- **Whale companion quick pickup** Open tasks and approvals, search project knowledge or send a side question from the desktop companion with optional daytime reminders.

#### Knowledge, Artifacts & Recovery

- **Ctrl+K global search across chats & docs** Press Ctrl+K (Cmd+K on macOS) to search chat history, project docs and memories in Chinese, English or code symbols and jump straight to the source.
- **User-controlled project knowledge sources** Select workspace files to index into project knowledge with workspace and permission scoping, plus full review and removal controls.
- **Drop-in Office / PDF reading & web extraction** Drop Word, Excel, PowerPoint or PDF files to read sections, sheets or pages; transcribe up to four scanned PDF pages in Office mode after approval, or approve public web reads.
- **Workspace checkpoints & safe restore** Every edited turn captures an isolated checkpoint without polluting Git history; preview side-by-side diffs, restore a file or whole turn, and undo restores.
- **Redacted preview & multi-format chat export** Export one answer, a range or a full chat as Markdown, HTML, JSON or a standalone timeline HTML bundle after previewing automatic redaction.
- **Read-only conversation timeline replay** Step through visible answers, tool outcomes and checkpoint summaries on a timeline, opening checkpoint previews separately before restoring files.
- **Interactive artifacts, visualizations & Word export** Preview HTML, SVG, mindmaps, ECharts and Excalidraw with revision history; export offline Mermaid diagrams as SVG/PNG or generate editable Word files.
- **Private mini-apps with .dshapp import/export** Build local checklists, ledgers, kanban boards, timers and FSRS flashcards in chat, pin them to the sidebar quick bar, and import/export .dshapp bundles.
- **Isolated MCP Apps inside chat cards** Interact with configured MCP Apps inside isolated chat cards with surface-aware native rendering and clean fallbacks.

#### Code & Data with nbfast

- **Find candidates, then follow one match** Use fast_find for candidate files, then fast_follow for the selected match, line numbers and context. A unique match can return its snippet immediately.
- **Explore a repository or syntax tree on demand** Use fast_discover to enable tools for a task. Start with paths and declarations in the repository map or outline, then inspect syntax matches and preview a rewrite.
- **Read several file ranges at once** Batch reads return line ranges, continuation positions and file revisions. Multiple ranges from the same file share one read in that batch.
- **Apply revision-checked edits** Preview a diff, literal replacement or syntax rewrite before applying it. A changed revision stops the write and requires a fresh read.
- **Read an oversized field to the end** Use fast_result to page by row or follow a field cursor through a value larger than 64 KiB. Select the rows and columns you need from CSV or TSV.
- **Compact terminal output and keep diagnostics** Collapse repeated test, build and Git output. Follow cached references to inspect the original, and review estimated savings and cache statistics.

#### Browser & Desktop Control (ningbaiuse)

- **Complete a web form and verify the result** Ask the agent to navigate, fill a named group, select an option and save. It observes the page again after acting and checks the visible result.
- **Stop when a target cannot be identified** Control matching uses visible names, roles and groups. The host validates the target before acting when a match is missing, ambiguous or stale.
- **Work inside the intended Windows window** Enable Windows control when needed and check driver status. Target fields and buttons by name and group inside a specific window, then read their state back.
- **Request a visual preview on demand** When layout matters, ask an image-capable model to inspect a bounded thumbnail of the current page or window with the capture tool enabled.

#### Privacy Shield & Process Isolation

- **Review outbound connections from the privacy badge** Open the privacy badge to review observed outbound domains, blocks and redactions, run a self-check or open Privacy & Security settings.
- **Fine-grained telemetry controls** Configure product telemetry, session log uploads, plugin inventory, community statistics and anonymous identifier policy independently.
- **Review possible secrets before sending** Edit a flagged draft, replace suspected secrets with placeholders or confirm sending; side questions also inspect quoted context.
- **One-time approval for protected files** Deny a tool reading SSH keys, credentials or .env files, or grant single-request access bound to that exact read.
- **Subprocess env firewall & domain allowlist** Review stripped environment variable names and add exceptions, mask credentials in diagnostics, and enable proxy domain allowlists for Shell/MCP subprocesses.
- **Strict offline exceptions & path folding** Configure blocked domains, strict offline exceptions and optional home-directory folding in remote model prompts.

#### Connections, Capture, Skins & Desktop

- **Enhanced region screenshot (crosshair, live size, full-screen & hide-window)** Start from the composer or Ctrl+Alt+Shift+4 with alignment crosshairs, live pixel dimensions, one-click full-screen capture, and Hide DSH capture to grab windows behind the app.
- **Import OpenSSH aliases, defaults & jump hosts** SSH settings read multiple Host aliases, wildcard defaults and exclusions, verifying jump hosts and destinations individually.
- **SSH keyboard-interactive auth & key discovery** Fall back to PAM keyboard-interactive authentication and parse quoted IdentityFile paths, Windows home paths and default keys cleanly.
- **SSH host-key verification & OS credential storage** Verify hashed known_hosts entries and SHA-256 fingerprints on connect, blocking changed keys, with OS-protected storage for SSH and IM credentials.
- **Extension Dock, plugin attribution & Workshop** Browse built-in components, inspect plugin maintainers, discover Creative Workshop extensions and import scene presets from one dock.
- **15 built-in skins, particle themes & terminal** Choose from 15 built-in skins and optional particle effects, open the built-in terminal with Ctrl+Alt+T, and migrate your data directory safely.
- **First-party plugins enabled by default** First-party functional plugins load out of the box and persist your toggle preferences across restarts while preserving permission prompts.
- **Mouse side-button navigation & tray behavior** Navigate workbench history with mouse Back/Forward; minimize stays on taskbar while close rests cleanly in the tray.
- **Accelerated update routes with GitHub fallback** Windows uses the built-in regional update route with automatic GitHub fallback, plus retry recovery for model catalog timeouts.
- **Crash-safe config recovery & upgrade migration** Settings writes verify files and keep recoverable backups after power loss or interruption, while upgrades migrate legacy names smoothly.
- **Faster startup & lower resident memory** Reuses runtime checks, lazy-loads SSH/MCP transports, streams large frontend assets and uses a lighter Windows background job host.

#### Local Deliverables, Automation & Recovery

- **Consent to tools in the conversation** Authorize a capability in the current chat before using the matching file, office, or local tools.
- **Anonymous model council** Use /council for quick synthesis, anonymous peer review, or a debate. Open the decision card to inspect agreements and disagreements.
- **Local PDF processing** Merge, split, remove or rotate pages, add numbers or watermarks, compress, encrypt, unlock with a known password, or convert images. Originals are retained.
- **Local image processing** Convert, resize, crop, or watermark images in batches and save copies with EXIF and GPS data removed.
- **Create editable Excel workbooks** Create XLSX workbooks with formulas and data validation. Reading sheets preserves formula whitespace, identifiers, and dropdown labels.
- **Preview and undo file organization** Review the plan before moving files. The chat card offers undo and checks manually restored files or occupied paths individually.
- **Import chats from other assistants** Import supported Claude and Codex histories. Repeated imports reuse the existing session, which can be continued after restarting.
- **Schedule personal routines in chat** Create reminders and personal schedules without a project. Notifications reflect the actual cancelled or failed outcome.
- **Watch a folder for completed files** A folder rule waits for writes to settle before organizing files and records the completed operations.
- **Track changes to public web pages** Periodically check the text of a selected public web page and retain a history of changes.
- **Save and reuse desktop workflows** Successful workflows can be stored as local .dshplay files. Replays reuse saved locators and still ask for approval for sensitive actions.
- **Sync MCP configuration across CLIs** Preview and sync supported, non-sensitive MCP settings across Claude Code, Codex, and OpenCode with rollback.
- **Encrypted backup and sync** Back up selected memory, workflows, and private apps to encrypted storage on your own WebDAV or S3 endpoint.
- **Create portable preset packs** Export supported settings, plugin manifests, and skills. Exports replace the destination atomically, and imports recheck conflicting skills for edits.
- **Local delivery utilities** Create EPUBs, ICS calendars, QR codes, ZIP archives, and SKILL.md drafts.
- **Preserve user changes during recovery** Data relocation and plugin recovery keep recoverable data on failure. Concurrent changes to skills, files, or settings are preserved or reported as conflicts.

### Verification

On the same eight questions in real Chromium and Windows controls, Qwen2.5-0.5B produced six correct answers before the change and eight after it. Seven tasks reached the expected UI outcome before the change and eight afterward. The small model still guessed on additional missing or ambiguous controls. The host blocked those clicks. In a separate run, OpenCode Go's DeepSeek V4.1 Flash followed one instruction to navigate, edit the intended group, and verify the save receipt. [Benchmark method](../../scripts/bench-ningbaiuse/README.md)

In this Windows run, OpenCode Go's `deepseek-v4.1-flash` completed five Chromium cases and three native control cases. A separate form workflow saved only the intended group. The model read a random four-digit code from a real browser screenshot and retrieved a marker from a named Excel sheet. In a two-file code search the first final answer referred to an unavailable tool. A rerun explicitly asking for the value in the returned snippet gave the correct value. For a large nbfast field, the model chose the first chunk and a local reader followed the returned cursors. The eight chunks totalled 120,028 bytes and reproduced the source SHA-256. All fixtures used synthetic content.

In the same nested Windows test directory, Git previously failed to read a 276-character checkpoint object path. After the fix, checkpoints captured the synthetic file edited by the live model. Diff preview preserved its bytes, restore recovered the original and undo recovered the model edit. The plugin sets long-path handling for its own Git processes and keeps checkpoints in the existing private object store.

### Download and verification

Windows x64 ships an EXE, macOS arm64 Preview ships DMG and ZIP files, and Linux x64 Preview ships a DEB. The Windows installer is unsigned. The macOS Preview is unsigned and unnotarized. Verify downloads using the [SHA-256 checksums](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v6.0.0/SHA256SUMS.txt) from the [6.0.0 release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.0.0).

Native tests, startup smoke checks and installer verification passed on all three platforms. Windows installer upgrades passed from 5.3.5, 5.5.0 and 5.6.0. The release uses those verified artifacts. [Native verification run](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46942726496)

The website provides a regional download mirror. All 13 public mirror files match the SHA-256 of their GitHub counterparts. Five mainland China probes completed Windows installer range requests. [Official downloads](https://1521003.xyz/#download) · [Mainland probe results](https://api.globalping.io/v1/measurements/2S8AGU0rcyZAyNFQW00021c4c)

### Notice

Desktop uses the official DSH 0.2.3-alpha.2 SDK. On-demand visual previews require a native capture tool and an image-capable model and are limited in size. Native runners provide macOS and Linux acceptance results. [5.7.0 privacy and workbench notes](./release-notes-5.7.0.md)
