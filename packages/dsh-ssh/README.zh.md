# dsh-ssh — 远程 SSH 运维插件（DSH 版 ssh-skill）

[English](README.md) | 中文

基于 [badseal/ssh-skill](https://github.com/badseal/ssh-skill) 的能力清单，为 DeepSeek Harness（DSH）定制的远程 SSH 插件：Host 进程内的持久连接池 + Web GUI 主机管理面板 + Web 终端 + Agent 工具，全部通过官方 NPM SDK 实现，不修改 DSH 源码。

## 能力

| 能力 | 说明 |
| --- | --- |
| 主机管理 | 增删改查、搜索、连接测试；配置存 `$DSH_HOME/dsh-ssh.json`；支持密钥 / 密码认证、passphrase 密钥、ProxyJump 跳板机（多级） |
| 配置导入 | 一键解析标准 `~/.ssh/config`（Host/HostName/User/Port/IdentityFile/ProxyJump 等），已有别名自动跳过 |
| 持久连接池 | 每台主机复用长连接（对应 ssh-skill 的守护进程），空闲 30 分钟自动断开，断线自动重连（最多 3 次） |
| 命令执行 | exec 带超时（默认 60s），stdout/stderr 分离，输出截断保护（2MB） |
| Web 终端 | xterm.js + WebSocket PTY 终端，自适应尺寸，实时输出 |
| 实时监控与操作 | Linux 主机 CPU / 内存 / 磁盘 / 负载 / 进程 / systemd 异常每 3 秒刷新；支持打开终端、终止进程和确认后重启失败服务 |
| 文件传输 | SFTP 上传（浏览器选文件，NDJSON 进度流）、下载（进度条 + 浏览器保存）；远程目录浏览 |
| 端口转发 | 本地端口转发隧道（仅监听 127.0.0.1），访问远程数据库 / 内网服务，支持列表 / 停止 |
| 集群执行 | 一条命令并发跑多台主机（按别名 / 环境 / 标签过滤，默认并发 8） |
| Agent 工具 | `ssh_list` / `ssh_exec` / `ssh_upload` / `ssh_download` / `ssh_tunnel` / `ssh_cluster`，GUI 与 Agent 共享同一份主机配置 |

## 安全模型

每次 SSH 握手都校验目标服务器的公钥，包括 ProxyJump 的每一跳。已有 OpenSSH `~/.ssh/known_hosts` 记录支持主机名、通配符和散列名。首次连接时，在**主机 > 测试**中查看 SHA256 指纹，与管理员核对后点**指纹已核对，信任并连接**。确认记录保存在 `~/.dsh/ssh-host-keys/`，Agent 工具也使用这份信任记录。密钥变更或撤销时，连接会在密码或密钥认证前停止。计划轮换主机密钥时，请独立核实新指纹并更新对应信任记录。主机证书需要使用 OpenSSH 客户端。

配置导入按文件顺序解析多个明确别名、通配符默认值与排除项。条件 Match 块中的设置不参与导入；需要 ProxyCommand、HostKeyAlias 或自定义 known-hosts 文件的别名会列入跳过项。当前支持范围不含 Include 文件和可执行指令。

- 所有 `/api/dsh-ssh/*` 路由仅限 loopback 访问（含同源校验）——对远程服务器执行命令的接口不会暴露给局域网。
- 桌面版使用操作系统保护的密钥加密 SSH 配置。首次读取时，原子替换所选 `DSH_HOME` 内的旧 JSON 文件。加密或替换失败会保留原文件，可再次重试。独立 Host 沿用本机私有 JSON 格式（文件权限 0600、目录 0700），其中可能含明文密码及密钥口令，默认 Home 为 `~/.dsh`。
- 较早的桌面版使用 `~/.dsh/dsh-ssh.json`。如需迁移，请在桌面 SSH 主机面板选择**导入旧版 SSH 主机**，把缺少的别名导入当前 Home。导入会保留源文件和已有别名。请在原系统账号下将加密配置和系统保护的密钥文件 `desktop-credential-key.json` 一同保存。
- **凭据迁移成功后重装旧版**时，请为旧版使用单独的 Home 及旧格式配置。旧版保存时可能移走加密记录并另建文件。如果安装在凭据迁移前失败，原文件仍为旧格式。
- 隧道只监听 `127.0.0.1`。
- Agent 使用工具前，主机需先在 GUI 中配置（或从 ~/.ssh/config 导入）。
- `ssh_upload` / `ssh_download` 以宿主进程权限直接读写本机任意路径（不经 bash 沙箱）——与 ssh-skill 的宿主本地路径语义一致，注意该权限面。
- exec / cluster 的远程输出原样返回（不脱敏），命令如 `env` 可能把远端环境中的密钥带回对话记录。

## 安装

npm 上已发布的全家桶为 `@linxin666/dsh-web-ui-all`。单独安装本插件时，请使用下方命令中的包名。

```sh
### 从 npm 安装（推荐）
dsh plugin --profile web add @linxin666/dsh-ssh

### 从仓库安装（开发调试）
git clone https://github.com/ningbainb/deepseek-harness-desktop.git
cd deepseek-harness-desktop
pnpm install && pnpm -r build
dsh plugin --profile web add link:$(pwd)/packages/dsh-ssh

```

安装后**重启 `dsh web`**：侧边栏出现「SSH」入口；Agent 提示词中自动出现插件说明。

## 配置

设置面板（插件配置）可开关 `announceToAgent`（是否向 Agent 宣告插件）与 `enabled`（总开关）。

## 数据

- 主机配置：`$DSH_HOME/dsh-ssh.json`（版本化格式，原子写入）
- 传输暂存：`os.tmpdir()/dsh-ssh-uploads/`

## 开发

```sh
pnpm install --filter @linxin666/dsh-ssh...
pnpm --filter @ningbainb/dsh-ssh test    # 单测：store + 引擎（内嵌 ssh2 Server + 真实 sshd）
pnpm --filter @ningbainb/dsh-ssh build   # tsc 类型 + tsdown 双半区产物
```

## 已知限制

- 上传的远程目标路径必须是绝对路径（相对路径会被拒绝）。
- 下载暂不支持整个目录（逐文件下载）；上传支持目录递归（walk 本地目录逐文件传）。
- exec 断线自动重连（最多 3 次）可能重复执行非幂等命令——长命令注意副作用。
- 跳板机 ProxyJump 的每一跳必须是本插件已配置的主机别名。
- 断点续传（resume）暂未实现。
- Agent 工具的传输为宿主机器本地路径（与 ssh-skill 相同的语义）。
