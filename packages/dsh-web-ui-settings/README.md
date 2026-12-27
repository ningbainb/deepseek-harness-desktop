# @ningbainb/dsh-client-ui-web-ui-settings

English | [中文](README.zh.md)

The dsh web UI plugin group for the DSH settings page: it adds a first-level settings section that hosts the enable switches and configuration forms of the family plugins.

On DSH 0.2.0-rc.2, the local compatibility bridge retains legacy settings namespace aliases alongside the current profile-entry forms. Alias writes use the official schema, secret redaction, revision checks and persistence, and remain subject to the user's allowlist; a separately registered legacy form is never redirected to another entry.

## What it is

Desktop management routing tracks the mounted sidebar without rescanning it for streamed conversation text. Replacement sidebars and newly mounted tools retain plugin and skill routing, including native plugin configuration forms.

On Desktop with the official 0.2.1-rc.2 SDK, Settings takes priority over automatic onboarding: late session readiness or onboarding registration cannot close the active panel or discard its unsaved inputs. Pending onboarding resumes after Settings closes; explicit sign-in still opens normally. The adapter reuses the official component, store and actions through public slot composition without modifying SDK files or global preferences. Ordinary Web hosts and dedicated Dock documents retain their existing behavior.

Dedicated Dock settings documents follow their window theme without publishing it back to the main window. They retain that document theme through late native theme adoption and release it on unmount without writing global preferences. Skin palettes retain readable colors; background/text pairs below 4.5:1 contrast use a readable surface for the selected theme, including native form overlays.

- **One section for the family**: on the DSH settings page it registers a first-level section with a static heading and cards for the dsh web UI family plugins.
- **Desktop market remains separate**: DeepSeek Harness Desktop uses Extension Dock's native community market for discovery and transactional installation, while Extension Dock continues to own recovery and rollback. This package deliberately does not restore the obsolete in-group community card.
- **One-click Desktop Dock entry**: on supported Desktop hosts, an Extension Dock button appears immediately beside Settings. The first three eligible launches show a non-modal hint; ordinary Web hosts render no Desktop-only entry.
- **Native plugin configuration**: the Dock reuses upstream plugin forms through its own SDK slot aliases, without redeclaring the official settings or plugin-manager slots. Injection, stores, locale and nested child-slot lifetimes remain attached to the original plugin; independent settings cards keep their existing entry points.
- **Plugin changes without stale pages**: Desktop refreshes the Dock document after a runtime restart even when the private carrier URL stays unchanged. Ordinary tab switches still keep drafts mounted; a refresh with unsaved edits requires saving, returning to editing, or explicitly discarding them.
- **ChatGPT sign-in**: when the DSH 0.1.5 authorization and OpenAI Codex provider services are present, a first-level settings section starts the official ChatGPT OAuth flow with one click and continues in the system browser.
- **bai provider onboarding**: `Settings → Models` and the Dock's combined `AI settings → Models and capabilities` page place bai first, then offer browser sign-in, explicit Key authorization, automatic model sync, and manual Key entry. A successful check discovers `/v1/models` and writes the official `llm-pi-ai` provider profile. Billing and Key management open the supplier console.
  On first use, **Sign in & unlock** opens browser authorization in one click. **Visit relay website** in Models opens the public homepage separately. After authorization, the local Host confirms the result and DSH restores the window that started the connection. After dismissing onboarding, open the model list in the chat composer to connect or manage access, or search for “Model Relay” in the Dock.
  A successful model sync confirms catalog access. Check the account balance before the first paid message. An account credit rejection links to the wallet. A key limit or model permission rejection links to key management. Opening either page leaves the failed turn untouched.

  Expand **Recent relay requests** in the model menu or relay settings to inspect an interrupted stream. The Host keeps up to 32 recent attempts in memory for 30 minutes and clears them when credentials change. A retry has a new client ID and a reference to the first attempt. The adapter preserves an existing client ID header. In that case the displayed local ID stays on this device. The client ID is for correlation and provides no server-side deduplication guarantee.

  **Copy details** copies one record with IDs, timing, request type and outcome. Records omit keys, account identifiers, chat text and raw errors. Refreshing the list reads local metadata only. **Reload this panel** restores a failed settings panel without resending a chat turn or resetting adjacent forms.

