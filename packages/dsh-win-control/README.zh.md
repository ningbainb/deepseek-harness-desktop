# dsh-win-control

[English](README.md) | 中文

## 能力

通过 DeepSeek Harness 原生 `@deepseek-ai/dsh-mcp-client` 桥接挂载 Windows UI Automation 桌面操控（`CursorTouch/Windows-MCP`），提供按会话隔离的授权胶囊开关、上下文按需展开工具、国内 PyPI 镜像测速一键部署以及 UIA/DPI 在线诊断。

保存设置后，会话工具权限立即更新。桥接配置同步失败时，设置面板保留已保存的值，可点击**重试同步**。写入只替换托管的 YAML 区块。配置文件链接须指向当前配置目录内的普通文件。

## 致谢与来源

架构思路借鉴并创造性转化自 [`helloHub1212/dsh-windows-mcp`](https://github.com/helloHub1212/dsh-windows-mcp)（MIT 协议），深度融入 DeepSeek Harness 社区桌面版。
