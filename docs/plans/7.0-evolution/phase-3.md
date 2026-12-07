# Phase 3 Forge 与评测实施与交接

## 技能发现与分层加载

- [x] 桌面技能清单按原目录优先级读取。每组最多并行读取八个清单，先读 8 KiB 头部。YAML 头部跨过读取边界时沿用完整解析。列出阶段只公开摘要。Node 技能测试 4 项通过，覆盖长头部、UTF-8、CRLF、分隔符边界和重复名顺序。
- [x] Windows Node 24.19.0 上对同一份 512 项技能语料进行七组交替对照。原算法 147.347 毫秒，当前 57.801 毫秒，均为中位数。两条诊断和所有清单结果逐项一致。同源对照为 139.239 与 144.130 毫秒。证据为 `benchmark-skill-inventory.mjs`、`skill-inventory-control.json` 和 `skill-inventory-paired-comparison.json`。
- [x] Windows 源码 Electron 枚举 512 项，桌面清单、拓展坞和宿主 API 的单次用时分别为 930.7、707.8 和 819.6 毫秒。清单响应只有摘要。回执为 `skill-inventory-512-bounded-source.log`。
- [x] 用公开 NPM SDK 的技能注册表和文件提供者验证，摘要可用于发现，按名读取返回准确全文。目录缓存仍生效时更新正文，下一次完整读取返回新版本。回执为 `official-skill-progressive-loading.json`。

## 本地技能导入

- [x] 先验证用户选择的真实目录及其普通文件。复制到独占暂存目录后复核目录、文件类型、配额及清单。暂存时移开可被 SDK 发现的清单层级，随后一次发布完整目录。并发同名导入只保留一个完整版本，已有目录和悬空链接保留。
- [x] 20 项技能单测通过。Windows 源码 Electron 通过拓展坞导入隔离样本，清单和随附文件逐字节一致。运行中的官方 SDK 从当前会话的 `skills/list` 读到了该技能。原会话技能菜单与导航仍通过，回归用例已加入后续核心套件。回执为 `skill-bundle-owned-staging-unit.log` 和 `skill-import-native-source.log`。

## 多次通过验收的任务

- [x] 使用已授权的任务复盘引用，在近 30 天和最多 128 项的窗口内按任务标识汇总。每项要求两个或更多不同的通过验收的执行，最多显示 10 项。报告保留具体任务入口，便于核对执行或进一步选取草案来源。暂停保留仍有效的记录，撤销决定、关闭授权及过期都会重新计算名单。
- [x] 323 项任务看板测试、类型检查和构建通过。SQLite 覆盖不同主体、同一次执行反复提交、重开、暂停和过期。Windows 源码 Electron 在现有任务上真实重跑两次并验收两次，概览显示该任务及计数。选择条目可打开任务，再关闭授权后条目消失。夹具共三次环回模型调用，付费请求及页面错误均为零。回执为 `repeated-task-acceptance-native-source-final.log`。

## 从任务验收建立技能草案

- [x] 在多次通过验收的任务条目中打开技能草案表单。生成 ZIP 前校验当前本地主体、复盘授权修订和重复验收状态。标准 `SKILL.md` 复用 Utility Kit 的序列化器，由用户录入触发描述、执行步骤和验收条件。HTTP 响应按私有下载处理，归档含一个标准技能目录内的 `SKILL.md`。
- [x] 324 项任务看板测试和 15 项 Utility Kit 测试通过，覆盖跨站请求拒绝、授权修订和撤销。两包类型检查和构建通过。Windows 源码 Electron 先完成两次重跑的真实验收，再经正常控件保存 ZIP。归档的清单和正文与表单一致，草案的发布沿用单独的技能导入流程。回执为 `scoped-skill-draft-export-native-source.log`。
- [x] 切换任务、打开任务详情或关闭复盘时，未导出的草案需要确认才能丢弃。复盘授权关闭后可在当前窗口复制已填写的文字，导出请求会取消。329 项任务看板测试、类型检查和构建通过。Windows 源码 Electron 在两次任务验收后取消关闭，再导出并核对草案 ZIP 的正文和清单。回执为 `skill-draft-navigation-package.log` 和 `skill-draft-navigation-native.log`。
- [x] 技能中心可选取导出的草案 ZIP。复用 Utility Kit 的文件读取和 ZIP 验证，检查归档内单一 `SKILL.md` 及名称一致后，经既有暂存流程发布。16 项 Utility Kit 测试、构建和 97 项桌面定向测试通过。回执为 `skill-draft-zip-import-utility-green.log` 和 `skill-draft-zip-import-desktop-tests.log`。
- [x] Windows 源码 Electron 快照 `a78758b5` 经技能中心分别导入目录和草案 ZIP。核对两份 `SKILL.md`、目录随附文件及官方 `skills/list` 的名称和描述，原生技能菜单导航通过。回执为 `skill-draft-zip-import-native.log`。

