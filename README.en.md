# DeepSeek Harness Desktop

<p align="center"><img src="docs/brand/app-icon.png" width="160" alt="DeepSeek Harness Desktop application icon"></p>

[中文](README.md) | English

DeepSeek Harness Desktop is a community-maintained, open-source workspace built on official DSH for chats, projects, plugins and automated tasks.

**ningbainb 8.0.4 stable release** · Adds live Windows system proxy support for bai relay sign-in and runtime requests, surfaces actionable sign-in error codes, and detects Privacy Shield strict offline mode. [Read the release notes](docs/launch/release-notes.md)

**Development preview**  This branch adapts Desktop 8.0.4 to [DSH 0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1). See the [desktop manifest](apps/dsh-desktop/package.json) for the pinned dependencies. The stable 8.0.4 downloads below still use DSH `0.3.0-rc.2`.

[Accelerated downloads](https://1521003.xyz/#download) · [Download (GitHub)](https://github.com/ningbainb/deepseek-harness-desktop/releases/latest) · Official 8.0.4 downloads ([Windows x64](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-Setup-8.0.4-x64.exe) / [macOS arm64 DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-arm64.dmg) / [macOS ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-arm64.zip) / [Linux DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/DeepSeek-Harness-Desktop-8.0.4-amd64.deb)) · [Website](https://1521003.xyz/) · [Documentation](docs/desktop.md) · [Changelog](CHANGELOG.md)

Windows x64 (398.3 MiB) supports in-app updates from Help > Check for updates. Once the update is ready, save your work and select Restart and install. If the download stops, switch download sources and check again. If recovery was interrupted, keep the backup and temporary files. Close programs using those files, then run Setup with the same Windows account in the original folder without uninstalling first. Update macOS and Linux previews manually.

[Release notes](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v8.0.4#english) · [Native checks](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/51802259063) · [SHA-256](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/SHA256SUMS.txt) · [Signing status](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v8.0.4/release-manifest.json)

![Work home in Desktop 8.0.4 for Windows with a sample quarterly review task](website/assets/desktop-8.0.4-work-home.webp)

[Windows 8.0.4 screenshot details](website/assets/desktop-8.0.4-preview-provenance.json)

## 7.0.0 Stable Release (archive)

- **Local Growth Center** shows growth reports and suggestions awaiting review. Open Extension Dock → Desktop Settings → Personal Preferences to manage which sources can contribute.
- **Memory reuse** lets you manage local memories and control their use in chat. When a reply uses a saved memory, expand the evidence chip to check its source and summary.
- **Pilot workflows** use schedules and events such as folder or web page changes. Set confirmation rules, request limits, and retries in the Task Board.

On Windows versions with in-app updates, open Help → Check for updates. macOS and Linux Preview users can download and install the update manually.

[Release notes](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v7.0.0#english) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/48560743076) · [More screenshots](https://1521003.xyz/#desktop-7-highlights)

![Windows desktop capture of a scheduled Pilot workflow](website/assets/desktop-7.0.0-pilot-workflow.webp)

<details>
<summary>Windows screenshots of Growth Center and memory management</summary>

![Windows Growth Center screenshot](website/assets/desktop-7.0.0-growth-center.webp)

![Windows local memory management screenshot](website/assets/desktop-7.0.0-memory-management.webp)

</details>

## 6.2.2 Stable Release

Recovers interrupted marketplace skin changes, clears stale profile locks and validates profile names consistently. Uses DSH 0.2.3-alpha.2.

[Release notes](docs/launch/release-notes-6.2.2.md) · [Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.2) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47463320382)

## 6.2.1 Stable Release

Fixes marketplace skin switching, profile recovery and Windows update verification. Uses the same DSH 0.2.3-alpha.2 runtime.

[Release notes](docs/launch/release-notes-6.2.1.md) · [Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.1) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47443331417)

## 6.2.0 Stable Release

This release reduces privacy interruptions and improves in-app updates, model preferences, plugin installation and recovery. Extra session-log upload is off by default, and explicit preferences remain in effect. The official DSH runtime stays at `0.2.3-alpha.2`.

[Release notes](docs/launch/release-notes-6.2.0.md) · [Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.2.0) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47390671345)

## 6.1.0 Stable Release

