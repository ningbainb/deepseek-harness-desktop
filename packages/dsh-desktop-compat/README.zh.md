# dsh-desktop-compat

[English](README.md) | 中文

面向 DeepSeek Harness Desktop 2.0 的桌面端兼容修复包。

## 能力

这个包保留现有的“默认排队”交互。当 DSH rc.6 在取消当前任务后进入空闲状态，但普通后续消息仍留在队列中时，插件会重新唤醒官方 Agent 驱动，且不会复制消息或改变先进先出的顺序。它还会把已知的 `code run failed (abort): [object Object]` 展示替换为清晰的停止提示。

实现仅运行在宿主端，使用公开的 `agent/status`、Agent inbox、`followup` 和 `tools/post-execute` SDK 接口。它不会修改 DeepSeek Harness 的文件；上游运行时补齐文档约定的取消行为后，可以直接移除这个包。

Desktop 5.0 通过官方 `session/event`、`sessions.flush` 与投影缓存 `write` 接口持久化已确认的会话标题。每个活跃会话的写入串行执行，先落盘权威日志，再生成检查点。已卸载的会话与关闭阶段不安排新写入；失败仅输出固定诊断，不包含标题、路径或内容。这不会改写历史日志或修改官方包。

## ningbaiuse

Windows CUA 的纯文本观察会在可核验时补上 `snapshot_id`。Agent 可以直接使用文字中的进程、窗口、快照和控件编号，准确定位到这次观察里的目标。

