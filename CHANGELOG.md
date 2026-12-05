# Changelog

## 6.2.3 - 2026-12-05

- **桌面和插件使用同一套配置目录规则** 桌面启动、运行时和恢复流程共用配置目录规则。独立运行的本地搜索和 Windows 控制插件也遵循这套默认规则。
- **强化启动自动修复验证** 自动修复使用同一套运行时支持规则。新增场景覆盖实际的启动、修复和重试链路。
- **记忆组件与源码保持同步** 补齐记忆组件在构建产物中的既有逻辑，并增加产物契约检查，避免安装包继续使用旧实现。
- 沿用官方 DSH 0.2.3-alpha.2，正式验收包含从 6.2.2 的应用内更新。

[发行说明 / Release notes](docs/launch/release-notes.md)

## 6.2.2 - 2026-12-05

- 市场皮肤切换中断后，恢复未完成的配置修改，保留后来保存的设置。
- 换肤重试和 Home 恢复可清理已退出进程遗留的文件锁，继续保护活跃操作。
- 桌面启动、运行时、配置恢复和诊断共用 Profile 名称校验，延续现有配置兼容性。
- 沿用官方 DSH 0.2.3-alpha.2，并把从 6.2.1 的 Windows 应用内更新加入正式验收。

[发行说明 / Release notes](docs/launch/release-notes-6.2.2.md) · [安装包 / Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.2) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47463320382)

## 6.2.1 - 2026-12-05

- 修复切换市场皮肤时清除皮肤中心背景和偏好的问题。
- 配置恢复记录异常时保留现有文件，并在启动时提示检查。
- 保留已经完成的更新结果，统一校验 Windows 安装包和更新元数据。
- 沿用 DSH 0.2.3-alpha.2，并将从 6.2.0 的 Windows 更新纳入正式发版验收。

[发行说明 / Release notes](docs/launch/release-notes-6.2.1.md) · [安装包 / Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.1) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47443331417)

## 6.2.0 - 2026-12-05

- 新版默认关闭对话 DLP 和敏感路径读取确认，继续保持额外会话日志上传关闭。发给所选模型的内容按正常请求流程处理，保留用户显式设置。
- 修复模型设置、手机端选择规则、ACP 回合取消及后台规则恢复。
- 把插件清单请求、预设预检、暂存清理、恢复快照及诊断导出接入一致的验证和恢复路径。
- 修复更新频道切换、镜像回退、组件下载短写及流式解压，并保留迁移和回滚中的更新数据。
- Validate SSH downloads before publication. Preserve QQ Bot and Office connector settings across failed or overlapping changes.
- 修复旧版市场皮肤迁移和显式切换对用户配置的影响。QQ Bot 与 Web 导入共享配置迁移恢复，控制中心和 Agent Team 回滚保留后续设置。

[完整更新与提交索引 / Full release notes](docs/launch/release-notes-6.2.0.md) · [安装包 / Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47390671345)

## 6.1.0 - 2026-12-04

- 修复内置更新的版本发现、更新代理与下载完成后的状态。
- 修复旧备份恢复、插件市场安装、模型目录、图片发送和会话导入。
- 隐私守护降低误拦截，在可安全脱敏时让任务继续。
- Stabilize search, checkpoints, encrypted sync, automation replay, scheduled work, and Office outputs.

[发行说明 / Release notes](docs/launch/release-notes-6.1.0.md) · [三端安装包 / Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.1.0) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47191861622)

## 6.0.0 - 2026-12-03

- Process PDFs and images locally, generate editable Word and Excel files, and preview or undo file organization from chat.
- Use an anonymous model council, pin private apps, and bring in supported Claude and Codex sessions.
- Schedule personal routines, watch folders and public pages, and export encrypted backups.
- Preserve local edits during data migration, preset import and plugin recovery.

See the [68-item bilingual feature catalog](docs/launch/release-notes-6.0.0.md) and the [three-platform release workflow](docs/launch/desktop-release-workflow.md).

## 5.6.0 - 2026-11-29

- 三端同版发布（Windows x64 正式版，macOS arm64 / Linux x64 Preview），随包适配官方 DSH `0.2.3-alpha.2` 与 Cordis `4.2.0-alpha.1`；汇集多款本机 AI 助手与右栏 `/acp` 并排协作、`nbfast` 批量省额度代码读写与实时省额显示、全局 `Ctrl+K` 历史与知识库检索、办公文档与 PDF 直读、Word/Mermaid 离线渲染导出、每轮文件修改检查点对比与可撤销恢复点、飞书/钉钉/企业微信通知、按需电脑操控，以及内置 `https://download.1521003.xyz/releases/` 国内加速更新默认线路（可自动回退 GitHub）。
- Cross-platform `desktop-v5.6.0` release on official DSH `0.2.3-alpha.2` and Cordis `4.2.0-alpha.1`, adding multi-agent local ACP workbench support, `nbfast` token-saving project inspection with live bottom-bar savings, global `Ctrl+K` search, direct Office/PDF ingestion, offline Mermaid rendering & export, turn-level workspace file-edit checkpoints with undo, Feishu/DingTalk/WeCom notifications, on-demand desktop control, and preconfigured `https://download.1521003.xyz/releases/` regional update mirror with automatic GitHub fallback.
- [正式版 / Stable release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.6.0) · [国内加速下载 / Mirror](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-Setup-5.6.0-x64.exe) · [三端验收 / Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46191307969)

## 5.2.0 - Development candidate

- 适配官方公开 NPM Runtime/SDK `0.2.1-rc.4` 候选内核，保留全部既有功能与用户配置；Windows 本地测试包已验收，尚未正式发布。
- 接入已校验原字节的 Prompt Pilot 1.2.3、全身桌宠 0.2.0、操控浏览器 0.4.14；自有适配与原包分离，保留原桌宠和浏览器能力。
- 集中处理跨皮肤的桌面共用侧栏底部布局，保留折叠、设置与全部底部入口。
- 修复完整 profile 合并时的配对服务挂载，及中断迁移恢复晚于配置读取导致后续重载丢失模型的问题；机械盘冷启动使用有界 10 分钟等待，避免正常加载被过早重试。
- 修复桌宠遮挡输入与位置保存镜像竞态，自动避让保留用户原始位置偏好。Windows 新整轮成品 45/45、全部皮肤布局 160/160、旧 5.1.0→新 5.2.0 隔离 EXE 升级 17/17 通过；macOS/Linux 和当前账号真实 Setup 覆盖安装未认证。

- Target official public NPM Runtime/SDK `0.2.1-rc.4`, preserving existing capabilities and preferences. The local Windows test package is validated; formal publication is incomplete.
- Integrate original hash-verified Prompt Pilot 1.2.3, full-body companion 0.2.0 and visible browser 0.4.14 through separate Desktop-owned adaptation, retaining existing companions and browser providers.
- Address the shared sidebar footer layout across skins while retaining collapse behavior, settings and footer controls.
- Restore pairing-service mounting through full profile composition and recover interrupted migration before reading configuration so later reloads retain models. A bounded ten-minute cold-start budget avoids restarting normal disk loading prematurely.
- Fix companion/composer overlap and asynchronous position-save races while preserving the user's intended position. A fresh Windows packaged round passed 45/45, the skin geometry matrix passed 160/160, and isolated actual 5.1.0-to-5.2.0 EXE upgrade checks passed 17/17. macOS/Linux and current-account real Setup overlay installation are not certified.

## 5.1.0 - 2026-10-25

- 三端同版发布，官方 NPM Runtime/SDK `0.2.1-rc.2`、Electron `44.0.0`；macOS arm64 要求 macOS 13 Ventura 及以上，未签名、未公证，macOS/Linux 仍为 Preview。Linux 本版仅 Ubuntu 22.04 原生 Runner 验证，Ubuntu 24 历史证据不冒充新版。
- 消费确认与有界流式背压保留顺序和完整内容；异步前端资源读取保留逐请求授权及缓存语义，HMR 图刷新后及时重扫剩余变更，不宣传普遍加速百分比。
- 安装目录候选逐项校验，注册表失败逐项恢复，保留备份与外来替换保护；修复真实 NSIS 严格编译的 include 顺序。
- 技能市场首次启用说明执行风险，取消不改配置；反馈、翻译、自动更新及项目布局扫描默认关闭，受管来源采用可恢复替换事务。确认不是沙箱，保留本地技能入口。
- 无框设置去除装饰竖线、隔板和章节框，保留全部 15 导航、搜索、控件、高级详情、风险提示和焦点；独立设置不挂载宠物，主宠物、聊天、配置和既有工作台功能保全。
- 正式标签工作流 40199647851 在 `eb1223ddfee78eccadd76d8022501cd1806d9d3d` 三端与 publish 全成功：Windows core 28/28、packaged-full 44/44 无豁免，Windows Desktop 1943/1943 零跳过，macOS/Linux 各 1906 通过、37 项既有平台跳过、零失败（各 1943），scripts 三端均 213/213；真实 Setup 新装、4.3.0/5.0.0/5.0.1 分别升级、同版覆盖、重启、卸载与旧 provider/会话数据保全通过。五个公开安装文件实际字节、SHA-256、GitHub digest 与合并清单独立核验，Windows updater SHA-512 与 manifest 同步验证；旧失败单列保留。
- 三端均未签名；同号 5.1.0 本地内测须手动下载正式包覆盖。三端公开 Setup/ZIP/DEB 载荷已核实正式 telemetry 配置，保留匿名统计与 opt-out；未提交生产事件或验收入库。最终 QA 截图仅代表 Windows 隔离界面，不代表物理跨平台、真人付费或断电回滚验收。

- Published one version across three platforms with official NPM Runtime/SDK `0.2.1-rc.2` and Electron `44.0.0`. macOS arm64 requires macOS 13 Ventura or later, unsigned/unnotarized; macOS/Linux remain Preview. Linux 5.1.0 native verification is Ubuntu 22.04 only, not historical Ubuntu 24 evidence.
- Consumer acknowledgements and bounded streaming backpressure retain order and complete content. Async frontend reads preserve per-request authorization/caching, and HMR promptly rescans after graph refresh, without claiming general percentage speedups.
- Installation candidates are validated individually, with per-entry registry recovery, backups and foreign-replacement protection; installer include ordering supports actual strict NSIS compilation.
- First-use market activation explains execution risks and cancellation preserves configuration. Feedback, translation, automatic updates and project-layout scanning default off; managed source replacements use recoverable transactions. Consent is not a sandbox, and local skill entries remain.
- Frameless settings remove decorative rules, dividers and section frames while retaining all 15 destinations, search, controls, advanced details, risk notices and focus. Dedicated settings exclude the pet; the main pet, chat, configuration and existing workbench remain.
- Formal tag workflow 40199647851 passed all three platforms and publication at `eb1223ddfee78eccadd76d8022501cd1806d9d3d`: Windows core 28/28 and packaged-full 44/44 without waivers, Windows Desktop 1943/1943 with zero skips; macOS/Linux each 1906 passed, 37 existing platform skips and zero failures out of 1943; scripts 213/213 on each platform. Real Setup covered fresh installation, separate 4.3.0/5.0.0/5.0.1 upgrades, overlay, restart, uninstall and old provider/session preservation. All five public installation files matched independently downloaded bytes, SHA-256, GitHub digests and the combined receipt; Windows updater SHA-512 and manifest were also verified. Earlier failures remain separate.
- All platforms are unsigned; same-version 5.1.0 local beta users must manually download and overlay the formal package. Actual public Setup/ZIP/DEB payloads contain verified formal telemetry configuration, retaining anonymous opt-out metrics; no production event was submitted or stored as an acceptance check. Final QA screenshots represent isolated Windows UI only, not physical cross-platform, real paid-flow or power-loss rollback acceptance.

## 5.0.1 - 2026-10-06