This release improves in-app updates, Community Home recovery, plugin installation, model catalog restoration, image uploads, conversation import, search, and scheduled work. Privacy Shield keeps safe requests moving and masks sensitive content when it can continue safely.

[Release notes](docs/launch/release-notes-6.1.0.md) · [Downloads](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v6.1.0) · [Native verification](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/47191861622)

## 6.0.0 Stable Release

Process local PDFs and images, create editable Word and Excel files, or preview and undo file organization from chat. The workbench includes an anonymous model council, private apps that can be pinned to the sidebar, personal schedules, and encrypted backups.

[68 features in Chinese and English](docs/launch/release-notes-6.0.0.md) · [Windows candidate screenshot provenance](website/assets/desktop-6.0.0-preview-provenance.json)

![Model selection in the Windows 6.0.0 candidate](website/assets/desktop-6.0.0-model-chooser.webp)

## What's new in 5.6.0

- **Multiple local AI assistants in one workspace.** Switch between local Gemini (Antigravity CLI), Codex, OpenCode, and companion agents per conversation or side by side via `/acp`. [ACP Guide](docs/acp-and-antigravity.md) · [nbfast](packages/nbfast/README.md)
- **Faster, token-saving code operations (`nbfast`).** Read files in batches, preview code changes before patching, and view live token savings directly in the bottom usage bar.
- **Instant `Ctrl+K` search and direct Office/PDF ingestion.** Search conversations and workspace knowledge bases across Chinese, English, and code terms, and extract Word, Excel, PowerPoint, PDF, and authorized web pages. [Document ingest](packages/dsh-doc-ingest/README.md) · [Local search](packages/dsh-local-search/README.md)
- **Offline Mermaid diagrams, interactive tool cards, and edit checkpoints.** Render Mermaid offline with SVG/PNG export, run interactive tool cards in chat, and save turn-level restore points with side-by-side diffs and undo without altering Git history. [MCP Apps](packages/dsh-chat-artifacts/README.md) · [Checkpoints](packages/dsh-checkpoints/README.md)
- **Notifications and faster built-in mirror.** Route task updates to Feishu, DingTalk, WeCom, or webhooks, and use the preconfigured `https://download.1521003.xyz/releases/` regional update mirror with automatic GitHub fallback. Ships with official DSH `0.2.3-alpha.2` and Cordis `4.2.0-alpha.1`.

![Windows conversation workspace](website/assets/desktop-5.6.0-main.webp)

<table>
  <tr><th>Plugin Discovery and Community Workshop</th><th>Personal Preferences and Memory</th></tr>
  <tr><td><a href="website/assets/desktop-5.6.0-dock.webp"><img src="website/assets/desktop-5.6.0-dock.webp" width="440" alt="Community Workshop in 5.6.0 plugin discovery"></a></td><td><a href="website/assets/desktop-5.6.0-memory.webp"><img src="website/assets/desktop-5.6.0-memory.webp" width="440" alt="Memory settings in 5.6.0 Personal Preferences"></a></td></tr>
</table>

