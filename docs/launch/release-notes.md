# DeepSeek Harness Desktop 6.0.0

## 中文

### 本次亮点

- 在对话里给 ningbaiuse 一个完整的网页任务。指定目标分组、字段和期望结果后，Agent 可翻页、填写、选择并保存。每次操作后重新观察页面，最后根据实际显示的结果确认。
- 在 Windows 窗口里可按分组区分同名按钮。目标缺失、控件有歧义或模型猜测旧编号时，Host 会在点击前拦下操作。需要观察布局时，可向支持图像输入的模型请求当前网页或窗口的视觉预览。
- nbfast 先列出匹配项，再按需展开上下文。超过 64 KiB 的单个字段可用 `fast_result` 的字段游标继续读到结尾，同一份结果也可以按行分页。参见 [nbfast 使用说明](../../packages/nbfast/README.zh.md)。

### 从 5.5.0 到 6.0.0 的全部更新

以下 47 项按用户能做的事归类。对照范围从 `desktop-v5.5.0` 到本地 6.0.0 测试版，含尚未发布的桌面改动。同一功能的多次修复合并说明。

#### 对话与工作台

- **在会话里切换本机助手** 在模型菜单选择已安装并登录的 Gemini、Codex 或 OpenCode。用 /acp 在侧栏并排打开助手。
- **识别本机 Codex 登录与 Gemini 面板** 在设置中检查可复用的本机 Codex 登录；Gemini 的独立面板可在同一工作台中展开。
- **切换性价比模式，查看实际用量** 在空白会话切换性价比模式后，下一条请求采用当前预设。悬停用量行可查看 Token 和可用的缓存命中、写入明细。
- **工作中插话或排队** 空闲时直接发送。运行中可把要求加入后续步骤，也可排到下一轮。需要优先换任务时，先停止并检查队列。
- **主任务旁边提问** 用 /side 单独追问几轮，或用 /btw 就当前进度快问一次。旁问使用支持的 HTTP 模型，只读可见对话。
- **选中文字直接追问** 选中消息里的文字，点「问这段」。可在桌面输入框旁或手机底部面板补充问题、移除引用，并随时回到主对话。
- **输入栏跟随工作模式** 办公与专业模式按需显示操作。可从原生工具栏进入办公应用、切换 Git 分支，或从命令菜单打开 ACP 工作台。

#### 任务与跨设备协作

- **跨会话查看任务进度** 打开「任务动态」查看运行、等待审批、等待回答、完成、失败及中断的任务，点一条即可返回原会话。
- **在配对设备上核对审批** 在手机查看完整工具参数再决定。多台设备使用同一个主机结果，回执丢失后会重新核对待办状态。
- **手机接着桌面的任务走** 在配对后的 /m 工作区查看任务、插话、排队或旁问。重连时重新核对会话进度与待处理请求。
- **让任务提醒抵达常用聊天工具** 可配置飞书、钉钉、企业微信及 Webhook。已授权接收方可查询任务，能核对完整参数的审批可在受支持通道内处理。
- **区分本机、远程主机与配对设备** 从会话标题旁打开主机列表，查看本机能力或登记远程 HTTPS 地址。远程执行仍需受信任的 DSH 传输，SSH 连接单独管理。
- **从鲸鱼桌宠接手待办** 从桌宠打开任务与审批、搜索项目资料或向指定会话旁问。主动提醒可按日间频率开启。

#### 资料、回放与文件恢复

- **从历史对话搜到项目资料** 按 Ctrl+K（macOS 用 Cmd+K）搜索历史对话、项目文档和可访问的记忆。支持中英文和代码名称，可跳回来源。
- **自己决定哪些资料进入知识库** 从文件列表选取要加入项目知识库的文件。检索按工作区与权限限定范围，可审查和移除已收录内容。
- **拖入办公文档或读取公开网页** 拖入 Word、Excel、PPT 或 PDF，可只传路径，也可按章节、工作表或页码提取内容。扫描 PDF 可在办公模式下指定最多四页，逐次确认后由已配置的视觉服务转写。也可授权读取公开网页。
- **预览并恢复 Agent 的文件修改** 在有改动的轮次下打开差异，按文件或整轮恢复。独立检查点保留项目 Git 历史，恢复前可预览，恢复后仍可撤销。
- **预览脱敏内容后再分享** 从回答菜单选择单条、一段或整场对话，在本地预览并导出 Markdown、HTML、JSON 或含时间轴数据的独立 HTML 包。导出会筛除隐藏内容并处理已识别的敏感字段。
- **沿时间轴回看执行过程** 只读时间轴展示可见回答、工具状态和可用的检查点摘要。如需恢复文件，进入检查点预览并另行确认。
- **在对话里迭代产物、导出图表** 预览 HTML 或 SVG，按版本查看产物更新。Mermaid 可离线渲染并导出 SVG 或 PNG。对话也可生成可编辑的 Word 文档，重开会话后仍能下载。
- **在对话卡片里操作工具** 已配置的 MCP Apps 可在隔离卡片中交互。插件可按设备和界面区域声明原生显示能力，复杂界面沿用受支持的回退视图。

