# 本机成长预览操作说明

## 中文

### 在个人偏好里查看成长概览

打开拓展坞，进入 **桌面设置 → 个人偏好**，展开 **本机成长概览**。查看自己启用的记忆和任务复盘。调整复盘设置后，可点击 **刷新成长概览** 读取当前结果。任务的首次验收通过率分母只包含有首次验收记录的执行。耗时基于当前可核对的验收通过记录。

在概览内展开 **成长报告**，选择 **今天** 或 **本周**。周期按 UTC 日期计算，每周从周一开始。有确认的记忆、通过验收的任务、经过核验的技能进展或后台定时执行时，会显示该周期的记录。任务复盘启用后，报告可统计已核验的定时执行结果。后台技能评测显示已记录的模型请求和可用的 Token 用量，实际账单暂不可用。

选择 **将成长中心固定到侧栏** 后，可从侧栏直接打开 **个人偏好** 中的成长概览。固定状态保存在当前桌面数据目录，可随时取消固定。

### 启用对话成长证据

在 **本机成长概览 → 对话成长证据** 选择 **已启用**。此后会记录已完成对话中明确纠正和记忆请求的本机来源，比如以「纠正一下」或「请记住」开头的直接表达。**已暂停** 保留近期记录，**已关闭** 清除证据。用 **刷新成长概览** 查看近 30 天的计数。

桌面重启后会继续核对已经接收的回合。只有原始会话记录和当前授权都通过核验，才会计入成长概览。

### 空闲时整理明确记忆请求

启用桌面后台自动化和 **对话成长证据**。勾选 **空闲时从明确记忆请求生成建议** 后，接通电源并空闲时会逐条整理本机已记录的请求。打开 **记忆 → 待确认建议**，选择 **确认保存** 或 **忽略**。取消勾选会清除这项复盘的待确认建议。

### 在性价比模式选择推理档位

