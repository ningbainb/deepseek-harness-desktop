# Phase 4 效率实施与交接

## 用量来源与推理记账

复用 `dsh-live-stats` 已有的 SDK 投影、按步骤去重写入及用量入口。把随步骤到达的供应商用量和本地估算记录到同一账本，旧记录保留原合计与未知来源。使用 SDK 实报的推理计数，作为输出的子项。保留现有用量投影视图和旧账本字段，新增可选计量来源。落地到原有用量中心。

- [x] 用真实 SDK Session 与投影 Host 测试供应商回报、缓存读写、推理分项和全零回报时保留本地估算。推理计数 3 已包含在输出 8 和该步合计 27 内。现有投影缓存升级至 v6，活动步骤重放可恢复用量分项。
- [x] 旧账本的合计保留，来源仍为未知。重开后验证旧数据和新增数据共存，显式回报的零推理计数可区分。112 项用量测试及客户端、宿主构建通过，包含用量中心渲染。
- [x] Windows 源码 Electron 用现有性价比路由夹具验证普通 `max`、性价比回落 `high` 和支持恢复后的 `max`。三次环回回报合计 126，其中缓存读 21、缓存写 9。第四次无用量回报的请求产生 23,094 个本地估算 Token。该夹具的已安装 pi-ai SDK 适配器没有转交推理分项，统计保留未知。回执为 `value-mode-routing-usage-coverage-source.log`。
- [x] 兼容专家咨询识别 SDK 的错误和取消结束帧，丢弃失败后的部分建议，保留已收到的用量，并释放会话深度限制。性价比包 103 项测试、类型检查和构建通过。Windows 源码 Electron 经过真实路由、`consult_expert`、环回 HTTP 400 和后续成功咨询。主控拿到失败回退结果后完成回合，下一次咨询正常执行。环回回执为 `expert-sdk-terminal-native-source.log`。
- [x] 兼容专家咨询采用 SDK Agent 当前会话标识，分别读取会话路由、限制并行深度和记录用量。104 项性价比测试、类型检查和构建通过。Windows 源码 Electron 挂起第一个会话的咨询，另一个会话完成咨询和回合后放行第一个，两个会话都收到各自结果。回执为 `expert-sdk-session-native-source.log`。
- [x] 按 SDK 的当前回合执行已有的专家调用次数上限。咨询在发送供应商请求前占用名额，覆盖已失败的尝试和仍在进行的请求。106 项性价比测试、类型检查和构建通过。Windows 源码 Electron 在同一回合请求两次咨询，环回服务只收到第一次。回执为 `value-mode-expert-turn-limit-native-source.log`。
- [x] 按 Markdown 标题边界提取专家回复的各节，保留嵌套标题和围栏示例。107 项性价比测试、类型检查和构建通过。Windows 源码 Electron 验证长开头之后的建议正文完整到达主控，代码示例里的标题和示例之后的指令均保留。回执为 `value-mode-expert-markdown-native-source.log`。

