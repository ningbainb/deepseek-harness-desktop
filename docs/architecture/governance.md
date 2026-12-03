# 工程架构地图与变更边界

从仓库根目录运行 `pnpm --silent architecture:map` 可以导出 JSON。报告以 pnpm 实际识别的工作区为包清单，列出每个包的目录、同名工作区依赖声明及其类别和版本约束。实际安装版本和模块身份由锁文件及 `pnpm runtime-graph:check` 校验。文件图的每条边都指向被依赖方，包含静态值导入、显式类型导入、字面量动态导入和字面量 require。报告还列出同名且函数体相同的顶层函数候选。

`workspaceArtifactImports` 记录包名导入实际解析到工作区 `lib` 或 `dist` 的文件，并包含导入者、说明符、包名和边类型。包根及产物文件的真实路径须归属同一工作区包。源码图仍负责环与分层检查，构建产物引用用于解释安装后依赖的去向。

工作区依赖沿用清单中的声明名和版本约束。声明通过 `workspace:` 别名或相对路径引用另一个工作区时，依赖条目的 `target` 记录真实包名。已解析的产物引用保留原导入说明符，`packageName` 记录实际工作区包名。声明和安装是独立证据，只有实际解析到工作区的文件才会进入源码边或产物引用。

架构门禁另检查显式 `workspace:` 运行时依赖的包级环，覆盖必选及可选依赖。开发依赖和 peer 声明继续出现在报告中。对注册表版本的身份校验仍由运行时依赖门禁负责。

`runtime-graph:check` 用 YAML 解析器读取锁文件，以 `packages` 段的非空 `resolution` 为运行时身份包的解析证据。`snapshots` 段描述已解析包的依赖关系，无法为缺失的包解析记录提供证据。冲突诊断从 `importers` 读取依赖章节、声明范围和已解析版本。

`runtime-deps:check` 将 Git 跟踪的 `lib` JavaScript 归到对应的插件清单，通过与架构图共用的语法树读取值导入。它检查静态、动态和字面量 CommonJS 引用，认可已声明的运行时依赖、可选依赖和 peer。两阶段构建的 `lib/types` 中间文件由运行时入口及相对导入决定是否计入检查。

架构图、Candidate Matrix、Desktop 源码来源校验与运行时身份门禁通过 `pnpm -r list --depth -1 --json` 取得真实工作区，再用 `pnpm-workspace-projects.mjs` 加载清单。目录通配和排除规则由 pnpm 解析，架构图与来源校验共用工作区别名解析。来源校验仍核对实际安装路径和聚合包的运行时加载路径。运行时身份门禁从 Desktop 和入选的插件工作区读取必选及可选依赖，npm 别名按实际包名检查。插件家族扫描继续服务按目录发现发布输入的入口。

`pnpm architecture:check` 在 CI 中检查静态值导入形成的环，包括安装后实际解析到工作区源码的包名引用。对插件 src 下的模块，同时纳入相对类型引用，包括手写声明、类型重导出、import() 类型查询及 import type = require()。出现环时输出闭合文件路径。扫描输入为 Git 工作目录中已跟踪及未忽略的新 JS/TS 源码，含测试；已删除文件从图中移除。常规构建输出、供应商代码和 fixtures 目录被排除，无构建步骤的工作区主入口单独纳入。包名解析使用当前安装的依赖图。同名 registry 副本与编译产物保留在包级依赖和运行时检查中。计算出的模块名、SDK 注入和 Cordis 挂载需要结合下面的契约清单阅读。重复函数的检测范围是至少 120 个字符的具名顶层函数体；短函数、方法及异名同义实现仍需人工检查。

## 从需求找到所有者

