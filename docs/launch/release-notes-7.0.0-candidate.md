# DeepSeek Harness Desktop 7.0.0-candidate

## 中文

### 本次亮点

7.0 候选版预览本机成长、任务验收、技能评测和效率工作流。桌面继续使用官方 DSH 0.2.3-alpha.2 Runtime。

- **本机成长概览与日周报告** 在「桌面设置 → 个人偏好」查看获授权的记忆复盘、任务验收、技能动态和定时执行回执。报告按 UTC 的今天和本周汇总，可以将入口固定到侧栏。 [中文预览操作说明](../plans/7.0-evolution/preview-workflows.md#中文)
- **确认和管理本机记忆** 启用对话成长证据后，桌面核对已完成会话中的明确纠正与记忆请求。单独授权空闲复盘后，接电空闲时可生成建议，供你确认或忽略。已保存的记忆可设置有效期。 [记忆复盘](../plans/7.0-evolution/phase-2.md#空闲对话记忆复盘)
- **从验收记录建立私有技能草案** 同一任务的两次不同执行获验收后，可编辑并导出技能草案。同一提示词在同一工作区两次通过验收时，桌面可从本机日历、EPUB 或 ZIP 工具回执提炼步骤，并可按独立授权在空闲时保存建议。 [草案与来源](../plans/7.0-evolution/phase-3.md#从任务验收建立技能草案)
- **配对评测、试用与恢复技能版本** 核对请求上限并授权后，用相同输入和模型设置比较基线与候选。桌面可在本机判分文本、日历和 EPUB，保留评测回执，并支持启停试用或恢复已启用的版本。 [候选评测](../plans/7.0-evolution/phase-3.md#评测与优化)
- **并行委派与本机费用估算** 性价比模式可将独立任务交给配置的执行 Agent，子任务共用本机请求额度。用量页和已验收执行按请求开始时的费率和币种汇总可核对的费用。缺少费率或用量的请求单列为未知。 [委派与费用](../plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **续读长输出和表格** nbfast 可折叠长测试日志中的重复通过项，保留失败细节并按引用回读原文。表格预览被截断时，可从返回的游标继续读取。 [原始输出与表格续读](../plans/7.0-evolution/phase-4.md#nbfast-原始输出与表格续读)

- **推理档位兼容** 性价比模式在模型支持时保留 `max`。目标模型的档位较低时，沿用该模型支持的档位。 [推理兼容记录](../plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **社区工作包** 从环境预设导入发布审阅、费用核对、证据笔记或内容审稿技能，可复制试用示例。在原有模型、权限和预算下运行。 [导入与使用](../plans/7.0-evolution/preview-workflows.md#导入社区工作包)
- **bai 授权保存** 重新授权后目录写入失败时会尝试恢复上次的本地 Key。首次授权保存目录失败时会尝试清除本次保存的 Key。 [bai 授权与服务范围](../plans/7.0-evolution/phase-6.md#bai-授权与服务范围)

### 验证

Windows 源码 `3176709b` 的 80 组核心回归中，76 组通过、4 组失败。随后分别验证了 Beta 侧栏与流式输出（`eeddb898`）、日历产物评测（`ebaca831` 加只读诊断）、自动技能草案（`dbae6056`）以及会话目录迁移（`eeddb898`）。四项定向复测均通过，首轮侧栏空白与任务草稿冲突的原因仍需确认。 [原始回执与复测记录](../plans/7.0-evolution/phase-7.md#windows-核心源码回归的四项失败复测)

集成候选 `5241804d` 的整轮 Windows 源码回归仍在进行，已记录 bai 首次登录套件失败。各项性能和质量结论以冻结输入、环回测试和已有回执的覆盖范围为准。真实供应商费用、跨模型表现及完整工作负载对照仍待验证。 [工作负载证据](../plans/7.0-evolution/phase-7.md#工作负载证据)

### 下载与校验

候选安装包、下载链接和 SHA-256 校验清单待发布门禁完成后提供。Windows x64、macOS arm64 和 Linux x64 使用各自的原生工作流核验升级、启动和产物。 [三端发布流程](../ci-and-release-testing.md)

### 说明

记忆复盘和任务复盘分别授权。暂停可保留已有复盘记录，关闭会清除相应成长证据。授权使用已保存的记忆后，相关内容可随当前请求发送给所选模型。获准的个人例行任务与配对技能评测共用本机所有者滚动 24 小时内的 48 次请求额度。 [授权与额度](../plans/7.0-evolution/phase-5.md#后台模型请求额度)

在拓展坞移动数据目录时，桌面先核对复制内容，再按官方 SDK 检查原会话在目标中的身份与可读性，验证失败时恢复先前的目录选择。Windows 源码复测覆盖正常 JSONL 提交、会话缺失回退和 SQLite 身份不匹配回退。自动 SQLite 跨根迁移和物理分支拓扑仍待产品验收。 [数据目录迁移与恢复](../plans/7.0-evolution/phase-1.md#windows-数据目录迁移与原档案回读)

## English

### Highlights

The 7.0 candidate previews local growth, task review, skill evaluation, and efficiency workflows. Desktop continues to use the official DSH 0.2.3-alpha.2 Runtime.

- **Local growth summary and reports** Open Desktop Settings → Personal Preferences to see authorized memory reviews, task reviews, skill activity, and scheduled-run receipts. Reports cover today and this week in UTC. You can pin the entry to the sidebar. [English preview guide](../plans/7.0-evolution/preview-workflows.md#english)
- **Review and manage local memories** With conversation growth evidence enabled, Desktop verifies explicit corrections and memory requests in completed conversations. Separately authorized idle reviews can suggest memories while the device is idle on external power. You can confirm or dismiss suggestions and set an expiry on saved memories. [Memory review](../plans/7.0-evolution/phase-2.md#空闲对话记忆复盘)
- **Create private skill drafts from accepted work** After two distinct runs of a task are accepted, you can edit and export a skill draft. When the same prompt is accepted twice in the same workspace, Desktop can derive steps from local calendar, EPUB, or ZIP tool receipts. A separate idle authorization lets it save draft suggestions. [Drafts and sources](../plans/7.0-evolution/phase-3.md#从任务验收建立技能草案)
- **Evaluate, try, and restore skill versions** Review the request limit and authorize a paired evaluation to compare a baseline and candidate on the same inputs and model settings. Desktop grades text, calendar files, and EPUBs locally, keeps evaluation receipts, and lets you start or stop a trial or restore a previously enabled version. [Candidate evaluation](../plans/7.0-evolution/phase-3.md#评测与优化)
- **Parallel delegation and local cost estimates** Value Mode can delegate independent tasks to configured agents that share a local request allowance. Usage and accepted-run views total verifiable costs by currency using the rates configured at request start. Requests with missing rates or usage are listed as unknown. [Delegation and costs](../plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **Continue reading long output and tables** nbfast can fold repetitive passing entries in long test logs, keep failure details visible, and retrieve original output by reference. When a table preview is truncated, continue from the returned cursor. [Original output and table cursors](../plans/7.0-evolution/phase-4.md#nbfast-原始输出与表格续读)

- **Reasoning effort compatibility** Value Mode keeps `max` when the selected model supports it and uses a supported effort on models with lower levels. [Reasoning compatibility](../plans/7.0-evolution/phase-5.md#性价比模式的并行委派)
- **Community work packs** Import a release review, expense reconciliation, study notes, or content review skill from Environment presets. Copy an example to use it with the current model, permissions, and budget. [Import and use a work pack](../plans/7.0-evolution/preview-workflows.md#import-a-community-work-pack)
- **bai authorization saves** If the model catalog fails to save during reauthorization, Desktop attempts to restore the previous local key. If the first setup fails to save its catalog, Desktop attempts to remove the newly saved key. [bai authorization and service scope](../plans/7.0-evolution/phase-6.md#bai-授权与服务范围)

### Verification

The Windows source regression at `3176709b` finished all 80 suites with 76 passes and four failures. Focused Windows rechecks passed for Beta sidebar and streaming (`eeddb898`), calendar artifact evaluation (`ebaca831` with read-only diagnostics), automatic skill drafts (`dbae6056`), and session relocation (`eeddb898`). The original blank sidebar and task draft conflict still need diagnosis. [Original results and focused rechecks](../plans/7.0-evolution/phase-7.md#windows-核心源码回归的四项失败复测)

The full Windows source run for integrated candidate `5241804d` is in progress and has recorded a failure in the bai first-user sign-in suite. Performance and quality findings cover the frozen inputs, loopback fixtures, and recorded results. Live provider costs, cross-model behavior, and the complete workload comparison await verification. [Workload evidence](../plans/7.0-evolution/phase-7.md#工作负载证据)

### Download and verification

Candidate installers, download links, and SHA-256 manifests await the release gates. Windows x64, macOS arm64, and Linux x64 each use their native workflows for upgrade, startup, and artifact verification. [Three-platform release process](../ci-and-release-testing.md)

### Notice

Memory review and task review have separate permissions. Pausing keeps existing review records available. Turning a review off clears its growth evidence. With permission to use saved memories, relevant content can accompany the current request to the selected model. Authorized personal routines and paired skill evaluations share a rolling allowance of 48 requests per local owner over 24 hours. [Authorization and request allowance](../plans/7.0-evolution/phase-5.md#后台模型请求额度)

When you move the data directory from the Extension Dock, Desktop verifies the copy and uses the official SDK to check that the original sessions remain identifiable and readable at the destination. Failed verification restores the previous directory selection. Windows source rechecks cover a valid JSONL move, rollback when a session is missing, and rollback on a SQLite identity mismatch. Automatic SQLite migration across roots and physical branch topology still await product acceptance. [Data directory migration and recovery](../plans/7.0-evolution/phase-1.md#windows-数据目录迁移与原档案回读)