The Desktop home workspace selector and sidebar project creation use the same centered folder form. The home selector also lists existing projects; selecting one opens it without renaming it. Browser-only hosts retain the official directory browser.

While editing a native directory path, delayed composer autofocus cannot cancel the editor. Deliberate pointer/Tab navigation, other dialog targets, closing and window-focus loss keep their normal behavior. This narrow plugin guard does not modify the official directory browser.

The docked native file-preview toolbar reserves space for the retained terminal/browser workbench controls, keeping both sets of actions directly accessible. Native fullscreen controls keep their own layout.

## Pick up a conversation

- Search by project name, folder or conversation title with Ctrl+K. The workspace picker groups projects inactive for 30 days. Current, pinned, running and pending work stays out of that group. Opening an item uses the existing folder and session.
- Choose Drafts to return to an unsent message. Only session and project names appear. The editor owns the text and attachments. Text can survive a restart while temporary attachments and side chats cannot.
- Resume previous work reopens the last conversation you viewed, including its saved view and draft. Up to 64 recent session and workspace identifiers, environment identifiers and visit times are kept locally. Empty sessions without a draft are skipped. Moving, archiving or removing a target can make it unavailable.
- Use Branch from this message next to a sent prompt to keep the conversation through that prompt and continue separately. The original and its later replies stay in place. No prompt is resent. Completed replies retain the built-in branch action.

## Composer

In 5.6.0, **Send options** beside the composer sends the current draft through the native input controller, including its ordered attachments. **Send now** starts an idle session. During a run, **Queue for next turn** leaves the draft with the Host inbox, and **Steer current task** delivers it at the next step boundary. To stop work, use the native Stop button, review the queue, then send a fresh draft once the Host shows the intended state. **Interrupt and prioritize** is unavailable because the SDK cannot atomically cancel and admit a priority replacement.

**Side conversation** opens a separate short thread for this session. **Quick read-only question** uses a fresh snapshot for each question. Both leave the main draft and history intact. The Host uses the session's supported direct inference provider with tools disabled. The local Host route is provided by the remote-web-ui plugin. The paired phone uses its own scoped route and reconciles an unconfirmed ordinary submission against recent Host history before reusing its original request ID.

Click **Side chat** in the desktop composer to ask a follow-up. The adjacent arrow opens **Quick read-only question** for a one-off answer. While a task is running, the same menu also offers **Queue for next turn** and **Steer current task**. Typing `/side` or `/btw` followed by an optional question also opens the panel. You can scroll the conversation and edit the main draft while the answer arrives. Enter sends a question, Shift+Enter adds a line, and Escape in the panel returns focus to the main draft. Questions accept up to 2,400 characters and stay editable if the request fails.

To ask about a passage, select up to 800 characters within one user message or assistant answer and choose **Ask about selection**. Review or remove the quote before sending. The Host checks it under the same privacy policy as the question. After a privacy hold, **Use only my current question** excludes both the quote and earlier context.

Plugin Options prefers registered native sections and row pages. For enabled package rows with an explicitly auto-generated Host schema, it can render non-secret boolean fields and save edits against the revision shown. Unsupported fields stay with the plugin's own interface.

## Install

### From npm (recommended)

```sh
dsh plugin --profile web add @linxin666/dsh-client-ui-web-ui-settings
```

### From the repository (development)

```sh
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-web-ui-settings
```

Restart `dsh web` for the section to appear in the settings page.

## Security model

Changing or removing bai credentials invalidates the cached account overview and prices. Late responses cannot replace the new account’s data. Estimates require an unambiguous route and complete rates.

The Skills page in Desktop's Extension Dock retains local inventory and import actions alongside a Skill market tab. That tab reuses the community market's original settings section through the public slot bridge. First activation is confirmed by the native host, not this unprivileged document; cancellation leaves the profile unchanged. Switching to local skills preserves the mounted market form and its draft.

Desktop plugin details expose the original `plugins.row.config` keyed pages in an unprivileged Dock document. The selected package is matched exactly against registered `<package>#<entry>` keys; these forms retain the plugin's own controls and persistence rather than replacing redacted configuration objects. Standalone Settings cards remain available. Unavailable pages show a message instead of silently opening another plugin.

