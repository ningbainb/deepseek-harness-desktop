# Phase 1 成长基础设施实施与交接

> **实施方式** 逐项按测试、实现、源运行验证和证据复核推进，当前任务持续消费本页未完成项。

## 本地删除与恢复

- [x] 在 `packages/dsh-memory/tests/tiered-recall.spec.ts` 从真实服务的导出、三种删除与导入入口复现。JSON 和 SQLite 重开后都将三条已经删除的记录重新插入。
- [x] 扩展 `packages/dsh-memory/src/store.ts` 及共享 Worker 的 `memory-sqlite-endpoint.ts`。删除时在权威快照中同次提交 ID 摘要，核对备份时只读入这一批 ID 的回执。
- [x] `MemoryService.importMemory` 和桌面加密备份恢复都检查已删除 ID，并允许导入其他记录。显式使用已删除的同一 ID 写入返回版本冲突。保存和清空获取写锁后复核当前权限。
- [x] Windows 记忆测试 70 项通过，包含 v1 SQLite、旧 JSON 迁入、并发导入和写入失败回滚。受影响包完成类型检查和构建。
- [x] Windows 桌面定向 Node 测试 18 项通过。源码 Electron 通过一次备份、一次正常恢复，经过记忆删除入口后再次恢复，确认成功跳过旧记录。回执为 `D:/dshshequ/.desktop-build/artifacts/evolution-7.0-phase-0/delete-and-restore-source-e2e.log`。
- [x] 源码 Electron 个性化套件通过，覆盖记忆保留、重启回读、确认清空和损坏文件保留，页面错误计数为零。回执为 `D:/dshshequ/.desktop-build/artifacts/evolution-7.0-phase-0/personalization-source-e2e.log`。
- [x] 功能基线、聚合、文档、SDK 导入边界与运行依赖检查通过。跨平台、完整 7.0 产品回归和真正升级验收各自保持待办。

本单元的备份删除身份对应原记录 ID。已确认的自动建议还有下节的本地来源回执。同一事实的新来源、同步到其他安装与完整旧库覆盖需进一步验收。

## 捕获与来源记录

