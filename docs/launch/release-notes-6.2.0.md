# DeepSeek Harness Desktop 6.2.0

## 中文

### 本次亮点

从已发布的 6.1.0 升级到 6.2.0。本次主要是稳定性和默认行为修复，涉及隐私、模型、插件、更新、文件传输和后台任务。旧版功能统一保留在下方索引。Desktop 继续使用已锁定的 `@deepseek-ai/dsh 0.2.3-alpha.2` 内核。

#### 6.2.0 修复与改进

- **模型设置更稳定** 只保存改过的模型设置，保留随后写入的选择，并统一桌面与手机上的模型选择规则。
- **插件安装与恢复更可靠** 预设先核对插件版本和完整性再准备安装。失败可以清理暂存后重试，诊断仍可读取已保存的恢复记录。
- **升级与组件下载更稳** 切换更新频道后只采用当前频道的结果。下载会核对安装包，取消和本地文件错误不会触发不必要的重复下载。
- **减少隐私确认打扰** 默认关闭额外会话日志上传、对话 DLP 和敏感路径读取确认。发送给所选模型的内容按正常流程处理。

### 相比 6.1.0 的修复与改进

#### 隐私与权限

- 延续 6.1.0 的默认设置，额外 Session Log 不随模型请求上传，严格离线模式默认关闭。用户主动发给所选模型的消息、附件及必要上下文仍按正常请求流程处理。
- 6.2.0 将对话内容检测 DLP 和敏感路径读取确认改为按需启用。旧版自动写入且无人修改的默认值按新默认迁移，已有显式选择继续保留。
- 环境变量名、代码里的环境变量引用和示例凭据占位符减少误报。开启保护后，已许可的后台 ACP 请求可以先遮盖敏感片段再继续。
- 主动启用提醒或可逆脱敏时，无法交互确认的 ACP 路径仍使用遮盖后的结果。可逆脱敏在本地恢复回复里的占位符。
- 隐私设置以 Runtime 实际应用和 Electron 读回为准。设置失败恢复上一份已生效策略，进程中断后只还原仍属于该次修改的字段。
- 严格离线模式按当前已注册 Provider 与实际 BaseURL 识别显式模型例外。换模型或删除 Provider 后同步更新例外。
- Agent WSL 权限由桌面与 Runtime 共用。连接器凭据和桌面凭据统一使用现有加密及原子写入路径，恢复仍需原有授权。

#### 模型、ACP 和对话

- 只写用户实际改动的模型偏好。设置窗口打开后出现的新选择可保留，设置窗口切换也使用当前 Host。
- 桌面和手机共用模型选择规则。Value Mode 的成组设置一次保存，避免只提交一部分。
- ACP 状态改用磁盘最新记录，取消过程中保持原轮次所有权。迟到答复和取消回执归属到正确请求。
- 并发发起的相同 ACP 启动检查共用一次探测。取消、超时或切换代理设置时会结束对应的旧探测。
- 桌面几个流式消息入口共用事件解码。Runtime 启动所需覆盖文件一次发布，避免读取半套更新。

#### 插件市场、预设、诊断与恢复

- 插件目录和 npm 清单读取限制实际解码大小，单条请求失败或取消时释放响应体，保留其他同代理会话的任务。
- 插件检查、批量安装和预设导入合计最多同时执行 8 条不同的 npm 清单请求。等待名额不消耗请求时限，失败批次无人等待的请求会跳过。
- npm 清单按条数、字节和期限缓存。同包同版本请求合并下载，每位调用方取得各自的清单对象。
- 目录保留 ETag 和条件刷新。错误响应及迟到响应可释放，认证错误仍按原分类显示。
- 外部插件安装与身份核对共用入口。安装时以包名和精确版本匹配 pnpm 锁文件中的完整性，兼容历史带 peer 后缀的记录。
- 启动兼容性检查和插件清单共用已读取的安装证据。刷新兼容性记录会核对当前 Profile，避免覆盖后写入的记录。
- 预设先核对精确版本、SHA-512、Bundle 声明及兼容状态，再预取和暂存。事务只保留后续需要的清单字段。
- 预设导入和 Web Profile 迁移失败时，释放仍可取消的暂存，允许重试。依赖已经开始切换时保留恢复归档。
- 插件锁文件或安装目录切换中断后可继续恢复。回滚保护用户后续改过的配置和目录，清理失败仍保留恢复资料。
- 恢复快照按已发布的一对清单和锁文件读取。快照已经写入时，解锁或监听器故障不会把成功报告成失败。
- 启动诊断不等待恢复写锁，也不刷新插件兼容锁文件。恢复状态和 Profile 独立计时，任一损坏或超时仍导出可用部分。
- 扩展坞关闭或通知发送失败时，设置保存、插件安装、预设导入和回滚仍按事务执行。预设恢复完成只显示一次。