## 私有候选版本

- [x] 从通过多次验收的任务保存标准 `SKILL.md`、修改说明和内容摘要。在同一 SQLite 事务中核对复盘授权、当前来源及基准版本。并发编辑只提交一个新版，重复发送同一保存可返回已保存的版本。候选内容仅从当前所有者的版本详情按需读取。
- [x] 任务看板可修订最新版本、对照上一版，并按原始字节将指定版本导出为 ZIP。任务验收被更改、过期或撤销时收回对应来源，保留用户明确保存的候选正文。选择 ZIP 进行导入沿用技能中心的现有操作。
- [x] 332 项任务看板测试和 16 项 Utility Kit 测试通过，两包类型检查和构建通过。Windows 源码 Electron 在两次实际任务验收后保存两版，核对正文、来源、摘要和 ZIP，在官方会话目录检查候选的隔离。撤销复盘后 SQLite 仍有两版正文，来源链接为零。回执为 `skill-candidate-package-final.log` 和 `skill-candidate-native-final.log`。
- [x] 正文保持相同时，新验收记录仍可生成带新来源的候选版本。独立 SQLite 复现确认原版仍有两条来源，新版有三条，同一请求重试返回新版。旧 `b0d74b3` 编译 Host 在同一 SQLite 账本上可以继续写任务。再次打开新 Host 时，两版正文及摘要保持一致。旧 Host 关闭复盘时，候选的来源链接也随之清除。回执为 `skill-source-refresh-green.log` 和 `skill-candidate-old-host-compatibility.json`。
- [x] 私有版本接口同时验证官方 WebServer 的所有者身份、环回请求和当前本地主体。定向回归覆盖缺少已准入身份的请求，以及独立主体读不到其他人的版本。回执为 `skill-owner-peer-green.log`。

## 评测与优化

