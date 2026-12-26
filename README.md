# DeepSeek Harness Desktop

<p align="center"><img src="docs/brand/app-icon.png" width="160" alt="DeepSeek Harness Desktop 应用图标"></p>

中文 | [English](README.en.md)

DeepSeek Harness Desktop 是基于官方 DSH 的社区开源桌面工作台，用于对话、项目、本机记忆、插件和任务自动化。

**ningbainb 8.0.4 正式版** · 修复聚合模型中转（bai）一键登录在 Windows 系统代理下的连接失败，透出具体错误原因并识别隐私护盾严格离线模式。[查看本版说明](docs/launch/release-notes.md)

**开发预览**  本分支在 8.0.4 基础上适配 [DSH 0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1)。具体版本见[桌面依赖清单](apps/dsh-desktop/package.json)。下方的 8.0.4 正式版下载仍使用 DSH `0.3.0-rc.2`。

[加速下载](https://1521003.xyz/#download) · [下载最新版 (GitHub)](https://github.com/ningbainb/deepseek-harness-desktop/releases/latest) · 8.0.4 官方直链（[Windows x64](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-Setup-8.0.4-x64.exe) / [macOS arm64 DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-arm64.dmg) / [macOS ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-arm64.zip) / [Linux DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-amd64.deb)） · [项目官网](https://1521003.xyz/) · [使用文档](docs/desktop.md) · [更新日志](CHANGELOG.md)

Windows x64 安装包为 398.3 MiB。在「帮助」菜单选择「检查更新」。下载完成后，保存工作并点击「重启并安装」。如果下载中断，可切换下载线路并点击「重新检查」。如上次恢复失败，请保留备份和临时文件，关闭占用文件的程序后，用原账号在原目录覆盖安装，无需卸载。macOS 和 Linux 预览版请手动更新。

[发行说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v8.0.4#中文) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/51802259063) · [SHA-256](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/SHA256SUMS.txt) · [签名状态](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/release-manifest.json)

![8.0.4 Windows 正式版工作首页，使用模拟的季度复盘任务](website/assets/desktop-8.0.4-work-home.webp)

[查看 8.0.4 正式版截图来源](website/assets/desktop-8.0.4-preview-provenance.json)

## 7.0.0 正式版（历史版本）

- **本机成长中心**在「拓展坞 → 桌面设置 → 个人偏好」查看成长报告与待确认建议，按来源管理复盘授权。
- **记忆复用**可在拓展坞管理本机记忆并控制对话引用。启用后，回复中的「已复用」可展开查看来源和摘要。
- **Pilot 主动工作流**从任务看板设置定时、目录变化、网页变化等触发条件，并为任务配置确认规则、请求上限和失败重试。

支持应用内更新的 Windows 版本可在「帮助 → 检查更新」升级。macOS 和 Linux 预览版可手动下载安装。

[发行说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v7.0.0#中文) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/48560743076) · [全部实机截图](https://1521003.xyz/#desktop-7-highlights)

![Windows 实机截图，Pilot 定时工作流](website/assets/desktop-7.0.0-pilot-workflow.webp)

<details>
<summary>本机成长中心和记忆管理实拍</summary>

![Windows 成长中心实拍](website/assets/desktop-7.0.0-growth-center.webp)

![Windows 本机记忆管理实拍](website/assets/desktop-7.0.0-memory-management.webp)

</details>

## 6.2.2 正式版

修复市场换肤中断后的恢复和重试，统一配置名称校验。继续使用 DSH 0.2.3-alpha.2 内核。

[发行说明](docs/launch/release-notes-6.2.2.md) · [正式安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.2) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47463320382)

## 6.2.1 正式版

修复市场皮肤切换、配置恢复和 Windows 更新核验。继续使用 DSH 0.2.3-alpha.2 内核。

[发行说明](docs/launch/release-notes-6.2.1.md) · [正式安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.1) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47443331417)

## 6.2.0 正式版

本次调整隐私默认行为，减少日常对话被误拦截的情况，并修复自动更新、模型设置、插件安装和恢复。会话日志额外上传仍默认关闭，已有明确设置继续生效。内核保持官方 DSH `0.2.3-alpha.2`。

[发行说明](docs/launch/release-notes-6.2.0.md) · [正式安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47390671345)

## 6.1.0 正式版

本次集中修复自动更新、Community Home 迁移恢复、插件市场安装、模型目录与图片发送，并优化会话导入、全局搜索、检查点与定时任务。隐私守护自动处理可安全脱敏的请求，让正常任务继续运行。

[发行说明](docs/launch/release-notes-6.1.0.md) · [正式安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.1.0) · [三端验收](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47191861622)

## 6.0.0 正式版

在对话中处理本地 PDF 和图片，生成可编辑的 Word 与 Excel，或先预览文件整理方案再一键撤回。支持多模型匿名议会、可固定到侧栏的私人小应用，以及个人定时任务和加密备份。

[68 项双语功能清单](docs/launch/release-notes-6.0.0.md) · [Windows 候选版截图来源](website/assets/desktop-6.0.0-preview-provenance.json)

![6.0.0 Windows 候选版模型接入界面](website/assets/desktop-6.0.0-model-chooser.webp)

## 5.6.0 正式版

- **多款本机 AI 助手同窗协作。** 按会话选用本机 Gemini（Antigravity CLI）、Codex、OpenCode 等助手，右侧栏并排协作并支持 `/acp` 快捷呼出。[ACP 指南](docs/acp-and-antigravity.md) · [nbfast 省钱引擎](packages/nbfast/README.zh.md)
- **更省额度的代码读写（nbfast）与实时省额明细。** 批量读取文件、先预览再精准改写，底部用量栏实时展示节省额度与详细账单。
- **全局 `Ctrl+K` 搜索与办公文档直读。** 一键检索历史对话与项目知识库，支持 Word、Excel、PPT、PDF 与授权网页解析。[文档解析](packages/dsh-doc-ingest/README.zh.md) · [本地检索](packages/dsh-local-search/README.zh.md)
- **离线流程图、对话小工具与改文件「后悔药」。** Mermaid 离线渲染与 SVG/PNG 一键导出；每轮自动保存独立检查点并支持左右对比与可撤销恢复。[MCP Apps](packages/dsh-chat-artifacts/README.zh.md) · [检查点](packages/dsh-checkpoints/README.zh.md)
- **消息推送与默认国内加速更新。** 支持飞书 / 钉钉 / 企业微信通知提醒，默认内置 `https://download.1521003.xyz/releases/` 国内加速线路与 GitHub 自动回退；随包集成官方 DSH `0.2.3-alpha.2` 与 Cordis `4.2.0-alpha.1`。

![Windows 会话主界面](website/assets/desktop-5.6.0-main.webp)

<table>
  <tr><th>插件发现与创意工坊</th><th>个人偏好与本地记忆</th></tr>
  <tr><td><a href="website/assets/desktop-5.6.0-dock.webp"><img src="website/assets/desktop-5.6.0-dock.webp" width="440" alt="5.6.0 插件发现页的创意工坊来源"></a></td><td><a href="website/assets/desktop-5.6.0-memory.webp"><img src="website/assets/desktop-5.6.0-memory.webp" width="440" alt="5.6.0 个人偏好中的记忆设置"></a></td></tr>
</table>

[5.6.0 发行说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.6.0) · 加速直链（[Win64](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-Setup-5.6.0-x64.exe) / [macOS DMG](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-arm64.dmg) / [macOS ZIP](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-arm64.zip) / [Linux DEB](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-amd64.deb) / [SHA-256](https://download.1521003.xyz/releases/desktop-v5.6.0/SHA256SUMS.txt)） · [三端验收 CI](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46191307969) · [Windows 实拍来源](website/assets/desktop-5.6.0-provenance.json)

## 5.3.5 正式版（历史版本）

- **稳定性**。Windows 覆盖安装沿用原目录、会话和配置。
- **UI 升级**。会话侧栏更聚焦，常用工具从拓展坞直达。创意工坊并入插件的「发现」。
- **性能优化**。长回复减少重复布局，列表和资源按需读取，安装减少跨盘搬运。
- **记忆**。在个人偏好中管理本地记忆，模型建议经确认后保存。
- **内核**。随包适配官方 DSH `0.2.2-rc.5`。

<table>
  <tr><th>插件发现与创意工坊</th><th>个人偏好与记忆</th></tr>
  <tr><td><a href="website/assets/desktop-5.3.5-dock.webp"><img src="website/assets/desktop-5.3.5-dock.webp" width="440" alt="插件发现页的创意工坊来源"></a></td><td><a href="website/assets/desktop-5.3.5-memory.webp"><img src="website/assets/desktop-5.3.5-memory.webp" width="440" alt="个人偏好中的记忆设置"></a></td></tr>
</table>

[5.3.5 发行说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.3.5) · [Windows 实拍来源](website/assets/desktop-5.3.5-provenance.json)

支持 Windows 10 / 11 x64、macOS 13+ Apple Silicon arm64 Preview 和 Linux x64 Preview。安装包包含 Node.js 与 DSH。Windows 内置 Git，macOS 和 Linux 通过系统 Git 提供相关操作。应用使用独立的身份、数据目录与更新源，按 BSD-3-Clause 许可发布。

> **项目由 ningbai牛逼 维护**：如果 DeepSeek Harness Desktop 对你有帮助，欢迎在[爱发电支持 ningbai牛逼](https://www.ifdian.net/a/ningbai)。你的支持将用于服务器、测试环境和后续维护。
>
> 扫码支持：
>
> <a href="https://www.ifdian.net/a/ningbai"><img src="website/assets/afdian-qr.svg" width="180" alt="爱发电赞助二维码"></a>

## DeepSeek Harness Desktop 用户二群

QQ 二群：**1129522514**

**[点击一键加入 QQ 二群](https://qm.qq.com/q/9hrcdaEYPC)**

<a href="https://qm.qq.com/q/9hrcdaEYPC"><img src="website/assets/qq-group-1129522514.jpg" width="280" alt="DeepSeek Harness Desktop QQ 二群 1129522514 加群二维码"></a>

欢迎加入社群交流：

- 使用与配置交流
- 插件与 Skills 分享
- 模型配置与使用经验
- 自动化玩法
- 主题与桌宠
- 新版本体验与功能建议

> **GitHub 下载速度较慢？**  
> 群内会同步提供最新版安装包，也可以直接交流安装与使用问题。

---

### 5.1.0：三端同版，完整输出与简洁设置

[5.1.0 正式 Release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.1.0) 于 2026-10-25 15:09:51 UTC 发布，使用官方 NPM Runtime/SDK `0.2.1-rc.2` 与 Electron `44.0.0`，不修改官方源码。[正式标签运行 40199647851](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/40199647851) 在 `eb1223ddfee78eccadd76d8022501cd1806d9d3d` 三端与 publish 全成功。五个公开安装文件已独立下载，字节、SHA-256、GitHub digest 与合并清单一致；Windows updater SHA-512 和 manifest 也已验证。

- 消费确认与流式背压保留完整输出和历史；异步资源读取与 HMR 重扫保留授权、缓存及取消清理语义，不宣称普遍性能百分比。
- 安装目录逐项校验，注册表失败逐项恢复；技能市场首次启用需确认，反馈、翻译、自动更新及项目布局扫描默认关闭，来源替换采用可恢复事务。确认不是执行沙箱。
- 无框拓展坞保留 15 个导航、搜索、控件、高级详情、关键风险提示、选中态与键盘焦点；仅独立设置窗口不挂载浮动宠物，主会话宠物与保存配置保留。
- Windows core 28/28、packaged-full 44/44，无豁免；真实 Setup 新装、4.3.0/5.0.0/5.0.1 分别升级、同版覆盖、重启、卸载与旧 provider/会话数据保全通过。默认官方皮肤、侧栏折叠、模型接入、Skills、托盘及既有入口保留。

Windows Desktop 单测 1943/1943、零跳过；macOS/Linux 各 1906 通过、37 项既有平台跳过、零失败（总计各 1943），scripts 三端均 213/213。三端均未签名，macOS 未公证且要求 arm64/macOS 13+，macOS/Linux 为 Preview；Linux 本版仅 Ubuntu 22.04 原生 Runner 验证，不借用 Ubuntu 24 历史结果。同号 5.1.0 本地内测包须手动下载正式包覆盖，不承诺同号自动更新。三端公开载荷的正式 telemetry 配置已核实，匿名统计和 opt-out 政策不变；未提交生产事件或验证生产入库。

[5.1.0 双语发布说明](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.1.0) · [三端实际资产清单](docs/launch/release-manifest-all-platforms.json) · [最终 Windows 截图来源](docs/screenshots/desktop-5.1.0/provenance.json)

以下原图来自正式标签 Windows 隔离 QA：主界面是实际主 WebContents，Dock 是宿主与子视图同窗原生采集，无 diagnostic 合成或模拟模型会话。未配置模型不代表已授权；Dock 图保留真实滚动截断，不表示全部控件同时可见，也不代表 macOS/Linux 截图、真人付费或断电回滚验收。

![5.1.0 Windows 官方默认外观、折叠工具与保留的主会话宠物](docs/screenshots/desktop-5.1.0/main.png)

| 浅色简洁设置，未配置状态 | 暗色简洁设置，真实滚动位置 |
| --- | --- |
| ![5.1.0 Windows 浅色原生拓展坞](docs/screenshots/desktop-5.1.0/settings-light.png) | ![5.1.0 Windows 暗色原生拓展坞](docs/screenshots/desktop-5.1.0/settings-dark.png) |

### 5.0.1：输出更顺，侧栏更清楚，三端同版

[5.0.1 正式安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.0.1)已在 Windows x64、macOS arm64 Preview、Linux x64 Preview 同版发布。官方 NPM Runtime 保持 `0.2.0-rc.2`；三端原生验证、打包和启动冒烟通过，Windows 源码回归 27/27、完整打包回归 43/43。隔离 Runner 验证真实新装、4.3.0 和 5.0.0 覆盖升级、同版重装及重启数据保全；不是所有历史版本或物理设备验收。

- **默认更清爽**：新用户使用官方原生皮肤，升级保留已有皮肤、背景和明确保存的设置，15 款内置皮肤仍可选择。
- **流式输出减负**：文本和 Markdown 更新避开重复侧栏扫描，完整保留中文、代码、工具结果与轮次导航，不靠截断内容提速。
- **侧栏让出空间**：工具支持折叠、键盘展开与重启恢复；仅保留底部拓展坞入口和今日消费，工作区及会话列表继续可用。
- **暗色拓展坞可读**：纯色面板替代玻璃效果，暖导航清除旧配色；15 个入口、功能搜索和键盘焦点保留，上下文提示避免反复闪动。
- **后台与升级更可靠**：菜单支持最小化到托盘、恢复和明确退出；Windows 升级识别原安装目录，事务备份、失败回滚及新旧模型配置保全继续提供。
- **完整工作台与隐私**：模型协作、Skills、插件详情配置、第三方 API、bai 授权和历史会话保护继续可用；匿名埋点不采集用户正文或凭据。

三端均未签名，macOS 未公证。请核对同 Release 的 [SHA-256](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v5.0.1/SHA256SUMS.txt)；[5.0.1 发布说明](docs/launch/release-notes-5.0.1.md)与[实际资产清单](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v5.0.1/release-manifest.json)记录边界。截图来自同发布提交的候选包 Windows 隔离验收；配置页由真实窗口与内嵌 WebContents 同步采集合成，不注入用户对话，不代表 macOS/Linux 截图或物理设备验收。

| 官方默认皮肤与折叠侧栏 | 展开工具仍可访问 |
| --- | --- |
| ![5.0.1 Windows 官方默认皮肤](docs/screenshots/desktop-5.0.1/main.png) | ![5.0.1 Windows 工具展开](docs/screenshots/desktop-5.0.1/sidebar-expanded.png) |
| 暗色模型协作 | 插件中心 |
| ![5.0.1 Windows 暗色模型协作](docs/screenshots/desktop-5.0.1/collaboration.png) | ![5.0.1 Windows 插件中心](docs/screenshots/desktop-5.0.1/plugins.png) |

### 5.0.0：稳定升级，三端同版

5.0.0 锁定官方 NPM DSH `0.2.0-rc.2`，使用公开 `dsh-web-all@0.4.4` 与 Desktop 专有适配，不修改官方源码。[Windows x64、macOS arm64、Linux x64 已同版发布](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.0.0)，三端原生门禁通过；Windows 完整打包回归 40/40，并在隔离 Runner 验证真实新装、4.3.0 覆盖升级及重启。macOS/Linux 仍为 Preview；三端未签名，macOS 未公证。下载按同目录 SHA-256 核验，升级前保留重要数据备份。

- **会话更可靠**：认证分片承载长历史与工具结果，覆盖 A→B→A 切换及重启恢复；超限明确报错，不静默截断，也不自动上传旧会话。
- **升级保护数据**：覆盖安装使用事务备份与失败回滚；保全 Profile 中新旧模型、插件配置及用户开关，恢复插件详情配置、Skills 与用量统计入口。
- **模型接入更省步骤**：bai 登录后优先选择真实目录中的 `deepseek-flash`，定期更新目录；缺少授权或密钥失效时引导浏览器登录，不自动充值、付费或重发消息。第三方 API 仍可独立接入。
- **工作台完整保留**：任务看板、Git、文件交付、模型协作、桌宠、15 套皮肤、SSH 与远程访问继续提供；恢复 4.4.0 品牌图标。
- **终端与操控边界清楚**：保留 PowerShell、PowerShell 7、WSL、CMD 选择；Agent WSL 独立审批，Browser Use 和 Computer Use 默认关闭，启停失败恢复原配置。
- **三端与隐私**：统一版本，分别使用原生 Runner 验收；安装包不签名，macOS 不公证。官方包包含匿名使用统计，不采集会话、代码、路径、截图或凭据，开发与测试版本默认断开。

[上游同步记录](docs/upstream-web-sync.md) · [升级与回滚](docs/upgrade-and-rollback.md) · [5.0.0 发布说明](docs/launch/release-notes-5.0.0.md)

以下为 5.0.0 Windows 隔离运行界面，不代表 macOS 或 Linux 已验收；扩展坞配置页由真实窗口与内嵌 WebContents 采集合成，无注入用户数据。

| 主界面 | 扩展坞插件中心 |
| --- | --- |
| ![5.0.0 Windows 主界面](docs/screenshots/desktop-5.0.0/main.png) | ![5.0.0 Windows 插件中心](docs/screenshots/desktop-5.0.0/plugins.png) |
| 模型接入与 bai 授权 | Skills 与统一发现 |
| ![5.0.0 Windows 模型接入](docs/screenshots/desktop-5.0.0/bai-models.png) | ![5.0.0 Windows Skills](docs/screenshots/desktop-5.0.0/skills.png) |

### 4.1.0：让 DeepSeek 操作浏览器和电脑

4.1.0 引入智能操控。Windows x64 为正式版，macOS arm64 与 Linux x64 为 Preview；三端全部通过后才会进入同一个 GitHub Release。

- **Browser Use**：默认使用官方 Playwright MCP，在可见、隔离的系统浏览器会话中执行；自动发现 Chrome、Edge 或 Chromium，点击、输入、上传和下载仍需审批。
- **Computer Use**：默认使用随包安装的 Cua Driver Native，外置 MCP 可作为隔离回退；截图和窗口枚举可观察，鼠标键盘操作逐次确认，连续启动失败自动进入安全模式。
- **DSH 0.1.6 破坏性更新适配**：精确锁定 `@deepseek-ai/dsh@0.1.6-alpha.1`，完成 Agent、Session、PTC、Workflow、Sandbox 与 Agent Team 新契约迁移。
- **3.5/4.0 数据事务继承**：会话与长上下文、Workspace、模型、凭据引用、Skills、插件、皮肤、桌宠与协作设置在修改前备份，失败回滚，原始 Session 日志不被无备份改写。
- **埋点保持克制**：新增的操控事件仅使用固定结果词表，不采集 URL、域名、窗口名称、截图、Prompt、工具参数、路径或凭据，详见 [隐私政策](PRIVACY.md)。

[智能操控使用指南](docs/smart-control.md) · [4.1.0 发布记录](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v4.1.0)

![DeepSeek Harness Desktop 4.1.0 智能操控中心](docs/screenshots/desktop-4.1.0/control-center.png)

### 持续提供的核心能力

- **性价比模式 V2**：专家主控模型负责理解、拆解、派发、复核和汇总，副模型 / 子代理只处理被派发的局部任务；首次选择会自动引导配置。
- **大模型用量看板**：实时展示余额、输入/输出 Token、上下文、缓存、请求耗时与费用；峰值采用严格滚动 1 秒算法，不再把一次 usage 汇总事件误当作瞬时速率。
- **Claude Code / Codex 项目导入**：只读发现项目和历史会话，预览后导入 Harness 工作区；敏感信息脱敏，历史工具调用不会重新执行。
- **启动与插件稳定性继续加固**：启动阶段可见、事务修复可回滚、第三方插件错误隔离，原有 DSH Home 与插件直接延续。

[查看完整发布说明](docs/launch/release-notes.md) · [查看历史更新日志](CHANGELOG.md) · [升级与回滚指南](docs/upgrade-and-rollback.md)

---

## 模型协作、Skills 与模型接入

以下为 5.0.0 Windows 隔离运行截图，展示模型协作、Skills 与模型接入；不代表 macOS/Linux 的实际界面或正式安装验收。

### 模型协作：Agent Team 与性价比模式放在同一处

会话侧栏的“模型协作”会直接打开唯一的拓展坞窗口并进入协作页。Agent Team 负责多角色协作，性价比模式负责主控与执行模型分工；两者互不排斥，可独立开启或同时使用。

![DeepSeek Harness Desktop 5.0.0 Windows 模型协作页面](docs/screenshots/desktop-5.0.0/collaboration.png)

### Skills：会话菜单与技能中心使用同一目录

4.0 统一扫描项目 `.dsh/skills`、用户 DSH Skills 与用户 Agents Skills。会话输入框可搜索并插入技能，技能中心显示相同来源及作用域，不再出现“侧栏能看到、技能中心看不到”的路径分裂。

![DeepSeek Harness Desktop 5.0.0 Windows 会话 Skills 菜单](docs/screenshots/desktop-5.0.0/skills.png)

### bai 供应商：在模型入口中统一优先显示

聊天模型、模型设置以及协作页的主控与执行模型选择器共用排序规则：用户手动置顶优先，其次是 bai 供应商，再保留其余供应商的既有顺序。

![DeepSeek Harness Desktop 5.0.0 Windows bai 模型接入](docs/screenshots/desktop-5.0.0/bai-models.png)

详细边界见 [桌面架构与能力](docs/desktop.md)、[升级与回滚指南](docs/upgrade-and-rollback.md) 和 [5.0.0 发布说明](docs/launch/release-notes-5.0.0.md)。


## 为什么选择 DeepSeek Harness Desktop

### 开箱即用

下载安装 EXE 后即可启动完整 Harness 环境。

无需手动准备 Node.js、Git、pnpm 或 DSH Runtime，桌面端会统一管理所需组件与运行环境。

### 完整 AI 编程工作台

在一个桌面应用中完成：

- AI 对话与代码修改
- 项目文件浏览与编辑
- Git / SCM 操作
- Markdown、HTML、代码、Diff、PDF、Office 等文件预览
- 模型切换与推理强度调整
- Skills 与插件调用
- Agent 任务执行
- Token 与性能统计
- 多项目开发工作流

### Skills 与插件生态

支持多种扩展方式：

- DSH Skills
- Agents Skills
- 项目 Skills
- 社区 DSH Bundle
- 插件市场
- 桌面扩展

可以直接在 Harness 中搜索、安装和使用扩展能力，将自己的开发工具逐步组合成一套完整工作流。

### 任务看板与自动化

内置任务看板，可以管理：

**待规划 → 待办 → 进行中 → 已完成 / 已失败**

任务可以交给真实 DSH Agent Session 执行，并记录 Task Run 与 Evidence，方便查看结果和继续处理。

同时支持定时任务与后台调度，适合周期性的开发、维护和自动化工作。

### 远程开发

桌面版不仅可以操作本机项目，也支持远程开发场景：

- 手机远程控制
- SSH
- Web Terminal
- SFTP
- 端口转发
- 多主机集群执行
- QQ Bot 接入

可以从电脑、手机或聊天工具连接自己的 Harness 工作环境。

### 个性化桌面体验

除了开发能力，Desktop 还提供完整的桌面化体验：

- 多套主题皮肤
- 全页粒子主题
- 鲸鱼娘桌宠
- 独立窗口
- 窗口状态保存
- 桌面通知
- 托盘能力
- Stable / Beta 更新频道

---

## Harness AI 编程工作台

桌面版直接运行 DeepSeek Harness Web Surface，并由桌面宿主管理本地 DSH Runtime。

在同一个窗口中即可完成 AI 对话、代码修改、文件管理、Git 操作、任务执行、模型切换和插件扩展。

![DeepSeek Harness Desktop 3.3.0 主界面与 AI 编程工作区](docs/screenshots/3.3.0-workspace.webp)

## Skills 与插件

输入框可以直接搜索并插入已安装 Skills。

扩展坞支持：

- 社区 DSH Bundle
- 插件市场
- 项目 Skills
- DSH Skills
- Agents Skills

桌面版使用独立的 `desktop` profile，不会覆盖已有 DSH 配置。

插件安装、更新以及运行时生命周期均由桌面宿主统一管理。

## Codex 模型与推理强度

3.0.9 使用 DSH RC.1 内置的 `llm-pi-ai/openai-codex` 官方授权流程完成 ChatGPT OAuth，并在 Harness 中使用支持的 OpenAI Codex 模型；不再加载会与原生 Provider 冲突的旧 `dsh-codex-connect` 插件。设置页的「ChatGPT 登录」一次点击启动 OAuth，并由系统浏览器继续；授权 grant 只由官方凭据服务读写并保存在本机 DSH Home，前端只读取"是否已登录"，不会收到 access token 或 refresh token。它不会默认替换当前模型、接管全局搜索或启用远程图片工具。

模型切换时，桌面端会根据模型实际能力展示可用的推理强度档位，并自动处理对应配置。

## 任务看板与自动化

通过任务看板统一管理 Agent 工作。

| 多列任务看板 | 任务详情与定时执行 |
| --- | --- |
| ![任务看板](docs/screenshots/09-task-board.png) | ![任务定时执行](docs/screenshots/10-task-board-detail-cron.png) |

任务可以直接交给 DSH Agent Session 执行，并保存 Task Run 与 Evidence。

除了手动任务之外，还支持定时任务和后台调度，可以用于周期性开发、信息处理和维护工作。

## Git 图谱

通过分支选择器和 Git 图谱查看分支关系、Commit 历史、当前仓库状态和分支泳道，帮助快速理解项目变化和代码提交历史。

![Git 图谱](docs/screenshots/04-git-graph.png)

## 文件、预览与 SCM

项目会话右侧提供完整工作面板：

- **文件树**：浏览和搜索工作区文件
- **文件预览**：Markdown、HTML、代码、Diff、CSV、PDF、Office、图片和文本
- **编辑与保存**：源码 / 预览切换以及分屏操作
- **Git 变更**：查看真实 SCM 状态并执行 Stage / Unstage / Discard
- **可调布局**：记录不同项目的面板宽度和折叠状态

![右侧面板](docs/screenshots/19-right-panel.png)

## 手机远程控制

通过桌面端二维码即可连接当前 Harness 工作区。

手机端可以查看工作区、新建和查看会话、收发消息、切换模型、调整思考强度，并与桌面端保持同步。

默认可以在局域网环境使用，也可以根据需要启用公网隧道。

| 工作区列表 | 会话列表 |
| --- | --- |
| ![移动端工作区](docs/screenshots/20-mobile-workspaces.png) | ![移动端会话列表](docs/screenshots/21-mobile-sessions.png) |
| **移动端聊天** | **模型与思考强度** |
| ![移动端聊天](docs/screenshots/22-mobile-chat.png) | ![模型选择](docs/screenshots/23-mobile-model-sheet.png) |

## SSH 远程开发

侧边栏内置 SSH 面板，可以直接管理远程服务器，并与 Agent 共用连接配置。

支持：

- Web Terminal
- SFTP 上传 / 下载
- 本地端口转发
- 多主机集群执行
- 从 `~/.ssh/config` 导入主机
- 在 Agent 对话中直接调用已配置的远程主机

让 Harness 不仅能操作本机项目，也可以直接参与服务器和远程开发环境中的工作。

## QQ Bot 接入

桌面版集成腾讯 QQ Bot Connector。

可以通过扩展坞扫码完成连接，让 QQ 私聊和群聊与本机 Harness 联动。

连接信息由桌面宿主管理，无需手动修改复杂配置文件。

## 大模型用量看板与性能统计

输入区域下方可以实时查看：

- 滚动 1 秒生成速度与步骤内峰值
- LLM 请求耗时
- 上下文占用
- Cache 命中率
- Input Token
- Output Token

![3.2.0 历史参考：大模型用量看板与滚动 1 秒峰值](docs/screenshots/3.2.0-usage-dashboard.webp)

## 主题与皮肤

桌面版内置多套主题，并支持先预览、再应用。

当前包括 Harbor、Windows XP / Luna、Minecraft 方块世界、Blue Fantasy、鲸吟、初音未来、Trading Terminal、QQ 怀旧主题等风格。

![皮肤中心](docs/screenshots/03-settings-skin-center.png)

### 鲸鱼娘桌宠

内置鲸鱼娘桌宠。

桌宠会根据 Agent 的思考、工作、等待和完成状态自动切换不同动画，同时支持互动、命名、拖拽和隐藏。

| 陪伴工作 | 互动面板 |
| --- | --- |
| ![鲸鱼娘桌宠](docs/screenshots/11-pet-new-chat.png) | ![桌宠互动面板](docs/screenshots/12-pet-panel.png) |

### 全页粒子主题

粒子鲸鱼主题不仅可以显示在启动页面，也可以直接应用到 Harness 主界面，并根据输入、弹窗、后台状态和系统「减少动态效果」设置自动调整视觉效果。

---

## 下载与安装

### Windows

1. 打开 [GitHub Releases](https://github.com/ningbainb/deepseek-harness-desktop/releases/latest)。
2. 下载 `DeepSeek-Harness-Desktop-Setup-<版本号>-x64.exe`。
3. 运行安装程序完成安装。
4. 启动 **DeepSeek Harness Desktop**。

Windows 安装包已经包含 DSH、桌面插件、皮肤、pnpm、MinGit 与所需原生依赖，不需要额外安装 Node.js 或 Git。

### macOS 未签名预览（Apple Silicon）

只提供 arm64；5.1.0 因 Electron 44 要求 macOS 13 Ventura 及以上，此下限不代表所有系统版本已实测，也不改写 5.0.1 历史验收。下载 `.dmg` 或 `.zip` 后把应用放到 `/Applications`，用 `xattr` 去掉隔离属性；macOS 15 起没有「右键打开」。预览版没有自动更新，mac 端使用系统 Git。完整步骤见 [macOS 未签名预览版安装说明](docs/macos-preview.zh.md)。

### Linux x64 预览

6.0.0 提供适用于 x64 的 DEB 安装包，可通过系统软件包管理器安装。需要图形会话、系统 Git 和可用沙箱。预览版手动更新，已在 Ubuntu 22.04 原生 Runner 完成启动冒烟。安装步骤见 [Linux x64 Preview 安装说明](docs/linux-preview.zh.md)。

如果 GitHub 下载速度较慢，也可以加入页面顶部的用户二群获取同步提供的安装包。

## 更新

DeepSeek Harness Desktop 支持应用内版本检查，发现新版本后可以查看更新内容并选择升级。

提供两个更新频道：

- **Stable**：默认频道，适合绝大多数用户。
- **Beta**：用于体验较新的功能，需要用户主动切换。

升级过程中会尽可能保留已有 DSH_HOME、Desktop Profile、社区 Bundle、Skills、皮肤配置与桌宠状态。

更多信息：

- [升级与回滚](docs/upgrade-and-rollback.md)
- [兼容性政策](docs/compatibility-policy.md)
- [运行时支持政策](docs/runtime-support-policy.md)
- [完整发布说明](docs/launch/release-notes.md)

## 安全与隐私

DeepSeek Harness Desktop 默认尽可能将用户数据和运行环境保留在本机。

主要设计包括：

- DSH Runtime 默认监听本机回环地址
- 桌面主界面与扩展能力采用独立权限边界
- 外部链接通过系统浏览器打开
- OAuth、QQ Bot 等凭据保存在本机
- 遥测默认关闭
- 诊断信息只有在用户主动操作时才会导出
- 导出的诊断信息会对 Token、Secret、Cookie、路径、Prompt、Session 和 Tool Result 等内容进行脱敏

## 文档

- [桌面版技术说明](docs/desktop.md)
- [Windows 本地构建环境](docs/windows-e-build-environment.md)
- [兼容性政策](docs/compatibility-policy.md)
- [运行时支持政策](docs/runtime-support-policy.md)
- [升级与回滚](docs/upgrade-and-rollback.md)
- [发布与交接工作流](docs/launch/desktop-release-workflow.md)
- [更新日志](CHANGELOG.md)

## 开源与版权

本项目采用 **[BSD-3-Clause](LICENSE)** 许可证开源。

- 本项目代码及内置功能插件、主题皮肤与桌面端均遵循 BSD-3-Clause 开源协议。
- 迁入与引用的第三方代码及环境依赖均保留其原始开源许可证与作者署名。

## Star History

<a href="https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&theme=dark&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
 </picture>
</a>

## 友情链接

本项目积极参与并认可 [LINUX DO 社区](https://linux.do)。

---

<p align="center">
  <b>让 DeepSeek Harness 成为 Windows、macOS 与 Linux 上可以每天使用的 AI 编程桌面工作台。</b>
</p>

<p align="center">
  如果你喜欢这个项目，欢迎点一个 Star。
</p>
