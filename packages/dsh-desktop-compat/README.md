# dsh-desktop-compat

English | [中文](README.zh.md)

Desktop-only compatibility fixes for DeepSeek Harness Desktop 2.0.

## What it does

The package preserves the existing queue-first interaction. If DSH rc.6 becomes idle after cancelling an active turn while ordinary follow-up messages remain queued, the plugin re-arms the official agent driver without duplicating or reordering those messages. It also replaces the known `code run failed (abort): [object Object]` presentation with a clear cancellation message.

The implementation is host-only and uses public `agent/status`, agent inbox, `followup`, and `tools/post-execute` SDK contracts. It does not patch files in DeepSeek Harness and can be removed after the upstream runtime implements the documented cancellation behavior.

Desktop 5.0 persists acknowledged session title changes through the official `session/event`, `sessions.flush` and projection-cache `write` APIs. Writes are serialized per live session and the authoritative log is flushed before taking a checkpoint. Detached sessions and shutdown do not schedule new writes; failures emit a fixed diagnostic without titles, paths or content. This does not rewrite historical logs or patch official packages.

## DSH 0.4 preview

Desktop uses the active environment's main directory for each workspace. A conversation import verifies the original session directory again before attaching the session. A missing or changed directory stops the import and preserves the original history.

The LiangShen and Value Mode presets load the retired workflow and Ralph tools through Desktop adapters. Structured child replies must match the requested JSON schema. Interrupted or invalid replies fail the step. Personal text-only routines expose no tools, including programs registered after startup. This restriction applies only to the scheduled agent.

## Personal routines and folder watches

Enable Desktop background automation to create a daily personal routine in chat. Give it a time and a prompt, for example “Every day at 09:00, draft a planning checklist.” Once approved, it runs with the configured model, uses model quota, and saves its text and run history in **Personal routines** and **Task Board**. The routine uses a dedicated local workspace and only generates text. Completion notifications follow Desktop settings, and results stay local.

To archive new files automatically, open a registered workspace and identify two existing subdirectories in chat. Approve the full paths shown by `watcher_folder_rule`. The watcher moves stable new regular files on the same volume while Desktop background automation is running. Existing files, symbolic links, hidden files, partial downloads, and archive files with conflicting names stay in place. Ask to list or remove your watch rules in chat.

## ningbaiuse

On Windows CUA, a successful text observation can include a verified `snapshot_id` alongside the original PID, window ID and element indexes. The Agent can target a control in that exact window and snapshot using only the visible text.

The implementation uses DSH's installed drivers. Design references include accessibility snapshots in [Playwright MCP](https://github.com/microsoft/playwright-mcp), reference-based selection in [agent-browser](https://github.com/vercel-labs/agent-browser), and window-scoped state in [CUA](https://github.com/trycua/cua).

Open **More tools → ningbaiuse** to enable your browser or computer provider. In chat, ask for an observable outcome, for example “Find Save in Project settings, click it and check whether Saved appears.”

The Agent can inspect the native snapshot immediately. For a single text request about a control, the Host uses the words from the current user message to match visible labels, group names and numbers. A unique match keeps its native locator. Missing or tied targets stop the action until the search is refined. After a focused observation, the Host checks supported target-addressed inputs against the displayed references. They expire after one action, navigation, new user input or five minutes. Windows indexed actions must also match the process, window and snapshot. The native provider still handles the operation and its approval.

For form input, name the field and its value, such as `Type "Ada" into the "Display name" field`. For a dropdown use `Select "Blue" from the "Theme" dropdown`. To check a result, add `then verify "Changes saved" is visible`. The next native read checks that exact visible text. A missing control leaves the page untouched. Windows uses the capabilities reported by the selected control.

In a numbered snapshot, `Row number: -1` means there is no confirmed control to act on. A small browser toolbar can show the confirmed row number below its locator to distinguish it from numbers in the label or CSS selector. A follow-up filter can narrow the current user's target. When several controls match, supply a group or a more specific label.

You can give the workflow in one message. For example, “Update the rule in Production only, save it and verify the result. Leave Staging untouched.” For explicit sequences such as two named clicks, the Host advances after each successful native action. For a broader workflow, the model reads a bounded page or window view and chooses among its current controls. Read-only rows keep their visible names. Every write consumes its locator and requires a fresh observation for the next write. Text and selection values on this path must appear in the request.

To search manually, mention `ningbaiuse`. The Agent can call `ningbaiuse({surface:"browser",query:"Save"})`, then the named native snapshot tool. The focused text keeps original target IDs and group labels. `offset` and `limit` page through matches in a fresh observation. The optional search tool is also available after a long general observation or an unsuccessful automatic search. A general short-page read uses the native tool directly.

