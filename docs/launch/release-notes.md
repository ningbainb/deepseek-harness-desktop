# DeepSeek Harness Desktop 6.0.0

## 中文

### 本次亮点

- 在对话里给 ningbaiuse 一个完整的网页任务。指定目标分组、字段和期望结果后，Agent 可翻页、填写、选择并保存。每次操作后重新观察页面，最后根据实际显示的结果确认。
- 在 Windows 窗口里可按分组区分同名按钮。目标缺失、控件有歧义或模型猜测旧编号时，Host 会在点击前拦下操作。需要观察布局时，可向支持图像输入的模型请求当前网页或窗口的视觉预览。
- nbfast 先列出匹配项，再按需展开上下文。超过 64 KiB 的单个字段可用 `fast_result` 的字段游标继续读到结尾，同一份结果也可以按行分页。参见 [nbfast 使用说明](../../packages/nbfast/README.zh.md)。

### 验证

在相同的八道题和真实 Chromium、Windows 窗口上，Qwen2.5-0.5B 的原始回答从 6/8 提高到 8/8，达到预期界面结果的题目从 7/8 提高到 8/8。另测的缺失或歧义题上，小模型仍有猜编号的情况，Host 拦下了这些点击。OpenCode Go 的 DeepSeek V4.1 Flash 在一条完整指令下翻页、修改指定分组并核对了保存回执。[测评方法](../../scripts/bench-ningbaiuse/README.md)

### 下载与校验

本轮面向本机 Windows x64 测试目录。程序文件可原地更新，原有 `test-data` 保存已有会话与设置。公开安装包以项目实际发布记录为准。

### 说明

桌面版使用官方 DSH 0.2.3-alpha.2 SDK。视觉预览按需提供，有界缩略图需要已启用的原生截图工具与支持图像的模型。macOS 和 Linux 的验收由各自原生 Runner 执行。[5.7.0 隐私与工作台说明](./release-notes-5.7.0.md)

## English

### Highlights

- Give ningbaiuse a complete browser task in chat. Specify the group, fields, and expected result. The agent can navigate between pages, fill a form, select an option, and save. It reads the page after each action and checks the visible result.
- Identify Windows controls by group when several buttons share a label. The host blocks clicks on missing, ambiguous, or stale targets. Ask an image-capable model for a visual preview of the current browser viewport or window when its layout matters.
- Search with nbfast, then follow a specific result for context. A field larger than 64 KiB can be read to the end with a `fast_result` field cursor. The same snapshot also supports row-based pagination. [nbfast guide](../../packages/nbfast/README.md)

### Verification

On the same eight questions in real Chromium and Windows controls, Qwen2.5-0.5B produced six correct answers before the change and eight after it. Seven tasks reached the expected UI outcome before the change and eight afterward. The small model still guessed on additional missing or ambiguous controls. The host blocked those clicks. In a separate run, OpenCode Go's DeepSeek V4.1 Flash followed one instruction to navigate, edit the intended group, and verify the save receipt. [Benchmark method](../../scripts/bench-ningbaiuse/README.md)

### Download and verification

This iteration targets the local Windows x64 test directory. The application files can be updated in place while existing conversations and settings stay in `test-data`. Public downloads follow the project's published releases.

### Notice

Desktop uses the official DSH 0.2.3-alpha.2 SDK. On-demand visual previews require a native capture tool and an image-capable model and are limited in size. Native runners provide macOS and Linux acceptance results. [5.7.0 privacy and workbench notes](./release-notes-5.7.0.md)
