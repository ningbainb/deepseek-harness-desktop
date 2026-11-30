# Agent 工作台 / Agent workbench

桌面 5.7.0 在其既有隐私与环境隔离实现上整合 Agent 工作台。会话、审批和浏览器服务来自官方 NPM SDK，插件通过 Cordis 服务与 Slot 协作。

### 5.7.0 工作台套件与控件定位

拓展坞的套件目录与「查看 Desktop 内置能力」共用同一份按需读取的双语目录。任务看板与 SSH 可从两个入口直接打开。选择 nbfast、Windows 桌面操控或 IM 通道中心时，可直接前往相应的控制中心设置。浏览目录不会更改组件的启用状态。原包名仍可用于内置能力搜索。

The suite directory and the Dock’s built-in capabilities list share one on-demand bilingual catalog. Both can open the task board and SSH tools. Select nbfast, Windows desktop control or IM Hub in the suite to reach its existing settings. Browsing keeps activation and permissions with each component. Built-in capabilities are also searchable by their original package names.

桌面 5.7.0 把 18 个实际随桌面加载的本地组件切换到 `@ningbainb`。首次启动会迁移 profile 包清单及 Cordis 加载项中的包名，保留原加载项 ID、禁用状态及配置。第三方插件仍可从旧包路径导入同一组件。桌面锁定的上游桌宠与梁神 0.4.4、外部启动器及皮肤保留各自的包身份。

Desktop 5.7.0 uses the `@ningbainb` scope for 18 local components. On startup it migrates package names in the profile manifest and Cordis loader entries, preserving row IDs, settings and disabled states. Third-party plugins can import the same component through its former package path in the profile. The pinned upstream pet and Liangshen 0.4.4 builds, external launcher and skins keep their own identities.

| 变更入口 | 权威来源 | 兼容性与验证 |
| --- | --- | --- |
| 工作台组件及装配 | `packages/dsh-ningbainbdsh` 发布目录和 Cordis patch。共享子插件由 `packages/dsh-web-ui-all/aggregate.yml` 的 `children` 声明一次。 | `pnpm aggregate:check` 校验两个入口；SDK 契约测试从独立 profile 加载套件并单独关闭 SSH。保存的用户配置仍由 profile 所有。 |
| 原生拓展坞 | 首次展开套件目录才读取元数据。经典插件列表在展开时创建卡片，收起时释放节点。 | 组件的设置与工具按钮使用桌面已有的导航和权限入口。Windows E2E 从目录打开 SSH，并验证原生界面可见。 |
| 浏览器与电脑控件 | `dsh-desktop-compat` 读取 SDK 接受的用户消息。观察适配器匹配可见名称和分组，并把本次可用的定位信息交给 Host 做动作校验。 | 匹配缺失、歧义、快照过期及跨窗口操作有回归测试。用同一批题比较模型选中编号，同时用真实 Playwright 点击和 Windows UIA 查看操作后的状态。 |

套件的装配与目录署名 ningbainb，各组件保有自己的包身份与许可。整合工作删除了重复的装配声明，运行时仍通过各组件的正式接口协作。后续评估控件定位时，分别记录缺失目标的模型误答和真正发生的误点。内存对比区分保留结果和立即丢弃结果的负载。[测量方法和结果](../../scripts/bench-ningbaiuse/README.md)

| 功能 | 已有实现 | 缺失部分 | 复用模块 | 改动位置 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| 鼠标后退 | Electron 启动页与主窗口切换 | 侧键的启动页导航边界、窗口存活验证 | Desktop 窗口工厂 | apps/dsh-desktop | P0 |
| SSH | ssh2、主机管理、配置导入 | OpenSSH 别名、Match 边界、主机身份验证 | 已有主机库 | dsh-ssh | P0 |
| 消息调度 | SDK prompt、排队变更、cancel、Composer | 手机固定 queue、丢失响应时替换请求身份；需核实旁问及原子中断 | Composer 和配对网关 | 已有桌面插件和 remote-web-ui | P0 |
| 任务中心 | task-board v3 账本、Session 事件、审批和 IM 通知 | 统一活动引用、配对用户的列表与审批对账 | task-board、agent-inbox、im-hub、user-scope | Host 服务、收件箱和 /m | P0 |
| 分享与回放 | Chat 可见投影、消息动作、分页、artifacts、检查点 | 预览前脱敏、范围选择、本地导出和只读时间轴 | chat-artifacts、checkpoints | 原生消息动作 | P0 |
| AI 伙伴 | 桌宠监听 session/event，有固定素材和互动面板 | 任务、审批及通知入口 | pet、agent-inbox、memory | 桌宠面板 | P0 |
| 工具与记忆 | nbfast 有界引用、批读和文件版本检查；记忆有 principal、工作区、会话过滤与审核 | 重复读取与检索开销的实测、失效处理 | fast-ops、memory | 缓存与排名 | P1 |
| 插件 UI | SDK Slot、Schema Form、MCP Apps、Artifact 沙箱、内置适配清单 | 分设备、分区域的能力声明 | 原生插件、release-plugin-adapter | 现有注册机制 | P1 |
| 多主机 | 本地 DSH、配对手机、独立 SSH 连接 | 已认证跨 DSH Host 协议、信任协商 | Host 服务、配对与授权 | Host 适配边界 | P1 |
| 模式与费用 | mode-switcher 对接会话预设，memory 管理资料，live-stats 计量 | 本次无需新的预算引擎 | 原有插件 | 既有设置 | P2 |

