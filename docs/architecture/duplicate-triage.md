# 独立重复函数的归属与迁移边界

从仓库根目录运行 `pnpm --silent architecture:map`，取 `independentDuplicateFunctions`。一组以函数名、正文和文件集合标识；同名函数可能出现多组，有时函数正文只差一条注释也会分组。判定时还要追踪调用者、闭包中的常量和服务、发布入口，以及失败和卸载路径。发现时的 63 组均已逐项核对，逐组证据保存在本轮 Windows 验收目录的 `duplicate-triage.json`，含函数、文件、调用点、归属、结论、验证方式及复扫中已消失的组。

以 `1df4efba` 复扫，63 个独立分组中已关闭 24 个，保留 38 个，还有 1 个须原生平台复验。第 60 组已统一 Remote 包内的两个调用位置，SSH 和设置桥仍独立发布，因此该组计入保留项。

在集成工作台快照 `f454747f` 上复核了 39 组独立候选。以 `d9916eb8` 的文件集合再比较，`478fb730` 关闭了 3 个插件间的 `readSettings` 分组。其余 38 组的函数与独立文件集合均能对应旧记录，其中 37 组保留发布、权限或生命周期边界，1 组等待原生平台验收。工作台状态通过 `shared/workbench` 同步到独立发布的插件。审批回执、插件激活及 ZIP 格式从调用方语义核对，属于同名同体扫描之外的治理项。提交与验收见[本地治理记录](../archive/architecture-governance-5.7.md)。

## 桌面与验收工具