#### nbfast 代码与数据工具

- **先找候选，再追到具体代码** 用 fast_find 找到候选文件，再用 fast_follow 取指定命中、行号和上下文。单个明确命中可直接给出片段。
- **按需查看仓库地图与语法树** fast_discover 可按任务启用工具。仓库地图与代码大纲先列路径和声明，需要时再展开语法匹配、预览改写。
- **一次读多个文件范围** 批读按范围返回行号、续读位置和文件版本。同一批里同一文件的多个范围共用一次文件读取。
- **带版本校验的精准编辑** 预览差异、字面替换或 AST 改写，再提交编辑。文件版本已变化时停止写入，提示重新读取。
- **分段读完整个超长字段** fast_result 保留按行分页，也可按字段游标读完超过 64 KiB 的单个值。CSV、TSV 可先选行列再逐页读取。
- **精简终端输出，保留失败细节** 长测试、构建与 Git 输出可折叠重复内容。结果缓存内可按引用查看原文，用量面板显示节省估算和缓存统计。

#### ningbaiuse 网页与电脑操控

- **按分组填写网页并核对保存结果** 可要求 Agent 翻页、填写指定分组、选择选项并保存。它在操作后重新观察页面，以实际显示的结果核对任务。
- **找不到控件时停止点击** 控件定位结合可见名称、角色与所属分组。目标缺失、不唯一或编号过期时，Host 会在操作前校验。
- **在指定 Windows 窗口内操作** 按需启用 Windows 桌面操控并检查驱动。可在目标窗口内按名称与分组填写字段、点击按钮，再读取控件状态确认效果。
- **按需查看网页或窗口缩略图** 需要判断布局时，可让支持图像输入的模型查看当前网页或窗口的有界缩略图。需启用相应原生截图工具。

#### 隐私与环境隔离

- **在拓展坞查看出站记录** 隐私胶囊可查看观察到的出站域名、拦截与清洗记录，运行自检或打开完整设置。
- **分别控制遥测与匿名统计** 在「隐私与安全」单独设置产品遥测、会话日志、插件清单、社区匿名统计和匿名标识策略。
- **发送前处理疑似密钥** 草稿命中规则时可编辑、替换为占位符或确认发送。旁问也检查引用与上下文，必要时可仅发送当前问题。
- **对受保护文件单次放行** 工具读取 SSH 私钥或环境配置等敏感路径时可拒绝或单次允许，审批与具体读取请求关联。
- **限制子进程继承的信息与联网范围** 可查看被移除的环境变量名并设置例外，桌面诊断日志会遮盖识别出的凭据。遵循代理设置的 Shell 与 MCP 子进程可使用域名白名单。
- **设置离线例外与外发域名** 可设置禁止访问的域名及严格离线模式的例外项，并可在远程模型上下文中缩短用户主目录路径。

#### 连接、内置能力与桌面体验

- **导入 OpenSSH 别名与默认值** SSH 主机设置支持多个 Host 别名、通配默认值和排除项。连接跳板与目标主机时分别核对身份。
- **连接使用键盘交互认证的 SSH 主机** 密码主机可按需使用 PAM 键盘交互认证。配置导入支持带引号的 IdentityFile、Windows 用户目录及同目录的默认私钥。
- **连接与重连时核对 SSH 主机密钥** 可匹配 known_hosts 中的哈希主机记录，首次连接可核对 SHA-256 指纹。密钥变化或撤销会阻止连接。桌面使用操作系统保护所选数据目录中的 SSH 和 IM 凭据。
- **连接聚合中转** 从模型列表的「连接聚合中转」或拓展坞找到入口。完成浏览器授权后回到原窗口，查看实际模型列表并选择新会话默认模型。
- **从一个目录找到内置能力** ningbainbdsh 在拓展坞集中展示组件，可直接打开任务看板、SSH 或相应设置。新旧包名都能用于查找。
- **内置插件默认启用并记住选择** 自研功能插件默认随桌面加载。在原生设置中关闭支持切换的组件后，重启仍沿用你的选择。涉及设备、通道或受保护操作的功能仍需相应授权。
- **鼠标侧键安全前进和后退** 鼠标侧键在工作台历史内移动，走到边界时留在当前窗口。帮助菜单可随时重开本版本的更新说明。
- **加速检查与下载更新** Windows 默认使用内置加速线路，遇到线路故障可回退到 GitHub。模型目录读取超时后，也可重新发起读取。
- **意外退出后恢复本地配置** 配置保存和恢复会核对现有文件。断电或写入中断后可沿用可恢复的备份，升级时迁移旧包名与已有设置。
- **缩短启动等待并降低常驻开销** 启动时复用环境预检，SSH 与 MCP 传输按需加载。大前端资源改为流式读取，Windows 后台任务使用轻量控制台宿主。