[5.6.0 release notes](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.6.0) · Mirror ([Win64](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-Setup-5.6.0-x64.exe) / [macOS DMG](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-arm64.dmg) / [macOS ZIP](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-arm64.zip) / [Linux DEB](https://download.1521003.xyz/releases/desktop-v5.6.0/DeepSeek-Harness-Desktop-5.6.0-amd64.deb) / [SHA-256](https://download.1521003.xyz/releases/desktop-v5.6.0/SHA256SUMS.txt)) · [Three-platform CI](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/46191307969) · [Windows screenshot provenance](website/assets/desktop-5.6.0-provenance.json)

## What's new in 5.3.5 (Historical)

- **Stability.** Windows in-place upgrades retain your existing directories, conversations and configuration.
- **Interface.** Keep chats and projects in view. Open tools from the Extension Dock and find Community Workshop in plugin discovery.
- **Performance.** Long replies need fewer redundant layout passes. Lists and resources load as needed, and Windows installation reduces cross-drive copying.
- **Memory.** Review and manage local memory in Personal Preferences. Model suggestions are saved after confirmation.
- **Runtime.** Includes official DSH `0.2.2-rc.5`.

<table>
  <tr><th>Plugin Discovery and Community Workshop</th><th>Personal Preferences and Memory</th></tr>
  <tr><td><a href="website/assets/desktop-5.3.5-dock.webp"><img src="website/assets/desktop-5.3.5-dock.webp" width="440" alt="Community Workshop in plugin discovery"></a></td><td><a href="website/assets/desktop-5.3.5-memory.webp"><img src="website/assets/desktop-5.3.5-memory.webp" width="440" alt="Memory settings in Personal Preferences"></a></td></tr>
</table>

[5.3.5 release notes](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.3.5) · [Windows screenshot provenance](website/assets/desktop-5.3.5-provenance.json)

Supports Windows 10 / 11 x64, macOS 13+ Apple Silicon arm64 Preview and Linux x64 Preview. Packages include Node.js and DSH. Windows bundles Git and macOS and Linux use system Git. This desktop app has its own identity, data directories and update feed. Released under BSD-3-Clause.

> **Maintained by ningbai牛逼**: If DeepSeek Harness Desktop helps you, consider [supporting ningbai牛逼 on Afdian](https://www.ifdian.net/a/ningbai). Your support helps fund servers, testing, and continued maintenance.
>
> Scan to support the project:
>
> <a href="https://www.ifdian.net/a/ningbai"><img src="website/assets/afdian-qr.svg" width="180" alt="Afdian sponsorship QR code"></a>

## DeepSeek Harness Desktop Community Group 2

QQ Group 2: **1129522514**

**[Join QQ Group 2](https://qm.qq.com/q/9hrcdaEYPC)**

<a href="https://qm.qq.com/q/9hrcdaEYPC"><img src="website/assets/qq-group-1129522514.jpg" width="280" alt="QR code for DeepSeek Harness Desktop QQ Group 2 (1129522514)"></a>

Join the community to discuss:

- Usage and configuration
- Plugins and Skills
- Model setup and usage tips
- Automation workflows
- Themes and desktop pets
- New releases and feature suggestions

> **GitHub downloads slow in your region?**  
> The community group also provides synchronized copies of the latest installer and a place to get help with installation and usage.

---

### 5.1.0: one release across three platforms, complete output and simpler settings

[The formal 5.1.0 Release](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.1.0) was published on 2026-10-25 at 15:09:51 UTC with official NPM Runtime/SDK `0.2.1-rc.2` and Electron `44.0.0`, without modifying official sources. [Tag run 40199647851](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/40199647851) passed all three platforms and publication at `eb1223ddfee78eccadd76d8022501cd1806d9d3d`. All five public installers were independently downloaded and matched actual sizes, SHA-256, GitHub digests and the combined receipt; Windows updater SHA-512 and manifest were also verified.

- Consumer acknowledgements and streaming backpressure retain complete output/history. Async resource reads and HMR rescans preserve authorization, caching and cancellation cleanup, without general percentage speedup claims.
- Installation directories are validated individually, with per-entry registry recovery. First-use market activation requires consent; feedback, translation, automatic updates and project-layout scanning default off, and source replacement uses recoverable transactions. Consent is not an execution sandbox.
- Frameless Dock settings retain 15 destinations, search, controls, advanced details, critical risk notices, selection and keyboard focus. Only dedicated settings windows exclude the floating pet; the main conversation pet and saved configuration remain.
- Windows core passed 28/28 and packaged-full 44/44 without waivers. Real Setup verified fresh installation, separate 4.3.0/5.0.0/5.0.1 upgrades, overlays, restart, uninstall and old provider/session preservation. Official defaults, collapsible tools, model access, Skills, tray behavior and existing entries remain.

Windows Desktop tests passed 1943/1943 with zero skips; macOS/Linux each passed 1906 with 37 existing platform skips and zero failures out of 1943. Scripts passed 213/213 on all three. All packages are unsigned; macOS is unnotarized on arm64/macOS 13+, and macOS/Linux remain Preview. Linux 5.1.0 native evidence is Ubuntu 22.04 only, not historical Ubuntu 24 results. Same-version 5.1.0 beta users must manually download and overlay the formal package; same-version auto-update is not promised. Formal telemetry configuration was verified in all three public payloads, retaining anonymous opt-out metrics; production events were not submitted and ingestion was not verified.

[5.1.0 bilingual release notes](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.1.0) · [Actual three-platform assets](docs/launch/release-manifest-all-platforms.json) · [Final Windows screenshot provenance](docs/screenshots/desktop-5.1.0/provenance.json)

The originals below come from isolated Windows formal-tag QA: main UI is a real main-WebContents capture, and Dock captures include host and child in the same native window. No diagnostic composites or simulated-model conversations are used. Unconfigured models do not imply authentication. Dock images retain real scroll-edge clipping, not all controls simultaneously visible; these are not macOS/Linux, real paid-flow or power-loss rollback acceptance.

![5.1.0 Windows official appearance, collapsed tools and preserved main conversation pet](docs/screenshots/desktop-5.1.0/main.png)

| Light settings, unconfigured state | Dark settings, actual scroll position |
| --- | --- |
| ![5.1.0 Windows light native Dock](docs/screenshots/desktop-5.1.0/settings-light.png) | ![5.1.0 Windows dark native Dock](docs/screenshots/desktop-5.1.0/settings-dark.png) |

### 5.0.1: lighter streaming, clearer sidebars, one release across three platforms

[5.0.1 installation packages](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.0.1) are published together for Windows x64, macOS arm64 Preview and Linux x64 Preview. Official NPM Runtime remains `0.2.0-rc.2`. Native verification, packaging and smoke passed on all three platforms; Windows source regression passed 27/27 and full packaged regression passed 43/43. Disposable Runners verified real fresh installation, 4.3.0 and 5.0.0 overlay upgrades, same-version reinstall and data-preserving relaunch, not every historical version or physical device.

- **Clean defaults**: new profiles use the official appearance; upgrades preserve existing skins, backgrounds and explicit preferences. All 15 bundled skins remain selectable.
- **Lighter streaming**: text and Markdown updates avoid repeated sidebar scans while retaining complete Chinese text, code, tool output and turn navigation, never truncating content for speed.
- **More sidebar space**: tools collapse, expand by keyboard and restore after restart. The footer Dock and Today spending are the sole primary shortcuts, keeping workspaces and conversations accessible.
- **Readable dark Dock**: opaque panels replace glass effects and warm navigation clears stale palettes. All 15 destinations, feature search and keyboard focus remain; context tooltips avoid repeated flicker.
- **Background operation and reliable upgrades**: the menu supports tray minimization, restoration and explicit exit. Windows upgrades recognize the existing directory, retaining backups, rollback and old/new model providers.
- **Complete workbench and privacy**: collaboration, Skills, plugin-detail configuration, independent third-party APIs, bai authorization and history protection remain available. Anonymous metrics exclude user content and credentials.

All packages are unsigned; macOS is unnotarized. Verify the same Release's [SHA-256](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v5.0.1/SHA256SUMS.txt). [5.0.1 release notes](docs/launch/release-notes-5.0.1.md) and the [actual asset receipt](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v5.0.1/release-manifest.json) define the boundaries. Screenshots use the same-release-commit candidate in isolated Windows acceptance. Configuration images combine simultaneous real host and embedded WebContents captures without injecting user conversations; they are not macOS/Linux screenshots or physical-device acceptance.

| Official appearance and collapsed tools | Expanded tools remain accessible |
| --- | --- |
| ![5.0.1 Windows official appearance](docs/screenshots/desktop-5.0.1/main.png) | ![5.0.1 Windows expanded tools](docs/screenshots/desktop-5.0.1/sidebar-expanded.png) |
| Dark Model Collaboration | Plugin center |
| ![5.0.1 Windows dark Model Collaboration](docs/screenshots/desktop-5.0.1/collaboration.png) | ![5.0.1 Windows plugin center](docs/screenshots/desktop-5.0.1/plugins.png) |

### 5.0.0: reliable upgrades, one version across three platforms

5.0.0 pins the official NPM DSH `0.2.0-rc.2` and uses the public `dsh-web-all@0.4.4` carrier with Desktop-owned adaptations, without changing official source. [Windows x64, macOS arm64 and Linux x64 are released together](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v5.0.0) after native platform gates passed. Windows passed all 40 packaged regression suites and disposable-runner production Setup checks for fresh installation, 4.3.0 overlay upgrade and relaunch. macOS/Linux remain Preview; all packages are unsigned and macOS is unnotarized. Verify downloads against the same release's SHA-256 receipt and back up important data before upgrading.

- **Reliable conversations**: authenticated fragmentation carries long histories and tool results across A-to-B-to-A navigation and restart. Limits fail explicitly; history is neither silently truncated nor automatically uploaded.
- **Protected upgrades**: overlay installation uses transactional backup and rollback. Old and newly added providers, plugin configuration and user disable choices survive Profile refresh; plugin detail options, Skills and usage navigation remain available.
- **Simpler model access**: bai authorization prefers `deepseek-flash` from the real directory and refreshes that directory periodically. Missing authorization or rejected keys offer browser sign-in, without automatic top-ups, paid calls or message retries. Independent third-party APIs remain supported.
- **Preserved workbench**: Task Board, Git, file delivery, model collaboration, pets, 15 skins, SSH and remote access remain available, alongside the restored 4.4.0 branding icon.
- **Clear terminal and control boundaries**: PowerShell, PowerShell 7, WSL and CMD remain selectable. Agent WSL requires separate approval; Browser Use and Computer Use default off and restore configuration after failed transitions.
- **Three platforms and privacy**: native Runners validate each platform independently. Packages are unsigned and macOS is unnotarized. Official packages include anonymous usage metrics, never conversations, code, paths, screenshots or credentials; development and test builds remain disconnected.

[Upstream sync ledger](docs/upstream-web-sync.md) · [Upgrade and Rollback](docs/upgrade-and-rollback.md) · [5.0.0 release notes](docs/launch/release-notes-5.0.0.md)

These are isolated 5.0.0 Windows runtime captures, not macOS or Linux acceptance. Dock configuration images combine the real window and embedded WebContents captures without injecting user data.

| Main window | Extension Dock plugins |
| --- | --- |
| ![5.0.0 Windows main window](docs/screenshots/desktop-5.0.0/main.png) | ![5.0.0 Windows plugin center](docs/screenshots/desktop-5.0.0/plugins.png) |
| Model access and bai authorization | Skills and shared discovery |
| ![5.0.0 Windows model access](docs/screenshots/desktop-5.0.0/bai-models.png) | ![5.0.0 Windows Skills](docs/screenshots/desktop-5.0.0/skills.png) |

### 4.1.0: let DeepSeek control the browser and computer

4.1.0 introduced Smart Control. Windows x64 is stable; macOS arm64 and Linux x64 are Preview builds. One GitHub Release is created only after all three platform jobs pass.

- **Browser Use** defaults to the official Playwright MCP in a visible, isolated system-browser session and discovers Chrome, Edge, or Chromium. Clicks, typing, uploads, and downloads remain approval-gated.
- **Computer Use** defaults to the bundled Cua Driver Native provider, with an external MCP fallback. Observation is separated from per-action approval, and repeated native startup failure recovers through safe mode.
- **Breaking DSH 0.1.6 compatibility** exact-pins `@deepseek-ai/dsh@0.1.6-alpha.1` and adapts Agent, Session, PTC, Workflow, Sandbox, and Agent Team contracts.
- **Transactional 3.5/4.0 migration** preserves sessions and long context, workspaces, models, credential references, Skills, plugins, themes, pet settings, and collaboration settings, with backup and rollback.
- **Privacy-bounded metrics** use only fixed outcome vocabularies and exclude URLs, domains, window names, screenshots, prompts, tool arguments, paths, and credentials.

[Smart Control guide](docs/smart-control.md) · [4.1.0 release record](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v4.1.0)

![DeepSeek Harness Desktop 4.1.0 Smart Control Center](docs/screenshots/desktop-4.1.0/control-center.png)

![DeepSeek Harness Desktop 5.0.0 Windows model collaboration](docs/screenshots/desktop-5.0.0/collaboration.png)

![DeepSeek Harness Desktop 4.0.0 conversation Skills and desktop entry points](docs/screenshots/desktop-4.0.0-rc.3/conversation-skills.png)

### Continuing core capabilities

- **Value Mode V2**: An expert controller model understands, decomposes, delegates, reviews, and synthesizes work while a subagent worker model handles bounded subtasks; first selection opens setup guidance.
- **Large-Model Usage Dashboard**: Balance, input/output tokens, context, cache, latency, cost, and generation speed are visible; peak speed uses a strict rolling one-second algorithm instead of treating one aggregate usage event as instantaneous throughput.
- **Claude Code / Codex Project Import**: Read-only discovery of projects and historical sessions, preview before import, centralized redaction, and non-executable historical tool calls.
- **More reliable startup and plugins**: Visible startup phases, transactional repair with rollback, and SafePluginBoundary isolation while existing DSH Home data and plugins continue to load directly.

[Full Release Notes](docs/launch/release-notes.md) · [Changelog](CHANGELOG.md) · [Upgrade and Rollback](docs/upgrade-and-rollback.md)

---

## Model collaboration, Skills, and model access

The screenshots below are isolated 5.0.0 Windows runtime captures, not macOS/Linux screenshots or production installation acceptance.

### Model collaboration: Agent Team and Value Mode in one place

The session sidebar opens the existing Extension Dock window directly on Model Collaboration. Agent Team handles multi-role coordination, while Value Mode separates controller and worker models. They remain independent and may be enabled separately or together.

![DeepSeek Harness Desktop 5.0.0 Windows Model Collaboration page](docs/screenshots/desktop-5.0.0/collaboration.png)

### Skills: one directory model across the conversation and Skill Center

Desktop 4 scans project `.dsh/skills`, user DSH Skills, and user Agents Skills through one discovery contract. The composer can search and insert the same skills shown by Skill Center, including their source and scope.

![DeepSeek Harness Desktop 5.0.0 Windows conversation Skills menu](docs/screenshots/desktop-5.0.0/skills.png)

### bai provider: consistently promoted in model entry points

The chat picker, model settings, and collaboration controller/worker pickers share one ordering rule: user-pinned models first, then bai, followed by the existing provider order.

![DeepSeek Harness Desktop 5.0.0 Windows bai model access](docs/screenshots/desktop-5.0.0/bai-models.png)

See [Desktop architecture and capabilities](docs/desktop.md), [Upgrade and Rollback](docs/upgrade-and-rollback.md), and the [5.0.0 release notes](docs/launch/release-notes-5.0.0.md) for the implementation boundaries.

## Why DeepSeek Harness Desktop

### Ready to Use

Install the EXE and launch a complete Harness environment.

There is no need to manually prepare Node.js, Git, pnpm, or the DSH Runtime. The desktop app manages the required components and runtime environment for you.

### Complete AI Coding Workspace

Use one desktop app for:

- AI conversations and code changes
- Project file browsing and editing
- Git / SCM operations
- Markdown, HTML, code, Diff, PDF, Office, and other file previews
- Model switching and reasoning-effort controls
- Skills and plugin usage
- Agent task execution
- Token and performance statistics
- Multi-project development workflows

### Skills and Plugin Ecosystem

Supports multiple extension paths:

- DSH Skills
- Agents Skills
- Project Skills
- Community DSH Bundles
- Plugin Marketplace
- Desktop extensions

Search, install, and use extensions directly inside Harness to build a development workflow that fits your needs.

### Task Board and Automation

The built-in Task Board organizes work as:

**Planned → Todo → In Progress → Completed / Failed**

Tasks can be executed through real DSH Agent Sessions and record Task Runs plus Evidence for later review and continuation.

Scheduled tasks and background execution are also supported for recurring development, maintenance, and automation workflows.

### Remote Development

The desktop app can work with both local and remote environments through:

- Mobile remote control
- SSH
- Web Terminal
- SFTP
- Port forwarding
- Multi-host cluster execution
- QQ Bot integration

You can connect to your Harness workspace from a PC, phone, or chat client.

### Personalized Desktop Experience

Beyond coding features, Desktop also includes:

- Multiple themes and skins
- Full-page particle themes
- Whale-girl desktop pet
- Dedicated desktop windows
- Window-state persistence
- Desktop notifications
- System tray integration
- Stable / Beta update channels

---

## Harness AI Coding Workspace

The desktop app runs the DeepSeek Harness Web Surface directly while the desktop host manages the local DSH Runtime.

In one window, you can handle AI conversations, code changes, file management, Git operations, task execution, model switching, and plugin extensions.

![DeepSeek Harness Desktop 3.3.0 main interface and AI coding workspace](docs/screenshots/3.3.0-workspace.webp)

## Skills and Plugins

Search and insert installed Skills directly from the conversation input.

Extension Dock supports:

- Community DSH Bundles
- Plugin Marketplace
- Project Skills
- DSH Skills
- Agents Skills

The desktop app uses an isolated `desktop` profile and does not overwrite an existing DSH setup.

Plugin installation, updates, and runtime lifecycle are managed by the desktop host.

## Codex Models and Reasoning Effort

3.0.9 uses the official `llm-pi-ai/openai-codex` authorization flow built into DSH RC.1 to complete ChatGPT OAuth and enable supported OpenAI Codex models inside Harness; it no longer loads the legacy `dsh-codex-connect` plugin that conflicts with native providers. The "ChatGPT Login" action in Settings starts OAuth with one click and continues in the system browser; the grant is only read or written by the official credential service and stays in the local DSH Home, so the frontend only learns whether you are signed in and never receives an access token or refresh token. It does not replace your current model by default, take over global search, or enable remote image tools.

When switching models, the desktop app shows the reasoning-effort levels supported by the active model and automatically handles valid configuration.

## Task Board and Automation

Use the Task Board to manage Agent work in one place.

| Board | Task details and scheduling |
| --- | --- |
| ![Task Board](docs/screenshots/09-task-board.png) | ![Scheduled task](docs/screenshots/10-task-board-detail-cron.png) |

Tasks can be executed through DSH Agent Sessions and save Task Run and Evidence records.

In addition to manual tasks, scheduled tasks and background execution can be used for recurring development, information processing, and maintenance workflows.

## Git Graph

Use the branch selector and Git graph to inspect branch relationships, commit history, repository status, and branch lanes at a glance.

![Git graph](docs/screenshots/04-git-graph.png)

## Files, Preview, and SCM

Project conversations include a complete right-side workspace:

- **File tree**: browse and search workspace files
- **File preview**: Markdown, HTML, code, Diff, CSV, PDF, Office, images, and text
- **Edit and save**: source / preview switching and split-view workflows
- **Git changes**: inspect real SCM state and run Stage / Unstage / Discard
- **Adjustable layout**: panel width and collapsed state can persist per project

![Right panel](docs/screenshots/19-right-panel.png)

## Mobile Remote Control

Scan the desktop QR code to connect a phone to the current Harness workspace.

The mobile interface can browse workspaces, create and view sessions, send and receive messages, switch models, adjust reasoning effort, and stay synchronized with the desktop app.

It works over the local network by default and can optionally use a public tunnel when needed.

| Workspaces | Sessions |
| --- | --- |
| ![Mobile workspaces](docs/screenshots/20-mobile-workspaces.png) | ![Mobile sessions](docs/screenshots/21-mobile-sessions.png) |
| **Mobile chat** | **Model and reasoning effort** |
| ![Mobile chat](docs/screenshots/22-mobile-chat.png) | ![Model selector](docs/screenshots/23-mobile-model-sheet.png) |

## SSH Remote Development

The built-in SSH panel can manage remote servers directly and share connection settings with the Agent.

Supported capabilities include:

- Web Terminal
- SFTP upload / download
- Local port forwarding
- Multi-host cluster execution
- Importing hosts from `~/.ssh/config`
- Using configured remote hosts directly from Agent conversations

Harness can therefore work with remote servers and development environments as well as local projects.

## QQ Bot Integration

The desktop app integrates the Tencent QQ Bot Connector.

Bind it from Extension Dock by scanning a QR code, then connect QQ direct messages and group chats to the local Harness instance.

Connection information is managed by the desktop host without requiring manual configuration-file editing.

## Large-Model Usage Dashboard and Performance Statistics

The input area can display:

- Rolling one-second generation speed and per-step peak
- LLM request latency
- Context usage
- Cache hit rate
- Input Tokens
- Output Tokens

![Historical 3.2.0 capture: large-model usage dashboard and rolling one-second peak](docs/screenshots/3.2.0-usage-dashboard.webp)

## Themes and Skins

The desktop app includes multiple themes with preview-before-apply support.

Available styles include Harbor, Windows XP / Luna, Minecraft-inspired, Blue Fantasy, Whale Song, Miku, Trading Terminal, QQ nostalgia, and more.

![Skin Center](docs/screenshots/03-settings-skin-center.png)

### Whale-girl Desktop Pet

The built-in whale-girl desktop pet changes animations based on Agent states such as thinking, working, waiting, and completion.

It also supports interaction, naming, dragging, and hiding.

| Companion mode | Interaction panel |
| --- | --- |
| ![Whale-girl pet](docs/screenshots/11-pet-new-chat.png) | ![Pet interaction panel](docs/screenshots/12-pet-panel.png) |

### Full-page Particle Theme

The particle-whale theme can be applied not only to the startup page but also to the main Harness interface, automatically adjusting visual effects around input state, dialogs, background activity, and the system reduced-motion preference.

---

## Download and Install

### Windows

1. Open [GitHub Releases](https://github.com/ningbainb/deepseek-harness-desktop/releases/latest).
2. Download `DeepSeek-Harness-Desktop-Setup-<version>-x64.exe`.
3. Run the installer.
4. Launch **DeepSeek Harness Desktop**.

The Windows installer already includes DSH, desktop plugins, skins, pnpm, MinGit, and the required native dependencies. Separate Node.js or Git setup is not required.

### macOS unsigned preview (Apple Silicon)

arm64 only. Desktop 5.1.0 requires macOS 13 Ventura or later because of Electron 44; this floor does not establish testing on every supported OS version or rewrite historical 5.0.1 acceptance. After downloading the `.dmg` or `.zip`, move the app to `/Applications` and clear quarantine with `xattr`. macOS 15 no longer has Right-click > Open. Preview builds have no auto-update and use system Git. Full steps: [macOS unsigned preview install guide](docs/macos-preview.md).

### Linux x64 preview

Desktop 6.0.0 provides a DEB for Linux x64. Install it with your system package manager. A graphical session, system Git and a working sandbox are required. Preview builds update manually. The startup smoke test ran on a native Ubuntu 22.04 runner. See the [Linux x64 Preview installation guide](docs/linux-preview.md).

If GitHub downloads are slow in your region, you can also join the community group at the top of this page to get the synchronized installer.

## Updates

DeepSeek Harness Desktop supports in-app update checks. When a new version is available, you can review the release information and choose whether to upgrade.

Two update channels are available:

- **Stable**: the default channel and the best choice for most users.
- **Beta**: opt-in access to newer features.

Upgrades are designed to preserve existing DSH_HOME, Desktop Profile, community Bundles, Skills, skin configuration, and desktop-pet state whenever possible.

More information:

- [Upgrade and rollback](docs/upgrade-and-rollback.md)
- [Compatibility policy](docs/compatibility-policy.md)
- [Runtime support policy](docs/runtime-support-policy.md)
- [Full release notes](docs/launch/release-notes.md)

## Security and Privacy

DeepSeek Harness Desktop is designed to keep user data and the runtime environment local whenever possible.

Key behaviors include:

- DSH Runtime listens on loopback by default
- The main desktop surface and extension capabilities use separate permission boundaries
- External links open in the system browser
- OAuth, QQ Bot, and other credentials stay local
- Telemetry is disabled by default
- Diagnostic information is exported only when the user explicitly requests it
- Exported diagnostics redact sensitive content such as Tokens, Secrets, Cookies, paths, Prompts, Sessions, and Tool Results

## Documentation

- [Desktop technical guide](docs/desktop.md)
- [Windows build environment](docs/windows-e-build-environment.md)
- [Compatibility policy](docs/compatibility-policy.md)
- [Runtime support policy](docs/runtime-support-policy.md)
- [Upgrade and rollback](docs/upgrade-and-rollback.md)
- [Maintainer release workflow](docs/launch/desktop-release-workflow.md)
- [Changelog](CHANGELOG.md)

## Open Source and Licensing

This project is open-sourced under the **[BSD-3-Clause](LICENSE)** license.

- Project source code, bundled plugins, themes, and the desktop client follow the BSD-3-Clause license.
- Imported third-party code and dependencies retain their original licenses and attribution notices.

## Star History

<a href="https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&theme=dark&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=ningbainb/deepseek-harness-desktop&type=date&legend=top-left&sealed_token=uz8tv2Zw0Y2_JAybqcIqmwNfh1T4of91EHnFEz-Bxh28xljI3KiZet4ykSVHn9mBULuP0l8FFLHDhudWLQDyfH8pBNAj7Yp6AwseXsGazp8hfpFOt6x0Lg" />
 </picture>
</a>

## Links

This project actively participates in and supports the [LINUX DO community](https://linux.do).

---

<p align="center">
  <b>Make DeepSeek Harness an AI coding workspace you can use every day on Windows, macOS and Linux.</b>
</p>

<p align="center">
  If you like this project, consider giving it a Star.
</p>