用量中心分别展示 DeepSeek 参考估算和按请求保存的委派估算。委派统计读取桌面本人所建会话在本机账本中的历史回执，按币种列出已知金额，同时计数费用未知的请求。展示范围独立于图表日期。供应商账单对账和 ACP 费用仍待接入。 [委派请求的估算与回执](phase-5.md#委派请求的费用估算)

## 已验收执行的模型费用

任务看板从 SDK 准入消息绑定到确切的前台执行。每次实际模型请求包含当时配置的模型费率快照和供应商回报的计数，同轮重试逐次记录。已知金额按币种汇总，缺少可核对用量或费率的请求计为未知。委派汇总仅读取该输入消息对应的性价比模式回执。费用查询要求当前桌面所有者及仍有效的验收凭证。

源码 `022b4d9c` 的 Windows 源码 Electron 用环回适配器在用户验收后显示 USD 0.00004。修改费率并重启后仍读到原金额，改判为待修改后旧凭证失效。Task Board、Desktop Compat 和 Value Mode 共 1,366 项测试通过，覆盖权限、来源替换、无费率、重试和跨重启读取。三条原生回执为 `windows-task-model-cost-022b4d9c.json`、`windows-value-mode-delegation-for-task-cost-022b4d9c.json` 和 `windows-task-result-review-for-task-cost-022b4d9c.json`。

实际供应商账单、单独计价的审查和工具请求、后台费用分摊以及多工作负载的成功任务平均费用仍待实测。 [中英文操作说明](preview-workflows.md)

## 大历史回归

- [x] 在隔离测试窗口中复核重启后的页面已经加载，可选的 Star 提示当时未挂载。改用共享的即时可见性检查，新旧窗口的常规操作也有明确超时。三个受影响的验证脚本和共享夹具均通过语法检查。
- [x] 在含计量变更的开发工作树使用真实 Windows 源码 Electron 验证 Agent 工作。工具结果为 5,242,910 字节，历史正文为 5,242,916 字节。切换、重启及续聊保留了数据，重启时观测到的原生快照为 22,901,265 字节。回执为 `source-large-agent-work-bounded-startup.log`。隔离旧快照的原测试后来也通过，用时 815.9 秒。
- [x] 用修正的夹具复跑 Windows 源码原生回合导航、标签页与模式切换。恢复 20 条原消息，原日志保持一致，空会话切换、草稿保留和原生统计入口均通过。回执为 `source-native-turns-bounded-startup.log`。
- [x] 在同一冻结源码快照中仅切换两份管道实现，用同一合成 V0 历史测量真实 Windows 渲染。结果和后续定位范围见本页的原生大历史渲染记录。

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

## 大历史的本机管道传输

桌面和 Host 在现有 v3 私有管道握手中协商原始字节分片。旧端继续使用已有 JSON 分片。两种帧均验证声明大小、顺序、SHA-256、UTF-8、消息类型和断流，保留 512 KiB 控制帧和 32 MiB 逻辑消息上限。验收保留完整快照和后续追加记录。

同一个 6.2.3 开发快照 `d4a2228d` 上冻结三组输入，实际 Windows 命名管道经本机计数中继，每个版本交替执行七次。回读后的 SHA-256 每次一致，新旧客户端和 Host 交叉测试也逐字节一致。

| 工作负载 | 管道响应字节 | 首帧中位耗时 | 两端与计数中继 CPU 中位耗时 |
| --- | ---: | ---: | ---: |
| 约 10 KiB 小快照 | 10,514 → 10,537 | 1.08 → 1.18 ms | 低于测量分辨率 |
| 8.1 MB ASCII 日志 | 10,806,512 → 8,102,343 | 108.6 → 49.9 ms | 124 → 47 ms |
| 24.9 MB 混合历史 | 33,263,931 → 24,939,905 | 372.0 → 221.4 ms | 438 → 250 ms |

小快照响应与请求各增加 23 字节协商标记。小快照耗时接近同版本对照波动，普通 Fetch 不发送协商标记。此处耗时到 Node 侧拿到首帧为止，界面渲染耗时仍需单独测量。复现脚本为 `scripts/benchmark-evolution-pipe-history.mjs`，输入和源码摘要、原始样本及新旧配对结果在 `pipe-history-holdout-v1/{control-comparison,candidate-comparison-final}.json`。

116 项相关测试通过，覆盖 V0 和 V3 会话历史、双向流、流量控制、断流、回退和快照完整性。Windows 源码 Electron 打开相同会话，三次切换并重启、续聊。5,242,910 字节工具结果、5,242,916 字节历史正文和 22,901,264 字节渲染端快照保持完整。回执为 `pipe-history-holdout-v1/pipe-agent-work-native-source.log`。

## 原生大历史渲染

冻结 Windows 源码快照 `559d4a55`，使用 Electron 44.7.0 和同一份 2,843,662 字节的合成 V0 历史。只在 `d4a2228d` 与 `828e697a` 之间切换两个管道模块，先跑两次同版本对照，再交替执行五对样本。每次使用新隔离 Home，冷打开后重启。12 份回执全部通过原始输入、迁移备份和可见消息尾部校验，各渲染 10 条用户消息、50 个流程项，页面错误为零。

| 计量 | 旧管道中位数 | 新管道中位数 | 配对差值中位数与范围 |
| --- | ---: | ---: | ---: |
| 冷打开至观察到首条消息 | 2,453 ms | 2,570 ms | +117 ms，−24 至 +554 ms |
| 冷打开最长 Renderer 主线程任务 | 1,445 ms | 1,488 ms | +43 ms，+15 至 +81 ms |
| 重启后确认已还原消息 | 538 ms | 536 ms | −1 ms，−14 至 +4 ms |

首次消息指标包含 500 毫秒的观测窗口。两次同版本冷打开相差 114 毫秒。单独的诊断运行确认约 10.68 MB 的快照实际走了字节分片。原生冷打开与此前 Node 管道首帧属于不同计时范围。当前样本中冷打开中位更慢，主要可见开销为约 1.4 至 1.5 秒的 Renderer 长任务。后续需定位该任务和复测更多历史样本。回执为 `renderer-history-pair-v1/{manifest,summary,native-wire-diagnostic}.json`，配对驱动为 `run-native-renderer-pipe-pairs.ps1`。

冷打开采样中，侧栏返回控件用于判断原生按钮是否参与布局的 `getClientRects` 调用链累计约 484 毫秒。改用 `ResizeObserver` 追踪原生按钮的布局尺寸，更新后采样中该调用链消失。另一路布局读取仍占约 452 毫秒。Windows 源码目录选择与工作区验收保留原生侧栏折叠、仅一个原生展开入口及无头部会话的回退入口。AionUi 测试 252 项通过、1 项跳过，类型检查和构建通过。

固定新管道，只替换 AionUi 客户端，两组各跑五次。全部样本保留原始输入、迁移备份及重启后的可见消息。冷打开的配对差中位数为 0 毫秒，范围 −437 至 +187 毫秒，最长主线程任务由 1,477 毫秒变为 1,451 毫秒，配对差中位数为 −23 毫秒。回执为 `renderer-sidebar-pair-v1/{manifest,summary,candidate-cold-open-cpu-profile}.json` 和 `native-sidebar-layout-directory-picker-source.log`。冷打开采样可使用 `verify-large-legacy-history.mjs --profile-cold-open`。

额外的布局隔离诊断在十轮合成输入的分页前置检查处结束，当时已从第 1 轮展示。另生成 64 轮、962 个事件和 5 MiB 文本的合成历史。默认布局与试验布局均从第 40 轮加载到第 15 轮，成功跳转第 20、42、64 轮。重启前后可见消息一致，输入和备份校验通过，页面错误为零。该轮与核心回归并行，只用于验证分页和选择优化方向。回执为 `synthetic-history-paged-v0-manifest.json` 和 `renderer-paged-history-{baseline,contained}.json`。

### 单条大回复布局试验

64 轮样本的最近窗口有 25 条各约 40,956 字符的原生助手答复。试验对达到 32,768 个 UTF-16 码元的答复启用屏幕外布局延迟。14 项渲染测试通过，10 轮和 64 轮样本通过屏幕、打印、重启及完整性检查。初测回执为 `renderer-long-assistant-{wide,paged}-screen-print.json`。

后续在同一隔离快照中只替换渲染模块，以相同的 64 轮历史运行三组交替配对。六次均核对原始输入、迁移备份和重启后消息尾部，分页范围为第 40 至第 15 轮，并跳到第 20、42、64 轮。页面错误均为零。

| 计量 | 基线中位数 | 试验中位数 | 配对差值中位数与范围 |
| --- | ---: | ---: | ---: |
| 冷打开至首条消息 | 1,875 ms | 1,848 ms | −55 ms，−61 至 −5 ms |
| 冷打开最长主线程任务 | 809 ms | 800 ms | −9 ms，−49 至 +26 ms |
| 重启后首条消息 | 532 ms | 533 ms | +2 ms，−4 至 +4 ms |
| 加载更早消息 | 1,061 ms | 1,021 ms | −45 ms，−49 至 +74 ms |
| 跳到第 20 轮 | 296 ms | 1,096 ms | +767 ms，+688 至 +805 ms |
| 跳到第 42 轮 | 300 ms | 419 ms | +134 ms，+107 至 +221 ms |
| 跳到第 64 轮 | 674 ms | 533 ms | −81 ms，−274 至 −77 ms |

连续三组较早轮次的跳转都明显变慢，已撤回单条大回复的布局延迟。现有长列表的屏幕样式继续延迟屏幕外布局，完整布局用于打印。配对回执为 `renderer-paged-assistant-layout-pair-v1/{manifest,summary}.json`，同目录保留各次原始验收结果。

Windows 源码 Electron 加载并跳转 64 轮历史后，在当前对话渲染器中插入 201 条合成回复，触发既有长列表样式。基线在打印媒体中仍为 `content-visibility: auto`。修复后屏幕保留 `auto`，打印为 `visible`，预留高度为 `none`。原始输入、迁移备份及重启后的可见消息均通过核验，页面错误为零。13 项渲染测试通过。回执为 `renderer-print-long-flow-probe-{baseline,candidate}.json`。