### 验证

在相同的八道题和真实 Chromium、Windows 窗口上，Qwen2.5-0.5B 的原始回答从 6/8 提高到 8/8，达到预期界面结果的题目从 7/8 提高到 8/8。另测的缺失或歧义题上，小模型仍有猜编号的情况，Host 拦下了这些点击。OpenCode Go 的 DeepSeek V4.1 Flash 在一条完整指令下翻页、修改指定分组并核对了保存回执。[测评方法](../../scripts/bench-ningbaiuse/README.md)

在本次 Windows 测试中，OpenCode Go 的 `deepseek-v4.1-flash` 完成了 5 道 Chromium 与 3 道原生控件题。另一次连续表单任务只保存指定分组。模型从真实网页截图读对随机四位数，也从指定 Excel 工作表读回标记。在两份近似源码的搜索中，首次最终回答引用了未提供的工具，明确要求根据已返回的片段作答后，复测给出了正确值。nbfast 的超长字段测试由模型选择首段，随后程序沿返回的游标读完 120,028 字节，8 段拼接后的 SHA-256 与原文一致。模型和本地验收均使用合成资料。

在同一个 Windows 深层测试目录上，修复前 Git 无法读取长度 276 字符的检查点对象路径。修复后，用真实模型修改过的合成文件重新建立检查点，差异预览、恢复与撤销均按字节核对通过。检查点沿用私有对象库，Git 长路径设置只作用于插件启动的进程。

### 下载与校验

本轮面向本机 Windows x64 测试目录。程序文件可原地更新，原有 `test-data` 保存已有会话与设置。公开安装包以项目实际发布记录为准。

### 说明

桌面版使用官方 DSH 0.2.3-alpha.2 SDK。视觉预览按需提供，有界缩略图需要已启用的原生截图工具与支持图像的模型。macOS 和 Linux 的验收由各自原生 Runner 执行。[5.7.0 隐私与工作台说明](./release-notes-5.7.0.md)

## English

### Highlights

- Give ningbaiuse a complete browser task in chat. Specify the group, fields, and expected result. The agent can navigate between pages, fill a form, select an option, and save. It reads the page after each action and checks the visible result.
- Identify Windows controls by group when several buttons share a label. The host blocks clicks on missing, ambiguous, or stale targets. Ask an image-capable model for a visual preview of the current browser viewport or window when its layout matters.
- Search with nbfast, then follow a specific result for context. A field larger than 64 KiB can be read to the end with a `fast_result` field cursor. The same snapshot also supports row-based pagination. [nbfast guide](../../packages/nbfast/README.md)

### All changes from 5.5.0 to 6.0.0

These 47 entries cover user-facing changes from `desktop-v5.5.0` through the local 6.0.0 test build, including local desktop changes awaiting release. Related fixes are grouped by workflow.

#### Chat and workbench

- **Choose a local agent per conversation** Choose an installed, signed-in Gemini, Codex or OpenCode agent from the model menu. Open /acp to work with agents side by side.
- **Use local Codex sign-in and the Gemini panel** Check settings for an available local Codex sign-in. Expand the Gemini panel in the same workbench.
- **Switch Value Mode and inspect usage** Switch Value Mode in an empty conversation and the next request follows the active preset. Hover over usage to see tokens and available cache read and write counts.
- **Steer a running task or queue the next one** Send immediately when idle. While an agent works, add guidance to its next step or queue a separate turn. To change priority, stop the task and review its queue.
- **Ask alongside a running task** Use /side for a short separate conversation or /btw for a one-off question about current progress. Both use a supported HTTP model and read only visible chat context.
- **Ask about selected text** Select text in a message and choose Ask about this. Edit the question or remove the quotation beside the desktop composer or in the mobile sheet.
- **Use the composer in office or professional mode** The composer adapts to office and professional modes. Open office apps and switch Git branches from the toolbar, or open the ACP workbench from the command menu.

