# dsh-win-control

English | [中文](README.zh.md)

## What it does

Integrates Windows UI Automation desktop control (`CursorTouch/Windows-MCP`) through DeepSeek Harness's native `@deepseek-ai/dsh-mcp-client` bridge, with per-session authorization, lazy tool schema reveal, domestic PyPI mirror speed probing, and live UIA/DPI diagnostics.

Saving updates the session settings immediately. If the bridge profile cannot sync, the settings panel keeps the saved values and offers **Retry sync**. Only the managed YAML block is replaced. Links must resolve to a regular file inside the active profile directory.

## Attribution

Architectural design creatively adapted from [`helloHub1212/dsh-windows-mcp`](https://github.com/helloHub1212/dsh-windows-mcp) (MIT License) for first-party integration in DeepSeek Harness Community Desktop.
