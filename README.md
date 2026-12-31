<p align="center">
  <strong><a href="https://qm.qq.com/q/9hrcdaEYPC">加入 QQ 二群</a> <code>1129522514</code></strong> · <a href="website/assets/qq-group-1129522514.jpg">群二维码</a><br>
  安装答疑 · 模型配置 · 插件分享
</p>

<h1 align="center"><img src="docs/brand/app-icon.png" width="40" alt=""> DeepSeek Harness Desktop</h1>

<p align="center">
  <strong>把 AI 对话、文件和任务按项目放在一起。</strong><br>
  基于 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> 的社区开源桌面版<br>Windows · macOS · Linux
</p>

<p align="center">
  <strong><a href="https://1521003.xyz/#download">加速下载 9.0.0</a></strong> · <a href="https://github.com/ningbainb/deepseek-harness-desktop/releases/latest">GitHub 下载</a> · <a href="https://1521003.xyz/">官网</a> · <a href="README.en.md">English</a>
</p>

![工作首页中的季度销售复盘，展示当前任务、项目交接、上次会话和任务看板](website/assets/desktop-9.0.0-work-home.webp)

*Windows 版实拍 · [查看示例数据来源](website/assets/desktop-9.0.0-preview-provenance.json) · [9.0.0 新功能与修复](https://github.com/ningbainb/deepseek-harness-desktop/releases/tag/desktop-v9.0.0)*

## 昨天做到哪儿，今天就从哪儿接着做

做季度销售复盘时，你把“核对各区域合计”记在「项目交接」里。第二天打开工作首页，点击「继续上次会话」，就能从上次的讨论继续核对。

| 你想做的事 | 在桌面版里怎么做 |
| --- | --- |
| 找回写了一半的消息 | 按 <kbd>Ctrl</kbd> + <kbd>K</kbd>，在「草稿箱」按项目或对话查找。macOS 用 <kbd>Command</kbd> + <kbd>K</kbd>。 |
| 回到关机前的工作 | 点击「恢复上次工作」，重新打开上次的项目、对话和页签。 |
| 用同一份材料试两种思路 | 从问题或已完成的回复创建对话分支。原对话和草稿保留，问题不会自动重发。 |
| 整理堆满侧栏的项目 | 按项目查看对话，在「选择工作区」单独查看 30 天未活跃的项目。文件和历史记录留在原处。 |

<details>
<summary>查看草稿箱和恢复上次工作的截图</summary>

![快速查找中的草稿箱](website/assets/desktop-9.0.0-drafts.png)

![恢复上次工作的入口与项目记录](website/assets/desktop-9.0.0-previous-work.png)

</details>

## 下载与安装

在国内可先用[官网加速下载](https://1521003.xyz/#download)。下表是 9.0.0 的 GitHub 安装包直链。

| 系统 | 安装包 | 安装与更新 |
| --- | --- | --- |
| Windows x64 | [下载 EXE](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-Setup-9.0.0-x64.exe) | 已含运行环境和 Git。打开「帮助」中的「检查更新」，下载线路默认自动选择。 |
| macOS Apple Silicon | [下载 DMG](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.dmg) 或 [ZIP](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-arm64.zip) | 未签名、未公证的预览版，需手动更新。请先看 [macOS 安装指南](docs/macos-preview.zh.md)。 |
| Linux x64 | [下载 DEB](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/DeepSeek-Harness-Desktop-9.0.0-amd64.deb) | 预览版，使用系统包管理器安装和更新。查看 [Linux 安装指南](docs/linux-preview.zh.md)。 |

[校验安装包](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/SHA256SUMS.txt) · [签名状态](https://github.com/ningbainb/deepseek-harness-desktop/releases/download/desktop-v9.0.0/release-manifest.json) · [三端构建记录](https://github.com/ningbainb/deepseek-harness-desktop/actions/runs/52249876372) · [升级与回滚](docs/upgrade-and-rollback.md)

## 第一次使用

1. 按 <kbd>Ctrl</kbd> + <kbd>K</kbd>（macOS 用 <kbd>Command</kbd> + <kbd>K</kbd>）打开「快速查找」，输入「模型设置」并回车。登录 bai，或配置已有的模型服务。模型费用由所选服务商决定。
2. 选择一个项目文件夹。办公模式适合读文档、核对表格，专业模式适合读代码、看改动和运行命令。
3. 新建会话，试试下面这条指令。看完结果，再决定要让助手处理哪些文件。

> 先只读这个文件夹。用三句话介绍项目，列出最值得我先看的三个文件，说明理由。请不要修改文件。

### 从一次对话到日常工作

- **文档与代码**　阅读 Word、Excel、PPT 和 PDF，在右侧预览文件，查看 Git 提交图和代码差异。
- **助手与技能**　在拓展坞管理插件和 Skills，用 Agent Team 让多个助手分工，在用量看板查看模型消耗。
- **重复任务**　把常用步骤保存为工作流模板。在任务看板设定执行时间，回看运行结果。
- **远程工作**　通过 SSH 连接开发环境，或在可信局域网内扫码配对手机，查看会话和回复。支持接入 QQ Bot。

## 数据与隐私

调用在线模型时，相关消息和文件内容可能发送给所选服务商。正式社区包默认启用匿名产品统计，可在「隐私与安全」中单独关闭。详见[隐私政策](PRIVACY.md)和[安全问题报告方式](SECURITY.md)。

## 参与社区

[加入 QQ 二群 1129522514](https://qm.qq.com/q/9hrcdaEYPC) 交流使用经验。遇到可复现的问题，请在 [Issues](https://github.com/ningbainb/deepseek-harness-desktop/issues) 附上系统、版本和复现步骤，记得遮挡密钥与私人内容。

- **了解项目**　[桌面版技术说明](docs/desktop.md) · [历次发布](https://github.com/ningbainb/deepseek-harness-desktop/releases) · [历史更新日志](CHANGELOG.md)
- **参与开发**　[贡献指南](CONTRIBUTING.md) · [Windows 构建](docs/windows-e-build-environment.md) · [开发插件](docs/plugins.md) · [发布流程](docs/launch/desktop-release-workflow.md)
- **兼容与支持**　[兼容性政策](docs/compatibility-policy.md) · [运行时支持](docs/runtime-support-policy.md) · [Star 历史](https://www.star-history.com/?repos=ningbainb%2Fdeepseek-harness-desktop&type=date)

桌面版 9.0.0 使用 [DSH 0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1)。源码依赖版本见[桌面依赖清单](apps/dsh-desktop/package.json)。

项目由 **ningbai牛逼** 维护，采用 [BSD-3-Clause](LICENSE) 许可证。第三方组件保留原许可与署名，见 [NOTICE](NOTICE.md)。

[在爱发电支持维护](https://www.ifdian.net/a/ningbai) · [赞助二维码](website/assets/afdian-qr.svg) · [LINUX DO 社区](https://linux.do)