| 修改的概念 | 权威位置与调用方向 | 验证入口 |
| --- | --- | --- |
| 客户端界面与样式 | 插件 client 半区消费官方 slot、locale 与主题；共享设置卡片来自 shared/client/settings，发布用副本由脚本同步 | sync-shared:check、对应插件 Vitest、skin-center:check |
| 桌面设置浮窗 | settings-window-state.mjs 持有 CSS 像素几何规则和保存值的校验。注入控制器复用同一个几何函数，从 DOM 取可用区域并负责拖动、缩放和渲染 | 设置浮窗状态单测、注入控制器测试、源码 Electron 设置窗口回归 |
| 业务规则 | 插件 core 持有纯规则，host 适配官方服务，client 负责交互；任务、记忆、模型选择按插件归属 | 各包 tests、feature-baseline:check |
| API 与通道 | Electron preload、IPC、私有管道和远程 LAN 网关分别有独立边界；请求、响应、调用面、取消策略与认证主体由 transport 清单登记 | docs:check、插件路由与隔离测试 |
| 状态与持久化 | runtime 拥有会话和工作区；用户范围插件管理 principal；桌面壳持有窗口偏好；移动页面持有导航和实时订阅 | data-ownership 清单、迁移测试、移动视图测试 |
| 数据访问与缓存 | 移动 api.ts 负责 RPC，mux.ts 管理事件连接，messages.ts 折叠事件；模型目录由提供方查询和刷新 | 移动 API、mux、消息折叠及模型目录测试 |
| 配置与环境 | package.json、锁文件、aggregate.yml、profile 组合分别负责声明、解析、挂载与启动配置；Windows 缓存和临时路径从 use-build-env.ps1 设置 | aggregate:check、runtime-support:check、runtime-graph:check |
| 错误与重试 | api-retry-policy.mjs 负责缺省 API 重试；移动 rpc.ts 区分传输与服务异常，views/presentation.ts 提供显示文案 | 重试策略单测、移动端错误及取消测试 |
| 日志与可观测性 | log-store.mjs 负责桌面日志队列与滚动，log-redaction.mjs 负责日志和诊断共用的凭据遮盖，telemetry-config.mjs 和 telemetry-client.mjs 负责遥测配置与传送，启动计时单独采集 | desktop/test 下的日志、遥测和启动测试 |
| 权限与身份 | 主 runtime 权限、renderer 权限、OS 凭据、远程配对和插件资源所有权分别在各自信任边界执行 | transport 中的 authPrincipal、远程 gate 和 isolation 测试 |
| 名称与目录 | npm name 是包标识，目录和安装位置由 pnpm 提供；新插件和宿主/客户端半区遵循 packages/AGENTS.md | 导出的 packages 图、包级类型检查、dsh-imports:check |
| 公共基础设施 | shared/tsdown.client.ts 管构建预设，family-package-manifests.mjs 管插件家族清单发现 | 发布、文档、链接、质量和运行时图测试 |
| 三端正式版资产 | desktop-distribution-layout.mjs 定义安装包、更新资源和原生分发凭据名称。finalize-three-platform-receipts.mjs 负责正式资产集合及公开清单 | 三端工作流、分发凭据、转发布及官网契约测试 |
| 桌面标签与版本下限 | shared/desktop/desktop-release-version.mjs 管理标签语法和版本数字段。网站与桌面使用同步副本，Git 版本下限脚本负责版本证据 | 发布元数据、版本下限、安装验收、更新发现及官网测试 |
| 桌面更新通道 | release-channel.mjs 管理 Stable、Beta 和更新元数据的映射。update-mirrors.mjs 管理下载线路。偏好存储保留缺失、损坏及显式选择的状态 | 通道偏好、更新器、三端打包参数及发布清单测试 |
| 发布下载地址 | shared/desktop/release-downloads.mjs 管理发布仓库、GitHub 资产路径和内置 CDN。官网保存已验收标签，桌面按下载线路探测与回退 | 官网检查、受管副本门禁、更新器镜像路由测试 |
| 测试与交付 | 插件构建与单测、结构门禁、源码 Electron E2E、原生平台打包分层执行。发布验收以原生作业为准 | 根 verify、desktop:regression:e2e、三端 release 工作流 |

状态模式、标识映射及回滚范围见[状态所有权清单](data-ownership.json)。传输与原生依赖另有[接口清单](transport-inventory.json)及[原生能力清单](native-dependency-inventory.json)。官方 runtime 与桌面壳的历史边界见[Runtime 决策](desktop-4-runtime-boundary.md)。

