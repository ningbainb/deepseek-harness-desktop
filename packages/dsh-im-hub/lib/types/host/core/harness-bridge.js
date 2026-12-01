import { randomUUID } from 'node:crypto';
import { getHostService, } from "../../core/host-types.js";
import { splitMessageChunks } from "./commands.js";
import { admitWorkspace, getWorkspaceScope, ImWorkspaceUnavailableError } from "./workspace-admission.js";
function extractTextBlocks(content) {
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const block of content) {
        if (!block || typeof block !== 'object')
            continue;
        const rec = block;
        if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
            parts.push(rec.text);
        }
    }
    return parts.join('\n');
}
export function buildConversationKey(channel, conversationId) {
    return `${channel}:${conversationId}`;
}
export class HarnessBridge {
    ctx;
    getDefaultWorkspacePath;
    getMaxReplyChars;
    customTurnRunner;
    onLog;
    bindings = new Map();
    sessionToKey = new Map();
    workspaceOverrides = new Map();
    inflightOpen = new Map();
    turnCollectors = new Map();
    constructor(options) {
        this.ctx = options.ctx;
        this.getDefaultWorkspacePath = options.getDefaultWorkspacePath;
        this.getMaxReplyChars = options.getMaxReplyChars;
        this.customTurnRunner = options.turnRunner;
        this.onLog = options.onLog;
    }
    install(ctx) {
        const registrar = ctx;
        const dispose = registrar.on('session/event', (session, event) => {
            const sessionId = session?.header?.id ?? session?.id;
            if (!sessionId)
                return;
            const collector = this.turnCollectors.get(sessionId);
            if (!collector)
                return;
            const data = (event.data && typeof event.data === 'object' ? event.data : event);
            if (event.type === 'assistant/message') {
                const messageObj = (data.message && typeof data.message === 'object' ? data.message : data);
                const text = extractTextBlocks(messageObj.content);
                if (text)
                    collector.chunks.push(text);
            }
            else if (event.type === 'turn/end') {
                const reason = data.reason;
                if (reason && reason.kind === 'error') {
                    const detail = (reason.error ?? reason.failure);
                    const msg = typeof detail?.message === 'string'
                        ? detail.message
                        : typeof reason.message === 'string'
                            ? reason.message
                            : 'turn failed';
                    collector.error = msg;
                }
            }
        });
        return () => {
            dispose();
            void this.disposeAll();
        };
    }
    getBinding(conversationKey) {
        return this.bindings.get(conversationKey);
    }
    getBindingByAgentId(agentId) {
        const key = this.sessionToKey.get(agentId);
        if (key)
            return this.bindings.get(key);
        for (const binding of this.bindings.values()) {
            if (binding.agentId === agentId || binding.sessionId === agentId)
                return binding;
        }
        return undefined;
    }
    resolveWorkspacePath(conversationKey) {
        const requested = this.workspaceOverrides.get(conversationKey) ?? this.getDefaultWorkspacePath().trim();
        if (this.ctx)
            return admitWorkspace(this.ctx, requested).path;
        if (this.customTurnRunner)
            return requested || process.cwd();
        throw new ImWorkspaceUnavailableError();
    }
    async setWorkspace(conversationKey, nextPath, signal) {
        const requested = nextPath.trim();
        if (!requested) {
            return this.resolveWorkspacePath(conversationKey);
        }
        if (!this.ctx)
            throw new ImWorkspaceUnavailableError();
        await getWorkspaceScope(this.ctx).ready?.();
        signal?.throwIfAborted();
        const resolved = admitWorkspace(this.ctx, requested).path;
        this.workspaceOverrides.set(conversationKey, resolved);
        await this.resetConversation(conversationKey);
        return resolved;
    }
    async stopConversation(conversationKey) {
        const binding = this.bindings.get(conversationKey);
        if (!binding)
            return false;
        binding.agent.cancel?.({ kind: 'user' });
        return true;
    }
    async resetConversation(conversationKey) {
        const inflight = this.inflightOpen.get(conversationKey);
        if (inflight) {
            this.inflightOpen.delete(conversationKey);
            inflight.controller.abort();
        }
        const binding = this.bindings.get(conversationKey);
        if (!binding)
            return Boolean(inflight);
        this.bindings.delete(conversationKey);
        this.sessionToKey.delete(binding.sessionId);
        this.sessionToKey.delete(binding.agentId);
        this.turnCollectors.delete(binding.sessionId);
        binding.agent.cancel?.({ kind: 'user' });
        await binding.handle?.dispose().catch(() => { });
        return true;
    }
    async runTurn(message, sendReply, signal) {
        const key = buildConversationKey(message.channel, message.conversationId);
        if (this.ctx)
            await getWorkspaceScope(this.ctx).ready?.();
        signal?.throwIfAborted();
        const workspacePath = this.resolveWorkspacePath(key);
        let replyText = '';
        if (this.customTurnRunner) {
            replyText = await this.customTurnRunner(message, key, workspacePath);
        }
        else {
            const binding = await this.getOrCreateBinding(key, workspacePath, signal);
            signal?.throwIfAborted();
            if (!this.ctx || this.resolveWorkspacePath(key) !== binding.workspacePath || this.bindings.get(key) !== binding) {
                throw new ImWorkspaceUnavailableError();
            }
            const { service, scope } = admitWorkspace(this.ctx, binding.workspacePath);
            binding.lastActivity = Date.now();
            binding.lastReplyContext = message.replyContext;
            binding.audience = { chatType: message.chatType, senderId: message.senderId };
            replyText = await service.run(scope, () => this.executeAgentTurn(binding, message));
        }
        const chunks = splitMessageChunks(replyText, this.getMaxReplyChars());
        for (const chunk of chunks) {
            await sendReply({
                text: chunk,
                replyContext: message.replyContext,
            });
        }
    }
    async resetChannel(channel, onReset) {
        const prefix = `${channel}:`;
        const keys = new Set([...this.bindings.keys(), ...this.inflightOpen.keys(), ...this.workspaceOverrides.keys()]);
        await Promise.all([...keys].filter(key => key.startsWith(prefix)).map(async (key) => {
            this.workspaceOverrides.delete(key);
            onReset(key);
            await this.resetConversation(key);
        }));
    }
    async disposeAll() {
        const keys = new Set([...this.bindings.keys(), ...this.inflightOpen.keys()]);
        for (const key of keys) {
            await this.resetConversation(key);
        }
    }
    async getOrCreateBinding(conversationKey, workspacePath, signal) {
        const existing = this.bindings.get(conversationKey);
        if (existing?.workspacePath === workspacePath)
            return existing;
        if (existing)
            await this.resetConversation(conversationKey);
        signal?.throwIfAborted();
        const inflight = this.inflightOpen.get(conversationKey);
        if (inflight)
            return inflight.task;
        const controller = new AbortController();
        const task = this.createBinding(conversationKey, workspacePath, controller.signal);
        this.inflightOpen.set(conversationKey, { controller, task });
        try {
            return await task;
        }
        finally {
            if (this.inflightOpen.get(conversationKey)?.controller === controller) {
                this.inflightOpen.delete(conversationKey);
            }
        }
    }
    async resolveDefaultAgentOptions() {
        if (!this.ctx)
            return undefined;
        const defaultModel = getHostService(this.ctx, 'agentDefaultModel');
        const selection = defaultModel?.currentSelection?.();
        if (selection?.provider && selection?.model) {
            return {
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
            };
        }
        const llm = getHostService(this.ctx, 'llm');
        const providers = llm?.listProviders?.() ?? [];
        for (const entry of providers) {
            const providerId = typeof entry === 'string' ? entry : entry?.id;
            if (!providerId)
                continue;
            try {
                const models = (await llm?.listModels?.(providerId)) ?? [];
                const firstModel = models[0];
                if (firstModel?.id) {
                    return { provider: providerId, model: firstModel.id };
                }
            }
            catch {
                // Ignore individual provider lookup errors and try next provider.
            }
        }
        return undefined;
    }
    async createBinding(conversationKey, workspacePath, signal) {
        const ctx = this.ctx;
        const agents = ctx ? getHostService(ctx, 'agents') : undefined;
        if (!ctx || !agents?.create) {
            throw new Error('DSH agents service is unavailable');
        }
        const create = agents.create.bind(agents);
        const sessionId = `session-${randomUUID()}`;
        const agentOptions = await this.resolveDefaultAgentOptions();
        signal.throwIfAborted();
        if (this.resolveWorkspacePath(conversationKey) !== workspacePath)
            throw new ImWorkspaceUnavailableError();
        const { service, scope } = admitWorkspace(ctx, workspacePath);
        const created = await service.run(scope, () => create({
            sessionId,
            meta: { cwd: workspacePath },
            ...(agentOptions ? { agentOptions } : {}),
        }));
        try {
            signal.throwIfAborted();
            if (this.resolveWorkspacePath(conversationKey) !== workspacePath)
                throw new ImWorkspaceUnavailableError();
        }
        catch (error) {
            await created.dispose().catch(() => { });
            throw error;
        }
        const binding = {
            conversationKey,
            sessionId,
            agentId: created.agent.id,
            agent: created.agent,
            handle: created,
            workspacePath,
            lastActivity: Date.now(),
        };
        this.bindings.set(conversationKey, binding);
        this.sessionToKey.set(sessionId, conversationKey);
        this.sessionToKey.set(created.agent.id, conversationKey);
        return binding;
    }
    async executeAgentTurn(binding, message) {
        const collector = { chunks: [], error: undefined };
        this.turnCollectors.set(binding.sessionId, collector);
        const senderPrefix = message.chatType === 'group'
            ? `[${message.senderName ?? message.senderId} (${message.senderId})] `
            : '';
        const promptText = `${senderPrefix}${message.text}`;
        const run = async () => {
            binding.agent.followup({
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text: promptText }],
                source: { kind: 'user' },
            });
            await binding.agent.whenIdle();
        };
        const privacy = this.ctx && getHostService(this.ctx, 'outboundPromptDlp');
        try {
            if (privacy?.withExternalDelivery)
                await privacy.withExternalDelivery(binding.sessionId, run);
            else
                await run();
        }
        catch (error) {
            this.onLog?.('warn', `turn interrupted for ${binding.conversationKey}: ${error instanceof Error ? error.message : String(error)}`);
            if (collector.chunks.length === 0) {
                return `执行中断: ${error instanceof Error ? error.message : String(error)}`;
            }
        }
        finally {
            this.turnCollectors.delete(binding.sessionId);
        }
        const body = collector.chunks.join('\n\n').trim();
        if (collector.error && !body) {
            return `本轮执行异常: ${collector.error}`;
        }
        if (collector.error && body) {
            return `${body}\n\n本轮执行异常: ${collector.error}`;
        }
        return body || '（无文本输出）';
    }
}
