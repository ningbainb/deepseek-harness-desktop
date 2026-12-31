# DSH Remote Web UI


English | [中文](README.zh.md)
Mobile history and live updates distinguish user input from kernel context by source. Runtime, clock and skill catalog events retain their sequence and time without sending internal prompt text to the phone. User text, retries and legacy input without a source remain visible.


**DSH hosts** in the session header and remote panel lists the current local Runtime and its installed version. Registering an HTTPS origin saves an offline bookmark scoped to this profile. The catalog accepts local desktop requests only. A remote Host needs an authenticated transport and identity verification before it can serve sessions or approvals. The current SDK integration exposes local workbench capabilities; SSH entries and paired phones retain their own management screens.
> 移动端远程控制 + 一键远程更新：扫码配对后用手机远程使用当前 dsh web 工作区；
> 点击侧边栏更新按钮自动检查并更新 dsh-web-ui 全家桶。

This repository is an external plugin package for DeepSeek Harness (DSH):
scan-to-pair mobile remote control for the dsh web GUI, plus a one-click
self-update for the dsh-web-ui family. It is a single dual-face package — the
host half owns pairing tokens, device sessions, the `/api/pair` route family,
and, by default, the `/api/update` surface; the browser half renders the sidebar-foot
entries (the download trigger and the phone icon beside the settings button),
the pairing panel with a QR code, live device status, and stop/refresh/copy
actions, and the update panel that probes and runs the update.

## What it does

- **Entry**: a phone icon in the sidebar foot, next to the settings button.
- **Panel**: "移动端远程控制" title, "扫码或在手机上打开链接，即可远程控制当前工作区"
  subtitle, a "手机扫码连接" card with the status area ("等待手机连接" + status
  badge), a large QR code, the "无法扫码？可以在手机上打开链接" hint, and three
  buttons: 停止 / 刷新二维码 / 复制链接.
