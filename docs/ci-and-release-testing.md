# CI 分层与三端发版测试流程

本仓库采用**静态 Fail-Fast 前置 + Build-Once 一次打包 + 4 分片并行 E2E** 的分层门禁体系，在不削减任何测试覆盖的前提下，将 PR 反馈与 Windows 发版流水线压缩至 20 分钟级。

## 三层 CI 拓扑

1. **PR 与 main 快速集成（`.github/workflows/desktop-ci.yml`）**
   - `verify`（约 3 分钟）：优先执行 `verify-desktop-version-floor.mjs`、`feature-baseline:check`、`typecheck`、`pnpm test`、`test:scripts`、`dsh-audit:check` 及各类文档/架构清单校验；任何静态、类型或契约错误立刻拦截。
   - `verify` 通过后并行触发：
     - `installer-lifecycle`：Windows NSIS 安装器生命周期回归。
     - `e2e`（`shard: [1, 2, 3, 4]`）：基于 `--shard=<index>/4 --retry-flaky=1` 并行执行核心桌面 E2E 套件，并复用 Playwright Chromium 缓存。

2. **Nightly 夜间全源码回归（`.github/workflows/desktop-nightly.yml`）**
   - 每日定时（UTC 20:00）及支持手动触发，先跑 `verify`，再以 `--source --shard=<index>/4 --retry-flaky=1` 扇出 4 台 Windows Runner 覆盖含源码态专属校验的完整回归，提前暴露上游依赖变更，并保留 QA 回执产物。

