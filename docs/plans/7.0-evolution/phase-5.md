# Phase 5 Pilot、Router 与 Budget

## 定时任务的会话查找

- [x] Desktop Host 通过官方 `SessionPersistence.stat` 查询本次定时执行的固定会话 ID。该调用只返回目标会话的存储信息。已完成和已取消的执行继续从原始会话对账，存储查询失败时不创建新的会话。
- [x] 398 项 Desktop 兼容层测试、类型检查和构建通过。测试核对固定会话 ID、已有完成记录、存储失败时停止执行，以及回放过程中不重复发出用户消息。
- [x] Windows Node 24.19.0 使用当前 JSONL SDK，在八个工作区写入 512 个合成会话。存储预热后对会话存在和缺失分别进行七组交替对照。存在时，两种方法耗时的中位数分别为 51.81 和 4.77 毫秒。缺失时分别为 48.37 和 4.36 毫秒。所有结果逐项相符。回执为 `scheduled-session-lookup-jsonl-512.json`，脚本为 `measure-scheduled-session-lookup.mjs`。
- [x] Windows 源码 Electron 先拒绝再授权个人例行任务，等到计划时间后记录一次真实执行并进入待审核。环回服务收到一次执行请求和一次辅助标题请求。回执为 `scheduled-session-stat-native-classified.log`。

## 个人例行任务的标题

- [x] 已审批的标题在发出例行任务的模型请求前写入官方会话标题服务。复用已有会话时保留原来的标题。可选标题服务失败时，既有的任务执行流程继续工作。
- [x] 401 项 Desktop 兼容层测试、类型检查和构建通过。Windows 源码 Electron 使用同一审批流程和环回供应商，仍然只建立一条待审核记录。执行请求为 1，自动标题请求为 0。官方会话清单读回了审批标题。回执为 `scheduled-routine-title-native.log`。

- [ ] 继续确认定时结果在不同授权、崩溃恢复和服务端计费条件下的行为。自动化预算预留、并发结算和真实供应商用量仍待实施。
