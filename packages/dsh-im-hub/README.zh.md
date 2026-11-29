# dsh-im-hub

[English](README.md) | 中文

## 能力

面向 DeepSeek Harness 社区桌面版提供零重依赖的 4 通道国内 IM 远程接入中心（**飞书 WS 长连接**、**钉钉 Stream**、**企业微信群机器人/自建应用回调**、**通用 HMAC Webhook**），内置统一语义核心、会话串行队列、控制指令（`/new`、`/stop`、`/status`、`/workspace`、`/approve`、`/reject`、`/help`）以及与桌面端并行抢占的双端工具审批机制，且与内置 QQ 机器人（`@tencent-connect/dsh-qqbot`）独立共存、互不冲突。

## 审批

完整审批通知送达后，明确列入白名单的发送者可以在绑定的会话内批准。Host 会与原会话核对工具名、调用 ID 和待审批记录；多条通知同时等待时，请使用通知编号。桌面或手机完成审批后，对应的 IM 请求随即撤回。

桌面审批端点保留 `accepted` 字段并返回 `status`。收到与决定一致的 Host 回执时返回 HTTP 200、`confirmed` 和 `accepted: true`。决定已提交但未取得匹配回执时返回 HTTP 202、`submitted` 和 `accepted: false`，包括独立安装且缺少回执服务的情况。若 Host 丢失提交应答，端点返回 HTTP 202、`unconfirmed` 和 `accepted: false`，并停止为该请求重复提交。请在原会话查看最终结果。请求不可用时返回 HTTP 409、`unavailable` 和 `accepted: false`。

可直接展示的完整参数包括 `npm test`、`pnpm test`、`git status` 和部分无参数工具。涉及自由文本、凭据、路径、附加审批理由、调用匹配不明确或开放频道时，请在原会话查看完整审批。IM 仍支持直接拒绝。关闭双端审批后同样可以进入原会话确认。通用 Webhook 需要启用签名并使用已配置的 HTTPS 接收地址，才能在消息中批准。

## 致谢与来源

统一语义核心与轻量原生适配器架构借鉴并创造性转化自 [`xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im)（MIT 协议），精简去除了重型原生依赖，纯 Node 24 ESM 原生融入桌面端。