3. **三端正式发版（`.github/workflows/desktop-three-platform-release.yml`）**
   - `macos`（arm64）与 `linux`（x64）各在原生 Runner 上完成 `pnpm verify`、打包、产物/Runtime 校验、启动冒烟并缓存 Playwright 浏览器。
   - `windows-build` 只打包并校验一次产物（`pnpm verify` -> `pack:win` -> `pack:verify` -> `verify-office-runtime` -> `pack:smoke` -> 签名/清单校验），上传带有 Runtime 隐藏清单的完整候选包。
   - 并行扇出 5 台 Windows Runner：
     - `windows-setup-upgrade`：在一次性云端 Runner 下载上一稳定版（`5.3.5`）并完成全新安装、覆盖升级与卸载保留验收。
     - `windows-e2e`（`shard: [1, 2, 3, 4]`）：复用同一构建产物并行跑完全量 47 组打包版回归，每片保留独立 QA 与截图证据。
   - `windows` 汇总门禁全绿后接入 `verify-artifacts` 与 `publish` 创建 GitHub Release。
   - 稳定版发布后，按[镜像发布与交接清单](launch/desktop-release-workflow.md#stable-download-mirror)同步及验收官网下载和客户端更新线路。

## 本地定向验证

Windows 本地开发机仅需运行通用源码校验及与改动相关的定向测试，无需在提交前本地串行跑完 47 组弹窗 E2E：

- 快速全仓门禁：`pnpm verify`
- 定向单个 E2E 套件：`node apps/dsh-desktop/scripts/verify-<name>.mjs`
- 按与 CI 相同的加权分片执行：`pnpm desktop:regression:e2e --shard=1/4`
- 查看全部参数说明：`node apps/dsh-desktop/scripts/run-regression-e2e.mjs --help`

### 中转站长对话与断流

构建桌面运行时和插件后，从仓库根目录运行。脚本在新目录下创建独立配置，清空进程继承的常用模型凭据，在测试宿主中只允许回环连接。模型请求走完整的社区插件、官方 SDK 和本机 HTTP 服务。脚本使用合成对话，真实中转站的延迟、计费和可用性需单独验证。

Windows 使用同盘构建环境。每次运行都要指定一个尚不存在的输出目录，避免覆盖已有会话或证据。

```powershell
. ./scripts/use-build-env.ps1
$run = Join-Path $env:TEMP ('relay-' + [guid]::NewGuid().ToString('N'))
pnpm relay:stream:check $run --turns 64 --rounds 3
```

- 默认按桌面重试策略运行，用 6.5 秒的空闲窗口缩短故障复现时间。加上 `--kernel-defaults` 可以验证未配置桌面策略时的内核行为。
- 单独使用 `--native-idle` 可以保留内核原生的 5 分钟空闲窗口。测试先让首段正文停流至超时，再用间隔 37.5 秒的 12 个片段持续输出 7.5 分钟。期间只重复读取会话状态。
- `--desktop <目录>` 可指向已经解包的 `resources/app.asar.unpacked`，使用包内运行时和依赖。窗口层由 `verify-bai-onboarding.mjs` 另行验证。
- `node apps/dsh-desktop/scripts/verify-bai-onboarding.mjs` 使用隔离账户和模拟接口，核对 401 重新授权、403 账户额度不足、500 包装的 Key 限额、429 退避以及断流后的手动重试。按中转站对话请求的客户端编号逐条匹配诊断记录，单独计数标题请求。换账号后记录应清空，查看诊断不能发起推理。
- 检查 `report.json` 中的 `passed`、每轮结束原因、实际收到的完整请求数量和摘要，以及测试工具追加的行数。模型目录、标题和用量查询单独计数。每个场景后还会在原会话继续一轮。
- 默认每轮含 55 个场景。网关完整接收请求后返回 408、499、502、504、520、522、524、598、599 时均只应收到一次原请求。普通 500 仍可按策略恢复，但 500 包裹明确的上游 502、504 或响应体中断时不能重复发送。写入后断流和同一响应回放各需要两次不同的模型请求，每个场景只允许一次工具写入。缺失调用编号时，整批工具都不执行。
- 加上 `--model deepseek-v4.1-flash` 可模拟只提供带版本号模型的目录。默认仍覆盖 `deepseek-flash`。两种模式都只使用本机服务，不依赖付费账户。
- 单独使用 `--context-limits` 覆盖 4 种输出受限情形。合成模型的上下文容量为 262,144，输出上限配置为 250,000，内核会根据对话长度调低实际输出上限。核对每轮的 `outputCap`、已收到的正文或用量，以及下一轮能否正常继续。
- HTTP 200 的流内错误也要核对。先报告正数输出用量再返回空正文或限流错误时不能重发。真正零输出时仍按原策略处理。声明工具调用却没有工具块时应明确报错，不执行工具。
- 切换模型触发自动摘要时，如果中转站已返回部分摘要或请求结果不明，应停止换模型重发。切换失败后原消息留在队列，先确认用量和所选模型再继续。确认后核对主请求只出现一次。兼容层的 `model-retry-guard.spec.ts` 和 `recovery.spec.ts` 分别覆盖模型切换和队列恢复。

普通策略下，部分输出后的断流和送达情况不明的超时应当保留原错误且停止重发。明确拒绝、连接建立失败和完整空回复仍遵循原策略。显式 `always` 在首次输出前保留自身策略。手动重试会发出新请求，测试应核对原会话和此前工具操作。

项目切换的回归沿用 `test:directory-picker:e2e`。测试在临时目录建立工作区，检查最近列表、按键展开、全量搜索与原生目录选择。运行时无需复制仓库或使用真实工作区。

## 加权分片与 Flaky 重试策略

- **加权分片（`apps/dsh-desktop/scripts/regression-e2e-shards.mjs`）**：依据历史实测耗时采用 LPT（最长耗时优先）装箱算法将套件均分到 4 个分片，并保持各分片内部原有顺序稳定。
- **Flaky 重试边界**：仅在 CI 工作流显式传入 `--retry-flaky=1`，对偶发基础设施抖动允许单套件自动重试一次，并将重试后通过的用例记录在验收回执 JSON 的 `flakySuites` 字段中；**禁止在本地忽略失败或删改断言来掩盖必现回归**。

## 保护流水线结构的契约单测

以下测试在 `pnpm verify` / `pnpm desktop:test` 阶段锁定工作流约束，修改工作流或分片逻辑时必须同步保持通过：

- [three-platform-release-workflow.test.mjs](../apps/dsh-desktop/test/three-platform-release-workflow.test.mjs)
- [native-fixture-storage.test.mjs](../apps/dsh-desktop/test/native-fixture-storage.test.mjs)
- [regression-e2e-shards.test.mjs](../apps/dsh-desktop/test/regression-e2e-shards.test.mjs)
