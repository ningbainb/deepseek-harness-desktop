# dsh-im-hub

English | [中文](README.zh.md)

## What it does

Provides a lightweight, zero-native-dependency 4-channel domestic IM gateway (**Feishu WebSocket**, **DingTalk Stream**, **WeCom Webhook & App Callback**, and **Generic HMAC Webhook**) with a unified semantic core, per-conversation serialization, slash commands (`/new`, `/stop`, `/status`, `/workspace`, `/approve`, `/reject`, `/help`), and dual-side tool approval sync alongside built-in `@tencent-connect/dsh-qqbot`.

Feishu and Lark long connections use the official Feishu Node.js SDK for binary events, heartbeats, and acknowledgements. WeCom app callbacks validate the signature and recipient before accepting a text message. Accepted callbacks and duplicate deliveries receive a prompt acknowledgement, while an overloaded queue returns HTTP 503 so the sender can retry. Acknowledgement indicates queue admission. The assistant's reply arrives separately.

## Security model

IM turns use a workspace registered in the desktop host and accessible to the local desktop profile. The configured default and `/workspace <path>` must match a registered directory. With no default, IM selects the first registered directory the profile can access. Workspace access is checked again before each turn.

Desktop encrypts `im-hub.json` in the selected `DSH_HOME` with a key protected by the operating system. This covers channel secrets, webhook URLs and outbound headers. On first read, Desktop replaces an older settings file atomically. A failed replacement leaves the previous file in place for retry. Keep `desktop-credential-key.json` with the encrypted settings on the original OS account. Standalone Hosts retain their private JSON format.

**Reinstalling an older build after successful migration** requires a separate Home with older-format settings. Saving settings in the older build can overwrite the encrypted records. If installation fails before credential migration, the legacy file is still in its original format.

## Approval review

An explicitly allowlisted sender can approve from the bound conversation after delivery of a complete review. The Host matches the tool name, call ID and open approval against the original session. With several pending notifications, use the ID in the notification. A desktop or mobile decision withdraws the matching IM request.

The desktop approval endpoint keeps the `accepted` flag and returns `status`. A matching Host receipt returns HTTP 200, `confirmed` and `accepted: true`. A submitted decision awaiting confirmation, including a standalone installation without a receipt provider, returns HTTP 202, `submitted` and `accepted: false`. If the Host loses the submission acknowledgement, the endpoint returns HTTP 202, `unconfirmed` and `accepted: false` and suppresses further attempts for that request. Check the original session for the outcome. An unavailable request returns HTTP 409, `unavailable` and `accepted: false`.

The channel can display a small set of complete, literal arguments, including `npm test`, `pnpm test`, `git status` and certain zero-argument tools. For free-form commands, credentials, paths, an additional approval reason, ambiguous calls or an open channel, open the original session for the full review. IM still supports rejection. This fallback works when dual-side approval is disabled. A generic webhook needs a signed channel and its configured HTTPS destination for direct approval.

## Attribution

Unified semantic core and lightweight channel adapter architecture adapted from [`xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) (MIT License) for Community DSH Desktop integration.
