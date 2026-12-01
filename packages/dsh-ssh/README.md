# dsh-ssh — Remote SSH operations plugin for DSH

English | [中文](README.zh.md)

Built on the capability list of [badseal/ssh-skill](https://github.com/badseal/ssh-skill), a remote SSH plugin tailored for DeepSeek Harness (DSH): a persistent connection pool inside the Host process + a Web GUI host-management panel + a Web terminal + Agent tools, all implemented through the official NPM SDK without modifying DSH source.

## Capabilities

| Capability | Description |
| --- | --- |
| Host management | CRUD, search, connection test; config stored in `$DSH_HOME/dsh-ssh.json`; supports key / password auth, passphrase keys, ProxyJump jump hosts (multi-level) |
| Config import | One-click parse of a standard `~/.ssh/config` (Host/HostName/User/Port/IdentityFile/ProxyJump etc.); existing aliases are skipped |
| Persistent connection pool | Reuses a long-lived connection per host (opposite of the ssh-skill daemon), automatically disconnects after 30 minutes idle, auto-reconnects on disconnect (up to 3 times) |
| Command execution | exec with a timeout (default 60s), stdout/stderr separated, output truncation guard (2MB) |
| Web terminal | xterm.js + WebSocket PTY terminal, auto-sizing, real-time output |
| Live monitor and actions | Linux CPU / memory / disk / load / processes / failed systemd units refresh every 3 seconds; open a terminal, terminate a process, or restart a failed service after confirmation |
| File transfer | SFTP upload (browser file picker, NDJSON progress stream), download (progress bar + browser save); remote directory browsing |
| Port forwarding | Local port-forward tunnel (listens on 127.0.0.1 only) to reach a remote database / intranet service; list / stop supported |
| Cluster execution | One command run concurrently across many hosts (filter by alias / environment / tag, default concurrency 8) |
| Agent tools | `ssh_list` / `ssh_exec` / `ssh_upload` / `ssh_download` / `ssh_tunnel` / `ssh_cluster`; GUI and Agent share the same host config |

## Security model

Every SSH handshake checks the destination's public key, including each ProxyJump hop. Existing OpenSSH `~/.ssh/known_hosts` records work with literal, wildcard and hashed hostnames. For a new host, choose **Hosts > Test**, verify the displayed SHA256 fingerprint with the administrator, then choose **Fingerprint verified, trust and connect**. Saved confirmations live in `~/.dsh/ssh-host-keys/` and also apply to Agent tools. A changed or revoked key stops the handshake before password or key authentication. During a planned rotation, independently verify the replacement and update the affected trust records. Host certificates require the OpenSSH client.

The config importer resolves multiple explicit aliases, wildcard defaults and exclusions in file order. It ignores conditional Match blocks and skips aliases that require ProxyCommand, HostKeyAlias or a nonstandard known-hosts file. Include files and executable directives are outside its supported subset.

- All `/api/dsh-ssh/*` routes are loopback-only (with same-origin checks) — the interfaces that execute commands against remote servers are not exposed to the LAN.
- Desktop encrypts the SSH configuration with a key protected by the operating system. The first read replaces an older JSON file in the selected `DSH_HOME` atomically. If encryption or replacement fails, the previous file stays in place so the operation can be retried. A standalone Host keeps its private JSON format (file mode 0600, directory 0700) and may store passwords and passphrases in plaintext. Its default Home is `~/.dsh`.
- To transfer SSH configuration from an earlier Desktop that used `~/.dsh/dsh-ssh.json`, select **Import older SSH hosts** in the desktop SSH Hosts panel. Only missing aliases are added to the selected Home. The import leaves the source file and existing aliases in place. Keep the OS-protected key file `desktop-credential-key.json` together with the encrypted configuration on the original OS account.
- **Reinstalling an older build after successful migration** requires a separate Home with its own older-format configuration. The older build can move encrypted records and create a replacement file when it saves. If installation fails before credential migration, the legacy file is still in its original format.
- Tunnels only listen on `127.0.0.1`.
- Before the Agent uses a tool, the host must first be configured in the GUI (or imported from ~/.ssh/config).
- `ssh_upload` / `ssh_download` read/write arbitrary local paths on this machine with host-process privileges (not through the bash sandbox) — same host-local-path semantics as ssh-skill, be aware of that permission surface.
- The remote output of exec / cluster is returned verbatim (not sanitized); a command like `env` may bring secrets from the remote environment back into the conversation log.

## Install

The published npm bundle is `@linxin666/dsh-web-ui-all`. To install only this plugin, use the package name below.

```sh
### 从 npm 安装（推荐）
dsh plugin --profile web add @linxin666/dsh-ssh

### 从仓库安装（开发调试）
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-ssh

```

After installing, **restart `dsh web`**: a "SSH" entry appears in the sidebar; the plugin description is injected into the Agent prompt automatically.

## Configuration

The settings panel (plugin config) toggles `announceToAgent` (whether to announce the plugin to the Agent) and `enabled` (master switch).

## Data

- Host config: `$DSH_HOME/dsh-ssh.json` (versioned, atomic write)
- Transfer staging: `os.tmpdir()/dsh-ssh-uploads/`

## Development

```sh
pnpm install --filter @linxin666/dsh-ssh...
pnpm --filter @ningbainb/dsh-ssh test    # unit tests: store + engine (embedded ssh2 Server + real sshd)
pnpm --filter @ningbainb/dsh-ssh build   # tsc types + tsdown dual-half artifacts
```

## Known limitations

- The remote target path of an upload must be an absolute path (relative paths are rejected).
- Download does not support a whole directory yet (download files individually); upload supports recursive directories (walks the local directory and transfers file by file).
- exec auto-reconnect on disconnect (up to 3 times) may re-execute non-idempotent commands — watch out for side effects on long commands.
- Every hop of a ProxyJump jump host must be a host alias already configured in this plugin.
- Resume (broken-transfer continuation) is not implemented yet.
- The transfer of Agent tools is a host-machine local path (same semantics as ssh-skill).
