# ningbainbdsh

[English](README.md) | 中文

社区工作台通过一个 Cordis 插件包安装功能模块。目录列出各组件的原始包名和许可证。皮肤和粒子效果继续使用已有的外观设置。

**ningbainb** 原创设计并维护套件的装配与目录。各组件的作者与许可信息可在目录及对应原始包中查阅。

## 桌面版

新建桌面配置时，套件自研的功能插件默认启用，包括会话里的实时统计。在原生设置中手动停用插件后，重启仍沿用该选择。远程连接、设备操控及需要账号的服务各自保留配置和授权步骤。

在原生插件管理器的“已安装”列表和拓展坞里，同一组件使用相同的中英文名称。“已安装”列表的简介标有 ningbainbdsh，详情另列真实 npm 包名，便于核对依赖、配置和更新记录。

桌面通过套件的 `desktop.patch.yml` 在原有工作台配置层装配模块。保存的设置、插件 ID 和各功能的权限检查保持原有优先级。桌面修复与平台服务仍在各自的环境中运行。套件目录只提供数据，无须轮询、后台服务或 Agent 工具。

## 独立配置

在已安装依赖并构建工作区的仓库中，通过 DSH 配置的插件管理器添加 `link:<packages/dsh-ningbainbdsh 的绝对路径>`。套件使用各模块的原生 Cordis patch。在 hoisted 安装布局中，请确保 profile 能解析各组件依赖。同一个 profile 使用一个工作台套件即可，避免两个聚合包插入相同 ID。已有 `@linxin666/dsh-web-ui-all` 配置可以继续使用。新工作区使用 `@ningbainb/dsh-web-ui-all`。桌面仍按原锁定版本加载 0.4.4 的桌宠和梁神。[工作区别名表](workspace-aliases.json) 列出了受支持的包名。

## 维护

共享工作台模块只需在 `packages/dsh-web-ui-all/aggregate.yml` 的 `children` 列表中添加一次。运行 `node scripts/aggregate.mjs` 生成兼容包，再运行 `node scripts/ningbainbdsh.mjs`。套件也读取锁定的上游聚合与桌面依赖清单。`pnpm aggregate:check` 校验挂载、依赖和目录是否同步。

目录提供每个组件的中英文名称和简介。生成时优先读取包声明的本地化信息及 npm 身份完全匹配的工坊条目。缺少的产品文案统一维护在 `scripts/ningbainbdsh-copy.mjs`。