| 所有者与候选 | 结论和验证边界 |
| --- | --- |
| 浏览器 Runtime 与升级预检的激活和缓存目录 | `browser-component.mjs` 统一默认路径和显式覆盖。Runtime 继续解析当次 Home，升级预检继续核验传入的 Home。 |
| 架构图和桌面来源门禁的工作区依赖准入 | pnpm 工作区模块统一解析显式声明，包环检查与桌面来源校验采用同一目标。桌面继续独立核对实际安装及 Runtime 路径。 |
| 加密同步的三类本地恢复计划 | 共用只读预检、确认后复核及添加与跳过的计数规则。各存储保有记录校验、身份归属和写入事务，剧本目录由剧本存储定位。 |
| 启动、手动和快照恢复的收尾 | 从同一清单读取恢复计划并校验后提交。手动和快照恢复共用 Runtime 停止和重启流程，快照替换与逐插件回滚保留各自的文件变更记录。 |
| 插件恢复台账、快照发布与变化通知 | 移除实例缓存和独立写入队列。文件事务决定已发布状态，索引发布后才能淘汰旧快照或发出变化通知。恢复前复用同一份备份读取和校验。 |
| 完整插件归档的依赖树交换 | 归档日志统一管理同路径实例、交换工作目录和中断撤销。手动恢复历史快照和自动回滚共用同一套逆向改名。 |
| 暂存插件回滚与 Desktop 清单准备 | 暂存日志持有可恢复的发布摘要，Desktop 在写入前登记新清单。归档按调用方授权的文件集合恢复，自动回滚与手动完整还原共用同一归档。 |
| 插件清单发布的提交结果与终态清理 | 暂存、诊断、挂载和恢复共用 Profile 清单发布入口。暂存的提交、回滚、取消和启动续办共用清理步骤，终态以日志为准。 |
| 插件暂存激活与 Desktop 清单更新 | 激活、启动准备和 Agent Team 设置使用同一清单文件事务。暂存核对清单和锁文件的复制基线，SDK 原子发布接替独立的目标移位和还原逻辑。 |
| 插件挂载写入与 Runtime 重启回滚 | 插件管理器统一更新挂载项。兼容停用、插件开关和安全模式共用清单发布边界。手动插件开关和快照恢复共用重启及条件回滚流程。 |
| 插件就绪诊断、菜单清单和诊断锁 | 插件管理器共用已安装清单的读取和兼容性判断。启动一次扫描生成日志和严格诊断锁，发布前对所有写入入口核对清单与依赖锁。 |
| 注册表插件安装和预设导出的摘要来源 | 暂存与历史精确安装共用包身份和摘要核对。安装与导出按精确包版本读取同一 `packages` 索引，兼容 peer 后缀并拒绝冲突。 |
| 外部来源暂存与历史直装 | 共用 pnpm 安装和重试、预期依赖与物理包身份校验及挂载写入。各调用者继续决定激活方式和失败回滚。 |
| Profile 启动、QQ Bot 挂载与 Web 配置迁移 | 共用 Profile 补丁锁。启动将 QQ Bot 投影合入同一次补丁写入，绑定流程继续管理凭据与 Runtime 变更。 |
| QQ 绑定与解绑的变更顺序 | 绑定服务持有一套重启与回滚流程。凭据存储在该流程结束前保留同一路径的写锁及加密快照。Profile 写入方拥有补丁快照和配置冲突判定。 |
| Desktop 文件提交结果与锁清理 | 原子写入适配器接替凭据存储、QQ 挂载和更新偏好的结果保全。业务所有者继续判定是否已提交。 |
| 路由下载的 SDK 错误事件和 Promise 拒绝 | 下载路由使用 Promise 管理回退及终止，并直接发出重试通知。更新控制器在路由恢复解析器后发布失败，移除控制器查询路由临时状态的接口。 |
| 更新诊断与冷却文件的故障类别枚举 | 更新诊断持有错误码和类别映射，冷却存储复用类别校验并持有退避策略。安装超时使用明确错误码，旧日志继续支持文本推断。 |
| 更新器定时器、冷却读取和下载线路的退出边界 | 更新控制器持有 Desktop 生命周期信号，检查和路由在继续工作前核对同一信号。线路解析器由路由恢复，安装准备仍使用可恢复的 Runtime 生命周期。 |
| 通道切换时的 SDK 事件、Promise 拒绝与冷却记录 | 更新控制器只协调一次弃用或继续。冷却存储按通道与检查 ID 核对结果，释放临时占用时保留此前结算的退避。 |
| Desktop safeStorage 凭据信封版本、编码和写入 | QQ、Runtime 主密钥和旧 Desktop 连接器类统一到一个文件格式与事务。Runtime SSH、IM 和办公连接器保存各自的业务载荷。 |
| Home 与 Profile 跨层补丁发布 | 启动统一写入顺序与中断恢复记录。提示定制和技能市场使用同一套写入锁，版本回退在冲突时保留活动配置。 |
| Profile 托管区块标记和 YAML 拼接 | 启动、基线隔离、提示定制、技能市场和 QQ Bot 挂载共用完整顶层标记识别。QQ Bot 挂载投影归独立模块。市场皮肤状态保留合并历史多段的语义，Desktop 与 Runtime 继续使用共享源码生成的副本。启动对单个未变化的完整区块直接沿用原文。 |
| 旧皮肤加载项识别 | 历史选择和清理共用 YAML 节点扫描。包归属和皮肤中心例外由相同模块维护。用户文本和普通插件配置保留原样。Skin Center 的旧迁移仅在独立宿主运行。Home 与 Profile 的顺序由实际加载层决定，存在前序操作或跨区块引用的旧 Home 行留在原层。 |
| ACP 代理配置、会话恢复与转录的文件写入 | 删除各自拼接临时文件和根据实例缓存重写整个记录的流程。三个写入路径复用 SDK 锁和原子提交，保留各自的版本、授权范围及恢复规则。 |
| 自动修复记录的临时文件、持有者记录与状态队列 | 新认领把进程归属和故障状态写入同一份记录。按故障路径使用桌面原子事务，移除全局写入队列和手动删除过期标记的流程。原有 claim.lock 保留读取兼容。 |
| 旧授权账本的临时写入与扩展坞撤销 | 存储复用桌面文件锁与原子替换。扩展坞只发出撤销请求，记忆授权的读取、状态转换和批量保存均由存储完成。单次授权仍保存在会话内。 |
| Dock 提示以及智能操控和更新冷却的写入队列 | 三者迁入 Desktop 文件事务，移除两个独立队列。Dock 存储仍维护单次启动的认领与关闭状态，更新器测试等待写入操作的返回值。 |
| 版本提示、统计标识与升级回执的文件事务 | 共用 Desktop 原子写入适配器的按路径排序及 SDK 文件锁。删除回执的实例内队列，版本提示的目录和加锁步骤迁入适配器。状态格式及是否需要加锁由各存储负责。 |
| 点赞提示、升级指南和启动历史检查 | 版本提示模块统一读取已展示历史与进度，两个实例队列迁入现有的按路径排队入口。认领和计数在文件锁内更新，保留其他版本的标记。 |
| 连接器兼容性与更新器的 Desktop 版本比较 | 连接器通过已有的 SemVer 库判断运行版本是否达到最低条件，移除预发布后缀的字符串排序。发布标签仍使用自身语法，目录 Schema 和运行时输入由同一组用例验证。 |
| 运行时测试对日志写入队列的直接等待 | 调用方改用日志存储的关闭方法。存储在排空已接受写入后关闭活动句柄，测试收尾不再依赖队列、流或诊断读取。 |
| 任务看板与 Desktop 的调度归属和隔离模式 | `shared/host/task-scheduler-contract.ts` 持有两端共用的准入、隔离与执行结果定义。独立插件携带受门禁检查的副本。看板继续拥有台账、租约和回执，Desktop 继续拥有工作区、模型和出站检查。 |
| Minecraft 两代皮肤的 `mulberry32`、`cloud`、`hill`、`tree`、`house`、`lake`、`mushroom`、`pumpkin`、`ground` | 九个函数服务于同一套种子和像素图形。V1 插件缓存画面，V2 的独立 hooks 在每次启用时绘制，停用时清理。桌面源码准备与打包都校验离线资产散列。继续保留两个可独立装载的入口。 |
| Trading 两代皮肤的 `trendOf`、`timeoutSignal`、`toNumber`、`parseTencentRow`、`classifyDirectSymbol`、`tzMinutes`、`continuousPhase`、`splitPhase`、`marketSessions`、`placeholderQuote`、`pctText`、`priceText` | 行情解析、开收市与显示的十二个算法对应。V2 只有 hooks 上下文，缺少 V1 的 Longbridge RPC 与工作区服务，走公开数据降级。若决定让两代皮肤共用构建输入，需要界定 npm 版本与桌面散列的发布次序，并测试各自的离线与卸载行为。 |
| 主窗口、扩展和兼容 preload 的 `createSubscription` | 三个沙箱入口各自固定允许的通道，剥离 Electron event 后转发 payload，并返回原监听器的解绑函数。兼容文件被外部启动器直接引用，沙箱无法 require 同目录模块。在现有直接启动契约下保留本地实现。 |
| 社区 Home 迁移与旧插件恢复的 `exists`、`writeJsonAtomic` | 恢复模块中无调用的私有 `exists` 已删除。社区 Home 的同名函数使用 `stat`，会追随链接。两种恢复日志现共用桌面原子 JSON 写入器，保留 UTF-8、换行和默认权限。状态机各自负责健康确认、回滚和重启。 |
| 智能操控设置的临时文件和备份路径 | 删除独立的时间戳临时文件和旧目标移位。ControlCenterStore 统一编排文件锁内的领域更新，原子替换交给桌面适配器。 |
| 会话导入台账的临时文件与进程长期缓存 | ImportLedgerStore 复用桌面适配器的按路径队列、文件锁和原子替换，删除实例队列、独立临时写入及长期缓存。取消中的排队事务保持后续写入顺序。导入服务从台账快照查询来源和回执，同一列表的状态使用扫描后取得的快照。 |
| 桌面数据目录选择和搬迁日志的临时写入 | 删除两套临时写入，复用桌面原子替换。选择元数据的解析统一到 desktop-data-location.mjs。搬迁日志格式及断电备份筛选和归档各由原流程维护。 |
| 启动恢复的同目录备份移动与 Community 备份复制 | 两类候选统一校验并原子发布已读字节。保留各自的优先级和生命周期，损坏现场单独归档。 |
| 启动诊断自己移动旧文件和重复选择归档格式 | 复用桌面原子替换适配器和诊断包写入入口。并发导出保留完整版本，诊断摘要忽略空行。 |
| 终端偏好的毫秒临时文件和原子替换 | 终端使用已有桌面原子写入适配器，各次写入独立持有临时文件。终端偏好继续按实例排队并保存紧凑 JSON。 |
| 关闭行为、设置浮窗、终端和局域网偏好的写入队列 | 四个独立队列已迁移到按规范化目标路径排序的同一写入入口，启动诊断使用相同发布实现。主窗口关闭时的保存栅栏与读改写事务仍由各自模块管理。 |
| 版本迁移备份的写入路径与启动扫描 | 备份模块统一指定目录和发布边界。完整快照按内容 ID 复用，部分写入和隔离的残缺副本均不进入启动恢复候选。 |
| 版本迁移与启动恢复的文件顺序和日志状态 | 两路共用版本目录定义。启动恢复复用备份摘要与内容 ID，保留没有规范身份的历史目录。 |
| 启动主进程、启动窗口和系统通知的回退原因 | repair-state.mjs 统一持有原因、标题和跳过修复步骤的标记。各界面保留原有的详情和默认行为。 |
| 4.1 与 4.2/5.3 的迁移日志和提交回滚规则 | 版本共用迁移日志事务及过期校验。各自保留配置变更、备份范围和历史日志契约。 |
| Profile 隔离与维护的 `pathExists`，技能导入和事务测试的 `exists`，profile 与集成测试的 `readJsonIfPresent` | Profile 维护、基线隔离、插件暂存和归档通过 `profile-files.mjs` 判断目录项是否存在或读取其元数据。悬空链接算作存在，只有 ENOENT 表示缺失。技能导入负责编排自己的目标冲突检查。文件系统测试保留独立探针，以实际磁盘结果验证暂存、还原及旧配置迁移。 |
| 桌面和修复插件的 `isWithin` | shared/host/repair-path.mjs 持有四处修复路径共同使用的词法判断，允许根目录自身。桌面与独立修复包分别随包携带。备份物化、插件工具和 incident 校验保留各自的真实路径、链接与权限检查。 |
| 桌面与遥测 Worker 的 `exactFields` | 生产者构造事件，value-mode 适配器验证输入。独立部署的 Worker 为历史 schema 2–6 保有自己的字段白名单。可复用测试载荷验证兼容性，接收方仍单独拒绝附带字段。 |
| 桌面与遥测 Worker 的产品维度表 | 共用 product-telemetry-policy.mjs，明确记录协议 2 和 3 的历史限制。实际发布汇总覆盖接收的产品维度。 |
| 桌面遥测和 Worker 接收的批量与字节上限 | 两端共用产品协议上限。桌面直接复用入队后的事件 JSON，删除逐项重写候选信封的计算，Worker 继续读取实际请求。 |
| 桌面 E2E 的 `rpc`、`createWorkspace`、三组 `dismissStartup` | RPC 的权威测试实现是 `runtime-rpc-fixture.mjs`，覆盖 session.list 的特殊参数、返回 envelope、HTTP 状态及业务失败。创建工作区还要校验 workspaceId 和历史回包形状。七个验收入口通过 dismiss-onboarding-fixture.mjs 处理启动提示。只有可见的目标弹窗及其中的确认按钮可以被点击，首次引导和恢复提示保留各自的正文匹配与等待条件。 |
| 直启矩阵和旧 localStorage 的 `requiredText`，打包脚本的 `run`、`fileHash`，受管 Git 的 `successfulGitSpawn` | 非空字符串判断留在各入口。三端复用 package-command.mjs 的退出处理和构建环境。macOS 与 Linux 的入口调用 package-native.mjs，Windows 保留安装器阶段和批处理适配。三个 Windows 验收脚本和一项预检测试共用 file-sha256-fixture.mjs 的流式 SHA-256。托管 Git 安装和运行时测试共用成功的子进程替身，仍各自提供预期版本，并单独模拟超时及可执行文件缺失。 |
| 预检 Node 内联脚本、标签发布 Shell 检查与转发布校验 | 三个入口共用 finalize-three-platform-receipts.mjs，保留原始下载并按用途提交独立输出。原生 Windows 清单覆盖发布载体与配套文件。转发布保留已归档凭据及运行来源的校验。 |
| 原生分发检查、Setup 验收、清理、发布清单与官网静态检查中的载体文件名 | desktop-distribution-layout.mjs 持有名称、角色和生成归档范围。原生验证保留额外归档检查，清理只匹配已知归档。Windows 校验同时核对版本、块图、磁盘清单和更新条目。CI 校验与上传使用元数据命令生成的确切资产名。 |
| 发布清单、原生验收、历史安装包和转发布中的文件摘要 | release-file-digests.mjs 提供同一份流式摘要和读取状态检查。Windows 复用安装包摘要校验活跃更新元数据。历史安装包保留精确文件名匹配与重复校验项拒绝。小型收据的内存缓冲和不同文件策略的运行时校验各自保留。 |
| Windows 清单、历史安装器和三端汇总的 SHA-256 校验和 | 共享兼容、原生和规范行语法，以及小写发布行的输出。各验收入口继续持有自己的文件集合、名称处理和错误信息。Windows 清单新增待核对 Setup 的重复项拒绝，与历史安装器一致。 |
| 发布清单和校验和的临时写入 | Windows 写入命令从同一份安装包摘要取得两个输出，复用已有原子写入器并协调发布元数据写锁。发生普通清单写入错误时恢复校验和。独立发布验收仍重新读取磁盘校验。 |
| 发布门禁、历史 Setup、版本下限、网站和更新器的桌面版本 | shared/desktop/desktop-release-version.mjs 管理正式版和 Beta 标签判定，也提供比较数字版本段的实现。运行时更新器使用同一标签语法及完整的 SemVer 排序。 |
| 三端打包、更新元数据及持久化偏好的通道转换 | release-channel.mjs 持有 Stable 到 latest 的映射和平台文件名，删除 Mac、Linux 各自的转换包装。下载线路的语法由 update-mirrors.mjs 持有，偏好模块记录旧状态是否有效。 |
| Electron 更新偏好与存储层各自的写入队列 | 偏好存储在一条队列内按文件锁提交通道与下载线路，原生确认读当前快照。Electron 用提交后的同一份快照更新界面和下载器。 |
| 主窗口几何快照与 Desktop 文件写入队列 | window-state.mjs 迁入 atomic-write-adapter.mjs 的目标路径队列。窗口单独持有关闭与失败后的恢复状态。更新偏好在等待原生确认时允许别的实例提交下载线路，保留实例级队列。 |
| Runtime 端口、插件清单与诊断文件的临时替换 | Desktop 各入口共用 atomic-write-adapter.mjs。端口与诊断读者保留旧快照直到一次替换发布。插件事务的清单和锁文件快照还原由插件管理器协调。 |
| 主 Runtime 覆写文件的备份改名与替换 | 删除先移走现用文件再替换的流程。共用 Desktop 路径队列和原子替换。固定内容和发布后的回读继续归启动覆写模块。 |
| 隐私策略的正常保存与重载失败回滚 | 共用同一锁、格式与发布入口。回滚依据来自提交时的磁盘快照及字段写入版本。较新提交与保护性默认值均保留。 |
| Desktop 状态文件与办公连接器的写入队列 | shared/host/ordered-file-operation.mjs 持有按绝对路径排序的实现。Desktop 和 Runtime 兼容包各使用受管副本，办公凭据库还通过 SDK 文件锁协调不同进程。 |
| Runtime 办公连接器注册表与凭据库的原子替换 | 两处使用同一个 SDK 原子文件写入器。配置和技能沿用各自的文件及权限，凭据库负责加锁读改写。Desktop 测试中的同名凭据存储使用不同密文与密钥契约。 |
| 办公连接器各入口的配置保存 | ConnectorConfigStore 持有同一文件的读改写与格式校验。四类入口提交各自的配置变更。注册表保留探测、登录、技能和 MCP 生命周期。 |
| Desktop 与 Runtime 的 Agent WSL 模式解析 | shared/host/agent-shell-permission-contract.mjs 持有持久化契约，两个生成副本按发布目标同步。Runtime 的声明类型从同一模式列表生成，取消了按字符串转换判断非法值的另一套实现。 |
| 官网和桌面的 GitHub 与镜像发布路径 | shared/desktop/release-downloads.mjs 提供同一发布仓库、资产路径和内置 CDN。Pages 与安装包使用受管副本，各自决定是否适合展示镜像直链或探测下载。 |
| 发布工作流、安装包验收和运行时的匿名统计配置 | 移除六份工作流内联写入和安装包验收的独立端点解析。telemetry-config.mjs 持有资源字段、端点与运行时启用条件。工作流测试核对同一个写入命令在依赖安装后及打包前执行。 |
| Beta 作业与 Windows 打包验收的签名凭据识别 | 移除作业内联 PowerShell 识别。Beta 的自动选择和安装器构建的显式策略共用 release-signing.mjs。签名与时间戳的产物证据由发布清单验证。 |

