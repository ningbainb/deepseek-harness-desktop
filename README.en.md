<p align="center">
  <strong><a href="https://qm.qq.com/q/9hrcdaEYPC">Join QQ Group 2</a> <code>1129522514</code></strong> · <a href="website/assets/qq-group-1129522514.jpg">QR code</a><br>
  Setup and plugin help in Chinese
</p>

<h1 align="center"><img src="docs/brand/app-icon.png" width="40" alt=""> DeepSeek Harness Desktop</h1>

<p align="center">
  <strong>Keep your AI conversations, project files and tasks in one desktop workspace.</strong><br>
  An open-source community app built on <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a><br>Windows · macOS · Linux
</p>

<p align="center">
  <strong><a href="https://1521003.xyz/#download">Download 9.0.0</a></strong> · <a href="https://github.com/ningbainb/deepseek-harness-desktop/releases/latest">GitHub</a> · <a href="https://1521003.xyz/">Website</a> · <a href="README.md">中文</a>
</p>

![The work home screen with a quarterly sales review, a handoff note, a link to the last conversation and a task board](website/assets/desktop-9.0.0-work-home.webp)

*Windows screenshot · [Sample data](website/assets/desktop-9.0.0-preview-provenance.json) · [What’s new in 9.0.0](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v9.0.0)*

