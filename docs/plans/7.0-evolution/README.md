# DeepSeek Harness Desktop 7.0 EVOLUTION

7.0.0 的中英双语功能说明、下载校验和使用说明见 [正式版发布说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v7.0.0#中文)。本页保留各源码快照及其实际验收范围。

7.0 的工作在 `codex/desktop-7.0-evolution` 进行。阶段结果链接到独立运行证据，完整产品经历真实验收后才构成 7.0 交付。

| 阶段 | 实现范围与验收 | 状态 |
| --- | --- | --- |
| 0 架构与基线 | 现有功能、NPM SDK、数据与授权、开源源码和许可证、威胁模型、架构决策、改动前性能测量 | [审计与契约](../../architecture/evolution-boundaries.md)，[决策](../../adr/0016-owner-scoped-evolution.md)，[Windows 基线](../../archive/7.0-evolution-phase-0/windows-baseline.md)，扩展测量项仍待完成 |
| 1 成长基础设施 | SDK 事件捕获、增量账本、候选状态、授权版本、资源限额、迁移和恢复。SQLite 候选及相关游标提交可重放 | [实施计划与进度](phase-1.md) |
| 2 Brain 与 Dream | 按授权范围积累可核对的记忆、项目知识和执行经验。Micro、Daily、Deep 增量复盘，来源缺失和删除都抑制再引入，无有效工作时零模型调用 | [实施计划与进度](phase-2.md) |
| 3 Forge 与 Eval | 重复工作识别、技能草案、官方 Skills 的渐进加载、候选评测与版本回滚。冻结独立留出集，质量、费用和延迟有反思闭环及非支配筛选 | [实施计划与进度](phase-3.md) |
| 4 效率 | 统一用量、按模型 Tokenizer、上下文额度、CacheMax、原始工具引用、nbfast 2.0、摘要与交接、推理和输出控制、Loop Guard | [实施计划与进度](phase-4.md)。上下文预算、自适应推理、CacheMax、Loop Guard 与效率遥测卡已落地并实测；待 A–E 完整基准对照 |
| 5 Pilot、Router 与 Budget | 意图确认、事件与定时触发、持久工作流、受用户选择约束的模型调度、多 Agent 开销与升级条件、预算预留和结算 | [实施计划与进度](phase-5.md)，[共享任务结算与恢复](phase-1.md#任务审核回执)，[写入测量](phase-4.md#任务结算的本地开销)。`pilot_compile_workflow`、目录/网页/任务触发派发与中断预算结算已落地 |
| 6 产品整合 | 成长中心、对话反馈、长短周期报告、鲸鱼助手、已有拓展坞的原生界面。开发、办公、学习和内容工作包与 bai 客户端 | [本机成长概览](phase-6.md) 已完成原生 Bento 重构、首次引导、30 天趋势、对话复用证据、鲸鱼提醒、工作包（含剧本与小应用）与 bai v1 客户端，并通过深浅主题及 520px 窄窗实测 |
| 7 产品验收 | 25 项最终交付、22 类独立基准、A 至 E 对照、重复与消融。Windows、macOS、Linux 原生升级和启动，以及中英文指南、迁移和发布说明 | [现有证据及待验证工作负载](phase-7.md)。已完成 Windows 阻断修复与 `opencode-go / deepseek-v4.1-flash` 端到端实测；待 22 类完整基准、bai 服务端与三端 CI 验收 |

## Benchmark 接受标准

22 类基准使用版本化固定输入、独立验收及合成或非敏感数据。范围涵盖简单问答、多轮、长会话、大仓库理解、修复、长测试日志、Excel 与 CSV、多文档、海量记忆、技能触发复用、技能生成、优化回滚、多 Agent、定时执行、Dreaming、预算耗尽、网络故障、长篇输出、跨模型与 ACP、恶意记忆与技能输入、进程中断与恢复、旧版迁移。

同一输入和同一验收规则比较 A 6.2.3、B 仅成长、C 仅效率、D 单项、E 整合。记录验收结果、输入输出及推理 Token、缓存读写和未命中、模型与工具调用、费用、耗时、用户纠正、CPU 和内存。缺失计量保留未知。保留每轮基准失败、置信范围和恢复证据。质量、权限和结果完整性必须通过，才纳入优化收益比较。

## 最终交付检查

- [ ] 可运行产品与两大引擎。记忆治理、经验捕获、Dreaming、技能蒸馏、评测和回滚。
- [ ] 主动自动化、调度、预算、缓存、上下文、nbfast 2.0 与真实成长和效率界面。
- [ ] 四类工作包、bai 客户端与服务契约、隐私安全实现、完整测试与三端真实运行证据。
- [ ] 可复验的性能前后数据、开源参考与许可证、正式架构决策、迁移及恢复文档。
- [ ] 中英文操作说明和更新公告，以及逐项确认的未验证或受阻事项。

源码回归逐期执行受影响的套件及 feature baseline、文档、聚合和依赖边界检查。Windows 使用 Electron 直接运行 `apps/dsh-desktop/src/main.mjs`。macOS 与 Linux 的环境结论来自仓库原生 CI。

## Windows 核心回归

7.0.0 收尾的源码整轮结果、定向复测和桌面端契约结果见 [7.0.0 Windows 源码与契约验收](phase-7.md#700-windows-源码与契约验收)。

隔离快照 `4bf691ad23928b87e8caa477b494764a042e3190` 的 62 项源码核心套件全部通过，共 4,775.6 秒。验收回执为 `.desktop-build/artifacts/evolution-7.0-phase-0/window-source-core-4bf691ad.json`。随后提交的记忆队列、用量、技能和来源变更分别使用各阶段记录的定向源码验收。最后的发布验收以整合分支和原生工作流为准。

第二个隔离快照 `bb02a0e1a901ff89b4620abb754c979c008c4708` 的 63 项核心套件全部通过，共 3,291.4 秒，包含任务看板真实执行、成果验收和重启验证。运行回执为 `.desktop-build/artifacts/evolution-7.0-phase-0/windows-source-core-bb02a0e1.json`。自动任务复盘与后续 nbfast 变更的验证记录在各阶段页面。

第三个隔离快照 `559d4a55e2015a2c92f81573dac8325b8fae7c03` 的 64 项核心套件全部通过，共 3,271.5 秒。发布插件和 MCP Apps 桥接套件各使用一次复跑。回执为 `.desktop-build/artifacts/evolution-7.0-phase-0/windows-source-core-559d4a55.json`。后续技能、专家咨询和设备状态变更以各阶段的定向回执为准。

第四个隔离快照 `73809da64636bd53cb10ebc5510290bc39e59ea6` 完成全部 65 项源码核心套件，64 项通过，总耗时 3,360.0 秒。唯一失败项为 SSH 验证脚本在覆盖发行目录时查找无扩展名的 Electron。修复 `938f2ee8` 后，Windows 源码 Electron 定向通过指纹确认、密码认证、终端交互、SFTP 校验下载、旧凭据迁移和重启。全量及定向回执分别为 `windows-source-core-73809da6.json` 和 `windows-source-ssh-path-native.log`。

第五个隔离快照 `6ecbe8af7b4577a753084c8cd192959a070f329b` 完成全部 65 项 Windows 源码核心套件，64 项通过，总耗时 3,222.4 秒。SSH 套件通过。唯一失败项为原生界面 Beta 套件，两次分别记录到指针离开上下文浮层触发器和流式帧耗时 P95 为 41.6 毫秒。整轮结束后用同一提交、同一 Electron 和原 35 毫秒门槛单独复测，该套件通过。流式帧 P95 为 16.6 毫秒，收到 85 次文本更新。整轮结果保留失败状态，全量及独立回执分别为 `windows-source-core-6ecbe8af.json` 和 `beta-usability-6ecbe8af-isolated/result.json`，首次诊断保存在 `beta-usability-6ecbe8af-integrated-attempts/`。

第六个隔离快照 `b0d74b3065d1699a2db2fa4e802b6b77b449194c` 的 65 项 Windows 源码核心套件全部首次通过，总耗时 3,171.6 秒。使用 Electron 44.7.0 和离线冻结锁文件，校验 81 份生成的运行文件。流式输出套件、SSH、长会话、自动复盘和反复验收均通过。回执为 `windows-source-core-b0d74b3.json`，运行文件记录为 `source-b0d74b3-generated-runtime.json`。之后的定向验证记录在各阶段。 [本机成长预览操作说明](preview-workflows.md)

第七个源码快照 `6043d8a0c1de84e5205f76c26116475a6076d94d` 运行全部 65 项 Windows 核心套件，64 项通过，用时 3,089.1 秒。任务看板重复验收套件在重跑后等待验收状态时超时。同一源码隔离复测中，两次重跑的任务、验收来源和版本回执均核对一致。首次失败原因仍待确认。完整回执为 `windows-source-core-6043d8a0.json`，定向复测为 `task-review-6043d8a0-isolated-diagnostic.log`，受影响的运行文件记录在 `source-6043d8a0-candidate-runtime-files.json`。

后续源码 `844d4bef18006535fb540d06ce27e5571900fbc1` 的任务看板重复验收和性价比模式定向回归均通过。回执为 `windows-candidate-shard-844d4bef.json` 和 `windows-value-mode-shard-844d4bef.json`。同一源码的官方 Runtime 执行 16 个冻结用例各三次，独立复算 48 次观察及 12 份日历文件的验收结果，详见 `skill-invocation-844d4bef-live-runtime/quality-verified.json`。 [技能评测范围](phase-3.md#评测与优化)

源码 `db9938a21b7435c87cfbdf371a4b8574595d0110` 的 Windows 定向回归通过四个套件。覆盖性价比模式推理兼容、成果验收重启、设备门控复盘，以及重复验收后的两种候选基线。回执为 `windows-value-mode-db9938a2.json`、`windows-task-result-review-db9938a2.json`、`windows-task-review-device-db9938a2.json` 和 `windows-candidate-evaluation-db9938a2.json`。

同版本刷新导致排队编辑误报冲突的用例已从失败转为通过，较新账本拒绝旧草稿的检查仍通过。对重跑验收的独立诊断也曾记录到界面冲突与 Host 中已保存的回执，原生偶发冲突和同版本刷新错误是否同源仍待证实。诊断及回归见 `skill-product-eval-native-trace.log` 和 `task-ledger-unchanged-refresh-{red,green}.log`。

源码 `00984a87` 的两项并行日历回归在成果验收前超时。Host 已提交成功记录并返回 200 回执，草稿冲突时界面缺少验收区。确定性回归复现了同一执行在提交记录中结束于 7、在本地草稿中结束于 8 的情况。源码 `11c362e9` 以已提交执行核对回执，保留有冲突的草稿。两项 Windows 原生并行复验通过。失败回执和诊断为 `windows-idle-skill-optimization-00984a87.json`、`windows-manual-skill-reflection-00984a87.json` 和 `windows-task-review-conflict-00984a87-diagnostic.json`。 [日历评测与空闲优化](phase-3.md#评测与优化)

源码 `ba8b725c` 的任务看板重复验收和性价比模式 Windows 源码回归通过，回执为 `windows-skill-trial-ba8b725c.json` 和 `windows-value-mode-ba8b725c.json`。`2025bc30` 修复本地草稿冲突遮住 Host 已核实的验收结果。加入多项试用技能的发送前权限复核后，`6e9a9fd4` 再次通过任务看板回归，核对四次试用状态变更、七次对话请求和重启续聊，回执为 `windows-skill-trial-6e9a9fd4.json`。 [技能试用和版本回滚](phase-3.md#评测与优化)

源码 `34f47a59` 的 Windows 原生定向回归通过性价比模式推理兼容和实际并行委派。首次任务看板回归在进入技能检查前等待验收面板超时，保留回执 `windows-skill-trial-budget-34f47a59.json`。增加 Host 响应和界面状态诊断后，`88ae6103` 通过同一回归，验证冷会话首次读取试用目录，以及评测额度填满、重启和重试。超时未在该次运行重现。通过回执为 `windows-skill-trial-budget-88ae6103.json`。 [评测及试用](phase-3.md#评测与优化) · [并行委派](phase-5.md#性价比模式的并行委派)

源码 `a88fc0c9` 在 Windows 通过技能试用及评测额度定向回归。用真实界面在 v2 建立前冻结 v1 用例，随后对照 v1 完成带留出集来源的 v2 评测。实际任务请求通过 SDK ID 关联验收，改判后只保留当前决定。同一会话后续试用和停用后的对话未增加验收计数。该轮使用本地环回模型，付费请求为零。回执为 `windows-skill-holdout-and-usage-a88fc0c9.json`。 [冻结用例与试用表现](phase-3.md#评测与优化)

源码 `a9f918aa` 新增授权后的自动试用、稳定和退化回滚。首次 Windows 原生验证已恢复 v1，随后因摘要与历史使用相同的回滚文案触发严格定位失败。`c4a51d7b` 分别核对两处显示，自动生命周期套件通过。回执为 `windows-automatic-skill-lifecycle-c4a51d7b.json`。同一提交的原手动试用与评测定向套件通过，复核 48 次额度、重启后的拒绝、幂等回执和手动回滚，回执为 `windows-skill-evaluation-manual-and-budget-c4a51d7b.json`。 [自动试用与回滚](phase-3.md#评测与优化)

源码 `fd90b299` 的两条 Windows 定向回归均通过。两次真实执行并通过验收后，任务看板提示技能机会，保存草案后收起提示。原生设置与内嵌成长概览均显示 v2 稳定时的验收计数和恢复到 v1 的记录。手动试用及 48 次评测额度的重启验收继续通过。两轮付费请求与页面错误均为零。回执分别为 `windows-automatic-skill-growth-fd90b299.json` 和 `windows-skill-opportunity-and-budget-fd90b299.json`。 [任务验收来源](phase-3.md#多次通过验收的任务) · [本机成长概览](phase-6.md#本机成长概览)

源码 `446f248b` 的两条 Windows 定向回归均通过。任务看板从重启前两次已验收的真实日历导出提炼正文，确认保存私有 v1。生成和保存期间模型请求为零。复验涵盖手写草案、手动试用、回滚和重启后的 48 次评测额度。回执为 `windows-skill-distillation-446f248b.json`、`windows-skill-distillation-sqlite-446f248b.json` 和 `windows-skill-manual-and-budget-446f248b.json`。 [从任务验收生成草案](phase-3.md#从任务验收建立技能草案) · [中英文操作说明](preview-workflows.md)

源码 `0bc17ec4` 的两条 Windows 定向回归均通过。后台草案由所有者单独授权，活跃设备推迟处理，接电空闲时增量生成，重启与关闭授权后仍可确认已生成的草案。两条验收来源及一次后台认领在 SQLite 中核对一致。手动生成路径在同一源码独立通过。回执为 `windows-automatic-skill-drafts-0bc17ec4.json`、`windows-automatic-skill-drafts-sqlite-0bc17ec4.json` 和 `windows-manual-distillation-with-automation-0bc17ec4.json`。 [自动技能草案](phase-3.md#从任务验收建立技能草案)

源码 `3176709b97266a673bfa16ac65f0de58b7b6b5ce` 完成 Windows 核心源码回归的全部 80 项，用时 6,027.1 秒。日常皮肤矩阵下 76 项通过、4 项失败，未接受例外或复跑。性价比模式的推理兼容和并行委派均通过。完整回执为 `windows-source-core-3176709b-20261208-085623-929.json`。四项失败的定向复测通过，保留原始整轮失败结果。 [Windows 核心源码回归的四项失败复测](phase-7.md#windows-核心源码回归的四项失败复测)