- **Phone side**: scanning the QR binds the phone with a one-time,
  time-limited token and lands it on the **standalone mobile surface at
  `/m`** — a thin client purpose-built for a small screen (see
  [Screenshots](#screenshots)), not the desktop UI squeezed into a phone.
  The link carries a `workspace` parameter so the phone lands in the same
  workspace the desktop was looking at.
- **Security**: one active one-time token (a refresh invalidates the old
  link; an accepted token cannot be reused; tokens expire). 停止 revokes
  every paired device and the current token, and closes that device's mobile
  live stream immediately. The default `remoteApiMode: mobile-only` denies
  every non-loopback full `/api` request, including requests with a valid
  paired cookie; the phone uses the separately authorized `/m/api` channel,
  where Workspace/Session ownership is checked on every resource request.
  Set
  `remoteApiMode: legacy-full-api` only for compatibility with old full
  `/api` clients; that mode does not provide Workspace/Session-level resource
  isolation. In legacy mode, `requirePairingForLan` remains the pairing gate.
- **Live status**: the desktop panel mirrors the pairing state in real time
  (waiting → connected → disconnected) over an SSE stream.
- **Remote update**: the download trigger in the sidebar foot (left of the
  phone icon) opens the update panel, which probes the npm registry for the
  installed `@linxin666/dsh-*` family releases. When a newer release exists
  the panel runs the update automatically (`pnpm update` inside the owning
  dsh profile; when pnpm is missing it falls back to `corepack pnpm` and
  then `npx --yes pnpm`, and on Windows the command runs through `cmd.exe`
  so npm-installed `.cmd` shims resolve; the loopback-only
  `/api/update/status` + `/api/update/run` endpoints drive it) and asks for
  a dsh web restart to pick it up. Local
  link installs (development mode) are detected and report the npm state
  without updating.

## Configuration

| Option | Default | Contract |
| --- | --- | --- |
| `embeddedUpdateRoutes` | `true` | Register this plugin's `/api/update/status` and `/api/update/run`. Set `false` when the profile mounts the dedicated `@linxin666/dsh-update` plugin as their sole owner. |

This is a startup composition option: changing it requires remounting the
plugin. Standalone installations keep the embedded updater by default. A
Desktop profile that also mounts `dsh-update` must set
`embeddedUpdateRoutes: false` on its `web-ui-remote-web-ui` node, preserving
the existing node configuration and the `web-ui-update` mount. The browser
continues to use the same `/api/update/*` paths through the dedicated owner;
pairing and mobile routes remain available. Desktop's native application
updater is a separate capability and is unaffected.

Route ownership stays strict: duplicate registrations fail. If any route in
the remote batch fails to register, earlier registrations are rolled back in
reverse order; cleanup attempts every disposer and reports cleanup failures.
The loopback update fence and pairing authorization rules are unchanged.

## Screenshots

The phone surface on a 390pt viewport. Light is the default theme; a
sun/moon toggle in every header flips to the dark palette at any time.

- **Workspaces** — the roster, each row a workspace with its own sessions:
  ![Workspaces](docs/screenshots/mobile-workspaces.png)
- **Sessions** — one workspace's sessions, headed by the 新建会话 button
  (creates a blank session attached to the workspace and opens it
  immediately):
  ![Sessions](docs/screenshots/mobile-sessions.png)
- **Chat** — messages with the desktop fold discipline (collapsed
  深度思考 reasoning and 工具 tool-call rows), a pinned composer with
  模型 / 权限 chips, and a live stream while the agent works:
  ![Chat](docs/screenshots/mobile-chat.png)
- **Model picker** — the bottom sheet with a provider-grouped catalog and a
  思考强度 section per model (the same `session.models` directory the
  desktop uses):
  ![Model sheet](docs/screenshots/mobile-model-sheet.png)

## Requirements

### Bind and access boundary
The package owns a small `web-startup` Cordis override through the public
`@deepseek-ai/dsh-cmdline` / `webStartup` seam; it does not modify official
DSH source files. The default remains the official loopback posture.
Passing `dsh web --host 0.0.0.0` is an explicit LAN request recorded at the
app-owned seam, but the current official DSH web runtime still rejects
`0.0.0.0` with its safety guard. This package does not bypass that guard,
so packaged LAN A/B is not a delivery gate for this round.
The package still keeps non-loopback access behind pairing and the default
`mobile-only` API channel; `--trusted-host` only expands the
transport trust list when a deployment intentionally uses another authority.
For packaged Desktop, the default is also loopback. The
`DSH_DESKTOP_REMOTE_HOST=0.0.0.0` setting only forwards an explicit
request; the current official runtime still rejects it. The value is read in
Electron main and is not renderer-controlled.

- A DSH installation whose `dsh` CLI supports profiles (`dsh --profile`,
  `dsh plugin`) — the profile/bundle mechanism this package rides on.
- LAN use requires a DSH build that explicitly permits all-interface binding.
  The current official runtime rejects `0.0.0.0` during startup, so the
  command above is only an optional field-validation path, not a delivery gate
  for this round. With the default
  `127.0.0.1` bind the panel
  shows an explicit explanation instead of a dead QR code — unless a public
  base URL is configured (see "Remote access over the internet" below),
  which makes the QR reachable from anywhere without rebinding. The panel's
  mint/stop endpoints are loopback-only by design: a desktop browser
  opened at the LAN URL sees a "配对面板仅限本机使用" banner instead —
  open the panel at `http://127.0.0.1` and let the phone use the paired
  link.
- For the one-click public tunnel (`autoTunnel`), `cloudflared` is
  a package dependency. Normal installation prepares its binary in postinstall;
  if the installer skips scripts or the app runs from a read-only ASAR, the
  first run downloads it to the profile-local
  `$DSH_HOME/runtime-bin/cloudflared`. With normal network access no
  user-side installation, account, or domain is needed — a Cloudflare quick
  tunnel is free and anonymous.

## Security model

The phone loads a static page and exchanges a one-time pairing code for its own device cookie. Mobile requests and event streams require a live pairing and the matching user scope. The desktop still authenticates administrative operations such as issuing codes and revoking devices.

Paired devices can search user messages and assistant replies in their authorized sessions. The host limits each query to the granted session IDs and rechecks access before returning excerpts. The search API excludes titles, reasoning and tool output. If the index is unavailable, the request stays blocked.

In 5.6.0 the phone composer can send an ordinary turn, queue it while the Agent is busy, or steer at the next step. Expand **Pending** to withdraw a queued occurrence or turn it into steering. These actions use the Host inbox and require access to that session. If a prompt receipt is lost, keep the tab open and retry the original text in the same mode. The client checks recent history and reuses its request ID for Host deduplication. Atomic interrupt-and-prioritize is unavailable in this SDK.

**Side conversation** keeps a short independent thread. **Quick read-only question** starts each question from a fresh snapshot. Both send up to six recent visible messages (4,800 characters total) to the session's model and expose no tools or local files. The Host checks pairing and session access again before returning an answer. Only direct inference routes from the supported DeepSeek and pi-ai adapters qualify. The desktop uses the same read-only operation. Side history lives in the client, with up to 20 lines per thread. Closing the application or leaving the mobile chat clears that history.

Type `/side` or `/btw` in an open chat, optionally followed by a question, then press Send. The question opens in the side panel for review. Press Ask there to contact the model. Questions are text-only and accept up to 2,400 characters. If the selected model cannot answer, the question stays available to edit.

The mobile adapter delegates already-authorized requests through a plugin-owned SDK Peer with the local owner's principal and `interactions: none`. Pairing, method allowlists, Workspace/Session ownership checks and revocation remain mandatory before delegation; this Peer grants no new phone endpoints or forwarded-event participation. Wire input cannot select the Peer, and its lifetime ends with the plugin context.

Mobile model selection rejects the desktop Antigravity CLI provider. Antigravity OAuth is reserved for direct local interaction.

The phone's **Add images** control accepts up to three PNG, JPEG, WebP or GIF images, up to 2 MiB combined. The Host admits images with the original content and name in the selected send mode. Closing or changing chats clears local image drafts. File receipt uploads remain available in the desktop composer.

On phones and tablets, an artifact tool's disclosure shows its native execution record. Interactive plugin previews use the guarded desktop container.

## Install

The published npm bundle is `@linxin666/dsh-web-ui-all`. To install only this plugin, use the package name below.

```sh
# Recommended: install directly from npm
dsh plugin --profile web add @linxin666/dsh-remote-web-ui

# Or from the repository (development loop)
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-remote-web-ui

```

Restart the profile (`dsh web`), then open the phone icon in the sidebar
foot. The plugin's `cordis.patch.yml` inserts the single plugin row that
mounts both halves.

> `github:<org>/<repo>` installs work for a standalone repo whose package
> sits at the root (the `prepare` script builds `lib/` during install;
> pnpm ≥10 blocks that until you copy the printed key into the profile's
> `pnpm-workspace.yaml` `allowBuilds` and re-run). Monorepo subpackages
> use the `link:` form above.

## Use

1. Start `dsh web` on loopback by default. Only a DSH build that
   explicitly permits all-interface binding should receive
   `--host 0.0.0.0`; the current official runtime rejects that option.
   For actual phone acceptance today, use the `autoTunnel` or manual
   tunnel path below.
2. Click the phone icon → the panel mints a fresh one-time QR.
3. Scan with the phone (or open the copied link): the phone binds and
   lands on the **standalone mobile surface at `/m`** — no desktop UI on a
   small screen. The surface is deliberately thin:
   - workspaces straight away (a 新建会话 button lives on each workspace's
     session list: it creates a blank session attached to that workspace via
     the host's `session.create` and opens the new chat immediately),
   - one workspace's sessions load **incrementally** (20 rows per page,
     "加载更多会话" continues; never the whole list at once),
   - opening a session fetches its chat content **on demand** (history
     pages, "加载更早的消息" goes further back),
   - a live stream shows new messages as they arrive, with a prompt box
     for sending your own (**Enter sends and Shift+Enter inserts a newline
     by default**; set `mobileEnterToSend: false` to make Enter insert a
     newline and reserve sending for the 发送 button),
   - a **light-first theme**: the surface ships a light palette by default;
     a sun/moon toggle in every header flips to the dark palette and the
     choice persists across visits (localStorage),
   - messages render with the desktop fold discipline: reasoning hides
     behind a collapsed 深度思考 disclosure, tool calls behind a collapsed
     工具 row (tap to see each call's arguments), very long answers behind
     an explicit 展开全文 toggle, and each row carries its time — and
   - a composer toolbar carries the **model** picker (provider-grouped
     catalog with a 思考强度 effort section per model) and the **权限**
     picker (permission presets; 完全权限 requires an explicit confirm
     step). Both ride the host's own `session.models` /
     `session.selectModel` RPCs and the `/permission` command — the phone
     changes the same session settings the desktop would.
4. The desktop badge flips to 已连接 in real time; it falls back to
   offline/断开 when the phone leaves.
5. 刷新二维码 invalidates the old link and issues a new one. 停止 revokes
   mobile access: paired devices 403 on their next request, including their
   live stream.

The mobile surface is fully self-contained in this plugin: the `/m` page
and its data channel (`/m/api`) are served by the plugin's own routes and
need **no harness source changes** — the phone's RPC calls ride the
plugin's `/m/api` proxy (which delegates to the host ApiProxy service and
pages `session.list` itself), so the tunneled Host never has to enter the
connection plugin's trust fence. The phone is gated by its paired-device
cookie and an explicit method allowlist (settings/credentials/host-action
domains are never reachable from the phone; model reads/writes are limited
to the advisory `session.models` / `session.selectModel` pair, creation to
`session.create` (workspace id only — the phone never names a working
directory of its own), and the permission picker only ever sends the
mode-agnostic `/permission` command
through the already-allowlisted `session.prompt`); every live frame is
re-checked against Session ownership and device revocation aborts the stream
immediately; the live stream arrives over Server-Sent Events on
`/m/api/events.mux`.

### Behavior notes

- The mobile composer sends on Enter by default (Shift+Enter inserts a
  newline). Set `mobileEnterToSend: false` in the plugin settings card (or
  the profile patch) to make plain Enter insert a newline instead; sending
  then happens only through the 发送 button. The phone reads the flag
  through its own `/m/api` preferences method when a chat opens. On
  browsers that support `field-sizing: content`, the input grows with the
  draft up to its 120px cap in either mode.
- The default `remoteApiMode: mobile-only` rejects non-loopback full `/api`
  requests, even with a paired-device cookie. The phone-facing `/m/api`
  channel performs its own pairing and resource checks; loopback
  (127.0.0.1) remains unaffected. Set `remoteApiMode: legacy-full-api` only
  for old full `/api` clients. In that compatibility mode, set
  `requirePairingForLan: false` only if you intentionally accept open-LAN
  access; Workspace/Session-level resource isolation is not available there.
- The QR link is built from the machine's non-internal IPv4 literals; a
  multi-homed host (Wi-Fi + wired, or a proxy/VPN virtual adapter) shows a
  radio picker so you can advertise the network the phone can actually
  reach. The first literal is the default. When `publicBaseUrl` is set, the
  picker adds a 公网地址 option on top — the default QR then uses the
  public base, and picking a LAN literal re-mints an in-network link.
- A configured `publicBaseUrl` satisfies the reachable-bind requirement on
  its own: `dsh web` bound to `127.0.0.1` (no `--host 0.0.0.0`) still mints
  working public QR links through the tunnel.

## Remote access over the internet (tunnels)

### One-click public tunnel (recommended)

Turn on `autoTunnel` in the plugin settings card (or set
`autoTunnel: true` in the profile patch). The plugin then runs its own
Cloudflare quick tunnel — `cloudflared` is prepared in the writable
profile-local runtime directory, with no account or domain needed — and wires
everything itself:

- the minted `https://xxx.trycloudflare.com` URL becomes the QR base, so a
  phone anywhere can pair. The panel shows the tunnel status (starting /
  running / failed with the reason), and a crash is restarted
  automatically with backoff.

The QR stays LAN-only until the tunnel reports its URL, and a tunnel
restart mints a NEW hostname — the plugin clears the old link and mints a
fresh one, so users never touch configuration. Note that a quick tunnel is
public: anyone with the URL can load the static page; the pairing gate is
the real fence, and the phone's data channel (`/m/api`) is protected by
its own paired-device gate plus a method allowlist — the tunneled Host
never needs to enter the connection plugin's trust fence, so **no profile
or harness customization is required for the auto tunnel to work**.

### Manual tunnels (bring your own)

The QR link is normally a LAN URL, so a phone outside the house cannot use
it. Point a tunnel at the dsh web port and tell the plugin its public
address — the QR is then built from the tunnel URL and the phone-facing
pairing fence trusts the tunneled host. Two knobs are involved:

- **`publicBaseUrl`** (plugin config, in the profile patch or the settings
  card): the public origin, e.g. `https://foo.trycloudflare.com`. The QR
  link is built from it, and `accept`/`heartbeat`/`status` accept its host.
  Malformed values are ignored with a warning (LAN-only behavior kept).
- **`--trusted-host <authority>`** (dsh web flag): the transport-level
  `/api` fence of the connection plugin must accept the public host too —
  without it every `/api` request through the tunnel 403s *before* the
  pairing layer (the plugin's own fence only covers the `/api/pair`
  routes). Pass the public host (or `host:port`) exactly as the tunnel
  forwards it.

### Cloudflare Tunnel (quick tunnel — no account, no domain)

Install the client once (macOS: `brew install cloudflared`; other systems:
grab the `cloudflared-darwin-{arm64,amd64}` binary from the official GitHub
releases). Then:

```sh
# 1. Expose the local port (whatever dsh web is listening on):
cloudflared tunnel --url http://127.0.0.1:3080
#    prints something like: https://xxxx-xxxx-xxxx.trycloudflare.com

# 2. Start dsh web with that host trusted; keep the server on loopback by
#    default:
dsh web --trusted-host xxxx-xxxx-xxxx.trycloudflare.com
```

Then set `publicBaseUrl: https://xxxx-xxxx-xxxx.trycloudflare.com` in the
profile patch (or the plugin settings card — it hot-reloads). Open the
phone icon at `http://127.0.0.1`, scan the QR from anywhere: the phone
binds, reloads into the mobile surface, and heartbeats keep it online.

Notes:

- Quick tunnels are free and need no login, but the hostname is random per
  run: every `cloudflared` restart changes it, so update `--trusted-host`
  and `publicBaseUrl` together. Cloudflare documents no uptime guarantees;
  in-flight-request concurrency is capped (HTTP 429 past it), and **Quick
  Tunnels do not forward Server-Sent Events**. `Tailscale Serve` (and
  `tailscale serve` on a single port) behaves the same way. SSE is how the
  phone receives **live messages** in real time, so over a quick tunnel or
  Tailscale Serve the mobile chat falls back to polling: the phone still
  sends and receives messages (everything else rides plain HTTP, which does
  forward), only a new message may arrive a few seconds late instead of
  instantly. The plugin polls `session.history` on a short interval once the
  SSE channel goes silent, and resumes streaming as soon as SSE works again.
  For true real-time push, point the QR at a tunnel that forwards SSE — a
  Cloudflare **named tunnel** (domain hosted on Cloudflare, see below), or a
  plain TCP port forward (LAN address, the `tailscale up` virtual-interface
  address, or a manual `ssh -L` / cloudflared TCP tunnel to the port).
- A quick tunnel is public: anyone with the URL can load the static page.
  The pairing gate is the real fence — unpaired devices get 403 on every
  `/api` call — so keep `requirePairingForLan` on.
- For a stable hostname, create a named tunnel from the Cloudflare
  dashboard (Networking → Tunnels; the domain must be hosted on
  Cloudflare) and use its hostname in the same two places. Reachability
  from mainland China is not guaranteed by Cloudflare; verify locally.
- Tailscale is an alternative for personal use that needs no plugin
  changes at all: its virtual-interface address (`100.x.y.z`) shows up in
  the QR's address picker automatically, and a phone on the same tailnet
  reaches it like a LAN host.

## Development

Work from this repository (no sibling checkout needed):

```sh
cd ~/code/dsh-web-ui
export NPM_TOKEN='<token>'   # only if private @deepseek-ai auth is still required
pnpm install
pnpm --filter @ningbainb/dsh-remote-web-ui run build
pnpm --filter @ningbainb/dsh-remote-web-ui test
pnpm --filter @ningbainb/dsh-remote-web-ui run typecheck
```

The peer APIs come from the official NPM SDK: every `@deepseek-ai/*` package
used here is declared in devDependencies (rc.6), and TypeScript/Vitest resolve
types straight from node_modules — no DSH source checkout is required. The
consumer-side `prepare` build (`tsdown.prepare.config.ts`) transpiles without
type checking, so git installs work without any harness checkout either.

## Checks

```sh
pnpm run typecheck
pnpm test
pnpm run build
```

## Harness contract dependencies

This plugin rides three harness seams that may not exist in older checkouts:

- **`api/gate` waterfall** (packages/client/connection): the /api route and
  event WebSocket upgrades emit this event after the trust fence so plugins
  can enforce application-level access control. Without it, revocation has
  no server-side teeth.
- **`sidebar.remote` foot seat** (packages/client/ui-sidebar): the sidebar
  declares and renders the seat the phone entry occupies.
- **LAN runtime connection fixes** (host-apiproxy `mintRpcId` fallback for
  insecure-context origins; the 20260808-branch connection loop opening the
  host stream after the mux stream): without them the browser runtime cannot
  run on a plain-HTTP LAN page at all (the mobile side of this feature).

The fence helpers (`isTrustedApiRequest` / `isLoopbackHostname`) are
reimplemented locally in `src/gate.ts` / `src/routes.ts`: the 20260810
upstream moved the trust fence inside the connection plugin and stopped
exporting them, so the pairing routes carry their own copy scoped to the
literals the QR links advertise.
See the Agent Notes `api-gate-and-sidebar-remote-seat` and
`lan-runtime-connection-fixes` in the harness checkout.

## Optional manual E2E: LAN pairing round trip

The unit/component specs cover the route family, the gate, and the panel. The
following field pairing procedure is optional and is not a delivery gate for
this round. The current official runtime rejects `0.0.0.0` at step 1. Repeat
it after any change to the wire contract or the connection loop:

1. On a DSH build whose official host seam permits it, start the server on all
   interfaces with a test workspace root:
   `dsh web --host 0.0.0.0 --port 3190 --workspace-root /tmp/remote-e2e`.
2. Open the **loopback** URL (`http://127.0.0.1:3190`) in a browser: the
   phone icon sits in the sidebar foot; the panel mints a QR instantly.
3. In a second tab (or a phone) open the **LAN** URL with the pair token
   (e.g. `http://192.168.1.7:3190/?pair=<token>`): the page accepts, sets
   the HttpOnly `dsh_pair` cookie, reloads, and boots the full UI — no
   console errors, and a generation round trip completes.
4. The desktop badge flips to 已连接 in real time; a LAN-origin desktop
   page instead shows the 配对面板仅限本机使用 banner and opens no status
   stream.
5. 停止 on the desktop cuts the phone off: its next `/api` request 403s
   (reconnect loops retry until a fresh QR re-pairs).

The public path is the same round trip through a tunnel (see "Remote access
over the internet"): loopback mint → phone opens the public QR URL →
accept → full UI. Both `publicBaseUrl` (plugin config) and
`--trusted-host` (dsh web flag) must name the tunneled host; the desktop
panel still opens at `http://127.0.0.1`.

## Known Limitations and Deferred Work

- **LAN binding is protected by the official safety guard**: the current
  official DSH web runtime rejects `--host 0.0.0.0`; this package does not
  bypass it. Physical LAN A/B is outside this delivery round.
- **Revocation is per-request**: a paired phone whose request is already in
  flight when 停止 lands completes that request; the next one 403s.
- **Device sessions are in-memory**: pairing state (token + devices) resets
  with the `dsh web` process.
- **No per-device management UI**: the panel shows aggregate status
  (waiting / connected N / offline); individual device revocation is
  deferred.
- **Quick-tunnel hostnames change per run**: a `trycloudflare.com` URL is
  random on every `cloudflared` start, so `--trusted-host` and
  `publicBaseUrl` must be updated together whenever the tunnel restarts.
  A named tunnel (fixed hostname) avoids the churn.
- **Dev HMR**: `dsh web --dev` polls every roster bundle by path, so
  rebuilding this package (its own `tsdown --watch`) hot-reloads the client
  bundle; no harness-side watcher is involved.

On Desktop, Side and BTW apply Privacy Shield immediately before model inference. When you ask about selected text, the Host checks the excerpt separately from the question and accepts up to 800 characters. If a request is held, you can edit it or select **Use only my current question** and retry. That option omits the excerpt, session snapshot and side conversation history. The Host still checks the question. The phone's side panel uses the same Enter-to-send preference as the main chat.

## Dependency rationale

`qrcode.react` (MIT, actively maintained, React 16–19 support) renders the
QR as a dependency-free SVG component — no canvas, no server-side image
generation. It is inlined into the client bundle at build time (like the
official skin/turtle-ui plugins inline their non-shared deps), so profile
installations need no extra runtime dependency beyond the dsh peer closure.
`schemastery` is the DSH-standard config schema validator.