Use the words shown on screen. For example, `Team 12` finds controls in that group even when an unrelated button has the native reference `[12]`. To look up that exact reference, enter `[12]`. When a search has no target, try a shorter visible name or take a fresh snapshot.

For Windows CUA, call `get_window_state` with the selected window and `include_screenshot:false`. Use its native `query` for a known control label. After acting, read a fresh snapshot to verify the outcome. The Host retains a bounded user request and the displayed locators in memory. [Reproducible measurements](../../scripts/bench-ningbaiuse/README.md)

Ask for a “visual preview” of the current browser viewport or a selected Windows window to receive one image up to 640 pixels on its longest edge and 128 KiB. Image-capable routes can use `ningbaiuse_preview` to find the matching native capture tool. Windows capture requires the PID and HWND of the same window. A successful native capture still goes through the SDK's attachment and policy checks. The SDK owns the original image and any resized attachment. Use a fresh accessibility snapshot to identify controls before clicking.

## Agent terminal choice

On Windows Desktop, the Agent keeps the official sandbox-managed `pwsh` tool
and gains a separate `desktop_wsl` tool for per-call Linux shell selection.
WSL is outside the Windows sandbox, so the default is one-shot approval for
every command; unavailable approval fails closed. The user can choose Off,
Ask, or Always Allow in Extension Dock > ningbaiuse > Agent Shell Permission.
Always Allow requires a native Desktop risk confirmation before persistence;
invalid settings disable WSL commands. Only installed user
Linux distributions are accepted; Docker Desktop's internal distributions are
excluded. Multiple distributions require an explicit name. WSL commands run
in the foreground with a 60-second limit. This does not change the user's
embedded terminal preference or replace the official `ctx.shell` provider.

## Tool-call argument recovery

Some model adapters can emit an extra transport envelope such as
`{"arguments":{"command":"...","description":"..."}}`. Desktop
normalizes it in the public `llm/stream` hook before the agent loop parses the
tool call. It unwraps exactly one level only when the current tool schema
accepts the nested object and rejects the outer envelope. Ambiguous, malformed,
unknown, and otherwise invalid calls remain unchanged for DSH's normal schema
validator.

Each recovery or refusal writes a bounded runtime-log diagnostic with the
provider, model, tool name, call id, source, and reason. Raw tool arguments are
never written to that diagnostic.

## Historical Session recovery

Desktop handles three confirmed historical variants without modifying DSH source: plaintext JSONL mislabeled as Zstandard, released-v0 `permission/preset` data containing exactly `preset` and `origin: "default"`, and released-v0 `subagent/descriptor` generation-2 data matching the published one-shot or continuable schema. The latter two repairs remove only the legacy `origin` or change only descriptor version 2 to 3; no model, permission, tool filter or reasoning setting is invented. Mixed logs are validated as one complete candidate. Original bytes are backed up before replacement, and the candidate must pass the complete official Session migration catalog. A Runtime retry failure restores the original bytes.

Recovery covers both the stored-log reader and the native historical preparation entry used by current DSH. Shared repair tasks prevent concurrent reads from competing over backups; native migration publication and cancellation remain authoritative. A source change detected during normalization rejects the stale candidate; a change detected after repair prevents rollback from overwriting newer data and retains the original backup for recovery. Unknown fields or generations, other origin values, incomplete frames, identity mismatches, conflicting backups and unrelated migration failures remain unchanged. Diagnostics report counts and bounded kinds only; Session ids, paths, prompts and responses are omitted.

## Install

On rc.2 startup, stale blank checkpoints are refreshed from validated durable logs through official read-only handles and the projection cache SDK, with at most four concurrent reads. Live sessions, subagents and current checkpoints are left alone. No Agent or provider request is started and original log bytes are never rewritten. Failed reads remain unchanged and emit count-only diagnostics.

DeepSeek Harness Desktop 2.0 mounts this bundle automatically in its isolated desktop profile. The package is not intended as a general Web UI plugin.

## Config

The bundle has no user configuration. Queue-first sending remains the default, and steering messages are not changed.

## Known limitations

The recovery targets the DSH rc.6 cancellation wake gap for ordinary next-turn messages. It should be removed when the official runtime fulfills the same documented contract.

## Local ACP sessions

The desktop compatibility layer connects to locally installed ACP v1 adapters over stdio. The built-in catalog covers Antigravity, Claude Code, Codex, and OpenCode. Quick discovery and interactive-only diagnostics check executable metadata. Other on-demand diagnostics include executable lookup and negotiation in the same three-second budget. Supported Windows package shims resolve to the direct executable entry. Session transcripts use separate redacted, bounded files for each local desktop principal. See the [ACP attribution](NOTICE.md) and the [workbench guide](../dsh-llm-antigravity/README.md).

## Development

```bash
pnpm --filter @ningbainb/dsh-desktop-compat test
pnpm --filter @ningbainb/dsh-desktop-compat build
```