- The ChatGPT surface calls the official `ctx.authorization` flow for `llm-pi-ai/openai-codex`; it does not read, copy, import, or rewrite the OAuth grant.
- The local HTTP bridge returns only flow status, bounded notices, prompts, and credential-presence metadata from `describeRecord`. Access tokens, refresh tokens, and stored record payloads never enter the browser bundle or bridge response.
- Authorization routes use the same loopback, canonical Host, same-origin, and authenticated-proxy checks as the settings bridge. Provider errors are reduced to stable codes before crossing the boundary.
- The bai provider uses the official `llm-pi-ai` `openai-completions` configuration capability. It does not replace the official `ModelDirectory`; models come from `/v1/models` for the user-owned Key.
- Model discovery can retry a transient gateway or connection failure once within a shared 15-second deadline. A failed refresh keeps the last working list and shows its last successful sync time when available. A rejected key requires sign-in again. Switching accounts invalidates pending reads and cached balances, usage and prices.
- The sign-in check waits at most 2.5 seconds for the model directory and account status. A confirmed authorization failure keeps the draft. If the status service is unavailable, the host handles the original send. Model discovery never resubmits a prompt or a budget operation.
- The bai Key enters the official credential service only through a protected local POST route. The route returns presence, model count, and model names only; it never returns the Key or writes it to settings files, URLs, or logs.
- Browser connection starts only on a guarded local request. A temporary listener binds to `127.0.0.1`, accepts one form POST from the exact bai origin with a random 256-bit state, and expires after five minutes. The website asks the user to authorize a Key; passwords and website sessions stay on the website. Cancelling or plugin disposal closes the listener. An authorized write already in progress settles before another action. Account balance remains in the console.
- Chat has no independent bai sign-in or promotion button. Only a selected or effective default bai route without authorization opens the sign-in/top-up dialog; ordinary model pickers and official/third-party sends remain untouched. The guard reads the official session ModelDirectory and retains drafts and attachments. A genuinely new user starts with a non-routable bai sign-in placeholder, not an invented catalog model; authorization prefers `deepseek-flash` when returned by bai, otherwise its first available model. Initial writes wait for the official successful-startup commit. Passive startup opens no browser. Existing defaults, official grants and other providers are preserved.
- The host resolves the locally stored Key for `/v1/models` on startup and every five minutes, with a protected manual refresh action. Concurrent refreshes share one request. Failed, oversized, empty or obsolete responses retain the last model list. Refresh and renewed authorization retain provider configuration and per-model capabilities. First-user detection distinguishes SDK-populated fields from user configuration and respects existing official, OAuth and API Key grants. Keys never enter responses, URLs or model-refresh events. Top-up is a browser action only; no payment is automated.
- A new bai turn failure classified as `AUTH` or HTTP 401 also opens browser reauthorization when a rejected Key remains stored locally. The observer uses the official retained Session event source and actual request provider; old history, other providers, rate limits and transport failures never trigger bai login. Credentials and conversation history are not erased, and failed prompts are not automatically resent.

## Proxy configuration

The bridge remains loopback-only when `trustedProxyHosts` is empty. An authenticated reverse proxy on the same host may opt in an exact authority and name the environment variable carrying its shared token:

```yaml
- id: ui-web-ui-settings
  config:
    trustedProxyHosts:
      - dsh.example.com
    proxyTokenEnv: DSH_WEB_UI_SETTINGS_PROXY_TOKEN
```

Keep the token out of profile configuration. The proxy must authenticate before forwarding, replace the internal token header, and forward only to DSH's loopback listener.

## Known limitations

- The section shows on the dsh settings page only when its prerequisite (`@deepseek-ai/dsh-client-ui-settings`) is present.
- The Extension Dock shortcut additionally requires a Desktop host advertising the narrow `extensions.open` capability.
- ChatGPT sign-in requires the host authorization service and a registered `llm-pi-ai/openai-codex` flow. Opening the OAuth page also requires a local Desktop/system-browser environment.
- Authenticated-proxy mode does not provide authentication itself; deployments without a correctly ordered proxy must leave `trustedProxyHosts` empty.
- bai balance, top-ups, Key revocation, and account management remain in the bai console; this package does not proxy payments or hold a project-shared Key.
