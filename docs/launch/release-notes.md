# DeepSeek Harness Desktop 9.1.0

## 中文

### 本次亮点

#### 9.1 启动、手机与隐私

- **启动时看见熟悉的鲸鱼** 粒子鲸鱼回到启动页。使用系统的减少动态效果设置时显示静态图。修复页面加载后主窗口偶尔没有显示的问题。
- **在手机上查找历史消息** 手机配对后可以搜索已授权的对话。修复了时间和工具提示被显示成用户消息的问题。撤销授权后设备不能再读取对话。
- **切换工作环境时保护文件** 处理文档和批量修改文件前会重新核对执行位置。开启敏感路径保护后，无法在本机核实的远程文件访问需要单次确认。
- **更稳地切换插件和设置** 修复扫描插件时切换功能可能导致应用退出的问题。保存隐私设置时，后台刷新会等待保存结果。

#### 9.0 项目与对话

- **找回没写完的消息** 按 Ctrl+K 打开草稿箱，按项目或会话名称查找。重启后仍可接着写已保存的文字。点「恢复上次工作」可返回上次的项目、对话和页签。
- **让常用项目更好找** 「选择工作区」把 30 天无活动的项目单独列出，不移动文件。当前项目和有置顶、运行中或待确认任务的项目仍在手边。
- **从原问题试另一种方案** 在问题或已完成的回复旁创建分支，原对话和草稿都保留，问题不会自动重发。例如，设计私人表格时可以另试一套字段。
- **用键盘直达常用功能** 按 Ctrl+K 输入项目路径、对话标题或功能名，例如「模型设置」。用方向键选择，按回车打开。并发检查同一个外部助手只启动一次。

#### 8.0.3 修复回顾

- **Windows 在线更新** 修复安装最后一步因文件短暂占用而导致升级和恢复都失败的问题。安装器会等待占用解除并重新校验文件。
- **中断后恢复** 如果旧版安装器只撤回了部分文件，8.0.3 会在下次安装前尝试完成恢复。请使用原 Windows 账号并选择原安装目录。遇到持续占用时，保留旧版备份、安装目录和临时文件，不要卸载。
- **安装日志** 如果提交失败，弹窗会显示日志位置或提示保存截图。等安装器退出后再检查最后一次恢复结果，分享日志前请遮住个人路径。

#### 8.0.2 修复回顾

- **SSH 主机** 改善系统凭据读取较慢时的启动交接，兼容带 UTF-8 文件头或缺少空列表的旧配置。主机页区分读取失败、搜索无匹配和当前目录为空。使用「导入旧版 SSH 主机」只补充缺少的别名。加密配置仍需原系统账号和配套密钥，请保留原文件。
- **模型选择** 后台刷新期间减少列表闪动。目录长时间无响应时提供重试，并保留切换模型后停止旧请求重试的修复。
- **bai 登录** 浏览器快速返回或登录链接稍晚到达时，弹窗会及时刷新登录状态，避免重复打开同一链接。
- **浏览器启动** 在 HTTP/1.1 下给启动请求留出连接，减少插件清单加载较慢时记忆、模型目录和桌宠状态一起卡住的情况。
- **记忆与工具** 已保存的记忆可以独立加载。nbfast 改进中英文请求识别、设置生效和表格预览。
- **启动与电脑操控** 仅在当前工作台完成挂载后报告就绪。减少无效窗口读取，阻止对已禁用控件的定向点击。
- **Git 图谱** 修复从检查点打开图谱时无响应的问题，避免过期的仓库状态覆盖新分支信息。

以下为 8.0 系列功能回顾。

#### 8.0 个人 AI 工作系统