- 三端同版发布，官方 Runtime 保持 `0.2.0-rc.2`；新用户默认官方皮肤，保留升级用户的皮肤与明确保存的偏好。
- 流式文本和 Markdown 更新避开重复兼容扫描，保留完整输出；侧栏工具支持折叠、键盘展开与重启保持，保留底部拓展坞和今日消费入口。
- 拓展坞去除玻璃效果，修复浅色导航文字对比度及暗色暖导航旧配色；保留 15 个入口、搜索及键盘焦点，改善上下文提示闪动。
- 补齐托盘最小化、恢复、明确退出及不可用回退；Windows 覆盖升级识别原安装目录，保留事务备份、回滚及用户数据。
- 正式原生门禁全部通过：Windows 源码 27/27、完整打包回归 43/43，真实 Setup 新装、4.3.0/5.0.0 覆盖、同版重装及重启数据保全；三端打包校验及启动冒烟通过。
- Windows 未签名；macOS 未签名、未公证，macOS/Linux 仍为 Preview。保留匿名埋点与第三方 API，未验证所有物理设备或生产埋点入库。

- One release across three platforms with official Runtime `0.2.0-rc.2`. New users start with the official appearance; upgrades preserve skins and explicit preferences.
- Streaming text and Markdown avoid repeated compatibility scans without truncation. Sidebar tools collapse, support keyboard expansion and persist across restart, keeping footer Dock and Today spending shortcuts.
- Opaque Dock panels fix light navigation contrast and stale palettes after dark warm navigation, preserving 15 destinations, search and keyboard focus while reducing context-tooltip flicker.
- Tray minimization, restoration, explicit quit and fallback are covered. Windows overlays recognize the existing directory with transactional backups, rollback and data preservation.
- Formal native gates passed: Windows source 27/27, complete packaged regression 43/43, real Setup fresh/4.3.0/5.0.0 upgrades, reinstall and data-preserving relaunch; all three platforms passed package verification and smoke.
- Windows is unsigned; macOS is unsigned and unnotarized, and macOS/Linux remain Preview. Anonymous metrics and independent APIs remain; physical-device breadth and production ingestion are not verified.

## 5.0.0 - 2026-10-04

- 三端同版发布：Windows x64、macOS arm64 Preview 与 Linux x64 Preview 安装包来自同一 `desktop-v5.0.0` 标签；Windows 未签名，macOS 未签名、未公证。
- 官方 NPM Runtime 固定 `0.2.0-rc.2`，聚合 Web UI 使用 `0.4.4`；插件通过官方 SDK、profile 与 `cordis.patch.yml` 适配，保留扩展坞、模型协作、Skills 和已有桌面功能。
- 修复大历史首帧传输和 A→B→A 历史重开；分片完整重组，不截断消息或工具输出。无法识别的旧会话可手动制作、审核上下文摘要，不自动上传历史或调用付费模型。
- 插件环境修复保全升级后新增的模型 provider；恢复插件详情配置、使用统计、默认链接和快捷键设置等入口，改善响应式侧栏中的设置导航。
- bai 未授权时提供浏览器登录，授权后读取并刷新真实模型目录，优先选择可用的 `deepseek-flash`；密钥失效提供重新登录，不自动充值或重发消息。
- 修复皮肤样式释放和窄视口入口；应用及安装包沿用 4.4.0 图标。改进安装事务回滚、覆盖升级与启动诊断，保留用户数据。
- 官方构建带匿名、可退出的数据埋点，不采集会话、提示词、代码、路径或 API 密钥；开发和隔离测试不发送生产事件。
- 原生 CI 验证：Desktop 1585/1585、根脚本 212/212、Windows 源码 24/24、打包回归 40/40；Windows disposable runner 验证新装、4.3.0 覆盖和重复覆盖及重启数据保全。macOS/Linux 原生打包与启动冒烟通过；此前超时和可见控制台失败保留在发布记录，不推断未证实的根因。

- One release across Windows x64, macOS arm64 Preview and Linux x64 Preview, built from the same `desktop-v5.0.0` tag. Windows is unsigned; macOS is unsigned and unnotarized.
- Pins official NPM Runtime to `0.2.0-rc.2` and aggregate Web UI to `0.4.4`. Adapters use official SDKs, profiles and `cordis.patch.yml`, preserving Dock, model collaboration, Skills and existing Desktop features.
- Fixes large-history transport and A-to-B-to-A history reopening with complete fragment reassembly, without truncating messages or tool output. Unrecognized legacy sessions support manually reviewed context summaries, never automatic history uploads or paid model calls.
- Plugin repair preserves model providers added after upgrading. Restores plugin-detail configuration, usage statistics, default-link and shortcut settings routes, including responsive sidebar navigation.
- bai offers browser sign-in when unauthorized, discovers and refreshes the real model catalog and prefers available `deepseek-flash`. Invalid keys offer reauthentication, never automatic payment or message resending.
- Fixes stylesheet ownership and narrow-view navigation; application and installer retain 4.4.0 branding. Improves installer rollback, in-place upgrades and startup diagnostics while retaining user data.
- Official builds include anonymous opt-out metrics that exclude conversations, prompts, code, paths and API keys. Development and isolated tests do not send production events.
- Native CI passed Desktop 1585/1585, root scripts 212/212, Windows source 24/24 and packaged regression 40/40. Disposable Windows runners verified fresh installation, 4.3.0 upgrade, repeated upgrade and restart data retention; native macOS/Linux packaging and smoke passed. Earlier timeout and visible-console failures remain documented without unproven root-cause claims.

## 4.3.0 - 2026-09-22

- 手动终端增加 Windows PowerShell、PowerShell 7、WSL 和 CMD 选择；Agent 的 WSL 工具采用独立权限，默认逐条确认，始终允许需要用户确认，关闭后拒绝执行，不改变官方 PowerShell 沙箱。
- Agent Team、Browser Use、Computer Use 启停增加插件环境预检、重启进度与失败恢复提示；修正损坏插件环境时的交互和扩展管理入口。
- 修复打包版冷启动时性价比模式模型目录恰逢运行时或设置切换就提示“目录已变化”的问题；过期读取会有界自动重试，持续失败仍可手动重试。
- 主窗口位置与尺寸状态改为原子写入，避免事件驱动保存与启动读取并发时看到截断的 JSON。
- 自动更新检查加入离线延期与分类退避，手动检查继续可用；更新诊断按失败类型汇总，不采集用户路径、凭据或网络地址。
- 4.x 覆盖安装优先复用经过标记验证的现有安装目录，减少自定义目录用户升级后安装到其他位置的风险。
- 技能选择器按最近使用分组，插件设置从拓展坞直接进入，bai 模型组在选择器中显示推荐标识；保留 4.2.1 的登录、插件、历史会话和数据迁移保护。
- 内核继续固定 DSH `0.1.6-alpha.2`；上游 `0.1.7-alpha.1` 的 Session V4、Profile 设置及预设迁移未纳入本次版本。

## 4.2.1 - 2026-09-20

- 修复 ChatGPT 浏览器授权页显示成功、桌面端却未提交凭据的问题：浏览器模式一键启动，桌面端继续等待令牌交换、账户识别与本机凭据落盘，并提供设备码登录兜底和安全化失败分类。
- ChatGPT 授权等待改为低频、无重叠轮询；终态、取消和组件卸载都会停止后台读取，固定词表埋点不记录账号、令牌、URL、模型 ID 或原始错误。
- 更新下载窗口允许关闭，下载任务继续在后台存活；重新打开更新界面可继续查看进度和安装。
- 统一主界面插件、Skills 与模型管理入口，规整拓展坞相关页面和 bai 登录主路径；全平台应用、任务栏、托盘、安装器、官网与文档使用同一新版图标。
- 保留 4.2.0 的 DSH `0.1.6-alpha.2` 精确依赖、历史会话与升级数据保护；Windows 本地 Electron 回归和三端 GitHub Actions 构建继续作为发布门禁。

## 4.2.0 - 2026-09-19

- 精确锁定 DSH `0.1.6-alpha.2`；从 dsh-web `alpha` 固定提交构建并校验 0.3.23 上游 Web 组件，不把公开同版本号但内容不同的 NPM 聚合包误认为相同来源。
- 适配新版 Session/Workspace 导航、会话历史、模式切换与跨窗口设置；桌面私有管道仅映射受限的 `/remote/{api,sidebar,git,pet}` 路径，网络端点不继承该映射。
- 上游 Task Board、Git Graph、Pet 客户端与桌面既有 Host 合约不一致时，保留完整桌面实现和原插件行 ID，避免 404、自动隔离告警、重复宠物轮询及用户禁用状态反转。后续有数据迁移和功能对齐证据后再切换这三项。
- 新增 4.1.x 升级事务：修改桌面 Profile 前对相关清单、补丁、设置和皮肤状态做版本化备份与指纹校验，Runtime 健康后提交；失败恢复，不改写原始会话或项目文件。
- 保留 Browser/Computer Use、AionUI、Live Stats、Value Mode、Memory、Personal Prompt、Chat Recovery、会话导入、原生 Sidebar 和桌面权限边界；每项仍需通过完整回归及打包验收。

## 4.0.0 - 2026-09-15

- 融合公开的官方 DSH 0.1.5-rc.2 Runtime、Web UI、拆分 SDK 与官方仓库可见的 Desktop 能力边界；社区应用继续使用独立身份、数据目录、协议和更新源，并明确不是 DeepSeek 官方客户端。

- 修复本地 `.tgz` 插件首次安装后误删持久来源、导致重复安装及后续 Registry 安装报 `ENOENT`；内容寻址缓存现在可重复校验和复用。
- 插件版本声明不匹配时默认劝退，但允许用户明确选择“风险安装”；安装仍必须通过隔离 staging、Bundle、完整性、受保护依赖图及 Runtime 启动检查，失败自动回滚。
- 梁神模式首个工具调用保留沙箱策略上下文；完全权限 Runtime 会按工具 Schema 自动移除同级或更低级别的无效提权字段，避免向会话暴露可恢复的权限参数错误。
- 恢复 3.5 Desktop Profile 中的第三方插件清单：精确 NPM 版本自动通过 staging 事务恢复并保留启用状态，Git 来源固定旧锁文件 commit 后等待用户确认；旧 `.dsh` 始终只读。
- 修复桌宠设置把官方 `SettingsScope.mutate(): Promise<void>` 当成结果对象而卡在保存中；保存成功后回读，失败保留草稿，并在所有终态退出保存状态。
- 将 `liveTokenUsage` 投影状态升级到 v5；异常历史 replace 范围降级估算而不再阻断会话加载，原始 JSONL 保持不变。
- 社区市场区分 Registry 与实验性 Git 来源；Git 插件先 staging 预检再激活，并展示网络、依赖、旧 SDK、Bundle、构建脚本和运行图等失败分类。
- 保留 Desktop 侧 Windows 隐藏控制台适配，并将打包应用的沙箱命令回归纳入正式版验收。
- 会话侧栏新增“模型协作”入口；Agent Team 与性价比模式合并到同一拓展坞页面，bai 供应商在协作模型选择器中统一置顶。
- 技能中心与会话技能菜单统一读取当前 DSH Home，并适配 DSH 4 富文本输入框；底部面板展开不再隐式启动终端。
- 新增匿名会话技能漏斗指标，修复会话导入指标被白名单丢弃；聚合与失败诊断继续排除会话内容、技能名称、路径和凭据。
- 发布说明门禁现在按 Desktop 清单精确校验版本，避免 4.0 正式版继续误用 3.5 文案。

## 4.0.0-rc.2

