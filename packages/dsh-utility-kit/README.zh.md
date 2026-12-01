# DeepSeek Harness Desktop 本地实用工具

[English](README.md) | 中文

在拥有当前工作区的本地对话中使用 `utility_kit`。结果以文件形式随对话返回。需要把文件留在工作区时，将 `destination` 指向上级目录已存在的新目录。解压必填 `destination`。输入路径相对于当前工作区。

| 操作 | 输入与交付 |
| --- | --- |
| `zip` | 用 `paths` 选择文件和目录，导出标准 ZIP。 |
| `unzip` | 用 `path` 选择 ZIP，填写解压目录。工具自动识别 UTF-8 和传统中文文件名，也可指定 GB18030 或 CP437。 |
| `zip-split` / `zip-join` | 拆分为分卷和 SHA-256 清单 `volumes.json`，用同目录的清单与全部分卷还原原始 ZIP。 |
| `epub` | 按书名、章节标题和正文生成含 XHTML 章节的 EPUB 3。 |
| `ics` | 生成日程，支持全天日期和带 UTC 偏移的时间。全天活动使用排他结束日期。 |
| `qr-generate` / `qr-recognize` | 文字生成 PNG。识别本地 PNG 或 JPEG 后交付 JSON 文件。 |
| `skill-draft` | 根据名称、描述和 Markdown 正文生成 `<name>/SKILL.md` 草稿。 |

归档上限为 128 个条目和 32 MiB 未压缩内容。分卷范围为 1 至 16 MiB。二维码识别上限为 8 MiB 和 1,200 万像素。工具拒绝归档链接、加密归档、路径穿越和同名覆盖。解析 Worker 按需启动，同时处理一个任务，空闲 10 秒后退出。

插件用官方 SDK 连接工具、会话、工作区、沙箱和附件服务，并通过 `dsh-user-scope` 校验所有权。Cordis 插件 ID 为 `utility-kit`。
