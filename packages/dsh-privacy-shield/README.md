# Privacy Shield

English | [中文](README.zh.md)

Privacy Shield adds a status badge to the composer and a Privacy & Security section to Desktop settings. Open the badge to inspect runtime checks, recently filtered activity and outbound hosts. Run the local self-check to verify the active policy.

## Controls

- Choose which official telemetry and request attachments to block. The Session Log preference is shared with General settings. The community build's anonymous analytics have a separate switch.
- Review the names of hidden environment variables and allow specific keys for process launches. Choose a persistent or per-launch anonymous ID.
- Select the checks and confirmation behavior for outgoing text. Enable sensitive file approvals and optional home path shortening for remote model context.
- Configure blocked domains, strict offline exceptions and the optional allowlist for tools that honor the subprocess proxy.

## Security model

The active desktop profile's local policy is stored under `<DSH_HOME>/privacy-shield.json`. Audit entries stay in a bounded in-memory buffer. The local owner can read or change policy through authenticated desktop pipe routes at `/api/dsh-privacy-shield`. Environment values and request bodies are excluded from the audit view.

By default, Desktop blocks optional Session Log uploads and preserves the content you send to the selected model. Text masking and sensitive file approvals are separate opt-ins. With prompt protection enabled, rules cover recognizable credentials, private keys, and credentialed connection strings. Generic entropy detection is optional. In confirmation mode, the Host masks history and tool results automatically. The current message can be approved for one send, and requests that cannot be fully masked still require explicit approval. Saved custom choices continue to apply.

With sensitive file approvals enabled, ordinary local previews open directly. Protected files require approval for each read. A remote execution host resolves its own paths and symbolic links, so each preview or tool call accessing a file there needs one-time approval. The desktop never resolves that remote path against a local directory.

The opt-in subprocess proxy requires a per-listener credential. It checks every resolved origin address, pins the connection to a verified address, and uses that address when tunneling through the Runtime's selected HTTP or HTTPS proxy. The original allowlist still controls explicit loopback literals.

Side and BTW questions use the Host policy immediately before inference. It checks the question, visible session context and prior side messages. A flagged request in confirmation mode stays local. Edit the question or exclude earlier context, then retry. Reversible redaction uses short-lived placeholders. The existing configured loopback exemption also applies.

## Design references

The local scanner uses independent TypeScript rules and Shannon entropy. Its rule categories follow [Gitleaks](https://github.com/gitleaks/gitleaks) and [Secretlint](https://github.com/secretlint/secretlint) (MIT). Domain allowlisting follows the proxy approach documented by [Anthropic sandbox-runtime](https://github.com/anthropics/sandbox-runtime) (Apache-2.0). Programs must honor the configured proxy for its allowlist to apply.