- Added an explicit, fully local Desktop LAN gateway for phone access while keeping the official Runtime on the authenticated operating-system pipe. It binds one active private IPv4 address instead of `0.0.0.0`, exposes only the standalone mobile page, pair accept/heartbeat, and paired `/m/api`, and closes on disable or shutdown.
- Added native first-enable confirmation, persistent address selection, renderer-safe Contract/SDK status, direct `/m` QR pairing, exact-interface packaged acceptance, and denial checks for full API, local-admin, and foreign-Origin requests.
- Added privacy-bounded 4.0 telemetry for Runtime transport readiness, Agent Team enable/disable, and local LAN enable/disable/reconfiguration. Feature successes remain sampling-weighted Analytics Engine counters, failures retain one bounded diagnostic without addresses, project/session data, or raw errors, and the protected release dashboard now shows version-filtered 4.0 health and success rates.

## 3.5.0 - 2026-09-12

中文：

- 建立由 Desktop 安装目录生成并冻结的 Runtime Baseline，以及统一 Package Ownership Registry；Profile 污染不再改变 Host 版本事实。
- 插件安装、更新、卸载、批量安装与 Preset 导入统一经过兼容性准入、同卷 staging、离线依赖解析、受保护依赖图验证、原子激活、Runtime 健康检查和提交或回滚。
- 对 manifest、pnpm lockfile、顶层链接、物理 `.pnpm` 节点与传递依赖进行一致性检查；直接冲突、隐藏冲突、同版本不同来源和伪造包身份均在 Live Profile 变化前被拒绝。
- 增加持久事务状态机、单 writer 锁和启动恢复，覆盖归档后中断、激活后中断、过期事务与健康确认后的收尾恢复。
- 旧 Profile 启动时执行本地完整性审计，可证明安全的受管依赖漂移会静默修复；无法确认时进入简洁的插件环境修复界面，个人数据保持不变。
- 用户插件归档的 `node_modules` 完整性检查失败时，启动会保留用户数据并回退到同一 Home 的可用内置插件，不再同时阻断普通模式与安全模式；诊断会记录具体阶段和恢复结果。
- Extension Dock 插件管理收敛为“已安装”“发现”“设置”，健康状态保持安静；兼容、权限、来源和完整性细节按需展开，故障只影响对应插件。
- 匿名数据看板明确展示 UTC 当日 DAU、滚动 7 日 WAU、滚动 30 日 MAU、非重叠前期对比、粘性、覆盖范围和双趋势；高频聚合层不再携带每日、每月或稳定实例标识。
- 正式验证 pnpm isolated linker、本地 tarball fixture、30 项隔离矩阵、官方 Runtime 集成、完整 Desktop 回归、Windows 打包与 3.4.0 覆盖升级。

English:

- Build and freeze the Host Runtime baseline from the Desktop installation and centralize protected package ownership so Profile pollution cannot redefine Host versions.
- Route install, update, remove, batch, and Preset mutations through compatibility admission, same-volume staging, offline resolution, protected-graph validation, atomic activation, Runtime health, and commit or rollback.
- Validate manifests, the pnpm lock graph, top-level links, physical `.pnpm` nodes, and transitive dependencies before the Live Profile changes.
- Add a persistent transaction state machine, one writer lock, and startup recovery for crashes around archive, activation, stale work, and post-health cleanup.
- Audit legacy Profiles locally and repair provably safe managed drift without deleting personal data; unresolved cases use a focused plugin-environment repair surface.
- Preserve user data and fall back to usable built-ins in the same Home when a user-plugin archive fails its `node_modules` integrity check, instead of blocking both normal and safe startup; diagnostics retain the bounded stage and recovery result.
- Reduce Extension Dock plugin management to Installed, Discover, and Settings; healthy state stays quiet and advanced compatibility or integrity evidence remains on demand.
- Clarify current UTC-day DAU, rolling 7-day WAU, rolling 30-day MAU, non-overlapping comparisons, stickiness, coverage, and both trends; high-frequency aggregates no longer carry daily, monthly, or stable actor hashes.
- Verify isolated pnpm fixtures, the 30-case isolation matrix, official Runtime integration, full Desktop regressions, Windows packaging, and the 3.4.0 overlay upgrade.

## 3.4.0 - 2026-09-09

中文：

- 宠物状态与目录读取增加在途去重、八秒超时和取消保护，网络卡住时不会持续积压；交互后的刷新只补发一次最新读取，隐藏、禁用及卸载后不再回写迟到结果。多宠物设置的延迟加载与重试也会在卸载时清理，保留宠物切换及会话气泡跳转。
- 修复主窗口和拓展坞同时开启时，长连接占满本机 HTTP 连接池导致设置保存、读取等请求持续排队的问题；仅调整本机 Runtime 的连接限制，外网连接与代理规则保持不变。
- 粒子背景跟随原生输入区、草稿高度和滚动避让，不覆盖附件或未聚焦的草稿；保留旧附件栏保护和主题开关。原生预览工具栏为终端/浏览器工作台控件预留空间，避免右上角按钮重叠。

- 记忆管理与引用反馈集中在拓展坞设置，主聊天页不再显示记忆入口。个人偏好使用直白的回复偏好文案，保留单一保存区，将预览、优先级与记忆高级字段改为按需展开。
- 拓展坞在 Windows 使用独立任务栏窗口，最小化时隐藏设置子视图，恢复后重新布局；关闭状态检查增加超时与显式确认，保留草稿保护。中转卡片独立折叠，功能搜索结果不再与完整导航重复展示。
- 对话优先使用 DSH 原生完整轮次导航，原生导航可用时停用桌面重复入口；缺少原生导航的旧会话保留紧凑横排兼容导航，并随输入框边界定位。
- 普通文档和图片优先在原生 Sidebar 预览；保留明确的编辑/兼容预览入口，以及已有未保存编辑缓冲区。切换原生预览和桌面编辑时保留标签，只切换可见面板，避免重复展开挤压控件。
- 普通文件优先使用 DSH 原生上传、状态和重试，去掉重复附件选择器；保留旧附件引用恢复和缺失检查、大图压缩及混合附件顺序。修复晚恢复的旧引用未检查、删除失效引用后仍阻止发送，以及附件提交异常时资源未释放的问题。
- 修复 Electron 内核中间进程未继承控制台预加载而反复弹出空白终端的问题：桌面适配层仅为官方 Windows Job runner 传递预加载，保留输出、IPC 与进程树回收，并增加真实闪窗事件及未适配路径的对照测试。
- 内置终端先展示可关闭的界面，再并行准备 PTY 与已验证 PATH；关闭等待中的面板不再产生迟到的 Shell。模型切换不再等待最近使用记录保存，连续选择的记录写入按作用域串行合并且最多保留八项。
- 修复快速调整皮肤等插件设置时旧响应覆盖新选择的回跳：兼容设置层只发布最新写入结果，同时保留版本校验，最后一次写入失败时重新读取真实保存值。
- 全面适配 DSH 1.1.5 对应的官方 NPM SDK `0.1.5-rc.1`：所有直接官方依赖精确锁定到同一版本，并迁移到拆分后的 Settings、Client Store、Session/Workspace Controller、Session Projection、Renderer 与 Typert 接口。
- 新增 Desktop Runtime 启动器，使用官方 `dsh-app-boot`、`dsh-cmdline`、`dsh-http-proxy` 和 `dsh-launch-environment` 公共 API 组合 Profile；保留官方 CLI 作为安装锚点，避免开发工作区同名包或提升依赖改变实际运行图。
- 升级会话导入、手动压缩、任务面板、移动端远程界面、模型偏好、记忆、皮肤中心、桌宠和附件草稿到 Session v3 与新 Controller 契约；保留既有入口、状态与多桌宠能力。
- 修复 Windows 原生子进程可能闪现控制台窗口的问题，为 DSH 1.1.5 的本地子进程实现补齐 `windowsHide`，同时覆盖原生 Job、回退进程树与 `taskkill` 路径。
- 加固本机 Runtime 的启动令牌与 Cookie 传递、官方 CLI 路径校验、Profile 隔离及打包运行时身份检查；退役的单体客户端 Runtime 与 Host API Proxy 不再进入依赖图。
- 插件 peer 范围同时声明已验证的旧 RC 与 DSH 1.1.5，不再让独立安装产生错误兼容警告；候选准备器会扫描所有 manifest、拒绝退役包和非精确候选版本，并限制并发。
- 修复升级后个别历史对话被会话列表静默略过的问题：仅在确认旧文件是有效明文 JSONL 却误带 Zstandard 后缀时，先保留原始字节备份，再转换为官方多帧格式并重试；无法确认的损坏文件仍原样保留并隔离。
- 修复旧版 `permission/preset` 记录携带 `origin: "default"` 时无法打开历史对话的问题：仅移除这一项已确认的遗留字段，候选文件必须通过官方完整迁移校验后才原子替换，复读失败自动恢复原文件；其他未知字段和值保持严格拒绝。
- 收敛模型目录刷新：打开选择器和父组件重新渲染不再重复发起加载，窗口聚焦、恢复可见和联网事件使用 30 秒节流，同会话的明确广播更新仍立即生效。
- 优化拓展坞等待状态：目录与版本检查不再锁住全部按钮，社区目录使用 5 分钟缓存和并发去重，手动刷新仍强制校验；NPM 检查缩短超时并提高有界并发，更新、市场和 Registry 三项诊断改为并行探测，设置加载成功后立即移除等待提示。
- 优化 Windows 安装耗时：安装包改用 normal 压缩，成功提交后在隐藏后台清理旧版本备份，并裁剪 Runtime 不读取的 README、CHANGELOG 等通用包文档，减少升级时的小文件写入与删除；失败或中断时仍保留事务回滚边界。
- 余额查询增加 8 秒超时，网络停滞时结束等待并允许重试；保留已有缓存余额，不伪造新余额。新增可执行 NSIS 安装事务回归，覆盖中文路径、提交失败与安装中断后的程序及注册表恢复。
- 修复 Windows 覆盖升级运行旧版卸载器后丢失事务脚本、导致 PowerShell 错误码 `-196608` 的问题：事务脚本改在独立支持目录中按阶段重建；提交失败时先执行并确认回滚，再准确提示“已恢复”或“恢复失败并保留备份”。
- 内置 QQ Bot 升级到 `@tencent-connect/dsh-qqbot@0.5.0`，同时打包 DSH 1.1.5 的用户审批服务；保留加密凭据、Profile 隔离和绑定或解绑失败时的事务回滚。
- 3.4.0 Star 提示按本机用户和版本只显示一次，同时保留 3.3.0 的已显示记录；预览不会改写状态。

English:

- Bound pet state and registry reads with in-flight deduplication, an eight-second timeout, and cancellation. Interaction refreshes queue one latest read; hidden, disabled and unloaded pets reject late results. Clean up multi-pet settings startup/retry work on disposal while preserving pet selection and session-bubble navigation.
- Prevent long-lived streams from exhausting the local HTTP connection pool when the main window and Dock are open together, stalling settings reads and saves. Adjust the connection cap only for the loopback Runtime; external connections and proxy routing retain their existing rules.
- Keep particles outside the native composer through draft resizing and scrolling, including attachments and unfocused drafts, while preserving legacy attachment protection and theme settings. Reserve native preview toolbar space for terminal/browser workbench controls to prevent corner overlap.