## 架构决策

1. 发布版本检查和制品收集需要相同的完整清单，profile 链接另有 scope 筛选，审计只遍历实体目录。六个命令共用清单发现，保留各自排序、解析及报错语义。aggregate.yml 是另一种挂载标记，缺失 package.json 的聚合目录仍需被发现，因此聚合工具继续从标记出发。
2. 安装时由 pnpm 拒绝它识别的工作区循环；源码级静态环由 TypeScript AST 检查。引入新的包级依赖前，可沿报告中的导入路径找到已有的反向依赖。类型引用、动态加载与运行时服务注入有不同的初始化语义，分别记录。
3. 移动 App 持有导航和 MuxClient 生命周期，三个视图直接消费 API 和展示函数。将查询留在根组件再向下传递会扩大视图参数。将共享操作放回已有 API 后，子视图可独立测试。包通过 src 子路径导出源码，因此 App.tsx 继续导出旧名称，内部调用方已完成迁移。
4. 路由清单必须指向仓库实际存在的文件或目录。兼容跨包复合路由的多个来源以及显式的官方 SDK 包引用。缺失迁移测试、失效本地源路径和缺少所有者均会使门禁失败。
5. 两个预设插件分别发布到 npm，各自携带注册、目录同步和格式校验代码。权威源码位于 `shared/host/presets`。沿用已有生成机制可保留旧导入路径，且无需让任一插件依赖另一个插件，或给用户额外安装运行时包。CI 核对每份副本的内容和归属，并检查发布依赖及旧声明入口。同步命令与检查使用同一套差异判定，仅重写缺失或内容漂移的目标。
6. 输入框的行布局、键盘焦点和菜单定位由官方会话工具栏与菜单组件负责。Git 图标挂入 `conversation.input.left`，分支名进入菜单、原生提示和无障碍名称。ACP 工作台通过当前会话的原生命令入口打开，实际启动与发送仍使用 Electron 的交互证明。
7. 桌面 Dock 通过官方插件列表打开“实验性插件”。官方 SDK 拥有清单、权限和筛选状态，设置插件只负责本次导航。当清单就绪时点击“更多”；清单为空、用户切换面板、连接代次变化或组件卸载时结束等待并释放订阅。SDK 类型沿用设置包的 `settings-sdk-adapter.ts` 入口。
8. 性价比模式的模型目录由 `model-catalog.ts` 查询，选择器只负责显示和重试意图。普通打开复用在途请求与 30 秒成功缓存。单次查询 10 秒超时，选择器在 12 秒内给出结果。用户在界面超时后明确重试时，加载器可以替换仍未完成的读取。并发读者取得最新结果，旧响应无法改写缓存。此规则也适用于经默认专家模型校验的首次引导入口。

9. 工作台的状态行、宿主命名空间与活动订阅由 `shared/workbench` 提供，各插件携带同步的源码副本。配对手机通过自己的传输读取这些投影。审批参数、设备审阅凭据和最终决定由 Host 持有。手机在未收到确认时重新读取详情，只在有新凭据、显示当前参数后接受下一次明确操作。单条请求的状态与取消信号由移动端审批组件管理。IM 管理接口使用同一 Host 契约，调用方只把匹配的 Host 回执标为已确认，独立安装仍可提交决定。
10. 私有桌面隐私设置、本地主机书签、桌面只读旁问和手机配对网关分别声明其调用方和授权边界。清单门禁核对独立路由的身份、路径与所有者源码。书签只保存名称与规范化源地址，连接能力和信任状态由 Host 适配器实时提供。
11. Profile 文件读取与补丁参数映射由 `profile-files.mjs` 和 `profile.mjs` 管理。启动、提示定制和技能市场各自负责激活提交与回滚。托管 Git 与预设共用 `zip-central-directory.mjs` 读取经典 ZIP 目录，各读取器分别执行自己的文件名、目录、文件头、限额和写入规则。
12. 架构图与 SDK 导入门禁共用 TypeScript 语法树识别类型、值和动态引用。SDK 审计报告与 CI 门禁读取同一份受控路径清单。手写且无需构建的桌面管道入口也计入扫描。
13. 独立手机页面由 `mobile/locale.ts` 按浏览器语言首选顺序匹配，采用 SDK 的英文回退。页面标题、辅助标签和交互文案跟随语言变化，模型名称、会话名和用户内容保持来源提供的文本。

