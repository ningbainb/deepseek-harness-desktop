# DSH 7.0 数据与执行边界

## 6.2.3 审计

7.0 的基线为 `acd8f41370604bd4496bf7c97382cf9fcb222c40`。Windows Desktop 与工作区版本为 6.2.3，官方 DSH NPM SDK 为 `0.2.3-alpha.2`，Cordis 为 `4.2.0-alpha.1`。内置市场依赖修复和性价比推理规格修复均在该基线中。新能力通过现有 profile 与 `cordis.patch.yml` 装配，跨包引用使用已发布 SDK 和插件的公开接口。

| 权威来源 | 已有能力 | 7.0 接入点与缺口 |
| --- | --- | --- |
| 官方 Session 和 Skills | Session 跟踪原始事件、请求、附件与结果，Skills 负责发现和生效 | 持久来源用会话标识、事件序号及校验绑定。技能只能经实际导入、加载、触发、评测和发布链验收 |
| `dsh-user-scope` | 桌面主体、配对设备、会话所有权、工作区和资源授权 | 采集与写入前检查权限，异步任务携带可撤销的授权版本，恢复时重新检查 |
| `dsh-memory` | 一主体一 SQLite，检索投影，记忆建议、用户确认、导入导出、版本检查 | 增加删除回执和候选来源。已授权的真实确认才能改变有效资产 |
| `dsh-local-search`、`dsh-personal-prompt` | FTS5、可选 vec0、范围过滤、`SystemPrompt.section` 与 `variable` | 复用现有索引与显式披露，追踪上下文分配和证据生命周期 |
| `dsh-task-board`、`dsh-desktop-compat`、`dsh-agent-inbox` | 持久任务与执行记录、租约、恢复协调和用户审批 | 复用触发、审批、领取和结果入口。任务成果验收绑定本地主体、会话和执行版本，用户决定单独存放在原任务账本 |
| `dsh-value-mode`、`dsh-model-preferences`、`dsh-live-stats` | 策略及目录选择、结算投影、本地计量及价格目录 | 路由和预算遵循用户选定的 provider/model/effort，未知费用保持未知，回放按同一调用主键去重 |
| `nbfast` | 渐进工具披露、AST、结果引用、完整回读、并行搜索结果分页、版本检查 | 按质量和稳定性约束扩展，保留来源、结果和失败诊断 |
| `dsh-utility-kit`、`dsh-remote-web-ui`、`dsh-privacy-shield` | 现有技能草拟支撑、设备配对与撤销、隐私政策及管理 UI | 使用已有工作台入口，并以强隔离和单独授权实施后台学习、发布和设备读写 |

## 官方 SDK 契约

