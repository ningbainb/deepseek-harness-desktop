# DeepSeek Harness Desktop local file tools

English | [中文](README.zh.md)

Use `utility_kit` in a local conversation that owns the current workspace. Files are attached to the conversation. To also save files in the workspace, specify a new `destination` directory with an existing parent. Extraction requires a destination. Input paths are relative to the current workspace.

| Operation | Inputs and outputs |
| --- | --- |
| `zip` | Select files and directories with `paths` to create a standard ZIP. |
| `unzip` | Select a ZIP with `path` and specify a destination. The tool detects UTF-8 and legacy Chinese filenames or accepts GB18030 or CP437 explicitly. |
| `zip-split` / `zip-join` | Split an archive into volumes with a SHA-256 `volumes.json` manifest. Join the archive using the manifest and all volumes in the same directory. |
| `epub` | Generate an EPUB 3 with XHTML chapters from a book title and chapter text. |
| `ics` | Generate calendar events with all-day dates or times carrying a UTC offset. All-day end dates are exclusive. |
| `qr-generate` / `qr-recognize` | Generate a PNG from text or decode a local PNG or JPEG into a JSON file. |
| `skill-draft` | Generate a `<name>/SKILL.md` draft from a name, description and Markdown instructions. |

Archives support up to 128 entries and 32 MiB of uncompressed content. Volumes range from 1 to 16 MiB. QR recognition accepts up to 8 MiB and 12 million pixels. The tool rejects archive links, encrypted archives, traversal paths and existing output names. The parser Worker starts on demand, handles one job at a time and exits after 10 seconds of inactivity.

The plugin uses the official SDK for tools, sessions, workspaces, sandbox policy and attachments, and verifies ownership through `dsh-user-scope`. Its Cordis plugin ID is `utility-kit`.