#### Tasks and connected devices

- **Track tasks across conversations** Open Task activity to find running, blocked, completed, failed or interrupted work. Select a row to return to its conversation.
- **Review approvals on a paired device** Review the full tool arguments on your phone before deciding. Devices share the host decision and check its status again after a lost receipt.
- **Continue a desktop task on your phone** Use the paired /m workspace to check tasks, steer, queue or ask a side question. Reconnecting reconciles session progress and pending requests.
- **Receive task updates in your messaging app** Configure Feishu, DingTalk, WeCom or a webhook. Authorized recipients can query tasks. Supported channels can present approvals whose arguments can be fully reviewed.
- **Identify hosts and paired devices** Open the host list beside the session title to inspect local capabilities or register a remote HTTPS bookmark. Remote execution requires a trusted DSH transport. SSH has its own connections.
- **Pick up work from the whale companion** Open tasks and approvals, search project knowledge or ask a side question from the companion. Enable daytime reminders at your preferred interval.

#### Knowledge, replay and recovery

- **Search conversations and project knowledge** Press Ctrl+K (Cmd+K on macOS) to search chat history, project documents and accessible memories. Search Chinese, English or a code identifier and open its source.
- **Choose project knowledge sources** Choose files in the workspace to include in project knowledge. Search respects workspace scope and permissions, and indexed content can be reviewed and removed.
- **Read office files and public pages** Drop a Word, Excel, PowerPoint or PDF file. Share its path or read a section, sheet or page range where available. In Office mode, select up to four scanned PDF pages to transcribe with your configured vision service after approval. You can also approve reading public pages.
- **Review and restore agent edits** Open the diff beneath a changed turn and restore individual files or the whole turn. Checkpoints have their own history. Preview a restore and undo it afterward.
- **Preview a redacted conversation before sharing** Select an answer, a range or a full conversation. Preview and export locally as Markdown, HTML, JSON or a standalone HTML package with timeline data. Export filters hidden content and redacts recognized sensitive fields.
- **Replay a conversation timeline** Follow visible responses, tool outcomes and available checkpoint summaries on a read-only timeline. Open the checkpoint preview and confirm separately to restore files.
- **Revise artifacts and export diagrams in chat** Preview HTML or SVG and inspect artifact revisions. Render Mermaid diagrams offline and export them as SVG or PNG. Generate an editable Word document and download it again after reopening the conversation.
- **Interact with tools inside chat cards** Configured MCP Apps run inside isolated chat cards. Plugins can declare native coverage by device and surface, with supported fallback views for more complex interactions.

#### Code and data with nbfast

- **Find candidates, then follow one match** Use fast_find for candidate files, then fast_follow for the selected match, line numbers and context. A unique match can return its snippet immediately.
- **Explore a repository or syntax tree on demand** Use fast_discover to enable tools for a task. Start with paths and declarations in the repository map or outline, then inspect syntax matches and preview a rewrite.
- **Read several file ranges at once** Batch reads return line ranges, continuation positions and file revisions. Multiple ranges from the same file share one read in that batch.
- **Apply revision-checked edits** Preview a diff, literal replacement or syntax rewrite before applying it. A changed revision stops the write and requires a fresh read.
- **Read an oversized field to the end** Use fast_result to page by row or follow a field cursor through a value larger than 64 KiB. Select the rows and columns you need from CSV or TSV.
- **Compact terminal output and keep diagnostics** Collapse repeated test, build and Git output. Follow cached references to inspect the original, and review estimated savings and cache statistics in the relevant panels.

#### Browser and desktop control with ningbaiuse

- **Complete a web form and verify the result** Ask the agent to navigate, fill a named group, select an option and save. It observes the page again after acting and checks the visible result.
- **Stop when a target cannot be identified** Control matching uses visible names, roles and groups. The host validates the target before acting when a match is missing, ambiguous or stale.
- **Work inside the intended Windows window** Enable Windows control when needed and check the driver status. Target fields and buttons by name and group inside a specific window, then read their state back.
- **Request a visual preview on demand** When layout matters, ask an image-capable model to inspect a bounded thumbnail of the current page or window. The corresponding native capture tool must be enabled.

#### Privacy and process isolation

