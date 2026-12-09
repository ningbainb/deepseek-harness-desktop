# DeepSeek Harness Desktop 7.0.0

## 中文

### 本次亮点

7.0.0 围绕「本机自主成长、Pilot 主动工作流、效率与防护引擎、原生统一界面」四条主线升级桌面体验，继续基于官方 DSH 0.2.3-alpha.2 Runtime。

- **本机成长中心与首次分层引导** 在「拓展坞 → 桌面设置 → 个人偏好」提供原生 Bento 风格成长概览与一键首次引导（智能成长 / 仅本机记录），支持按来源独立控制授权级别、查看今天 / 本周 / 近 30 天报告、失败归因分布与趋势折线图，并可固定入口到侧栏；原生设置与内嵌视图共享同一套浅色/深色主题与窄窗（499px/520px）布局。 [中文预览操作说明](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/preview-workflows.md#中文)
- **本机记忆与对话内可核对复用证据** 启用对话成长证据后，桌面核对已完成会话中的中英文明确偏好、纠正与记忆请求；单独授权空闲复盘后在接电空闲时生成待确认建议，支持来源回查与有效期管理。当本机记忆注入当前对话时，回复尾部展示可展开的「已复用」证据胶囊，按来源作用域、摘要与时间可核对，未命中时保持零打扰。 [记忆复盘](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-2.md#空闲对话记忆复盘)
- **扩展技能提炼、配对评测与版本回滚** 技能蒸馏从日历、EPUB、ZIP 扩展至文件操作、Shell 测试、表格、文档与代码审阅等通用工具任务，并附带通用反思指导；配对评测继续保留冻结留出集、请求上限授权、本机判分、试运行与一键恢复旧版。 [草案与评测](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-3.md#从任务验收建立技能草案)
- **Pilot 主动工作流** 任务看板新建窗口内置折叠式「智能工作流规则」与一键「从提示词自动识别」，并注册 `pilot_compile_workflow` 工具，可将自然语言意图编译为带定时、目录变化、网页变化或任务状态触发条件、请求预算、审批闸门与恢复策略的持久工作流；文件夹与网页变化监控器已接入实时触发派发。
- **效率与防护引擎（上下文预算、自适应推理、CacheMax、Loop Guard）** 引入 CJK 感知上下文预算与压力控制、按任务复杂度自适应推理档位（显式设置与支持 `max` 的模型原样保留，低档模型自动兼容）、多供应商提示缓存命中统计、识别重复未变文件读取 / 连续相同失败调用 / 重复委派的 Loop Guard，以及扩展后台例行任务预算与中断结算。用量与余额页新增「效率与防护统计」实时卡片，按币种同时展示 Agent 委派费用估算。 [效率进度](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-4.md) · [并行委派](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **续读长输出和表格** nbfast 折叠长测试日志中的重复通过项、保留失败细节并支持按引用逐字节回读原文；表格预览截断时可直接沿游标续读。 [原始输出与表格续读](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-4.md#nbfast-原始输出与表格续读)
- **社区工作包升级与鲸鱼桌宠提醒** 「环境预设」内置发布前变更审阅、费用明细核对、来源证据笔记、可发布内容审稿四套工作包，均已打包 `SKILL.md` 技能、`playbook.json` 操作剧本与 `mini-app.dshapp.json` 私人小应用，支持冲突预览、示例复制与原子回滚且不覆盖用户已有任务模板；技能目录页新增快捷入口。鲸鱼桌宠在存在待审批任务或待确认成长建议时主动弹出可点击/可忽略的轻提醒气泡。 [导入与使用](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/preview-workflows.md#导入社区工作包)
- **bai Evolution v1 客户端与授权恢复** 保留浏览器授权与手动 Key 接入及目录写入失败时的本地 Key 自动回滚；新增 bai Evolution v1 桌面接口客户端（能力探测、余额、费率、用量、服务状态与成长预算预留），在服务端未就绪时自动平滑降级为本机估算并清晰提示。 [bai 授权与服务范围](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-6.md#bai-授权与服务范围)

- **框选截屏快捷键** 默认使用 Alt+Shift+S。可在拓展坞录制自定义组合、选用预设、禁用或恢复默认值。注册冲突时保留上一个可用快捷键。

#### 7.0 新能力与体验优化

- **本机成长中心、记忆复用证据与技能提炼** 对话内展示可核对的记忆与技能复用来源，空闲复盘纳入用户纠偏，并将记忆与技能趋势合并至近 30 天成长报告。
- **对话缓存省流、Loop Guard 与性价比自适应推理** 按模型真实上下文窗口动态控制注入与预算，拦截重复读/失败重试/重复派发，支持按任务复杂度自适应调节推理档位并接入 bai 实时费率。
- **Pilot 主动工作流与四套社区工作包** 支持目录变动、网页更新与任务状态触发自动执行并受预算与审批约束；拓展坞预置开发者、办公、研究与创作四套开箱即用工作包。
- **原生极简界面打磨与桌宠生命周期修复** 统一拓展坞与各设置卡片原生风格，彻底修复大肥鱼与 Q 版鲸鱼桌宠重启自动关闭、切换回弹及热加载失效问题。

#### 6.2.3 修复与改进

- **桌面和插件使用同一套配置目录规则** 桌面启动、运行时和恢复流程共用配置目录规则。独立运行的本地搜索和 Windows 控制插件也遵循这套默认规则。
- **强化启动自动修复验证** 自动修复使用同一套运行时支持规则。新增场景覆盖实际的启动、修复和重试链路。
- **记忆组件与源码保持同步** 补齐记忆组件在构建产物中的既有逻辑，并增加产物契约检查，避免安装包继续使用旧实现。

#### 6.2.2 修复与改进

- **换肤中断后保护现有设置** 切换市场皮肤时意外退出，下次启动会恢复未完成的修改，并保留后来保存的设置。
- **重试换肤与配置恢复更可靠** 恢复时可识别并清理已退出进程留下的文件锁，仍在使用的锁会继续保护配置。
- **配置名称校验保持一致** 桌面启动、内核运行、配置恢复和诊断使用同一套名称校验规则，兼容现有配置。

#### 6.2.1 修复与改进

- **切换市场皮肤保留背景设置** 从市场切换皮肤时保留皮肤中心的背景和其他偏好。
- **配置恢复保留现有设置** 配置恢复记录异常时保留现有文件，并在启动时提示检查。
- **Windows 更新核验更可靠** 已完成的更新会保留成功结果，发布流程核对实际安装包及更新文件的一致性。

#### 6.2.0 修复与改进

- **模型设置更稳定** 只保存改过的模型设置，保留随后写入的选择，并统一桌面与手机上的模型选择规则。
- **插件安装与恢复更可靠** 预设先核对插件版本和完整性再准备安装。失败可以清理暂存后重试，诊断仍可读取已保存的恢复记录。
- **升级与组件下载更稳** 切换更新频道后只采用当前频道的结果。下载会核对安装包，取消和本地文件错误不会触发不必要的重复下载。
- **减少隐私确认打扰** 默认关闭额外会话日志上传、对话 DLP 和敏感路径读取确认。发送给所选模型的内容按正常流程处理。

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

- **增强框选截屏（准星、像素标尺、全屏与隐藏主窗）** 点击输入栏截屏按钮或按 Alt+Shift+S 启动，并可在「拓展坞 → 桌面设置」自由录制自定义全局快捷键或切换快捷预设；支持对齐准星、实时像素尺寸、一键全屏与「隐藏主窗重截」直接插入对话。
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

7.0.0 收尾已跑完 Windows 源码回归和桌面端契约测试。源码首轮的 13 项失败均已定向复测通过，保留首轮回执。 [7.0.0 Windows 源码与契约验收](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#700-windows-源码与契约验收)

Windows 源码 `3176709b` 的 80 组核心回归中，76 组通过、4 组失败，随后四项定向复测均通过。集成候选 `5241804d` 记录的 Windows 阻断问题（bai 首次登录空白根布局、拓展坞兼容锁 `FileLockError`、普通模式 `subagent` 入口与 SDK 类型错误）已在本轮修复并通过定向验证（`verify-bai-onboarding.mjs`、`verify-value-mode-delegation.mjs`、`tsc --noEmit` 与核心单测全部通过，兼容锁零冲突）。 [原始回执与复测记录](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#windows-核心源码回归的四项失败复测)

本轮在隔离临时 `DSH_HOME` 下使用真实模型 `opencode-go / deepseek-v4.1-flash` 完成端到端实测，覆盖普通模式 `subagent` 与 `pilot_compile_workflow` 工具调用、本机记忆注入与可展开「已复用」证据胶囊、成长中心一键引导与 30 天报告、社区工作包 `dsh-release-review` 真实安装与 `/dsh-release-review` 审阅验收、用量页实时效率统计卡片，以及浅色/深色主题与 520px 窄窗视觉核对。22 类基准五配置完整对照、bai Evolution v1 生产服务端联调，以及 macOS/Linux 原生验收仍待后续门禁完成。 [真实模型复验与工作负载证据](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#工作负载证据)

### 下载与校验

请从对应的 GitHub Release 下载适合当前系统的安装包，并核对发布资产中的 SHA-256 清单。Windows x64、macOS arm64 和 Linux x64 的产物分别由原生工作流验证。 [三端发布流程](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/ci-and-release-testing.md)

### 说明

发布包移除了依赖自带的客户端 Key。Chrome DevTools 与 Inspector 的 CrUX 真实用户指标查询已关闭，本地性能录制仍可使用。插件市场的 Google 翻译选项会提示不可用，Microsoft 翻译选项继续可用。bai 凭据由用户在安装后通过本机授权流程添加。

桌面外壳在关闭拼写检查时也会关闭后台词典下载。

若旧版桌面端仅识别 `desktop-v*` 更新标签，请从本页下载安装包升级到 7.0.0。本版识别 `v7.0.0` 和已有桌面更新标签。

记忆复盘和任务复盘分别授权。暂停可保留已有复盘记录，关闭会清除相应成长证据。授权使用已保存的记忆后，相关内容可随当前请求发送给所选模型并在回复尾部标明复用出处。获准的个人例行任务与配对技能评测共用本机所有者滚动 24 小时内的 48 次请求额度。 [授权与额度](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-5.md#后台模型请求额度)

在拓展坞移动数据目录时，桌面先核对复制内容，再按官方 SDK 检查原会话在目标中的身份与可读性，验证失败时恢复先前的目录选择。Windows 源码复测覆盖正常 JSONL 提交、会话缺失回退和 SQLite 身份不匹配回退。自动 SQLite 跨根迁移和物理分支拓扑仍待产品验收。 [数据目录迁移与恢复](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-1.md#windows-数据目录迁移与原档案回读)

## English

### Highlights

DeepSeek Harness Desktop 7.0.0 advances local autonomous growth, Pilot proactive workflows, efficiency and loop protection, and a unified native UI across light, dark, and narrow layouts while continuing on the official DSH 0.2.3-alpha.2 Runtime.

- **Local Growth Center & tiered onboarding** Open Desktop Settings → Personal Preferences for native Bento growth KPIs, one-click first-run onboarding (Smart Growth vs. Local-Only), per-source consent controls, Today / This Week / 30-Day UTC reports, failure attribution chips, SVG trend charts, and a pinnable sidebar shortcut across light/dark themes and narrow (499px/520px) windows. [English preview guide](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/preview-workflows.md#english)
- **Local memory & verifiable in-chat reuse evidence** With conversation growth evidence enabled, Desktop captures explicit CN/EN user preferences and corrections from completed conversations, supports separately authorized idle reviews, expiry dates, and provenance lookup, and renders an expandable "Reused" evidence chip under assistant turns whenever local memories are injected (staying silent when nothing matched). [Memory review](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-2.md#空闲对话记忆复盘)
- **Expanded skill distillation, paired evaluation & rollback** Skill distillation now spans calendar, EPUB, ZIP, file operations, shell testing, spreadsheets, documents, and code review with general reflection guidance, while keeping frozen holdout sets, authorized paired evaluations, trial runs, and one-click version restore. [Drafts and evaluation](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-3.md#从任务验收建立技能草案)
- **Pilot proactive workflows** The Task Board creation modal includes a collapsible Smart Workflow Rules section with one-click natural-language auto-detection, paired with the `pilot_compile_workflow` tool to compile schedules, folder-change, web-change, and task-state triggers with request budgets, approval gates, and recovery rules. Live folder and webpage watch rules dispatch directly into the workflow trigger coordinator.
- **Efficiency & Loop Guard suite** Adds CJK-aware unified context budgeting, task-adaptive reasoning effort (preserving explicit settings and `max` compatibility), multi-provider prompt cache hit telemetry, Loop Guard protection against repetitive unchanged file reads / consecutive identical failures / duplicate turn delegations, and expanded background routine budget tracking with interrupted-run settlement. Usage & Balance now shows a live Efficiency & Guard telemetry card alongside per-currency delegated cost estimates. [Efficiency progress](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-4.md) · [Parallel delegation](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **Continue reading long output and tables** nbfast folds repetitive passing entries in long test logs, keeps failure details visible, and retrieves exact original output by reference; truncated table previews resume directly from returned cursors. [Original output and table cursors](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-4.md#nbfast-原始输出与表格续读)
- **Upgraded Community Work Packs & Whale Pet reminders** All four built-in Environment Preset work packs (Release Review, Expense Reconciliation, Evidence Notes, Publishable Content Review) now bundle `SKILL.md`, `playbook.json` operation playbooks, and `mini-app.dshapp.json` personal mini-apps with conflict preview, example copy, and atomic rollback without overwriting existing user task templates; the Skills panel adds a quick shortcut. The Whale Pet companion displays clickable, dismissible notifications for pending approvals and growth suggestions. [Import and use a work pack](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/preview-workflows.md#import-a-community-work-pack)
- **bai Evolution v1 client & auth recovery** Retains browser OAuth, manual key setup, and local key rollback when catalog saves fail, while adding the bai Evolution v1 desktop client (`/v1/desktop/{capabilities,balance,prices,usage,service-status,growth/reservations}`) with graceful fallback to local estimates when server endpoints are unavailable. [bai authorization and service scope](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-6.md#bai-授权与服务范围)

- **Region screenshot shortcut** Use Alt+Shift+S by default. Record a custom shortcut, choose a preset, disable it, or restore the default in the Extension Dock. The previous working shortcut remains active if registration fails.

#### 7.0 highlights and refinements

- **Local Growth Center, Reuse Evidence & Skill Distillation** Shows verifiable memory and skill reuse evidence in chat, includes user corrections in idle review, and merges memory and skill reuse into 30-day growth trends.
- **Prompt Cache Savings, Loop Guard & Adaptive Reasoning** Tracks real per-model context windows and prompt-prefix stability, blocks redundant tool loops, adapts Value Mode reasoning effort by complexity, and bridges live bai pricing.
- **Pilot Proactive Workflows & 4 Community Work Packs** Runs budget- and approval-gated workflows on folder, web, or task-state events, alongside 4 ready-to-import work packs in the Extension Dock.
- **Native UI Polish & Companion Pet Lifecycle Fix** Unifies Extension Dock and settings surfaces with native minimalism, and fixes restart persistence and hot-toggle visibility for both Dafeiyu and Q-version pets.

#### 6.2.3 fixes and improvements

- **Consistent Profile Paths Across Desktop and Plugins** Startup, runtime and recovery share the same profile path rules. Standalone Local Search and Windows Control use the same defaults.
- **Stronger Startup Repair Verification** Automatic repair shares the runtime support rules. New scenarios cover the actual startup, repair and retry path.
- **Memory Build Matches Its Source** The packaged Memory component includes its existing source behavior. An artifact contract check guards against shipping an older implementation.

#### 6.2.2 fixes and improvements

- **Keep Settings After Interrupted Skin Changes** After an unexpected exit during a marketplace skin change, startup recovers the unfinished change and preserves settings saved later.
- **Reliable Skin Retries and Profile Recovery** Recovery can clear file locks left behind by an exited process. Active locks continue to protect your settings.
- **Consistent Profile Name Validation** Desktop startup, the runtime, profile recovery and diagnostics share the same name validation rules and continue to support existing profiles.

#### 6.2.1 fixes and improvements

- **Keep Backgrounds When Switching Skins** Switching marketplace skins preserves your Skin Center backgrounds and other preferences.
- **Preserve Profile Settings During Recovery** Invalid recovery records leave current files in place and surface a review prompt at startup.
- **More Reliable Windows Update Verification** Completed updates retain their success result, and release checks compare the actual installer and its update metadata.

#### 6.2.0 fixes and improvements

- **Reliable Model Settings** Save only edited model preferences, preserve later selections, and use the same model selection rules on Desktop and mobile.
- **Safer Plugin Installs and Recovery** Preset imports verify plugin versions and integrity before staging. Failed installs can be retried after cleanup, and diagnostics can still read committed recovery records.
- **Reliable Updates and Component Downloads** After a channel switch, only the current channel can supply the update. Downloads verify installer integrity and avoid unnecessary retries after cancellation or local file errors.
- **Less Intrusive Privacy Defaults** Extra session-log uploads, conversation DLP, and sensitive-path confirmations are off by default. Content sent to your selected model follows the normal request flow.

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

- **Enhanced region screenshot (crosshair, live size, full-screen & hide-window)** Start from the composer or Alt+Shift+S, or customize the global shortcut in Extension Dock → Desktop Settings; supports alignment crosshairs, live pixel dimensions, full-screen capture, and Hide DSH capture.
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

The Windows source regression and Desktop contract suite completed during 7.0.0 preparation. All 13 initial source failures passed focused rechecks, and the initial results are retained. [Windows source and contract verification for 7.0.0](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#700-windows-源码与契约验收)

The Windows source regression at `3176709b` completed all 80 suites (76 passes, 4 failures, followed by 4 passing focused rechecks). Windows blockers identified on `5241804d` — bai first-run blank root shell, Extension Dock compatibility lock `FileLockError`, normal-mode `subagent` tool availability, and SDK typecheck errors — have been fixed and verified (`verify-bai-onboarding.mjs`, `verify-value-mode-delegation.mjs`, `tsc --noEmit`, and targeted unit suites passing with zero lock errors). [Original results and focused rechecks](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#windows-核心源码回归的四项失败复测)

End-to-end live verification using `opencode-go / deepseek-v4.1-flash` in isolated temporary `DSH_HOME` directories confirmed normal-mode `subagent` and `pilot_compile_workflow` execution, local memory recall with the expandable in-chat reuse evidence chip, Growth Center first-run onboarding and 30-day reports, real `dsh-release-review` work pack installation and execution, the live Efficiency & Guard telemetry card, and light/dark + 520px narrow layouts. The full 22-benchmark A–E matrix, live production bai v1 server verification, and native macOS/Linux CI release gates remain pending. [Live verification and workload evidence](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-7.md#工作负载证据)

### Download and verification

Download the installer for your system from the GitHub Release and verify it against the accompanying SHA-256 checksums. Windows x64, macOS arm64, and Linux x64 artifacts are verified by their native workflows. [Three-platform release process](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/ci-and-release-testing.md)

### Notice

Bundled dependency client keys have been removed. Chrome DevTools and Inspector no longer query CrUX field metrics. Local performance traces remain available. The Plugin Market reports Google translation as unavailable and keeps the Microsoft translation option. Users connect to bai after installation through the local authorization flow.

The desktop shell no longer downloads dictionaries in the background when spellchecking is disabled.

If your installed Desktop only recognizes `desktop-v*` update tags, download the installer from this release page to upgrade to 7.0.0. This version recognizes `v7.0.0` and existing Desktop tags.

Memory review and task review have separate permissions. Pausing keeps existing review records available. Turning a review off clears its growth evidence. With permission to use saved memories, relevant content can accompany the current request to the selected model and is surfaced in the per-turn reuse chip. Authorized personal routines and paired skill evaluations share a rolling allowance of 48 requests per local owner over 24 hours. [Authorization and request allowance](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-5.md#后台模型请求额度)

When you move the data directory from the Extension Dock, Desktop verifies the copy and uses the official SDK to check that the original sessions remain identifiable and readable at the destination. Failed verification restores the previous directory selection. Windows source rechecks cover a valid JSONL move, rollback when a session is missing, and rollback on a SQLite identity mismatch. Automatic SQLite migration across roots and physical branch topology still await product acceptance. [Data directory migration and recovery](https://github.com/ningbainb/deepseek-harness-desktop/blob/v7.0.0/docs/plans/7.0-evolution/phase-1.md#windows-数据目录迁移与原档案回读)