#### 内置更新、组件下载、启动与迁移

- 切换更新渠道后旧检查结果无法覆盖当前渠道。更新器关闭时取消挂起工作，按 SDK 确认结果推进状态。
- 下载结束、镜像线路清理和状态切换按顺序结算。错误码在诊断和重试限制里使用相同规则。
- 只有适合换源恢复的网络、镜像证书或校验失败才切换镜像。用户取消、本地写盘和已确认的签名问题保留原始结果。
- 更新测速按请求独立取消。市场、更新测速和 Git 修复共用 Electron GET 的代理及取消边界。
- 浏览器组件和托管 Git 下载逐块写盘，处理短写并核对完整字节。取消会等待当前写盘结束再清理，避免留下半成品。
- 浏览器组件和托管 Git 从归档按流读取和解压，按实际读出的数据校验。发现归档被替换时放弃本次安装并保留现有组件。
- Desktop 兼容构建按整组产物核对。运行时及插件快照发布时，读者可以继续使用上一次完整可用结果。
- 启动恢复在实际发布前复核原有现场。Home 数据目录迁移中断时保留使用者后来选择的目录。
- 旧版皮肤迁移由 Desktop 统一负责，保留市场皮肤和用户设置的生效顺序。显式切换主题时保留原区块中的插件设置和 YAML 引用。
- Web 配置导入和 QQ Bot 绑定会先处理未完成的 Home 配置迁移。过期的导入快照无法覆盖较新的设置。
- 控制中心和 Agent Team 在重启失败后按本次修改回滚，保留之后保存的选择。电脑操控会恢复先前的暂停状态和失败计数。
- 桌面窗口快照按各自目的地排序，避免并发保存让不同窗口的位置记录错乱。

#### SSH、连接器和后台任务

- SSH 下载先核对传输内容再写入目标，回执只结算一次。SFTP 阶段失败时保留已有本地文件，并由当前请求关闭句柄。连接关闭与服务器返回的文件错误分别报告。
- QQ 绑定凭据和 Profile 配置按同一事务恢复。绑定失败或发布中断时按记录还原，保留其他入口后来写入的配置。
- 办公连接器的配置和凭据配套生效。配置提交前退出仍使用原凭据，提交后即使清理中断也可继续使用新凭据。
- 文件夹监视和后台规则使用同一份已提交规则。校验失败保留原规则，恢复规则目录后重新挂起监听。
- 底层文件操作统一处理同路径排序、取消和锁释放。已提交结果与操作失败分别按真实结果返回。
- 全局搜索用 SQLite 索引筛选精确匹配的标题和标签，保留原有排序及工作区、来源限制。

### 验证

Windows 定向验收通过 112 项隐私测试、217 项诊断与插件恢复回归，以及 54 项版本与发行说明测试。源码 Electron 使用本机模型夹具验证默认配置、主动输入、会话日志字段、保护设置变更和中断恢复。各平台的正式安装和发布由原生流水线分别验收。

Runtime 支持矩阵的 `verifiedAt` 沿用锁定的上游 Runtime 和 SDK 的既有证据日期。6.2.0 的 Desktop 核验以本节及对应平台的发布记录为准。 [6.1.0 的历史验收](release-notes-6.1.0.md)

### 下载与校验

