# dsh-win-control

English | [中文](README.zh.md)

## What it does

Integrates Windows UI Automation desktop control (`CursorTouch/Windows-MCP`) through DeepSeek Harness's native `@deepseek-ai/dsh-mcp-client` bridge, with per-session authorization, lazy tool schema reveal, domestic PyPI mirror speed probing, and live UIA/DPI diagnostics.

Saving updates the session settings immediately. If the bridge profile cannot sync, the settings panel keeps the saved values and offers **Retry sync**. Only the managed YAML block is replaced. Links must resolve to a regular file inside the active profile directory.

On Windows, if replacement needs a backup, publication and recovery both leave a concurrently created destination intact. The panel identifies a retained backup. A missing patch with a retained backup requires recovery before creating a fresh patch. First creation uses an exclusive copy on filesystems without hard links. Other processes may see that copy before it finishes. Normal replacement checks the previous bytes before renaming. External editors do not share a compare-and-swap lock with the Host.

## Attribution

Architectural design creatively adapted from [`helloHub1212/dsh-windows-mcp`](https://github.com/helloHub1212/dsh-windows-mcp) (MIT License) for first-party integration in DeepSeek Harness Community Desktop.