实现复用 DSH 已安装的驱动。交互设计参考了 [Playwright MCP](https://github.com/microsoft/playwright-mcp) 的可访问性快照、[agent-browser](https://github.com/vercel-labs/agent-browser) 的控件引用，以及 [CUA](https://github.com/trycua/cua) 的窗口状态读取。

在「更多工具 → ningbaiuse」启用需要的浏览器或电脑驱动，然后直接描述要完成的事。例如：“找到项目设置里的保存按钮，点一下，看看是否出现‘已保存’。”

Agent 可以直接读取原生快照。收到单条纯文字的控件请求后，Host 按本轮用户原话匹配界面上的名称、分组和数字。找到唯一目标时返回原生定位信息；没有匹配或存在并列候选时，会停止对应操作，等待缩小范围。聚焦观察之后，Host 会核对驱动的目标输入是否使用已显示的定位信息。执行一次、切换页面、收到新指令或经过五分钟后，都需要刷新。Windows 的编号操作还要核对进程、窗口和快照。具体操作和审批沿用原驱动。

填写表单时同时写出控件名和值，例如 `在“显示名称”输入框中输入“Ada”` 或 `在“主题”下拉框中选择“蓝色”`。要核对操作结果，可以追加 `然后确认出现“已保存”`。下一次原生读取会核对可见文字。找不到目标时页面保持原样。Windows 使用选中控件实际提供的操作。

在使用数字编号的快照里，`Row number: -1` 表示当前没有可确认的控件。小型浏览器工具栏中，如果名称或 CSS 选择器包含数字，定位信息下方会单列实际行号。后续筛选仍沿用本轮用户指定的目标。多个同名控件并列时，可以补充分组或更具体的名称。

需要手动搜索时，可以在提问中写出 `ningbaiuse`。Agent 可调用 `ningbaiuse({surface:"browser",query:"保存"})`，再调用返回的原生观察工具。`offset` 和 `limit` 对新观察中的匹配项分页，并保留原生编号和分组。普通查询读到长页面或自动查找未能定位时，也可以使用手动工具。询问短页面时直接读取原生结果即可。

按界面上的名称搜索。例如，`Team 12` 能找到该组的控件，即使别组的按钮碰巧编号为 `[12]`。要直接找这个编号，可以输入 `[12]`。搜索没有命中时，试试更短的界面名称，或重新读取快照。

Windows CUA 可直接调用 `get_window_state`，指定窗口和 `include_screenshot:false`。知道控件名称时还可使用驱动的 `query`。操作后读取新快照，确认实际结果。Host 在内存中短暂保留限长的用户请求和已显示的定位信息。[可复现实测](../../scripts/bench-ningbaiuse/README.md)

可以说“预览当前网页画面”或“给当前窗口做个视觉预览”。支持图像输入的模型可通过 `ningbaiuse_preview` 找到当前已启用的原生截图工具。浏览器仅预览视口，Windows 使用同一目标窗口的 PID 和 HWND。原生工具成功返回且通过 SDK 策略检查后，模型收到一张长边至多 640 像素、至多 128 KiB 的预览。原图及按需生成的缩略图由 SDK 附件服务管理。点击前仍需读取新的无障碍快照定位控件。

## Agent 终端选择

Windows Desktop 的 Agent 保留官方 `pwsh` 工具作为受沙箱策略管理的原生命令入口，
并提供独立的 `desktop_wsl` 工具供 Agent 按次选择 Linux 终端。WSL 不在 Windows
沙箱内，默认每条 WSL 命令都必须由用户单独确认；拒绝或无人确认时不会执行。
用户可在拓展坞的「ningbaiuse → Agent 命令终端权限」选择关闭、逐条确认或始终允许。
始终允许须先通过桌面端原生风险确认，切换后不会逐条弹窗；配置损坏时安全关闭。
工具只接受已安装的普通 Linux 发行版，不会误入 Docker Desktop 等内部发行版；
多个发行版时须明确指定名称。WSL 命令以前台方式运行，默认最长 60 秒。
这与用户手动打开的内置终端 Shell 选择相互独立，不会替换官方 `ctx.shell` 执行器。

## 工具调用参数恢复

部分模型适配器会额外输出一层传输包装，例如
`{"arguments":{"command":"...","description":"..."}}`。Desktop 在公开的
`llm/stream` 钩子中、Agent loop 解析工具调用之前处理它。只有当前工具 schema
接受内层对象、同时拒绝外层包装时，才会展开恰好一层 `arguments`；有歧义、格式错误、
未知工具或其他无效调用一律保持原样，仍由 DSH 的正常 schema 校验处理。

每次恢复或拒绝都会写入有界的运行日志诊断，包含 provider、model、工具名、调用 id、
来源和原因；日志不会写入原始工具参数。

## 历史会话恢复

Desktop 在不修改 DSH 源码的前提下，处理三种已确认的历史格式：误带 Zstandard 后缀的明文 JSONL、数据字段恰好为 `preset` 和 `origin: "default"` 的 v0 `permission/preset`，以及符合已发布 one-shot 或 continuable schema 的 v0 `subagent/descriptor` 第二代数据。后两种修复只移除遗留 `origin` 或将描述符版本 2 改为 3，不凭空补充模型、权限、工具过滤或推理设置。混合记录作为一个完整候选统一校验。替换前保留原始字节备份，候选必须通过官方完整会话迁移目录校验；Runtime 重试失败会恢复原始字节。

恢复覆盖旧的日志读取入口和当前 DSH 原生的历史迁移准备入口。共享修复任务避免并发读取争抢备份；迁移发布与取消仍由内核管理。校验期间检测到源文件变化会拒绝过期候选；修复后检测到变化则禁止回滚覆盖更新的数据，并保留原始备份供恢复。额外字段、未知版本、其他 origin 值、不完整帧、身份不匹配、冲突备份及无关迁移错误均保持原样。诊断只报告数量和有界类型，不包含会话 id、路径、提示词或回复正文。

## 安装

rc.2 启动时，通过官方只读日志句柄和投影缓存 SDK，从已校验的持久日志刷新过期空白检查点，最多四路并发。活动会话、子代理和最新检查点保持不变。不启动 Agent 或供应商请求，不重写原始日志字节；读取失败保持原样，并仅报告数量诊断。

DeepSeek Harness Desktop 2.0 会在隔离的 desktop profile 中自动挂载这个 bundle。这个包不作为通用 Web UI 插件提供。

## 配置

这个 bundle 没有用户配置项。发送仍默认进入队列，steering 消息行为不会改变。

## 已知限制

恢复逻辑只处理 DSH rc.6 在取消后没有唤醒普通 next-turn 消息的问题。官方运行时实现相同的文档契约后，应移除这个兼容包。

## 本机 ACP 会话

桌面兼容层通过 stdio 连接本机已安装的 ACP v1 适配器。内置目录涵盖 Antigravity、Claude Code、Codex 和 OpenCode。快速探测和仅限人工交互的诊断检查可执行文件元数据。其他按需诊断把查找可执行文件和协商计入同一三秒预算。Windows 对受支持包的命令封装直接解析可执行入口。每个桌面主体的轮次摘要使用独立文件，并限制大小和脱敏。参见 [ACP 致谢](NOTICE.md) 和 [工作台指南](../dsh-llm-antigravity/README.zh.md)。

## 开发

```bash
pnpm --filter @ningbainb/dsh-desktop-compat test
pnpm --filter @ningbainb/dsh-desktop-compat build
```