- [x] 使用独立的技能目录语料先冻结用例摘要，再进行七组交替运行。混合工作区根的耗时中位数为 39.76 与 18.19 毫秒。大正文与重名遮蔽用例为 93.39 与 29.37 毫秒。两组均逐项核验清单、归属、正文缺席和文件内容。证据为 `skill-catalog-holdout-v1/manifest.json`、`evidence.json` 和 `comparison.json`。
- [x] `scripts/compare-evolution-workloads.mjs` 校验冻结清单、输入摘要及重复次数。目录基准在执行前冻结预期输出的摘要。比较时从保存的原始输出重算，重新计算摘要后的错误输出仍会触发质量门禁。此前的报告仍可读取。两组相同冻结输入的 28 次输出全部通过独立重算，比较器 5 项测试通过。回执为 `skill-catalog-holdout-v2-6043d8a0/{manifest,evidence,comparison,proof-verified}.json`。
- [x] 官方 Runtime 的 16 条冻结用例各重复三次。覆盖显式触发去重、目录摘要、工作区隔离、仅用户或模型可调用的权限，以及恢复旧版正文。日历工作负载从真实 Utility Kit 下载 12 份 ICS 并独立验收开始时间和结束时间。相同输入下，无技能、原版、修订版和恢复原版分别通过 0/3、0/3、3/3、0/3。每个日历试验均发出两次工作流请求，修订版每次试验比原版多 146 字节。推理由固定环回夹具驱动，共 66 次工作流请求、48 次标题请求和零付费请求。回执为 `skill-invocation-holdout-calendar-metrics/{manifest,evidence,quality-verified}.json`，原始文件在同目录 `calendar/`。
- [x] 私有候选详情可经显式确认发起文本配对评测，基线可选无技能或上一候选版本。Host 对两边使用相同配置和输入，通过公开 SDK 单次派发。在本机进行精确匹配，分别记录版本、用例和控制参数摘要、调用状态、耗时及已报告 Token。SQLite 为每个所有者并发准入一项；断线、配置失效和租约过期后留存已记录的证据。Windows 环回夹具验证了两种基线和四次 SDK 调用。真实供应商费用待实测。
- [x] `db9938a2` 的 Windows 源码 Electron 经真实候选控件完成两组配对。无技能和上一版本各匹配 0/1，候选各匹配 1/1。检查出站请求、评测详情和落盘记录，付费调用数为零。用旧版 `b0d74b30` 在该账本副本上写入任务，再用新版读回，两份评测记录逐项相同，SQLite 版本保持 1。原生回执与兼容性记录分别为 `windows-candidate-evaluation-db9938a2.json` 和 `skill-evaluation-old-host-compatibility-db9938a2.json`。
- [ ] 扩展到真实工具任务和约束环境。在已授权的相同模型、工具和预算下验证自动触发、真实质量与费用并保存反思证据。真实供应商价格和最大费用准入仍待验收。
- [x] 在候选详情中，用户可以确认启用、停用或恢复某版试用。启用要求候选通过所有用例，评测基线与当前试用版相符。SQLite 原子更新版本指针和历史记录，过期请求会返回冲突，同一操作重试返回原回执。公开 SDK 仅为未共享的自有桌面会话处理用户显式调用。当前请求按需加载准确正文，会话历史保留普通对话内容。已有同名技能按通常优先级加载。
- [x] Windows 源码 Electron 在同一会话核对启用两版、普通追问、回滚、重启延续及停用。独立工作区核对已有同名技能的优先级。验证七次实际模型请求与会话持久记录，三组配对评测共六次环回调用。旧版 `b0d74b30` 在账本副本上保存任务后，新版读回四次试用变更，并恢复旧版的准确正文。回执为 `skill-trial-request-only-native.log` 和 `skill-trial-old-host-compatibility.json`。
- [x] 多技能调用在发送前重查会话授权及各候选版本。单测覆盖加载期间共享会话和回滚候选两种情况。Windows 源码回归在 `6e9a9fd4` 通过，回执为 `windows-skill-trial-6e9a9fd4.json`。
- [x] 桌面私有通道为仍获授权的自有冷会话等待试用技能 Provider，就绪后由官方 SDK 构建目录。`8f82ae21` 在重启后第一次读取时漏列试用项，回执为 `skill-trial-cold-catalog-red-8f82ae21.log`。`88ae6103` 的同一请求返回恢复的试用项，出站模型请求数为零，随后仍可在同一会话调用和停用。
- [x] 每个所有者在当前 profile 的滚动 24 小时内有 48 次配对评测请求额度。SQLite 在准备模型前预留整组请求，取消或超时后释放未派发的额度，并继续计入已派发但尚未收到用量的请求。旧版记录保留，缺少派发时间的旧记录按租约结束时间计入。Windows 源码回归用五次评测填满额度，重启前后新请求均收到 429，同 ID 重试读回原回执，两种操作均产生零模型请求。回执为 `windows-skill-trial-budget-88ae6103.json`。
- [x] 用户可在新候选版本建立前，冻结已存在基线版本的输入与预期答案。SQLite 仅保存用例摘要和冻结时的最高版本号。后续候选重填同顺序原用例、保持基线摘要一致后，才取得 `plan.holdout` 回执。冻结过程调用模型零次。
- [x] 启用或恢复某版试用时，可单独确认记录本机表现，默认关闭。SDK 记录实际试用请求结果及已报告用量，并仅在单技能、单输入时绑定精确任务请求 ID。账本保存标识摘要与计量，现有任务验收的修改或撤销更新有效关联。停用后停止记录。Windows 原生验证准备两版、冻结并使用留出集、重启回读五条本机试用记录，同时在同一会话中确认追问不会改变关联任务的验收。回执为 `windows-skill-holdout-and-usage-a88fc0c9.json`。
- [x] 配对评测中可为当前候选单独授权自动试用。准入要求至少两组已冻结的不同用例各比较两次，两侧控制参数一致、候选全匹配，而且在可比用量和耗时下有可测改进。写入前重新核对当前基线、最新候选和回执租约。过期、并发变更或证据不完整时保留当前版本。
- [x] 自动试用只统计当前版本及所评测模型的有效任务验收。两次验收通过且没有待修改记录时显示稳定。至少两次待修改且次数不少于通过时恢复原基线，校验不通过时停用试用。SQLite 在同一事务更新指针及历史；旧版回执仍可读取。更正、撤销和重复提交以当前验收为准。
- [x] Windows 原生套件在真实 Host 中冻结两组用例，显式授权 v2，再用独立任务完成两次通过和两次待修改。确认稳定状态、回滚提示、历史和原会话恢复 v1 正文。环回评测 12 次，付费请求为零。回执为 `windows-automatic-skill-lifecycle-c4a51d7b.json`。
- [ ] 自动挑选低风险候选、从获授权来源读取留出样本、实际供应商费用判断、更多真实工具任务和反思优化仍待完成。

Windows 复验使用当前仓库依赖和基线工作树里的 `apps/dsh-desktop/src/extensions/skills.mjs`。先加载 `scripts/use-build-env.ps1 -Mode test`，再调用 `node scripts/benchmark-evolution-skill-catalog.mjs <基线模块绝对路径> <新证据目录>`。比较器接收该目录的 `manifest.json` 和 `evidence.json`。触发权限与日历文件验收使用 `node scripts/benchmark-evolution-skill-invocation.mjs <新证据目录>`。