- **在工作首页接续项目** 从空白会话或任务看板打开工作首页，记录项目决定与资料，起草下一步。启用本机任务复盘后，可查看重复工作的时间规律并确认定时执行。
- **集中处理交付与复核** 从 AI 工作收件箱查看待办和交付。在任务详情检查必含文字和 JSON 字段，可记住或清除检查项。另行授权后，模型可分工复核、修订并复验文字。
- **用对话创建私人表格** 说明所需的字段，创建能搜索和汇总的本地表格。核对 AI 起草的记录后再保存，支持撤销与模板分享。
- **看懂模型状态与缓存费用** 查看模型能力检测与异常恢复情况。用量页按请求记录的费率和币种展示缓存费用差额，分开标记缺少计价依据的请求。
- **复用工作流** 在工作首页编辑、导入或分享模板。时间建议默认关闭。分享前可在本机检查并删除敏感信息。

#### 启动与键盘操作

- **看清启动进度** 启动页会显示正在解析插件依赖、启动本机服务或同步界面扩展。Windows 版合并读取经校验的内置小文件，插件页可复用随包提供的多语言介绍和图标。
- **在小窗口里处理验收** 任务详情和删除确认支持用 Tab 和 Shift+Tab 循环切换控件。窗口隐藏时暂停看板刷新和审批等待时间显示，已授权的托管任务继续执行。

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
- **处理待确认事项后回到原会话** 当前工作区有其他会话等你处理时，点击会话上方的「待确认」。多条请求可用方向键选择，按 Esc 关闭。处理完点击「返回原会话」，接着编辑草稿。
- **打开草稿箱，回到原对话接着写** 按 Ctrl+K 打开「草稿箱」，按项目或会话名找回文字草稿。侧栏会标记草稿，空白页的「继续草稿」优先打开当前工作区的草稿。旁问关闭后在本窗口保留 20 分钟，可随时清空。办公模板追加前会先请你确认。
- **单独查看闲置项目** 「选择工作区」会把 30 天没有活动的项目归入「闲置项目」。当前项目、置顶会话所在的项目，以及有任务运行或等待确认的项目会保留。分组不会移动文件或归档会话。
- **恢复上次工作** 在空白页或 Ctrl+K 搜索框下点「恢复上次工作」，回到上次查看的项目、对话和页签。后台任务的更新时间不会改变你的浏览顺序。
- **从历史消息创建分支** 在已发送的问题旁点「从这条消息创建分支」，或从已完成的回复继续。原会话保留，新分支不会自动重发问题，也不会撤销已发生的文件改动。
- **主任务旁独立提问（/side 与 /btw）** 从输入栏旁问菜单或指令发起 /side 多轮旁问、/btw 单次快问，只读可见上下文而不打断主任务执行。
- **选中文字直接「问这段」** 选中任意消息片段点击「问这段」，可在桌面输入框旁或手机底部面板补充追问、移除引用并随时返回主对话。
- **专业模式 / 办公模式与八款办公连接器** 侧边栏一键切换专业模式与办公模式；办公模式可连接飞书、钉钉、企微等八款办公应用，工具栏按模式精简显示。
- **原生专业工作台与侧边栏结构优化** 侧边栏采用原生分段模式切换、精准计数的防裁切工具收纳抽屉与底部三层分区（用量、拓展坞与私人小应用快捷栏、系统操作）；输入栏配齐原生快捷提示胶囊。

#### 任务与跨设备协作

- **AI 工作收件箱与跨会话审批** 在任务动态筛选待处理事项与交付，查看审批、自动化建议和工作区 Git 变更，直达任务详情或原会话。
- **配对设备核对完整参数并同步审批** 在手机端查看完整工具参数后再批准或拒绝，多设备共享主机权威结果，网络波动后自动重核待办状态。
- **手机 /m 远程续办桌面任务** 扫码配对后在移动端 /m 工作区查看任务进度、插话、排队或旁问，断线重连自动同步进度与待审批项。
- **飞书 / 钉钉 / 企业微信与 Webhook 通知** 支持配置主流办公 IM 与自定义 Webhook，及时推送任务完成或等待审批提醒，授权通道支持直接查任务与核对审批。
- **任务看板与工作首页** 并行跟踪任务、继续原会话、记录决策和资料，基于已验收的工作规律设置定时任务，核对交付或创建工作流模板。
- **本机、远程主机与配对设备统一管理** 从会话标题旁打开主机列表，查看本机能力、登记远程 HTTPS 主机地址，并与独立 SSH 连接清晰区分。
- **鲸鱼桌宠快捷接办待办** 从桌面鲸鱼桌宠一键打开任务动态与审批、搜索项目资料或向指定会话旁问，支持按日间频率开启主动提醒。

