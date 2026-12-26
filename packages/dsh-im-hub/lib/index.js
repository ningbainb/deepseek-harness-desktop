import { createRequire } from "node:module";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
//#region src/host/no-store-json-response.ts
function sendJson(response, statusCode, body) {
	response.writeHead(statusCode, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	response.end(JSON.stringify(body));
}
//#endregion
//#region src/core/get-host-service.ts
/** Read the current scoped service or its directly exposed context property. */
function getHostService(ctx, name) {
	const candidate = ctx;
	try {
		return candidate.get?.(name) ?? candidate[name];
	} catch {
		return;
	}
}
//#endregion
//#region src/core/settings.ts
const PACKAGE_ID = "@ningbainb/dsh-im-hub";
const ROUTE_PREFIX = "/api/dsh-im-hub";
const SETTINGS_FILE = "im-hub.json";
const SECRET_MASK = "••••••••";
const CHANNEL_IDS = [
	"feishu",
	"dingtalk",
	"wecom",
	"webhook"
];
function defaultAccessPolicy() {
	return {
		mode: "allowlist",
		allowUsers: [],
		allowGroups: [],
		groupMentionOnly: true
	};
}
function defaultSettings() {
	return {
		version: 1,
		enabled: false,
		busyMode: "queue",
		dualApproval: true,
		maxReplyChars: 3500,
		defaultWorkspacePath: "",
		channels: {
			feishu: {
				enabled: false,
				appId: "",
				appSecret: "",
				domain: "feishu",
				access: defaultAccessPolicy()
			},
			dingtalk: {
				enabled: false,
				clientId: "",
				clientSecret: "",
				robotCode: "",
				access: defaultAccessPolicy()
			},
			wecom: {
				enabled: false,
				mode: "webhook",
				webhookUrl: "",
				corpId: "",
				corpSecret: "",
				agentId: "",
				token: "",
				encodingAesKey: "",
				access: defaultAccessPolicy()
			},
			webhook: {
				enabled: false,
				signingSecret: "",
				outboundUrl: "",
				outboundHeaders: {},
				replayWindowSec: 300,
				access: defaultAccessPolicy()
			}
		}
	};
}
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function asTrimmedString(value, fallback = "") {
	return typeof value === "string" ? value.trim() : fallback;
}
function mergeSecret(incoming, existing) {
	if (typeof incoming !== "string") return existing ?? "";
	const trimmed = incoming.trim();
	if (trimmed === "••••••••") return existing ?? "";
	return trimmed;
}
function normalizeStringList(value) {
	if (!Array.isArray(value)) return [];
	const seen = /* @__PURE__ */ new Set();
	const output = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		output.push(trimmed);
	}
	return output;
}
function normalizeHeaders(value) {
	const raw = asRecord(value);
	const out = {};
	for (const [key, val] of Object.entries(raw)) {
		const k = key.trim();
		if (!k || typeof val !== "string") continue;
		out[k] = val.trim();
	}
	return out;
}
function normalizeAccessPolicy(raw, fallback) {
	const rec = asRecord(raw);
	const mode = rec.mode === "open" ? "open" : fallback.mode;
	return {
		mode: rec.mode === "open" || rec.mode === "allowlist" ? rec.mode : mode,
		allowUsers: Array.isArray(rec.allowUsers) ? normalizeStringList(rec.allowUsers) : [...fallback.allowUsers],
		allowGroups: Array.isArray(rec.allowGroups) ? normalizeStringList(rec.allowGroups) : [...fallback.allowGroups],
		groupMentionOnly: typeof rec.groupMentionOnly === "boolean" ? rec.groupMentionOnly : fallback.groupMentionOnly
	};
}
function clampInteger(value, fallback, min, max) {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.max(min, Math.min(max, Math.round(num)));
}
function isMaskedSecretWebhookUrl(url) {
	const qIndex = url.indexOf("?");
	if (qIndex < 0) return false;
	return url.slice(qIndex).includes(SECRET_MASK);
}
function normalizeSettings(raw, existing) {
	const problems = [];
	const base = existing ? structuredCloneSafe(existing) : defaultSettings();
	const rec = asRecord(raw);
	const rawChannels = asRecord(rec.channels);
	const feishuRaw = asRecord(rawChannels.feishu);
	const dingtalkRaw = asRecord(rawChannels.dingtalk);
	const wecomRaw = asRecord(rawChannels.wecom);
	const webhookRaw = asRecord(rawChannels.webhook);
	const incomingWebhookUrl = typeof wecomRaw.webhookUrl === "string" ? wecomRaw.webhookUrl.trim() : void 0;
	const mergedWeComWebhookUrl = incomingWebhookUrl === void 0 ? base.channels.wecom.webhookUrl : incomingWebhookUrl === "••••••••" || isMaskedSecretWebhookUrl(incomingWebhookUrl) ? base.channels.wecom.webhookUrl : incomingWebhookUrl;
	const settings = {
		version: 1,
		enabled: typeof rec.enabled === "boolean" ? rec.enabled : base.enabled,
		busyMode: rec.busyMode === "steer" || rec.busyMode === "queue" ? rec.busyMode : base.busyMode,
		dualApproval: typeof rec.dualApproval === "boolean" ? rec.dualApproval : base.dualApproval,
		maxReplyChars: clampInteger(rec.maxReplyChars, base.maxReplyChars, 500, 16e3),
		defaultWorkspacePath: typeof rec.defaultWorkspacePath === "string" ? rec.defaultWorkspacePath.trim() : base.defaultWorkspacePath,
		channels: {
			feishu: {
				enabled: typeof feishuRaw.enabled === "boolean" ? feishuRaw.enabled : base.channels.feishu.enabled,
				appId: asTrimmedString(feishuRaw.appId, base.channels.feishu.appId),
				appSecret: mergeSecret(feishuRaw.appSecret, base.channels.feishu.appSecret),
				domain: feishuRaw.domain === "lark" || feishuRaw.domain === "feishu" ? feishuRaw.domain : base.channels.feishu.domain,
				access: normalizeAccessPolicy(feishuRaw.access, base.channels.feishu.access)
			},
			dingtalk: {
				enabled: typeof dingtalkRaw.enabled === "boolean" ? dingtalkRaw.enabled : base.channels.dingtalk.enabled,
				clientId: asTrimmedString(dingtalkRaw.clientId, base.channels.dingtalk.clientId),
				clientSecret: mergeSecret(dingtalkRaw.clientSecret, base.channels.dingtalk.clientSecret),
				robotCode: asTrimmedString(dingtalkRaw.robotCode, base.channels.dingtalk.robotCode),
				access: normalizeAccessPolicy(dingtalkRaw.access, base.channels.dingtalk.access)
			},
			wecom: {
				enabled: typeof wecomRaw.enabled === "boolean" ? wecomRaw.enabled : base.channels.wecom.enabled,
				mode: wecomRaw.mode === "app" || wecomRaw.mode === "webhook" ? wecomRaw.mode : base.channels.wecom.mode,
				webhookUrl: mergedWeComWebhookUrl,
				corpId: asTrimmedString(wecomRaw.corpId, base.channels.wecom.corpId),
				corpSecret: mergeSecret(wecomRaw.corpSecret, base.channels.wecom.corpSecret),
				agentId: asTrimmedString(wecomRaw.agentId, base.channels.wecom.agentId),
				token: mergeSecret(wecomRaw.token, base.channels.wecom.token),
				encodingAesKey: mergeSecret(wecomRaw.encodingAesKey, base.channels.wecom.encodingAesKey),
				access: normalizeAccessPolicy(wecomRaw.access, base.channels.wecom.access)
			},
			webhook: {
				enabled: typeof webhookRaw.enabled === "boolean" ? webhookRaw.enabled : base.channels.webhook.enabled,
				signingSecret: mergeSecret(webhookRaw.signingSecret, base.channels.webhook.signingSecret),
				outboundUrl: asTrimmedString(webhookRaw.outboundUrl, base.channels.webhook.outboundUrl),
				outboundHeaders: webhookRaw.outboundHeaders !== void 0 ? normalizeHeaders(webhookRaw.outboundHeaders) : { ...base.channels.webhook.outboundHeaders },
				replayWindowSec: clampInteger(webhookRaw.replayWindowSec, base.channels.webhook.replayWindowSec, 30, 3600),
				access: normalizeAccessPolicy(webhookRaw.access, base.channels.webhook.access)
			}
		}
	};
	if (settings.channels.feishu.enabled && (!settings.channels.feishu.appId || !settings.channels.feishu.appSecret)) problems.push("feishu: appId and appSecret are recommended when enabled");
	if (settings.channels.dingtalk.enabled && (!settings.channels.dingtalk.clientId || !settings.channels.dingtalk.clientSecret)) problems.push("dingtalk: clientId and clientSecret are recommended when enabled");
	if (settings.channels.wecom.enabled) {
		if (settings.channels.wecom.mode === "webhook" && !settings.channels.wecom.webhookUrl) problems.push("wecom: webhookUrl is recommended in webhook mode");
		if (settings.channels.wecom.mode === "app" && (!settings.channels.wecom.corpId || !settings.channels.wecom.corpSecret)) problems.push("wecom: corpId and corpSecret are recommended in app mode");
	}
	if (settings.channels.webhook.enabled && !settings.channels.webhook.signingSecret) problems.push("webhook: signingSecret is required for inbound verification");
	return {
		settings,
		problems
	};
}
function maskSecret(value) {
	return value.trim() === "" ? "" : SECRET_MASK;
}
function maskWebhookUrl(url) {
	const trimmed = url.trim();
	if (!trimmed) return "";
	const keyIndex = trimmed.indexOf("key=");
	if (keyIndex < 0) return trimmed;
	const prefix = trimmed.slice(0, keyIndex + 4);
	const rest = trimmed.slice(keyIndex + 4);
	const ampIndex = rest.indexOf("&");
	const suffix = ampIndex >= 0 ? rest.slice(ampIndex) : "";
	return `${prefix}${SECRET_MASK}${suffix}`;
}
function redactSettingsForClient(settings) {
	const cloned = structuredCloneSafe(settings);
	cloned.channels.feishu.appSecret = maskSecret(cloned.channels.feishu.appSecret);
	cloned.channels.dingtalk.clientSecret = maskSecret(cloned.channels.dingtalk.clientSecret);
	cloned.channels.wecom.corpSecret = maskSecret(cloned.channels.wecom.corpSecret);
	cloned.channels.wecom.token = maskSecret(cloned.channels.wecom.token);
	cloned.channels.wecom.encodingAesKey = maskSecret(cloned.channels.wecom.encodingAesKey);
	cloned.channels.wecom.webhookUrl = maskWebhookUrl(cloned.channels.wecom.webhookUrl);
	cloned.channels.webhook.signingSecret = maskSecret(cloned.channels.webhook.signingSecret);
	return cloned;
}
function structuredCloneSafe(value) {
	return JSON.parse(JSON.stringify(value));
}
//#endregion
//#region src/host/channels/stream-connection.ts
/** Own one inbound stream, including discovery, socket callbacks and its reconnect timer. */
var StreamConnection = class {
	attempt = new AbortController();
	socket;
	heartbeat;
	reconnect;
	failures = 0;
	get signal() {
		return this.attempt.signal;
	}
	reset() {
		this.attempt.abort();
		this.attempt = new AbortController();
		clearTimeout(this.reconnect);
		this.reconnect = void 0;
		const socket = this.socket;
		if (socket) {
			this.detach(socket);
			try {
				socket.close(1e3, "stopped");
			} catch {}
		}
		return this.signal;
	}
	detach(socket) {
		clearInterval(this.heartbeat);
		this.heartbeat = void 0;
		this.socket = void 0;
		socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
	}
	attach(signal, socket, events) {
		if (signal.aborted) {
			try {
				socket.close(1e3, "stopped");
			} catch {}
			return;
		}
		this.socket = socket;
		const current = () => !signal.aborted && this.socket === socket;
		socket.onopen = () => {
			if (!current()) return;
			this.failures = 0;
			events.open();
			if (events.ping && current()) {
				clearInterval(this.heartbeat);
				this.heartbeat = setInterval(() => {
					if (current()) events.ping?.();
				}, 3e4);
			}
		};
		socket.onmessage = (event) => {
			if (current()) events.message(event.data);
		};
		socket.onerror = () => {
			if (current()) events.error();
		};
		socket.onclose = () => {
			if (!current()) return;
			this.detach(socket);
			events.close();
		};
	}
	retry(signal, restart) {
		if (signal.aborted || this.reconnect !== void 0) return;
		const delayMs = Math.min(3e4, 1e3 * 2 ** this.failures);
		this.failures++;
		this.reconnect = setTimeout(() => {
			if (signal.aborted) return;
			this.reconnect = void 0;
			restart();
		}, delayMs);
	}
};
//#endregion
//#region src/host/channels/dingtalk.ts
function defaultWebSocketFactory(url) {
	return new WebSocket(url);
}
var DingTalkAdapter = class {
	id = "dingtalk";
	getConfig;
	onMessage;
	onEvent;
	fetchImpl;
	webSocketFactory;
	tokenCache = null;
	stream = new StreamConnection();
	dedupIds = /* @__PURE__ */ new Set();
	status = {
		id: "dingtalk",
		enabled: false,
		state: "disabled",
		messageCount: 0
	};
	constructor(options) {
		this.getConfig = options.getConfig;
		this.onMessage = options.onMessage;
		this.onEvent = options.onEvent;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory;
	}
	getStatus() {
		return { ...this.status };
	}
	async start() {
		const signal = this.stream.reset();
		this.tokenCache = null;
		const cfg = this.getConfig();
		if (!cfg.enabled) {
			this.status = {
				id: "dingtalk",
				enabled: false,
				state: "disabled",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (!cfg.clientId || !cfg.clientSecret) {
			this.status = {
				id: "dingtalk",
				enabled: true,
				state: "error",
				lastError: "missing clientId or clientSecret",
				messageCount: this.status.messageCount
			};
			return;
		}
		this.status = {
			id: "dingtalk",
			enabled: true,
			state: "connecting",
			detail: "opening dingtalk stream gateway",
			messageCount: this.status.messageCount
		};
		try {
			const { endpoint, ticket } = await this.openGatewayConnection(cfg, signal);
			if (signal.aborted) return;
			const sep = endpoint.includes("?") ? "&" : "?";
			this.openWebSocket(`${endpoint}${sep}ticket=${encodeURIComponent(ticket)}`, signal);
		} catch (error) {
			if (signal.aborted) return;
			const message = error instanceof Error ? error.message : String(error);
			this.status = {
				id: "dingtalk",
				enabled: true,
				state: "error",
				lastError: message,
				messageCount: this.status.messageCount
			};
			this.onEvent?.("error", `dingtalk start failed: ${message}`);
			this.stream.retry(signal, () => this.start());
		}
	}
	async stop() {
		this.stream.reset();
		this.tokenCache = null;
		const cfg = this.getConfig();
		this.status = {
			id: "dingtalk",
			enabled: cfg.enabled,
			state: cfg.enabled ? "idle" : "disabled",
			messageCount: this.status.messageCount
		};
	}
	async fetchAccessToken(cfg = this.getConfig()) {
		if (!cfg.clientId || !cfg.clientSecret) throw new Error("dingtalk clientId and clientSecret are required");
		const signal = this.stream.signal;
		const now = Date.now();
		if (this.tokenCache && now < this.tokenCache.expiresAt) return this.tokenCache.token;
		const response = await this.fetchImpl("https://api.dingtalk.com/v1.0/oauth2/accessToken", {
			method: "POST",
			signal,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				appKey: cfg.clientId,
				appSecret: cfg.clientSecret
			})
		});
		if (!response.ok) throw new Error(`dingtalk token HTTP ${response.status}`);
		const json = await response.json();
		if (!json.accessToken) throw new Error(`dingtalk token error: ${json.message ?? "missing accessToken"}`);
		signal.throwIfAborted();
		const ttlMs = Math.max(60, (json.expireIn ?? 7200) - 300) * 1e3;
		this.tokenCache = {
			token: json.accessToken,
			expiresAt: now + ttlMs
		};
		return json.accessToken;
	}
	async send(conversationId, reply) {
		const cfg = this.getConfig();
		const sessionWebhook = typeof reply.replyContext?.sessionWebhook === "string" ? reply.replyContext.sessionWebhook : "";
		if (sessionWebhook) {
			const response = await this.fetchImpl(sessionWebhook, {
				method: "POST",
				headers: { "content-type": "application/json; charset=utf-8" },
				body: JSON.stringify({
					msgtype: "markdown",
					markdown: {
						title: reply.title ?? "DeepSeek Harness",
						text: reply.text
					}
				})
			});
			if (!response.ok) throw new Error(`dingtalk sessionWebhook HTTP ${response.status}`);
			return;
		}
		if (!cfg.robotCode) throw new Error("dingtalk send requires sessionWebhook or robotCode");
		const token = await this.fetchAccessToken(cfg);
		const response = await this.fetchImpl("https://api.dingtalk.com/v1.0/robot/groupMessages/send", {
			method: "POST",
			headers: {
				"x-acs-dingtalk-access-token": token,
				"content-type": "application/json; charset=utf-8"
			},
			body: JSON.stringify({
				robotCode: cfg.robotCode,
				openConversationId: conversationId,
				msgKey: "sampleMarkdown",
				msgParam: JSON.stringify({
					title: reply.title ?? "DeepSeek Harness",
					text: reply.text
				})
			})
		});
		if (!response.ok) throw new Error(`dingtalk robot send HTTP ${response.status}`);
	}
	async testConnection() {
		const cfg = this.getConfig();
		if (!cfg.clientId || !cfg.clientSecret) return {
			ok: false,
			detail: "Client ID 或 Client Secret 为空"
		};
		try {
			this.tokenCache = null;
			await this.fetchAccessToken(cfg);
			return {
				ok: true,
				detail: "已成功通过钉钉 OAuth2 鉴权"
			};
		} catch (error) {
			return {
				ok: false,
				detail: error instanceof Error ? error.message : String(error)
			};
		}
	}
	async openGatewayConnection(cfg, signal) {
		const response = await this.fetchImpl("https://api.dingtalk.com/v1.0/gateway/connections/open", {
			method: "POST",
			signal,
			headers: {
				accept: "application/json",
				"content-type": "application/json; charset=utf-8"
			},
			body: JSON.stringify({
				clientId: cfg.clientId,
				clientSecret: cfg.clientSecret,
				subscriptions: [{
					type: "EVENT",
					topic: "*"
				}, {
					type: "CALLBACK",
					topic: "/v1.0/im/bot/messages/get"
				}],
				ua: "dsh-im-hub/0.1"
			})
		});
		if (!response.ok) throw new Error(`dingtalk gateway open HTTP ${response.status}`);
		const json = await response.json();
		if (!json.endpoint || !json.ticket) throw new Error(`dingtalk gateway invalid response: ${json.message ?? "missing endpoint/ticket"}`);
		return {
			endpoint: json.endpoint,
			ticket: json.ticket
		};
	}
	openWebSocket(url, signal) {
		const ws = this.webSocketFactory(url);
		this.stream.attach(signal, ws, {
			open: () => {
				this.status = {
					id: "dingtalk",
					enabled: true,
					state: "connected",
					detail: "stream connected",
					lastEventAt: Date.now(),
					messageCount: this.status.messageCount
				};
				this.onEvent?.("info", "dingtalk stream connected");
			},
			message: (data) => {
				if (typeof data === "string") this.handleStreamFrame(ws, data);
			},
			error: () => {
				this.status = {
					...this.status,
					state: "error",
					lastError: "dingtalk stream socket error"
				};
			},
			close: () => {
				this.status = {
					...this.status,
					state: "connecting",
					detail: "reconnecting"
				};
				this.stream.retry(signal, () => this.start());
			}
		});
	}
	async handleStreamFrame(ws, raw) {
		let frame;
		try {
			frame = JSON.parse(raw);
		} catch {
			return;
		}
		const messageId = frame.headers?.messageId;
		const topic = frame.headers?.topic;
		if (frame.type === "SYSTEM") {
			if (topic === "ping") {
				ws.send(JSON.stringify({
					code: 200,
					headers: { messageId },
					message: "OK",
					data: frame.data ?? ""
				}));
				return;
			}
			if (topic === "disconnect") try {
				ws.close(1e3, "server disconnect");
			} catch {}
			return;
		}
		if (frame.type !== "CALLBACK" || topic !== "/v1.0/im/bot/messages/get") return;
		ws.send(JSON.stringify({
			code: 200,
			headers: {
				contentType: "application/json",
				messageId
			},
			message: "OK",
			data: "{}"
		}));
		if (!frame.data) return;
		let payload;
		try {
			payload = JSON.parse(frame.data);
		} catch {
			return;
		}
		const msgId = String(payload.msgId ?? messageId ?? "");
		const conversationId = String(payload.conversationId ?? payload.senderStaffId ?? payload.senderId ?? "");
		if (!msgId || !conversationId) return;
		if (this.recordSeen(msgId)) return;
		const chatType = payload.conversationType === "2" ? "group" : "direct";
		const senderId = String(payload.senderStaffId ?? payload.senderId ?? "unknown");
		const senderName = typeof payload.senderNick === "string" ? payload.senderNick : void 0;
		const textObj = payload.text;
		const text = typeof textObj?.content === "string" ? textObj.content.trim() : typeof payload.content === "string" ? payload.content.trim() : "";
		const sessionWebhook = typeof payload.sessionWebhook === "string" ? payload.sessionWebhook : void 0;
		this.status.lastEventAt = Date.now();
		this.status.messageCount += 1;
		await this.onMessage({
			channel: "dingtalk",
			messageId: msgId,
			conversationId,
			chatType,
			senderId,
			senderName,
			text,
			mentioned: Boolean(payload.isInAtList) || chatType === "direct",
			replyContext: sessionWebhook ? { sessionWebhook } : void 0,
			receivedAt: Date.now()
		});
	}
	recordSeen(messageId) {
		if (this.dedupIds.has(messageId)) return true;
		this.dedupIds.add(messageId);
		if (this.dedupIds.size > 512) {
			const oldest = this.dedupIds.values().next().value;
			if (oldest !== void 0) this.dedupIds.delete(oldest);
		}
		return false;
	}
};
//#endregion
//#region src/host/channels/feishu.ts
const require = createRequire(import.meta.url);
function loadFeishuSdk() {
	const entry = require.resolve("@larksuiteoapi/node-sdk");
	const protobuf = createRequire(entry)("protobufjs/minimal");
	const existingLong = protobuf.util.Long;
	try {
		return require(entry);
	} finally {
		if (protobuf.util.Long !== existingLong) {
			protobuf.util.Long = existingLong;
			protobuf.configure();
		}
	}
}
function resolveFeishuBaseUrl(domain) {
	return domain === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn";
}
function extractFeishuTextContent(rawContent) {
	if (!rawContent) return "";
	try {
		const parsed = JSON.parse(rawContent);
		if (typeof parsed.text === "string") return parsed.text.trim();
	} catch {}
	return rawContent.trim();
}
var FeishuAdapter = class {
	id = "feishu";
	getConfig;
	onMessage;
	onEvent;
	fetchImpl;
	webSocketFactory;
	sdkClient;
	tokenCache = null;
	stream = new StreamConnection();
	dedupIds = /* @__PURE__ */ new Set();
	status = {
		id: "feishu",
		enabled: false,
		state: "disabled",
		messageCount: 0
	};
	constructor(options) {
		this.getConfig = options.getConfig;
		this.onMessage = options.onMessage;
		this.onEvent = options.onEvent;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.webSocketFactory = options.webSocketFactory;
	}
	getStatus() {
		return { ...this.status };
	}
	async start() {
		const signal = this.stream.reset();
		this.closeSdkClient();
		this.tokenCache = null;
		const cfg = this.getConfig();
		if (!cfg.enabled) {
			this.status = {
				id: "feishu",
				enabled: false,
				state: "disabled",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (!cfg.appId || !cfg.appSecret) {
			this.status = {
				id: "feishu",
				enabled: true,
				state: "error",
				lastError: "missing appId or appSecret",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (!this.webSocketFactory && !/^cli_[0-9a-f]{16}$/i.test(cfg.appId)) {
			this.status = {
				...this.status,
				enabled: true,
				state: "error",
				lastError: "invalid feishu appId"
			};
			return;
		}
		this.status = {
			id: "feishu",
			enabled: true,
			state: "connecting",
			detail: "requesting ws endpoint",
			messageCount: this.status.messageCount
		};
		try {
			if (!this.webSocketFactory) {
				await this.openSdkConnection(cfg, signal);
				return;
			}
			const wsUrl = await this.requestWsEndpoint(cfg, signal);
			if (signal.aborted) return;
			this.openWebSocket(this.webSocketFactory(wsUrl), signal);
		} catch (error) {
			if (signal.aborted) return;
			const message = error instanceof Error ? error.message : String(error);
			this.status = {
				id: "feishu",
				enabled: true,
				state: "error",
				lastError: message,
				messageCount: this.status.messageCount
			};
			this.onEvent?.("error", `feishu start failed: ${message}`);
			this.stream.retry(signal, () => this.start());
		}
	}
	async stop() {
		this.stream.reset();
		this.closeSdkClient();
		this.tokenCache = null;
		const cfg = this.getConfig();
		this.status = {
			id: "feishu",
			enabled: cfg.enabled,
			state: cfg.enabled ? "idle" : "disabled",
			messageCount: this.status.messageCount
		};
	}
	closeSdkClient() {
		const client = this.sdkClient;
		this.sdkClient = void 0;
		client?.close({ force: true });
	}
	markConnected() {
		this.status = {
			id: "feishu",
			enabled: true,
			state: "connected",
			detail: "websocket connected",
			lastEventAt: Date.now(),
			messageCount: this.status.messageCount
		};
		this.onEvent?.("info", "feishu websocket connected");
	}
	async openSdkConnection(cfg, signal) {
		const { EventDispatcher, LoggerLevel, WSClient } = loadFeishuSdk();
		const ignore = () => {};
		const logger = {
			error: ignore,
			warn: ignore,
			info: ignore,
			debug: ignore,
			trace: ignore
		};
		const client = new WSClient({
			appId: cfg.appId,
			appSecret: cfg.appSecret,
			domain: resolveFeishuBaseUrl(cfg.domain),
			logger,
			loggerLevel: LoggerLevel.error,
			handshakeTimeoutMs: 15e3,
			wsConfig: { pingTimeout: 15 },
			httpInstance: { request: async ({ url, method, headers, data, timeout }) => {
				if (!url) throw new Error("missing Feishu discovery URL");
				const response = await this.fetchImpl(url, {
					method,
					headers: {
						...headers,
						"content-type": "application/json; charset=utf-8"
					},
					body: JSON.stringify(data),
					signal: timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal
				});
				if (!response.ok) throw new Error(`feishu ws endpoint HTTP ${response.status}`);
				return await response.json();
			} },
			onReady: () => {
				if (!signal.aborted) this.markConnected();
			},
			onReconnected: () => {
				if (!signal.aborted) this.markConnected();
			},
			onReconnecting: () => {
				if (!signal.aborted) this.status = {
					...this.status,
					state: "connecting",
					detail: "reconnecting"
				};
			},
			onError: () => {
				if (signal.aborted) return;
				const message = "feishu long connection failed";
				this.status = {
					...this.status,
					state: "error",
					lastError: message
				};
				this.onEvent?.("error", message);
			}
		});
		this.sdkClient = client;
		await client.start({ eventDispatcher: new EventDispatcher({ logger }).register({ "im.message.receive_v1": async (event) => {
			if (!signal.aborted) this.dispatchEvent(cfg.appId, event);
		} }) });
	}
	async fetchTenantAccessToken(cfg = this.getConfig()) {
		if (!cfg.appId || !cfg.appSecret) throw new Error("feishu appId and appSecret are required");
		const signal = this.stream.signal;
		const now = Date.now();
		if (this.tokenCache && now < this.tokenCache.expiresAt) return this.tokenCache.token;
		const baseUrl = resolveFeishuBaseUrl(cfg.domain);
		const response = await this.fetchImpl(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
			method: "POST",
			signal,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				app_id: cfg.appId,
				app_secret: cfg.appSecret
			})
		});
		if (!response.ok) throw new Error(`feishu token HTTP ${response.status}`);
		const json = await response.json();
		if (json.code !== void 0 && json.code !== 0 || !json.tenant_access_token) throw new Error(`feishu token error: ${json.msg ?? json.code ?? "missing token"}`);
		signal.throwIfAborted();
		const ttlMs = Math.max(60, (json.expire ?? 7200) - 300) * 1e3;
		this.tokenCache = {
			token: json.tenant_access_token,
			expiresAt: now + ttlMs
		};
		return json.tenant_access_token;
	}
	async send(conversationId, reply) {
		const cfg = this.getConfig();
		const token = await this.fetchTenantAccessToken(cfg);
		const baseUrl = resolveFeishuBaseUrl(cfg.domain);
		const body = reply.title || reply.text.includes("\n") ? {
			receive_id: conversationId,
			msg_type: "interactive",
			content: JSON.stringify({
				header: { title: {
					tag: "plain_text",
					content: reply.title ?? "DeepSeek Harness"
				} },
				elements: [{
					tag: "markdown",
					content: reply.text
				}]
			})
		} : {
			receive_id: conversationId,
			msg_type: "text",
			content: JSON.stringify({ text: reply.text })
		};
		const response = await this.fetchImpl(`${baseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json; charset=utf-8"
			},
			body: JSON.stringify(body)
		});
		if (!response.ok) throw new Error(`feishu send HTTP ${response.status}`);
		const data = await response.json();
		if (data.code !== void 0 && data.code !== 0) throw new Error(`feishu send error: ${data.msg ?? data.code}`);
	}
	async testConnection() {
		const cfg = this.getConfig();
		if (!cfg.appId || !cfg.appSecret) return {
			ok: false,
			detail: "App ID 或 App Secret 为空"
		};
		try {
			this.tokenCache = null;
			await this.fetchTenantAccessToken(cfg);
			return {
				ok: true,
				detail: `已成功获取 Feishu (${cfg.domain}) tenant_access_token`
			};
		} catch (error) {
			return {
				ok: false,
				detail: error instanceof Error ? error.message : String(error)
			};
		}
	}
	async requestWsEndpoint(cfg, signal) {
		const baseUrl = resolveFeishuBaseUrl(cfg.domain);
		const response = await this.fetchImpl(`${baseUrl}/callback/ws/endpoint`, {
			method: "POST",
			signal,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				AppID: cfg.appId,
				AppSecret: cfg.appSecret
			})
		});
		if (!response.ok) throw new Error(`feishu ws endpoint HTTP ${response.status}`);
		const json = await response.json();
		const url = json.data?.URL ?? json.data?.url;
		if (json.code !== void 0 && json.code !== 0 || !url) throw new Error(`feishu ws endpoint error: ${json.msg ?? json.code ?? "missing URL"}`);
		return url;
	}
	openWebSocket(ws, signal) {
		this.stream.attach(signal, ws, {
			open: () => this.markConnected(),
			message: (data) => {
				this.handleWsFrame(ws, data);
			},
			error: () => {
				this.status = {
					...this.status,
					state: "error",
					lastError: "feishu websocket error"
				};
			},
			close: () => {
				this.status = {
					...this.status,
					state: "connecting",
					detail: "reconnecting"
				};
				this.stream.retry(signal, () => this.start());
			},
			ping: () => {
				try {
					ws.send(JSON.stringify({
						type: "ping",
						ts: Date.now()
					}));
				} catch {}
			}
		});
	}
	handleWsFrame(ws, rawData) {
		const text = decodeFrameText(rawData);
		if (!text) return;
		let frame;
		try {
			frame = JSON.parse(text);
			if (!frame || typeof frame !== "object") return;
		} catch {
			return;
		}
		let code = 200;
		const header = frame.header;
		if ((header?.event_type ?? frame.event_type) === "im.message.receive_v1") {
			const event = frame.event ?? frame.data ?? frame;
			try {
				this.dispatchEvent(this.getConfig().appId, event, header?.event_id);
			} catch {
				code = 500;
				this.onEvent?.("warn", "feishu callback queue unavailable");
			}
		}
		const frameId = frame.message_id ?? frame.seq ?? frame.headers?.message_id;
		if (frameId !== void 0 && frame.type !== "pong") try {
			ws.send(JSON.stringify({
				code,
				message_id: frameId,
				data: "{}"
			}));
		} catch {}
	}
	dispatchEvent(appId, event, eventId = event.event_id) {
		const msg = event.message;
		const senderIds = event.sender?.sender_id;
		if (!msg) return;
		const messageId = String(msg.message_id ?? eventId ?? "");
		const chatId = String(msg.chat_id ?? "");
		const senderId = String(senderIds?.open_id ?? senderIds?.user_id ?? senderIds?.union_id ?? "");
		const textContent = extractFeishuTextContent(typeof msg.content === "string" ? msg.content : void 0);
		if (!messageId || !chatId || !senderId || !textContent) return;
		const key = JSON.stringify([appId, messageId]);
		if (this.dedupIds.has(key)) return;
		const chatType = msg.chat_type === "group" ? "group" : "direct";
		const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
		const receivedAt = Date.now();
		const completion = this.onMessage({
			channel: "feishu",
			messageId,
			conversationId: chatId,
			chatType,
			senderId,
			text: textContent,
			mentioned: mentions.length > 0,
			replyContext: {
				chatId,
				messageId
			},
			receivedAt
		});
		this.recordSeen(key);
		this.status.lastEventAt = receivedAt;
		this.status.messageCount += 1;
		Promise.resolve(completion).catch(() => {
			this.onEvent?.("error", "feishu callback processing failed");
		});
	}
	recordSeen(messageId) {
		this.dedupIds.add(messageId);
		if (this.dedupIds.size > 512) {
			const oldest = this.dedupIds.values().next().value;
			if (oldest !== void 0) this.dedupIds.delete(oldest);
		}
	}
};
function decodeFrameText(raw) {
	if (typeof raw === "string") return raw;
	if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
		const view = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw;
		const decoded = new TextDecoder("utf-8").decode(view);
		const jsonStart = decoded.indexOf("{");
		if (jsonStart >= 0) return decoded.slice(jsonStart);
	}
	return null;
}
//#endregion
//#region src/host/channels/webhook.ts
function signWebhookPayload(secret, timestamp, rawBody) {
	return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex")}`;
}
function verifyWebhookSignature(options) {
	const { secret, timestamp, signature, rawBody } = options;
	if (!secret) return {
		ok: false,
		reason: "signing secret not configured"
	};
	if (!timestamp || !signature) return {
		ok: false,
		reason: "missing timestamp or signature header"
	};
	const tsNum = Number(timestamp);
	if (!Number.isFinite(tsNum)) return {
		ok: false,
		reason: "invalid timestamp"
	};
	const nowSec = (options.nowMs ?? Date.now()) / 1e3;
	const tsSec = tsNum > 0xe8d4a51000 ? tsNum / 1e3 : tsNum;
	const windowSec = Math.max(30, options.replayWindowSec ?? 300);
	if (Math.abs(nowSec - tsSec) > windowSec) return {
		ok: false,
		reason: "timestamp outside replay window"
	};
	const expected = signWebhookPayload(secret, timestamp, rawBody);
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
	if (a.length !== b.length || !timingSafeEqual(a, b)) return {
		ok: false,
		reason: "signature mismatch"
	};
	return { ok: true };
}
function headerValue(headers, name) {
	const target = name.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() !== target) continue;
		return Array.isArray(v) ? v[0] : v;
	}
}
function isPrivateOrLoopbackHost(hostname) {
	const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
	if (host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0" || host === "::" || host === "::1") return true;
	const mapped = host.startsWith("::ffff:") ? host.slice(7) : host;
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(mapped);
	if (ipv4) {
		const a = Number(ipv4[1]);
		const b = Number(ipv4[2]);
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		return false;
	}
	if (/^fc|^fd|^fe80:/u.test(host)) return true;
	return false;
}
function resolveReplyTarget(rawReplyUrl, configuredOutboundUrl) {
	let configuredOrigin;
	if (configuredOutboundUrl) try {
		configuredOrigin = new URL(configuredOutboundUrl).origin;
	} catch {}
	if (!rawReplyUrl) return configuredOutboundUrl ? {
		url: configuredOutboundUrl,
		sameOriginAsConfigured: true
	} : void 0;
	let parsed;
	try {
		parsed = new URL(rawReplyUrl);
	} catch {
		return;
	}
	if (configuredOrigin !== void 0 && parsed.origin === configuredOrigin) return {
		url: parsed.toString(),
		sameOriginAsConfigured: true
	};
	if (parsed.protocol !== "https:" || parsed.username || parsed.password) return void 0;
	if (isPrivateOrLoopbackHost(parsed.hostname)) return void 0;
	return {
		url: parsed.toString(),
		sameOriginAsConfigured: false
	};
}
var GenericWebhookAdapter = class {
	id = "webhook";
	getConfig;
	onMessage;
	onEvent;
	fetchImpl;
	nowMs;
	dedupIds = /* @__PURE__ */ new Set();
	status = {
		id: "webhook",
		enabled: false,
		state: "disabled",
		messageCount: 0
	};
	constructor(options) {
		this.getConfig = options.getConfig;
		this.onMessage = options.onMessage;
		this.onEvent = options.onEvent;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.nowMs = options.nowMs ?? (() => Date.now());
	}
	getStatus() {
		return { ...this.status };
	}
	async start() {
		const cfg = this.getConfig();
		if (!cfg.enabled) {
			this.status = {
				id: "webhook",
				enabled: false,
				state: "disabled",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (!cfg.signingSecret) {
			this.status = {
				id: "webhook",
				enabled: true,
				state: "error",
				lastError: "missing signingSecret",
				messageCount: this.status.messageCount
			};
			return;
		}
		this.status = {
			id: "webhook",
			enabled: true,
			state: "webhook-ready",
			detail: "hmac-sha256 webhook ready",
			messageCount: this.status.messageCount
		};
	}
	async stop() {
		const cfg = this.getConfig();
		this.status = {
			id: "webhook",
			enabled: cfg.enabled,
			state: cfg.enabled ? "idle" : "disabled",
			messageCount: this.status.messageCount
		};
	}
	async send(conversationId, reply) {
		const cfg = this.getConfig();
		const rawReplyUrl = typeof reply.replyContext?.replyUrl === "string" && reply.replyContext.replyUrl ? reply.replyContext.replyUrl : void 0;
		const target = resolveReplyTarget(rawReplyUrl, cfg.outboundUrl);
		if (!target) {
			if (rawReplyUrl) throw new Error("webhook replyUrl rejected");
			return;
		}
		const timestamp = String(Math.floor(this.nowMs() / 1e3));
		const payload = JSON.stringify({
			conversationId,
			title: reply.title ?? "DeepSeek Harness",
			text: reply.text,
			timestamp
		});
		const headers = {
			...target.sameOriginAsConfigured ? cfg.outboundHeaders : {},
			"content-type": "application/json; charset=utf-8",
			"x-im-hub-timestamp": timestamp
		};
		if (cfg.signingSecret) headers["x-im-hub-signature"] = signWebhookPayload(cfg.signingSecret, timestamp, payload);
		const response = await this.fetchImpl(target.url, {
			method: "POST",
			headers,
			body: payload
		});
		if (!response.ok) throw new Error(`webhook outbound HTTP ${response.status}`);
	}
	async handleWebhook(req) {
		const cfg = this.getConfig();
		if (!cfg.enabled) return {
			status: 404,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "webhook channel disabled" })
		};
		if (req.method.toUpperCase() !== "POST") return {
			status: 405,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "method not allowed" })
		};
		const timestamp = headerValue(req.headers, "x-im-hub-timestamp");
		const signature = headerValue(req.headers, "x-im-hub-signature") ?? headerValue(req.headers, "x-signature-256");
		const check = verifyWebhookSignature({
			secret: cfg.signingSecret,
			timestamp,
			signature,
			rawBody: req.rawBody,
			nowMs: this.nowMs(),
			replayWindowSec: cfg.replayWindowSec
		});
		if (!check.ok) return {
			status: 401,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: check.reason ?? "unauthorized" })
		};
		let body;
		try {
			body = JSON.parse(req.rawBody);
		} catch {
			return {
				status: 400,
				headers: { "content-type": "application/json; charset=utf-8" },
				body: JSON.stringify({ error: "invalid JSON body" })
			};
		}
		const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
		const senderId = typeof body.senderId === "string" ? body.senderId.trim() : "";
		const text = typeof body.text === "string" ? body.text.trim() : "";
		if (!conversationId || !senderId || !text) return {
			status: 400,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "conversationId, senderId, and text are required" })
		};
		const messageId = typeof body.messageId === "string" && body.messageId.trim() ? body.messageId.trim() : randomUUID();
		if (this.recordSeen(messageId)) return {
			status: 202,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				accepted: true,
				duplicate: true,
				messageId
			})
		};
		const chatType = body.chatType === "group" ? "group" : "direct";
		const rawReplyUrl = typeof body.replyUrl === "string" ? body.replyUrl.trim() : void 0;
		const validatedReply = rawReplyUrl ? resolveReplyTarget(rawReplyUrl, cfg.outboundUrl) : void 0;
		if (rawReplyUrl && !validatedReply) return {
			status: 400,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "invalid replyUrl" })
		};
		this.status.lastEventAt = this.nowMs();
		this.status.messageCount += 1;
		try {
			const result = this.onMessage({
				channel: "webhook",
				messageId,
				conversationId,
				chatType,
				senderId,
				senderName: typeof body.senderName === "string" ? body.senderName : void 0,
				text,
				mentioned: typeof body.mentioned === "boolean" ? body.mentioned : chatType === "direct",
				replyContext: validatedReply ? { replyUrl: validatedReply.url } : void 0,
				receivedAt: this.nowMs()
			});
			Promise.resolve(result).catch((error) => {
				this.onEvent?.("error", `webhook message handler failed: ${error instanceof Error ? error.message : String(error)}`);
			});
		} catch (error) {
			this.onEvent?.("error", `webhook message admission failed: ${error instanceof Error ? error.message : String(error)}`);
			return {
				status: 503,
				headers: { "content-type": "application/json; charset=utf-8" },
				body: JSON.stringify({ error: "message queue unavailable" })
			};
		}
		return {
			status: 202,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				accepted: true,
				messageId
			})
		};
	}
	async testConnection() {
		const cfg = this.getConfig();
		if (!cfg.signingSecret) return {
			ok: false,
			detail: "入站签名密钥 (signingSecret) 为空"
		};
		if (!cfg.outboundUrl) return {
			ok: true,
			detail: "HMAC-SHA256 签名密钥已就绪（仅入站回调模式）"
		};
		try {
			const timestamp = String(Math.floor(this.nowMs() / 1e3));
			const payload = JSON.stringify({
				type: "ping",
				source: "dsh-im-hub",
				timestamp
			});
			const response = await this.fetchImpl(cfg.outboundUrl, {
				method: "POST",
				headers: {
					...cfg.outboundHeaders,
					"content-type": "application/json; charset=utf-8",
					"x-im-hub-timestamp": timestamp,
					"x-im-hub-signature": signWebhookPayload(cfg.signingSecret, timestamp, payload)
				},
				body: payload
			});
			if (!response.ok) return {
				ok: false,
				detail: `出站回调返回 HTTP ${response.status}`
			};
			return {
				ok: true,
				detail: `出站回调探测成功 (HTTP ${response.status})`
			};
		} catch (error) {
			this.onEvent?.("warn", `webhook ping failed: ${error instanceof Error ? error.message : String(error)}`);
			return {
				ok: false,
				detail: error instanceof Error ? error.message : String(error)
			};
		}
	}
	recordSeen(messageId) {
		if (this.dedupIds.has(messageId)) return true;
		this.dedupIds.add(messageId);
		if (this.dedupIds.size > 512) {
			const oldest = this.dedupIds.values().next().value;
			if (oldest !== void 0) this.dedupIds.delete(oldest);
		}
		return false;
	}
};
//#endregion
//#region src/host/channels/wecom.ts
const MAX_PENDING_CALLBACKS = 128;
const CALLBACK_ACK = {
	status: 200,
	headers: { "content-type": "text/plain; charset=utf-8" },
	body: "success"
};
function computeWeComSignature(token, timestamp, nonce, encrypt = "") {
	const parts = encrypt ? [
		token,
		timestamp,
		nonce,
		encrypt
	] : [
		token,
		timestamp,
		nonce
	];
	parts.sort();
	return createHash("sha1").update(parts.join(""), "utf8").digest("hex");
}
function verifyWeComSignature(expectedSig, token, timestamp, nonce, encrypt = "") {
	if (!expectedSig || !token || !timestamp || !nonce) return false;
	const actual = computeWeComSignature(token, timestamp, nonce, encrypt);
	const a = Buffer.from(actual, "utf8");
	const b = Buffer.from(expectedSig.trim(), "utf8");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}
