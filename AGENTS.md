# dsh-web-ui — 仓库规则

日常开发先查 `git status`，优先复用当前工作树。查旧版用 `git show`。

## 默认按改动范围测试，节省 Token

先看本次差异和直接受影响的调用方，选择能验证用户目标的最小测试范围。日常迭代默认单 Agent，不例行跑全仓测试、全套桌面回归或打包。

- 纯文档或注释只检查差异、格式和涉及的链接或命令。文案、样式只验证受影响界面和交互。
- 单个插件或局部修复只构建受影响包，跑相关单测和必要的真实操作。修 bug 先复现，再用同一场景验修复。
- 共享接口、权限、存储、插件挂载或公共样式变动，补测直接调用方、动态挂载的插件和相关关键流程。影响范围不明时再扩大验证。
- 核心功能、内核升级或影响全局的改动，先局部验证，候选改动稳定后再按仓库要求完成基线和完整桌面回归。正式发布必须通过完整发布测试及三端原生验收。用户明确要求全测时按要求执行。

完整日志保存在本地，成功只报范围、结果和耗时。失败先读首个相关错误、文件行号和必要上下文，按需展开。先复测失败项和受修复影响的用例。中断后核对代码、依赖、环境和参数，复用仍有效的通过记录，补跑缺失或失效的部分。说明未测范围、重试和分片情况，禁止把局部结果当成全量通过。

## 插件开发边界

- 官方 DSH 源码 checkout 只读。插件仅通过 `cordis.patch.yml` 和 profile 挂载。类型从各包 `devDependencies` 中的官方 `@deepseek-ai/*` npm SDK 解析，使用 node_modules。tsconfig 的 extends、paths、references 不得指向源码 checkout。统一引用 `shared/tsdown.client.ts`，禁止在包内复制。
- 项目 .npmrc 只保留 `@deepseek-ai:registry=https://registry.npmjs.org/`。如需认证，仅在用户级 ~/.npmrc 引用环境变量 `NPM_TOKEN`，不提交令牌。详见 [插件指南](docs/plugins.md)。
- 新包目录用 `packages/dsh-*`，自有非皮肤包用 `@ningbainb`，保留 `packages/nbfast` 的产品名 `@ningbainb/nbfast`。历史别名见 `packages/dsh-ningbainbdsh/workspace-aliases.json`。皮肤及外部发行包沿用实际身份。官方 scope 仅用于官方包。

## 功能保全与交付

- 除非用户或任务书面明确要求，保留所有 UI 入口与控件、插件及挂载、配置、兼容行为、本地隔离和公开 API。核对 `feature-baseline.json`、`aggregate.yml`、`cordis.patch.yml` 和桌面依赖。
- 核心功能变动同步更新 `scripts/feature-baseline.json`，通过 `pnpm feature-baseline:check` 和 `pnpm desktop:regression:e2e`。修复失败原因，禁止删测、弱化断言或跳过失败用例。
- 全仓文件、脚本输出、提交信息禁用 emoji，包括变体选择符、ZWJ 序列、区域指示符及装饰符号。提交前扫描差异。

## 三端测试与打包边界

- Windows 本地先点源 `scripts/use-build-env.ps1`，使用同盘构建缓存。仅执行通用检查、Windows 测试、打包及真实安装验收。见 [Windows 本地环境](docs/windows-e-build-environment.md)。
- macOS arm64 与 Linux x64 分别在原生 GitHub Actions 的 `macos-preview.yml`、`linux-preview.yml` 或 `desktop-three-platform-release.yml` 验收，以测试、打包、产物校验与启动冒烟的日志和产物为准。Linux 还需沙箱和 Xvfb。不得拿静态检查、WSL、容器或交叉打包代替原生验证。失败后修复并重跑原生任务。
- 正式三端发布须通过完整发布测试、三个原生任务及 Release 资产校验。任何平台失败不得创建或宣称部分正式发布。见 [CI 与发布测试](docs/ci-and-release-testing.md)。
- 推送前核对远程、分支和待推送提交。允许推送至公开仓库 `https://github.com/ningbainb/deepseek-harness-desktop.git` 的 `main`，其他目标先请维护者确认。保持仓库可见性。npm 发布前由维护者确认动作、版本和 registry。