#### 资料、产物与文件恢复

- **Ctrl+K 搜索项目、对话和功能** 输入项目名、路径、对话标题或功能名，用方向键选择，按回车打开。也可以搜索中英文和代码标识符，查找历史消息、项目文档和可访问的记忆。macOS 使用 Cmd+K。
- **自主可控的项目知识库** 从工作区文件列表勾选需要纳入知识库的资料，检索按工作区与权限隔离，支持随时审查或移除已收录内容。
- **拖入 Office / PDF 直读与网页提取** 拖入 Word、Excel、PPT 或 PDF 可按章节、工作表或页码提取；办公模式支持逐次确认转写最多 4 页扫描 PDF，并可授权读取公开网页。
- **工作区检查点：差异对比与安全还原** 每轮文件修改自动生成独立检查点（不污染项目 Git 历史），支持分栏差异对比、单文件或整轮预览还原及撤销恢复。
- **脱敏预览后再分享导出对话** 支持选择单条、片段或整场对话，在本地预览脱敏结果后导出 Markdown、HTML、JSON 或含时间轴数据的独立 HTML 包。
- **沿执行时间轴只读回放** 按时间轴回看可见回答、工具调用结果与检查点摘要，需要回滚文件时进入检查点预览单独确认。
- **对话内交互产物、可视化图表与 Word 导出** 原生预览 HTML、SVG、思维导图、ECharts 图表与 Excalidraw 白板并查看迭代版本；Mermaid 离线渲染导出 SVG/PNG，支持生成可编辑 Word 文档。
- **私人小应用与 .dshapp 导入导出** 在对话中创建自定义表格、本地清单、账本、看板、计时器与 FSRS 间隔复习闪卡，固定到侧栏，导入社区工作包模板或通过 .dshapp 备份。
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
- **大肥鱼、鲸屿捉虫与 3D 工作室** 从大肥鱼或「工具」菜单进入，也可以输入 /whale。图鉴和衣橱无需加载 3D 模型。在岛上按 G 选择待办或记录交接，按 M 看地图、E 挥网、R 查看待确认会话、Esc 暂停。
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

Windows 本地隔离测试覆盖启动窗口恢复、手机配对和授权撤销、隐私设置保存以及外部助手检测。

