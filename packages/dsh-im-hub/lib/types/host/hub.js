import { CHANNEL_IDS, ROUTE_PREFIX, defaultSettings, redactSettingsForClient, } from "../core/settings.js";
import { DingTalkAdapter } from "./channels/dingtalk.js";
import { FeishuAdapter } from "./channels/feishu.js";
import { GenericWebhookAdapter } from "./channels/webhook.js";
import { WeComAdapter } from "./channels/wecom.js";
import { evaluateAccess } from "./core/access-policy.js";
import { ApprovalBridge, checkApprovalOutcome } from "./core/approval-bridge.js";
import { approvalDestination } from "./core/approval-destination.js";
import { formatHelpMessage, parseControlCommand } from "./core/commands.js";
import { ConversationQueue } from "./core/conversation-queue.js";
import { HarnessBridge, buildConversationKey } from "./core/harness-bridge.js";
import { ImWorkspaceUnavailableError } from "./core/workspace-admission.js";
function integrationIdentity(settings, channel) {
    // These fields identify both the inbound credentials and the outbound destination.
    const { feishu, dingtalk, wecom, webhook } = settings.channels;
    const fields = {
        feishu: [feishu.domain, feishu.appId, feishu.appSecret],
        dingtalk: [dingtalk.clientId, dingtalk.clientSecret, dingtalk.robotCode],
        wecom: [wecom.mode, wecom.corpId, wecom.corpSecret, wecom.agentId, wecom.token, wecom.encodingAesKey, wecom.webhookUrl],
        webhook: [webhook.signingSecret, webhook.outboundUrl, Object.entries(webhook.outboundHeaders).sort()],
    };
    return JSON.stringify([settings.enabled && settings.channels[channel].enabled, fields[channel]]);
}
export class ImHubManager {
    settings;
    queue = new ConversationQueue(16);
    events = [];
    adapters;
    generations;
    approvalBridge;
    harnessBridge;
    lastContextByConversation = new Map();
    disposed = false;
    constructor(options = {}) {
        this.settings = options.initialSettings ?? defaultSettings();
        this.generations = Object.fromEntries(CHANNEL_IDS.map(channel => [
            channel,
            { identity: integrationIdentity(this.settings, channel), revision: 0, controller: new AbortController() },
        ]));
        this.harnessBridge = new HarnessBridge({
            ctx: options.ctx,
            getDefaultWorkspacePath: () => this.settings.defaultWorkspacePath,
            getMaxReplyChars: () => this.settings.maxReplyChars,
            turnRunner: options.turnRunner,
            onLog: (level, message) => this.pushEvent('hub', level, message),
        });
        this.approvalBridge = new ApprovalBridge({
            dualApproval: this.settings.dualApproval,
            onLog: (level, message) => this.pushEvent('hub', level, message),
            lookupBinding: (agentId) => {
                const binding = this.harnessBridge.getBindingByAgentId(agentId);
                if (!binding)
                    return undefined;
                const [channel, ...rest] = binding.conversationKey.split(':');
                const conversationId = rest.join(':');
                const adapter = this.adapters[channel];
                if (!adapter)
                    return undefined;
                const { signal } = this.generations[channel].controller;
                const replyContext = binding.lastReplyContext;
                const { notify, reviewerId } = approvalDestination(this.settings, channel, conversationId, binding);
                if (!notify)
                    return undefined;
                return {
                    conversationKey: binding.conversationKey,
                    reviewerId,
                    sendPrompt: async (text) => {
                        signal.throwIfAborted();
                        await adapter.send(conversationId, { text, replyContext });
                    },
                };
            },
        });
        const onInbound = (msg) => this.handleInbound(msg);
        this.adapters = {
            feishu: new FeishuAdapter({
                getConfig: () => this.settings.channels.feishu,
                onMessage: (msg) => this.dispatchInbound(msg),
                onEvent: (level, message) => this.pushEvent('feishu', level, message),
                fetchImpl: options.fetchImpl,
                webSocketFactory: options.webSocketFactory,
            }),
            dingtalk: new DingTalkAdapter({
                getConfig: () => this.settings.channels.dingtalk,
                onMessage: onInbound,
                onEvent: (level, message) => this.pushEvent('dingtalk', level, message),
                fetchImpl: options.fetchImpl,
                webSocketFactory: options.webSocketFactory,
            }),
            wecom: new WeComAdapter({
                getConfig: () => this.settings.channels.wecom,
                onMessage: (msg) => this.dispatchInbound(msg),
                onEvent: (level, message) => this.pushEvent('wecom', level, message),
                fetchImpl: options.fetchImpl,
            }),
            webhook: new GenericWebhookAdapter({
                getConfig: () => this.settings.channels.webhook,
                onMessage: onInbound,
                onEvent: (level, message) => this.pushEvent('webhook', level, message),
                fetchImpl: options.fetchImpl,
                nowMs: options.nowMs,
            }),
        };
    }
    install(ctx) {
        const stopHarness = this.harnessBridge.install(ctx);
        const stopApproval = this.approvalBridge.install(ctx);
        return () => {
            stopApproval();
            stopHarness();
            void this.dispose();
        };
    }
    getSettings() {
        return this.settings;
    }
    async applySettings(next) {
        if (this.disposed)
            return;
        this.settings = next;
        this.approvalBridge.setDualApproval(next.dualApproval);
        for (const channel of CHANNEL_IDS) {
            const generation = this.generations[channel];
            const identity = integrationIdentity(next, channel);
            if (generation.identity === identity)
                continue;
            generation.controller.abort();
            this.generations[channel] = {
                identity, revision: generation.revision + 1, controller: new AbortController(),
            };
            for (const key of this.lastContextByConversation.keys()) {
                if (key.startsWith(`${channel}:`))
                    this.lastContextByConversation.delete(key);
            }
            void this.harnessBridge.resetChannel(channel, key => this.approvalBridge.cancelConversation(key))
                .catch(() => this.pushEvent(channel, 'warn', 'could not reset previous IM conversation'));
        }
        if (!next.enabled) {
            await Promise.all(CHANNEL_IDS.map((id) => this.adapters[id].stop()));
            if (!this.disposed && this.settings === next)
                this.pushEvent('hub', 'info', 'IM Hub disabled; all channels stopped');
            return;
        }
        await Promise.all(CHANNEL_IDS.map(async (id) => {
            const channelCfg = next.channels[id];
            if (channelCfg.enabled) {
                await this.adapters[id].start();
            }
            else {
                await this.adapters[id].stop();
            }
        }));
    }
    async restartChannel(channelId) {
        const adapter = this.adapters[channelId];
        if (this.disposed)
            return adapter.getStatus();
        const settings = this.settings;
        await adapter.stop();
        if (!this.disposed && this.settings === settings && settings.enabled && settings.channels[channelId].enabled) {
            await adapter.start();
        }
        return adapter.getStatus();
    }
    async testChannel(channelId) {
        return this.adapters[channelId].testConnection();
    }
    async handleWebhook(channelId, req) {
        if (!this.settings.enabled) {
            return {
                status: 404,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'im-hub disabled' }),
            };
        }
        const adapter = this.adapters[channelId];
        if (!adapter.handleWebhook) {
            return {
                status: 404,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ error: 'webhook not supported' }),
            };
        }
        return adapter.handleWebhook(req);
    }
    async handleInbound(message) {
        return this.dispatchInbound(message);
    }
    // Callback transports can check admission synchronously while the turn runs in its lane.
    dispatchInbound(message) {
        if (this.disposed || !this.settings.enabled || !this.settings.channels[message.channel].enabled)
            return;
        const policy = this.settings.channels[message.channel].access;
        const access = evaluateAccess(message, policy);
        if (!access.allowed) {
            this.pushEvent(message.channel, 'warn', `blocked message from ${message.senderId}: ${access.reason}`);
            return;
        }
        const key = buildConversationKey(message.channel, message.conversationId);
        const generation = this.generations[message.channel];
        const { signal } = generation.controller;
        const lane = `${generation.revision}:${key}`;
        const cmd = parseControlCommand(message.text);
        if (!cmd && this.queue.isFull(lane))
            throw new Error('conversation queue full');
        if (message.replyContext) {
            this.lastContextByConversation.set(key, message.replyContext);
        }
        const adapter = this.adapters[message.channel];
        const deliver = async (reply) => {
            if (!signal.aborted)
                await adapter.send(message.conversationId, reply);
        };
        const sendReply = async (text) => {
            await deliver({
                text,
                replyContext: message.replyContext ?? this.lastContextByConversation.get(key),
            });
        };
        const workspaceLabel = () => {
            try {
                return `\`${this.harnessBridge.resolveWorkspacePath(key)}\``;
            }
            catch (error) {
                if (error instanceof ImWorkspaceUnavailableError)
                    return '无可用的已登记工作区';
                throw error;
            }
        };
        if (cmd)
            return (async () => {
                switch (cmd.kind) {
                    case 'help':
                        await sendReply(formatHelpMessage(message.channel));
                        return;
                    case 'status': {
                        const binding = this.harnessBridge.getBinding(key);
                        const pending = this.approvalBridge.pendingForConversation(key);
                        await sendReply([
                            `IM Hub 状态 (${message.channel})`,
                            `- 会话绑定: ${binding ? `已连接 (${binding.sessionId})` : '未启动（发送消息后自动创建）'}`,
                            `- 当前工作区: ${workspaceLabel()}`,
                            `- 队列忙碌: ${this.queue.isBusy(lane) ? '是' : '否'} (深度 ${this.queue.depth(lane)})`,
                            `- 待审工具调用: ${pending.length}`,
                        ].join('\n'));
                        return;
                    }
                    case 'stop': {
                        const stopped = await this.harnessBridge.stopConversation(key);
                        await sendReply(stopped ? '已请求中止当前回复。' : '当前没有正在执行的回复。');
                        return;
                    }
                    case 'new': {
                        this.approvalBridge.cancelConversation(key);
                        await this.harnessBridge.resetConversation(key);
                        await sendReply('已开启新对话上下文。');
                        return;
                    }
                    case 'workspace': {
                        if (!cmd.path) {
                            await sendReply(`当前绑定工作区: ${workspaceLabel()}`);
                            return;
                        }
                        try {
                            const updated = await this.harnessBridge.setWorkspace(key, cmd.path, signal);
                            await sendReply(`已切换工作区为 \`${updated}\` 并重置会话上下文。`);
                        }
                        catch (error) {
                            if (signal.aborted)
                                return;
                            if (!(error instanceof ImWorkspaceUnavailableError))
                                throw error;
                            await sendReply(error.message);
                        }
                        return;
                    }
                    case 'approve':
                    case 'reject': {
                        const destination = approvalDestination(this.settings, message.channel, message.conversationId, {
                            audience: message, lastReplyContext: message.replyContext ?? this.lastContextByConversation.get(key),
                        });
                        if (cmd.kind === 'approve' && destination.reviewerId !== message.senderId) {
                            if (destination.notify)
                                await sendReply('请在原会话查看完整审批。Open the original session to review this request.');
                            return;
                        }
                        const result = this.approvalBridge.resolveFromIm(key, cmd.approvalId, cmd.kind === 'approve' ? 'allowed-once' : 'rejected', message.senderId, policy);
                        if (destination.notify) {
                            const text = result.confirmation && !await result.confirmation
                                ? checkApprovalOutcome : result.message;
                            await sendReply(text);
                        }
                        return;
                    }
                }
            })();
        if (this.settings.busyMode === 'steer' && this.queue.isBusy(lane)) {
            void this.harnessBridge.stopConversation(key).catch(() => {
                this.pushEvent(message.channel, 'warn', 'could not interrupt active IM turn');
            });
        }
        return this.queue.enqueue(lane, async () => {
            const config = this.settings.channels[message.channel];
            if (signal.aborted || !evaluateAccess(message, config.access).allowed)
                return;
            try {
                await this.harnessBridge.runTurn(message, deliver, signal);
            }
            catch (error) {
                if (signal.aborted)
                    return;
                const msg = error instanceof Error ? error.message : String(error);
                this.pushEvent(message.channel, 'error', `turn failed: ${msg}`);
                await sendReply(`处理消息时出现异常: ${msg}`).catch(() => { });
            }
        });
    }
    getStateSnapshot() {
        return {
            settings: redactSettingsForClient(this.settings),
            channels: {
                feishu: this.adapters.feishu.getStatus(),
                dingtalk: this.adapters.dingtalk.getStatus(),
                wecom: this.adapters.wecom.getStatus(),
                webhook: this.adapters.webhook.getStatus(),
            },
            events: [...this.events],
            pendingApprovals: this.approvalBridge.pendingCount(),
            webhookEndpoints: {
                wecom: `${ROUTE_PREFIX}/webhook/wecom`,
                webhook: `${ROUTE_PREFIX}/webhook/generic`,
            },
        };
    }
    async dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        for (const channel of CHANNEL_IDS)
            this.generations[channel].controller.abort();
        this.approvalBridge.disposeAll();
        await Promise.all(CHANNEL_IDS.map((id) => this.adapters[id].stop()));
        await this.harnessBridge.disposeAll();
    }
    pushEvent(channel, level, message) {
        this.events.unshift({
            ts: Date.now(),
            channel,
            level,
            message,
        });
        if (this.events.length > 50) {
            this.events.length = 50;
        }
    }
}