14. 手机任务页持有用户当前选择的工作区查询。回退、再次选择及页面卸载都会取消该查询。MuxClient 持有当前会话的事件源和后备历史读取，实时流恢复或会话切换时回收旧查询的结果，历史分页仍由 Host 授权。
15. nbfast 的文本编辑、批量替换和 AST 改写按目标文件的真实路径协调 Host 内的写入。在发布临时文件之前重新检查内容摘要。AST 模块继续拥有多文件预览与失败回滚，替换工具按原契约报告已经完成的文件。其他进程在最后一次摘要检查和系统重命名之间仍可修改目标。
16. SDK 导入门禁在每个历史引用位置分别限制引用总数与运行时引用数。减少依赖或改为只导入类型在限额内可直接进行。适配器文件按完整路径匹配，目录按路径段匹配。架构图沿已解析的运行时引用检查插件 core、Host 与 Client，包括经过共享模块的动态加载与 require。报错列出从入口到违规目标的完整路径。
17. 更新器、日志分析与遥测 Worker 使用同一份更新错误码分类。按结构化 HTTP 状态、机器错误码和旧错误文本依次取证。日志写入、读回和启动诊断共用 log-redaction.mjs 的凭据遮盖规则，启动诊断另外处理路径、敏感结构和内容排除。
18. IM 设置文件的读取、规范化及原子替换由插件按文件路径串行处理。管理请求遇到损坏文件时保留原始数据和已加载配置，公开的容错读取仍供已有调用方使用。nbfast、Win Control 与 IM 的文件事务位于 shared/host/private-settings-file.ts，由同步清单发到三个独立 npm 包。前两个插件全量保存设置，IM 在同一队列中读取原值并合并。普通保存直接替换，Windows 拒绝覆盖已有文件时才移出旧文件并支持恢复。
19. 飞书和钉钉的 StreamConnection 统一管理端点发现、套接字、心跳和重试。各适配器保留自己的鉴权、数据包与业务事件。插件卸载和通道重启使上一代回调失效。
20. Profile 的五组运行清单归 profile-bundle-catalog.mjs 所有，profile.mjs 保留原导入路径。补丁生成和功能基线共用 aggregate-manifest.mjs 读取目录与 Cordis 行。声明为内建、团队运行时、聚合子包和皮肤的条目须在对应的运行位置验证。
21. nbfast 写入的工作区由当前会话确定。工具在等待文件队列和检查点后，重新核对会话、目录、设备、Host 沙箱与取消状态。只读预览沿用原接口，旧 Host 的权限查询继续由同一入口适配。
22. 聚合来源拥有各自 Cordis 行的完整内容。生成器保留配置、顺序与禁用标志。功能基线使用 SDK 的 YAML 方言和补丁合成器判定有效挂载，另行检查插入 ID 重复及来源目录归属。Win Control 设置文件持有用户偏好，Profile 中的受管块提供桥接配置，运行时的显式会话授权属于 WinControlGate。独立安装器消费调用方提供的设置，Host 安装器在发布前读取当前值。偏好已保存而桥同步失败时，Host 返回含已保存值的部分成功回执，界面用同一入口重试。
23. 三端发布预检、标签发布及转发布使用同一模块读取原生作业上传的资产和凭据。模块以原始平台校验记录和逐文件 SHA-256 生成公开清单。转发布叠加现有标签、运行次数和预检凭据校验，在修改下载目录前逐项核对证据。平台打包器负责原生格式、签名与更新器元数据。历史 AppImage 校验由旧清单接口显式启用。
24. 原生分发检查、Windows 安装验收、发布汇总及官网静态检查共享安装载体命名和角色。测试展开 electron-builder 的文件名模板，核对 CI 上传规则及网站实际选择的下载项。独立发布的网站还能使用历史 AppImage，macOS ZIP 由更新器使用。
25. 正式版版本号和标签解析由网站可直接加载的纯模块提供。全量 Git 仓库用本地标签，浅克隆向 origin 查询实际引用。候选预检校验允许的后缀，运行时更新器按完整 SemVer 处理预发行优先级。官网记录可继续指向早于源码候选的已发布版本。
26. 三端打包参数、发布清单和更新器使用同一通道映射及平台元数据文件名。缺失或损坏的旧偏好回退到 Stable，显式提交的无效值报错。全新预发行安装和预发行打包各有独立的默认值判定。下载线路解析供偏好存储和镜像路由复用。
27. 下载地址代码以受管副本进入安装包和独立 Pages 站点。官网用已验收标签决定是否公开镜像链接，桌面客户端探测读到下载样本后才将线路标为健康。内置镜像归属 Desktop 发布仓库，用户指定的代理规则保留各自的路径模式。探测记录用于排序，失败后依序尝试备用线路。
28. 桌面正式版和独立 Beta 作业共用发布元数据入口。Beta 发布要求精确匹配的预发行标签推送。无依赖的 release-channel-contract.mjs 供发布作业、打包清理和运行时共用，release-channel.mjs 负责完整 SemVer 比较和用户既有状态。
29. 桌面的公开 GitHub 提供方沿用 electron-updater 的下载和正式版发现。Beta 发现通过受管标签规则读取同一项目的预发行与正式资产，校对元数据版本并保留原标签。平台缺少 Beta 更新文件时读取可用候选，正式版补充查询使用有限等待时间。
30. 桌面匿名统计资源的字段和端点校验由 telemetry-config.mjs 持有。正式版、Beta 和 Preview 共用一个原子资源写入入口。安装包验收复用运行时规则并对无效资源报错。桌面运行时独立决定当前调用是否允许读取正式端点。
31. release-signing.mjs 持有 Windows 发布签名凭据的识别与显式策略解析。Beta 作业依凭据是否配置决定自动策略，输出布尔值。签名验证归发布清单命令，直接启动验收仍使用显式无签名的候选产物。
32. macOS 和 Linux 打包脚本固定各自目标，通过 package-native.mjs 完成主机检查、通道解析、目录准备与构建调用。三端的打包子进程和环境由 package-command.mjs 管理。备用 pnpm 版本取自工作区 packageManager 字段。Windows 安装器保留独立的阶段编排与批处理适配。
33. 桌面分发命名由 desktop-distribution-layout.mjs 持有。清理使用版本化的已知归档匹配，打包验收另外发现额外归档。Windows 发布清单、磁盘中的待发布文件与更新元数据复用安装包和块图的版本绑定，支持历史 path 更新记录。
34. CI 的版本元数据命令将桌面分发规则用于校验与确切上传路径。仅解析预览和历史资产的命令使用相同命名规则。Ubuntu 24 验收从其检出版本重新计算预期文件名，并与构建作业输出和收据核对。Windows 失败诊断保留单独的产物选择策略。
35. release-file-digests.mjs 持有发布资产的流式 SHA-256、可选 SHA-512 和读取期间文件一致性检查。Windows 签名校验、更新元数据和转发布凭据保留各自判定，复用同一次读取取得的摘要。
36. Windows 发布写入由 writeReleaseMetadata 根据同一份安装包摘要生成校验和和清单。单文件写入复用桌面原子替换器。写锁协调发布元数据写入，清单最后提交。普通写入失败会回滚校验和，进程中断留下的不一致会被独立验收门禁拒绝。
37. 三端工作流将下载的原生文件与作业独占的输出目录分开。预检只提交凭据。发布和转发布先验证暂存副本，要求 Windows 清单覆盖安装包及其全部配套文件，再整体提交输出。历史显式合并入口保留其旧清单语义。
38. ControlCenterStore 持有桌面智能操控的浏览器与电脑设置及故障计数，锁内完成读改写。Profile 只投影已保存配置。原子替换由桌面 SDK 适配器负责，配置文件继续使用私有权限。
39. ImportLedgerStore 持有外部会话导入回执和重试目标，使用桌面文件锁与原子替换。发现列表与批量预览各从一份台账快照查询。当前台账缺失才读取旧版记录，保留其目标和已知日期。实际会话仍归 Host 存储。
40. desktop-data-location.mjs 持有已选 Home 的格式与校验，供常规启动、搬迁验证与断电备份筛选复用。desktop-data-migration.mjs 持有搬迁阶段与恢复顺序。选择文件、日志和回滚字节沿用各自的格式，由桌面适配器原子替换。
41. startup-crash-recovery.mjs 编排备份优先级、损坏归档和消费规则。两类来源都提交同一份已校验字节。旧文件在发布前按原字节归档，替换使用桌面原子写入。Community 备份保留给版本迁移使用。
42. desktop-migration-backup.mjs 持有 4.1、4.2 和 5.3 的版本备份目录、内容身份与发布规则。同一 ID 使用文件锁串行验证和发布，直接复用完整备份，保留残缺副本。启动恢复通过同一模块发现已发布目录。各版本继续持有自己的 marker 和配置迁移规则。
43. desktop-migration-journal.mjs 持有各版本的迁移日志状态和每份日志的写锁。健康提交与回滚执行核对原准备记录。各版本定义备份范围和自己的配置变更，4.1 保留 PREPARING 的恢复规则。协调器保有反向执行顺序和回滚的全量预检。
44. desktop-startup-migrations.mjs 持有跨版本健康提交决策。它先预检各版本，再发布记录并依次提交，直到记录的所有迁移尝试完成。重启按现有记录续办。备用启动遇到待提交或损坏记录时保留设置，防止回滚部分已确认的迁移。
45. 同一协调器记录并恢复跨版本回滚。完整和备用启动共用 Home 锁、持久记录和反向校验。完成的同一层只复用原结果。完整启动在回滚完成后才允许捕获新快照，备用启动继续保有设置恢复提示。
46. desktop-migration-versions.mjs 持有版本备份文件顺序及日志状态，供迁移和启动恢复共用。有匹配日志的备份按设置摘要核对已读字节。缺少有效日志的已知版本规范目录按内容 ID 验证。其他历史目录保留原恢复契约。
47. repair-state.mjs 持有直接启动状态及回退原因。主进程用它投影安全状态，渲染器和通知复用原因标题并按界面展示各自详情。遥测保留独立的发行协议和维度许可规则。
48. product-telemetry-policy.mjs 持有 Desktop 和 Worker 共用的产品事件维度。接收端按协议应用历史限制，并独立验证字段、批量大小和请求。手工上传模块组装与离线加载测试共用入口，发布汇总按真实查询验证所接收维度。
49. ProductTelemetryClient 持有进程内事件队列、定时发送、在途批次和送达判定。授权撤回与最终退出共用清理入口。更新准备按剩余期限处理批次，超时后保留未发送记录交给常规定时器，客户端继续接受后续诊断。已尝试发送的批次沿用失败后丢弃的契约。
50. product-telemetry-policy.mjs 持有 Desktop 与 Worker 共用的事件批量和 UTF-8 字节上限。Desktop 在入队时序列化事件，按原始字节、分隔符与信封选择批次，协议由实际入批事件决定。Worker 继续保留 HTTP 请求、历史协议与下载点击的各自校验。
51. DesktopUpdateChannelStore 持有更新通道与下载线路的联合快照。偏好在同一文件锁内读取、合并和原子替换，Electron 只应用已保存的快照。Stable 转 Beta 时由同一写入队列根据当前通道请求原生确认，打开确认框期间释放文件锁。首次 Beta 初始化仅写入仍然缺失的偏好文件。
52. DesktopUpdateController 在发起检查时确定该次尝试的通道。下载、安装和冷却记录沿用原尝试的通道。用户选择的通道决定下次检查，底层更新源的配置在在途检查或下载期间保持稳定。DesktopUpdateCheckStore 分别持久化两个通道的冷却，首次保存时迁入历史单通道记录。
53. startup-diagnostics.mjs 负责从收集结果生成日志摘要和诊断包，按所选扩展名序列化的入口供导出流程复用。用户选择的文件由 atomic-write-adapter.mjs 原子替换，同进程对同一路径的导出依序提交。为长文件名使用短暂存名，提交时保持用户指定的名称。
54. BoundedLogStore 持有日志文件名、轮转和写入顺序。尾部读取核对轮转前后的同一代文件，最多尝试三次，先对整段现有历史脱敏再取尾部。诊断期限会取消尾部读取，读取不会加入写入队列。导出返回结果后，已提交的结果日志继续沿用写入和退出的等待规则。

