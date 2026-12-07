# Phase 4 效率实施与交接

## 用量来源与推理记账

复用 `dsh-live-stats` 已有的 SDK 投影、按步骤去重写入及用量入口。把随步骤到达的供应商用量和本地估算记录到同一账本，旧记录保留原合计与未知来源。使用 SDK 实报的推理计数，作为输出的子项。保留现有用量投影视图和旧账本字段，新增可选计量来源。落地到原有用量中心。

- [x] 用真实 SDK Session 与投影 Host 测试供应商回报、缓存读写、推理分项和全零回报时保留本地估算。推理计数 3 已包含在输出 8 和该步合计 27 内。现有投影缓存升级至 v6，活动步骤重放可恢复用量分项。
- [x] 旧账本的合计保留，来源仍为未知。重开后验证旧数据和新增数据共存，显式回报的零推理计数可区分。112 项用量测试及客户端、宿主构建通过，包含用量中心渲染。
- [x] Windows 源码 Electron 用现有性价比路由夹具验证普通 `max`、性价比回落 `high` 和支持恢复后的 `max`。三次环回回报合计 126，其中缓存读 21、缓存写 9。第四次无用量回报的请求产生 23,094 个本地估算 Token。该夹具的已安装 pi-ai SDK 适配器没有转交推理分项，统计保留未知。回执为 `value-mode-routing-usage-coverage-source.log`。

供应商费用与终端内部指标还需各自有真实的可用入口。当前 DeepSeek 本地价格表只提供估算。后续用量归因仍须覆盖后台任务、跨供应商和 ACP，再进入预算结算。

## 大历史回归

- [x] 在隔离测试窗口中复核重启后的页面已经加载，可选的 Star 提示当时未挂载。改用共享的即时可见性检查，新旧窗口的常规操作也有明确超时。三个受影响的验证脚本和共享夹具均通过语法检查。
- [x] 在含计量变更的开发工作树使用真实 Windows 源码 Electron 验证 Agent 工作。工具结果为 5,242,910 字节，历史正文为 5,242,916 字节。切换、重启及续聊保留了数据，重启时观测到的原生快照为 22,901,265 字节。回执为 `source-large-agent-work-bounded-startup.log`。隔离旧快照的原测试后来也通过，用时 815.9 秒。
- [x] 用修正的夹具复跑 Windows 源码原生回合导航、标签页与模式切换。恢复 20 条原消息，原日志保持一致，空会话切换、草稿保留和原生统计入口均通过。回执为 `source-native-turns-bounded-startup.log`。
- [ ] 用同一工作负载比较大历史渲染和传输开销。测量携带源码、其他插件和原始数据完整性。

## 计价热路径

- [x] 计价首次使用时创建北京时区格式化器，后续请求复用。账本使用同一次计算提供的费率时段计算缓存金额。
- [x] Windows Node 24.19.0 中，每批 2,000 次计算共运行七组交替对照。原实现中位数 248.868 毫秒，复用后 7.108 毫秒。自动峰谷分界和两个固定费率下的结果逐项一致。同源对照的中位数为 203.233 和 206.900 毫秒。输入、源码摘要和样本在 `benchmark-token-price.mjs`、`token-pricing-control.json` 和 `token-pricing-formatter-comparison.json`。
- [x] 源码 Electron 复验性价比路由和回报口径。议会的 13 次环回请求合计 234 个供应商回报 Token，普通会话步骤数为零。回执为 `value-mode-usage-pricing-source.log` 和 `council-provider-usage-source.log`。
## 任务结算的本地开销

基准复用看板的控制器、Host HTTP 路由和 SQLite Worker，比较 `bb02a0e1` 与 `0fd90964`。两组输入在采样前冻结，每个版本按交替顺序各执行七次。耗时从输入结算事件起算，到收到完整账本的写入响应为止。

| 工作负载 | 修改前后写入次数 | 修改前后请求字节中位数 | 修改前后耗时中位数 |
| --- | ---: | ---: | ---: |
| 37 个历史任务中的单次实时结算 | 3 → 1 | 212,197 → 70,900 | 83.0 → 26.6 ms |
| 173 个历史任务中的三次重启对账结算 | 7 → 1 | 3,294,101 → 470,960 | 754.4 → 100.6 ms |

每组最终任务和审核证据的摘要完全一致。原有任务历史、独立 profile 的哨兵和指令隐私检查通过。同版本对照的两组写入次数和请求字节均一致。CLI 复算与首轮比较报告一致，重复测量通过最终账本摘要的强制校验。脚本为 `scripts/benchmark-evolution-task-settlement.mjs`，回执为 `task-settlement-holdout-v1/{manifest,evidence,comparison,comparison-cli}.json`、`task-settlement-holdout-control/comparison.json` 和 `task-settlement-holdout-validation/comparison.json`。

## nbfast 原始输出与表格续读

- [x] 原始控制台结果使用已有转义规则生成 ASCII 字节表，复用逐行预算。对四组样本执行七次交替比较，逐行摘要、总 JSON 字节计数和原文回读一致。ASCII 日志约 5 MiB，中位耗时为 41.3 → 30.6 毫秒，短 ASCII 分段为 19.2 → 12.7 毫秒。第一版分段扫描在密集转义样本中变慢，最终采用字节表。脚本和回执为 `benchmark-nbfast-terminal-cache.mjs`、`nbfast-terminal-cache-baseline.json`、`nbfast-terminal-cache-comparison.json` 和 `nbfast-terminal-cache-lookup-comparison.json`。
- [x] 发布入口的表格分支遗漏已有源码修复 `7719ea8c` 的溢出续读偏移。同步对应构建文件，并从包入口增加空预览和非空预览两种回归。测试样本从偏移 1 开始，预览为空时游标为 1，包含一行时为 2。两条路径均可按顺序读完剩余 5 或 4 行，其他主体的读取被拒绝。回执为 `nbfast-compiled-table-cursor.json`。
- [x] nbfast 178 项测试、类型检查和构建通过。
- [x] Windows 源码 Electron 复验 5,242,910 字节的工具输出和 5,242,916 字节的历史正文。三次会话切换、重启和续聊均保留原文。重启原生快照为 22,901,264 字节，回执为 `nbfast-terminal-large-native-source.log`。