- Keep memory management and activity in Dock settings, without a main conversation header entry. Simplify response-preference copy and use one save bar with on-demand previews, priority options, and advanced memory fields.
- Use an independent taskbar window for the Windows Dock, hide the settings child view while minimized, and restore its layout. Bound close inspections while preserving explicit draft confirmation. Collapse relay content independently and replace navigation with search results while searching.
- Prefer DSH's native whole-history turn navigation and unmount duplicate Desktop controls while it is available. Retain compact composer-aware fallback navigation for older conversations without a native rail.
- Prefer native Sidebar readers for common documents and images, retaining an explicit compatibility editor and existing unsaved buffers. Switch visible preview owners without closing their tabs to avoid overlapping expanded controls.
- Prefer native DSH generic-file upload, status and retry without a duplicate picker. Preserve legacy reference recovery and missing-file checks, large-image compression and mixed-file order. Fix unchecked late-restored references, stale send guards after reference removal, and resource leaks after rejected attachment admission.
- Prevents repeated blank consoles by propagating the Desktop console preload only to the official Windows Job runner, preserving output, IPC, and process-tree cleanup. Real window-show observation includes an unadapted positive control.
- Shows a closable terminal panel before optional PATH verification, prepares PTY and PATH concurrently, and prevents late shells after cancellation. Model selection no longer waits for recent-history storage; per-scope writes are serialized and coalesced into at most eight entries.
- Prevents older settings responses from reverting newer slider choices. The compatibility bridge publishes only the latest queued write while retaining revision checks and reloading the saved value if the final write fails.
- Fully adapts Desktop to the official DSH 1.1.5 NPM SDK release `0.1.5-rc.1`. Every direct official dependency is pinned to one exact version, and integrations now use the split Settings, Client Store, Session/Workspace Controller, Session Projection, Renderer, and Typert APIs.
- Adds a Desktop Runtime launcher composed from the public `dsh-app-boot`, `dsh-cmdline`, `dsh-http-proxy`, and `dsh-launch-environment` APIs. The official CLI remains the installation anchor so workspace packages and hoisting cannot silently change the packaged runtime graph.
- Migrates transcript import, manual compaction, Task Board, mobile remote UI, model preferences, memory, Skin Center, Pet, and attachment drafts to Session v3 and the new controller contracts while preserving existing entry points, state, and multi-pet behavior.
- Fixes native Windows subprocesses that could flash a console window by adding `windowsHide` to the DSH 1.1.5 local subprocess implementation, with coverage for native Job, fallback process-tree, and `taskkill` paths.
- Hardens local Runtime startup-token and cookie handling, official CLI path validation, Profile isolation, and packaged runtime identity checks. Retired client-runtime and host API proxy monoliths are excluded from the dependency graph.
- Plugin peer ranges now cover both the previously verified RC and DSH 1.1.5, avoiding false compatibility warnings for standalone installs. Candidate preparation scans every manifest, rejects retired packages and inexact candidate versions, and bounds concurrency.
- Fixes historical conversations being silently omitted after an upgrade. A valid plaintext JSONL artifact carrying a Zstandard suffix is backed up byte-for-byte, converted to the official multi-frame format, and retried; unconfirmed corrupt artifacts remain unchanged and isolated.
- Restores released-v0 conversations whose `permission/preset` row carries the confirmed legacy `origin: "default"` member. Only that member is removed, the candidate must pass the complete official migration catalog before atomic replacement, and a failed Runtime retry restores the original; every other unknown field or value remains fail-closed.
- Coalesces model-directory refreshes. Opening the selector and parent rerenders no longer reload it, focus/visibility/online recovery events are throttled for 30 seconds, and an explicit same-session broadcast still refreshes immediately.
- Removes read-only Dock work from the page-wide mutation lock. The community catalog has a five-minute cache and in-flight deduplication while manual refresh still revalidates; NPM checks use a shorter timeout and higher bounded concurrency, update/market/registry diagnostics run in parallel, and successful settings loads clear their waiting state.
- Reduces Windows installation latency with normal compression, deferred hidden cleanup of the committed old-version backup, and pruning of general package documentation that the Runtime never reads. This reduces small-file writes and removals while retaining rollback safety for failures and interruptions.
- Bounds balance requests to eight seconds so stalled networks settle and allow retry while preserving cached values. Executable NSIS regression now covers Unicode paths and restoration of application files and registry state after commit failures and interrupted installation sections.
- Fixes PowerShell error `-196608` during Windows overlay upgrades when the old uninstaller removes the transaction helper. The installer now re-stages that helper in a separate support directory for every phase and reports restoration only after rollback has actually succeeded, retaining the backup when recovery fails.
- Updates the built-in QQ Bot to `@tencent-connect/dsh-qqbot@0.5.0` and packages the DSH 1.1.5 user-approval service while preserving encrypted credentials, Profile isolation, and transactional rollback for failed bind or unbind operations.
- The 3.4.0 Star prompt is claimed once per local user and version while preserving the 3.3.0 claim; preview mode never mutates persisted state.

## 3.3.0 - 2026-09-09

中文：

- **Star 提示**：升级到 3.3.0 后，每个本机用户显示一次社区支持提示；关闭后，同一版本重启不再弹出。
- **拓展坞与设置**：按功能组织侧栏，集中管理模型接入、性价比模式、个性化 Prompt、记忆、粒子主题和图像理解。设置窗口统一主题并居中打开，调整尺寸与间距，性价比模式提供中文说明。拖动窗口合并位置更新，减少连续拖动时的卡顿。
- **项目与工作区**：创建项目和选择工作区使用统一弹窗，点击源文件夹区域即可打开系统文件夹选择器；已有项目可以直接打开，避免重复创建。
- **文件交给模型研究**：外部普通文件先保存到当前工作区，再以附件卡片和真实文件引用加入草稿；发送后模型可以使用工具按需读取。不会预先解析文本、文档或压缩包，也不会自动把全文塞入对话。内部文件树拖动保留路径引用语义，预览与发送相互独立。
- **图片与预览**：保留图片拖入、粘贴和缩略图交互，超限图片通过软件画布进行自适应压缩，减少连续拖入时的 GPU 内存占用。浏览器与文件预览提供关闭操作，修复按钮重叠和面板重建后控件消失的问题。
- **可感知的记忆**：展示当前会话的记忆活动、匹配结果和可操作入口，优化检索与排序。记忆继续按用户和作用域隔离，模型建议需要用户确认后才会保存。
- **版本数据分析**：补齐项目操作、附件交付、拓展坞设置的结果埋点，管理看板支持按版本和时间范围分析、导出汇总数据，并标示新数据的覆盖范围。仅记录固定枚举与计数，不采集对话、文件内容、路径、记忆正文或密钥。自动化构建测试不向生产服务上报。

English:

- **Star reminder**: Each local user sees the community support prompt once after upgrading to 3.3.0. It does not appear again on subsequent launches of the same version.
- **Dock and settings**: A grouped sidebar brings provider setup, Value Mode, personal prompts, memory, particles, and image understanding into one place. Settings windows use a consistent theme and centered placement. Compact spacing and coalesced window movement improve everyday interaction, and Value Mode includes Chinese guidance.
- **Projects and workspaces**: A shared dialog supports project creation and workspace selection. Clicking the source folder area opens the native folder picker, while existing projects can be opened directly without creating duplicates.
- **Files for the model to study**: External ordinary files are saved into the current workspace and added to the draft as attachment cards and real file references. After sending, the model can read them through its available tools. The application does not pre-parse documents or insert their full text automatically. Internal file-tree drops remain path references, and local previews remain separate from sending.
- **Images and previews**: Image drops, clipboard pastes, thumbnails, and adaptive compression remain available. Software canvas encoding reduces GPU memory use during repeated large image drops. Browser and file previews provide close controls, with fixes for overlapping buttons and disappearing controls after panel recreation.
- **Visible memory activity**: Session memory activity and matches are visible with actions to inspect and manage them. Retrieval and ranking are improved. User and scope isolation remain enforced, and model suggestions require user confirmation before persistence.
- **Release analytics**: Outcome events cover project operations, file delivery, and Dock settings. The administration dashboard supports version and date filters, aggregate exports, and explicit coverage information. Metrics contain fixed categories and counts, excluding conversations, file contents, paths, memory text, and credentials. Automated build tests do not report to the production service.

## 3.2.0 - 2026-09-01

中文：

- 将性价比模式改为专家主控路由：顶层会话使用专家模型，子代理会话统一使用副模型；首次选择自动引导模型、策略和启用配置，并限制子代理深度为 1。
- 新增主控/副模型调用埋点和使用看板语义，产品只记录固定枚举的粗粒度 Value Mode 使用事件，不采集模型名、Token、Prompt、路径或会话内容。
- 修复实时 Token 峰值统计：流式增量按事件时间合并并采用严格滚动 1 秒窗口，usage 汇总只修正账单 Token，旧平均速率峰值不再展示。
- 新增「从其他 AI 工具继续工作」(Context Handoff Import) 核心功能，支持自动只读发现本机 Claude Code 与 Codex 项目和历史会话。
- 智能提炼关键工作上下文（主要任务、技术决策、关联文件与修改、已执行命令、错误阻碍及最近对话尾部），严格控制 Token 预算（4,000 ~ 8,000 Tokens）。
- 支持项目目录规范路径匹配、Git 仓库关联与版本变动检查，并通过官方 DSH 会话创建接口安全桥接，直接继续未完成的编码任务。
- 引入全局凭据脱敏防护与原子导入账本（`external-conversation-imports-v1.json`），支持会话增量更新检测与防重复导入。
- 新增 Runtime 依赖身份不变量与 CI 守卫（`pnpm runtime-graph:check`，见 ADR 0011）：identity-sensitive 的 `@deepseek-ai/*` 一旦解析出多个版本，CI 直接失败并输出各版本与来源，避免同一 Runtime 加载两份核心包导致工具调用崩溃（"Cannot read properties of undefined (reading 'prepare')"、来源 UNKNOWN）。
- 引入真实启动阶段模型：Runtime 现在在启动各关键节点发布阶段事件；启动界面除百分比外显示当前阶段与已等待时长；诊断导出包含阶段历史（阶段名、开始时间、耗时、结果），仅凭诊断文件即可回答"卡在哪一步"。百分比动画降级为纯装饰，不再承担启动状态的含义。
- 收敛插件变更的恢复逻辑：新增 `runtime-mutation-coordinator.mjs`，统一 single / full-access / batch / preset 四条路径的"停止—应用—恢复—重启"流程与错误聚合；恢复再次失败时，原始错误与所有恢复错误都保留在 `AggregateError` 中，不会被其中任意一个掩盖。
- 修复 `desktop:action` 收到 `launch-builtins` 时直接退出应用的问题：该动作既无实现也无调用方，却会落到退出分支；现已从白名单移除，未知动作会被校验拒绝，退出改为显式分支。
- 可观测性加固：更新检测触发、设置窗口回调、后台状态读取、修复验证器的子进程启动与终止等原先完全静默的失败，现在会写入长度受限的诊断日志（仅组件、操作、错误名与截断信息，不含堆栈）。

English:

- Routes Value Mode through an expert controller: top-level sessions use the expert model, subagent sessions use the worker model, first selection guides model/strategy/enablement, and worker depth is capped at one.
- Adds coarse controller/worker usage signals and clearer usage-dashboard semantics; product metrics do not collect model names, tokens, prompts, paths, or conversation content.
- Fixes live Token peaks by coalescing streaming increments and using a strict rolling one-second window; usage summaries correct billing totals only and legacy average-rate peaks are ignored.
- Adds the "Continue from Other AI Tools" (Context Handoff Import) core capability, enabling read-only auto-discovery of local Claude Code and Codex projects and sessions.
- Intelligently reconstructs essential working context (primary task, technical decisions, referenced/modified files, executed commands, error blockers, and recent conversation tail) with strict token bounds (4,000 - 8,000 tokens).
- Supports canonical project path matching, Git remote association, and revision change detection, safely bridging into official DSH sessions to continue coding tasks seamlessly.
- Incorporates centralized secret redaction and an atomic import ledger (`external-conversation-imports-v1.json`) with update detection and duplicate import prevention.
- Adds the Runtime identity invariant and a CI guard (`pnpm runtime-graph:check`, see ADR 0011): if any identity-sensitive `@deepseek-ai/*` package resolves to more than one version, CI fails and reports every version and its declaring importer, preventing one Runtime from loading two copies of a core package (the "Cannot read properties of undefined (reading 'prepare')" crash reported as source: UNKNOWN).
- Introduces a real startup phase model: the Runtime now publishes phase events at every key startup node, the launch screen shows the current phase and elapsed wait alongside the percentage, and diagnostics exports carry a phase history (name, start, duration, outcome) so an export alone answers "where did it hang". The percentage animation is demoted to decoration and no longer carries startup truth.
- Consolidates plugin mutation recovery: a new `runtime-mutation-coordinator.mjs` unifies the stop/apply/restore/restart sequence and error aggregation across the single, full-access, batch and preset paths. When recovery itself fails, the original error and every recovery error are preserved in an `AggregateError` instead of one masking the other.
- Fixes `desktop:action` quitting the application on `launch-builtins`: that action had neither an implementation nor a caller yet still reached the exit branch. It is removed from the allowlist, unknown actions are rejected by validation, and exit is now an explicit branch.
- Hardens observability: failures that used to vanish silently - update-check trigger, settings-window callback, background-status read, and repair-verifier child spawn/terminate - now write a bounded diagnostic line (component, operation, error name and a truncated message; no stack).

## 3.0.9 - 2026-08-25

中文：

- 修复冷启动时工具与帮助菜单早于完整 Desktop IPC 注册出现，导致打包版内置终端入口偶发无响应的问题；菜单现在会在 IPC 就绪后再启用。
- 修复用户更新期间 QQ Bot 异步绑定/解绑任务可能在应用关停后重新启动本地 Runtime，进而触发后台未关闭或安装包文件被占用的问题。

English:

- Fixes a cold-start race where Tools and Help appeared before the complete Desktop IPC was registered, making the packaged built-in terminal entry intermittently unresponsive; the menus now enable only after IPC is ready.
- Fixes an update-shutdown race where an asynchronous QQ Bot bind/unbind task could restart the local Runtime after shutdown, causing the background-process-not-closed prompt or installer file locks.

## 3.0.8 - 2026-08-25

中文：

- 启动页现在公开显示检测、原样重试、自动修复、验证、回滚和同 Home 内置插件回退等阶段；用户能看到自动修复正在进行，而不是停在模糊的加载状态。
- 没有配置模型或没有可用 Key 时，修复能力会明确报告“无可用模型”，不会调用云端模型，也不会把用户引导到隐藏的远程路径；应用会继续走同 Home 内置插件回退。
- 增加请求侧 Tools capability 判断，自动区分原生工具调用、兼容补丁和无工具能力，避免把不被当前 Runtime 支持的 tools 请求发送给模型。
- 设置页恢复修复状态卡、重试和脱敏诊断入口；修复记录只保留有界状态、相对文件和注册检查，不持久化 Key、Token、Cookie、Prompt、完整 Session 或 Tool Result。
- 保持 DSH 0.1.1-rc.1 精确锁定，并将兼容补丁、运行时证据和社区插件质量报告重新生成为当前 Desktop 版本。

English:

- The startup surface now exposes detection, unchanged retry, automatic repair, verification, rollback, and same-Home built-ins fallback phases, so users can see repair progress instead of an ambiguous loading state.
- When no model or usable key is configured, repair reports that no model is available, does not invoke a cloud model, and does not send the user through a hidden remote path; the app continues to the same-Home built-ins fallback.
- Adds request-side Tools capability detection that distinguishes native tool calls, the compatibility patch, and no-tool operation, preventing unsupported tools requests from reaching the model.
- Restores the settings repair-status card, retry action, and redacted diagnostics entry. Durable repair records keep only bounded status, relative files, and registered checks; they never persist keys, tokens, cookies, prompts, full sessions, or tool results.
- Keeps DSH 0.1.1-rc.1 exactly pinned and regenerates the compatibility, runtime-evidence, and community-plugin-quality reports for the current Desktop version.
## 3.0.1 - 2026-08-22

中文：

- 冻结 Desktop Contract 1.x、browser-safe Desktop Client SDK 1.x、Runtime Provider 1.x、`.dshpreset` v1、Task/Run/Evidence、Deep Link、运行时矩阵与兼容补丁注册表的公开边界；为每项提供机器可读 Schema、加性字段兼容夹具与公开版本策略。未来未知 major 会给出升级指引，不会被猜测性读取或写回覆盖。
- Stable 启动只接受 `known-good` 或 `supported` 的精确 Runtime matrix 项，校验 provider、Desktop 范围、完整性、lockfile 证据与 patch registry；`candidate`、`blocked`、未知或旧诊断状态绝不会提升为 Stable。补丁项现在强制 owner、appliesTo、tests、removeWhen 和 lastVerified，并拒绝过期或无测试记录。
- 新增独立迁移助手：它只扫描并私有快照允许的 profile/lock/managed settings/Task/Desktop/Runtime 状态，按 safe、needs-confirmation、blocked 生成计划，以原子 journal 支持崩溃后继续或回滚，并保留有限、已验证的快照。2.3–2.7 代表性 fixture 覆盖旧任务、Contract、Preset、Provider、Worktree/Evidence、Scheduler 与插件 metadata。
- 更新系统支持 `stable` 与 `beta`；Stable 拒绝 prerelease，Beta 不会改写 Stable 元数据，切回 Stable 不自动降级更高 Beta。发布产物新增 SHA-256 `release-manifest.json`；未配置证书时正式社区版本可未签名，配置证书后自动强制 Authenticode signer/timestamp 验证，manifest 与正式发布说明记录实际状态。
- 诊断导出升级为用户选择位置、确认后生成的脱敏 JSON/ZIP：包含内容清单与每文件哈希，只保留有界版本、运行时、恢复、任务/调度数量和更新状态；集中删除凭据、路径、URL query、Prompt、完整 Session、Tool Result、项目内容与 SSH 私钥。遥测默认关闭，诊断不上传。
- Task/Evidence 读取改为允许列表正规化；未知未来 Task major 保留原文件并阻止写入，未知/敏感可选字段不再持久化。SDK 也在每次功能调用前检查 Contract capability 和安全 Deep Link ID。
- 扩展坞加入原生社区插件市场，直接读取 `awesome-dsh-plugin.com/plugins.json` 索引并提供本地搜索、分类、排序和分页，不再嵌入第三方市场页面或显示其沙箱边界栏。安装只把不透明目录 ID 交给主进程解析，经一次原生确认后复用完整权限的事务安装、Runtime 重启和失败回滚；旧 `dshmarket` 运行时依赖已退役。
- 新增独立嵌入式终端、受校验的 Managed Git 修复路径，以及不依赖主 Runtime 的恢复界面和隔离恢复会话；迁移完成标记缺失时可从已提交 journal 自愈，存在中断 journal 时仍严格保留恢复流程。
- 修复 Task Ledger v3 过长错误文本导致后续写入永久失败、损坏 v3 被过期 v2 静默覆盖、SSH 断线重试失效、连接替换泄漏并拆错隧道、取消请求误报成功和分块上传绕过大小限制等稳定性问题，并补齐回归测试。
- 修复 Windows 发布 Runner 上内置终端工作目录门禁依赖 xterm 可视区长路径文本而重复超时的问题；PowerShell 现在内部比较完整规范化路径并输出有界结果标记，仍严格验证真实 Shell cwd，同时提供明确的 mismatch 诊断。

English:

- Freezes the public Desktop Contract 1.x, browser-safe Desktop Client SDK 1.x, Runtime Provider 1.x, `.dshpreset` v1, Task/Run/Evidence, Deep Link, runtime-matrix, and compatibility-patch boundaries. Each has a machine-readable schema, additive-field fixtures, and a public versioning policy. A future unsupported major reports an upgrade path rather than being guessed or overwritten.
- Stable startup accepts only exact `known-good` or `supported` Runtime matrix entries and checks the provider, Desktop range, integrity, lockfile evidence, and patch registry. `candidate`, `blocked`, unknown, and legacy diagnostic states are never promoted to Stable. Patch records now require an owner, appliesTo, tests, removeWhen, and lastVerified, and stale or untested records fail the gate.
- Adds an independent migration assistant. It scans and privately snapshots only allowlisted profile, lock, managed-setting, Task, Desktop, and Runtime state; emits safe, needs-confirmation, or blocked plans; and uses an atomic journal for resume or rollback after interruption with bounded verified retention. Representative 2.3–2.7 fixtures cover legacy tasks, Contract, Preset, Provider, Worktree/Evidence, Scheduler, and plugin metadata.
- Updates now have `stable` and `beta` channels. Stable rejects prereleases, Beta cannot rewrite Stable metadata, and moving back to Stable never auto-downgrades a newer Beta. Release assets now have a SHA-256 `release-manifest.json`. An official community release may be unsigned without a certificate; configuring one automatically requires Authenticode signer/timestamp verification, and both the manifest and published notes record the actual state.
- Diagnostic export is now an explicitly confirmed JSON/ZIP written only to a user-selected location. It has a content manifest and per-file hashes while retaining only bounded version, runtime, recovery, task/scheduler-count, and update state. A central redactor removes credentials, paths, URL queries, prompts, full sessions, tool results, project content, and SSH private keys. Telemetry is off by default and diagnostics are never uploaded.
- Task/Evidence reads now use allowlisted normalization. An unknown future Task major preserves the original file and blocks writes; unknown or sensitive optional fields no longer persist. The SDK also checks Contract capabilities and safe Deep Link IDs before every feature call.
- Extension Dock now includes a native community plugin market backed directly by the `awesome-dsh-plugin.com/plugins.json` index, with local search, category filtering, sorting, and pagination. It no longer embeds the third-party market page or its sandbox boundary banner. Installation passes only an opaque catalog ID to the main process, then reuses the full-permission transactional installer, Runtime restart, and rollback after one native confirmation; the old `dshmarket` runtime dependency is retired.
- Added a standalone embedded terminal, a validated Managed Git repair path, and recovery surfaces and isolated recovery sessions that do not depend on the primary Runtime. A missing migration completion marker can self-heal from a committed journal, while an interrupted journal still preserves the strict recovery path.
- Fixed Task Ledger v3 write poisoning from oversized error text, stale v2 data replacing a damaged v3 ledger, ineffective SSH disconnect retries, connection replacement leaks and wrong-tunnel teardown, cancellation falsely reporting success, and chunked uploads bypassing the size limit, with regression coverage for each class.
- Fixed repeated Windows release-runner timeouts caused by matching a long terminal working-directory path in the visible xterm viewport. PowerShell now compares the full normalized path internally and emits a bounded result marker, preserving strict validation of the real shell cwd while reporting an explicit mismatch.

## 2.7.0 - 2026-08-20

中文：