在性价比模式的会话中，按所选模型提供的档位设置推理程度。遇到从其他模型继承的 `max`，目标模型支持时会继续用 `max`，目标模型只提供较低档位时会使用其支持的档位。并行委派仍受当前任务的共享请求上限约束。 [推理兼容与并行委派](phase-5.md#性价比模式的并行委派)

### 导入社区工作包

从拓展坞打开 **环境预设 → 社区工作包**。开发者可选发布前变更审阅，办公可选费用明细核对，学生与研究可选来源证据笔记，内容创作者可选可发布内容审稿。选择 **确认导入** 后等待运行时重启。存在同名技能时在预览中选择保留或替换，再确认应用。缺少运行所需能力时可从 **查看导入条件** 读取具体条件。

导入后，在自己的对话中用该工作包显示的 `/dsh-…` 命令打开技能，或选择 **复制试用示例** 并粘贴到对话。导入只添加技能。发起对话时沿用会话中的文本模型、工具权限和预算。

### 连接 bai 并管理授权

从模型设置打开 **聚合模型中转（bai）**，选择 **一键浏览器登录并解锁模型**。在浏览器授权后返回桌面，从已同步的目录选择模型。已有 Key 可选择 **已有 API Key？手动接入**，粘贴后选择 **检测并保存**。可用 **清除本机配置** 移除当前桌面保存的授权。余额、账单和远程 Key 撤销由 bai 控制台管理。 [bai 接入和费用口径](../../architecture/bai-evolution-service-contract.md)

### 查看 Agent 委派费用估算

打开 **用量与余额**，在 **Agent 委派费用估算** 中查看本人创建会话的本机历史回执。每种币种单独列出估算金额。缺少配置费率或可核对用量的请求计入费用未知，包括中断后未收到用量的请求。金额采用每次请求开始时的配置费率。

### 查看已验收任务的模型费用

在 **任务看板** 打开已完成的执行。在 **成果验收** 中选择 **验收通过** 后，**已记录的模型费用估算** 显示对应执行的主控和可用的委派请求。金额使用请求开始时的配置费率并按币种展示。缺少可核对用量或费率的请求计为未知。

### 确认和管理本机记忆

在 **记忆 → 待确认建议** 查看候选，选择 **确认保存** 或 **忽略**。开启 **重启后保留自动建议** 后，本机最多保留 32 条待确认的自动建议，每条保留七天。已确认的内容可以在 **已保存的记忆** 中查看。启用 **使用已保存的记忆** 后，相关内容可随当前请求发送给选定模型。

编辑已保存的记忆，在 **更多选项** 中按本机时间设置或取消过期时间，然后保存。过期条目仍可编辑，检索只使用有效的记忆。

保存正文修改后，编辑器显示被替代版本的时间。只调整有效期、标签或置顶时，条目保留与现有正文和范围相符的会话来源。

### 从已验收任务导出技能草案

在 **任务看板 → 本机任务复盘** 选择 **启用**。执行任务后，在 **成果验收** 中检查结果并标记 **验收通过** 或 **仍需修改**。同一任务有两次不同执行通过后，可在 **多次获验收的任务** 中打开 **创建技能草案**。填写技能名称、触发描述、执行步骤和验收条件，再选 **导出草案 ZIP**。

同一提示词在同一工作区通过两次验收后，可选 **从已验收记录生成草案**。支持本机实用工具生成的日历、EPUB 和 ZIP 附件。生成在本机读取少量工具回执，使用操作类型、顺序和成功重试生成步骤及验收条件。打开草案后，可以检查和编辑正文，再保存候选版本或导出 ZIP。

启用桌面后台运行后，可在 **本机任务复盘** 单独勾选 **空闲时自动生成技能草案**。空闲时生成的内容保存在本机。重新打开复盘或点 **刷新建议**，然后选择 **查看自动草案** 或 **忽略建议**。查看后仍可编辑正文，再确认保存为候选版本。

在 **技能中心 → 本地技能** 选择 **导入草案 ZIP**，选择刚保存的文件。导入成功后可在会话的技能菜单中查找该技能。编辑中的草案可以留在当前复盘窗口，离开前可选择保留编辑或放弃草案。

若要保留多个版本，在草案中填写保存说明并选 **保存候选版本**。到 **技能候选版本** 打开某一版，查看原文和有效验收来源，或下载该版本的 ZIP。选 **修订此版本** 可在当前任务仍满足验收条件时从最新版继续编辑。关闭复盘会清除验收来源，已保存的草案仍可查看。

### 配对评测候选版本

在已保存版本中打开 **候选评测**。选择已配置的服务商、文本模型和基线。为每个用例填写输入和预期答案，核对调用次数后勾选确认。两边使用相同输入和相同模型设置。技能正文和评测输入按当前隐私规则发送，预期答案在本机判分。可以停止后续请求并刷新查看已记录的结果。记录展示每边的匹配数、调用状态及模型报告的 Token 用量。

评测日历技能时，将 **评测格式** 设为 **日历文件（.ics）**，在输入中描述要导出的日历，然后填写预期事件。可用同样方式冻结给后续候选版本。每个用例可填写 1 至 4 条事件，包括事件名、开始日期或带时区的时间，以及可选的结束、说明和地点。全天事件结束日期是最后一天的下一天。模型收到评测任务和仅开放 ICS 导出的 Utility Kit 工具定义。桌面端在内存中生成 ICS 并检查事件内容，回执保存摘要和判分。

评测电子书技能时，选择 **电子书（.epub）**，填写预期书名、作者、语言及 1 至 4 章的标题和正文。冻结用例可用于比较下一版。桌面端从 Utility Kit 在内存中生成的 EPUB 读取书目信息、目录与正文并判分，回执保留文件与内容摘要。

可为当前版本冻结一组独立的日历用例，再用其他日历任务运行普通配对评测。至少两个不同输入出现同类时间偏移或全天结束日期错误时，打开 **按评测建议修订** 可在原草案末尾预览一条具体核对规则。可以编辑内容并确认保存。生成和保存建议只使用本机已存的评测证据，无需额外模型请求。此类候选的自动试用要求所选冻结用例能核对输入独立性。较早的冻结用例可继续用于普通评测。

### 授权一次空闲优化

启用桌面后台运行和本机任务复盘。在当前试用版本的 **候选评测** 中，找到通过独立日历失败生成的修订建议，选择 **空闲时自动优化**。填回为该版本冻结的用例，选择供应商和模型，核对本次请求上限后选择 **授权一次空闲优化**。

桌面接电空闲且额度充足时会保存修订，并用原版与修订版各执行两轮配对评测。通过质量和用量门禁的修订可自动进入试用，并沿用原有的稳定与回滚规则。可刷新查看进度，或选择 **取消空闲优化** 停止后续请求。授权与当前模型配置和运行时绑定。用例只在待运行或运行期间保留，任务结束或过期后清除。

### 试用和恢复已评测的版本

使用 **当前试用版** 作为评测基线，首次启用时选 **无技能基线**。候选通过完整配对评测后，可选 **启用试用** 并确认。之后在自己尚未共享的桌面会话中输入 `/技能名称`。试用正文只在该次模型请求中加载。同名技能按已有会话的发现规则优先使用。选 **停用试用** 可结束试用，打开启用过的旧版本并选 **恢复此版本** 可回滚。启用与回滚记录显示版本变化和时间。

## English

### Read your local growth summary

Open the Extension Dock and go to **桌面设置 → 个人偏好** (Desktop settings → Personal preferences). Expand **Local growth summary**. Select **Refresh growth summary** after changing a review setting. The first-review acceptance rate counts runs with an actual first decision. The duration statistic uses verifiable accepted runs.

Expand **Growth report** within the summary and select **Today** or **This week**. Reports use UTC dates and start the week on Monday. The details appear when the period includes a confirmed memory, an accepted task, verified skill progress, or a verified background run. With task review enabled, the report counts verified scheduled outcomes. Background skill evaluation shows recorded model requests and available token usage. Provider bills are unavailable.

Choose **Pin Growth Center to sidebar** to open the growth summary in **Personal preferences** from the sidebar. The pin belongs to the current Desktop data directory. You can unpin it at any time.

### Enable conversation growth evidence

Under **Local growth summary → Conversation growth evidence**, select **Active**. Completed conversations can then contribute local references to explicit corrections and memory requests, such as direct statements beginning with “Correction” or “Please remember”. **Paused** keeps recent records, and **Off** clears them. Select **Refresh growth summary** for counts from the last 30 days.

Desktop resumes verification of pending turns after a restart. A turn counts towards the growth summary once its original session record and current authorization have been verified.

### Review explicit memory requests while idle

Enable Desktop background automation and **Conversation growth evidence**. Select **Suggest memories from explicit requests when idle** to review recorded requests while the device is idle and on external power. Open **Memory → Pending suggestions** to **Confirm save** or **Dismiss**. Clearing the checkbox removes pending suggestions from this review.

### Choose a reasoning effort in Value Mode

In a Value Mode conversation, choose a reasoning effort supported by the selected model. Desktop keeps an inherited `max` effort when the target model supports it and uses a supported effort when the target model offers lower levels. Parallel agents share the request allowance for the current task. [Reasoning compatibility and delegation](phase-5.md#性价比模式的并行委派)

### Import a community work pack

In the Extension Dock, open **Environment presets → Community work packs** (**环境预设 → 社区工作包**). Choose a developer release review, expense reconciliation, study and research notes, or content review pack. Select **Confirm import** (**确认导入**) and wait for the runtime to restart. If a skill with the same name exists, review it, choose whether to keep or replace it, and confirm the import. **View import requirements** (**查看导入条件**) lists any missing runtime capabilities.

In your own conversation, select the `/dsh-…` command shown for the pack, or choose **Copy example** (**复制试用示例**) and paste it into the conversation. The import adds a skill. When you send a message, the conversation uses its existing text model, tool permissions, and budget.

### Connect bai and manage authorization

Open **bai Model Relay** (**聚合模型中转（bai）**) in model settings. Sign in and authorize access in your browser, return to Desktop, and select a model from the synchronized catalog. To use an existing API key, choose manual setup, paste the key, and select the verify and save action. Clear the local configuration to remove the authorization stored by this Desktop. Use the bai console for balance, billing, and server-side key revocation. [bai connection and cost contract](../../architecture/bai-evolution-service-contract.md)

### View delegated Agent cost estimates

Open **Usage and balance** and find **Estimated Agent delegation cost** for the available local receipts from sessions you created. The summary shows a separate amount for each currency. Requests without a configured rate or verifiable usage, and interrupted requests without usage, count toward unknown costs. Each estimate uses the rates configured when the request began.

### View model costs for an accepted run

Open a completed run in **Task Board**. After accepting the result in **Result review**, **Estimated cost of recorded model requests** shows its controller requests and any available delegation receipts. Amounts use the configured rate at request start and are shown by currency. Requests without verifiable usage data or a configured rate count toward unknown costs.

### Review suggested memories

In **Memory → Pending suggestions**, choose **Confirm save** or **Dismiss**. **Keep automatic suggestions after restart** retains up to 32 pending automatic suggestions locally for seven days. Confirmed items appear under **Saved memories**. With **Allow memory in model requests** enabled, relevant saved content can be sent to the selected model as part of your request.

Edit a saved memory and use **More options** to set or clear its expiry in local time, then save. Expired memories remain editable. Retrieval uses active memories.

After saving a content change, the editor shows the timestamp of the version it replaces. Changes to expiry, tags or pinning keep the conversation source when it still matches the saved content and scope.

### Export and import a skill draft

In **Task Board → Local task review**, select **Enabled**. Review an execution in **Result review** and choose **Accept result** or **Request changes**. After two distinct executions of the same task have been accepted, choose **Create skill draft** under **Tasks accepted more than once**. Enter the skill name, when to use it, its steps, and acceptance criteria, then select **Export draft ZIP**.

When the same prompt passes review twice in the same workspace, choose **Draft from accepted records**. This works with calendar, EPUB, and ZIP attachments made by the local Utility Kit. The desktop reads a limited set of local tool receipts and turns the operation types, order, and successful retries into steps and acceptance criteria. Review and edit the draft before saving a candidate version or exporting a ZIP.

With Desktop background activity enabled, you can separately opt in to **Generate skill drafts while idle** in **Local task review**. The desktop saves the suggestions locally. Reopen the review or select **Refresh suggestions**, then choose to view or dismiss an automatic draft. Review and edit it before confirming a candidate version.

Go to **技能中心 → 本地技能** (Skill Center → Local skills). Select **导入草案 ZIP** (Import draft ZIP) and choose the archive you exported. Find the skill in the conversation’s skill menu after import. If you try to leave a draft you have edited, the confirmation lets you keep editing or discard it.

To keep several versions, enter a reason and choose **Save candidate version**. Open an entry under **Skill candidate versions** to view its original text, inspect current acceptance sources, or download that version as a ZIP. Choose **Revise this version** to edit the latest version while its task still qualifies. Turning off task review clears acceptance references and preserves drafts you explicitly saved.

### Run a paired evaluation

Open **Candidate evaluation** in a saved version. Choose a configured text model and a baseline. Enter inputs and expected answers, check the request limit, and approve the calls. Both sides use the same input and model settings. Your current privacy rules apply to instructions and inputs sent to the provider. Expected answers are graded locally. Stop an evaluation to cancel further calls, then refresh the receipt history to see recorded results and reported token usage.

For a book skill, choose **EPUB book (.epub)** and enter the expected title, author, language, and the titles and text for one to four chapters. Freeze cases to use for a later version. Desktop grades the metadata, contents and chapter text in the EPUB that Utility Kit generates in memory. The receipt records file and content digests.

### Authorize one idle optimization

Enable Desktop background activity and Local task review. Open **Candidate evaluation** for the current trial version. When independent calendar failures support a suggested revision, choose **Optimize while idle**. Reenter the frozen cases for that version, select the provider and model, review the request limit, and choose **Authorize one idle optimization**.

When the desktop is idle on power and has enough request allowance, it saves the revision and runs two paired comparisons per case. A revision that passes quality and usage checks can enter the existing trial and rollback workflow. Refresh to view progress or choose **Cancel idle optimization** to stop further calls. Approval is bound to the current model configuration and runtime. The local ledger clears the cases after the run ends or the approval expires.

### Try or restore an evaluated version

Use **Current trial** as the baseline, or choose the baseline without a skill for the first activation. When the candidate passes a completed paired evaluation, choose **Enable trial** and confirm. Type `/skill-name` in an unshared Desktop conversation you own. The instructions load for that model request. Existing skills with the same name keep their usual precedence. Choose **Disable trial** to stop using it, or open a previously enabled version and choose **Restore this version**. The history shows when each transition took effect.