[Models](#model-collaboration) · [Office](#documents-and-spreadsheets) · [Code & Git](#code-and-git) · [Automation](#task-automation) · [Memory](#memory-and-search) · [Skills & control](#plugins-and-computer-control) · [Remote access](#mobile-and-remote-access) · [Themes & pets](#themes-and-desktop-pets)

## Pick up where you left off

Halfway through a quarterly sales review, you leave yourself a note to check regional totals. The next morning, open the task on your home screen and follow the link to the last conversation. The figures and your earlier questions are right there.

| What you need | How to do it |
| --- | --- |
| Find an unfinished message | Press <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>Command</kbd> + <kbd>K</kbd> on macOS. Search drafts by project or conversation. |
| Reopen yesterday's workspace | Restore your previous work to bring back the project, conversation and tabs. |
| Compare two approaches | Branch from a question or a completed reply. The original conversation and draft stay intact, and your question is never resent automatically. |
| Clean up the sidebar | Group conversations by project. The workspace picker lists projects inactive for 30 days separately, leaving files and history in place. |

**Long conversations** Desktop 9.0 reduces duplicate requests after interruptions or timeouts. Concurrent windows share a single check for the same external assistant. Plugins are checked for compatibility before activation, and a failed settings page leaves other pages available.

<details>
<summary>See drafts and workspace recovery</summary>

[![Drafts in quick search](website/assets/desktop-9.0.0-drafts.png)](website/assets/desktop-9.0.0-drafts.png)

[![Restoring the previous workspace](website/assets/desktop-9.0.0-previous-work.png)](website/assets/desktop-9.0.0-previous-work.png)

</details>

## Download and install

Use the [download mirror](https://1521003.xyz/#download) if GitHub is slow, or choose a 9.0.0 release asset below.

| Platform | Installer | Installation and updates |
| --- | --- | --- |
| Windows x64 | [Download EXE](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-Setup-9.0.0-x64.exe) | Includes DSH, Node.js, pnpm and Git. Choose **Check for Updates** in the **Help** menu. The app selects a download source automatically. |
| macOS Apple Silicon | [Download DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.dmg) or [ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.zip) | Unsigned, unnotarized preview. Update manually. Read the [macOS guide](docs/macos-preview.md) first. |
| Linux x64 | [Download DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-amd64.deb) | Preview. Install and update with your system package manager. See the [Linux guide](docs/linux-preview.md). |

[Checksums](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/SHA256SUMS.txt) · [Signing status](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/release-manifest.json) · [Build results](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/52249876372) · [Upgrades and rollback](docs/upgrade-and-rollback.md)

Windows defaults to the Stable channel. You can opt into Beta. Save your work before choosing **Restart and Install**.

## Try it with your own project

1. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> (<kbd>Command</kbd> + <kbd>K</kbd> on macOS) to open quick search, find the model settings and press Enter. Sign in to bai or connect an existing model provider. Your provider's rates apply.
2. Choose a project folder. Use Office mode for documents and spreadsheets or Professional mode for code, diffs and terminal commands.
3. Start a conversation with this prompt. Review the answer before deciding what to change.

> Read this folder without making changes. Summarize the project in three sentences, then suggest three files I should read first and explain why.

## Explore the features

*The screenshots below show earlier Windows and mobile interfaces. Open a gallery and select a screenshot for the full image.*

### Model collaboration

**Give several assistants different jobs, or ask them to challenge each other's answers.**

- **Model Council** Type `/council deep What risks are missing from this rollout plan?` in a chat. Models answer independently, review and rank anonymized responses, then a chair synthesizes the findings. Use `quick` for a direct synthesis or `debate` for opposing arguments. [Council guide](packages/dsh-council/README.md)
- **Agent Team and Value Mode** Assign research, implementation and review to separate roles. A lead model can also delegate repetitive work to a less expensive model and check the results. The two modes work together.
- **Local assistants** Use `/acp` to open a configured Codex, OpenCode or Gemini (Antigravity CLI) assistant. Switch per conversation or work side by side in the right panel. [Connect an assistant](docs/acp-and-antigravity.md)
- **Model selection** Use bai, a third-party API or a ChatGPT sign-in for eligible Codex models. Pin favorites and choose from the reasoning levels each model supports. Council and team runs can make multiple billable requests.

<details>
<summary>See collaboration and provider settings · Windows 5.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-5.0.0-collaboration.webp"><img src="website/assets/desktop-5.0.0-collaboration.webp" width="48%" alt="Agent Team and Value Mode"></a>
  <a href="website/assets/desktop-5.0.0-bai-models.webp"><img src="website/assets/desktop-5.0.0-bai-models.webp" width="48%" alt="Model and provider settings"></a>
</p>

</details>

### Documents and spreadsheets

**Turn scanned pages into editable Word documents and compare figures in Excel.** Select PDF pages or images and check which vision provider will receive them before approving transcription. The app can also read Word, Excel, PowerPoint, PDF and authorized web pages.

> Try adding three quotes to a project. Ask for a spreadsheet comparing items, unit prices and delivery dates. Leave missing values blank and flag anything that needs manual review.

- **File organization** Preview the proposed folders and moves before applying them. Keep the operation log to undo the changes. [Document tools](packages/dsh-doc-ingest/README.md)
- **Interactive tools** Render Mermaid diagrams locally and export SVG or PNG. Use MCP Apps in a conversation and pin frequently used private apps to the sidebar. [Charts and apps](packages/dsh-chat-artifacts/README.md)

### Code and Git

**Preview a proposed edit, inspect the diff, then restore just the files you need.**

- **Project import** Discover Claude Code and Codex projects and conversations in read-only mode. Review the import before proceeding. Historical tool calls are never replayed.
- **Batch edits and costs** [nbfast](packages/nbfast/README.md) batches file reads, previews targeted edits and reports savings below the composer. Inspect input and output tokens, cache hits, context usage, latency, rolling one-second throughput and any provider-reported balance and costs.
- **Files and Git** Preview Markdown, HTML, code, CSV, images, PDFs and Office files in a split view. Stage, unstage or discard changes and trace commits in the branch graph. On Windows, choose PowerShell, PowerShell 7, CMD or WSL.
- **Per-turn checkpoints** Open the changes under a reply to compare files side by side. Preview and restore one file or a whole turn. You can undo a restore, and checkpoints stay separate from Git history. [What checkpoints cover](packages/dsh-checkpoints/README.md)

<details>
<summary>See the file panel, Git graph, import preview and usage dashboard · Windows 3.2.0</summary>

<p align="center">
  <a href="docs/screenshots/19-right-panel.png"><img src="docs/screenshots/19-right-panel.png" width="48%" alt="File preview and Git changes"></a>
  <a href="docs/screenshots/04-git-graph.png"><img src="docs/screenshots/04-git-graph.png" width="48%" alt="Branches and commits"></a>
  <a href="docs/screenshots/3.2.0-project-import-preview.webp"><img src="docs/screenshots/3.2.0-project-import-preview.webp" width="48%" alt="Project import preview"></a>
  <a href="docs/screenshots/3.2.0-usage-dashboard.webp"><img src="docs/screenshots/3.2.0-usage-dashboard.webp" width="48%" alt="Model usage and cache hits"></a>
</p>

</details>

### Task automation

**Schedule a Friday project update or generate a summary whenever a report arrives in a folder.**

- **Pilot workflows** Start a task on a schedule, a directory change or a web page update. Set approval rules, request limits and retries for each task. Save a recurring workflow as a template.
- **Task board and inbox** Delegate tasks to an assistant, track progress and inspect run history and supporting evidence. Review pending approvals from multiple conversations in the AI inbox.
- **Background runs** Enable personal schedules and background processing as needed. Keep the app in the system tray and get desktop, Feishu, DingTalk or WeCom notifications.

<details>
<summary>See workflows, task drafts and schedules · Windows 7.0.0 / 8.0.2</summary>

<p align="center">
  <a href="website/assets/desktop-7.0.0-pilot-workflow.webp"><img src="website/assets/desktop-7.0.0-pilot-workflow.webp" width="48%" alt="Pilot triggers and approvals"></a>
  <a href="website/assets/desktop-8.0.2-task-draft.webp"><img src="website/assets/desktop-8.0.2-task-draft.webp" width="48%" alt="Task draft"></a>
  <a href="docs/screenshots/09-task-board.png"><img src="docs/screenshots/09-task-board.png" width="48%" alt="Task board"></a>
  <a href="docs/screenshots/10-task-board-detail-cron.png"><img src="docs/screenshots/10-task-board-detail-cron.png" width="48%" alt="Recurring schedule"></a>
</p>

</details>

### Memory and search

**Save project conventions once and see where an answer drew on them.** Confirm, edit or remove local memories in the Dock. Enable recall for conversations and expand a reuse note to inspect its source and summary.

- **Local search** Jump back to past conversations or search material added to the local knowledge base. [Indexing scope](packages/dsh-local-search/README.md)
- **Growth reports** Choose which sources can be reviewed under personal preferences. Inspect reports and suggestions before accepting them. Encrypted conversation backup and sync are also available.

<details>
<summary>See growth reports and memory controls · Windows 7.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-7.0.0-growth-center.webp"><img src="website/assets/desktop-7.0.0-growth-center.webp" width="48%" alt="Local growth reports"></a>
  <a href="website/assets/desktop-7.0.0-memory-management.webp"><img src="website/assets/desktop-7.0.0-memory-management.webp" width="48%" alt="Local memory and sources"></a>
</p>

</details>

### Plugins and computer control

**Turn a routine into a Skill, then watch your assistant work in a visible window.**

- **Skills and plugins** Search and insert Skills from the composer. The Skills catalog identifies project `.dsh/skills`, personal DSH and Agents Skills sources. Discover community bundles in the Dock and manage them in a separate desktop profile.
- **Browser Use** Research or fill out forms in a visible, isolated browser. Clicks, typing, uploads and downloads require approval.
- **Computer Use** On supported systems, inspect windows and screenshots and approve mouse and keyboard actions individually. Manage browser and desktop controls separately.

<details>
<summary>See plugin discovery, Skills and the control center · Windows 5.6.0 / 5.0.0</summary>

<p align="center">
  <a href="website/assets/desktop-5.6.0-dock.webp"><img src="website/assets/desktop-5.6.0-dock.webp" width="48%" alt="Dock and plugin discovery"></a>
  <a href="website/assets/desktop-5.0.0-skills.webp"><img src="website/assets/desktop-5.0.0-skills.webp" width="48%" alt="Skills in the composer"></a>
  <a href="website/assets/desktop-5.6.0-control-center.webp"><img src="website/assets/desktop-5.6.0-control-center.webp" width="88%" alt="Browser and computer controls"></a>
</p>

</details>

### Mobile and remote access

**Leave a task running on your computer, check it from your phone and ask a follow-up.**

- **Phone pairing** Scan the QR code on a trusted private network. Browse workspaces, start chats, send and receive messages, switch models and adjust reasoning effort. Revoke a paired device when finished. A tunnel is optional for access across networks. [Pairing and access](docs/desktop.md#local-lan-mobile-access)
- **SSH** Import hosts from `~/.ssh/config`, use the web terminal, transfer files with SFTP, forward local ports or run tasks on multiple hosts. Assistants can use configured connections.
- **QQ Bot** Scan a code in the Dock to connect QQ direct messages and group conversations to your desktop workspace.

<details>
<summary>See mobile projects, conversations, chat and model selection · Earlier interface</summary>

<p align="center">
  <a href="docs/screenshots/20-mobile-workspaces.png"><img src="docs/screenshots/20-mobile-workspaces.png" width="23%" alt="Phone workspace"></a>
  <a href="docs/screenshots/21-mobile-sessions.png"><img src="docs/screenshots/21-mobile-sessions.png" width="23%" alt="Mobile conversations"></a>
  <a href="docs/screenshots/22-mobile-chat.png"><img src="docs/screenshots/22-mobile-chat.png" width="23%" alt="Mobile chat"></a>
  <a href="docs/screenshots/23-mobile-model-sheet.png"><img src="docs/screenshots/23-mobile-model-sheet.png" width="23%" alt="Mobile model picker"></a>
</p>

</details>

### Themes and desktop pets

**Preview a familiar Windows XP look or switch to Whale Song in dark mode.** Other options include Harbor, block worlds, Blue Fantasy, Hatsune Miku, Trading Terminal and retro QQ.

- **Desktop companions** The whale companion changes animations as the assistant thinks, works, waits or finishes. Rename, drag or hide it. Explore the whale collection, wardrobe and 3D studio, or enable the Dafeiyu companion.
- **Particle whale** Enable the full-window particle theme. It adapts to typing, dialogs, background activity and reduced-motion settings. Separate windows and project panels remember their layout.

<details>
<summary>See the pets, Skin Center and theme gallery · Earlier interface</summary>

<p align="center">
  <a href="docs/screenshots/03-settings-skin-center.png"><img src="docs/screenshots/03-settings-skin-center.png" width="48%" alt="Skin Center"></a>
  <a href="docs/screenshots/11-pet-new-chat.png"><img src="docs/screenshots/11-pet-new-chat.png" width="48%" alt="Start a chat from the desktop pet"></a>
  <a href="docs/screenshots/12-pet-panel.png"><img src="docs/screenshots/12-pet-panel.png" width="48%" alt="Whale companion controls"></a>
  <a href="docs/screenshots/24-skin-whale-song-light.png"><img src="docs/screenshots/24-skin-whale-song-light.png" width="48%" alt="Whale Song theme"></a>
  <a href="docs/screenshots/16-skin-xp-light.png"><img src="docs/screenshots/16-skin-xp-light.png" width="48%" alt="Windows XP theme"></a>
  <a href="docs/screenshots/29-skin-qq2006-dark.png"><img src="docs/screenshots/29-skin-qq2006-dark.png" width="48%" alt="Retro QQ theme"></a>
</p>

</details>

## Data and privacy

Online models may receive relevant messages and file contents. Official community builds enable anonymous product analytics by default. You can turn this off separately under **Privacy & Security**. See the [privacy policy](PRIVACY.md) and [security reporting guide](SECURITY.md).

## Community and development

[Join QQ Group 2, 1129522514](https://qm.qq.com/q/9hrcdaEYPC) to exchange tips. To [report a bug](https://github.com/ningbainb/deepseek-harness-desktop/issues), include your operating system, app version and steps to reproduce it. Remove credentials and personal information first.

- **Explore** [Desktop guide](docs/desktop.md) · [All releases](https://github.com/ningbainb/deepseek-harness-desktop/releases) · [Changelog](CHANGELOG.md)
- **Contribute** [Contributing guide](CONTRIBUTING.md) · [Build on Windows](docs/windows-e-build-environment.md) · [Develop plugins](docs/plugins.md) · [Release workflow](docs/launch/desktop-release-workflow.md)
- **Support** [Compatibility](docs/compatibility-policy.md) · [Runtime support](docs/runtime-support-policy.md) · [Star history](https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date)

**Runtime**  The source tree targets [DSH 0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2), a release candidate. The published Desktop 9.0.0 ships with 0.4.0-alpha.1. See the [desktop manifest](apps/dsh-desktop/package.json) for the pinned dependencies.

Maintained by **ningbai牛逼** and licensed under [BSD-3-Clause](LICENSE). Third-party components retain their original licenses and credits. See [NOTICE](NOTICE.md).

[Support development on Afdian](https://www.ifdian.net/a/ningbai) · [Sponsorship QR code](website/assets/afdian-qr.svg) · [LINUX DO](https://linux.do)