依赖图中的 `duplicateFunctions` 保留所有物理重复位置。`independentDuplicateFunctions` 将同一源码和受管副本折算为一个修改位置，`mirroredDuplicateFunctions` 给出已匹配的源与目标。只有同步清单和函数体同时匹配才能折算。从另一代皮肤移植的像素绘制和行情函数仍作为独立实现列出。

当前变更批次、证据及后续核查记录在[治理进度与任务池](governance-progress.md)。[5.7 治理记录](../archive/architecture-governance-5.7.md)保留已验证的历史批次。

## 桌面状态与插件契约的归属

| 修改内容 | 修改起点 | 契约与验证 |
| --- | --- | --- |
| 修复结果与插件归档快照 | 修复流程或归档服务定义字段，immutable-snapshot.mjs 生成只读副本 | 支持由普通记录、数组和标量组成的数据。测试验证嵌套对象身份、深冻结和源对象可修改性。 |
| 可选文件 | read-file-if-present.mjs | 路径缺失返回 undefined，其他错误向上传播。调用方决定读取 Buffer 或 UTF-8 文本、是否解析以及损坏后的恢复策略。 |
| 私有桌面 JSON | atomic-write-adapter.mjs 的 writePrivateJson | 四个使用相同编码、文件权限 0600、创建目录权限 0700 的状态存储共用该入口。视图、数据结构和更新队列由各状态所有者维护。 |
| 其他已迁移文件 | 对应的状态所有者调用适配器的 writeFileAtomic | 窗口偏好、profile 和连接器目录缓存沿用默认文件权限 0666 再应用 umask。网关、更新偏好、连接器状态/密文与 QQ 配置明确指定 0600。保持现有目录创建规则和序列化字节。 |
| 模型目录与设置选项目录 | value-mode 的 model-catalog 和 web-ui-settings 的 plugin-options-directory | 视图和加载器从数据所有者取得同一契约。原有视图子路径继续导出公开类型。 |
| Git 分支选择器 | dsh-git-graph 的 BranchChip 与 slot-contracts | 工具栏使用当前会话的工作区。切换、创建、搜索分支和打开图谱沿用原宿主接口。历史源码类型仍从原位置导出。 |
| 工作区 Git 子进程 | shared/host/workspace-git-env.ts | AionUI 和 Git 图谱分别保留执行、错误及重试策略。共享实现清除继承的仓库定位和整组索引配置变量，让 Git 使用所选目录。 |
| Profile 文件与目录项 | 桌面 profile-files.mjs | Profile 准备、隔离恢复、插件暂存与归档共用目录项存在性判定。检查保留断链，只有 ENOENT 表示缺失。事务路径另按原有平台策略刷盘，各自负责回滚次序。 |
| 首次提示与版本引导 | 桌面 version-prompt-state.mjs | 星标提示和更新引导各自串行处理自己的状态文件，共用已展示的版本历史、原子写入及认领规则。升级引导独立处理 pending 状态。 |
| 本地 HTTP 来源 | shared/host/loopback-request.ts | 七个独立 npm 包分别携带同一检查函数。路由先核对 socket、Host、浏览器来源，再按自己的主体、令牌或请求头契约授权。CI 验证每个受管副本。 |
| 回环 URL 主机名 | shared/host/loopback-hostname.ts | Settings Bridge 与 Remote Web 共用 WHATWG URL 标准化后的主机名判定。请求授权和 socket 信任仍由各自路由决定。 |
| 本地路由 JSON 应答 | shared/host 的 private-json-response.ts、no-store-json-response.ts、no-referrer-json-response.ts | 三份源分别对应既有响应头及失败时序。允许调用方在序列化失败后返回错误的路由，沿用先序列化的应答函数。独立 npm 发布使用 CI 检查的受管副本。 |
| Cordis 动态配置读取 | shared/host/config-field.ts | Live Stats、Remote Web 和 Task Board 共用直接值或 getter 的取值规则，各插件保留自己的默认值和读取时机。 |
| 桌面主进程授权的 JSON 请求 | dsh-desktop-compat 的 desktop-json-post.ts | 会话导入和工作区文件打开在读取请求体前核验本地来源和启动令牌，分别保留 32 MiB 和 1 MiB 上限。业务校验、响应状态和工作区所有者仍由各自路由决定。 |
| Electron 源码验收中的 Host RPC | 桌面 scripts/runtime-rpc-fixture.mjs | 统一请求信封与 HTTP 状态检查。成功路径读取值，负面用例可检查宿主返回的错误；工作区创建夹具支持两种历史回包。 |
| 桌面验收中的启动提示与文件完整性 | 桌面 scripts/dismiss-onboarding-fixture.mjs、file-sha256-fixture.mjs | 通用“继续”只点目标弹窗内的按钮，设置场景还要核验提示正文。安装载体、浏览器及启动计时的文件证据共用流式 SHA-256。 |
| 插件路由验收 | shared/tests/host-route-fixture.ts | AionUI 与 Git 图谱在测试中共用路由注册、字符串响应和写入捕获。各自验证请求头、拒绝分支、SSE 关闭及原始字节。 |
| 桌面与插件的修复路径边界 | shared/host/repair-path.mjs | 四个调用点共用词法包含检查，分别保留真实路径、链接与权限校验。 |
| 可选的 Cordis 服务查询 | shared/host/get-host-service.ts | nbfast、IM Hub、Win Control 共用运行时获取策略。插件保留自己的服务注册和不可用时的业务行为。 |
| 图片输入能力 | dsh-tool-describe-image 的 model-capability | 探测器从 Cordis 注入的 Agent 与 LLM 服务读取元数据。公开包源码子路径单独编译，以验证调用方可以只导入探测器或 Git 芯片。 |