## 插件路由与状态

| 所有者与候选 | 结论和验证边界 |
| --- | --- |
| 桌面与手机会话模型的档位选择 | 同一模型的续选、新路由默认设置、推理菜单值投影归 shared/client/model-selection.ts。桌面选项排序及 ACP 分支、手机的会话联动与显示各自保留。 |
| ACP 对话与桌面热重载中的 SSE 读取 | shared/client/sse-stream.ts 负责分帧、取消和 reader 清理，两包分别消费各自的事件。SSH 上传流仍按 NDJSON 处理。 |
| ACP 流、取消、关闭与审批的回合归属 | 客户端用当前回合发布终态并按会话序号接收配置结果。宿主将事件写入、停止信号和回合释放绑定到同一条活动流。 |
| SSH 上传回执和下载名称 | dsh-ssh 的传输协议由宿主与浏览器共用。上传路由合并终态发布，浏览器的上传和下载共用 reader 清理。 |
| SSH 引擎上传、下载和浏览器的进度通知 | 引擎收敛两处进度计量，用区间字节数和区间耗时计算速率。引擎和浏览器使用同一个通知入口，回调异常与传输结果相互隔离。 |
| SSH 引擎上传、下载和列目录的驱动回调 | SFTP 子通道统一负责回调结算、关闭和错误处理。业务调用保留递归上传、大小校验和目录项投影。 |
| SFTP 下载与启动备份恢复发布新文件 | shared/host/publish-exclusive-file.mjs 统一提交完整暂存文件和处理已有目标。两处调用方各自持有业务校验与已存在文件的规则。 |
| 首次选择桌面 Home、发布迁移和回滚 | desktop-data-location.mjs 持有选择文件的快照及写事务。迁移发布和回滚用同一目录内容对照检查，Community 标记恢复与搬迁共享目录身份判定。 |
| 模型偏好卡与近期模型记录 | 普通设置保存只生成已编辑字段的设置操作。模型选择仍写入近期记录，恢复默认保留显式清空记录的契约。 |
| 官方配置条目与 Web UI 设置兼容路径 | 同一份名称映射服务官方配置目录和 Host 桥接白名单。桥接写回沿用实际返回的条目和修订号，切换条目时停止旧队列中尚未发出的写入。 |
| 性价比模式的顶部向导与空白会话向导 | dsh-value-mode 的 settings-write 模块统一构造完整配置和提交顺序。Host 一次确认所有字段。旧版逐项写入兼容路径最后启用。 |
| 文件夹与网页监控的 JSON 规则存储 | Desktop Compat 的 WatchRuleStore 共用按字节读取、解析缓存、事务排队和写前复核。两类监控各自负责记录格式、授权和调度。定长文件读取也用于 Desktop Compat 的 MCP 配置事务。 |
| Desktop 启动与 Runtime 的市场皮肤覆盖 | shared/host/desktop-market-skin-state.mjs 定义市场状态注释、根级覆盖的识别和写法。启动仅清除残缺标记，Runtime 保留拒绝修改残缺区块的行为。 |
| 本地浏览器路由的 `isLoopbackRequest`、`forbidden` | 七个包从 shared/host/loopback-request.ts 同步本地来源判定，检查 socket、Host、Sec-Fetch-Site 和可选 Origin。保留原导出。知识搜索的身份、记忆和任务路由的专用请求头，以及桌面主进程的 capability 继续由各端点核验。 |
| AionUI 与 Git 图谱测试中的 `fakeCtx`、`fakeResponse`、`drive` | `ce0c9b10` 将路由注册、JSON 输出和 SSE 字符串写入捕获归到 shared/tests/host-route-fixture.ts。原始文件输出仍按 Buffer 验证，调用者继续检查拒绝响应、关闭事件及清理。两包共 38 项定向测试通过。 |
| desktop-compat 的 `isLoopbackRequest`、`readJsonBody`、`writeJson`、`sendJson` | 会话导入、工作区打开在一个包内使用同一本地请求约束、带 nosniff 的响应及桌面 capability。请求体上限分别是 32 MiB 和 1 MiB，业务解码与 token 策略归各端点。ACP 与办公连接器共用同包 src/json-response.ts，按原顺序先写 no-store 响应头再序列化。ACP 仍校验签名原文和真实手势，办公连接器仍校验 owner 与专用请求头。 |
| Remote UI 与设置代理桥的 `isLoopbackHostname` | 两者都将 127/8、localhost、[::1] 归类为回环主机。Remote UI 另判 socket、配对和 API 暴露模式；设置桥检查规范 authority、同源、代理白名单和 token。此谓词不能替代严格限制 127.0.0.1 的请求级守卫。 |
| 多个独立发布插件的 `writeJson`、`sendJson`、`requireMethod`、`isPlainObject` | 实时统计、记忆、任务与 relay 的输出有 no-store 和 no-referrer；Remote、SSH、设置桥的另一组仅加 no-referrer，先序列化再写状态头。nbfast、IM Hub 与 Win Control 的设置接口使用 no-store。Pet/皮肤的 405 使用自己的 JSON 错误体；归档和导入对普通对象的原型检查后还各有校验。Remote 配对和更新路由已迁到本包 src/json-response.ts。移动安全接口先写响应头再序列化，出错时机有别，保留原处理。SSH 与设置桥各自独立发布，同一分组继续记录三个发布位置。 |
| nbfast、IM Hub 和 Win Control 的 `getHostService`、`getService`、`readSettings`，其他三个插件的 `fieldValue` | 四个运行时服务查询共用 shared/host/get-host-service.ts，按 ctx.get、属性回退、捕获异常的原顺序执行，保留旧导出。nbfast 与 Win Control 的公开读取以各自的文件和 schema 调用 shared/host/private-settings-file.ts 的 readPrivateSettingsOrDefault。IM 管理读取必须区分缺失与损坏，将原值带入事务内合并；其公开容错入口继续转调自身的严格读取。`fieldValue` 只处理直接值或动态 getter，各插件决定何时读取及回退值。 |
| 客户端翻译的 `t`、`dictionary` 与会话的 `mainViewSessionId` | AionUI、图片描述以及 Pet、任务板分别用各自的键集合、词典及语言状态。Remote UI 与任务板各用 mainView 的保留计数读取当前会话。为这些短表达式增加跨包依赖的收益低。 |
| Live Stats、Dock、SSH 和任务板的 `sidebarRoot`、`newSessionButton` | shared/client/sidebar-entry-anchor.ts 定位侧栏列与新会话整行，为旧版直接子按钮保留回退。四个插件各自负责放置、清理与点击。测试覆盖空侧栏延迟挂载和新布局下的入口顺序。 |

