<p align="center">
  <strong><a href="https://qm.qq.com/q/9hrcdaEYPC">加入 QQ 二群</a> <code>1129522514</code></strong> · <a href="website/assets/qq-group-1129522514.jpg">群二维码</a><br>
  安装答疑 · 模型配置 · 插件分享
</p>

<h1 align="center"><img src="docs/brand/app-icon.png" width="40" alt=""> DeepSeek Harness Desktop</h1>

<p align="center">
  <strong>把 AI 对话、文件和任务按项目放在一起。</strong><br>
  基于 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> 的社区开源桌面版<br>Windows · macOS · Linux
</p>

<p align="center">
  <strong><a href="https://1521003.xyz/#download">加速下载 9.1.0</a></strong> · <a href="https://github.com/ningbainb/deepseek-harness-desktop/releases/latest">GitHub 下载</a> · <a href="https://1521003.xyz/">官网</a> · <a href="README.en.md">English</a>
</p>

![9.1.0 启动时，蓝色粒子在白色背景上汇成一头鲸鱼](website/assets/desktop-9.1.0-startup.webp)

**9.1.0 的粒子鲸鱼回来了。** 在手机上可以搜索已授权的对话，切换插件和保存隐私设置也更稳。 [查看本次更新](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v9.1.0)

[多模型协作](#多模型协作) · [PDF 转 Word](#文档与表格) · [编程与回退](#编程与回退) · [任务自动化](#任务自动化) · [记忆与检索](#记忆与检索) · [插件与操控](#插件与智能操控) · [手机与 SSH](#手机与远程开发) · [主题与桌宠](#主题与桌宠)

## 昨天做到哪儿，今天就从哪儿接着做

做季度销售复盘时，你把“核对各区域合计”记在「项目交接」里。第二天打开工作首页，点击「继续上次会话」，就能从上次的讨论继续核对。

![工作首页中的季度销售复盘，展示当前任务、项目交接、上次会话和任务看板](website/assets/desktop-9.0.0-work-home.webp)

*工作首页 · Windows 9.0.0 · [示例数据来源](website/assets/desktop-9.0.0-preview-provenance.json)*

| 你想做的事 | 在桌面版里怎么做 |
| --- | --- |
| 找回写了一半的消息 | 按 <kbd>Ctrl</kbd> + <kbd>K</kbd>，在「草稿箱」按项目或对话查找。macOS 用 <kbd>Command</kbd> + <kbd>K</kbd>。 |
| 回到关机前的工作 | 点击「恢复上次工作」，重新打开上次的项目、对话和页签。 |
| 用同一份材料试两种思路 | 从问题或已完成的回复创建对话分支。原对话和草稿保留，问题不会自动重发。 |
| 整理堆满侧栏的项目 | 按项目查看对话，在「选择工作区」单独查看 30 天未活跃的项目。文件和历史记录留在原处。 |

**长对话与插件稳定性**　9.0 减少网络波动或超时后的重复请求，降低工具被重复执行的风险。多个窗口检测同一外部助手时共用一次检测。插件启用前会检查兼容性，单个插件设置页加载失败时，其他设置仍可使用。

<details>
<summary>查看草稿箱和恢复上次工作的截图</summary>

[![快速查找中的草稿箱](website/assets/desktop-9.0.0-drafts.png)](website/assets/desktop-9.0.0-drafts.png)

[![恢复上次工作的入口与项目记录](website/assets/desktop-9.0.0-previous-work.png)](website/assets/desktop-9.0.0-previous-work.png)

</details>

## 下载与安装

在国内可先用[官网加速下载](https://1521003.xyz/#download)。下表是 9.1.0 的 GitHub 安装包直链。

| 系统 | 安装包 | 安装与更新 |
| --- | --- | --- |
| Windows x64 | [下载 EXE](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/DeepSeek-Harness-Desktop-Setup-9.1.0-x64.exe) | 已含 DSH、Node.js、pnpm 和 Git。通过「帮助」检查更新，默认自动选择下载线路。 |
| macOS Apple Silicon | [下载 DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/DeepSeek-Harness-Desktop-9.1.0-arm64.dmg) 或 [ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/DeepSeek-Harness-Desktop-9.1.0-arm64.zip) | 未签名、未公证的预览版，需手动更新。请先看 [macOS 安装指南](docs/macos-preview.zh.md)。 |
| Linux x64 | [下载 DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/DeepSeek-Harness-Desktop-9.1.0-amd64.deb) | 预览版，使用系统包管理器安装和更新。查看 [Linux 安装指南](docs/linux-preview.zh.md)。 |

[校验安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/SHA256SUMS.txt) · [签名状态](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.1.0/release-manifest.json) · [三端构建记录](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/52938899029) · [升级与回滚](docs/upgrade-and-rollback.md)

**已安装 Windows 9.0.0？** 打开「帮助」里的「检查更新」，下载后保存工作，选择「重启并安装」。默认使用 Stable 稳定频道，自动选择下载线路。也可手动切换到 Beta。

## 第一次使用

1. 按 <kbd>Ctrl</kbd> + <kbd>K</kbd>（macOS 用 <kbd>Command</kbd> + <kbd>K</kbd>）打开「快速查找」，输入「模型设置」并回车。登录 bai，或配置已有的模型服务。模型费用由所选服务商决定。
2. 选择一个项目文件夹。办公模式适合读文档、核对表格，专业模式适合读代码、看改动和运行命令。
3. 新建会话，试试下面这条指令。看完结果，再决定要让助手处理哪些文件。

> 先只读这个文件夹。用三句话介绍项目，列出最值得我先看的三个文件，说明理由。请不要修改文件。

## 功能一览

*点击图片可查看原图。桌面功能图取自 [9.0.0](website/assets/desktop-9.0.0-gallery-provenance.json)，启动画面与手机视图取自 [9.1.0](website/assets/desktop-9.1.0-preview-provenance.json)。*

### 多模型协作

**同一个问题，可以让模型分工完成，也可以让它们互相挑错。**

- **多模型议会**　在对话里输入 `/council deep 这份上线方案遗漏了哪些风险？`。各模型先独立回答，再匿名互评、排名，最后由主持模型汇总。换成 `quick` 可直接汇总，`debate` 则让正反双方辩论。[查看议会用法](packages/dsh-council/README.zh.md)
- **Agent Team 与性价比模式**　让不同角色分别做调研、实现和复核。也可以让主控模型拆任务、检查结果，把批量处理交给成本更低的执行模型。两种模式可以一起用。
- **本机助手同窗协作**　用 `/acp` 调出已配置的 Codex、OpenCode 或 Gemini（Antigravity CLI），按会话切换，也能在右侧并排工作。[接入外部助手](docs/acp-and-antigravity.md)
- **模型选择**　支持 bai、第三方 API 和通过 ChatGPT 登录使用可用的 Codex 模型。常用模型可以置顶，推理强度按模型实际能力提供。议会和多助手会产生多次请求，请留意用量。

<details>
<summary>查看多模型协作与性价比模式 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-fusion.webp"><img src="website/assets/desktop-9.0.0-fusion.webp" width="48%" alt="9.0.0 · 选择参与协作的模型"></a>
  <a href="website/assets/desktop-9.0.0-value.webp"><img src="website/assets/desktop-9.0.0-value.webp" width="48%" alt="9.0.0 · 性价比模式与模型分工"></a>
</p>

</details>

### 文档与表格

**把扫描件变成能继续编辑的 Word，把多份材料整理成 Excel。** 在对话里选择 PDF 页面或图片，确认接收方后交给视觉模型转写。也能直接读取 Word、Excel、PPT、PDF 和获准访问的网页。

> 试试把三份报价单放进同一个项目，要求助手按品名、单价和交付日期生成对比表，缺失项留空，并标出需要人工核对的地方。

- **整理文件**　先预览分类和移动方案，确认后再执行。保留整理日志，就能按记录撤回。[文档解析与文件整理](packages/dsh-doc-ingest/README.zh.md)
- **对话里的小工具**　把流程画成 Mermaid 图，在本机渲染并导出 SVG 或 PNG。通过 MCP Apps 使用交互工具，也能把常用的私人小应用固定在侧栏。[查看图表与小应用](packages/dsh-chat-artifacts/README.zh.md)

### 编程与回退

**让助手改代码之前可以先看方案，改完之后能逐个文件检查。**

- **接着旧项目做**　从 Claude Code 或 Codex 只读发现项目与历史会话，预览后再导入。历史工具调用不会重新执行。
- **批量读写与用量明细**　[nbfast](packages/nbfast/README.zh.md) 批量读文件、预览精确改动，在输入框下方核对节省明细。用量看板可查看输入和输出 Token、缓存命中率、上下文占用、请求耗时、滚动一秒的生成速度，以及供应商提供的余额与费用。
- **文件与 Git**　右侧分屏查看 Markdown、HTML、代码、CSV、图片、PDF 和 Office 文件。切到差异视图可暂存、取消暂存或丢弃变更，Git 图谱能追踪分支和提交。Windows 终端支持 PowerShell、PowerShell 7、CMD 和 WSL。
- **逐轮检查点**　点击回复下方的「查看变更」，并排查看修改，按文件或整轮恢复。恢复操作本身也能撤销，检查点与项目的 Git 历史分开保存。[了解恢复范围](packages/dsh-checkpoints/README.zh.md)

<p align="center">
  <a href="website/assets/desktop-9.0.0-files.webp"><img src="website/assets/desktop-9.0.0-files.webp" width="48%" alt="9.0.0 · 在对话旁预览项目文档"></a>
  <a href="website/assets/desktop-9.0.0-git.webp"><img src="website/assets/desktop-9.0.0-git.webp" width="48%" alt="9.0.0 · 查看分支与合并记录"></a>
</p>

<p align="center"><sub>左侧预览项目文档，右侧查看分支与合并记录 · Windows 9.0.0</sub></p>

<details>
<summary>查看会话导入和用量记录 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-import.webp"><img src="website/assets/desktop-9.0.0-import.webp" width="48%" alt="9.0.0 · 从其他助手导入历史会话"></a>
  <a href="website/assets/desktop-9.0.0-usage.webp"><img src="website/assets/desktop-9.0.0-usage.webp" width="48%" alt="9.0.0 · 用量、余额和消费记录"></a>
</p>

</details>

### 任务自动化

**例如，每周五整理项目进展，或在新报表进入目录时生成摘要。**

- **Pilot 主动工作流**　按时间、目录变化或网页变化触发。为每项任务设置确认规则、请求上限和失败重试。也可以从工作首页把常用流程保存为模板。
- **任务看板与收件箱**　把任务交给助手执行，跟踪待办、进行中、完成和失败状态，打开运行记录查看结果与证据。跨会话的待确认操作集中在 AI 工作收件箱。
- **后台与通知**　按需开启个人定时任务和后台调度，最小化到托盘后继续工作。支持桌面通知和飞书、钉钉、企业微信消息提醒。

<details>
<summary>查看项目交接与定时任务 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-tasks.webp"><img src="website/assets/desktop-9.0.0-tasks.webp" width="48%" alt="9.0.0 · 查看当前任务与项目交接"></a>
  <a href="website/assets/desktop-9.0.0-schedule.webp"><img src="website/assets/desktop-9.0.0-schedule.webp" width="48%" alt="9.0.0 · 设置每周执行的任务"></a>
</p>

</details>

### 记忆与检索

**不用反复解释项目约定，也能核对助手引用了哪条记忆。** 在拓展坞中确认、编辑或删除本机记忆，按需开启对话引用。在回复中展开「已复用」，查看来源和摘要。

- **本地检索**　用快速查找回到历史对话，或搜索已加入知识库的资料。[了解索引范围](packages/dsh-local-search/README.zh.md)
- **本机成长中心**　在「个人偏好」中按来源管理复盘授权，查看成长报告和待确认建议。会话还支持加密备份与同步。

<details>
<summary>查看本机成长与记忆管理 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-growth-overview.webp"><img src="website/assets/desktop-9.0.0-growth-overview.webp" width="48%" alt="9.0.0 · 本机成长与记忆设置"></a>
  <a href="website/assets/desktop-9.0.0-memory-settings.webp"><img src="website/assets/desktop-9.0.0-memory-settings.webp" width="48%" alt="9.0.0 · 查找和管理已保存的记忆"></a>
</p>

</details>

### 插件与智能操控

**把常用做法存成技能，让助手在你看得见的窗口里操作。**

- **Skills 与插件市场**　在输入框搜索和插入技能，技能中心会标明它来自项目 `.dsh/skills`、个人 DSH 目录还是 Agents Skills。拓展坞的「发现」提供社区插件与创意工坊，桌面版用独立配置管理安装和更新。
- **Browser Use**　在隔离的可见浏览器中打开网页、查资料或操作表单。点击、输入、上传和下载需经审批。
- **Computer Use**　在支持的环境中查看窗口与截图，确认后再执行鼠标或键盘动作。可在操控中心单独管理浏览器和电脑权限。

<details>
<summary>查看插件、技能、智能操控和个人偏好 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-plugins.webp"><img src="website/assets/desktop-9.0.0-plugins.webp" width="48%" alt="9.0.0 · 插件与创意工坊入口"></a>
  <a href="website/assets/desktop-9.0.0-skills.webp"><img src="website/assets/desktop-9.0.0-skills.webp" width="48%" alt="9.0.0 · 技能中心"></a>
  <a href="website/assets/desktop-9.0.0-control.webp"><img src="website/assets/desktop-9.0.0-control.webp" width="48%" alt="9.0.0 · 智能操控中心"></a>
  <a href="website/assets/desktop-9.0.0-prompt.webp"><img src="website/assets/desktop-9.0.0-prompt.webp" width="48%" alt="9.0.0 · 个人偏好设置"></a>
</p>

</details>

### 手机与远程开发

**电脑上跑任务，离开工位后用手机看结果、接着追问。**

- **手机配对**　在可信局域网扫码，查看工作区、新建会话、收发消息、切换模型和调整思考强度。不用时可撤销设备授权。跨网络访问可按需配置隧道。[了解配对边界](docs/desktop.md#local-lan-mobile-access)
- **SSH 工作台**　从 `~/.ssh/config` 导入主机，打开 Web Terminal、通过 SFTP 传文件、设置本地端口转发或在多台主机执行任务。助手也能调用已配置的远程主机。
- **QQ Bot**　在拓展坞扫码连接，让 QQ 私聊和群聊与本机 Harness 会话联动。

<p align="center">
  <a href="website/assets/desktop-9.1.0-chat.webp"><img src="website/assets/desktop-9.1.0-chat.webp" width="29%" alt="9.1.0 · 手机查看桌面项目的回复"></a>
  <a href="website/assets/desktop-9.1.0-models.webp"><img src="website/assets/desktop-9.1.0-models.webp" width="29%" alt="9.1.0 · 在手机上选择模型"></a>
</p>

<p align="center"><sub>在手机上接着聊，也能切换模型 · 9.1.0 手机浏览器视图，使用模拟对话</sub></p>

### 主题与桌宠

**工作台可以是熟悉的 Windows XP，也可以是深色的鲸吟。** 皮肤中心支持先预览再应用，还有 Harbor、方块世界、Blue Fantasy、初音未来、交易终端和怀旧 QQ 等风格。

- **鲸鱼娘与大肥鱼**　鲸鱼娘会随助手思考、工作、等待和完成切换动作，可以命名、拖动或隐藏。喜欢收集装扮，还可以打开鲸屿图鉴、衣橱和 3D 工作室。
- **全页粒子鲸鱼**　主界面可以启用粒子主题，动效会跟随输入、弹窗、后台状态和系统「减少动态效果」设置调整。独立窗口和项目侧栏记住上次布局。

<p align="center">
  <a href="website/assets/desktop-9.0.0-blue.webp"><img src="website/assets/desktop-9.0.0-blue.webp" width="48%" alt="9.0.0 · Blue Fantasy 主题"></a>
  <a href="website/assets/desktop-9.0.0-xp.webp"><img src="website/assets/desktop-9.0.0-xp.webp" width="48%" alt="9.0.0 · Windows XP 主题"></a>
</p>

<p align="center"><sub>Blue Fantasy 与 Windows XP 主题 · Windows 9.0.0</sub></p>

<details>
<summary>查看桌宠、皮肤中心和其他主题 · Windows 9.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-9.0.0-pet.webp"><img src="website/assets/desktop-9.0.0-pet.webp" width="48%" alt="9.0.0 · 桌宠与快捷操作"></a>
  <a href="website/assets/desktop-9.0.0-skins.webp"><img src="website/assets/desktop-9.0.0-skins.webp" width="48%" alt="9.0.0 · 管理已安装的皮肤"></a>
  <a href="website/assets/desktop-9.0.0-mint.webp"><img src="website/assets/desktop-9.0.0-mint.webp" width="48%" alt="9.0.0 · 薄荷主题"></a>
  <a href="website/assets/desktop-9.0.0-blocks.webp"><img src="website/assets/desktop-9.0.0-blocks.webp" width="48%" alt="9.0.0 · 方块世界主题"></a>
</p>

</details>

## 数据与隐私

调用在线模型时，相关消息和文件内容可能发送给所选服务商。正式社区包默认启用匿名产品统计，可在「隐私与安全」中单独关闭。详见[隐私政策](PRIVACY.md)和[安全问题报告方式](SECURITY.md)。

## 参与社区

[加入 QQ 二群 1129522514](https://qm.qq.com/q/9hrcdaEYPC) 交流使用经验。遇到可复现的问题，请在 [Issues](https://github.com/ningbainb/deepseek-harness-desktop/issues) 附上系统、版本和复现步骤，记得遮挡密钥与私人内容。

- **了解项目**　[桌面版技术说明](docs/desktop.md) · [历次发布](https://github.com/ningbainb/deepseek-harness-desktop/releases) · [历史更新日志](CHANGELOG.md)
- **参与开发**　[贡献指南](CONTRIBUTING.md) · [Windows 构建](docs/windows-e-build-environment.md) · [开发插件](docs/plugins.md) · [发布流程](docs/launch/desktop-release-workflow.md)
- **兼容与支持**　[兼容性政策](docs/compatibility-policy.md) · [运行时支持](docs/runtime-support-policy.md) · [Star 历史](https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date)

**内核版本**　桌面版 9.1.0 内置 [DSH 0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2) 候选版。具体版本见[桌面依赖清单](apps/dsh-desktop/package.json)。

项目由 **ningbai牛逼** 维护，采用 [BSD-3-Clause](LICENSE) 许可证。第三方组件保留原许可与署名，见 [NOTICE](NOTICE.md)。

[在爱发电支持维护](https://www.ifdian.net/a/ningbai) · [赞助二维码](website/assets/afdian-qr.svg) · [LINUX DO 社区](https://linux.do)
