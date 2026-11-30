# DeepSeek Harness Desktop 5.7.0

## 中文

这份说明对应 Windows x64 社区本地测试版。隐私胶囊位于拓展坞，完整设置位于「隐私与安全」。

### 本次亮点

- 从隐私胶囊查看实际出站域名、最近拦截及自检结果。设置中可分别调整官方遥测、社区匿名统计和匿名标识策略。
- 发送草稿时发现疑似密钥，可返回编辑、用占位符替换或原样发送。工具请求读取 SSH 私钥或环境配置等受保护路径时，用户可拒绝或单次放行。
- 环境变量防火墙显示隐藏的键名，并支持添加例外。可按需为遵循代理设置的 Shell 和 MCP 子进程开启出站域名白名单。
- 鼠标侧键可在工作台内前进、后退，到达边界时留在当前窗口。SSH 支持 OpenSSH 配置、已知主机与首次连接指纹确认。
- 会话标题旁的主机图标打开主机列表。输入框的发送菜单可切换插话、排队或旁问。消息下方的分享图标可预览脱敏时间轴并保存。
- 桌面和手机共用消息排队、插话与旁问。任务动态、跨设备审批、桌宠提醒及脱敏分享与只读回放接入现有会话。旁问遵循当前隐私策略。更多入口见[工作台说明](../architecture/agent-workbench-upgrade.md)。

### 验证

Windows 源码 Electron 测试确认，两次发往本地模拟 DeepSeek 服务的请求均省略会话记录和插件包清单字段，遥测收集器收到零个外发连接。真实 MCP 子进程也验证了开启代理后的域名放行、拒绝和关闭后的直连恢复。

### 下载与校验

本轮使用本机生成的 Windows x64 解包目录。桌面测试版通过独立程序目录原地更新。部署校验比对程序与归档文件，并核对更新前后 `test-data` 内容摘要。公开安装包和版本信息以已发布的发行页为准。

### 说明

本地验收覆盖 Windows。macOS 与 Linux 的状态以各自原生工作流为准。子进程域名白名单依赖程序遵循 HTTP 代理环境变量。

## English

These notes cover the local Windows x64 community test build. Open the privacy badge in the dock for a quick status check. The full controls are under Privacy & Security.

### Highlights

- Review outbound domains, recent blocks, and self-check results. Configure official telemetry, community statistics, and the anonymous identifier separately.
- When a draft contains a possible secret, edit it, replace the matched text, or send the original. When a tool requests a protected SSH key or environment file, deny the read or grant access once.
- Inspect the names of hidden environment variables and add exceptions. Enable the optional domain allowlist for shell and MCP subprocesses that support HTTP proxy settings.
- Mouse Back and Forward stay within the workbench. SSH reads OpenSSH host settings and checks trusted fingerprints on connection and reconnect.
- Open the host list from the monitor icon beside the session title. Choose delivery or side questions from the composer menu. The share icon beneath an answer opens its redacted timeline for preview and export.
- Desktop and mobile share queue, steer and side-question actions. View task activity, review approvals across devices, open the companion, or export a redacted read-only conversation. Side questions follow the active privacy policy. See the [workbench guide](../architecture/agent-workbench-upgrade.md).

### Verification

Windows source Electron tests sent two requests to a local mock DeepSeek service. Both omitted the session log and plugin inventory fields. The telemetry collector received zero outbound connections. A real MCP subprocess verified allowed and denied domains while the proxy was enabled and resumed direct access after it was disabled.

### Download and verification

The local build uses an unpacked Windows x64 application directory. Staging replaces the application directory and compares application files and archive hashes. A content digest verifies that existing `test-data` matches its state before staging. Published release pages list the publicly available installers.

### Notice

Local acceptance covers Windows. The native macOS and Linux workflows record results for their respective platforms. The subprocess domain allowlist applies to programs that honor HTTP proxy environment variables.
