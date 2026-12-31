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

## Pick up where you left off

Halfway through a quarterly sales review, you leave yourself a note to check regional totals. The next morning, open the task on your home screen and follow the link to the last conversation. The figures and your earlier questions are right there.

| What you need | How to do it |
| --- | --- |
| Find an unfinished message | Press <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>Command</kbd> + <kbd>K</kbd> on macOS. Search drafts by project or conversation. |
| Reopen yesterday's workspace | Restore your previous work to bring back the project, conversation and tabs. |
| Compare two approaches | Branch from a question or a completed reply. The original conversation and draft stay intact, and your question is never resent automatically. |
| Clean up the sidebar | Group conversations by project. The workspace picker lists projects inactive for 30 days separately, leaving files and history in place. |

<details>
<summary>See drafts and workspace recovery</summary>

![Drafts in quick search](website/assets/desktop-9.0.0-drafts.png)

![Restoring the previous workspace](website/assets/desktop-9.0.0-previous-work.png)

</details>

## Download and install

Use the [download mirror](https://1521003.xyz/#download) if GitHub is slow, or choose a 9.0.0 release asset below.

| Platform | Installer | Installation and updates |
| --- | --- | --- |
| Windows x64 | [Download EXE](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-Setup-9.0.0-x64.exe) | Includes the runtime and Git. Choose **Check for Updates** in the **Help** menu. The app selects a download source automatically. |
| macOS Apple Silicon | [Download DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.dmg) or [ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.zip) | Unsigned, unnotarized preview. Update manually. Read the [macOS guide](docs/macos-preview.md) first. |
| Linux x64 | [Download DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-amd64.deb) | Preview. Install and update with your system package manager. See the [Linux guide](docs/linux-preview.md). |

[Checksums](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/SHA256SUMS.txt) · [Signing status](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/release-manifest.json) · [Build results](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/52249876372) · [Upgrades and rollback](docs/upgrade-and-rollback.md)

## Try it with your own project

1. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> (<kbd>Command</kbd> + <kbd>K</kbd> on macOS) to open quick search, find the model settings and press Enter. Sign in to bai or connect an existing model provider. Your provider's rates apply.
2. Choose a project folder. Use Office mode for documents and spreadsheets or Professional mode for code, diffs and terminal commands.
3. Start a conversation with this prompt. Review the answer before deciding what to change.

> Read this folder without making changes. Summarize the project in three sentences, then suggest three files I should read first and explain why.

### Beyond the first conversation

- **Documents and code** Read Word, Excel, PowerPoint and PDF files. Preview files beside your chat and inspect Git history and diffs.
- **Assistants and skills** Manage plugins and Skills in the Dock, use Agent Team to share work between assistants and track model usage.
- **Recurring tasks** Save a workflow as a template. Schedule tasks on the board and review results from previous runs.
- **Remote access** Connect to a development environment over SSH. Pair a phone on a trusted private network to read and reply to chats, or connect a QQ Bot.

## Data and privacy

Online models may receive relevant messages and file contents. Official community builds enable anonymous product analytics by default. You can turn this off separately under **Privacy & Security**. See the [privacy policy](PRIVACY.md) and [security reporting guide](SECURITY.md).

## Community and development

[Join QQ Group 2, 1129522514](https://qm.qq.com/q/9hrcdaEYPC) to exchange tips. To [report a bug](https://github.com/ningbainb/deepseek-harness-desktop/issues), include your operating system, app version and steps to reproduce it. Remove credentials and personal information first.

- **Explore** [Desktop guide](docs/desktop.md) · [All releases](https://github.com/ningbainb/deepseek-harness-desktop/releases) · [Changelog](CHANGELOG.md)
- **Contribute** [Contributing guide](CONTRIBUTING.md) · [Build on Windows](docs/windows-e-build-environment.md) · [Develop plugins](docs/plugins.md) · [Release workflow](docs/launch/desktop-release-workflow.md)
- **Support** [Compatibility](docs/compatibility-policy.md) · [Runtime support](docs/runtime-support-policy.md) · [Star history](https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date)

Desktop 9.0.0 ships with [DSH 0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1). See the [desktop manifest](apps/dsh-desktop/package.json) for the version pinned in source.

Maintained by **ningbai牛逼** and licensed under [BSD-3-Clause](LICENSE). Third-party components retain their original licenses and credits. See [NOTICE](NOTICE.md).

[Support development on Afdian](https://www.ifdian.net/a/ningbai) · [Sponsorship QR code](website/assets/afdian-qr.svg) · [LINUX DO](https://linux.do)
