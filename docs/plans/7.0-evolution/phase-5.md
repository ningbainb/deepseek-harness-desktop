# Phase 5 Pilot、Router 与 Budget

## 定时任务的会话查找

- [x] Desktop Host 通过官方 `SessionPersistence.stat` 查询本次定时执行的固定会话 ID。该调用只返回目标会话的存储信息。已完成和已取消的执行继续从原始会话对账，存储查询失败时不创建新的会话。
- [x] 398 项 Desktop 兼容层测试、类型检查和构建通过。测试核对固定会话 ID、已有完成记录、存储失败时停止执行，以及回放过程中不重复发出用户消息。
- [x] Windows Node 24.19.0 使用当前 JSONL SDK，在八个工作区写入 512 个合成会话。存储预热后对会话存在和缺失分别进行七组交替对照。存在时，两种方法耗时的中位数分别为 51.81 和 4.77 毫秒。缺失时分别为 48.37 和 4.36 毫秒。所有结果逐项相符。回执为 `scheduled-session-lookup-jsonl-512.json`，脚本为 `measure-scheduled-session-lookup.mjs`。
- [x] Windows 源码 Electron 先拒绝再授权个人例行任务，等到计划时间后记录一次真实执行并进入待审核。环回服务收到一次执行请求和一次辅助标题请求。回执为 `scheduled-session-stat-native-classified.log`。

## 个人例行任务的标题

- [x] 已审批的标题在发出例行任务的模型请求前写入官方会话标题服务。复用已有会话时保留原来的标题。可选标题服务失败时，既有的任务执行流程继续工作。
- [x] 401 项 Desktop 兼容层测试、类型检查和构建通过。Windows 源码 Electron 使用同一审批流程和环回供应商，仍然只建立一条待审核记录。执行请求为 1，自动标题请求为 0。官方会话清单读回了审批标题。回执为 `scheduled-routine-title-native.log`。

## 任务更新时间与租约

- [x] 初次分配、续租、接管和排队等待均保留任务卡片的修改时间。计划推进和执行结算继续记录各自的变化。327 项任务看板测试、类型检查和构建通过。
- [x] Windows 源码 Electron 实测，首次租约在任务创建约 45 秒后写入，任务修改时间仍等于创建时间。随后例行任务按时运行一次并进入待审核，官方会话仍使用审批标题。回执为 `task-lease-modification-time-native.log`。

## 已开始执行的任务对账

- [x] 对已交给执行器的定时任务，先按固定会话核对已记录的结果。在开始新一轮前再读取当前模型和外发策略。默认模型移除和个人例行任务外发策略变化均有可重放的历史用例，核对时产生的模型请求为零。
- [x] 403 项 Desktop 兼容层测试、类型检查和构建通过。前景专用模型和不符合当前外发策略的排队提示词仍在发送前被拒绝。回执为 `scheduled-reconcile-before-model-unit-build-final.log`。
- [x] 重启时常规执行未准入，Host 对过期的历史分派可使用只读检查。只接受当前格式、原工作区、固定会话及准确调度消息关联的结束事件。原租约与分派标识保留，普通待执行任务仍按原准入规则处理。另一 Host 已接管时丢弃旧观察。
- [x] 331 项任务看板及 404 项 Desktop 兼容层测试、类型检查和构建通过。首份回执使用兼容 JSON 账本。随后在 Windows Node 使用真实 SQLite 账本与官方 JSONL SDK 重跑，同一类完成记录从执行中变为待验收，缺少结束事件和工作区不符的记录逐项相等。两组新模型请求均为零。回执为 `scheduled-read-only-recovery-build-tests.log`、`scheduled-read-only-recovery-sqlite-jsonl.json` 和 `verify-scheduled-read-only-recovery.mjs`。

## 定时任务的原始完成时间

- [x] 定时任务结算使用已核对回合的结束时间，并对 Run 和执行记录写入同一时间。对账时更新任务卡片的修改时间。缺少可用来源时间时沿用收到结算结果的时间。
- [x] 在真实 SQLite 账本和官方 JSONL 会话中模拟一小时后恢复。相同已完成任务的验收耗时由 3,600,000 毫秒修正为原始回合记录的 2,400 毫秒。原分派标识及租约核对一致，工作区不符或缺少结束记录的样本仍待处理，两组新模型请求均为零。331 项任务看板和 404 项 Desktop 兼容层测试、类型检查和构建通过。回执为 `scheduled-original-duration-sqlite-jsonl.json` 和 `scheduled-original-duration-package.log`。
- [x] Windows 源码 Electron 运行一条例行任务，从官方 `session/page` 读取回合完成时间，与任务执行和 Run 两份记录逐项相等。环回耗时为 230 毫秒，执行请求一次，标题请求为零。回执为 `scheduled-original-duration-native.log`。

- [ ] 继续确认定时结果在不同授权、崩溃恢复和服务端计费条件下的行为。自动化预算预留、并发结算和真实供应商用量仍待实施。

## 性价比模式的并行委派

- [x] 性价比模式引导主控优先通过官方 `subagent` 传递独立子任务，任务包包括目标、必要材料、权限及预算限制、验收标准和返回证据。依赖已完成父会话历史的任务仍可使用官方 `subagent_fork`。
- [x] Windows 源码 `34f47a59` 中，简单问答走主控并创建零个子会话。并行场景中两位执行 Agent 分别使用配置的执行模型和 SDK 文件读取工具。北账的请求保持等待时，主控已收到南账证据。放行后对两份实际文件读回记录，界面汇总为 19。原会话的历史标记只出现在主控的请求中。当前回执为 `windows-value-mode-delegation-34f47a59.json` 和 `windows-value-mode-compatibility-34f47a59.json`。
- [ ] 合成模型负责测试任务拆分和工具选择。真实模型的调度质量、费用、多 Agent 硬预算和五种配置消融需分别验收。