- 修复旧版空对象、空列表或仅注释的全局/Profile 补丁文件造成的启动失败，以及状态订阅竞态或 IPC 异常让启动页停在 8% 的问题；Windows 11 上移除 PowerShell 5.1 `-WindowStyle Hidden` 与 Electron Node 模式的冲突，窗口继续由 `spawn` 的 `windowsHide` 隐藏。
- 内置 Runtime 升级到 `@deepseek-ai/dsh` `0.1.0-rc.7` release train；插件市场升级到 `dshmarket` `1.15.0`，Web UI 聚合升级到 `0.2.3`，Codex Connect 升级到兼容 rc.7 的 `0.1.0-alpha.4.11`，并恢复 `dsh-live-stats` `0.1.20`。
- 新增可持久化的关闭行为和系统托盘生命周期。默认仍为退出；只有用户选择“最小化到托盘并启用后台自动化”时，主窗口关闭后才保留 Runtime 与后台自动化，显式退出、更新和安全/崩溃路径仍会完整停止。
- Task Board 增加有租约、确定性运行键、时区、misfire/running 策略和恢复语义的 Host 持久调度器。用户启用后台自动化后，Desktop Runtime Provider 会以真实 DSH Session 执行并回写 Task Run；没有可用 Host adapter 时浏览器调度保持为回退。
- Extension Dock 识别 `dsh.compatibility` 的 Desktop、Runtime、Desktop API、能力、Surface 和运行时证据，并在每次清单变更/启动对账写入原子 `desktop-plugins.lock.json`；不兼容社区 bundle 会被阻止或停用，未声明项保持明确的人工确认路径。
- 当用户自行添加的插件、游离 loader、profile 配置或依赖链接损坏而无法被依赖树识别时，启动恢复会将这些非受管输入可逆隔离到私有快照并以 Desktop 基线重试；内置 Runtime 健康时不再永久卡在启动页，扩展中心可恢复原始配置。
- 启动页新增“导出诊断日志”，即使 Runtime 尚未就绪也能生成脱敏诊断包；工具调用对模型偶发包了一层 `arguments` 对象的有效 JSON 进行严格 schema 校验后仅展开一层，其他请求仍交由官方校验明确报错。
- 新增不导入 Electron/DSH 私有模块的 browser-safe `@linxin666/dsh-desktop-client` SDK，以及仅主窗口拥有的安全“外部打开工作区文件”能力。预览只提交工作区根和相对路径，Host 解析已注册工作区后才交给系统 Shell，绝不把可用绝对路径返回给 Renderer。
- 将 Candidate Lite 扩展为 Candidate Matrix，并增加 Stable 支持矩阵、候选队列和离线社区插件质量报告；Candidate 仍不能自动改动 Stable 依赖、lockfile、更新元数据或发布。

English:

- Fixed startup failures caused by legacy empty-object, empty-list, or comment-only global/Profile patch files, and prevented status-subscription races or IPC errors from leaving the startup screen at 8%. On Windows 11, removed the PowerShell 5.1 `-WindowStyle Hidden` conflict with Electron Node mode while retaining spawn-level `windowsHide`.
- Upgraded the embedded Runtime to the `@deepseek-ai/dsh` `0.1.0-rc.7` release train, dshmarket to `1.15.0`, the Web UI aggregate to `0.2.3`, Codex Connect to rc.7-compatible `0.1.0-alpha.4.11`, and restored `dsh-live-stats` `0.1.20`.
- Added persisted close behavior and tray lifecycle. Quit remains the default; only an explicit **minimize to tray and enable background automation** choice keeps the Runtime and background automation alive after the main window closes. Explicit quit, update, safe-mode, and crash paths still stop cleanly.
- Added a Host durable scheduler for Task Board with leases, deterministic run keys, time zones, misfire/running policies, and recovery semantics. When background automation is enabled, the Desktop Runtime Provider executes real DSH Sessions and writes back Task Runs; browser scheduling remains the fallback without a usable Host adapter.
- Extension Dock now understands `dsh.compatibility` Desktop, Runtime, Desktop API, capability, Surface, and runtime-evidence requirements, and writes an atomic `desktop-plugins.lock.json` after each manifest mutation or startup reconciliation. Incompatible community bundles are blocked or disabled; undeclared metadata remains an explicit confirmation path.
- When user-added plugins, detached loaders, profile configuration, or dependency links are broken and cannot be identified from the dependency tree, startup recovery reversibly quarantines those unmanaged inputs in a private snapshot and retries from the Desktop baseline. A healthy embedded Runtime no longer remains permanently stranded on startup, and Extension Dock can restore the original configuration.
- The startup screen now offers **Export diagnostic log** even before Runtime readiness, producing a redacted diagnostic bundle. Tool calls that contain one accidental `arguments` envelope are unwrapped only after strict schema validation; every other request continues to receive the upstream validation error.
- Added the browser-safe `@linxin666/dsh-desktop-client` SDK, with no Electron or private DSH imports, and a main-window-only safe **open workspace file externally** capability. Preview submits only a workspace root plus relative path; the Host resolves a registered workspace before Shell receives it and never returns a usable absolute path to a renderer.
- Expanded Candidate Lite into Candidate Matrix with a Stable support matrix, candidate queue, and offline community-plugin quality report. Candidates still cannot automatically change Stable dependencies, lockfile, updater metadata, or a release.

## 2.6.0 - 2026-08-19

中文：

- Task Board v3 增加 Project、Task Run、派生 Evidence 与 Git Worktree 审核流；v2 账本复制迁移并保留备份，旧任务默认 shared-workspace。
- Git Graph Host 增加受控 Worktree 服务和 ID-only loopback 路由，限制 realpath、分支、冲突、操作中状态和丢弃确认；取消只取消 Session，不自动清理 Worktree。
- Runtime Provider 缺少 `workspace.register`、`session.create` 或 `session.observe` 时记录能力证据并显式回退现有 shared-workspace；Session CWD 不匹配时阻断。
- 增加有界 Evidence 面板、Commit/Merge/Keep/二次确认 Discard 审核、运行通知 Deep Link，以及真实临时 Git 仓库 Candidate 执行兼容夹具。
- 历史 2.6 正式版曾默认启用仅用于产品改进的有界匿名统计；该默认值已由 3.0.1 的“默认关闭、仅用户主动诊断导出”政策取代。

English:

- Task Board v3 adds Projects, compact Task Runs, derived Evidence, and explicit Git Worktree review. The v2 ledger is migrated copy-first with a preserved backup, and legacy tasks default to shared-workspace.
- Git Graph Host adds a controlled Worktree service and ID-only loopback routes with realpath, branch, conflict, in-progress, and discard-confirmation fences. Cancellation cancels only the Session and never removes a Worktree implicitly.
- When `workspace.register`, `session.create`, or `session.observe` is unavailable, the Runtime Provider records capability evidence and falls back explicitly to the existing shared-workspace executor; a Session CWD mismatch is blocked.
- Added a bounded Evidence panel, Commit/Merge/Keep/two-step Discard review, run deep-link notifications, and a real temporary Git repository Candidate execution fixture.
- Historical 2.6 release builds enabled bounded anonymous product metrics by default. That default is superseded in 3.0.1 by the off-by-default, user-initiated diagnostic-export policy.

## 2.5.0 - 2026-08-19

中文：

- 新增 DSH Runtime Provider Adapter v1、直接 import 边界、上游耦合审计、Known Good 证据、兼容补丁注册表和只生成报告的 Candidate Lite 工作流，稳定版继续精确锁定已验证 DSH，不追随 latest。
- PluginManager 支持多包精确预取和单快照离线事务，完整验证安装身份、SHA-512、bundle 与兼容性；任一包或 Runtime 健康检查失败都会恢复同一 manifest、lockfile 和旧 Runtime。
- Extension Dock 新增安全的 `.dshpreset` v1 导出、预览与确认导入，覆盖插件、允许设置、Skills 和任务模板；压缩包、路径、脚本、Secret、版本与完整性边界在主进程校验，并提供插件与可归属配置一并回滚的 Web Profile 到 Desktop Profile 选择性迁移。
- 插件变更后明确显示“刷新”和按需“Restart DeepSeek Harness”，Preset 导入展示准备、预取、停止、应用、启动、提交和回滚进度。
- `dsh://` 只接受扩展、更新、安全任务/会话 ID 与 Preset 预览路由；`.dshpreset` 文件关联只打开预览，不静默安装，也不把文件路径交给 Renderer。
- Desktop Contract 1.1 增加结构化通知实现：分类、ID、文本与 Deep Link 均受验证，并提供同 ID 去重、分类间隔、前台抑制和白名单点击路由。
- 彻底绕过覆盖更新中的已安装卸载器：安装器在无进程、无文件锁后原子迁移所有具有精确产品锚点的旧安装，并清除精确产品注册项；版本号和 v3 标记不再作为信任信号，因此旧版、带标记的 2.5.0 中间构建和目录已删但卸载项残留的情况都不会再次调用旧卸载器，用户数据保持不变。
- 更新窗口新增“前往 GitHub 下载”“加入用户群”“稍后更新”三条清晰路径；GitHub Releases 保持唯一默认下载源，下载较慢时可通过 QQ 用户群获取同步安装包，不默认宣传或启用第三方镜像。
- 设置窗口支持拖动、八方向边缘/角落缩放、最小尺寸、响应式内容滚动和跨重开位置/尺寸恢复，并在窗口尺寸与 DPI 变化时自动约束到可见区域。
- 新增独立 `dsh-particle-theme` 全页粒子主题，将粒子鲸鱼延伸到主界面；输入聚焦、对话框、减少动态效果和后台页面会自动降低或停止密度、透明度与速度，并提供开关和性能自适应扩展接口。

English:

- Added DSH Runtime Provider Adapter v1, a direct-import boundary, upstream coupling audit, Known Good evidence, compatibility patch registry, and report-only Candidate Lite workflow. Stable remains pinned to the verified DSH graph instead of following latest.
- PluginManager now prepares exact multi-package candidates and applies one-snapshot offline transactions with installed identity, SHA-512, bundle, and compatibility verification. Any package or Runtime health failure restores the same manifest, lockfile, and previous Runtime.
- Extension Dock adds secure `.dshpreset` v1 export, preview, and confirmed import for plugins, allowlisted settings, Skills, and task templates. Archive, path, script, Secret, version, and integrity boundaries stay in the main process, alongside selective Web-to-Desktop Profile migration that rolls attributable configuration back with packages.
- Extension mutations now present explicit Refresh and conditional Restart DeepSeek Harness actions. Preset imports expose preparation, prefetch, stop, apply, start, commit, and rollback progress.
- `dsh://` accepts only extensions, updates, safe task/session identifiers, and Preset preview. The `.dshpreset` association opens review only, never installs silently, and never gives the file path to a renderer.
- Desktop Contract 1.1 adds structured notifications with validated category, ID, text, and deep link plus ID deduplication, category intervals, foreground suppression, and allowlisted click routing.
- In-place updates now bypass every installed uninstaller. After process and file-lock checks, the installer atomically stages every root with the exact product anchors and removes only the exact product registry entries. Version numbers and the v3 marker are never trusted, so legacy builds, marker-bearing 2.5.0 intermediates, and stale uninstall registrations cannot invoke an old uninstaller again; user data remains unchanged.
- The update surface now offers clear **Download from GitHub**, **Join user group**, and **Update later** paths. GitHub Releases remains the only default download source; users with a slow route can obtain the synchronized installer from the QQ group, without built-in promotion or activation of third-party mirrors.
- The settings window now supports dragging, eight edge/corner resize handles, minimum dimensions, responsive scrolling, and persisted bounds across reopen. It clamps itself to the visible viewport when the app window or DPI changes.
- Added the independent `dsh-particle-theme` full-page particle theme, extending the particle whale into the main interface. Focused editing, dialogs, reduced-motion preference, and hidden pages automatically reduce or stop density, opacity, and speed, with a settings toggle and an adaptive extension seam.

## 2.4.0 - 2026-08-18

中文：