- 已检查 `dsh-session` 发布物。公开 `session/event` 提供单调序号、事件时间和有类型的 payload。`turn/end` 含结束原因，可能发生在模型调用前，也早于持久化 flush。运行完成、来源已耐久及用户验收分别校验。SDK 将 `eventAt`、`snapshotEvents` 和 `ownEvents` 标为禁止新增使用的旧同步入口。 [发布物](https://registry.npmjs.org/@deepseek-ai/dsh-session/-/dsh-session-0.2.3-alpha.2.tgz)
- `dsh-session-query` 提供 `observeSession`、`readEvent`、`searchEvents` 和完整回放验证的 `readSession`。完整读取会复制事件。优先在宿主边界消费已授权的增量数据，重开前释放观测租约。来源绑定需要校验原有事件语义和隔离，由宿主批准。 [发布物](https://registry.npmjs.org/@deepseek-ai/dsh-session-query/-/dsh-session-query-0.2.3-alpha.2.tgz)
- `agent.model.select` 在目标 step 准备前更新模型选择。`agent/pre-step` 提供已捕获的选择，兼容的 `agent/request` 钩子保留 provider、model 和 reasoning。会话 loop 的 `llm/stream` 请求已冻结。独立调用经 `resolveModelInfo`、`prepareCall` 和显式授权。 [Agent 发布物](https://registry.npmjs.org/@deepseek-ai/dsh-agent/-/dsh-agent-0.2.3-alpha.2.tgz) [LLM 发布物](https://registry.npmjs.org/@deepseek-ai/dsh-llm/-/dsh-llm-0.2.3-alpha.2.tgz)
- 复用 `dsh-live-stats` 已使用的 `sessionProjections` 与结算事件。输入、输出、推理、缓存读、缓存写和估算覆盖度分别记录。价格按模型与生效时点归因。原始 SDK usage 的桶语义由适配器与合约用例校验。

## 授权和威胁

| 边界 | 控制 | 必要验收 |
| --- | --- | --- |
| 本机增量学习 | 现有会话权限、明确开启成长、限定直接用户来源和接受证据，模型建议经确定性校验 | 关闭时零采集，取消后无新记录，模拟工具或外来消息无法写记忆 |
| 外部模型与集中服务 | 单独授权模型、预算和发送范围，任务级最小数据，执行前复查，处理并发预留和未知终态 | 未授权和过期任务零请求，超支并发受限，敏感文本不会经过诊断出口 |
| 生效版本 | 隔离候选、基线及冻结留出集，版本 CAS、签入授权和可恢复指针 | 测试输入泄漏、篡改评分、同版本并发提升和失败回滚用例 |
| 会话和设备 | 所有者与工作区逐资源检查，派生引用和配对设备同样绑定当前授权 | 外主体、外工作区、已撤销设备、从 fork 继承的来源与过期引用 |
| 文件与工具 | 复用作用域路径、限额、可信文件版本和完整结果回读，命令权限由现有审批承担 | 路径越界、链接重定向、包来源变更、结果伪造和省流后逐字回读 |
| 暂停与恢复 | 已提交记录和可撤销授权解耦，按租约和幂等键领取，未知副作用进入待确认 | 跨重启重复投递、过期工作者、已撤销权限、崩溃后未知副作用 |
| 资产删除 | 原资产权威库内记录删除回执。导入、经验重放和候选提升都需要相应抑制检查 | 并发旧备份、重复入库、服务重启、原来源缺失和用户重新明确建档 |

现有会话内容、工作区文件、用量细节和评测样本只在经过授权的业务路径中使用。计量不携带原始文本。宿主控制并发、批大小、空闲调度和回退，完整结果仍可从所属权威来源读取。

## 供应商缓存

| 家族 | 当前官方行为 | DSH 的实施边界 |
| --- | --- | --- |
| DeepSeek | 自动磁盘前缀缓存。Sliding Window Attention 下完整匹配已存前缀单元，响应报告命中和未命中 Token | 按真实响应归因，保持兼容的稳定顺序，连续请求命中不作预先保证。 [Context Caching](https://api-docs.deepseek.com/guides/kv_cache/) |
| OpenAI | 前缀下限、保留选项和计费随模型、API 变化。当前文档对较新模型写出 1,024 可见 Token 下限和不同的缓存写入指标 | 从能力目录按模型选择。现有 SDK 缺少适用请求和用量字段时只观察已有行为，保留未知字段。 [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |
| Anthropic | 按前缀顺序缓存，支持自动或断点。标准五分钟，部分用法可配置一小时并计费 | 只走已支持的官方适配器。扩展保留和写价进入授权和收益判断，分别计读、写。 [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| Gemini | 隐式缓存门槛按模型变化。显式缓存受 GenerateContent API 与模型支持约束。API 报告实际缓存 Token | 区分隐式与显式租用分支，派生指纹跟随授权主体、供应商、模型、配置和工作区，缓存承诺以适配器和计量证据为准。 [Context caching](https://ai.google.dev/gemini-api/docs/caching) |

bai 桌面客户端已支持用户发起的授权与模型目录同步，余额和账单沿用 bai 控制台。版本化余额、价格、路由、预算及结算的实施条件记录在 [bai 桌面服务接入契约](bai-evolution-service-contract.md)。