正式发布须通过 Windows x64、macOS arm64 和 Linux x64 的原生构建、启动检查与发布资产校验。可在[三端发布工作流](https://github.com/ningbainb/deepseek-harness-desktop/actions/workflows/desktop-three-platform-release.yml)查看各平台记录。

### 下载与校验

Windows 正式安装版默认使用稳定频道，下载线路为「自动」。加速源不可用时会尝试 GitHub。

- **Windows x64** 已安装的旧版可在「帮助」菜单选择「检查更新」。下载完成后先保存工作，再按提示重启。如客户端无法启动或尚未检测到更新，请保留备份和临时文件，确认占用解除后，在原目录运行 9.1.0 安装包。无需先卸载。
- **macOS arm64 和 Linux x64** 请手动更新。macOS 预览版未使用 Apple Developer ID 签名。本次 Linux 提供 x64 deb 包。
- **下载来源** 在[官网加速下载](https://1521003.xyz/#download)核对版本号。若未列出 9.1.0 或下载中断，请使用 [GitHub 9.1.0 发布页](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v9.1.0)。
- **文件校验** 将安装包的 SHA-256 与 GitHub 同版的 `SHA256SUMS.txt` 中对应文件名的记录比对。Windows 可用 PowerShell 的 `Get-FileHash` 计算。实际签名状态见 `release-manifest.json`。校验不符时请勿运行。

### 说明

社区版 9.1.0 使用官方 DSH 内核 `0.4.0-rc.2`，保留 7.1.0 的任务账本兼容路径。内核与桌面端共用电脑操作服务。启用内核的原生电脑操作时优先使用内核驱动，关闭后恢复桌面端原先选择的驱动。

启用本机任务复盘后，近 30 天内同一工作区、同一指令且至少三天获验收的工作可产生建议。确认托管后须保持桌面开启，自动运行可能产生费用。模型复核仅检查可追溯的最终文字，不能确认外部操作或文件内容。私人表格支持 1 到 12 列和最多 512 行，仍受 5 MiB 限额约束。

## English

### Highlights

#### 9.1 Startup, mobile search and privacy

- **A familiar start** The particle whale is back on the startup screen. Reduced motion shows a still image. A startup fix brings the main window into view if it stays hidden after loading.
- **Find messages on your phone** A paired phone can search authorized conversations. Clock and tool notices no longer appear as your messages. Revoking the device ends its access.
- **Check file access when switching hosts** Document tools and batch edits recheck where work runs. With sensitive path protection on, remote file access that cannot be verified locally requires one-time approval.
- **Switch plugins and save settings reliably** Fixed a possible exit when switching features during a plugin scan. Privacy settings now wait for the save result before refreshing.

#### 9.0 Projects and conversations

- **Pick up an unfinished message** Open Drafts with Ctrl+K and search by project or chat name. Saved text survives a restart. Choose Resume previous work to reopen your last project, chat and tab.
- **Keep active projects close** The workspace picker groups projects after 30 days of inactivity without moving files. Your current project and projects with pins, running tasks or pending requests stay active.
- **Explore another approach** Create a branch from a question or a completed reply. The original chat and draft stay intact, and the question is not resent. Try a second set of fields for a private table, for example.
- **Open tools from the keyboard** Press Ctrl+K and type a project path, chat title or feature such as Model settings. Use the arrow keys and Enter to open a result. Concurrent checks of the same external assistant share one launch.

#### Fixes in 8.0.3

- **Windows updates** Setup now waits for temporary file locks and checks the files again. This addresses a failure that could interrupt both installation and recovery in the final step.
- **Recovery after interruption** If an earlier installer stopped partway through a rollback, 8.0.3 tries to finish restoring the previous version before installing. Use the original Windows account and installation folder. If files remain locked, keep the backup, installation folder and temporary files. Do not uninstall.
- **Installation logs** If the upgrade cannot finish committing, the dialog gives the log location or asks for a screenshot. Wait for Setup to exit before checking the final recovery result. Redact personal paths before sharing logs.

#### Fixes in 8.0.2

- **SSH hosts** Allow more time for the operating system to unlock credentials and read older settings with a UTF-8 byte order mark or missing empty lists. The panel distinguishes a failed read from an empty directory or search result. Import older SSH hosts adds only missing aliases. Keep the original files, matching key and OS account for encrypted settings.
- **Model selection** Background refreshes keep the list in place. A stalled catalog offers a retry. Switching models still stops automatic retries on the previous route.
- **bai sign-in** The dialog now checks sign-in status when the browser returns immediately or the sign-in link arrives late. It opens the same link automatically only once.
- **Browser startup** On HTTP/1.1, memory, model lists and companion status can load while the plugin inventory is still being read.
- **Memory and tools** Saved memories load independently. nbfast improves English and Chinese tool discovery, live settings and table previews.
- **Startup and computer control** Desktop waits for the current workbench to mount, avoids redundant window reads and blocks targeted clicks on disabled controls.
- **Git graph** Open the graph from a checkpoint as soon as the branch button appears. Late repository status replies no longer replace newer branch information.

The following sections recap the 8.0 feature set.

#### 8.0 Personal AI workspace

- **Pick up a project in Work home** Open Work home from a blank conversation or Task Board to record decisions and references or draft a follow-up. Enable local review to discover recurring work and confirm a schedule.
- **Review deliveries in one place** Open the AI work inbox to review results. Save or forget local checks for required text and JSON fields. Model review, revision and verification require separate approval.
- **Describe a private table in chat** Choose fields for a searchable local table with totals. Review AI drafts before saving, undo an edit and share a template.
- **Understand model health and cache costs** Inspect capability checks and recovery. Usage shows cache cost differences by currency using recorded request rates and identifies requests without pricing evidence.
- **Reuse a workflow** Edit, import or share a template in Work home. Suggested schedules start disabled. Review and remove sensitive details locally before sharing.

#### Startup and keyboard navigation

- **Follow startup progress** The launch screen shows when the app is resolving plugins, starting local services or loading the interface. Windows can read small, verified modules together. The plugin list reuses bundled translations and icons.
- **Review tasks in a narrow window** Use Tab and Shift+Tab to move within task details and deletion prompts. Hidden windows pause board polling and approval timer updates while authorized schedules keep running.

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
- **Return to your draft after a review** Choose Needs review above a conversation to open a waiting chat in the same workspace. Use the arrow keys to choose from several chats or Esc to dismiss the list. Choose Back to chat to continue editing.
- **Find an unfinished message in Drafts** Press Ctrl+K and choose Drafts to find a text draft by project or conversation. Look for Draft in the sidebar or choose Resume draft for this workspace. Side questions stay in this window for 20 minutes after closing and can be cleared at any time. Office templates ask before appending.
- **Find inactive projects** In the workspace picker, select Inactive to see projects with no activity for 30 days. Current projects and those with pinned chats, running tasks or pending requests stay active. Grouping leaves files and conversations in place.
- **Resume previous work** Select Resume previous work in a blank conversation or press Ctrl+K and choose Resume work. This reopens the previous project, chat and tab. Background updates do not change your viewing order.
- **Branch from a message** Select Branch from this message next to a sent prompt or branch from a completed reply. The original chat stays intact. Branching does not resend the prompt or undo file changes.
- **Ask alongside a running task (/side & /btw)** Use the composer aside menu or /side and /btw for quick side questions using visible chat context without interrupting the main task.
- **Ask about selected text** Select text in any message and choose Ask about this to refine your follow-up beside the desktop composer or in the mobile sheet.
- **Pro / Office modes & office app connectors** Switch between Pro and Office modes in the sidebar; connect Feishu and seven other office apps in Office mode while keeping the composer focused.
- **Refined native workbench & sidebar architecture** Native segmented mode switcher, an unclipped collapsible tool drawer with accurate counts, a three-tier footer pairing Extension Dock and Private Apps, and native composer starters.

#### Tasks & Connected Devices

- **AI work inbox and cross-session approvals** Filter pending work and deliveries, review approvals, suggested schedules and Git changes, then open a task or its original session.
- **Review full approvals on paired devices** Inspect full tool arguments on your phone before deciding. Devices share one authoritative host decision and reconcile after drops.
- **Continue desktop tasks on mobile /m** Scan to pair and check tasks, steer, queue or ask side questions from the /m mobile workspace with automatic reconnect sync.
- **Feishu, DingTalk, WeCom & Webhook alerts** Configure team messaging channels or webhooks for task notifications, status queries and supported full-argument approvals.
- **Task Board and Work home** Track parallel tasks, resume sessions, save decisions and references, schedule recurring accepted work, review deliveries or share a workflow template.
- **Unified hosts & paired device directory** Inspect local capabilities or bookmark remote HTTPS hosts beside the session title, cleanly separated from dedicated SSH connections.
- **Whale companion quick pickup** Open tasks and approvals, search project knowledge or send a side question from the desktop companion with optional daytime reminders.

#### Knowledge, Artifacts & Recovery

- **Ctrl+K for projects, conversations and features** Find a project by name or path, a conversation by title or a feature by name. Use the arrow keys and Enter to open it. Search history, documents and accessible memories with Chinese, English or code identifiers. On macOS use Cmd+K.
- **User-controlled project knowledge sources** Select workspace files to index into project knowledge with workspace and permission scoping, plus full review and removal controls.
- **Drop-in Office / PDF reading & web extraction** Drop Word, Excel, PowerPoint or PDF files to read sections, sheets or pages; transcribe up to four scanned PDF pages in Office mode after approval, or approve public web reads.
- **Workspace checkpoints & safe restore** Every edited turn captures an isolated checkpoint without polluting Git history; preview side-by-side diffs, restore a file or whole turn, and undo restores.
- **Redacted preview & multi-format chat export** Export one answer, a range or a full chat as Markdown, HTML, JSON or a standalone timeline HTML bundle after previewing automatic redaction.
- **Read-only conversation timeline replay** Step through visible answers, tool outcomes and checkpoint summaries on a timeline, opening checkpoint previews separately before restoring files.
- **Interactive artifacts, visualizations & Word export** Preview HTML, SVG, mindmaps, ECharts and Excalidraw with revision history; export offline Mermaid diagrams as SVG/PNG or generate editable Word files.
- **Private mini-apps with .dshapp import/export** Create custom tables, checklists, ledgers, kanban boards, timers and FSRS flashcards in chat, pin them to the sidebar, import work pack templates and back up .dshapp bundles.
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
- **Dafeiyu, Whale Island and the 3D studio** Open Whale Island from the companion menu, Tools or /whale. The guide and wardrobe load without 3D models. Press G to pick a task or add a handoff, M for the map, E to catch, R to review waiting chats, and Esc to pause.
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

Isolated Windows checks covered startup window recovery, phone pairing and revocation, privacy settings and external assistant detection.

Publication requires native builds, launch checks and release asset verification for Windows x64, macOS arm64 and Linux x64. See the [three-platform release workflow](https://github.com/ningbainb/deepseek-harness-desktop/actions/workflows/desktop-three-platform-release.yml) for each platform's results.

### Download and verification

Installed Windows builds use the stable channel and automatic source selection by default. GitHub is the fallback when the mirror is unavailable.

- **Windows x64** In an installed version, select Check for updates in the Help menu. Once the download finishes, save your work and restart when prompted. If the app cannot start or the update does not appear, keep the backup and temporary files. Once other programs have released the files, run the 9.1.0 installer in the original folder without uninstalling first.
- **macOS arm64 and Linux x64** Update manually. The macOS preview has no Apple Developer ID signature. The Linux download is an x64 deb package.
- **Downloads** Check the version on the [accelerated download page](https://1521003.xyz/#download). If 9.1.0 is missing or a download stops, use the [GitHub 9.1.0 release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v9.1.0).
- **File verification** Compare the installer's SHA-256 with the matching filename in `SHA256SUMS.txt` from the same GitHub release. On Windows, use PowerShell's `Get-FileHash`. See `release-manifest.json` for signature status. Do not run a file whose checksum differs.

### Notice

Desktop 9.1.0 uses the official DSH kernel `0.4.0-rc.2` and retains compatibility with the 7.1.0 task ledger. The runtime and Desktop share one computer control service. Enabling native computer control gives the runtime driver priority. Disabling it restores the driver previously selected in Desktop.

With local review enabled, identical work accepted in one workspace on at least three separate days in the last 30 days can yield schedule suggestions. Confirmed schedules need Desktop open and can incur fees. Reviewers assess traceable final text only. Check files and external actions separately. Private tables support 1 to 12 columns and up to 512 rows within the existing 5 MiB limit.