- SSH 已连接终端在主机、监控和终端视图之间切换时保持挂载与在线，返回后不再重新建立连接；终端补齐右键菜单与原生编辑菜单粘贴入口。
- 桌面壳固定接管侧边栏左下角下载按钮：它始终打开桌面软件更新，即使远程插件升级或重新渲染也不会切回插件全家桶更新；社区插件更新继续只在扩展坞中进行。
- Windows runtime、终端及 PowerShell 工具统一继承隐藏控制台，修复执行 `pwsh` 工具时额外命令窗口闪现的问题。
- 皮肤启用状态完全迁移到 `profiles/desktop` 私有补丁，并在桌面启动时反向迁移、清理旧版写入全局 `~/.dsh/cordis.patch.yml` 的托管段，避免破坏官方 `dsh web` 的 YAML 与 profile。
- 安装预检增加唯一产品主程序名兜底，可清理注册表路径漂移、旧安装目录移动或路径不可见时残留的 2.2 主进程，避免旧卸载器返回错误码 2；官方 Web runtime 与无关 PowerShell/Node 进程仍受保护。
- 桌面自有标题栏、启动页、更新面板、扩展坞与社区提示完善明暗主题变量和窗口行为，一次性社区提示的发布目标同步到 2.4.0。
- 覆盖更新引入令牌绑定的关闭回执协议 v2：桌面端仅在 runtime 停止、扩展操作暂停和资源释放完成后原子写入回执，安装器校验 token、旧 PID 与完成状态；旧版或超时场景继续使用受限清理降级。
- 主界面和扩展坞拆分 preload，并用 renderer surface 注册表校验每个敏感 IPC 的真实发送方；新增 Desktop Contract 1.0.0 能力快照与稳定错误码，主界面不再持有插件写操作、QQ Bot 凭据和技能导入接口。
- 任务看板增加 profile 隔离的 Host 文件存储 v2、原子写入、损坏文件保留、SSE 多标签同步和 localStorage v1 复制校验迁移；2.4.x 保留 v1，Host 不可用时自动回退，浏览器定时调度行为不变。
- Desktop CI 新增官方目录选择器真实 E2E，发布门禁继续覆盖全仓验证、安装包内容校验和打包运行烟测。

English:

- Connected SSH terminals now remain mounted and online while switching among host, monitor, and terminal views. Returning no longer creates a new connection, and terminal paste is available through both the context menu and native Edit menu.
- The Desktop shell now permanently owns the lower-left sidebar download trigger. It always opens the Desktop application updater, even after the remote plugin is upgraded or re-renders; community plugin updates remain confined to Extension Dock.
- Windows runtime, terminal, and PowerShell tool processes now inherit a hidden console host, preventing an extra command window from flashing when a `pwsh` tool runs.
- Skin enablement state is fully isolated in the private `profiles/desktop` patch. Desktop startup reverse-migrates and removes legacy managed sections from global `~/.dsh/cordis.patch.yml`, preserving valid YAML and the official `dsh web` profile.
- Installer preflight now falls back to the unique Desktop product executable name when registry paths drift, an old installation is moved, or its path is inaccessible. This closes 2.2 main-process remnants before the legacy uninstaller can return code 2 while preserving the official web runtime and unrelated PowerShell or Node processes.
- Desktop-owned title bars, startup and update surfaces, Extension Dock, and community prompt now have more complete light/dark theme variables and window behavior. The one-time community prompt is targeted to the 2.4.0 release.
- In-place updates now use token-bound shutdown receipt protocol v2. Desktop atomically publishes an acknowledgement only after the runtime stops, extension operations quiesce, and resources are released; the installer validates the token, old PID, and completion state while legacy or timed-out releases retain the constrained cleanup fallback.
- Main and Extension Dock use split preloads, and a renderer-surface registry validates the real sender of every sensitive IPC call. Desktop Contract 1.0.0 adds capability snapshots and stable error codes; Main no longer holds plugin mutation, QQ Bot credential, or skill-import bridges.
- Task Board now has profile-isolated Host-file schema v2, atomic writes, corrupt-file preservation, SSE cross-tab synchronization, and a verified copy-first localStorage v1 migration. Version 2.4.x retains v1 and falls back when Host storage is unavailable, while browser scheduling stays unchanged.
- Desktop CI now includes a real official directory-picker E2E check, while release gates retain full repository verification, packaged-payload checks, and packaged runtime smoke coverage.

## 2.3.0 - 2026-08-17

中文：

- 新增只在 2.3.0 首次主界面启动时出现一次的 GitHub Star 引导弹窗，采用更克制的分层淡入、缓慢星轨与一次性光晕动画，并遵循系统“减少动态效果”设置。
- Star 引导展示状态由 Electron 主进程原子持久化，页面刷新和后续启动不会重复打扰；除固定仓库入口外，新增“加入社群，随时反馈 Bug”选项，复用受控社群 IPC，不请求 GitHub API、不虚构 Star 数量或点星结果。
- 修复旧安装目录已不存在时，PowerShell 安装预检因强制解析目录失败并被误报为“仍有后台进程”的问题；缺失目录现在直接视为无需清理。
- 安装检查改为 electron-builder 的单一 `customCheckAppRunning` 入口，读取当前目录和 HKCU/HKLM 记录的旧安装目录，兼容 0.1.9 直接升级；直接进程按旧主程序或旧 `resources` 的真实路径识别，外部后代必须另有安装根路径引用才会归因，不再全局按进程名或仅凭父子关系追杀，并区分真实冲突与脚本异常。
- 修复旧版本（如 2.2）升级时安装器反复误报“仍有后台进程”：旧运行时由安装目录外的隐藏 PowerShell/CMD/Node 后代承载，仅按可执行路径清理会漏杀。安装预检新增按命令行中的安装路径归因清理这些外部后代；针对 2.2 的 `powershell -EncodedCommand` 宿主，先解码 Base64 负载再匹配安装路径；匹配集合同时保留安装器或注册表提供的 Windows 8.3 短路径引用与规范化长路径，避免短路径命令行漏判；进程句柄无权打开时（如旧程序以管理员身份运行）回退到 WMI 可执行路径归属，让残留进程被明确报告而不是让文件复制半途失败。力杀循环加入等待退出与退避重试。归因只认安装根路径引用：官方 Web 端运行时（命令行指向 npm 全局目录或 `~/.dsh`）、同名程序和无安装路径引用的外部进程都不会被误杀。
- 与官方 Web 端共存：桌面运行时固定使用独立 profile（`profiles/desktop`），端口状态保存在该 profile 私有文件中；首选端口被占用（含被官方 Web 端占用）时自动回退到系统分配端口，两端可同时运行且互不抢占。对共享主目录的写入（settings.yaml 重试策略、托管补丁段）均为增量、原子操作，不覆盖用户或官方端既有配置。

English:

- Added a dismissible GitHub Star prompt shown once when the 2.3.0 main surface first opens, with restrained staggered entry, slow orbit motion, a one-shot halo, keyboard accessibility, theme support, and reduced-motion handling.
- The Electron main process atomically persists prompt display state, preventing repeat interruptions after reloads or later launches. A new community action provides a controlled path for ongoing bug feedback alongside the fixed repository action, without GitHub API requests or invented star results.
- Fixed upgrade preflight falsely reporting background processes when the previous installation directory had already been removed and mandatory PowerShell path resolution failed. A missing directory is now a clean no-op.
- Replaced duplicate early and framework-default process checks with one `customCheckAppRunning` path that reads current plus HKCU/HKLM legacy install roots and supports direct upgrades from 0.1.9. Direct processes are identified by real paths under the old app or `resources` tree; external descendants require a separate install-root reference for attribution and are never killed merely by name or parentage. Real conflicts and script failures retain distinct diagnostics.
- Fixed the installer repeatedly reporting "background processes still running" when upgrading from older releases (e.g. 2.2): legacy runtimes are hosted by hidden PowerShell/CMD/Node descendants outside the install directory, which executable-path-only cleanup missed. Preflight now attributes external processes whose command line references an install root, decoding `powershell -EncodedCommand` Base64 payloads (the 2.2 runtime host) before matching. Matching preserves both Windows 8.3 short-path references supplied by the installer or registry and their canonical long-path forms, preventing short command lines from being missed. It also falls back to the WMI executable path when a process handle cannot be opened (e.g. an elevated old instance), so stragglers are reported instead of failing the file copy midway. The force-kill loop waits for exits and retries with backoff. Attribution only trusts install-root references: an official web runtime (its command line points at the npm global directory or `~/.dsh`), same-name apps, and external processes without any install-path reference are never killed.
- Coexistence with the official web client: the desktop runtime always uses its own profile (`profiles/desktop`) and keeps its port state in that profile-private file. When the preferred port is occupied (including by the official web client), it falls back to a system-assigned port, so both clients can run side by side without stealing ports from each other. Writes to the shared home directory (settings.yaml retry policies, managed patch sections) are incremental and atomic, never overwriting existing user or official-client configuration.

## 2.2.0 - 2026-08-17

中文：

- Windows 运行时改由隐藏 PowerShell 控制台承载，使终端、PowerShell、CMD 和第三方子进程继承隐藏窗口，不再因遗漏单个 `windowsHide` 而弹出命令框；进程树清理继续显式隐藏。
- 新增旧 profile 托管识别：包身份与随 2.2 提供的版本一致，或旧 profile 曾明确声明该依赖时，自动接管为 Desktop 托管链接；未知用户目录仍保留并拒绝覆盖。
- 升级安装器按真实可执行路径识别旧安装主程序及旧 `resources` 内的后台进程并自动结束，无需用户按进程名手工清理；新增真实 Windows 清理、隐藏运行时和 2.1→2.2 profile 升级回归。
- 旧应用根进程确认后继续沿父子关系清理社区插件启动的 CMD、PowerShell、Node 与 `prepare` 后代；运行时端口持久化并在可用时跨重启复用，被占用才回退到自动分配。
- 插件恢复只接受明确加载失败或导入栈指向社区插件的强证据；端口占用、宿主失败及普通日志中出现插件名不再触发自动隔离或安全模式。
- 首次启动会识别并撤销 2.1 因“运行时 120 秒未就绪”写入的未知故障安全模式，同时保留用户插件文件；用户主动安全模式会显示明确提示，并可在插件恢复页一键恢复全部插件和重启。

English:

- Hosted the Windows runtime inside a hidden PowerShell console so terminal, PowerShell, CMD, and third-party descendants inherit a hidden window even when an individual dependency omits `windowsHide`; process-tree cleanup remains explicitly hidden.
- Added legacy-profile ownership recognition: Desktop adopts an unrecorded package when its identity and bundled version match, or when the previous profile explicitly declared that dependency. Unknown user-owned directories remain protected.
- The upgrade installer now identifies the previous app and background executables under its `resources` tree by their real executable paths and stops them automatically, with real Windows cleanup, hidden-runtime, and 2.1-to-2.2 migration regressions.
- After verifying an old app root, cleanup follows parent-child relationships to include CMD, PowerShell, Node, and `prepare` descendants launched by community plugins. The runtime port is persisted and reused across restarts while available, falling back to automatic allocation only on a real conflict.
- Plugin recovery now requires an explicit load failure or an importer stack attributed to a community package. Port conflicts, host failures, and incidental plugin-name mentions no longer trigger automatic isolation or safe mode.
- First launch repairs 2.1 safe-mode state caused by an unattributed 120-second readiness timeout without deleting plugin files. User-requested safe mode remains explicit and now offers a visible notice plus one-click restore-and-restart.

## 2.1.0 - 2026-08-17

中文：

- 自动更新加入国内 GitHub Release 镜像测速与故障切换，版本元数据仍来自 GitHub，安装包继续按 `latest.yml` 的 SHA-512 校验。
- 新增插件三层容灾：变更前快照、故障插件一次性自动隔离、连续失败后的安全模式，以及不依赖 DSH 插件系统的独立恢复入口。
- 统一皮肤中心、插件市场和桌面宿主的持久化口径，修复依赖层主题切换、旧禁用状态迁移、Windows 写后校验和 bundle 接线互相覆盖的问题。
- 修复升级时旧进程未退出、安装器无法删除旧文件、隐藏 PowerShell 窗口打断操作，以及中文或非系统盘工作区失败后重复重启的问题。
- 工具菜单新增扩展坞入口；扩展操作全程串行化，市场安装和更新统一交给桌面 PluginManager，失败可恢复旧清单、锁文件和运行时。
- 补齐内置主题依赖并升级内置插件组合，收紧共享构建配置、SDK source map 过滤、运行时依赖和打包完整性门禁。
- 加强窗口状态、日志、下载目标、QQ Bot、导航、运行时停止与重启、可选集成加载等 Electron 副作用隔离，并加入打包启动性能测量。