## 事件和权限

持久执行记录归任务看板所有，官方会话事件与投影提供运行状态，原有审批 waterfall 裁决请求。手机的主体和访问范围由配对 cookie、设备绑定和 Host 授权服务确定。终态、审批和任务详情按需读取。

The official SDK owns session history and the pending queue. The task board owns durable runs. Devices reconcile against the serving Host after reconnecting. Local exports and replay consume visible data without executing tools.

## 设计参考

调度、通知、分享及远程信任的产品行为参考 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go)。独立旁问和只读快问参考 [DSHU](https://github.com/Water-Run/deepseek-harness-uncensored)。连接配置的语义参考 [OpenSSH](https://man.openbsd.org/ssh_config)。实现基于本仓库 BSD-3-Clause 代码和已安装的官方 SDK。

## 已落地的接口与入口

| 场景 | 入口和权威来源 | 实现位置 |
| --- | --- | --- |
| 任务动态 | 会话标题栏的任务图标、审批收件箱的「任务动态」、手机 /m 的工作区页面。原会话保留完整审批卡 | dsh-agent-inbox/src/host/activity.ts、src/client/ActivityPane.tsx，dsh-remote-web-ui/src/mobile/views/ActivityView.tsx |
| 任务记录 | 看板 Host 从 v3 账本投影 run 引用；任务本身的执行、结果审核和重试保留在原有功能中 | dsh-task-board/src/host/workbench.ts |
| 配对审批 | 手机先读授权范围内当前请求的完整工具参数，然后允许一次或拒绝。复核凭据绑定设备、请求，五分钟有效。其他设备已结算时原凭据失效 | dsh-agent-inbox/src/index.ts、dsh-remote-web-ui/src/mobile-api-secure.ts |
| 事件游标 | ActivityRow 带 hostId、sessionId、eventType、eventId、status、timestamp，可附带 sequence、taskId、requestId、detailRef、model。WorkbenchSnapshot 从可见投影生成游标。重复或逆序的会话事件不覆盖较新状态 | shared/workbench/types.ts、shared/workbench/use-activity.ts |
| 状态刷新 | 有变化时唤醒订阅。长连接中断后读新快照，最长等待 25 秒。任务视图最多显示 200 条，等待中的审批、问题排序优先。手工启动的近期会话投影有 512 条上限，插件启动时从 SDK 已加载会话的最后 64 个事件恢复各自的活动，过滤继承自父会话的事件；Host 重启会改变游标；保存过的执行以看板账本为准 | dsh-agent-inbox/src/host/activity.ts、dsh-agent-inbox/src/client/Panel.tsx |
| 桌宠 | 点击鲸鱼或用键盘打开助手。可打开任务与审批、搜索项目资料，或者向选中会话发起 Side / BTW。提示默认关闭，可选日间 5 或 30 分钟频率 | dsh-pet/src/client/Companion.tsx、patches/@linxin666__dsh-pet@0.4.4.patch |
| 调度 | 桌面使用 SDK 原生提交和队列；手机沿用配对 RPC，按请求身份对账。Side 具有独立的有限多轮历史，BTW 单次只读。模型调用省略工具 | dsh-web-ui-settings/src/client、dsh-remote-web-ui/src/session-aside.ts、src/mobile/views/ChatView.tsx |
| 分享/回放 | 在原回答的消息动作中预览单条、范围或完整对话。请求全部历史时须完成分页。导出前剔除内部内容并脱敏，已授权检查点只传摘要 | dsh-chat-artifacts/src/client/ConversationShare.tsx、share-reader.ts、share-transcript.ts、share-export.ts 及 src/core/share-text.ts |
| DSH Host | 本机 Host 记录与任务动态共用 ID。远程 HTTPS 登记与 SSH 连接、配对手机分别管理 | shared/workbench/local-host.ts、dsh-remote-web-ui/src/hosts/registry.ts |
| 默认预算与模式 | live-stats 持有 Token、耗时和费用统计，mode-switcher 使用 Session 已选择的原生 preset，memory 只按主体和项目检索 | dsh-live-stats、dsh-mode-switcher/src/client/session-preset.ts、dsh-memory/src/core |

DSH 的两种消息投递位置分别是下一步和下一轮。当前 SDK 取消任务后仍会保留 FIFO；需要优先启动一个新任务时，应先明确停止、查看现有队列及空闲状态，再由用户发送。旁问使用受支持的 HTTP 模型；不兼容的 CLI 模型会返回不可用。头像、桌宠素材、动画与旧操作保留。

## 性能测量

工作台优化在 Windows、Node 24.19.0 上测量；表中记录移入 5.7.0 之前的结果。固定输入，100 次预热，记录七批的中位数。耗时是本机微基准。运行 `node --experimental-transform-types scripts/benchmark-agent-workbench.mjs` 可独立重测。

| 操作 | 改前 | 改后 | 等价性检查 |
| --- | ---: | ---: | --- |
| 50,002 条会话事件中提取当前用户请求，500 次 | 54.37 ms | 0.24 ms | 每次返回同一用户文本，遇到最近一次 turn/start 停止反向查找 |
| 在 128 个有效引用中读取一页，30,000 次 | 71.55 ms | 9.38 ms | 每页会话和主体校验、返回行内容一致；到期边界仍由 TTL 确定 |
| 同一文件的八个范围，一次批读 | 8 次文件读取 | 1 次文件读取 | 八段内容分别按原顺序返回、共享相同 SHA-256；下次调用重新读取 |

缓存引用池显示当前 Host 插件运行期间的命中、未命中、TTL 到期和容量回收次数。一次 Windows 计数校验执行了 10,000 次单行查询，其中 9,000 次授权查询命中，1,000 次跨主体查询未命中。统计未保存引用、文件名或主体标识。此处的 90% 来自指定输入。

The benchmark covers local parsing, reference paging and file reads. Each batch keeps shared file bytes only for its own lifetime. Model latency, billed tokens and application startup require separate measurements.

## 操作入口 / Entry points

- 在桌面 Composer 或手机输入框输入 `/side`、`/btw`，可在命令后直接附上问题。独立面板让用户确认问题，再向支持的模型发送。桌宠的旁问按钮进入同一面板。Side retains a short conversation scoped to this session. BTW answers a single question against a progress snapshot.
- 桌面旁问使用官方 `conversation.input.dock`。选中同一条用户消息或回答中的文字，点「问这段」可带入一段最多 800 字符的可移除引用。主输入框仍可使用。The Host applies the existing privacy policy to the explicit quote before model dispatch. On phones, the bottom sheet follows the current Enter-to-send preference.
- 交互参考了选文追问与无蒙层旁聊。桌面沿用本项目的会话级只读请求和 SDK 输入槽，未引入外部插件依赖。[dsh-side-chat](https://github.com/AHGGG/dsh-side-chat) · [omdsh-sidechat](https://github.com/omdsh-plugins/omdsh-sidechat)
- 在 SSH 主机设置中导入 OpenSSH 配置，首次连接时核对 SHA-256 指纹；同一主机密钥变化或被撤销时拒绝连接。The SSH manager verifies each jump and target host. The DSH host selector keeps separate local and remote DSH identities.
- 在手机工作区打开任务动态后可查看权限范围内的执行记录；审批需要先打开完整参数，Host 接受决定后所有设备重新对账。Paired devices follow the same Host decision. Existing IM routes and task notifications retain their owning plugins.

## 审批确认 / Approval receipts

收件箱、配对手机和启用的 IM 通道通过 Host 服务 `agentWorkbench.approvals` 关联同一 SDK 请求。操作端依据官方会话中相应 `approval/decided` 的结果显示确认；超时或结果不符时保留未确认状态。IM 仅对已授权接收方成功送达、可完整展示并可唯一核对的低敏感参数提供批准操作。其他请求可在原会话查看完整审批，IM 仍可拒绝。

手机收到审批提交回执超时或中断时会重新读取主机详情。请求仍待处理时会展示当前参数，重新批准或拒绝需要用户主动操作。

After a lost mobile approval response, the phone checks the Host again. A pending request must be explicitly reviewed with its current arguments before another decision. Desktop, mobile and IM wait for the authoritative SDK journal before acknowledging a decision. Ambiguous or incomplete IM reviews direct the operator to the original session.

## 5.7.0 旁问的隐私检查 / Side-question privacy

桌面和手机的 Side、BTW 由 Host 按当前模型和隐私策略检查问题、可见会话快照及旁问记录。检查在快照裁剪前进行。警告模式发现敏感内容时保留草稿，用户可以编辑问题或选择「仅使用当前问题」重试。脱敏模式使用既有占位规则，回环豁免依据 Host 核对的模型地址生效。

The desktop and mobile side panels follow the active Host privacy policy. A retry with only the current question omits earlier messages and checks the edited question again.

## 当前边界

远程 DSH 书签只有在接入可信传输后才能建立连接。没有可信的密文分享服务时使用本地文件。旁问记录有数量限制，关闭设备后不承诺恢复未决请求。任务动态展示与会话关联的执行，未创建会话的待办仍在任务看板。桌宠没有新增语音服务，继续由系统输入法负责听写。