- **Review outbound connections from the dock** Open the privacy badge to review observed outbound domains, blocks and redactions, run a self-check or open settings.
- **Choose which telemetry to allow** Review product telemetry, session log and plugin inventory controls, community statistics and anonymous identifier options in Privacy & Security.
- **Review possible secrets before sending** Edit a flagged draft, replace suspected secrets with placeholders or confirm sending. Side questions also check quoted context and can be retried with just the current question.
- **Grant one-time access to a protected file** Deny a tool access to a sensitive path, such as an SSH key or environment file, or grant access for that request.
- **Limit subprocess credentials and network access** Review removed environment variable names and add exceptions. Desktop diagnostics mask recognized credentials. Shell and MCP processes that honor proxy settings can use a domain allowlist.
- **Set offline exceptions and blocked domains** Configure blocked domains and exceptions for strict offline mode. Optionally shorten home directory paths in remote model context.

#### Connections, built-ins and desktop improvements

- **Import OpenSSH aliases and defaults** SSH settings read multiple Host aliases, wildcard defaults and exclusions. The connection verifies jump hosts and destinations individually.
- **Connect to SSH hosts using keyboard-interactive authentication** Password hosts can fall back to PAM keyboard-interactive authentication. Config imports handle quoted IdentityFile paths, Windows home paths and default keys in the config directory.
- **Check SSH host keys on connection and reconnect** Match hashed entries in known_hosts and review the SHA-256 fingerprint on first connection. Changed or revoked host keys block the connection. Desktop uses operating system protection for SSH and IM credentials in the selected data directory.
- **Connect an aggregator relay** Open Connect an aggregator relay in the model list or find it in the dock. Return from browser authorization to the original window, review the available models and choose a default for new chats.
- **Find built-in capabilities in one directory** Browse components in the ningbainbdsh dock directory and open the task board, SSH or the relevant settings. Both current and legacy package names are searchable.
- **Start with first-party features enabled** First-party functional plugins load by default. Supported toggles retain your choice after restart. Device access, messaging channels and protected operations still require their respective permissions.
- **Navigate with mouse Back and Forward** Mouse side buttons move through workbench history and keep the window open at either end. Reopen the version guide from Help at any time.
- **Use the regional update route** Windows uses the built-in accelerated update route with GitHub fallback. A model catalog request can also be retried after a timeout.
- **Recover local settings after an interrupted startup** Settings recovery checks the current files and uses recoverable backups after an interrupted write or power loss. Upgrades migrate legacy package names and existing settings.
- **Reduce startup work and resident memory** Startup reuses runtime checks and loads SSH and MCP transports on demand. Large frontend assets stream in chunks, and Windows background jobs use a smaller console host.

### Verification

On the same eight questions in real Chromium and Windows controls, Qwen2.5-0.5B produced six correct answers before the change and eight after it. Seven tasks reached the expected UI outcome before the change and eight afterward. The small model still guessed on additional missing or ambiguous controls. The host blocked those clicks. In a separate run, OpenCode Go's DeepSeek V4.1 Flash followed one instruction to navigate, edit the intended group, and verify the save receipt. [Benchmark method](../../scripts/bench-ningbaiuse/README.md)

In this Windows run, OpenCode Go's `deepseek-v4.1-flash` completed five Chromium cases and three native control cases. A separate form workflow saved only the intended group. The model read a random four-digit code from a real browser screenshot and retrieved a marker from a named Excel sheet. In a two-file code search the first final answer referred to an unavailable tool. A rerun explicitly asking for the value in the returned snippet gave the correct value. For a large nbfast field, the model chose the first chunk and a local reader followed the returned cursors. The eight chunks totalled 120,028 bytes and reproduced the source SHA-256. All fixtures used synthetic content.

In the same nested Windows test directory, Git previously failed to read a 276-character checkpoint object path. After the fix, checkpoints captured the synthetic file edited by the live model. Diff preview preserved its bytes, restore recovered the original and undo recovered the model edit. The plugin sets long-path handling for its own Git processes and keeps checkpoints in the existing private object store.

### Download and verification

This iteration targets the local Windows x64 test directory. The application files can be updated in place while existing conversations and settings stay in `test-data`. Public downloads follow the project's published releases.

### Notice

Desktop uses the official DSH 0.2.3-alpha.2 SDK. On-demand visual previews require a native capture tool and an image-capable model and are limited in size. Native runners provide macOS and Linux acceptance results. [5.7.0 privacy and workbench notes](./release-notes-5.7.0.md)