每次迁移先确定实际受益的调用者，保留原公开路径和独立安装条件。判断相等时应核对输入输出、异常、资源清理与权限。复扫时按函数与文件集合追踪，保留在同期改动中已移除的候选，避免把新增的同名函数当作旧结论。

## 已关闭分组的定位

编号沿用发现清单的 `initialGroup`。`closedSinceDiscovery` 保留每个原函数的调用证据、关闭提交和当前修改位置。

| 发现编号 | 治理提交 | 当前修改位置 |
| --- | --- | --- |
| 24、25 | `718b62fa` | 桌面 scripts 下的 runtime-rpc-fixture.mjs 处理 RPC；agent-workspace-navigation-fixture.mjs 负责创建工作区。 |
| 26 | `1ef396e1` | 桌面 scripts/file-sha256-fixture.mjs。 |
| 27–29 | `8f18972b` | 桌面 scripts/dismiss-onboarding-fixture.mjs。 |
| 30、31 | `a38e91c5` | community-home-migration.mjs 保留有调用方的 stat 探测；同组恢复日志的原子 JSON 写入由 atomic-write-adapter.mjs 提供。 |
| 35、37 | `4ca8027d`、`3d645fbd` | 桌面 src/profile-files.mjs 判定目录项；shared/host/repair-path.mjs 判定修复路径的词法范围。 |
| 39 | `f123f3e5` | 桌面 test/fixtures/managed-git-spawn.mjs。 |
| 41 | `152517d8` | shared/host/loopback-request.ts。 |
| 43–45 | `ce0c9b10` | shared/tests/host-route-fixture.ts，仅供仓库测试使用。 |
| 46 | `c42cab60` | desktop-compat 的 src/json-response.ts，供 ACP 和办公连接器使用。 |
| 47–49 | `945b8d12`、`152517d8` | desktop-compat 的 desktop-json-post.ts 持有带 capability 的请求处理及回包；其中的本地来源检查随后迁到 shared/host/loopback-request.ts。 |
| 50、63 | `5c8a3dad` | shared/host/get-host-service.ts。 |
| 53、61、62 | `944c2589` | shared/client/sidebar-entry-anchor.ts。 |