English:

- Added measured mainland-China GitHub Release mirrors with automatic fallback while keeping GitHub metadata and `latest.yml` SHA-512 verification authoritative.
- Added three-layer plugin resilience: pre-mutation snapshots, one-shot culprit isolation, safe mode after repeated failures, and an independent recovery surface that does not depend on the DSH plugin runtime.
- Unified Skin Center, marketplace, and Desktop persistence semantics, fixing dependency-only theme activation, legacy disabled-state migration, Windows post-write verification, and competing bundle wiring.
- Fixed update installation when stale processes hold old files, hidden PowerShell windows stealing focus, and repeated restart loops after failures in Unicode or non-system-drive workspaces.
- Exposed Extension Dock from the Tools menu, serialized extension mutations end to end, and routed marketplace install and update operations through Desktop PluginManager with manifest, lockfile, and runtime rollback.
- Completed missing built-in theme dependencies and refreshed the bundled plugin set while tightening shared build configuration, SDK source-map filtering, runtime dependency checks, and package integrity gates.
- Isolated Electron side effects across window state, logs, download destinations, QQ Bot, navigation, runtime stop/restart, and optional integrations, with packaged-startup measurements added to release validation.

## 2.0.0 - 2026-08-16

中文：

- 修复取消当前任务后排队消息滞留，并将已知的对象字符串取消错误替换为明确提示；长思考内容的折叠标题会吸附在滚动区域顶部。
- 新增对话 Skills 技能库，支持搜索、最近使用、滚轮与键盘导航；为瞬态模型 API 故障增加最多四次的有界退避重试。
- 新增 Linux SSH 实时监控和经过校验、需要确认的进程终止与 systemd 服务重启操作，保留原有实时终端能力。
- 新增运行时完整性预检，安装不完整时直接提示修复而不进入崩溃重启循环；统一桌面自有界面与 Harness 原生视觉。
- 删除启动页蓝色装饰点，增强右侧粒子鲸鱼的游动、呼吸、转向和尾部动作，并适配减少动态效果与后台暂停。
- 扩展坞新增插件实际版本、三态兼容性和社区更新检查；内置插件随 Desktop 更新，已知不兼容版本会被拦截，未知适配需明确确认。
- 社区插件升级改为运行中预取、离线精确切换和启动失败自动回滚；启动时只做本地兼容隔离，不访问注册表。
- 缓存运行包解析并并行检查 profile 链接，同机未变化配置中位耗时从约 54.9 ms 降至 13.2 ms。
- 将内置 dsh-web-ui 插件套件同步到 0.1.15，新增图像描述、量身 Agent、Harbor 与 QQ2006 皮肤，并吸收各插件的性能、设置和稳定性改进。
- 将腾讯 QQ Bot 升级到 0.3.0、扩展坞升级到 0.1.1、插件市场升级到 1.3.0；市场重启仍由 Electron 桌面宿主统一管理。
- 补齐 Windows 兼容：SFTP 路径规范化、更新超时测试、POSIX 权限测试隔离、共享路径测试和生成器路径识别。

English:

- Restored queued messages after cancellation, replaced the known object-string cancellation error with a clear message, and made the reasoning disclosure control sticky inside the conversation scroll area.
- Added a searchable Skills library with recent items, wheel and keyboard navigation, plus up to four bounded backoff retries for transient model API failures.
- Added live Linux SSH monitoring and validated, confirmation-gated process termination and systemd restart actions while preserving the existing real-time terminal.
- Added packaged-runtime integrity preflight so incomplete installs show repair guidance instead of entering a crash/restart loop, and aligned Desktop-owned surfaces with the native Harness visual system.
- Removed the decorative startup dot, expanded the right-side particle whale's swimming, breathing, heading, and tail motion, and added reduced-motion and hidden-document behavior.
- Added actual plugin versions, three-state compatibility, and community update checks to Extension Dock; built-ins follow Desktop releases, known-incompatible candidates are blocked, and unknown compatibility requires confirmation.
- Changed community upgrades to online prefetch, exact offline switching, and automatic rollback after a failed start; launch performs only local compatibility quarantine and no registry access.
- Cached runtime package resolution and parallelized profile-link checks, reducing median unchanged-profile preparation on the reference machine from about 54.9 ms to 13.2 ms.
- Synced the bundled dsh-web-ui plugin suite to 0.1.15, adding Describe Image, the Liangshen agent, Harbor, and QQ2006 while incorporating the suite's performance, settings, and reliability improvements.
- Upgraded Tencent QQ Bot to 0.3.0, Extension Dock to 0.1.1, and the plugin market to 1.3.0; Electron remains the sole runtime-restart supervisor.
- Completed Windows adaptation for SFTP path normalization, update-timeout tests, POSIX permission-test isolation, shared path tests, and generator path detection.

## 0.1.7 - 2026-08-15

中文：

- 全新设计深海探索启动界面，以状态驱动的真实进度、三阶段启动提示、完整恢复操作、减少动态效果适配和无障碍进度语义替代旧启动页。
- 将顶部窗口栏压缩为 32 像素的 macOS 风格磨砂玻璃材质，只保留真实软件图标，同时继续使用原生 Windows 窗口按钮并安全避让全屏弹窗。
- 大文件预览改为有界读取和流式原始响应，标签页内容加入内存预算；相同仓库的 Git 状态轮询合并执行，慢请求不再重叠堆积。
- SSH 输出改为按真实字节限额并安全处理跨块 UTF-8，目录上传移除同步遍历；首次冷启动容忍时间提升至 120 秒，安装版验收失败会输出最近运行日志。
- 扩大 Windows CI 与发布门禁，统一 Node 版本边界、全量测试、生成文件检查、官网回退版本校验和安装载荷裁剪验证。

English:

- Replaced the old launch screen with a deep-ocean discovery experience driven by real runtime state, three visible phases, complete recovery actions, reduced-motion handling, and accessible progress semantics.
- Refined the top chrome into a 32-pixel macOS-inspired frosted-glass surface with only the real app icon, while retaining native Windows caption controls and modal safe-area behavior.
- Bounded large-file preview reads, streamed raw responses, and added a tab-content memory budget; Git status polling is shared per repository and slow polls can no longer overlap.
- Made SSH output limits byte-accurate across split UTF-8 chunks and removed synchronous upload traversal; expanded first-run startup tolerance to 120 seconds and added recent runtime logs to packaged E2E failures.
- Strengthened Windows CI and release gates around supported Node versions, complete tests, generated assets, website fallback versions, and packaged-payload pruning.

## 0.1.6 - 2026-08-14

中文：

- 内置腾讯官方 QQ Bot 与扫码 Connector，在扩展坞提供二维码绑定、刷新、取消、重新绑定和解绑。
- 未绑定时保持插件禁用，扫码成功后自动启用并重启 DSH；AppSecret 通过 Windows 凭据保护加密，只注入子进程。

English:

- Bundled Tencent's official QQ Bot and QR Connector with in-dock QR binding, refresh, cancellation, rebinding, and unbinding.
- Kept the plugin disabled until binding succeeds, then enabled it and restarted DSH automatically; AppSecret is protected by Windows credential encryption and supplied only to the child process.

## 0.1.5 - 2026-08-14

中文：

- 窗口标题栏现在跟随 DSH 的亮色/暗色主题，并让原生 Windows 窗口按钮同步使用匹配的前景与背景色。
- 修复设置等全屏弹窗被自定义标题栏遮住上边界的问题，弹窗统一使用标题栏下方的安全可视区域。
- 修复打包版皮肤中心扫描源码路径和写错配置层的问题；现在从 `~/.dsh/profiles/desktop/node_modules` 发现皮肤，并更新桌面 profile 的 `cordis.patch.yml`。
- 将 `dshmarket` 1.0.3 与 `dsh-plugin-hub` 0.1.0 作为内置桌面插件，并让市场安装目标指向 `desktop` profile。

English:

- Made the custom title bar follow the DSH light/dark theme, including matching native Windows caption colors.
- Kept full-screen dialogs below the custom title bar so their top border and rounded corners are no longer clipped.
- Fixed packaged Skin Center discovery and configuration: skins are read from the desktop profile and switches update that profile's patch file.
- Bundled `dshmarket` 1.0.3 and `dsh-plugin-hub` 0.1.0, with marketplace installs targeting the desktop profile.

## 0.1.4 - 2026-08-14

中文：

- 修复桌宠客户端挂载在已失效会话插槽、导致主页看不到鲸鱼娘的问题，改为使用全局 Shell Overlay。
- 修复 DSH rc.6 设置接口过滤自定义命名空间的问题，Web UI 插件分组现在会显示移动端远程控制、皮肤中心、实时令牌估算、任务看板和宠物五个配置项。
- 重新生成并构建皮肤中心清单，完整展示随桌面版安装的 9 套可选皮肤，并增加运行时、资源与打包回归检查。

English:

- Fixed the whale-girl desktop pet disappearing because its client was attached to a conversation slot no longer rendered by the rc.6 shell; it now uses the root shell overlay.
- Exposed the five bundled Web UI settings namespaces through the rc.6 Host API allowlist, restoring the Remote, Skin Center, Live Stats, Task Board, and Pet cards.
- Regenerated the Skin Center bundle so all nine installed skins are listed, and added runtime, asset, and packaged-payload regression coverage.

## 0.1.3 - 2026-08-14

中文：

- 在所有运行时窗口中明确应用萌化 DeepSeek 图标，Windows 任务栏不再回退到 Electron 默认图标。
- 新增稳定版 GitHub Release 检查、双语更新内容展示、用户确认下载、任务栏下载进度和用户确认重启安装。
- 新增手动检查更新入口，并在发行资产中加入后续自动更新所需的 `latest.yml`。

English:

- Applied the kawaii DeepSeek icon explicitly to every runtime window so the Windows taskbar no longer falls back to the Electron icon.
- Added stable GitHub Release checks, release-note display, user-confirmed downloads, taskbar download progress, and user-confirmed restart installation.
- Added a manual update command and shipped the GitHub `latest.yml` metadata required by future desktop releases.

## 0.1.2 - 2026-08-14

- Replaced the failing Windows native folder-dialog worker with the official DSH in-app directory browser.
- Reduced the Windows release payload by pruning published source, declarations, development material, and non-x64 native artifacts after packaging.
- Replaced the desktop and installer artwork with a cute anthropomorphic DeepSeek whale-girl icon.

## 0.1.1 - 2026-08-14

Natural Windows chrome refinement.

- Replaced the disconnected bright title and menu rows with a 46-pixel deep-sea title surface.
- Preserved native Windows caption buttons, resizing, keyboard menu access, and Snap layouts.
- Added context-aware labels for startup, the original Web surface, and the Extension Dock.
- Added page safe-area handling plus unit and real-runtime Electron verification.

## 0.1.0 - 2026-08-14

Initial Windows desktop release.

- Lossless Electron host for the official DSH Web application.
- Isolated, idempotent `desktop` profile with the complete dsh-web-ui aggregate.
- Managed runtime lifecycle, readiness probes, graceful shutdown, bounded restart, and recovery UI.
- Hardened preload, IPC, navigation, permissions, downloads, logs, and window-state persistence.
- Extension Dock for protected built-ins, transactional registry plugins, and safe skill discovery/import.
- 21 bundled UI plugins with 9 selectable skins, including Miku and Trading, plus the upstream compatibility layer.
- Hermetic DSH rc.6 runtime peer closure, verified from a clean short-path Windows installation.
- Windows x64 NSIS installer, reproducible verification script, and CI/release workflows.