磁盘原子替换、单个 store 的更新队列、跨进程锁和迁移日志解决不同的问题。一次替换成功仅保证读者看到完整文件。涉及读改写的所有者仍负责其原有的串行化、冲突检查或回滚。版本迁移、修复目录以及用户文件恢复保留专门的备份和故障处理。

## 5.7 三个 Wave 的所有者

| 功能 | 修改起点 | 必须保留的跨边界契约 |
| --- | --- | --- |
| nbfast | packages/nbfast | 对外显示名、旧名搜索、工具 ID、修订校验及长输出引用分属不同兼容契约。 |
| ACP | dsh-desktop-compat/src/acp 与 dsh-llm-antigravity/src/client | 按会话选择引擎；Antigravity 的启动与发送需要主窗口真实用户操作。 |
| 文档摄取 | dsh-doc-ingest；附件入口在 dsh-aionui-panel | 文档提取负责边界和大小校验，内容经用户批准才能进入知识库。 |
| 本地搜索 | dsh-local-search；交互入口在 dsh-memory | SQLite 索引按身份隔离，工作区和日期约束由查询执行，向量后端按配置选择。 |
| MCP Apps 与图表 | dsh-chat-artifacts | iframe 消息、来源服务及当前会话绑定，写回调要经过审批。 |
| 工作区检查点 | dsh-checkpoints；消费者包括 Agent、ACP、nbfast、MCP Apps | 独立对象库、预览修订校验及恢复前原生确认。 |

各 Wave 的实现与验收范围见[5.7 测试版说明](../launch/release-notes-5.7.0-test.1.md)。