function decodeWeComAesKey(encodingAesKey) {
	const trimmed = encodingAesKey.trim();
	const key = Buffer.from(trimmed.endsWith("=") ? trimmed : `${trimmed}=`, "base64");
	if (key.length !== 32) throw new Error("wecom encodingAesKey must decode to 32 bytes");
	return {
		key,
		iv: key.subarray(0, 16)
	};
}
function pkcs7Unpad(buf) {
	if (buf.length === 0) throw new Error("empty plaintext buffer");
	const pad = buf[buf.length - 1];
	if (pad < 1 || pad > 32 || pad > buf.length || !buf.subarray(-pad).every((byte) => byte === pad)) throw new Error("invalid PKCS#7 padding");
	return buf.subarray(0, buf.length - pad);
}
function pkcs7Pad(buf, blockSize = 32) {
	const remainder = buf.length % blockSize;
	const pad = remainder === 0 ? blockSize : blockSize - remainder;
	return Buffer.concat([buf, Buffer.alloc(pad, pad)]);
}
function decryptWeComPayload(encodingAesKey, cipherBase64) {
	const { key, iv } = decodeWeComAesKey(encodingAesKey);
	const decipher = createDecipheriv("aes-256-cbc", key, iv);
	decipher.setAutoPadding(false);
	const unpadded = pkcs7Unpad(Buffer.concat([decipher.update(Buffer.from(cipherBase64, "base64")), decipher.final()]));
	if (unpadded.length < 20) throw new Error("wecom decrypted payload too short");
	const msgEnd = 20 + unpadded.readUInt32BE(16);
	if (msgEnd > unpadded.length) throw new Error("wecom message length out of bounds");
	return {
		message: unpadded.subarray(20, msgEnd).toString("utf8"),
		receiveId: unpadded.subarray(msgEnd).toString("utf8")
	};
}
function encryptWeComPayload(encodingAesKey, plainText, corpId) {
	const { key, iv } = decodeWeComAesKey(encodingAesKey);
	const randomPrefix = randomBytes(16);
	const msgBuf = Buffer.from(plainText, "utf8");
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(msgBuf.length, 0);
	const corpBuf = Buffer.from(corpId, "utf8");
	const padded = pkcs7Pad(Buffer.concat([
		randomPrefix,
		lenBuf,
		msgBuf,
		corpBuf
	]), 32);
	const cipher = createCipheriv("aes-256-cbc", key, iv);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(padded), cipher.final()]).toString("base64");
}
function extractXmlTag(xml, tag) {
	const cdataRe = new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`, "i");
	const cdataMatch = xml.match(cdataRe);
	if (cdataMatch) return cdataMatch[1];
	const plainRe = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i");
	const plainMatch = xml.match(plainRe);
	return plainMatch ? plainMatch[1].trim() : void 0;
}
var WeComAdapter = class {
	id = "wecom";
	getConfig;
	onMessage;
	onEvent;
	fetchImpl;
	nowMs;
	tokenCache = null;
	dedupIds = /* @__PURE__ */ new Set();
	pendingIds = /* @__PURE__ */ new Set();
	status = {
		id: "wecom",
		enabled: false,
		state: "disabled",
		messageCount: 0
	};
	constructor(options) {
		this.getConfig = options.getConfig;
		this.onMessage = options.onMessage;
		this.onEvent = options.onEvent;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
		this.nowMs = options.nowMs ?? (() => Date.now());
	}
	getStatus() {
		return { ...this.status };
	}
	async start() {
		const cfg = this.getConfig();
		if (!cfg.enabled) {
			this.status = {
				id: "wecom",
				enabled: false,
				state: "disabled",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (cfg.mode === "webhook") {
			if (!cfg.webhookUrl) {
				this.status = {
					id: "wecom",
					enabled: true,
					state: "error",
					lastError: "missing webhookUrl",
					messageCount: this.status.messageCount
				};
				return;
			}
			this.status = {
				id: "wecom",
				enabled: true,
				state: "webhook-ready",
				detail: "group robot webhook ready",
				messageCount: this.status.messageCount
			};
			return;
		}
		if (!cfg.corpId || !cfg.corpSecret) {
			this.status = {
				id: "wecom",
				enabled: true,
				state: "error",
				lastError: "missing corpId or corpSecret",
				messageCount: this.status.messageCount
			};
			return;
		}
		this.status = {
			id: "wecom",
			enabled: true,
			state: "webhook-ready",
			detail: "wecom app callback ready",
			messageCount: this.status.messageCount
		};
	}
	async stop() {
		this.tokenCache = null;
		const cfg = this.getConfig();
		this.status = {
			id: "wecom",
			enabled: cfg.enabled,
			state: cfg.enabled ? "idle" : "disabled",
			messageCount: this.status.messageCount
		};
	}
	async fetchAccessToken(cfg = this.getConfig()) {
		if (!cfg.corpId || !cfg.corpSecret) throw new Error("wecom corpId and corpSecret are required");
		const now = Date.now();
		if (this.tokenCache?.corpId === cfg.corpId && this.tokenCache.corpSecret === cfg.corpSecret && now < this.tokenCache.expiresAt) return this.tokenCache.token;
		const url = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpId)}&corpsecret=${encodeURIComponent(cfg.corpSecret)}`;
		const response = await this.fetchImpl(url, { method: "GET" });
		if (!response.ok) throw new Error(`wecom gettoken HTTP ${response.status}`);
		const data = await response.json();
		if (data.errcode !== void 0 && data.errcode !== 0 || !data.access_token) throw new Error(`wecom gettoken error: ${data.errmsg ?? data.errcode ?? "missing token"}`);
		const ttlMs = Math.max(60, (data.expires_in ?? 7200) - 300) * 1e3;
		this.tokenCache = {
			corpId: cfg.corpId,
			corpSecret: cfg.corpSecret,
			token: data.access_token,
			expiresAt: now + ttlMs
		};
		return data.access_token;
	}
	async send(conversationId, reply) {
		const cfg = this.getConfig();
		if (cfg.mode === "webhook") {
			if (!cfg.webhookUrl) throw new Error("wecom webhookUrl is empty");
			const response = await this.fetchImpl(cfg.webhookUrl, {
				method: "POST",
				headers: { "content-type": "application/json; charset=utf-8" },
				body: JSON.stringify({
					msgtype: "markdown",
					markdown: { content: reply.text }
				})
			});
			if (!response.ok) throw new Error(`wecom webhook send HTTP ${response.status}`);
			const data = await response.json().catch(() => ({}));
			if (data.errcode !== void 0 && data.errcode !== 0) throw new Error(`wecom webhook error: ${data.errmsg ?? data.errcode}`);
			return;
		}
		const token = await this.fetchAccessToken(cfg);
		const agentId = Number(cfg.agentId || 0);
		const isGroup = conversationId.startsWith("group:") || Boolean(reply.replyContext?.chatId);
		const chatId = typeof reply.replyContext?.chatId === "string" ? reply.replyContext.chatId : conversationId.replace(/^group:/, "");
		const endpoint = isGroup ? `https://qyapi.weixin.qq.com/cgi-bin/appchat/send?access_token=${encodeURIComponent(token)}` : `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;
		const payload = isGroup ? {
			chatid: chatId,
			msgtype: "markdown",
			markdown: { content: reply.text }
		} : {
			touser: conversationId,
			agentid: agentId,
			msgtype: "markdown",
			markdown: { content: reply.text }
		};
		const response = await this.fetchImpl(endpoint, {
			method: "POST",
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify(payload)
		});
		if (!response.ok) throw new Error(`wecom app send HTTP ${response.status}`);
		const data = await response.json();
		if (data.errcode !== void 0 && data.errcode !== 0) throw new Error(`wecom app send error: ${data.errmsg ?? data.errcode}`);
	}
	async handleWebhook(req) {
		const cfg = this.getConfig();
		if (!cfg.enabled) return {
			status: 404,
			body: JSON.stringify({ error: "wecom channel disabled" })
		};
		if (cfg.mode !== "app") return {
			status: 400,
			body: JSON.stringify({ error: "callback only supported in app mode" })
		};
		if (!cfg.corpId || !cfg.token || !cfg.encodingAesKey) return {
			status: 500,
			body: JSON.stringify({ error: "wecom corpId/token/encodingAesKey not configured" })
		};
		const url = new URL(req.url, "http://localhost");
		const msgSignature = url.searchParams.get("msg_signature") ?? "";
		const timestamp = url.searchParams.get("timestamp") ?? "";
		const nonce = url.searchParams.get("nonce") ?? "";
		const method = req.method.toUpperCase();
		if (method === "GET") {
			const echostr = url.searchParams.get("echostr") ?? "";
			if (!verifyWeComSignature(msgSignature, cfg.token, timestamp, nonce, echostr)) return {
				status: 401,
				body: "invalid signature"
			};
			try {
				const decrypted = decryptWeComPayload(cfg.encodingAesKey, echostr);
				if (decrypted.receiveId !== cfg.corpId) return {
					status: 403,
					body: "corpId mismatch"
				};
				return {
					status: 200,
					headers: { "content-type": "text/plain; charset=utf-8" },
					body: decrypted.message
				};
			} catch {
				return {
					status: 400,
					body: "invalid echostr"
				};
			}
		}
		if (method !== "POST") return {
			status: 405,
			body: "method not allowed"
		};
		if (!/^\d+$/u.test(timestamp)) return {
			status: 403,
			body: "invalid timestamp"
		};
		const tsSec = Number(timestamp);
		const nowSec = Math.floor(this.nowMs() / 1e3);
		if (!Number.isSafeInteger(tsSec) || Math.abs(nowSec - tsSec) > 300) return {
			status: 403,
			body: "timestamp expired"
		};
		let encrypted = extractXmlTag(req.rawBody, "Encrypt");
		if (!encrypted && req.rawBody.trim().startsWith("{")) try {
			const parsed = JSON.parse(req.rawBody);
			if (typeof parsed?.Encrypt === "string") encrypted = parsed.Encrypt;
		} catch {}
		if (!encrypted) return {
			status: 400,
			body: "missing Encrypt field"
		};
		if (!verifyWeComSignature(msgSignature, cfg.token, timestamp, nonce, encrypted)) return {
			status: 401,
			body: "invalid signature"
		};
		let decrypted;
		try {
			decrypted = decryptWeComPayload(cfg.encodingAesKey, encrypted);
		} catch (error) {
			this.onEvent?.("error", `wecom callback decrypt failed: ${error instanceof Error ? error.message : String(error)}`);
			return {
				status: 400,
				body: "invalid encrypted payload"
			};
		}
		const { message, receiveId } = decrypted;
		if (receiveId !== cfg.corpId) return {
			status: 403,
			body: "corpId mismatch"
		};
		if (!/^\s*(?:<\?xml[^>]*\?>\s*)?<xml>[\s\S]*<\/xml>\s*$/i.test(message)) return {
			status: 400,
			body: "invalid callback message"
		};
		const agentId = extractXmlTag(message, "AgentID")?.trim();
		if (cfg.agentId && agentId && agentId !== cfg.agentId) return {
			status: 403,
			body: "agentId mismatch"
		};
		const messageType = extractXmlTag(message, "MsgType")?.trim();
		if (messageType && messageType !== "text") return CALLBACK_ACK;
		const fromUser = extractXmlTag(message, "FromUserName")?.trim();
		const chatId = extractXmlTag(message, "ChatId")?.trim();
		const content = extractXmlTag(message, "Content")?.trim();
		const msgId = extractXmlTag(message, "MsgId")?.trim() || createHash("sha256").update(message).digest("hex");
		if (!fromUser || !content || fromUser.length > 256 || (chatId?.length ?? 0) > 256 || msgId.length > 256) return {
			status: 400,
			body: "invalid callback message"
		};
		const dedupKey = JSON.stringify([
			receiveId,
			cfg.agentId,
			msgId
		]);
		if (this.pendingIds.has(dedupKey) || this.dedupIds.has(dedupKey)) return CALLBACK_ACK;
		if (this.pendingIds.size >= MAX_PENDING_CALLBACKS) return {
			status: 503,
			body: "callback queue full"
		};
		const receivedAt = Date.now();
		this.pendingIds.add(dedupKey);
		try {
			const completion = this.onMessage({
				channel: "wecom",
				messageId: msgId,
				conversationId: chatId ? `group:${chatId}` : fromUser,
				chatType: chatId ? "group" : "direct",
				senderId: fromUser,
				text: content,
				mentioned: true,
				replyContext: chatId ? { chatId } : void 0,
				receivedAt
			});
			this.recordSeen(dedupKey);
			this.status.lastEventAt = receivedAt;
			this.status.messageCount += 1;
			Promise.resolve(completion).catch(() => {
				this.onEvent?.("error", "wecom callback processing failed");
			}).finally(() => {
				this.pendingIds.delete(dedupKey);
			});
			return CALLBACK_ACK;
		} catch {
			this.pendingIds.delete(dedupKey);
			return {
				status: 503,
				body: "callback queue unavailable"
			};
		}
	}
	async testConnection() {
		const cfg = this.getConfig();
		if (cfg.mode === "webhook") {
			if (!cfg.webhookUrl) return {
				ok: false,
				detail: "群机器人 Webhook URL 为空"
			};
			try {
				const parsed = new URL(cfg.webhookUrl);
				if (!["https:", "http:"].includes(parsed.protocol)) return {
					ok: false,
					detail: "Webhook URL 协议必须为 http/https"
				};
				return {
					ok: true,
					detail: `企微群机器人 Webhook URL 格式校验通过 (${parsed.host})`
				};
			} catch {
				return {
					ok: false,
					detail: "Webhook URL 格式无效"
				};
			}
		}
		if (!cfg.corpId || !cfg.corpSecret) return {
			ok: false,
			detail: "CorpID 或 CorpSecret 为空"
		};
		try {
			this.tokenCache = null;
			await this.fetchAccessToken(cfg);
			return {
				ok: true,
				detail: "已成功通过企业微信自建应用鉴权"
			};
		} catch (error) {
			return {
				ok: false,
				detail: error instanceof Error ? error.message : String(error)
			};
		}
	}
	recordSeen(messageId) {
		this.dedupIds.add(messageId);
		if (this.dedupIds.size > 512) {
			const oldest = this.dedupIds.values().next().value;
			if (oldest !== void 0) this.dedupIds.delete(oldest);
		}
	}
};
//#endregion
//#region src/host/core/access-policy.ts
function matchesAllowlist(candidate, list) {
	if (!candidate) return false;
	for (const item of list) if (item === "*" || item === candidate) return true;
	return false;
}
function evaluateAccess(message, policy) {
	if (message.chatType === "group" && policy.groupMentionOnly && !message.mentioned) return {
		allowed: false,
		reason: "mention-required"
	};
	if (policy.mode === "open") return { allowed: true };
	if (message.chatType === "direct") return matchesAllowlist(message.senderId, policy.allowUsers) ? { allowed: true } : {
		allowed: false,
		reason: "sender-not-allowed"
	};
	if (!matchesAllowlist(message.conversationId, policy.allowGroups)) return {
		allowed: false,
		reason: "group-not-allowed"
	};
	if (policy.allowUsers.length > 0 && !matchesAllowlist(message.senderId, policy.allowUsers)) return {
		allowed: false,
		reason: "sender-not-allowed"
	};
	return { allowed: true };
}
function isApprovalAuthorized(senderId, policy) {
	if (!senderId) return false;
	if (policy.mode === "open") return true;
	return matchesAllowlist(senderId, policy.allowUsers);
}
//#endregion
//#region src/host/core/approval-review.ts
const shellTools = /* @__PURE__ */ new Set([
	"bash",
	"shell",
	"run_command"
]);
const commands = /^(?:pwd|ls|git status(?: --short)?|git diff --stat|(?:npm|pnpm|yarn|bun) (?:test|run (?:test|build|lint|typecheck)))$/u;
const noArgumentTools = /* @__PURE__ */ new Set([
	"pwd",
	"list_skills",
	"list_tools"
]);
function publicArguments(toolName, raw) {
	if (typeof raw !== "string" || raw.length > 400) return;
	if (noArgumentTools.has(toolName) && /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/u.test(raw)) return "{}";
	const command = /^[ \t\r\n]*\{[ \t\r\n]*"command"[ \t\r\n]*:[ \t\r\n]*"([^"\\]*)"[ \t\r\n]*\}[ \t\r\n]*$/u.exec(raw)?.[1];
	if (shellTools.has(toolName) && command && commands.test(command)) return JSON.stringify({ command });
}
function inspectApproval(request) {
	if (!request.callId || !request.toolName) return {};
	const session = request.agent.session;
	if (!session || (session.seq ?? 0) > 1e4) return {};
	let events;
	try {
		events = session.snapshotEvents?.();
	} catch {
		return {};
	}
	if (!events || events.length > 1e4) return {};
	const asks = /* @__PURE__ */ new Set();
	let calls = 0;
	let args;
	for (const event of events) {
		const data = event.data;
		if (!data) continue;
		if (event.type === "approval/decided" && typeof data.id === "string") asks.delete(data.id);
		else if (data.callId === request.callId) {
			if (event.type === "tool/call") {
				calls++;
				if (data.name === request.toolName) args = data.arguments;
			} else if (event.type === "approval/asked" && data.toolName === request.toolName && typeof data.id === "string") asks.add(data.id);
		}
	}
	if (asks.size !== 1) return {};
	const [auditId] = asks;
	return {
		auditId,
		preview: calls === 1 && !request.reason && !request.displayReason ? publicArguments(request.toolName, args) : void 0
	};
}
//#endregion
//#region src/host/core/approval-bridge.ts
const fullReview = "请在原会话查看完整审批。Open the original session to review this request.";
const checkApprovalOutcome = "请在原会话查看最终结果。Check the original session for the final decision.";
function summarizeToolRequest(request) {
	return inspectApproval(request).preview;
}
var ApprovalBridge = class {
	pending = /* @__PURE__ */ new Map();
	dualApproval = true;
	getArbiter;
	lookupBinding;
	onLog;
	constructor(options) {
		this.lookupBinding = options.lookupBinding;
		this.dualApproval = options.dualApproval ?? true;
		this.onLog = options.onLog;
	}
	setDualApproval(enabled) {
		this.dualApproval = enabled;
	}
	pendingCount() {
		return this.pending.size;
	}
	pendingForConversation(conversationKey) {
		const items = [];
		for (const entry of this.pending.values()) {
			if (entry.conversationKey !== conversationKey) continue;
			items.push({
				id: entry.id,
				toolName: entry.toolName,
				commandPreview: entry.commandPreview,
				createdAt: entry.createdAt
			});
		}
		return items.sort((a, b) => b.createdAt - a.createdAt);
	}
	install(ctx) {
		this.getArbiter = () => getHostService(ctx, "agentWorkbench")?.approvals;
		const dispose = ctx.on("approval/request", (request, next) => this.handleRequest(request, next), {
			global: true,
			prepend: true
		});
		const stopJournal = ctx.on("session/event", (session, event) => {
			if (event.type !== "approval/decided" || !event.data?.id || !event.data.outcome) return;
			for (const entry of this.pending.values()) if (entry.request.agent.session === session && event.data.id === entry.auditId) this.finishEntry(entry.id, event.data.outcome);
		});
		return () => {
			stopJournal();
			dispose();
			this.disposeAll();
			this.getArbiter = void 0;
		};
	}
	async handleRequest(request, next) {
		const binding = this.lookupBinding(request.agent.id);
		if (!binding) return next();
		if (request.signal?.aborted) return "cancelled";
		const id = randomUUID();
		const { auditId, preview } = inspectApproval(request);
		const arbiter = this.getArbiter?.();
		const commandPreview = binding.reviewerId && arbiter?.canReview?.(request) !== false ? preview : void 0;
		let settle;
		const imDecision = new Promise((resolve) => {
			settle = resolve;
		});
		let delegate;
		const nativeDecision = new Promise((resolve, reject) => {
			delegate = () => {
				delegate = void 0;
				try {
					resolve(next());
				} catch (error) {
					reject(error);
				}
			};
		});
		const entry = {
			id,
			conversationKey: binding.conversationKey,
			toolName: commandPreview ? request.toolName : "Tool",
			commandPreview,
			reviewerId: binding.reviewerId,
			auditId,
			request,
			delivered: false,
			arbiter,
			openNative: () => delegate?.(),
			createdAt: Date.now(),
			resolve: settle,
			signal: request.signal
		};
		if (request.signal) {
			const onAbort = () => this.finishEntry(id, "cancelled");
			entry.onAbort = onAbort;
			request.signal.addEventListener("abort", onAbort, { once: true });
		}
		this.pending.set(id, entry);
		entry.unobserve = entry.arbiter?.observe(request, (outcome) => this.finishEntry(id, outcome));
		if (!this.pending.has(id)) {
			entry.unobserve?.();
			return imDecision;
		}
		const lines = [
			`工具审批请求 [${id}]`,
			...commandPreview ? [
				`工具 / Tool: ${request.toolName}`,
				`参数 / Arguments: \`${commandPreview}\``,
				`/approve ${id} （允许 / Allow）`
			] : [fullReview],
			`/reject ${id} （拒绝 / Reject）`
		];
		const native = this.dualApproval || !commandPreview;
		if (native) entry.openNative();
		const delivery = (async () => {
			await binding.sendPrompt(lines.join("\n"));
		})().then(() => {
			entry.delivered = true;
			return imDecision;
		}, () => {
			this.onLog?.("warn", `failed to deliver IM approval [${id}]`);
			return native ? imDecision : "unavailable";
		});
		try {
			return await Promise.race([
				imDecision,
				delivery,
				nativeDecision
			]);
		} finally {
			this.cleanupEntry(id);
		}
	}
	resolveFromIm(conversationKey, approvalId, decision, senderId, policy) {
		if (!isApprovalAuthorized(senderId, policy)) {
			this.onLog?.("warn", `unauthorized approval attempt from ${senderId} on ${conversationKey}`);
			return {
				ok: false,
				message: "当前发送者不在白名单中，无权执行审批操作。"
			};
		}
		const candidates = this.pendingForConversation(conversationKey);
		if (candidates.length === 0) return {
			ok: false,
			message: "当前会话没有等待确认的审批请求。"
		};
		const normalizedId = approvalId?.trim().toLowerCase();
		if (decision === "allowed-once" && !normalizedId && candidates.length !== 1) return {
			ok: false,
			message: fullReview
		};
		const target = normalizedId ? candidates.find((item) => item.id === normalizedId) : candidates[0];
		if (!target) return {
			ok: false,
			message: "没有找到这个待审批请求。No matching pending request."
		};
		const entry = this.pending.get(target.id);
		if (entry && decision === "allowed-once" && !this.canApprove(entry)) {
			entry.openNative();
			return {
				ok: false,
				message: fullReview
			};
		}
		if (decision === "allowed-once" && (!entry || policy.mode !== "allowlist" || policy.allowUsers.includes("*") || !policy.allowUsers.includes(senderId) || senderId !== entry.reviewerId)) return {
			ok: false,
			message: fullReview
		};
		const status = entry && this.decide(entry, decision);
		if (status === "unconfirmed") return {
			ok: false,
			message: checkApprovalOutcome
		};
		if (!entry || status !== "submitted") return {
			ok: false,
			message: `审批 [${target.id}] 已被桌面端或其他方式处理。`
		};
		const confirmation = this.confirmation(entry, decision);
		return {
			ok: true,
			id: target.id,
			toolName: target.toolName,
			confirmation,
			message: !confirmation ? `已提交 [${target.id}]，请在原会话查看最终结果。Decision submitted to the Host.` : decision === "allowed-once" ? `已允许 [${target.id}] (\`${target.toolName}\`)` : `已拒绝 [${target.id}] (\`${target.toolName}\`)`
		};
	}
	resolveById(approvalId, decision) {
		const entry = this.reviewedEntry(approvalId, decision);
		return !!entry && this.decide(entry, decision) === "submitted";
	}
	reviewedEntry(approvalId, decision) {
		const entry = this.pending.get(approvalId.trim().toLowerCase());
		if (entry && decision === "allowed-once" && !this.canApprove(entry)) {
			entry.openNative();
			return;
		}
		return entry;
	}
	async resolveByIdConfirmed(id, decision) {
		return await this.submitById(id, decision) === "confirmed";
	}
	async submitById(id, decision) {
		const entry = this.reviewedEntry(id, decision);
		if (!entry) return "unavailable";
		const claim = this.decide(entry, decision);
		if (claim !== "submitted") return claim;
		return await this.confirmation(entry, decision) ? "confirmed" : "submitted";
	}
	confirmation(entry, decision) {
		if (!entry.arbiter?.confirm) return void 0;
		try {
			return entry.arbiter.confirm(entry.request, decision).then((matches) => matches === true, () => false);
		} catch {
			return Promise.resolve(false);
		}
	}
	cancelConversation(conversationKey) {
		for (const entry of [...this.pending.values()]) if (entry.conversationKey === conversationKey) this.finishEntry(entry.id, "cancelled");
	}
	disposeAll() {
		for (const entry of [...this.pending.values()]) this.finishEntry(entry.id, "unavailable");
	}
	canApprove(entry) {
		if (!entry.delivered || !entry.commandPreview || !entry.reviewerId || entry.request.signal?.aborted) return false;
		if (entry.arbiter?.canReview?.(entry.request) === false) return false;
		const binding = this.lookupBinding(entry.request.agent.id);
		if (binding?.conversationKey !== entry.conversationKey || binding.reviewerId !== entry.reviewerId) return false;
		const current = inspectApproval(entry.request);
		return current.auditId === entry.auditId && current.preview === entry.commandPreview;
	}
	decide(entry, decision) {
		if (entry.submission === "unconfirmed") return "unconfirmed";
		if (entry.submission === "submitted") return "unavailable";
		entry.submission = "unconfirmed";
		try {
			if (entry.arbiter ? entry.arbiter.claim(entry.request, decision) : this.finishEntry(entry.id, decision)) {
				entry.submission = "submitted";
				return "submitted";
			}
			delete entry.submission;
			return "unavailable";
		} catch {
			return "unconfirmed";
		}
	}
	finishEntry(id, outcome) {
		const entry = this.pending.get(id);
		if (!entry) return false;
		this.cleanupEntry(id);
		entry.resolve(outcome);
		return true;
	}
	cleanupEntry(id) {
		const entry = this.pending.get(id);
		if (!entry) return;
		this.pending.delete(id);
		entry.unobserve?.();
		if (entry.onAbort && entry.signal) entry.signal.removeEventListener("abort", entry.onAbort);
	}
};
//#endregion
//#region src/host/core/approval-destination.ts
function approvalDestination(settings, channel, conversationId, binding) {
	const config = settings.channels[channel];
	if (!settings.enabled || !config.enabled) return { notify: false };
	const context = binding.lastReplyContext;
	if (channel === "webhook") {
		const endpoint = settings.channels.webhook.outboundUrl;
		if (!endpoint.startsWith("https://") || context?.replyUrl && context.replyUrl !== endpoint) return { notify: false };
		if (!settings.channels.webhook.signingSecret) return { notify: true };
	}
	if (channel === "dingtalk" && context?.sessionWebhook && !/^https:\/\/(?:oapi|api)\.dingtalk\.com\//u.test(String(context.sessionWebhook))) return { notify: false };
	if (channel === "wecom" && settings.channels.wecom.mode !== "app") return { notify: true };
	const { audience } = binding;
	const policy = config.access;
	return {
		notify: true,
		reviewerId: audience && policy.mode === "allowlist" && policy.allowUsers.includes(audience.senderId) && !policy.allowUsers.includes("*") && (audience.chatType === "direct" || policy.allowGroups.includes(conversationId) && !policy.allowGroups.includes("*")) ? audience.senderId : void 0
	};
}
//#endregion
//#region src/host/core/commands.ts
function stripLeadingMentions(text) {
	return text.replace(/^(?:<at[^>]*>.*?<\/at>\s*|@\S+\s*)+/iu, "").trim();
}
function parseControlCommand(rawText) {
	const cleaned = stripLeadingMentions(rawText);
	if (!cleaned.startsWith("/")) return null;
	const [rawHead, ...rest] = cleaned.split(/\s+/);
	const head = (rawHead ?? "").toLowerCase();
	const arg = rest.join(" ").trim() || void 0;
	switch (head) {
		case "/new":
		case "/reset": return { kind: "new" };
		case "/stop":
		case "/cancel": return { kind: "stop" };
		case "/status": return { kind: "status" };
		case "/help": return { kind: "help" };
		case "/approve":
		case "/allow": return {
			kind: "approve",
			approvalId: arg
		};
		case "/reject":
		case "/deny": return {
			kind: "reject",
			approvalId: arg
		};
		case "/workspace":
		case "/ws": return {
			kind: "workspace",
			path: arg
		};
		default: return null;
	}
}
function splitMessageChunks(text, maxChars = 3500) {
	const limit = Math.max(500, Math.min(16e3, Math.round(maxChars)));
	const normalized = text.trim();
	if (!normalized) return [];
	if (normalized.length <= limit) return [normalized];
	const chunks = [];
	let remaining = normalized;
	let openFence = null;
	while (remaining.length > limit) {
		const window = remaining.slice(0, limit);
		let splitAt = window.lastIndexOf("\n\n");
		if (splitAt < Math.floor(limit * .45)) splitAt = window.lastIndexOf("\n");
		if (splitAt < Math.floor(limit * .3)) splitAt = window.lastIndexOf(" ");
		if (splitAt <= 0) splitAt = limit;
		let piece = remaining.slice(0, splitAt).trimEnd();
		if (!piece) {
			piece = remaining.slice(0, limit);
			splitAt = limit;
		}
		const fenceMatches = piece.match(/```[^\n]*/g) ?? [];
		for (const marker of fenceMatches) openFence = openFence === null ? marker : null;
		if (openFence !== null) piece = `${piece}\n\`\`\``;
		chunks.push(piece);
		remaining = remaining.slice(splitAt).trimStart();
		if (openFence !== null && remaining.length > 0) remaining = `${openFence}\n${remaining}`;
		openFence = null;
	}
	if (remaining.length > 0) chunks.push(remaining);
	return chunks;
}
function formatHelpMessage(channel) {
	return [
		`DSH IM Hub (${channel}) 命令帮助`,
		"- `/new` — 开启新对话上下文",
		"- `/stop` — 中止当前正在生成的回复",
		"- `/status` — 查看当前会话与工作区状态",
		"- `/workspace <路径>` — 切换或查看当前绑定工作区",
		"- `/approve [编号]` — 允许待审工具调用",
		"- `/reject [编号]` — 拒绝待审工具调用",
		"- `/help` — 显示本帮助"
	].join("\n");
}
//#endregion
//#region src/host/core/conversation-queue.ts
var ConversationQueue = class {
	lanes = /* @__PURE__ */ new Map();
	maxQueued;
	constructor(maxQueued = 16) {
		this.maxQueued = Math.max(1, maxQueued);
	}
	depth(key) {
		return this.lanes.get(key)?.depth ?? 0;
	}
	isBusy(key) {
		return this.lanes.get(key)?.busy ?? false;
	}
	isFull(key) {
		return this.depth(key) >= this.maxQueued;
	}
	clear(key) {
		this.lanes.delete(key);
	}
	async enqueue(key, task) {
		let lane = this.lanes.get(key);
		if (!lane) {
			lane = {
				tail: Promise.resolve(),
				depth: 0,
				busy: false
			};
			this.lanes.set(key, lane);
		}
		if (lane.depth >= this.maxQueued) throw new Error(`conversation queue full (${this.maxQueued}) for ${key}`);
		lane.depth += 1;
		const run = lane.tail.then(async () => {
			lane.busy = true;
			try {
				return await task();
			} finally {
				lane.busy = false;
				lane.depth = Math.max(0, lane.depth - 1);
				if (lane.depth === 0 && !lane.busy && this.lanes.get(key) === lane) this.lanes.delete(key);
			}
		});
		lane.tail = run.then(() => void 0, () => void 0);
		return run;
	}
};
//#endregion
//#region src/host/workspace-directory.ts
/**
* Resolve the primary directory at the moment of use. DSH 0.4 stores that
* authority on the environment. Neither a stale path nor another resource
* can authorize access when the environment has been removed or changed.
*/
function workspaceDirectory(registry, workspace) {
	if (!workspace) return void 0;
	try {
		const path = "defaultEnvironmentId" in workspace ? workspace.defaultEnvironmentId && registry?.environments?.mainDirectory(workspace.defaultEnvironmentId) : workspace.path;
		return typeof path === "string" && isAbsolute(path) ? path : void 0;
	} catch {
		return;
	}
}
//#endregion
//#region src/host/core/workspace-admission.ts
var ImWorkspaceUnavailableError = class extends Error {
	constructor() {
		super("没有可用的已登记工作区。请在桌面端检查工作区和访问权限。");
	}
};
function getWorkspaceScope(ctx) {
	const service = getHostService(ctx, "userScope");
	if (!service?.canAccess || !service.run) throw new ImWorkspaceUnavailableError();
	return service;
}
function canonicalDirectory(path) {
	if (!isAbsolute(path)) return void 0;
	try {
		const resolved = realpathSync.native(path);
		return statSync(resolved).isDirectory() ? resolved : void 0;
	} catch {
		return;
	}
}
function admitWorkspace(ctx, requested) {
	const service = getWorkspaceScope(ctx);
	const desktop = service.desktopScope?.();
	const scope = service.currentScope?.() ?? desktop;
	if (!scope || scope.source !== "desktop" || scope.principalId !== desktop?.principalId) throw new ImWorkspaceUnavailableError();
	const registry = getHostService(ctx, "workspaceRegistry");
	const requestedPath = requested ? canonicalDirectory(requested) : void 0;
	if (requested && !requestedPath) throw new ImWorkspaceUnavailableError();
	for (const workspace of registry?.list?.() ?? []) {
		const workspaceId = workspace.id;
		if (!service.canAccess(scope, {
			kind: "workspace",
			workspaceId
		}).allowed) continue;
		const root = workspaceDirectory(registry, workspace);
		if (!root) continue;
		const path = canonicalDirectory(root);
		if (path && relative(path, resolve(root)) === "" && (!requestedPath || relative(path, requestedPath) === "")) return {
			path,
			scope,
			service
		};
	}
	throw new ImWorkspaceUnavailableError();
}
//#endregion
//#region src/host/core/harness-bridge.ts
function extractTextBlocks(content) {
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const rec = block;
		if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) parts.push(rec.text);
	}
	return parts.join("\n");
}
function buildConversationKey(channel, conversationId) {
	return `${channel}:${conversationId}`;
}
var HarnessBridge = class {
	ctx;
	getDefaultWorkspacePath;
	getMaxReplyChars;
	customTurnRunner;
	onLog;
	bindings = /* @__PURE__ */ new Map();
	sessionToKey = /* @__PURE__ */ new Map();
	workspaceOverrides = /* @__PURE__ */ new Map();
	inflightOpen = /* @__PURE__ */ new Map();
	turnCollectors = /* @__PURE__ */ new Map();
	constructor(options) {
		this.ctx = options.ctx;
		this.getDefaultWorkspacePath = options.getDefaultWorkspacePath;
		this.getMaxReplyChars = options.getMaxReplyChars;
		this.customTurnRunner = options.turnRunner;
		this.onLog = options.onLog;
	}
	install(ctx) {
		const dispose = ctx.on("session/event", (session, event) => {
			const sessionId = session?.header?.id ?? session?.id;
			if (!sessionId) return;
			const collector = this.turnCollectors.get(sessionId);
			if (!collector) return;
			const data = event.data && typeof event.data === "object" ? event.data : event;
			if (event.type === "assistant/message") {
				const text = extractTextBlocks((data.message && typeof data.message === "object" ? data.message : data).content);
				if (text) collector.chunks.push(text);
			} else if (event.type === "turn/end") {
				const reason = data.reason;
				if (reason && reason.kind === "error") {
					const detail = reason.error ?? reason.failure;
					collector.error = typeof detail?.message === "string" ? detail.message : typeof reason.message === "string" ? reason.message : "turn failed";
				}
			}
		});
		return () => {
			dispose();
			this.disposeAll();
		};
	}
	getBinding(conversationKey) {
		return this.bindings.get(conversationKey);
	}
	getBindingByAgentId(agentId) {
		const key = this.sessionToKey.get(agentId);
		if (key) return this.bindings.get(key);
		for (const binding of this.bindings.values()) if (binding.agentId === agentId || binding.sessionId === agentId) return binding;
	}
	resolveWorkspacePath(conversationKey) {
		const requested = this.workspaceOverrides.get(conversationKey) ?? this.getDefaultWorkspacePath().trim();
		if (this.ctx) return admitWorkspace(this.ctx, requested).path;
		if (this.customTurnRunner) return requested || process.cwd();
		throw new ImWorkspaceUnavailableError();
	}
	async setWorkspace(conversationKey, nextPath, signal) {
		const requested = nextPath.trim();
		if (!requested) return this.resolveWorkspacePath(conversationKey);
		if (!this.ctx) throw new ImWorkspaceUnavailableError();
		await getWorkspaceScope(this.ctx).ready?.();
		signal?.throwIfAborted();
		const resolved = admitWorkspace(this.ctx, requested).path;
		this.workspaceOverrides.set(conversationKey, resolved);
		await this.resetConversation(conversationKey);
		return resolved;
	}
	async stopConversation(conversationKey) {
		const binding = this.bindings.get(conversationKey);
		if (!binding) return false;
		binding.agent.cancel?.({ kind: "user" });
		return true;
	}
	async resetConversation(conversationKey) {
		const inflight = this.inflightOpen.get(conversationKey);
		if (inflight) {
			this.inflightOpen.delete(conversationKey);
			inflight.controller.abort();
		}
		const binding = this.bindings.get(conversationKey);
		if (!binding) return Boolean(inflight);
		this.bindings.delete(conversationKey);
		this.sessionToKey.delete(binding.sessionId);
		this.sessionToKey.delete(binding.agentId);
		this.turnCollectors.delete(binding.sessionId);
		binding.agent.cancel?.({ kind: "user" });
		await binding.handle?.dispose().catch(() => {});
		return true;
	}
	async runTurn(message, sendReply, signal) {
		const key = buildConversationKey(message.channel, message.conversationId);
		if (this.ctx) await getWorkspaceScope(this.ctx).ready?.();
		signal?.throwIfAborted();
		const workspacePath = this.resolveWorkspacePath(key);
		let replyText = "";
		if (this.customTurnRunner) replyText = await this.customTurnRunner(message, key, workspacePath);
		else {
			const binding = await this.getOrCreateBinding(key, workspacePath, signal);
			signal?.throwIfAborted();
			if (!this.ctx || this.resolveWorkspacePath(key) !== binding.workspacePath || this.bindings.get(key) !== binding) throw new ImWorkspaceUnavailableError();
			const { service, scope } = admitWorkspace(this.ctx, binding.workspacePath);
			binding.lastActivity = Date.now();
			binding.lastReplyContext = message.replyContext;
			binding.audience = {
				chatType: message.chatType,
				senderId: message.senderId
			};
			replyText = await service.run(scope, () => this.executeAgentTurn(binding, message));
		}
		const chunks = splitMessageChunks(replyText, this.getMaxReplyChars());
		for (const chunk of chunks) await sendReply({
			text: chunk,
			replyContext: message.replyContext
		});
	}
	async resetChannel(channel, onReset) {
		const prefix = `${channel}:`;
		const keys = /* @__PURE__ */ new Set([
			...this.bindings.keys(),
			...this.inflightOpen.keys(),
			...this.workspaceOverrides.keys()
		]);
		await Promise.all([...keys].filter((key) => key.startsWith(prefix)).map(async (key) => {
			this.workspaceOverrides.delete(key);
			onReset(key);
			await this.resetConversation(key);
		}));
	}
	async disposeAll() {
		const keys = /* @__PURE__ */ new Set([...this.bindings.keys(), ...this.inflightOpen.keys()]);
		for (const key of keys) await this.resetConversation(key);
	}
	async getOrCreateBinding(conversationKey, workspacePath, signal) {
		const existing = this.bindings.get(conversationKey);
		if (existing?.workspacePath === workspacePath) return existing;
		if (existing) await this.resetConversation(conversationKey);
		signal?.throwIfAborted();
		const inflight = this.inflightOpen.get(conversationKey);
		if (inflight) return inflight.task;
		const controller = new AbortController();
		const task = this.createBinding(conversationKey, workspacePath, controller.signal);
		this.inflightOpen.set(conversationKey, {
			controller,
			task
		});
		try {
			return await task;
		} finally {
			if (this.inflightOpen.get(conversationKey)?.controller === controller) this.inflightOpen.delete(conversationKey);
		}
	}
	async resolveDefaultAgentOptions() {
		if (!this.ctx) return void 0;
		const selection = getHostService(this.ctx, "agentDefaultModel")?.currentSelection?.();
		if (selection?.provider && selection?.model) return {
			provider: selection.provider,
			model: selection.model,
			...selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}
		};
		const llm = getHostService(this.ctx, "llm");
		const providers = llm?.listProviders?.() ?? [];
		for (const entry of providers) {
			const providerId = typeof entry === "string" ? entry : entry?.id;
			if (!providerId) continue;
			try {
				const firstModel = (await llm?.listModels?.(providerId) ?? [])[0];
				if (firstModel?.id) return {
					provider: providerId,
					model: firstModel.id
				};
			} catch {}
		}
	}
	async createBinding(conversationKey, workspacePath, signal) {
		const ctx = this.ctx;
		const agents = ctx ? getHostService(ctx, "agents") : void 0;
		if (!ctx || !agents?.create) throw new Error("DSH agents service is unavailable");
		const create = agents.create.bind(agents);
		const sessionId = `session-${randomUUID()}`;
		const agentOptions = await this.resolveDefaultAgentOptions();
		signal.throwIfAborted();
		if (this.resolveWorkspacePath(conversationKey) !== workspacePath) throw new ImWorkspaceUnavailableError();
		const { service, scope } = admitWorkspace(ctx, workspacePath);
		const created = await service.run(scope, () => create({
			sessionId,
			meta: { cwd: workspacePath },
			...agentOptions ? { agentOptions } : {}
		}));
		try {
			signal.throwIfAborted();
			if (this.resolveWorkspacePath(conversationKey) !== workspacePath) throw new ImWorkspaceUnavailableError();
		} catch (error) {
			await created.dispose().catch(() => {});
			throw error;
		}
		const binding = {
			conversationKey,
			sessionId,
			agentId: created.agent.id,
			agent: created.agent,
			handle: created,
			workspacePath,
			lastActivity: Date.now()
		};
		this.bindings.set(conversationKey, binding);
		this.sessionToKey.set(sessionId, conversationKey);
		this.sessionToKey.set(created.agent.id, conversationKey);
		return binding;
	}
	async executeAgentTurn(binding, message) {
		const collector = {
			chunks: [],
			error: void 0
		};
		this.turnCollectors.set(binding.sessionId, collector);
		const promptText = `${message.chatType === "group" ? `[${message.senderName ?? message.senderId} (${message.senderId})] ` : ""}${message.text}`;
		const run = async () => {
			binding.agent.followup({
				id: randomUUID(),
				role: "user",
				content: [{
					type: "text",
					text: promptText
				}],
				source: { kind: "user" }
			});
			await binding.agent.whenIdle();
		};
		const privacy = this.ctx && getHostService(this.ctx, "outboundPromptDlp");
		try {
			if (privacy?.withExternalDelivery) await privacy.withExternalDelivery(binding.sessionId, run);
			else await run();
		} catch (error) {
			this.onLog?.("warn", `turn interrupted for ${binding.conversationKey}: ${error instanceof Error ? error.message : String(error)}`);
			if (collector.chunks.length === 0) return `执行中断: ${error instanceof Error ? error.message : String(error)}`;
		} finally {
			this.turnCollectors.delete(binding.sessionId);
		}
		const body = collector.chunks.join("\n\n").trim();
		if (collector.error && !body) return `本轮执行异常: ${collector.error}`;
		if (collector.error && body) return `${body}\n\n本轮执行异常: ${collector.error}`;
		return body || "（无文本输出）";
	}
};
//#endregion
//#region src/host/hub.ts
function integrationIdentity(settings, channel) {
	const { feishu, dingtalk, wecom, webhook } = settings.channels;
	const fields = {
		feishu: [
			feishu.domain,
			feishu.appId,
			feishu.appSecret
		],
		dingtalk: [
			dingtalk.clientId,
			dingtalk.clientSecret,
			dingtalk.robotCode
		],
		wecom: [
			wecom.mode,
			wecom.corpId,
			wecom.corpSecret,
			wecom.agentId,
			wecom.token,
			wecom.encodingAesKey,
			wecom.webhookUrl
		],
		webhook: [
			webhook.signingSecret,
			webhook.outboundUrl,
			Object.entries(webhook.outboundHeaders).sort()
		]
	};
	return JSON.stringify([settings.enabled && settings.channels[channel].enabled, fields[channel]]);
}
var ImHubManager = class {
	settings;
	queue = new ConversationQueue(16);
	events = [];
	adapters;
	generations;
	approvalBridge;
	harnessBridge;
	lastContextByConversation = /* @__PURE__ */ new Map();
	disposed = false;
	constructor(options = {}) {
		this.settings = options.initialSettings ?? defaultSettings();
		this.generations = Object.fromEntries(CHANNEL_IDS.map((channel) => [channel, {
			identity: integrationIdentity(this.settings, channel),
			revision: 0,
			controller: new AbortController()
		}]));
		this.harnessBridge = new HarnessBridge({
			ctx: options.ctx,
			getDefaultWorkspacePath: () => this.settings.defaultWorkspacePath,
			getMaxReplyChars: () => this.settings.maxReplyChars,
			turnRunner: options.turnRunner,
			onLog: (level, message) => this.pushEvent("hub", level, message)
		});
		this.approvalBridge = new ApprovalBridge({
			dualApproval: this.settings.dualApproval,
			onLog: (level, message) => this.pushEvent("hub", level, message),
			lookupBinding: (agentId) => {
				const binding = this.harnessBridge.getBindingByAgentId(agentId);
				if (!binding) return void 0;
				const [channel, ...rest] = binding.conversationKey.split(":");
				const conversationId = rest.join(":");
				const adapter = this.adapters[channel];
				if (!adapter) return void 0;
				const { signal } = this.generations[channel].controller;
				const replyContext = binding.lastReplyContext;
				const { notify, reviewerId } = approvalDestination(this.settings, channel, conversationId, binding);
				if (!notify) return void 0;
				return {
					conversationKey: binding.conversationKey,
					reviewerId,
					sendPrompt: async (text) => {
						signal.throwIfAborted();
						await adapter.send(conversationId, {
							text,
							replyContext
						});
					}
				};
			}
		});
		const onInbound = (msg) => this.handleInbound(msg);
		this.adapters = {
			feishu: new FeishuAdapter({
				getConfig: () => this.settings.channels.feishu,
				onMessage: (msg) => this.dispatchInbound(msg),
				onEvent: (level, message) => this.pushEvent("feishu", level, message),
				fetchImpl: options.fetchImpl,
				webSocketFactory: options.webSocketFactory
			}),
			dingtalk: new DingTalkAdapter({
				getConfig: () => this.settings.channels.dingtalk,
				onMessage: onInbound,
				onEvent: (level, message) => this.pushEvent("dingtalk", level, message),
				fetchImpl: options.fetchImpl,
				webSocketFactory: options.webSocketFactory
			}),
			wecom: new WeComAdapter({
				getConfig: () => this.settings.channels.wecom,
				onMessage: (msg) => this.dispatchInbound(msg),
				onEvent: (level, message) => this.pushEvent("wecom", level, message),
				fetchImpl: options.fetchImpl
			}),
			webhook: new GenericWebhookAdapter({
				getConfig: () => this.settings.channels.webhook,
				onMessage: onInbound,
				onEvent: (level, message) => this.pushEvent("webhook", level, message),
				fetchImpl: options.fetchImpl,
				nowMs: options.nowMs
			})
		};
	}
	install(ctx) {
		const stopHarness = this.harnessBridge.install(ctx);
		const stopApproval = this.approvalBridge.install(ctx);
		return () => {
			stopApproval();
			stopHarness();
			this.dispose();
		};
	}
	getSettings() {
		return this.settings;
	}
	async applySettings(next) {
		if (this.disposed) return;
		this.settings = next;
		this.approvalBridge.setDualApproval(next.dualApproval);
		for (const channel of CHANNEL_IDS) {
			const generation = this.generations[channel];
			const identity = integrationIdentity(next, channel);
			if (generation.identity === identity) continue;
			generation.controller.abort();
			this.generations[channel] = {
				identity,
				revision: generation.revision + 1,
				controller: new AbortController()
			};
			for (const key of this.lastContextByConversation.keys()) if (key.startsWith(`${channel}:`)) this.lastContextByConversation.delete(key);
			this.harnessBridge.resetChannel(channel, (key) => this.approvalBridge.cancelConversation(key)).catch(() => this.pushEvent(channel, "warn", "could not reset previous IM conversation"));
		}
		if (!next.enabled) {
			await Promise.all(CHANNEL_IDS.map((id) => this.adapters[id].stop()));
			if (!this.disposed && this.settings === next) this.pushEvent("hub", "info", "IM Hub disabled; all channels stopped");
			return;
		}
		await Promise.all(CHANNEL_IDS.map(async (id) => {
			if (next.channels[id].enabled) await this.adapters[id].start();
			else await this.adapters[id].stop();
		}));
	}
	async restartChannel(channelId) {
		const adapter = this.adapters[channelId];
		if (this.disposed) return adapter.getStatus();
		const settings = this.settings;
		await adapter.stop();
		if (!this.disposed && this.settings === settings && settings.enabled && settings.channels[channelId].enabled) await adapter.start();
		return adapter.getStatus();
	}
	async testChannel(channelId) {
		return this.adapters[channelId].testConnection();
	}
	async handleWebhook(channelId, req) {
		if (!this.settings.enabled) return {
			status: 404,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "im-hub disabled" })
		};
		const adapter = this.adapters[channelId];
		if (!adapter.handleWebhook) return {
			status: 404,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify({ error: "webhook not supported" })
		};
		return adapter.handleWebhook(req);
	}
	async handleInbound(message) {
		return this.dispatchInbound(message);
	}
	dispatchInbound(message) {
		if (this.disposed || !this.settings.enabled || !this.settings.channels[message.channel].enabled) return;
		const policy = this.settings.channels[message.channel].access;
		const access = evaluateAccess(message, policy);
		if (!access.allowed) {
			this.pushEvent(message.channel, "warn", `blocked message from ${message.senderId}: ${access.reason}`);
			return;
		}
		const key = buildConversationKey(message.channel, message.conversationId);
		const generation = this.generations[message.channel];
		const { signal } = generation.controller;
		const lane = `${generation.revision}:${key}`;
		const cmd = parseControlCommand(message.text);
		if (!cmd && this.queue.isFull(lane)) throw new Error("conversation queue full");
		if (message.replyContext) this.lastContextByConversation.set(key, message.replyContext);
		const adapter = this.adapters[message.channel];
		const deliver = async (reply) => {
			if (!signal.aborted) await adapter.send(message.conversationId, reply);
		};
		const sendReply = async (text) => {
			await deliver({
				text,
				replyContext: message.replyContext ?? this.lastContextByConversation.get(key)
			});
		};
		const workspaceLabel = () => {
			try {
				return `\`${this.harnessBridge.resolveWorkspacePath(key)}\``;
			} catch (error) {
				if (error instanceof ImWorkspaceUnavailableError) return "无可用的已登记工作区";
				throw error;
			}
		};
		if (cmd) return (async () => {
			switch (cmd.kind) {
				case "help":
					await sendReply(formatHelpMessage(message.channel));
					return;
				case "status": {
					const binding = this.harnessBridge.getBinding(key);
					const pending = this.approvalBridge.pendingForConversation(key);
					await sendReply([
						`IM Hub 状态 (${message.channel})`,
						`- 会话绑定: ${binding ? `已连接 (${binding.sessionId})` : "未启动（发送消息后自动创建）"}`,
						`- 当前工作区: ${workspaceLabel()}`,
						`- 队列忙碌: ${this.queue.isBusy(lane) ? "是" : "否"} (深度 ${this.queue.depth(lane)})`,
						`- 待审工具调用: ${pending.length}`
					].join("\n"));
					return;
				}
				case "stop": {
					const stopped = await this.harnessBridge.stopConversation(key);
					await sendReply(stopped ? "已请求中止当前回复。" : "当前没有正在执行的回复。");
					return;
				}
				case "new":
					this.approvalBridge.cancelConversation(key);
					await this.harnessBridge.resetConversation(key);
					await sendReply("已开启新对话上下文。");
					return;
				case "workspace":
					if (!cmd.path) {
						await sendReply(`当前绑定工作区: ${workspaceLabel()}`);
						return;
					}
					try {
						const updated = await this.harnessBridge.setWorkspace(key, cmd.path, signal);
						await sendReply(`已切换工作区为 \`${updated}\` 并重置会话上下文。`);
					} catch (error) {
						if (signal.aborted) return;
						if (!(error instanceof ImWorkspaceUnavailableError)) throw error;
						await sendReply(error.message);
					}
					return;
				case "approve":
				case "reject": {
					const destination = approvalDestination(this.settings, message.channel, message.conversationId, {
						audience: message,
						lastReplyContext: message.replyContext ?? this.lastContextByConversation.get(key)
					});
					if (cmd.kind === "approve" && destination.reviewerId !== message.senderId) {
						if (destination.notify) await sendReply("请在原会话查看完整审批。Open the original session to review this request.");
						return;
					}
					const result = this.approvalBridge.resolveFromIm(key, cmd.approvalId, cmd.kind === "approve" ? "allowed-once" : "rejected", message.senderId, policy);
					if (destination.notify) {
						const text = result.confirmation && !await result.confirmation ? checkApprovalOutcome : result.message;
						await sendReply(text);
					}
					return;
				}
			}
		})();
		if (this.settings.busyMode === "steer" && this.queue.isBusy(lane)) this.harnessBridge.stopConversation(key).catch(() => {
			this.pushEvent(message.channel, "warn", "could not interrupt active IM turn");
		});
		return this.queue.enqueue(lane, async () => {
			const config = this.settings.channels[message.channel];
			if (signal.aborted || !evaluateAccess(message, config.access).allowed) return;
			try {
				await this.harnessBridge.runTurn(message, deliver, signal);
			} catch (error) {
				if (signal.aborted) return;
				const msg = error instanceof Error ? error.message : String(error);
				this.pushEvent(message.channel, "error", `turn failed: ${msg}`);
				await sendReply(`处理消息时出现异常: ${msg}`).catch(() => {});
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
				webhook: this.adapters.webhook.getStatus()
			},
			events: [...this.events],
			pendingApprovals: this.approvalBridge.pendingCount(),
			webhookEndpoints: {
				wecom: `${ROUTE_PREFIX}/webhook/wecom`,
				webhook: `${ROUTE_PREFIX}/webhook/generic`
			}
		};
	}
	async dispose() {
		if (this.disposed) return;
		this.disposed = true;
		for (const channel of CHANNEL_IDS) this.generations[channel].controller.abort();
		this.approvalBridge.disposeAll();
		await Promise.all(CHANNEL_IDS.map((id) => this.adapters[id].stop()));
		await this.harnessBridge.disposeAll();
	}
	pushEvent(channel, level, message) {
		this.events.unshift({
			ts: Date.now(),
			channel,
			level,
			message
		});
		if (this.events.length > 50) this.events.length = 50;
	}
};
//#endregion
//#region src/host/private-settings-file.ts
const pending = /* @__PURE__ */ new Map();
const windowsReplaceErrors = /* @__PURE__ */ new Set([
	"EEXIST",
	"EPERM",
	"EACCES",
	"EBUSY"
]);
/** These settings APIs preserve a literal DSH_HOME override, including relative and tilde paths. */
function resolveSettingsHome(env = process.env) {
	return String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
}
/** Include the caller's read/normalize step in the same process-local lane as its write. */
function withSettingsFile(filename, operation) {
	const target = resolve(filename);
	const key = process.platform === "win32" ? target.toLowerCase() : target;
	const result = (pending.get(key) ?? Promise.resolve()).then(() => operation(target));
	const tail = result.then(() => {}, () => {});
	pending.set(key, tail);
	return result.finally(() => {
		if (pending.get(key) === tail) pending.delete(key);
	});
}
/** Replace a settings file; a Windows filesystem can require moving the previous file aside. */
async function replacePrivateJson(target, value, platform, move = rename, { backupOnWindows = true } = {}) {
	const content = JSON.stringify(value, null, 2) + "\n";
	const suffix = randomUUID();
	const temporary = target + ".tmp-" + suffix;
	const backup = target + ".backup-" + suffix;
	await mkdir(dirname(target), { recursive: true });
	const file = await open(temporary, "wx", 384);
	try {
		try {
			await file.writeFile(content, "utf8");
			if (!backupOnWindows) await file.sync();
		} finally {
			await file.close();
		}
		try {
			await move(temporary, target);
			return;
		} catch (error) {
			if (!backupOnWindows || platform !== "win32" || !windowsReplaceErrors.has(error.code ?? "")) throw error;
			const existing = await lstat(target).catch((statError) => {
				if (statError.code === "ENOENT") throw error;
				throw statError;
			});
			if (!existing.isFile() && !existing.isSymbolicLink()) throw error;
		}
		await move(target, backup);
		try {
			await move(temporary, target);
			await rm(backup);
		} catch (replacementError) {
			try {
				await move(backup, target);
			} catch (recoveryError) {
				throw new AggregateError([replacementError, recoveryError], "Could not restore settings from " + backup);
			}
			throw replacementError;
		}
	} finally {
		await rm(temporary, { force: true });
	}
}
//#endregion
//#region src/host/desktop-credential-storage.ts
function desktopCredentialStorage(ctx) {
	return ctx.get?.("desktopCredentialStorage");
}
function isDesktopCredentialEnvelope(value) {
	return typeof value === "object" && value !== null && "format" in value && value.format === "dsh-desktop-credentials";
}
function openDesktopCredentialEnvelope(storage, scope, envelope) {
	if (storage === void 0) throw new Error("Desktop credential data requires the Desktop credential store");
	return storage.open(scope, envelope);
}
//#endregion
//#region src/host/settings-store.ts
function settingsFilePath(home = resolveSettingsHome()) {
	return join(home, SETTINGS_FILE);
}
async function readSettings(home = resolveSettingsHome()) {
	try {
		return await loadSettings(home);
	} catch {
		return defaultSettings();
	}
}
function loadSettings(home, storage) {
	return withSettingsFile(settingsFilePath(home), async (target) => {
		const { settings, legacy } = await readStoredSettings(target, storage);
		if (storage && legacy !== void 0) await writeStoredSettings(target, legacy, process.platform, storage);
		return settings;
	});
}
async function readStoredSettings(target, storage) {
	let raw;
	try {
		if (storage && !(await lstat(target)).isFile()) throw new Error("Desktop IM Hub settings path must be a regular file");
		raw = await readFile(target, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return { settings: defaultSettings() };
		throw error;
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("Invalid IM Hub settings file");
	}
	const encrypted = isDesktopCredentialEnvelope(parsed);
	if (encrypted) parsed = openDesktopCredentialEnvelope(storage, "im-hub", parsed);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid IM Hub settings file");
	if (storage && "version" in parsed && parsed.version !== 1) throw new Error("Unsupported IM Hub settings file version");
	return {
		settings: normalizeSettings(parsed).settings,
		legacy: encrypted ? void 0 : parsed
	};
}
async function writeStoredSettings(target, value, platform, storage) {
	await replacePrivateJson(target, storage ? storage.seal("im-hub", value) : value, platform, void 0, { backupOnWindows: storage === void 0 });
}
async function writeSettingsAtomic(input, home = resolveSettingsHome(), platform = process.platform, storage) {
	return withSettingsFile(settingsFilePath(home), async (target) => {
		const { settings } = await readStoredSettings(target, storage);
		const updated = normalizeSettings(input, settings);
		await writeStoredSettings(target, updated.settings, platform, storage);
		return updated;
	});
}
//#endregion
//#region src/index.ts
async function readTextBody(request, maxBytes = 256 * 1024) {
	const chunks = [];
	let total = 0;
	if (Symbol.asyncIterator in request && typeof request[Symbol.asyncIterator] === "function") for await (const chunk of request) {
		const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
		total += buf.byteLength;
		if (total > maxBytes) throw new Error("request body too large");
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString("utf8");
}
function isAuthorizedAdminRequest(ctx, request, peer) {
	const addr = request.socket?.remoteAddress;
	if (addr !== void 0 && ![
		"127.0.0.1",
		"::1",
		"::ffff:127.0.0.1"
	].includes(addr)) return false;
	if (request.headers["x-dsh-im-hub"] !== "1") return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	if (peer?.principal?.kind !== void 0 && peer.principal.kind !== "owner") return false;
	const userScope = getHostService(ctx, "userScope");
	if (userScope?.currentScope) {
		const current = userScope.currentScope();
		const scope = userScope.desktopScope?.();
		if (current?.source !== void 0 && current.source !== "desktop") return false;
		if (current !== void 0 && scope !== void 0 && current.principalId !== scope.principalId) return false;
	}
	return true;
}
function isChannelId(value) {
	return typeof value === "string" && CHANNEL_IDS.includes(value);
}
function apply(ctx, options = {}) {
	const home = options.home ?? resolveSettingsHome();
	const credentialStorage = desktopCredentialStorage(ctx);
	const hub = new ImHubManager({
		ctx,
		initialSettings: options.initialSettings ?? defaultSettings(),
		fetchImpl: options.fetchImpl,
		webSocketFactory: options.webSocketFactory,
		turnRunner: options.turnRunner,
		nowMs: options.nowMs
	});
	if (!options.initialSettings) loadSettings(home, credentialStorage).then((loaded) => hub.applySettings(loaded)).catch(() => {});
	else hub.applySettings(options.initialSettings).catch(() => {});
	const handleRequest = async (request, response, peer) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		const method = (request.method ?? "GET").toUpperCase();
		if (url.pathname === `/api/dsh-im-hub/webhook/wecom`) {
			try {
				const rawBody = method === "GET" ? "" : await readTextBody(request);
				const out = await hub.handleWebhook("wecom", {
					method,
					url: request.url ?? url.pathname,
					headers: request.headers,
					rawBody
				});
				response.writeHead(out.status, {
					"cache-control": "no-store",
					...out.headers ?? { "content-type": "text/plain; charset=utf-8" }
				});
				response.end(out.body);
			} catch (error) {
				sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
			}
			return;
		}
		if (url.pathname === `/api/dsh-im-hub/webhook/generic`) {
			try {
				const rawBody = await readTextBody(request);
				const out = await hub.handleWebhook("webhook", {
					method,
					url: request.url ?? url.pathname,
					headers: request.headers,
					rawBody
				});
				response.writeHead(out.status, {
					"cache-control": "no-store",
					...out.headers ?? { "content-type": "application/json; charset=utf-8" }
				});
				response.end(out.body);
			} catch (error) {
				sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
			}
			return;
		}
		if (!isAuthorizedAdminRequest(ctx, request, peer)) {
			sendJson(response, 403, { error: "forbidden" });
			return;
		}
		try {
			if (method === "GET" && url.pathname === `/api/dsh-im-hub/state`) {
				sendJson(response, 200, hub.getStateSnapshot());
				return;
			}
			if (method === "GET" && url.pathname === `/api/dsh-im-hub/settings`) {
				sendJson(response, 200, { settings: redactSettingsForClient(await loadSettings(home, credentialStorage)) });
				return;
			}
			if (method === "POST" && url.pathname === `/api/dsh-im-hub/settings`) {
				const rawText = await readTextBody(request);
				const saved = await writeSettingsAtomic(rawText.trim() === "" ? {} : JSON.parse(rawText), home, process.platform, credentialStorage);
				await hub.applySettings(saved.settings);
				sendJson(response, 200, {
					settings: hub.getStateSnapshot().settings,
					problems: saved.problems
				});
				return;
			}
			if (method === "POST" && url.pathname === `/api/dsh-im-hub/channel/test`) {
				const rawText = await readTextBody(request);
				const body = rawText.trim() === "" ? {} : JSON.parse(rawText);
				if (!isChannelId(body.channel)) {
					sendJson(response, 400, { error: "invalid channel" });
					return;
				}
				sendJson(response, 200, await hub.testChannel(body.channel));
				return;
			}
			if (method === "POST" && url.pathname === `/api/dsh-im-hub/channel/restart`) {
				const rawText = await readTextBody(request);
				const body = rawText.trim() === "" ? {} : JSON.parse(rawText);
				if (!isChannelId(body.channel)) {
					sendJson(response, 400, { error: "invalid channel" });
					return;
				}
				sendJson(response, 200, { status: await hub.restartChannel(body.channel) });
				return;
			}
			if (method === "POST" && url.pathname === `/api/dsh-im-hub/approvals/decision`) {
				const rawText = await readTextBody(request);
				const body = rawText.trim() === "" ? {} : JSON.parse(rawText);
				if (typeof body.id !== "string" || body.decision !== "allowed-once" && body.decision !== "rejected") {
					sendJson(response, 400, { error: "invalid decision" });
					return;
				}
				const status = await hub.approvalBridge.submitById(body.id, body.decision);
				sendJson(response, {
					confirmed: 200,
					submitted: 202,
					unconfirmed: 202,
					unavailable: 409
				}[status], {
					accepted: status === "confirmed",
					status
				});
				return;
			}
			sendJson(response, 404, { error: "not-found" });
		} catch (error) {
			sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
		}
	};
	ctx.effect(() => hub.install(ctx));
	const mountWebServer = (webServer) => {
		if (typeof webServer.register === "function") {
			const stops = [
				webServer.register({
					path: `${ROUTE_PREFIX}/webhook/wecom`,
					kind: "exact",
					auth: "anonymous",
					handler: handleRequest
				}),
				webServer.register({
					path: `${ROUTE_PREFIX}/webhook/generic`,
					kind: "exact",
					auth: "anonymous",
					handler: handleRequest
				}),
				webServer.register({
					path: ROUTE_PREFIX,
					kind: "prefix",
					auth: "required",
					handler: handleRequest
				})
			].filter((stop) => typeof stop === "function");
			return () => {
				for (const stop of stops) stop();
			};
		}
		const stops = [
			["GET", `${ROUTE_PREFIX}/state`],
			["GET", `${ROUTE_PREFIX}/settings`],
			["POST", `${ROUTE_PREFIX}/settings`],
			["POST", `${ROUTE_PREFIX}/channel/test`],
			["POST", `${ROUTE_PREFIX}/channel/restart`],
			["POST", `${ROUTE_PREFIX}/approvals/decision`],
			["GET", `${ROUTE_PREFIX}/webhook/wecom`],
			["POST", `${ROUTE_PREFIX}/webhook/wecom`],
			["POST", `${ROUTE_PREFIX}/webhook/generic`]
		].map(([method, path]) => webServer.route?.(method, path, handleRequest)).filter((d) => typeof d === "function");
		return () => {
			for (const stop of stops) stop();
		};
	};
	const existingWebServer = getHostService(ctx, "webServer");
	if (existingWebServer) ctx.effect(() => mountWebServer(existingWebServer));
	else if (typeof ctx.inject === "function") ctx.inject(["webServer"], (scoped) => {
		const ws = scoped?.webServer ?? getHostService(ctx, "webServer");
		if (!ws) return;
		return mountWebServer(ws);
	});
	return hub;
}
//#endregion
export { ApprovalBridge, CHANNEL_IDS, ConversationQueue, DingTalkAdapter, FeishuAdapter, GenericWebhookAdapter, HarnessBridge, ImHubManager, PACKAGE_ID, ROUTE_PREFIX, SECRET_MASK, SETTINGS_FILE, WeComAdapter, apply, buildConversationKey, computeWeComSignature, decryptWeComPayload, defaultAccessPolicy, defaultSettings, encryptWeComPayload, evaluateAccess, extractFeishuTextContent, extractXmlTag, formatHelpMessage, isApprovalAuthorized, normalizeSettings, parseControlCommand, readSettings, redactSettingsForClient, resolveSettingsHome as resolveDshHome, resolveFeishuBaseUrl, signWebhookPayload, splitMessageChunks, summarizeToolRequest, verifyWeComSignature, verifyWebhookSignature, writeSettingsAtomic };
