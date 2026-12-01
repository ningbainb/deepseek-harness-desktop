// Product copy for suite members whose package or Workshop listing lacks a translation.
// Leave the English summary out when the package already supplies suitable English copy.
export const suiteCopy = {
  '@linxin666/dsh-chat-recovery': [
    '会话恢复', 'Chat Recovery',
    '编辑先前的消息或重试失败的回复，同时保留原会话。',
    'Edit an earlier message or retry a failed reply while keeping the original conversation.',
  ],
  '@ningbainb/dsh-client-ui-aionui-panel': [
    '文件浏览与预览', 'File Explorer and Preview',
    '在会话侧栏浏览工作区文件，并在多个标签页中预览内容。',
    'Browse workspace files beside the conversation and preview them in tabs.',
  ],
  '@linxin666/dsh-client-ui-community-plugins': [
    '社区插件目录', 'Community Plugin Index',
    '为工坊提供社区插件清单，可查看各插件的来源和说明。',
    'Supplies the Workshop with community plugin listings, descriptions and source links.',
  ],
  '@ningbainb/dsh-client-ui-git-graph': [
    'Git 分支图', 'Git Graph',
    '查看提交历史和分支关系，在工作区切换或创建分支。',
    'Explore commit history and branch relationships, then switch or create a workspace branch.',
  ],
  '@linxin666/dsh-client-ui-market': [
    '社区工坊', 'Community Workshop',
    '浏览社区插件、皮肤与桌宠，并从工坊安装选中的项目。',
    'Browse and install community plugins, skins and pets from the Workshop.',
  ],
  '@ningbainb/dsh-client-ui-mode-switcher': [
    'Agent 模式切换', 'Agent Mode Switcher',
    '切换会话使用的 Agent 模式。已有聊天记录时，在同一工作区开启新会话。',
    'Switch the session’s Agent mode. After a conversation has started, the new mode opens in a separate session.',
  ],
  '@linxin666/dsh-client-ui-model-capabilities': [
    '模型能力', 'Model Capabilities',
    '为自定义模型声明图像输入能力和可选的推理强度。',
    'Set image input support and available reasoning levels for custom models.',
  ],
  '@ningbainb/dsh-client-ui-model-preferences': [
    '模型偏好', 'Model Preferences',
    '置顶常用模型，调整模型选择器中的服务商顺序。',
    'Pin favorite models and reorder providers in the model selector.',
  ],
  '@linxin666/dsh-client-ui-plugin-manager': [
    '插件更新', 'Plugin Updates',
    '检查已安装插件的可用版本，并确认更新与当前 DSH 兼容。',
    'Check installed plugins for updates and see whether a newer version supports your DSH runtime.',
  ],
  '@linxin666/dsh-client-ui-preset-center': [
    'Agent 预设中心', 'Agent Presets',
    '从工坊安装 Agent 预设，并管理已安装预设的启用状态。',
    'Install Agent presets from the Workshop and manage which presets are available.',
  ],
  '@ningbainb/dsh-client-ui-task-board': [
    '任务看板', 'Task Board',
    '用看板跟踪任务，通过 DSH 会话执行任务或定时运行。',
    'Track tasks on a board and run or schedule them through DSH sessions.',
  ],
  '@ningbainb/dsh-client-ui-web-ui-settings': [
    '工作台插件设置', 'Workbench Plugin Settings',
    '在 DSH 设置中打开各插件的设置表单和功能开关。',
    'Open each workbench plugin’s settings and controls from DSH Settings.',
  ],
  '@ningbainb/dsh-desktop-client': [
    '桌面插件接口', 'Desktop Plugin Interface',
    '为网页插件提供桌面应用公开的接口，供插件调用原生功能。',
    'Connects web plugins to supported native features through the Desktop API.',
  ],
  '@ningbainb/dsh-desktop-client-hmr': [
    '插件热重载', 'Plugin Hot Reload',
    '在开发时检测插件构建更新，并通知已连接的桌面客户端。',
    'Detects rebuilt plugins during development and notifies connected desktop clients.',
  ],
  '@ningbainb/dsh-desktop-compat': [
    '桌面运行时适配', 'Desktop Runtime Support',
    '为桌面会话提供消息排队、取消状态与浏览器和电脑操控的运行时适配。',
    'Adapts queued messages, cancellation feedback and browser and computer controls to Desktop.',
  ],
  '@linxin666/dsh-desktop-launcher': [
    '桌面启动器', 'Desktop Launcher',
    '创建用于打开 DSH 网页界面的桌面快捷方式，也可从界面退出服务。',
    'Create a desktop shortcut for the DSH web interface and shut down the service from the interface.',
  ],
  '@ningbainb/dsh-desktop-pipe-webserver': [
    '桌面本地通信', 'Desktop Local Transport',
    '通过本地管道连接桌面界面和主机，无需监听 TCP 端口。',
    'Connects the desktop interface to its host over a local pipe without opening a TCP port.',
  ],
  '@ningbainb/dsh-desktop-repair': [
    '插件修复', 'Plugin Repair',
    '使用已配置的模型修复暂存的插件候选版本，供桌面端复查。',
    'Uses the configured model to repair staged plugin candidates for review.',
  ],
  '@linxin666/dsh-i18n': [
    '俄语语言包', 'Russian Language Pack',
    '为 DSH 网页界面及配套插件添加俄语翻译。',
    'Adds Russian translations for the DSH web interface and its companion plugins.',
  ],
  '@linxin666/dsh-liangshen': [
    '梁神 Agent 预设', 'LiangShen Agent Preset',
    '注册梁神预设，并在会话输入框旁提供切换入口。',
    'Adds the LiangShen Agent preset and a switch beside the message composer.',
  ],
  '@ningbainb/dsh-live-stats': [
    '实时用量统计', 'Live Statistics',
    '查看会话的实时 Token 估算值和生成速度。',
  ],
  '@linxin666/dsh-pet': [
    '互动桌宠', 'Desktop Pet',
    '桌宠随 Agent 的工作状态变化，可起名、抚摸或喂食。',
    'Choose and name a companion that reacts to Agent activity, petting and feeding.',
  ],
  '@ningbainb/dsh-release-plugin-adapter': [
    '桌面扩展设置', 'Desktop Extension Settings',
    '打开扩展的原生设置，并单独控制大肥鱼挂件的显示。',
    'Opens native extension settings and controls the visibility of the Dafeiyu companion.',
  ],
  '@ningbainb/dsh-remote-web-ui': [
    '移动设备配对', 'Mobile Pairing',
    '用手机扫码配对，查看设备连接状态，并可撤销移动会话。',
    'Pair a phone by QR code, check connected devices and revoke mobile sessions.',
  ],
  '@linxin666/dsh-session-archive': [
    '会话归档', 'Session Archive',
    '批量归档或恢复会话，并设置自动归档和清理策略。',
    'Archive or restore sessions in batches and configure automatic archiving and cleanup.',
  ],
  '@ningbainb/dsh-ssh': [
    'SSH 远程主机', 'SSH Hosts',
    '导入 OpenSSH 主机配置，通过 SSH 连接远程终端，支持跳板机。',
    'Import OpenSSH hosts and connect to remote terminals, including through a jump host.',
  ],
  '@ningbainb/dsh-tool-describe-image': [
    '图像描述', 'Image Description',
    '调用已配置的视觉模型描述图片，让文本模型也能使用图片内容。',
    'Use a configured vision model to describe an image for a text-only model.',
  ],
  '@linxin666/dsh-update': [
    '工作台更新', 'Workbench Updates',
    '检查配套插件的新版本，并更新当前配置使用的插件。',
    'Check for new workbench plugin versions and update the active profile.',
  ],
  '@linxin666/dsh-usage': [
    '用量与额度', 'Usage and Quotas',
    '查看服务商的可用余额、套餐额度与 Token 使用记录。',
    'Review supported provider balances, plan quotas and the token usage ledger.',
  ],
  '@ningbainb/dsh-value-mode': [
    '性价比模式', 'Value Mode',
    '由主模型负责复杂决策，将子任务交给指定的执行模型。',
    'Keep an expert model in charge and delegate subtasks to your chosen executor model.',
  ],
  '@linxin666/dsh-web-all': [
    '网页插件兼容包', 'Web Plugin Compatibility Bundle',
    '为使用原版网页套件的配置提供已有插件入口。',
    'Keeps the original public web bundle and its plugin entry points available to existing profiles.',
  ],
  '@ningbainb/dsh-web-ui-all': [
    '社区界面兼容包', 'Community UI Compatibility Bundle',
    '为既有配置提供社区插件、皮肤和网页界面挂载位置。',
    'Preserves the community UI bundle, skin support and plugin mount points for existing profiles.',
  ],
  '@ningbainb/dsh-agent-inbox': [
    'Agent 收件箱', 'Agent Inbox',
    '集中查看跨会话审批和工作区 Git 变更。',
  ],
  '@ningbainb/dsh-chat-artifacts': [
    '会话内容预览', 'Chat Artifacts',
    '在聊天中预览 HTML、SVG 和图表等工具结果。',
    'Preview HTML, SVG and diagrams returned by tools inside a conversation.',
  ],
  '@ningbainb/dsh-council': [
    '多模型议会', 'Model Council',
    '从对话里并行征询模型意见，开展匿名评审或红蓝辩论。',
    'Ask models for parallel opinions, anonymous reviews, or a red-and-blue debate in the conversation.',
  ],
  '@ningbainb/dsh-utility-kit': [
    '本地文件工具', 'Local File Tools',
    '在对话中压缩文件、导出电子书和日程、生成或识别二维码，以及起草技能文件。',
    'Archive files, export ebooks and calendars, work with QR codes, and draft skills from the conversation.',
  ],
  '@ningbainb/dsh-checkpoints': [
    '工作区检查点', 'Workspace Checkpoints',
    '查看工作区的检查点和差异，选择要恢复的改动。',
    'Inspect workspace checkpoints and differences, then choose which changes to restore.',
  ],
  '@ningbainb/dsh-data-location': [
    '数据存储位置', 'Data Location',
    '迁移桌面应用的数据目录，支持回滚。',
  ],
  '@ningbainb/dsh-doc-ingest': [
    '文档读取', 'Document Reader',
    '将本地办公文档、PDF 和获准访问的网页读取为 Markdown。',
    'Read local office documents, PDFs and approved web pages as structured Markdown.',
  ],
  '@ningbainb/dsh-im-hub': [
    '消息通知中心', 'Messaging Hub',
    '连接飞书、钉钉、企业微信或 Webhook，接收 Agent 通知并处理审批。',
    'Connect Feishu, DingTalk, WeCom or a webhook to receive Agent notifications and handle approvals.',
  ],
  '@ningbainb/dsh-llm-antigravity': [
    'ACP 引擎工作台', 'ACP Engine Workbench',
    '在本地工作台中连接 ACP 引擎，包括 Antigravity CLI。',
    'Connect local ACP engines, including the Antigravity CLI, from one workbench.',
  ],
  '@ningbainb/dsh-local-search': [
    '本地搜索', 'Local Search',
    '在当前用户的记忆、会话历史和工作区文档中搜索。',
    'Search your local memories, conversation history and workspace documents.',
  ],
  '@ningbainb/dsh-memory': [
    '本地记忆', 'Local Memory',
    '审核、保存和删除本地记忆，让 Agent 在相关会话中使用。',
    'Review, save and delete local memories for use in relevant conversations.',
  ],
  '@ningbainb/dsh-personal-prompt': [
    '回复偏好', 'Response Preferences',
    '管理个人提示词，让 Agent 按你的习惯回复。',
    'Manage personal instructions that guide how the Agent responds.',
  ],
  '@ningbainb/dsh-privacy-shield': [
    '隐私与安全', 'Privacy and Security',
    '管理本地隐私设置，查看子进程隔离状态和出站记录。',
  ],
  '@ningbainb/dsh-user-scope': [
    '用户和工作区隔离', 'User and Workspace Isolation',
    '为插件提供用户身份、会话和工作区归属，以及设备授权信息。',
    'Provides user identity, session and workspace ownership, and device-scoped authorization for plugins.',
  ],
  '@ningbainb/dsh-win-control': [
    'Windows 电脑操控', 'Windows Computer Control',
    '管理 Windows UI 自动化驱动，按会话授权并检查界面识别状态。',
    'Manage the Windows UI Automation driver, grant access per session and inspect UI recognition diagnostics.',
  ],
  '@ningbainb/nbfast': [
    null, null,
    '搜索代码、批量读取文件、分段展开结果，并在编辑前核验文件版本。',
    'Search code, batch file reads and page through results, with file version checks before editing.',
  ],
}