- [x] 修复 `dsh-memory` 对延迟轮次建议的准入。关闭再开启、主体切换、前一轮结尾及继承事件均不会产生旧建议。通过官方 `observeSession` 核对目标会话、序号、时间及回合，并及时释放租约。取消授权后不读取观测事件，候选提取只分析目标回合的直接用户输入。
- [x] 记忆包 75 项测试及构建通过，覆盖延迟建议仍有授权时的正向用例。复跑 Windows 源码 Electron 加密备份和删除保护通过。首次复跑在加密表单之前等待会话创建超时，改用现有可复用空草稿隔离夹具，保留新会话 RPC 与原生选中断言。回执为 `D:/dshshequ/.desktop-build/artifacts/evolution-7.0-phase-0/passive-memory-encrypted-verified.log`。
- [x] 实时轮次与历史读取均保留 Markdown 缩进，缩进代码里的偏好样例不会进入自动候选。实时采集在轮次开始时记录授权版本，关闭后再开启只采集后续轮次。恢复中断和 fork 补写的结束标记被排除。
- [x] 持久候选提交 SQLite 前等待官方 SDK 的会话持久化检查点，并复核采集授权。会话未落盘或授权在等待期间撤回时不保留候选。临时候选保持原来的进程内流程。100 项记忆测试和构建通过。Windows 源码 Electron 经公开的 `session/prompt` 保留真实缩进，重启后只恢复真实偏好的待确认候选，并能确认和读取来源轮次。回执为 `memory-turn-source-red.log`、`memory-turn-source-build-tests.log` 和 `memory-turn-source-native.log`。
- [x] 自动候选按独立用户消息解析引用和代码，排除 HTML 的代码块与块引用。轮次进行时只保留首条合格候选和剩余读取额度，提交仍经过现有授权与来源检查。105 项记忆测试和构建通过。首组 22 条固定输入重验全过，新增的 12 条固定输入也全过。回执见 [Phase 7 本机文本输入质量](phase-7.md#本机文本输入质量)。
- [x] Windows 源码 Electron 快照 `86f5f884` 通过官方 `session/prompt` 发送缩进代码和 HTML 块引用，重启后的待确认列表排除两种示例，保留的直述偏好可确认并查回来源序号。回执为 `memory-html-message-boundaries-native.log`。

- [x] 通过发布版 SDK `session/event` 与可持久验证的来源查询采集正常回合。捕获本地主体、工作区、会话、事件序号、授权版本、评估用证据类型。仅采集被授权的观察，实验崩溃恢复时原始会话仍是权威。
- [x] 原事实写入通过 `dsh-memory`。用户个性化确认和模型返回保持明确区分。保留同一会话、fork、过期授权、遇到关闭回合仍未持久化的定向测试。 [原生复盘及确认记录](phase-2.md#空闲对话记忆复盘)
- [ ] 去重和游标在对应记录事务内发布。逾期、重放、线程中断和错误校验不能重复生效。验证大历史首轮与后续增量，避免在热路径扫描完整历史。

用 Windows Electron 44.7.0 和发布版 SDK `0.2.3-alpha.2` 实测合成会话的第 100,000 号事件。当前 `readEvent` 返回一条记录，实时路径复制 100,001 条事件，冷启动路径从偏移 0 请求完整日志。官方持久化句柄 `open(id, 'read')` 和 `read(100000, 1)` 返回一条且无需列举会话。默认 Zstd JSONL 在首次打开时解码完整压缩日志，同一版本再次读取复用解码结果。用 SDK 追加一条后重新启动，目标读取仍返回一条，首次打开解码完整日志的 100,002 条事件。两次冷读的解码输入均与日志文件大小一致。默认后端的物理增量读取仍待完成。回执为 `session-capture-sdk-large-history-evidence.json`，复验脚本为 `session-capture-sdk-large-history-probe.mjs`。

相同发布版的官方 SQLite 后端在 Windows 隔离进程中写入 100,000 条合成事件。冷打开读取句柄时没有选择帧数据，读取序号 99,950 只返回一个压缩帧并解码 64 条事件。追加一条并重启后，新序号仅读取一个单事件帧。查询计划仍检查前缀帧的结束序号，接近末尾的诊断评估了 1,562 个帧条件。首次写打开读取全部帧。

首次读取能从 JSONL 前向导入并保留原文件摘要。官方导出包含迁移后追加的事件，也能恢复分支的精确继承边界。旧 JSONL 读取仍停在迁移前的序号，复制包含绝对路由标记的数据目录会触发 `SESSION_STORAGE_IDENTITY`。发布前还需验证新增事件的回退可见性及数据根搬迁。回执为 `sqlite-session-persistence-evidence.json`，复验脚本为 `sqlite-session-persistence-probe.mjs`。

### 会话存储逆向复验

Windows 使用 6.2.2 发布依赖中的官方 JSONL 后端验证离线逆向恢复。通过 SDK 导出和回放，完整读回五个原会话 ID、追加的回合和切点 6、9，并在回到 JSONL 后继续追加。逐条写入旧根时可见混合状态。完整暂存后改名到此前不存在的目录，从目标根首次冷读即可取得全部会话。回放后的普通分支使用新分配的独立存储段。回执为 `sdk-storage-reversal-evidence.json`，复验脚本为 `sdk-storage-reversal-probe.mjs`。

独立补充试验使用正式 WorkspaceRegistry、本地附件 SDK 和会话 ZIP。仅恢复日志会重新生成工作区 ID，并丢失归档、置顶、顺序和附件读回。连同原工作区存储域、ZIP 附件恢复后，工作区身份与状态及附件 SHA-256 均一致。发布前还需验证 Desktop 对已有根的切换和中断恢复。回执为 `sdk-storage-reversal-cohort-evidence.json`。

### 已确认来源的重放保护

- [x] 在 `packages/dsh-memory/tests/tiered-recall.spec.ts` 验证同一会话、序号和时间的观察在确认后只接收一次。用替换已有条目再删除的路径验证来源与资产 ID 解耦。覆盖 JSON、SQLite 重开和并发确认。
- [x] 在权威记忆库增加私有的已确认回合回执。键由 Session 标识、已校验的事件位置和事件时间计算，SQLite 查询只看索引。回执随用户确认与快照原子提交，随有效旧 JSON 迁入 v1 数据库。模型调用产生的建议维持已有确认路径。
- [x] 通过内置被动建议路径调用来源准入，并在查询之后复核最新授权。删除资产仍保留来源回执，阻止后台再次生成。手工建立的新条目保持独立身份。
- [x] Windows 源码 Electron 使用实际会话、隔离环回回复、待确认查询和记忆确认入口。观察到一条会话记忆与一条仅包含摘要的回执。证据为 `source-confirmed-turn-memory.log` 和 `source-confirmed-turn-memory-check.json`。
- [x] 覆盖独立的本地成长授权与完整旧版应用回退。记忆候选采用下节的独立授权。 [Windows 桌面档案往返](#windows-桌面档案与中断恢复)

### 对话成长证据

桌面所有者可在本机成长概览单独开启、暂停或关闭。启用后，从 SDK 实时回合中识别本人在普通会话里直接输入的明确纠正和记忆请求。账本保存授权版本、证据类型及会话和工作区定位符。

SQLite 事务检查授权代次、开始时间与来源唯一性。暂停保留有效记录，关闭在同一事务清空记录。近期统计覆盖 30 天，账本最多 128 条引用。待核验队列限 32 条，按会话顺序处理。

有官方持久化服务的 Host 先提交待核验引用，再唤醒核验队列。来源仍在本机运行时，核验器等 SDK 刷盘完成才打开来源。核验逐步复查当前主体、工作区和授权版本，用一个只读句柄按三个准确序号查证回合起点、用户输入和正常结束。引用摘要绑定 SDK 输入身份和原始文本。确认、推进会话游标和移除引用同时提交。短暂检查点、读取或结算失败采用有界退避。来源不符时移除引用，授权变化撤销旧待处理项。

Windows 源码 `18ecddec` 在实际对话中让 SQLite 结算写入失败，确认引用和失败重试已落盘，再强制终止已核验的隔离进程树。重启后从确切原始来源补记一条并推进游标，再次冷启动保持一条。撤销后证据与游标清除。全程仅发出一次显式环回对话，恢复模型请求、标题请求和页面错误均为零。回执为 `windows-conversation-growth-recovery-18ecddec.json` 和 `windows-conversation-growth-recovery-proof-18ecddec.json`。同一产品路径的正常采集回执为 `windows-conversation-growth-live-35966b05.json`，Memory 237 项测试及构建通过。

Windows 源码 `fc2424d9` 的空闲复盘回归验证了前台活跃和电池状态下延后处理、接通电源空闲时生成建议、冷启动保留同一候选，以及原生确认、忽略、撤回授权和拒绝旧候选。三次显式环回对话之外，成长模型、付费和标题请求均为零。回执为 `windows-conversation-idle-after-growth-recovery-fc2424d9.json`。

Windows 源码 `b1b33c83` 通过正常采集和待结算时的进程中断恢复。正常回归核对四条原始来源。中断回归确认重启后只补记一条，再次启动保持一条，关闭后清理记录和游标。恢复期间模型调用和页面错误均为零。回执为 `windows-conversation-growth-checkpoint-b1b33c83.json`、`windows-growth-checkpoint-recovery-b1b33c83.json` 与 `windows-growth-checkpoint-recovery-proof-b1b33c83.json`。当前编译 Worker 与 `c9332ec6` 的同一七阶段往返也通过，回执为 `windows-growth-capture-v1-roundtrip-b1b33c83/report.json`。

Windows 隔离试验复现首次写入采集队列失败时，原会话已持久化但重启未能恢复采集。当前观察器对短暂写入错误按会话顺序重试，并在每次尝试前核对授权。若 Worker 已提交但回复丢失，仍会唤醒已授权的队列处理。真实 SQLite 故障注入复验中，序号 4 写入失败后恢复并先结算，序号 9 随后推进游标。新进程核对两条官方来源、拒绝重放。258 项 Memory 测试通过。回执为 `growth-admission-recovery-evidence-3176709b.json` 与 `growth-admission-ordered-retry-candidate-evidence.json`。

隔离候选 `4b2e4796` 的首次 Windows 源码复跑缺少本地生成的组件入口，拓展坞设置启动失败。核对 16 个未变化的包及 614 份原运行文件摘要后，复跑通过真实桌面中断恢复。目标回合只补记一次，再次启动未重放，撤权后清除证据。成长模型请求及页面错误均为零。回执为 `windows-growth-admission-source-recovery-proof-4b2e4796.json` 与 `growth-candidate-generated-output-4b2e4796.json`。

同一 Windows SDK 试验在已预热的存储逐轮追加五条事件。两次精确位置校验分别触发默认 JSONL 解码全部 100,006 和 100,011 条事件，稳定版本再次读取则命中缓存。回执为 `growth-live-append-redecode-evidence-3176709b.json`。热路径的物理增量读取及首次入队成功前强制退出的恢复仍待验收。冷启动只从已持久化且可再次核验授权的来源继续采集。

源码 `4dd1c489` 的 Windows Electron 官方 SDK 探针核对了刷盘返回值。没有对应写句柄时，SessionStore 与持久化服务的刷盘均返回成功，但权威日志仍可能缺少目标回合。同一序号写入内容不同的来源后，版本和大小变化也无法证明输入摘要一致。现有精确校验在两种情况下都保留原游标。对照持有实际写句柄，从 100,001 条事件追加并刷盘两批各 5 条事件，提交前没有额外读取，冷启动仍能精确验证并拒绝重放。正常 Desktop 观察器需要 SDK 提供绑定会话实例和持久化服务的提交回执，才能使用该热路径。回执为 `growth-warm-durability-contract-evidence-4dd1c489.json`。

实际 `c9332ec6` 旧编译 Memory Worker 与 `18ecddec` 完成七阶段 SQLite v1 往返。旧版读取已验证的证据，暂停和恢复时清除旧待处理项并保留已验证的证据与游标，关闭时清空三类记录。新版重新授权后拒绝重放三个旧引用。每阶段的 SQLite 版本与完整性校验通过。回执为 `windows-growth-capture-v1-roundtrip-18ecddec/report.json`。

已实际验证旧版 `4bf691ad` 编译 Worker 读取并更新同一 v1 SQLite 的记忆。新版重开后核对旧版写入、初始授权和确切引用，拒绝重放并清理撤销的证据。回执为 `conversation-growth-old-worker-roundtrip.json`。 [中英文操作说明](preview-workflows.md)

源码 `a2a509b0` 的 Windows 源码 Electron 用真实设置和对话入口完成默认关闭、开启、运行中暂停、恢复、重启和撤销。9 次显式环回请求产生 3 条纠正与 1 条记忆请求的来源。4 条来源均核对了 SQLite 与持久会话的准确事件，重启后在普通编辑器提交的新纠正可确认，关闭后的引用为零。试验关闭了独立的 Prompt Pilot 预测，标题、成长、付费请求和页面错误均为零。记忆与设置包共 597 项测试通过。本机搜索、工作区隔离与原有记忆确认在源码 `2358c148` 复验通过。回执为 `windows-conversation-growth-a2a509b0.json` 和 `windows-local-search-for-conversation-growth-2358c148.json`。

## 授权、候选和资源

### 本地待确认队列

- [x] 在现有记忆 SQLite 内增加主体独立的保留授权和候选表。授权默认关闭。通过原有记忆设置和本机授权路由切换，撤销时以同一事务清除保留候选。
- [x] 每主体最多保留 32 条，七天到期。条目只包含从直接用户输入提取的短候选和对应的事件定位资料。读取时排除过期条目，下次入队时清理。确认前复查原来源及会话权限。模型建议沿用原进程内待确认流程。
- [x] 用授权代次拒绝旧投递。同一来源只占一个持久位置，现有来源回执仍抑制重复。确认与从队列移除在写入正式记忆的同一事务内进行。
- [x] 记忆包 82 项测试及受影响构建通过。独立 MemoryStore 实例验证重启、跨主体、容量、到期、撤销与并发。Windows 源码 Electron 经设置入口、正常聊天、重启后的待确认视图和确认操作验证同一候选的完整流程。回执为 `source-retained-turn-memory-retry.log`。首次 Playwright 检查在异步设置保存前超时，复测同时等待真实的设置值和界面勾选状态。
- [x] Windows 源码个性化对照验证重启、清空和损坏数据保留，报告的页面错误为零。旧版 `4bf691ad` 编译记忆模块在隔离 fixture 读取和更新 v1 记录后，现版仍读到同一候选。回执为 `personalization-with-retention-source.log` 和 `old-memory-runtime-queue-compatibility.json`。
- [x] 忽略持久候选时，原子移除候选并记录来源摘要。原回合重放和其他窗口对旧候选的确认遵守这一决定。切换至拓展坞的待确认标签页时主动刷新一次。83 项记忆测试通过，Windows 源码 Electron 从真实入口验证忽略、重启和确认。首轮端到端测试发现拓展坞显示旧列表，修复后按原断言复验通过。回执为 `source-retained-turn-dismissal-retry.log`。隔离数据库检查为一条拒绝摘要、一条确认摘要和零待确认条目，记录在 `source-retained-turn-dismissal-check.json`。

- [x] 新增长成授权、暂停和撤销的 Host 契约。范围采用 `dsh-user-scope`。从现有 UI 接入最少手势。现有自动建议选项只授权对应记忆建议。 [对话成长证据](#对话成长证据)
- [x] 在资产所有者中实现待处理、接受、拒绝和撤销生命周期，以及按来源重新校验的跨重启恢复。候选内容如可通过授权来源校验时复取，则仅保存引用。并发确认和撤销执行一次。 [引用候选的生命周期](phase-2.md#空闲对话记忆复盘)
- [ ] 使用现有 SQLite Worker 与任务持久化入口。确定容量、并发、闲时、前台抢占、重试、退避和磁盘失败的验证。控制资源参数依据实测，业务操作中的容量错误以状态反馈。
- [x] 新安装和 6.2.3 旧档迁移在实际桌面源码入口核验。用分阶段事务和受控中断验证失败恢复。迁移或回退依据已提交权威资料核对。 [Windows 复验与迁移恢复](#windows-桌面档案与中断恢复)

## 任务审核回执

- [x] 回归用例复现已有 100 条记录时，审核动作成功但写入回执抛出 `evidence is invalid`。沿用现有记录上限，优先淘汰最旧的未完成动作。任务看板 309 项测试、类型检查和构建通过，编译后的 SQLite 账本重开后仍有 100 条记录，原有成功记录和本次回执均保留。证据为 `task-review-full-audit-sqlite.json`。
- [x] 在任务详情增加最近一次成功执行的成果验收。通过 `dsh-user-scope` 核对当前本地会话所有者。用户可确认通过、标记仍需修改或撤销。旧执行状态映射出的 `accepted` 初始显示待验收。
- [x] 反馈写入已有 SQLite Worker 的私有表。来源摘要绑定任务、执行、会话和执行起止时点。保存前核对当前来源与反馈版本，旧窗口冲突时返回当前版本。任务删除或替换执行后同事务清除对应反馈。首次为旧 JSON 任务验收时使用现有复制迁移，测试验证了原 JSON 字节相等。
- [x] 任务看板 311 项测试、类型检查和构建通过。旧 `4bf691ad` 编译 Host 在隔离 v1 SQLite 上读写任务后，新 Host 读到同一条有效反馈。回执为 `task-run-feedback-old-runtime.json`。
- [x] Windows 源码 Electron 通过拓展坞打开看板、新建任务并执行。一次环回回复后，验收通过的决定重启可读，标记待修改和撤销分别产生版本 2 和 3。SQLite 最终仅保留空决定和版本 3。没有付费请求和页面错误。复跑时发现已有 Git 证据的挂接稍晚于任务状态，测试改为等待完整凭证再对比账本，保留原逐项相等断言。回执为 `task-run-feedback-source-settled.log`。
- [x] 任务复盘使用独立的本地主体授权，默认关闭。启用后，接收后续任务验收决定的来源版本。验收更新、替换或删除来源时同步处理引用。30 天内按最新发布最多保留 128 项，暂停保留有效引用，关闭清除相应主体的复盘引用。
- [x] 共享工作区的任务结算、审核证据和引用使用同一 Host 账本版本提交。实时结束与重启对账共用结算入口。模拟 Host 写入失败后重试，合并另一个窗口的修改并沿用原执行；重复提交时保留已存在的审核结论。
- [x] 任务看板 317 项测试、类型检查和构建通过。Windows 源码 Electron 捕获到一次结算 PUT，同时携带执行结果和审核证据。重启后的用户验收和本机复盘继续通过，付费请求和页面错误均为零。回执为 `shared-task-atomic-source.log`。
- [ ] 对话级纠正、测试结果证据和跨资产增量游标继续在各自来源核验。统一的成长授权、资源调度和外部开销控制仍待接入。

## 接续输入

Phase 0 的 [Windows 基线](../../archive/7.0-evolution-phase-0/windows-baseline.md) 保留可比较的运行条件。优先测量 real-runtime 历史读取和后台资源，再实施这两条路径的长期性能预算。上游研究和权限契约用于后续每个领域的精准读取。开发工作树不承载桌面测试版的持久数据。

## Windows 桌面档案与中断恢复

隔离启动使用专用 Home、userData、临时系统档案和文档目录。往返试验使用同一档案分别启动 6.2.3 解包程序和当前源码入口。包内桌面入口与记忆模块已与基线 `acd8f413` 比对。以加载入口、包体和源码摘要区分两端，包体回执为 `windows-623-roundtrip-package.json`。

源码 `2edd4ea6` 完成旧版、当前源码、旧版、当前源码四次启动。旧版实写一条会话记忆，当前源码读回并生成待确认候选。回退时旧版读取同一对输入与结束事件，正常更新原记忆。再升级后原记忆 ID 及更新仍可读取，成长授权、候选 ID、内容摘要和源事件位置保持一致，候选通过记忆界面确认并核对保存后的来源。回执为 `windows-desktop-profile-roundtrip-2edd4ea6.json`。同源码的新档案本机搜索、工作区隔离和记忆确认回执为 `windows-local-search-for-roundtrip-2edd4ea6.json`。

独立的 Community Home 恢复试验使用隐式 Home 选择。测试在真实迁移持久化 `TARGET_PREPARED` 后终止隔离 Electron 进程树，随后直接启动当前源码。在同一事务中完成数据验证、Runtime 健康验证和提交，最终进入 `CLEANUP_PENDING`。通过真实 Renderer 的记忆接口及目标 SQLite 读回测试记录，同时核对旧目录四个文件的 SHA-256。回执为 `windows-community-home-interruption.json`，并附有 `windows-community-home-interruption-{prepared,resumed}.json` 两份事务日志。

Community Home 与档案迁移的 28 项 Node 测试通过。Windows 安装程序的升级及卸载、macOS 与 Linux 原生迁移继续按发布工作流验收。

### Windows 数据目录迁移与原档案回读

移动数据目录先逐项核对复制内容，再用原运行时配置启动所选目标。新进程通过官方 SessionPersistence 列举已存会话。默认 JSONL 由 SDK 校验文件头，带存储路由的会话还逐项核对对应的 `stat`。应用保持工作区入口等待，获锁后验证原事务、目标身份和该运行时的就绪状态再提交。

已重现 SQLite 文件复制后列表可见而会话读取返回 `SESSION_STORAGE_IDENTITY`。目标启动在发布就绪前拒绝失效的路由，通过原迁移事务恢复先前的选择字节并请求重启。目标已被独立选择或内容发生变化时，归属校验会保护该副本。

Windows 源码 `47dba657` 用独立档案复验两种结果。JSONL 目标完成提交，原目录与目标目录都能读回全部七条原始事件。SQLite 在目标启动时拒绝失效路由，恢复字节一致的原目录选择，重新启动后由真实窗口和官方 SDK 读回全部七条事件。另两项试验通过普通运行时启动和停止，以及中断迁移时保留较新的目录选择并恢复损坏设置。回执为 `windows-relocated-session-catalog-47dba657.json`、`windows-runtime-provider-after-relocation-47dba657.json` 与 `windows-interrupted-settings-relocation-47dba657.log`。

新的迁移在源运行时关闭管道和账号回调后调用官方 `SessionPersistence.flush()`，生成当时可见会话 ID 的加盐摘要。目标启动核对源清单中的每个 ID，并验证可见会话的存储路由。若 SDK 漏列原会话，即使目标会话总数相同，迁移也会回退。迁移日志在提交或回退后移除摘要清单。旧的待启动迁移保留目标路由校验。

源码 `e9862e9f` 在 Windows 用真实桌面迁移入口通过三项原生验证。测试将目标中的一个 JSONL 会话替换为另一有效会话，保持总数一致。新运行时拒绝提交，桌面按原字节恢复目录选择，并通过窗口和官方 SDK 读回两条源会话的全部事件。完整目标正常提交，SQLite 路由失效后也恢复原历史。152 项相关 Node 测试全部通过。运行时提供方另行通过实际启停和模拟安装器启动失败后的恢复。回执为 `windows-relocated-session-identities-e9862e9f.json` 和 `windows-runtime-provider-catalog-e9862e9f.json`。

固定官方 SDK `0.2.3-alpha.2` 的 Windows 独立试验在不同绝对路径重建六条 SQLite 会话。冷启动核对全部逻辑会话 ID、头部、事件与继承事件数，核对三份保留的 JSONL 字节、工作区成员及顺序和一份内容寻址附件。第二个进程新增六条事件，第三个进程验证结果，源目录的 13 份持久文件摘要一致。回执和复现脚本为 `sqlite-forward-rebuild-evidence.json` 与 `sqlite-forward-rebuild-probe.mjs`。

已知父 ID 和物理共享断点可通过 SDK 重建具名分支边。独立对照改变物理共享断点和匿名分支的父日志后，官方导出仍逐字节一致。试验为这类会话保留完整的逻辑历史及继承事件数，并使用独立日志存储。产品端的自动 SQLite 跨根迁移及物理分支拓扑验收仍待完成。

### Windows 安装事务与卸载检查

源码 `6aca95c0` 的隔离原生 NSIS 用例全部通过，共 19 项。用例使用正式 NSIS 宏和独立注册表路径，覆盖新装、升级、中文路径、旧卸载器错误、被中断事务、损坏负载和恢复。每项均检查会话文件保留。回执为 `windows-installer-lifecycle-nsis-6aca95c0.log`，其应用负载为合成夹具。

生产 Setup 验收记录两份安装程序和每次已安装 ASAR 的摘要。卸载完成须核对主程序、ASAR 和卸载器均移除，并逐字节复核卸载前的配置与会话。守卫和验证器的 Windows 测试覆盖卸载延迟、残留文件及用户数据被更改。生产 Setup 的完整升级与卸载由[隔离 Windows 工作流](../../../.github/workflows/desktop-three-platform-release.yml)执行。现有开发机预检发现已注册的桌面应用和已有 Home，正式安装验收仍待隔离运行环境。

安装包复用校验对比当前声明式工作台资产、直接依赖和 ASAR 中的旧包名转发。`c9332ec6` 的新解包候选对照了 1,078 个文件和 54 个工作区包身份。已有 6.2.3 解包候选也通过了各自源码的校验，交叉使用不同源码的候选包会被拒绝。

`c9332ec6` 的 Windows 解包候选通过实际启动、预设深链和任务看板工作树审查。回执为 `windows-evolution-candidate-smoke-verified-c9332ec6.log`。变更后的安装器审查与复用相关 Node 测试共 34 项通过。

同一轮打包生成 `DeepSeek-Harness-Desktop-Setup-6.2.3-x64.exe`。安装包大小为 397,869,733 字节，SHA-256 为 `6ca4c730fe69f4b02864cf0c6f4a8f4f4490ae213620d333a45569d3bac52356`。标准打包校验、发布清单及可执行文件签名状态复核通过。本地候选未签名，源码早于单字检索修复。回执为 `windows-evolution-setup-c9332ec6.json`，真实覆盖升级和卸载仍待隔离主机验收。

在 Windows 开发工作树加载构建环境，然后可用以下命令运行两项试验。旧版参数指向已核对来源的解包程序。

```powershell
. .\scripts\use-build-env.ps1 -Mode test
$env:PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN = 'false'
node apps/dsh-desktop/scripts/verify-evolution-home-migration-interruption.mjs
$previousDesktop = 'D:/dshshequ/dsh-release-623/apps/dsh-desktop/dist/win-unpacked/DeepSeek Harness Desktop.exe'
pnpm --filter @ningbainb/dsh-desktop exec node scripts/verify-local-search.mjs --verify-conversation-memory-review "--previous-desktop=$previousDesktop"
```