Windows 可在软件内检查更新，也可运行 6.2.0 安装包覆盖升级。 [三端安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0) · [SHA-256](https://download.1521003.xyz/releases/desktop-v6.2.0/SHA256SUMS.txt)

### 说明

“会话日志上传关闭”指默认排除额外 Session Log。所选模型仍需接收用户主动发送的内容及完成任务所需的上下文。社区匿名统计由单独设置控制。选择严格离线、域名规则或强保护模式时，相关行为会按配置执行。

[6.1.0 历史发行说明](release-notes-6.1.0.md)

### 已有产品功能索引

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

## English

### Highlights

Desktop 6.2.0 focuses on reliability since the published 6.1.0 release. It revises privacy defaults, preserves model choices, and improves plugin transactions, update recovery, host downloads and background rules. Desktop retains the pinned `@deepseek-ai/dsh 0.2.3-alpha.2` Runtime.

#### 6.2.0 fixes and improvements

- **Reliable Model Settings** Save only edited model preferences, preserve later selections, and use the same model selection rules on Desktop and mobile.
- **Safer Plugin Installs and Recovery** Preset imports verify plugin versions and integrity before staging. Failed installs can be retried after cleanup, and diagnostics can still read committed recovery records.
- **Reliable Updates and Component Downloads** After a channel switch, only the current channel can supply the update. Downloads verify installer integrity and avoid unnecessary retries after cancellation or local file errors.
- **Less Intrusive Privacy Defaults** Extra session-log uploads, conversation DLP, and sensitive-path confirmations are off by default. Content sent to your selected model follows the normal request flow.

### Fixes and improvements since 6.1.0

- **Privacy and permissions** Conversation DLP and sensitive-path read prompts are now opt-in. Session-log uploads and strict offline mode continue to default to off. Explicit user preferences are retained. Enabled protection can redact unattended ACP requests and restore placeholders locally. Interrupted settings changes recover the last applied policy. Offline exceptions follow the active provider configuration.
- **Models and sessions** Desktop and mobile share model selection rules. Settings save only the fields users edited. Value Mode saves its choices together. ACP cancellation and streaming responses retain the correct turn owner. Concurrent identical startup checks share one local probe.
- **Plugins and presets** Registry concurrency, response sizes and cache usage are bounded across plugin operations. Preset candidates match exact versions and integrity before staging. Abandoned stages release their resources while published changes keep rollback archives.
- **Recovery and diagnostics** Recovery snapshots read the manifest and lockfile as one published pair. Export reads already committed records without a writer lock, preserves available evidence on partial failures, and never refreshes a compatibility lock. Dock progress and system notification delivery cannot abort a transaction.
- **Updates and downloads** Update results belong to the selected channel and the SDK operation that produced them. Only recoverable mirror failures retry. Browser components and managed Git are downloaded and extracted with bounded streams and integrity checks.
- **SSH and connectors** SSH and SFTP validate downloads before publishing them. SFTP reports channel closure separately from explicit server status errors. Office credentials take effect with their matching configuration and remain recoverable after an interrupted save. QQ Bot binding recovers pending Home configuration changes before writing.
- **Startup, migration and schedules** Startup verifies recovery ownership before publishing changes. Web imports recover pending Home migration and reject stale configuration. Legacy skin migration and explicit theme activation preserve custom patches. Folder monitoring refreshes after rules return.
- **Local search** SQLite indexes narrow exact title and tag matches while preserving ranking and source scope.
- **Settings recovery** Agent Team and Smart Control preserve newer choices after a failed restart. Computer Use also restores its prior suspension and failure count.

### Verification

Focused Windows verification passed 112 privacy tests, 217 diagnostics and plugin recovery tests, and 54 version and release-note tests. Source Electron used a local model fixture to check intentional input, session-log fields, privacy policy changes, and interrupted policy recovery. The native release workflow supplies formal installation and release evidence for each platform.

The Runtime support matrix retains the `verifiedAt` date of the existing pinned upstream Runtime and SDK evidence. This section and the platform release records track verification of Desktop 6.2.0. [6.1.0 verification history](release-notes-6.1.0.md)

### Download and verification

On Windows, use in-app updates or run the 6.2.0 installer over your current installation. [Cross-platform downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0) · [SHA-256](https://download.1521003.xyz/releases/desktop-v6.2.0/SHA256SUMS.txt)

### Notice

Disabling the additional session log still permits the request to the user's chosen model. Community telemetry is controlled separately. Strict offline mode and explicit protections apply when users enable them.

[Archived 6.1.0 release notes](release-notes-6.1.0.md)

### Existing product feature index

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

## 提交索引 / Commit index

以下 72 笔提交涵盖从 6.1.0 正式标签到本次版本整理之前的修复、架构治理和文档。上方按用户可感知的变化归类。

- `9cbd5338` Document Desktop 6.1.0 and publish versioned screenshots
- `efe324f0` Unify Desktop transaction ordering and cancellation
- `2c02f77c` Avoid privacy prompts for JavaScript environment references
- `dfef9aa8` Unify Desktop and runtime Agent WSL permission policy
- `3c1562af` Order Desktop window snapshots by destination
- `f4e77ff1` Verify Desktop compat build outputs as a cohort
- `34a8c5c1` Publish Desktop runtime and plugin snapshots atomically
- `df3f3518` Serialize office connector vault writes and refresh snapshots
- `e1e0bf73` Merge office connector settings against committed state
- `677b8211` Keep model tasks moving while masking sensitive history
- `96c467fe` Commit ACP state against the latest on-disk records
- `ad9747c8` Publish the primary Runtime overlay in one atomic step
- `422120b7` Preserve committed privacy settings when Runtime apply fails
- `864ff4e1` Share model selection rules across desktop and mobile
- `10e33abc` Save only edited model preferences and retain subsequent edits
- `3e6d16b0` Keep settings bridge handoffs on the current Host view
- `375d8edc` Keep documented credential placeholders out of privacy prompts
- `d04cc8a6` Commit Value Mode setup as one settings transaction
- `72254704` Share committed rule storage for Desktop background watches
- `dc9628d0` Share market skin state rules across startup and Runtime
- `37356697` Fence staged plugin activation against newer profile writes
- `d82ad1e0` Continue permitted background ACP prompts with redaction
- `940413b4` Preserve committed profile settings during plugin changes
- `ae59265f` Reuse installed plugin evidence for startup diagnostics
- `4bd0cce2` Bind registry plugin integrity to exact lockfile entries
- `e4f6ea93` Unify external plugin installation and identity checks
- `447b920e` Serialize Desktop profile patch updates with QQ Bot binding
- `32df300c` Preserve YAML content during managed profile patch reconciliation
- `47837090` Give Desktop sole ownership of legacy skin migration
- `67d0b31f` Preserve patch precedence during legacy skin migration
- `a6ab28aa` Preserve unchanged market skin sections during Desktop startup
- `a152b1e3` Unify privacy default migration with policy revision ownership
- `90c28be1` Keep unattended ACP results masked in both protection modes
- `07c14403` Recover interrupted publication of Desktop profile patches
- `6b185b6c` Unify Desktop safeStorage credential file writes
- `95473141` Keep QQ binding rollback within the credential transaction
- `1d1a1895` Restore QQ profile patches from publication snapshots
- `7e3bd565` Unify file transaction outcomes after lock cleanup
- `7cac6ec9` Retain plugin publication outcomes and resume cleanup
- `24c4e822` Preserve newer profile edits during staged plugin rollback
- `0499251f` Resume interrupted plugin dependency directory swaps
- `a0d812e2` Settle routed update failures after restoring the provider
- `07b2e7ab` Unify update failure codes across diagnostics and cooldown
- `0df1cd9b` Stop pending update work at terminal Desktop disposal
- `f52b24bf` Preserve update check ownership across channel switches
- `185c38cc` Share event stream decoding across Desktop client flows
- `06400ae6` Keep ACP turn ownership until cancellation settles
- `41d4be6e` Verify SSH download commits and settle transfer receipts once
- `81d887a2` Verify SFTP downloads before updating local files
- `3094daf3` Own SFTP request settlement and file handle lifetime
- `b89dddb4` Revalidate Desktop startup recovery before publishing
- `614debf0` Preserve current Home selection during interrupted relocation
- `cdf8f63d` Preserve current background rules during validation
- `57ad0da2` Refresh idle folder watches after rule restores
- `80b48da7` Confirm Electron privacy policy after Runtime applies it
- `bba26392` Recover privacy settings after an interrupted Runtime apply
- `723676d2` Use active Runtime provider addresses for offline privacy
- `ce94def3` Use settled SDK operations to drive Desktop updates
- `a564159c` Preserve local update failures without retrying mirrors
- `a62c025c` Cancel Desktop update probes at the request boundary
- `c6ad0116` Unify Desktop market and update GET cancellation
- `fb22440b` Bound Desktop catalog and registry response reads
- `b87edb36` Bound the Desktop registry manifest cache
- `5eafc4c6` Keep managed Git archive writes complete during cancellation
- `ac4b018a` Unify browser component and managed Git download handling
- `3ffab75b` Stream and verify browser component ZIP extraction
- `80ca1c7a` Stream managed Git installation from verified ZIP entries
- `f34fd379` Share npm manifest request slots across Desktop plugin operations
- `0cc33df6` Validate preset candidates early and preserve plugin staging ownership
- `8ef9a1db` Keep Desktop mutations independent of progress delivery
- `a4964c13` Capture consistent plugin recovery snapshots and preserve receipts
- `7eb1db8b` Collect startup diagnostics without blocking on recovery writers
