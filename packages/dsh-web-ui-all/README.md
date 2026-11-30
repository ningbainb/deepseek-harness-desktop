# @ningbainb/dsh-web-ui-all

English | [中文](README.zh.md)

The one-click aggregate package for the whole dsh web UI family: installing it brings every functional plugin (task-board / git-graph / pet / remote-web-ui / live-stats / chat-artifacts / web-ui-settings) plus the skin family (`dsh-skins`, skin assets bundled inside). The compat bridge layer is folded into this package (`src/client`), so no separate compat npm package is needed.

## What it is

- **One install, everything on**: its dependencies pull in all sub-plugin packages (dsh-client-ui-aionui-panel / dsh-client-ui-task-board / dsh-client-ui-git-graph / dsh-pet / dsh-remote-web-ui / dsh-live-stats / dsh-chat-artifacts / dsh-ssh / dsh-client-ui-web-ui-settings / dsh-skins).
- **Aggregation carrier**: `cordis.patch.yml` aggregates the `insert` lines of each sub-plugin, mounted through the dsh plugin profile mechanism.
- **Streaming-friendly compatibility**: text and Markdown changes inside conversations do not sweep the sidebar layout. Shell replacement, sidebar mutations and sidebar resizing still refresh compatibility attributes; pending work is cancelled when the plugin is disposed.
- **One Dock shortcut**: keep the Desktop footer Dock entry and its original action. The upper compatibility shortcut is present only on shells without that footer entry; late mounts and sidebar replacement do not leave duplicate shortcuts.
- **Native-first navigation**: use the visible DSH turn rail when available; retain a compact fallback for older conversations and narrow layouts where the native rail is hidden. Window resizing switches between them without showing duplicate turn rails. Empty conversations do not show inactive navigation; imported scrollable output retains the bottom action even without user turns. A visible, enabled native bottom action takes precedence over the compatibility button; at the bottom, the inactive compatibility button is hidden. Navigation recovers after container replacement or remounting.

## Install

### From npm (recommended)

```sh
dsh plugin --profile web add @linxin666/dsh-web-ui-all
```

### From the repository (development)

```sh
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
node scripts/link-profile.mjs
dsh plugin --profile web add link:$(pwd)/packages/dsh-web-ui-all
```

Restart `dsh web` for the plugins to take effect.

## Known limitations

- Every sub-plugin activates together. For only a subset, install that sub-plugin package directly.
- Do not install the aggregate package alongside the standalone package of the same plugin (e.g. @linxin666/dsh-liangshen); run `dsh plugin remove` on the old package before switching.
- Dependencies on the `@deepseek-ai/*` SDK are pinned; compatibility follows the repository's release cadence.
