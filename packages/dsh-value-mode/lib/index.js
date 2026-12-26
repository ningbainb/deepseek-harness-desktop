import { createRequire } from "node:module";
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { parse } from "yaml";
import z from "@deepseek-ai/schemastery";
//#region src/core/config.ts
const VALUE_MODE_SETTINGS_NAMESPACE = "value-mode";
const BAI_PROVIDER_ID = "project-relay";
const VALUE_MODE_RESTRICTED_PROVIDERS = /* @__PURE__ */ new Set(["antigravity-cli"]);
const DEFAULT_STRATEGY = "balanced";
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_MAX_CONTEXT_CHARS = 16e3;
const DEFAULT_MAX_DEPTH = 1;
const DEFAULT_MAX_EXPERT_CALLS_PER_TURN = 3;
const DEFAULT_MAX_SUBAGENT_REQUESTS_PER_TURN = 16;
const DEFAULT_ALLOW_REVIEW = true;
const DEFAULT_SHOW_EXPERT_ACTIVITY = true;
const DEFAULT_CONSECUTIVE_FAILURES_THRESHOLD = 2;
const DEFAULT_AUTO_REVIEW_KEYWORDS = [
	"security",
	"auth",
	"credential",
	"migration",
	"updater",
	"database",
	"schema",
	"permission"
];
function isSubagentRequestLimit(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function hasAnyRouteValue(route) {
	return Boolean(route && (typeof route.provider === "string" && route.provider.trim().length > 0 || typeof route.model === "string" && route.model.trim().length > 0));
}
/** Desktop's initial bai route becomes callable only after sign-in provisions a model. */
function isPendingBaiModel(route) {
	return route?.provider === "project-relay" && route.model === "__bai_login_required__";
}
function isCompleteModelRoute(route) {
	return !isPendingBaiModel(route) && typeof route?.provider === "string" && route.provider.trim().length > 0 && typeof route.model === "string" && route.model.trim().length > 0;
}
/** True when both model choices have been explicitly saved in Value Mode. */
function hasExplicitModelRoutes(config) {
	return isCompleteModelRoute(config?.executor) && isCompleteModelRoute(config?.expert);
}
/**
* Resolve the expert route used by the controller. A complete explicit Value
* Mode selection always wins. A partial selection is retained only when there
* is no usable host default, so an available default can heal an incomplete
* legacy config without overwriting a deliberate expert choice.
*/
function resolveExpertRoute(config, defaultExpert) {
	if (isCompleteModelRoute(config?.expert)) return config.expert;
	if (defaultExpert !== void 0) return defaultExpert;
	if (hasAnyRouteValue(config?.expert)) return config?.expert;
	return defaultExpert;
}
/** Apply the host default model as the effective expert/controller route. */
function resolveEffectiveConfig(config = {}, defaultExpert) {
	const expert = resolveExpertRoute(config, defaultExpert);
	return expert === void 0 ? { ...config } : {
		...config,
		expert
	};
}
function isConfigured(config, defaultExpert) {
	if (!config) return false;
	const exec = config.executor;
	const exp = resolveExpertRoute(config, defaultExpert);
	return isCompleteModelRoute(exec) && isCompleteModelRoute(exp);
}
function isEffectivelyActive(config, defaultExpert) {
	return config?.enabled === true && isConfigured(config, defaultExpert);
}
function resolveResolvedConfig(config, defaultExpert) {
	const strategy = config?.strategy ?? "balanced";
	const defaultReviewForStrategy = strategy === "saver" ? false : config?.allowReview ?? true;
	const expert = resolveExpertRoute(config, defaultExpert);
	const expertCallLimit = config?.maxExpertCallsPerTurn ?? 3;
	const subagentRequestLimit = config?.maxSubagentRequestsPerTurn;
	return {
		enabled: config?.enabled ?? false,
		strategy,
		executor: {
			provider: config?.executor?.provider?.trim() || void 0,
			model: config?.executor?.model?.trim() || void 0,
			reasoningEffort: config?.executor?.reasoningEffort?.trim() || void 0
		},
		expert: {
			provider: expert?.provider?.trim() || void 0,
			model: expert?.model?.trim() || void 0,
			reasoningEffort: expert?.reasoningEffort?.trim() || void 0
		},
		maxOutputTokens: Math.max(256, config?.maxOutputTokens ?? 4096),
		maxContextChars: Math.max(1e3, config?.maxContextChars ?? 16e3),
		maxDepth: Math.max(1, config?.maxDepth ?? 1),
		allowReview: defaultReviewForStrategy,
		showExpertActivity: config?.showExpertActivity ?? true,
		maxExpertCallsPerTurn: Number.isFinite(expertCallLimit) ? Math.max(1, Math.floor(expertCallLimit)) : 3,
		maxSubagentRequestsPerTurn: isSubagentRequestLimit(subagentRequestLimit) ? subagentRequestLimit : 16,
		requestTariffs: config?.requestTariffs ?? [],
		consecutiveFailuresThreshold: Math.max(1, config?.consecutiveFailuresThreshold ?? 2),
		autoReviewKeywords: Array.isArray(config?.autoReviewKeywords) && config.autoReviewKeywords.length > 0 ? config.autoReviewKeywords : [...DEFAULT_AUTO_REVIEW_KEYWORDS]
	};
}
/**
* Merge global config with session-specific overrides.
*/
function resolveSessionConfig(globalConfig = {}, override) {
	if (!override) return globalConfig;
	return {
		...globalConfig,
		...override.enabled !== void 0 ? { enabled: override.enabled } : {},
		...override.strategy !== void 0 ? { strategy: override.strategy } : {},
		...override.expert !== void 0 ? { expert: override.expert } : {}
	};
}
//#endregion
//#region src/core/policy.ts
const VALUE_MODE_SECTION_NAME = "value-mode:guidance";
const VALUE_MODE_SECTION_ORDER = 145;
function buildSystemPromptGuidance(config, options = {}) {
	const resolved = resolveResolvedConfig(config);
	if (!resolved.enabled) return "";
	if (options.role === "subagent") return "[性价比模式·副模型子代理] 你是专家主控模型派发的执行代理，只完成当前明确的单项任务。不要再次派发子代理或 teammate，不要调用 subagent、subagent_fork、spawn_teammate 或 consult_expert；不要越界修改无关内容。优先给出可验证的结果、证据、风险和下一步建议，由专家主控负责最终汇总与交付。";
	const strategy = resolved.strategy;
	return `[性价比模式·${strategy === "saver" ? "更省" : strategy === "powerful" ? "更强" : "智能平衡"}·专家主控] 你是本次会话的专家主控模型，负责理解任务、拆解工作、选择是否派发子代理、审查结果并对最终交付负责。常规编码、工具调用和验证可直接完成。` + (strategy === "saver" ? "优先直接处理；只有任务能明确拆分、需要并行调查或确实耗时较高时才考虑委派。" : strategy === "powerful" ? "遇到复杂架构、疑难根因、安全关键逻辑或大型重构时，积极委派独立的子任务。" : "遇到复杂架构、疑难根因、并行调查、安全关键逻辑或大型重构时，按需委派。") + "委派默认用 subagent，仅在确实依赖父会话已完成轮次时用 subagent_fork。每项委派的 prompt 只给目标、必要材料、操作范围、适用的权限和预算约束、验收标准和应返回的证据。互不依赖的任务可并行委派。子代理共用请求额度，额度用尽后停止派发并汇总已有证据。收到子代理结果后自行核对，必要时补充修改与测试；不要为了形式强行创建子代理。";
}
function buildExpertSystemPrompt(purpose) {
	return `You are a senior technical expert consultant in Value Mode (性价比模式). Your goal is to provide concise, authoritative analysis, root causes, architecture recommendations, risk mitigation, and code review findings. Do not output raw code dumps unless necessary for precision. Do not perform tool calls or attempt to execute commands. Structure your response clearly with: Summary, Root Cause / Key Tradeoffs, Concrete Recommendations, and Verification Steps. Current consultation purpose: ${purpose}.`;
}
//#endregion
//#region src/core/adaptive-effort.ts
const EFFORT_RANK = [
	"minimal",
	"none",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
function rankEffort(id) {
	const lower = id.toLowerCase();
	const idx = EFFORT_RANK.indexOf(lower);
	return idx === -1 ? 3 : idx;
}
function pickNearest(efforts, preferred) {
	if (!efforts.length) return void 0;
	for (const candidate of preferred) {
		const exact = efforts.find((item) => item.id.toLowerCase() === candidate);
		if (exact) return exact.id;
	}
	if (efforts.every((item) => !EFFORT_RANK.some((name) => name === item.id.toLowerCase()))) {
		const target = preferred[0];
		return efforts[Math.round((target === "high" || target === "max" ? 1 : target === "medium" ? .5 : 0) * (efforts.length - 1))].id;
	}
	const sorted = [...efforts].sort((a, b) => rankEffort(a.id) - rankEffort(b.id));
	const targetRank = rankEffort(preferred[0] ?? "medium");
	let best = sorted[0];
	let bestDiff = Math.abs(rankEffort(best.id) - targetRank);
	for (const item of sorted.slice(1)) {
		const diff = Math.abs(rankEffort(item.id) - targetRank);
		if (diff < bestDiff) {
			best = item;
			bestDiff = diff;
		}
	}
	return best.id;
}
const COMPLEX_KEYWORDS_RE = /(?:架构|重构|排查|根因|死锁|内存泄漏|并发|竞态|迁移|全量|设计方案|性能优化|安全审计|回归|深入分析|全面|逐个|architecture|refactor|root\s*cause|deadlock|memory\s*leak|race\s*condition|benchmark|migration|end[- ]to[- ]end|multi[- ]file|security\s*audit|debug|investigate|optimize)/iu;
const SIMPLE_LEADING_RE = /^(?:hi|hello|hey|thanks|thank\s+you|ok|yes|no|你好|您好|谢谢|好的|帮我翻译|翻译一下|总结一下|解释一下|什么是|查看|列出|看看)\b/iu;
/**
* Lightweight deterministic prompt/turn complexity classifier so Value Mode
* adapts reasoning effort dynamically without adding model latency.
*/
function classifyTaskComplexity(prompt, options) {
	if (typeof options?.step === "number" && options.step >= 6) return "complex";
	const text = typeof prompt === "string" ? prompt.trim() : "";
	if (!text) return "standard";
	if (text.length >= 600) return "complex";
	const codeBlockCount = (text.match(/```/gu)?.length ?? 0) / 2;
	const lineCount = text.split(/\r?\n/u).length;
	if (codeBlockCount >= 2 || lineCount >= 18 || COMPLEX_KEYWORDS_RE.test(text)) return "complex";
	if (text.length <= 140 && codeBlockCount === 0 && lineCount <= 2 && (SIMPLE_LEADING_RE.test(text) || text.length <= 48)) return "simple";
	return "standard";
}
function selectAdaptiveReasoningEffort(input) {
	const efforts = input.reasoning?.efforts;
	if (!efforts || efforts.length === 0) return void 0;
	const complexity = input.complexity ?? "standard";
	if (input.role === "subagent") {
		if (input.strategy === "saver") return pickNearest(efforts, [
			"low",
			"minimal",
			"medium"
		]);
		if (input.strategy === "powerful") return pickNearest(efforts, complexity === "complex" ? ["high", "medium"] : ["medium", "high"]);
		return pickNearest(efforts, complexity === "complex" ? ["medium", "low"] : ["low", "medium"]);
	}
	if (input.strategy === "saver") return pickNearest(efforts, complexity === "complex" ? ["medium", "low"] : ["low", "medium"]);
	if (input.strategy === "powerful") return pickNearest(efforts, complexity === "simple" ? ["high", "medium"] : [
		"max",
		"xhigh",
		"high"
	]);
	return pickNearest(efforts, complexity === "complex" ? ["high", "medium"] : complexity === "simple" ? ["low", "medium"] : ["medium", "high"]);
}
//#endregion
//#region src/core/routed-call.ts
function hasReportedUsage(usage) {
	return [
		usage.inputTokens,
		usage.outputTokens,
		usage.totalTokens,
		usage.cacheReadTokens,
		usage.cacheWriteTokens,
		usage.reasoningTokens
	].some((counter) => typeof counter === "number" && counter > 0);
}
function sameModel(left, right) {
	return left?.provider === right.provider && left.model === right.model;
}
function sameSelection(left, right) {
	return sameModel(left, right) && left?.reasoningEffort === right.reasoningEffort;
}
/** A selection on this model can override its saved default. Validate every candidate against the destination. */
function selectRoutedModel(source, route, reasoning, adaptive) {
	const candidates = [
		sameModel(source, route) ? source?.reasoningEffort : void 0,
		route.reasoningEffort?.trim(),
		source?.reasoningEffort
	];
	for (const candidate of candidates) {
		const effort = reasoning?.efforts.find((item) => item.id === candidate);
		if (effort) return {
			provider: route.provider,
			model: route.model,
			reasoningEffort: effort.id
		};
	}
	if (!candidates.some((candidate) => typeof candidate === "string" && candidate.trim() !== "") && adaptive) {
		const adaptiveEffort = selectAdaptiveReasoningEffort({
			...adaptive,
			reasoning
		});
		if (adaptiveEffort) return {
			provider: route.provider,
			model: route.model,
			reasoningEffort: adaptiveEffort
		};
	}
	return {
		provider: route.provider,
		model: route.model
	};
}
const MAX_CACHED_ROUTES = 64;
const REASONING_LOOKUP_TIMEOUT_MS = 3e3;
/** Prime exact capability reads for the synchronous SDK events that precede step preparation. */
function createRouteReasoningCache(llm) {
	const entries = /* @__PURE__ */ new Map();
	const keyFor = (route) => JSON.stringify([route.provider, route.model]);
	return {
		clear() {
			for (const entry of entries.values()) entry.cancel?.();
			entries.clear();
		},
		read: (route) => entries.get(keyFor(route))?.reasoning,
		warm(route) {
			const key = keyFor(route);
			const existing = entries.get(key);
			if (existing) return existing.task;
			const controller = new AbortController();
			const deadline = Promise.withResolvers();
			const cancel = () => {
				deadline.resolve(void 0);
				controller.abort();
			};
			const timer = setTimeout(cancel, REASONING_LOOKUP_TIMEOUT_MS);
			const lookup = Promise.resolve().then(() => controller.signal.aborted ? void 0 : llm.resolveModelInfo(route.provider, route.model, controller.signal)).catch(() => void 0);
			const task = Promise.race([lookup, deadline.promise]).then((info) => {
				clearTimeout(timer);
				const current = entries.get(key);
				if (current?.task !== task) return;
				current.cancel = void 0;
				if (info) current.reasoning = info.reasoning;
				else entries.delete(key);
			});
			entries.set(key, {
				task,
				cancel
			});
			if (entries.size > MAX_CACHED_ROUTES) {
				const oldest = entries.keys().next().value;
				if (oldest !== void 0) {
					entries.get(oldest)?.cancel?.();
					entries.delete(oldest);
				}
			}
			return task;
		}
	};
}
//#endregion
//#region src/core/state.ts
const MAX_TRACKED_SESSIONS = 4096;
const MAX_TRACKED_TURNS = 64;
var ValueModeStateManager = class {
	sessions = /* @__PURE__ */ new Map();
	globalExecutorCalls = 0;
	globalExpertCalls = 0;
	getSessionState(sessionId) {
		let state = this.sessions.get(sessionId);
		if (!state) state = {
			executorCalls: 0,
			expertCalls: 0,
			executorTokens: {
				inputTokens: 0,
				outputTokens: 0
			},
			expertTokens: {
				inputTokens: 0,
				outputTokens: 0
			},
			manualExpertArmed: false,
			currentDepth: 0,
			turnExpertCount: /* @__PURE__ */ new Map(),
			consecutiveFailures: 0,
			consultations: []
		};
		this.sessions.delete(sessionId);
		this.sessions.set(sessionId, state);
		if (this.sessions.size > MAX_TRACKED_SESSIONS) {
			const oldest = this.sessions.keys().next();
			if (!oldest.done) this.sessions.delete(oldest.value);
		}
		return state;
	}
	recordExecutorCall(sessionId, usage) {
		this.globalExecutorCalls++;
		if (sessionId) {
			const state = this.getSessionState(sessionId);
			state.executorCalls++;
			if (usage) {
				state.executorTokens.inputTokens += usage.inputTokens ?? 0;
				state.executorTokens.outputTokens += usage.outputTokens ?? 0;
			}
		}
	}
	/** Record a delegated child-agent call while retaining the legacy field name. */
	recordSubagentCall(sessionId, usage) {
		this.recordExecutorCall(sessionId, usage);
	}
	discardUndispatchedSubagentCall(sessionId) {
		this.discardUndispatchedCall(sessionId, "subagent");
	}
	discardUndispatchedCall(sessionId, role) {
		const state = this.sessions.get(sessionId);
		if (!state) return;
		if (role === "subagent" && state.executorCalls > 0) {
			state.executorCalls--;
			this.globalExecutorCalls--;
		} else if (role === "main" && state.expertCalls > 0) {
			state.expertCalls--;
			this.globalExpertCalls--;
		}
	}
	recordExpertCall(sessionId, turn, usage) {
		this.globalExpertCalls++;
		if (sessionId) {
			const state = this.getSessionState(sessionId);
			state.expertCalls++;
			if (usage) {
				state.expertTokens.inputTokens += usage.inputTokens ?? 0;
				state.expertTokens.outputTokens += usage.outputTokens ?? 0;
			}
			if (turn !== void 0) this.incrementTurnExpertCalls(state, turn);
			state.manualExpertArmed = false;
		}
	}
	/** Record a top-level expert-controller call while retaining model metrics compatibility. */
	recordControllerCall(sessionId, usage) {
		this.recordExpertCall(sessionId, void 0, usage);
	}
	recordRouteUsage(sessionId, role, usage) {
		const { inputTokens, outputTokens } = usage;
		if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0) return;
		const state = this.getSessionState(sessionId);
		const total = role === "subagent" ? state.executorTokens : state.expertTokens;
		total.inputTokens += inputTokens;
		total.outputTokens += outputTokens;
	}
	releaseSession(sessionId) {
		this.sessions.delete(sessionId);
	}
	recordConsultation(sessionId, record) {
		const state = this.getSessionState(sessionId);
		const entry = {
			...record,
			id: `consult-${Date.now()}-${state.consultations.length + 1}`,
			timestamp: Date.now()
		};
		state.consultations.unshift(entry);
		if (state.consultations.length > 20) state.consultations.length = 20;
	}
	getConsultationHistory(sessionId) {
		return this.getSessionState(sessionId).consultations;
	}
	recordExecutorFailure(sessionId) {
		const state = this.getSessionState(sessionId);
		state.consecutiveFailures++;
	}
	resetExecutorFailure(sessionId) {
		const state = this.getSessionState(sessionId);
		state.consecutiveFailures = 0;
	}
	getConsecutiveFailures(sessionId) {
		return this.getSessionState(sessionId).consecutiveFailures;
	}
	setSessionOverride(sessionId, override) {
		const state = this.getSessionState(sessionId);
		state.override = override ? { ...override } : void 0;
	}
	getSessionOverride(sessionId) {
		return this.getSessionState(sessionId).override;
	}
	clearSessionOverride(sessionId) {
		const state = this.getSessionState(sessionId);
		state.override = void 0;
	}
	getTurnExpertCalls(sessionId, turn) {
		return this.getSessionState(sessionId).turnExpertCount.get(turn) ?? 0;
	}
	reserveTurnExpertCall(sessionId, turn, limit) {
		const state = this.getSessionState(sessionId);
		if ((state.turnExpertCount.get(turn) ?? 0) >= limit) return false;
		this.incrementTurnExpertCalls(state, turn);
		return true;
	}
	incrementTurnExpertCalls(state, turn) {
		const count = state.turnExpertCount.get(turn) ?? 0;
		state.turnExpertCount.delete(turn);
		state.turnExpertCount.set(turn, count + 1);
		if (state.turnExpertCount.size > MAX_TRACKED_TURNS) {
			const oldest = state.turnExpertCount.keys().next();
			if (!oldest.done) state.turnExpertCount.delete(oldest.value);
		}
	}
	getDepth(sessionId) {
		return this.getSessionState(sessionId).currentDepth;
	}
	enterExpertCall(sessionId) {
		const state = this.getSessionState(sessionId);
		state.currentDepth++;
	}
	exitExpertCall(sessionId) {
		const state = this.getSessionState(sessionId);
		state.currentDepth = Math.max(0, state.currentDepth - 1);
	}
	setManualExpertArmed(sessionId, armed) {
		const state = this.getSessionState(sessionId);
		state.manualExpertArmed = armed;
	}
	isManualExpertArmed(sessionId) {
		return this.getSessionState(sessionId).manualExpertArmed;
	}
	getSessionMetrics(sessionId) {
		const state = this.getSessionState(sessionId);
		const totalCalls = state.executorCalls + state.expertCalls;
		const estimatedSavingsPercent = totalCalls > 0 ? Math.min(99, Math.round(state.executorCalls / totalCalls * 100)) : 0;
		return {
			controllerCalls: state.expertCalls,
			subagentCalls: state.executorCalls,
			executorCalls: state.executorCalls,
			expertCalls: state.expertCalls,
			controllerTokens: { ...state.expertTokens },
			subagentTokens: { ...state.executorTokens },
			executorTokens: { ...state.executorTokens },
			expertTokens: { ...state.expertTokens },
			inputTokens: state.expertTokens.inputTokens + state.executorTokens.inputTokens,
			outputTokens: state.expertTokens.outputTokens + state.executorTokens.outputTokens,
			manualExpertArmed: state.manualExpertArmed,
			consecutiveFailures: state.consecutiveFailures,
			consultationsCount: state.consultations.length,
			estimatedSavingsPercent
		};
	}
	getGlobalMetrics() {
		return {
			controllerCalls: this.globalExpertCalls,
			subagentCalls: this.globalExecutorCalls,
			executorCalls: this.globalExecutorCalls,
			expertCalls: this.globalExpertCalls,
			activeSessions: this.sessions.size
		};
	}
	resetAll() {
		this.sessions.clear();
		this.globalExecutorCalls = 0;
		this.globalExpertCalls = 0;
	}
};
const valueModeState = new ValueModeStateManager();
//#endregion
//#region src/core/session-controls.ts
const VALUE_MODE_STATUS_TOOL = "value_mode_status";
const VALUE_MODE_SET_SESSION_TOOL = "value_mode_set_session";
const strategies = [
	"saver",
	"balanced",
	"powerful"
];
const count = {
	type: "integer",
	required: true
};
const statusSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		selected: {
			type: "boolean",
			required: true
		},
		enabled: {
			type: "boolean",
			required: true
		},
		configured: {
			type: "boolean",
			required: true
		},
		hasSessionOverride: {
			type: "boolean",
			required: true
		},
		strategy: {
			type: "string",
			enum: strategies,
			required: true
		},
		usage: {
			type: "object",
			required: true,
			additionalProperties: false,
			properties: {
				inputTokens: count,
				outputTokens: count,
				reportedMessages: count,
				messagesWithoutUsage: count,
				coverage: {
					type: "string",
					enum: ["committed-since-open"],
					required: true
				}
			}
		},
		latestDelegatedCost: {
			type: "object",
			additionalProperties: false,
			properties: {
				coverage: {
					type: "string",
					enum: ["latest-delegated-task"],
					required: true
				},
				source: {
					type: "string",
					enum: ["configured-route-estimate"],
					required: true
				},
				requestCount: count,
				pricedRequests: count,
				unknownRequests: count,
				estimates: {
					type: "array",
					required: true,
					items: {
						type: "object",
						additionalProperties: false,
						properties: {
							currency: {
								type: "string",
								required: true
							},
							amount: {
								type: "string",
								required: true
							}
						}
					}
				}
			}
		}
	}
};
function isCount(value) {
	return Number.isSafeInteger(value) && value >= 0;
}
function createSessionUsage() {
	const totals = /* @__PURE__ */ new WeakMap();
	const empty = {
		inputTokens: 0,
		outputTokens: 0,
		reportedMessages: 0,
		messagesWithoutUsage: 0,
		coverage: "committed-since-open"
	};
	return {
		record(session, usage) {
			const total = totals.get(session) ?? { ...empty };
			const input = usage === void 0 ? [] : [
				usage.inputTokens,
				usage.cacheReadTokens ?? 0,
				usage.cacheWriteTokens ?? 0
			];
			const reportedInput = input.reduce((sum, value) => sum + value, 0);
			if (usage && input.every(isCount) && isCount(usage.outputTokens) && isCount(total.inputTokens + reportedInput) && isCount(total.outputTokens + usage.outputTokens)) {
				total.inputTokens += reportedInput;
				total.outputTokens += usage.outputTokens;
				total.reportedMessages++;
			} else total.messagesWithoutUsage++;
			totals.set(session, total);
		},
		read(session) {
			return { ...totals.get(session) ?? empty };
		}
	};
}
/** An ID can be reused when a host closes and reopens the same conversation. */
function isLiveSession(ctx, session) {
	return ctx.get("sessions", false)?.get?.(session.id) === session;
}
function requireOwner(ctx, exec) {
	exec.signal.throwIfAborted();
	const registry = ctx.get("userScope", false);
	const desktop = registry?.desktopScope();
	const scope = registry?.currentScope() ?? desktop;
	const agent = exec.agent;
	const session = agent?.session;
	if (!registry || !agent || !session || session.header.origin === "subagent" || !isLiveSession(ctx, session) || scope?.source !== "desktop" || desktop?.principalId !== scope.principalId || !registry.canAccess(scope, {
		kind: "session",
		sessionId: session.id
	}).allowed || !registry.visibleSessions(scope).some((entry) => entry.sessionId === session.id && entry.createdByPrincipalId === scope.principalId)) throw new Error("Value Mode controls require the local owner of the current live conversation.");
	return agent;
}
function createSessionControlTools(ctx, source) {
	function status(agent) {
		const override = valueModeState.getSessionOverride(agent.session.id);
		const config = resolveSessionConfig(source.config(), override);
		const defaultExpert = source.defaultExpert();
		const { enabled, strategy } = resolveResolvedConfig(config, defaultExpert);
		return {
			selected: source.selected(agent),
			enabled,
			strategy,
			configured: isConfigured(config, defaultExpert),
			hasSessionOverride: override !== void 0,
			usage: source.usage(agent.session)
		};
	}
	return [defineTool({
		name: VALUE_MODE_STATUS_TOOL,
		description: "When asked, report Value Mode settings and provider-reported tokens on committed assistant messages in the local conversation since it opened in this host. Input includes reported cache reads and writes. When available, report the latest delegated task separately, with costs labeled as estimates using configured rates and unknown requests shown as unknown.",
		parameters: {},
		output: {
			schema: statusSchema,
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		presentCall: () => ({
			card: "generic",
			title: "Read Value Mode session status",
			kind: "read"
		}),
		async execute(_args, exec) {
			const agent = requireOwner(ctx, exec);
			const result = status(agent);
			const delegated = source.latestDelegatedCost?.(agent.id);
			if (!delegated) return result;
			const { requestCount, pricedRequests, unknownRequests, estimates } = delegated;
			return {
				...result,
				latestDelegatedCost: {
					coverage: "latest-delegated-task",
					source: "configured-route-estimate",
					requestCount,
					pricedRequests,
					unknownRequests,
					estimates: [...estimates]
				}
			};
		}
	}), defineTool({
		name: VALUE_MODE_SET_SESSION_TOOL,
		description: "Only when the user explicitly asks, request one-time approval to enable or disable Value Mode or change its routing strategy in the current local conversation. The Value Mode preset must already be selected. The setting expires when this live session closes and does not affect global settings.",
		parameters: {
			enabled: {
				type: "boolean",
				description: "Enable or disable Value Mode for this session."
			},
			strategy: {
				type: "string",
				enum: strategies,
				description: "Routing strategy for this session."
			}
		},
		output: {
			schema: statusSchema,
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		presentCall: (args) => ({
			card: "generic",
			title: "Change Value Mode for this conversation",
			rawInput: args
		}),
		async execute({ enabled, strategy }, exec) {
			const agent = requireOwner(ctx, exec);
			if (!source.selected(agent)) throw new Error("Select Value Mode for this conversation before changing its settings.");
			if (enabled === void 0 && strategy === void 0) throw new Error("Provide a Value Mode enabled state or strategy.");
			const sessionId = agent.session.id;
			const previous = valueModeState.getSessionOverride(sessionId);
			const current = status(agent);
			if ((enabled === void 0 || enabled === current.enabled) && (strategy === void 0 || strategy === current.strategy)) return current;
			const approval = ctx.get("approval", false);
			const en = [
				"Apply to this conversation until it closes",
				enabled === void 0 ? void 0 : enabled ? "Enable Value Mode" : "Disable Value Mode",
				strategy && "Strategy " + strategy
			].filter(Boolean).join("\n");
			const zh = [
				"仅应用到当前会话，关闭会话后失效",
				enabled === void 0 ? void 0 : enabled ? "开启性价比模式" : "关闭性价比模式",
				strategy && "策略 " + {
					saver: "更省",
					balanced: "平衡",
					powerful: "更强"
				}[strategy]
			].filter(Boolean).join("\n");
			if (await approval?.request({
				agent,
				callId: exec.callId,
				toolName: "value_mode_set_session",
				reason: en,
				displayReason: {
					en,
					zh,
					"zh-CN": zh
				},
				signal: exec.signal
			}) !== "allowed-once") throw new Error("The Value Mode change was not approved.");
			requireOwner(ctx, exec);
			if (!source.selected(agent) || valueModeState.getSessionOverride(sessionId) !== previous) throw new Error("Value Mode settings changed while approval was open. Review the current state before retrying.");
			valueModeState.setSessionOverride(sessionId, {
				...previous,
				...enabled === void 0 ? {} : { enabled },
				...strategy === void 0 ? {} : { strategy }
			});
			return status(agent);
		}
	})];
}
//#endregion
//#region src/core/expert.ts
function readDefaultExpert$1(ctx) {
	const service = ctx.agentDefaultModel;
	try {
		const selection = service?.currentSelection?.();
		return isCompleteModelRoute(selection) ? { ...selection } : void 0;
	} catch {
		return;
	}
}
function consultExpertCallView(args) {
	return {
		card: "generic",
		title: `兼容专家咨询 · ${{
			architecture: "架构分析 (Architecture)",
			plan: "方案规划 (Plan)",
			debug: "疑难排查 (Debug)",
			review: "代码审查 (Review)"
		}[args.purpose] || args.purpose}`,
		kind: "read",
		rawInput: args
	};
}
const expertSectionHeadings = [
	["rootCause", /^(?:Root Cause|根因|原因分析|Problem Analysis)/iu],
	["recommendation", /^(?:Recommendations?|建议|解决方案|Proposed Solution)/iu],
	["risks", /^(?:Risks?|风险|注意事项|Tradeoffs?)/iu],
	["verification", /^(?:Verification|验证|测试建议|Validation)/iu],
	["reviewFindings", /^(?:Review Findings|审查意见|审查结论|Code Review)/iu]
];
function readExpertSections(text) {
	const sections = {};
	let fence;
	let active;
	for (const marker of text.matchAll(/^ {0,3}(`{3,}|~{3,}|#{1,6}(?=[\t ]|$))([^\r\n]*)/gmu)) {
		const [, prefix, remainder] = marker;
		if (fence !== void 0) {
			if (prefix[0] === fence[0] && prefix.length >= fence.length && remainder.trim() === "") fence = void 0;
			continue;
		}
		if (prefix[0] !== "#") {
			fence = prefix;
			continue;
		}
		if (active && prefix.length > active.level) continue;
		if (active) sections[active.key] = text.slice(active.start, marker.index).trim();
		const title = remainder.trim();
		const key = expertSectionHeadings.find(([, label]) => label.test(title))?.[0];
		active = key !== void 0 && sections[key] === void 0 ? {
			key,
			start: marker.index,
			level: prefix.length
		} : void 0;
	}
	if (active) sections[active.key] = text.slice(active.start).trim();
	return sections;
}
function parseExpertResponse(rawText, purpose) {
	const clean = rawText.trim();
	if (!clean) return {
		summary: "专家未返回有效文本",
		recommendation: "请由主力模型继续尝试或检查专家模型配置。"
	};
	const sections = readExpertSections(rawText);
	return {
		summary: clean.length > 500 ? clean.slice(0, 500) + "..." : clean,
		...sections,
		recommendation: sections.recommendation ?? clean,
		...purpose === "review" && sections.reviewFindings === void 0 ? { reviewFindings: clean } : {}
	};
}
function createConsultExpertTool(ctx, getConfig, getTurn = () => void 0) {
	return defineTool({
		name: "consult_expert",
		description: "Legacy compatibility tool for integrations that still request a bounded expert consultation. Normal Value Mode routing already uses the expert model as the top-level controller and the executor model for delegated child agents; do not call this tool for ordinary routing. The consultant does not execute tools. Provide a concise, bounded brief of facts, critical code snippets, and specific questions in `context`.",
		parameters: {
			purpose: {
				type: "string",
				required: true,
				enum: [
					"architecture",
					"plan",
					"debug",
					"review"
				],
				description: "The explicit purpose of the expert consultation: architecture, plan, debug, or review."
			},
			question: {
				type: "string",
				required: true,
				description: "The exact question or analytical problem for the expert to solve."
			},
			context: {
				type: "string",
				required: true,
				description: "A compact Expert Brief containing only relevant facts, key errors, constraints, and necessary code snippets (bounded size)."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					success: {
						type: "boolean",
						required: true
					},
					purpose: {
						type: "string",
						required: true
					},
					summary: {
						type: "string",
						required: true
					},
					recommendation: {
						type: "string",
						required: true
					},
					rootCause: { type: "string" },
					risks: { type: "string" },
					verification: { type: "string" },
					reviewFindings: { type: "string" },
					model: {
						type: "string",
						required: true
					},
					fallbackNote: { type: "string" }
				}
			},
			render: (_args, value) => {
				const val = value;
				const lines = [`**兼容专家咨询结论 (${val.model})**`, ""];
				if (val.fallbackNote) lines.push(`> 提示: ${val.fallbackNote}`, "");
				lines.push(val.summary);
				if (val.rootCause) lines.push("", "---", "**根因分析:**", val.rootCause);
				if (val.recommendation && val.recommendation !== val.summary) lines.push("", "---", "**方案建议:**", val.recommendation);
				if (val.risks) lines.push("", "---", "**风险评估:**", val.risks);
				if (val.verification) lines.push("", "---", "**验证建议:**", val.verification);
				return [{
					type: "text",
					text: lines.join("\n")
				}];
			}
		},
		presentCall: consultExpertCallView,
		async execute(rawArgs, exec) {
			const args = rawArgs;
			const globalConfig = getConfig();
			const legacySessionId = exec?.sessionId;
			const session = exec?.agent?.session;
			const sessionId = session?.id ?? (legacySessionId || "default");
			const signal = exec.signal;
			const effectiveConfig = resolveEffectiveConfig(resolveSessionConfig(globalConfig, valueModeState.getSessionOverride(sessionId)), readDefaultExpert$1(ctx));
			const resolved = resolveResolvedConfig(effectiveConfig);
			if (!isEffectivelyActive(effectiveConfig)) return {
				success: false,
				purpose: args.purpose,
				summary: "性价比模式未开启或专家模型未配置完整。",
				recommendation: "请由主力模型直接进行分析与实现。",
				model: "none",
				fallbackNote: "Value Mode is not active or missing expert configuration."
			};
			const cancelledResult = () => ({
				success: false,
				purpose: args.purpose,
				summary: "专家模型咨询已取消。",
				recommendation: "",
				model: resolved.expert.provider + "/" + resolved.expert.model,
				fallbackNote: "Expert call cancelled."
			});
			if (signal?.aborted) return cancelledResult();
			if (valueModeState.getDepth(sessionId) >= resolved.maxDepth) return {
				success: false,
				purpose: args.purpose,
				summary: "已达到专家调用最大递归深度，禁止嵌套调用专家。",
				recommendation: "由当前模型直接执行，避免循环递归调用。",
				model: resolved.expert.model || "expert",
				fallbackNote: `Maximum consultation depth (${resolved.maxDepth}) reached.`
			};
			const turn = session === void 0 ? void 0 : getTurn(session);
			if (turn !== void 0 && !valueModeState.reserveTurnExpertCall(sessionId, turn, resolved.maxExpertCallsPerTurn)) return {
				success: false,
				purpose: args.purpose,
				summary: "已达到本轮的专家咨询次数上限。",
				recommendation: "请由当前模型根据现有上下文继续。",
				model: `${resolved.expert.provider}/${resolved.expert.model}`,
				fallbackNote: `Expert call limit (${resolved.maxExpertCallsPerTurn}) for this turn reached.`
			};
			let boundedContext = args.context ?? "";
			if (boundedContext.length > resolved.maxContextChars) boundedContext = boundedContext.slice(0, resolved.maxContextChars) + `\n\n[Context truncated: exceeded maxContextChars limit of ${resolved.maxContextChars}]`;
			const expertProvider = resolved.expert.provider;
			const expertModel = resolved.expert.model;
			const generateOptions = {
				provider: expertProvider,
				model: expertModel,
				system: buildExpertSystemPrompt(args.purpose),
				messages: [createUserMessage({
					content: [{
						type: "text",
						text: `[Expert Consultation Request]\nPurpose: ${args.purpose}\nQuestion: ${args.question}\n\n[Expert Brief Context]\n${boundedContext}`
					}],
					source: { kind: "user" }
				})],
				maxTokens: resolved.maxOutputTokens,
				signal
			};
			valueModeState.enterExpertCall(sessionId);
			const startTime = Date.now();
			let fullText = "";
			let usage;
			let terminalFailure;
			let started = false;
			let counted = false;
			const cancellation = Promise.withResolvers();
			const onAbort = () => cancellation.resolve();
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				const stream = ctx.llm.stream(generateOptions);
				started = true;
				const consume = async () => {
					for await (const chunk of stream) {
						if (signal?.aborted) {
							if (!usage && chunk.type === "usage" && hasReportedUsage(chunk.usage)) {
								if (!counted) usage = { ...chunk.usage };
								else if (session && ctx.fiber.uid !== null && isLiveSession(ctx, session)) valueModeState.recordRouteUsage(session.id, "main", chunk.usage);
							}
							return;
						}
						if (chunk.type === "text-delta") fullText += chunk.text;
						else if (chunk.type === "usage" && hasReportedUsage(chunk.usage)) usage = { ...chunk.usage };
						else if (chunk.type === "finish" && (chunk.reason.kind === "error" || chunk.reason.kind === "aborted")) terminalFailure = chunk.reason;
					}
				};
				await Promise.race([consume(), cancellation.promise]);
				if (terminalFailure?.kind === "aborted" || signal?.aborted) return cancelledResult();
				if (terminalFailure !== void 0) {
					const { code } = terminalFailure.failure;
					const suffix = /^[A-Z0-9_]{1,64}$/u.test(code) ? " (" + code + ")" : "";
					throw new Error("Expert provider ended the response with an error" + suffix);
				}
				if (fullText.trim() === "") throw new Error("Expert model returned no text");
				const durationMs = Date.now() - startTime;
				const parsed = parseExpertResponse(fullText, args.purpose);
				valueModeState.recordConsultation(sessionId, {
					purpose: args.purpose,
					question: args.question,
					summary: parsed.summary,
					tokens: {
						inputTokens: usage?.inputTokens ?? 0,
						outputTokens: usage?.outputTokens ?? 0
					},
					durationMs
				});
				return {
					success: true,
					purpose: args.purpose,
					...parsed,
					model: `${expertProvider}/${expertModel}`
				};
			} catch (err) {
				if (terminalFailure?.kind === "aborted" || signal?.aborted) return cancelledResult();
				const errorMessage = err instanceof Error ? err.message : String(err);
				return {
					success: false,
					purpose: args.purpose,
					summary: `专家模型咨询失败: ${errorMessage}`,
					recommendation: "专家服务暂时不可用，本次请由主力模型直接根据现有上下文继续完成任务。",
					model: `${expertProvider}/${expertModel}`,
					fallbackNote: `Expert call failed: ${errorMessage}. Falling back to primary executor.`
				};
			} finally {
				signal?.removeEventListener("abort", onAbort);
				if (started) {
					valueModeState.recordExpertCall(sessionId, void 0, usage);
					counted = true;
				}
				valueModeState.exitExpertCall(sessionId);
			}
		}
	});
}
//#endregion
//#region src/subagent-budget.ts
const VALUE_MODE_SUBAGENT_REQUEST_LIMIT = "VALUE_MODE_SUBAGENT_REQUEST_LIMIT";
const VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE = "VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE";
function isSubagentBudgetDenial(reason) {
	return (reason.kind === "error" || reason.kind === "aborted") && (reason.failure.code === "VALUE_MODE_SUBAGENT_REQUEST_LIMIT" || reason.failure.code === "VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE");
}
const SPAWN_TOOLS = /* @__PURE__ */ new Set([
	"subagent",
	"subagent_fork",
	"spawn_teammate",
	"spawn_teammate_role"
]);
const unavailableBudget = Symbol("unavailable budget");
const unavailableFailure = {
	code: VALUE_MODE_SUBAGENT_BUDGET_UNAVAILABLE,
	message: "Value Mode could not verify the shared allowance for this delegated request."
};
function cancelledRequest() {
	return {
		type: "finish",
		reason: {
			kind: "aborted",
			failure: {
				code: "ABORTED",
				message: "The delegated model request was cancelled."
			}
		}
	};
}
function exhaustedFailure(limit) {
	return {
		code: VALUE_MODE_SUBAGENT_REQUEST_LIMIT,
		message: `Value Mode's shared subagent model request limit (${limit}) has been reached for this user task.`
	};
}
function finishOutcome(reason) {
	if (reason.kind === "aborted") return "cancelled";
	if (reason.kind === "error") return "failed";
	return reason.kind === "max-tokens" ? "truncated" : "completed";
}
function relayParent(agent, message) {
	const { origin, parentSession } = agent.session.header;
	const source = message.source;
	if (origin === "subagent" && parentSession !== void 0 && parentSession !== agent.id && source.kind === "agent-message" && source.form === "relay" && source.senderSessionId === parentSession) return parentSession;
}
/** Share a user's task allowance across local delegated work and Host restarts. */
function installSubagentRequestBudget(ctx, limitForController, resolveLedger, onBlocked, flushController, tariffForRequest) {
	const turns = /* @__PURE__ */ new WeakMap();
	const latestControllerBudgets = /* @__PURE__ */ new WeakMap();
	const queued = /* @__PURE__ */ new WeakMap();
	const toolOrigin = new AsyncLocalStorage();
	ctx.effect(() => () => toolOrigin.disable());
	function currentBudget(agent) {
		const turn = turns.get(agent.session);
		if (!turn?.signal?.aborted) return turn?.budget;
	}
	function restoreControllerBudget(agent, turn) {
		const saved = latestControllerBudgets.get(agent.session);
		if (saved === unavailableBudget || saved === null) return saved ?? void 0;
		try {
			const current = resolveLedger(false)?.currentTask(agent.id);
			if (current !== void 0) return current.turn < turn ? current : unavailableBudget;
			if (saved !== void 0) return unavailableBudget;
		} catch {
			if (saved !== void 0 || limitForController(agent) !== void 0) return unavailableBudget;
		}
	}
	ctx.on("agent/pre-step", async ({ agent, turn, step, messages, signal }, next) => {
		const session = agent.session;
		const active = turns.get(session);
		if (active?.number === turn) {
			if (active.step !== step) active.nextAttempt = 0;
			active.step = step;
			active.signal = signal;
			return next();
		}
		if (session.header.origin === "subagent" || signal.aborted) return next();
		const decision = await next();
		if (decision.kind !== "enter" || signal.aborted) return decision;
		const input = messages.find((message) => message.source.kind === "user" && decision.messages.some((admitted) => admitted.id === message.id && admitted.source.kind === "user"));
		let budget;
		if (input === void 0) budget = restoreControllerBudget(agent, turn);
		else {
			const limit = limitForController(agent);
			try {
				const ledger = resolveLedger(limit !== void 0);
				if (ledger && (limit !== void 0 || ledger.currentTask(agent.id) !== void 0)) {
					await flushController?.(session);
					if (signal.aborted) return decision;
					budget = ledger.openTask(agent.id, turn, input.id, limit);
				}
				if (limit !== void 0 && budget === void 0) budget = unavailableBudget;
			} catch {
				if (limit !== void 0) budget = unavailableBudget;
			}
			latestControllerBudgets.set(session, budget ?? null);
		}
		turns.set(session, {
			number: turn,
			step,
			nextAttempt: 0,
			budget,
			signal
		});
		return decision;
	});
	ctx.on("tools/execute", async ({ agent }, next) => agent === void 0 ? next() : toolOrigin.run({
		agent,
		budget: currentBudget(agent)
	}, next));
	ctx.on("agent/inbox/inserted", ({ agent, message }) => {
		const parentId = relayParent(agent, message);
		if (parentId === void 0) return;
		const parent = ctx.agents.get(parentId);
		if (parent === void 0) return;
		const origin = toolOrigin.getStore();
		let budget = origin?.agent === parent ? origin.budget : currentBudget(parent);
		if (budget !== void 0 && budget !== unavailableBudget) try {
			const ledger = resolveLedger(false);
			if (!ledger) budget = unavailableBudget;
			else {
				ledger.bindRelay(agent.id, message.id, parentId, budget);
				budget = ledger.readRelay(agent.id, message.id, parentId) ?? unavailableBudget;
			}
		} catch {
			budget = unavailableBudget;
		}
		let pending = queued.get(agent.session);
		if (pending === void 0) {
			pending = /* @__PURE__ */ new Map();
			queued.set(agent.session, pending);
		}
		pending.set(message.id, budget ?? null);
	});
	function restoreRelayBudget(agent, message) {
		const parentId = relayParent(agent, message);
		if (parentId === void 0) return void 0;
		const parent = ctx.agents.get(parentId);
		const managed = parent !== void 0 && currentBudget(parent) !== void 0;
		try {
			const ledger = resolveLedger(false);
			const bound = ledger?.readRelay(agent.id, message.id, parentId);
			if (bound !== void 0) return bound;
			if (managed || ledger?.currentTask(parentId) !== void 0) return unavailableBudget;
		} catch {
			if (managed || limitForController(agent) !== void 0) return unavailableBudget;
		}
	}
	ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => {
		const session = agent.session;
		const pending = queued.get(session);
		const cached = pending?.get(message.id);
		if (pending?.delete(message.id) && pending.size === 0) queued.delete(session);
		if (turns.get(session)?.number === turn) return;
		const budget = cached === void 0 ? restoreRelayBudget(agent, message) : cached ?? void 0;
		if (budget !== void 0) turns.set(session, {
			number: turn,
			step: 0,
			nextAttempt: 0,
			budget,
			relayId: message.id
		});
	});
	ctx.on("agent/inbox/discarded", ({ agent, message }) => {
		const pending = queued.get(agent.session);
		if (pending?.delete(message.id) && pending.size === 0) queued.delete(agent.session);
	});
	ctx.on("session/event", (session, event) => {
		if (event.type === "turn/end" && turns.get(session)?.number === event.data.turn) turns.delete(session);
	});
	function release(session) {
		turns.delete(session);
		latestControllerBudgets.delete(session);
		queued.delete(session);
	}
	ctx.on("agent/disposed", ({ agent }) => release(agent.session));
	ctx.on("session/disposed", release);
	ctx.on("tools/pre-execute", async ({ agent, name, signal }, next) => {
		if (agent === void 0 || signal.aborted || !SPAWN_TOOLS.has(name)) return next();
		const budget = currentBudget(agent);
		if (budget === void 0) return next();
		let failure = unavailableFailure;
		if (budget !== unavailableBudget) try {
			const ledger = resolveLedger(false);
			if (ledger) {
				if (ledger.remaining(budget) > 0) return next();
				failure = exhaustedFailure(budget.limit);
			}
		} catch {}
		return {
			kind: "deny",
			reason: `${failure.code}: ${failure.message}`,
			info: {
				name: "ValueModeSubagentBudget",
				code: failure.code
			}
		};
	}, { prepend: true });
	ctx.on("llm/stream", async function* (request, next) {
		const { sessionId, signal, purpose } = request;
		const agent = sessionId === void 0 ? void 0 : ctx.agents.get(sessionId);
		const turn = agent?.session.header.origin === "subagent" ? turns.get(agent.session) : void 0;
		if (purpose !== void 0 || signal === void 0 || turn?.signal !== signal || turn.budget === void 0 || turn.relayId === void 0 || sessionId === void 0) {
			yield* next();
			return;
		}
		if (signal.aborted) {
			yield cancelledRequest();
			return;
		}
		const budget = turn.budget;
		const id = createHash("sha256").update(JSON.stringify([
			sessionId,
			turn.relayId,
			turn.number,
			turn.step,
			turn.nextAttempt++
		])).digest("hex");
		let ledger;
		let failure = unavailableFailure;
		if (budget !== unavailableBudget) try {
			ledger = resolveLedger(false);
			const tariff = tariffForRequest?.(request.provider, request.model);
			const admission = ledger?.admit(budget, {
				id,
				childId: sessionId,
				workerTurn: turn.number,
				step: turn.step,
				provider: request.provider,
				model: request.model,
				...tariff === void 0 ? {} : { tariff }
			});
			if (admission === "admitted") failure = void 0;
			else if (admission === "exhausted") failure = exhaustedFailure(budget.limit);
		} catch {}
		if (failure !== void 0 || ledger === void 0 || budget === unavailableBudget) {
			yield {
				type: "finish",
				reason: {
					kind: "error",
					failure: failure ?? unavailableFailure
				}
			};
			return;
		}
		const admittedLedger = ledger;
		const admittedBudget = budget;
		let usage;
		let terminal;
		let savedUsage = false;
		function settle(outcome) {
			if (terminal && (savedUsage || !usage)) return;
			terminal ??= outcome;
			savedUsage = usage !== void 0;
			try {
				admittedLedger.settle(admittedBudget, id, terminal, usage);
			} catch {
				ctx.logger?.warn?.("Value Mode could not settle a delegated model request. Its admission remains counted.");
			}
		}
		function receive(item) {
			if (item.done || item.value.type !== "usage" || !hasReportedUsage(item.value.usage)) return;
			usage = { ...item.value.usage };
			if (signal?.aborted) settle("cancelled");
		}
		let interrupt;
		const wait = (pending) => {
			const demand = Promise.withResolvers();
			interrupt = () => demand.resolve(void 0);
			if (signal.aborted) interrupt();
			pending.then(demand.resolve, demand.reject);
			return demand.promise;
		};
		const onAbort = () => {
			settle("cancelled");
			interrupt?.();
		};
		signal.addEventListener("abort", onAbort, { once: true });
		let unfinished = "cancelled";
		let iterator;
		let finished = false;
		try {
			iterator = next()[Symbol.asyncIterator]();
			while (!signal.aborted) {
				const pending = iterator.next();
				const item = await wait(pending);
				interrupt = void 0;
				if (!item) {
					pending.then(receive).catch(() => {});
					break;
				}
				receive(item);
				if (signal.aborted) break;
				if (item.done) {
					iterator = void 0;
					unfinished = "failed";
					return;
				}
				if (item.value.type === "finish") {
					finished = true;
					settle(finishOutcome(item.value.reason));
				}
				yield item.value;
			}
			if (!finished) yield cancelledRequest();
		} catch (error) {
			unfinished = "failed";
			throw error;
		} finally {
			settle(signal.aborted ? "cancelled" : unfinished);
			try {
				const close = iterator?.return?.bind(iterator);
				if (close) await wait(Promise.resolve().then(() => close()));
			} finally {
				signal.removeEventListener("abort", onAbort);
			}
		}
	}, { global: true });
	ctx.on("agent/request-finish", async (attempt, next) => {
		if (!isSubagentBudgetDenial(attempt.reason)) return next();
		onBlocked?.(attempt);
	}, { prepend: true });
}
//#endregion
//#region src/core/request-tariff.ts
const RATE_FRACTION_DIGITS = 6;
function isRouteId(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function isRate(value) {
	return typeof value === "string" && /^[0-9]+(?:\.[0-9]{1,6})?$/u.test(value);
}
function parseRequestTariff(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const { provider, model, currency, uncachedInputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion, reasoningPerMillion } = value;
	if (!isRouteId(provider) || !isRouteId(model) || typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency) || !isRate(uncachedInputPerMillion) || !isRate(cacheReadPerMillion) || !isRate(cacheWritePerMillion) || !isRate(outputPerMillion) || reasoningPerMillion !== void 0 && !isRate(reasoningPerMillion)) return void 0;
	return Object.freeze({
		provider,
		model,
		currency,
		uncachedInputPerMillion,
		cacheReadPerMillion,
		cacheWritePerMillion,
		outputPerMillion,
		...reasoningPerMillion === void 0 ? {} : { reasoningPerMillion }
	});
}
function resolveRequestTariff(tariffs, provider, model) {
	if (!Array.isArray(tariffs)) return void 0;
	const matches = tariffs.filter((tariff) => tariff?.provider === provider && tariff?.model === model);
	return matches.length === 1 ? parseRequestTariff(matches[0]) : void 0;
}
function tokenCount$1(value, fallback) {
	if (value === void 0) return fallback;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return void 0;
	return BigInt(value);
}
function rateInMicrounits(rate) {
	const [whole, fraction = ""] = rate.split(".");
	return BigInt(whole + fraction.padEnd(RATE_FRACTION_DIGITS, "0"));
}
/** Return exact 10^-12 currency units when each billable bucket is known. */
function estimateRequestCost(usage, rate) {
	const tariff = parseRequestTariff(rate);
	if (!usage || !tariff) return void 0;
	const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens } = usage;
	if (totalTokens === void 0 && (cacheReadTokens === void 0 || cacheWriteTokens === void 0)) return void 0;
	const input = tokenCount$1(inputTokens);
	const read = tokenCount$1(cacheReadTokens, 0n);
	const write = tokenCount$1(cacheWriteTokens, 0n);
	const output = tokenCount$1(outputTokens);
	const reasoning = tokenCount$1(reasoningTokens, 0n);
	if (input === void 0 || read === void 0 || write === void 0 || output === void 0 || reasoning === void 0 || reasoning > output) return void 0;
	const counted = input + read + write + output;
	if (counted === 0n || totalTokens !== void 0 && tokenCount$1(totalTokens) !== counted) return void 0;
	const outputRate = rateInMicrounits(tariff.outputPerMillion);
	const reasoningRate = tariff.reasoningPerMillion === void 0 ? outputRate : rateInMicrounits(tariff.reasoningPerMillion);
	if (output > 0n && reasoningRate !== outputRate && reasoningTokens === void 0) return void 0;
	return input * rateInMicrounits(tariff.uncachedInputPerMillion) + read * rateInMicrounits(tariff.cacheReadPerMillion) + write * rateInMicrounits(tariff.cacheWritePerMillion) + (output - reasoning) * outputRate + reasoning * reasoningRate;
}
function formatRequestCost(units) {
	const negative = units < 0n;
	const digits = (negative ? -units : units).toString().padStart(13, "0");
	const whole = digits.slice(0, -12);
	const fraction = digits.slice(-12).replace(/0+$/u, "");
	const sign = negative ? "-" : "";
	return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}
//#endregion
//#region src/private-sqlite.ts
const require = createRequire(import.meta.url);
function missing(error) {
	return error?.code === "ENOENT";
}
function verifyDatabaseFiles(path) {
	let existing = false;
	for (const suffix of [
		"",
		"-journal",
		"-wal",
		"-shm"
	]) try {
		const stat = lstatSync(path + suffix);
		if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid local database file");
		if (!suffix) existing = true;
	} catch (error) {
		if (!missing(error)) throw error;
	}
	return existing;
}
function openPrivateSqlite(path) {
	const directory = dirname(path);
	mkdirSync(directory, {
		recursive: true,
		mode: 448
	});
	if (!lstatSync(directory).isDirectory()) throw new Error("Invalid local database directory");
	const file = join(realpathSync(directory), basename(path));
	if (!verifyDatabaseFiles(file)) {
		try {
			closeSync(openSync(file, "wx", 384));
		} catch (error) {
			if (error?.code !== "EEXIST") throw error;
		}
		verifyDatabaseFiles(file);
	}
	if (process.platform !== "win32") chmodSync(file, 384);
	const { DatabaseSync: Database } = require("node:sqlite");
	const db = new Database(file);
	try {
		if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Invalid local database");
		db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA cache_size = -1024");
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
function transaction(db, operation) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = operation();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
//#endregion
//#region src/subagent-budget-ledger.ts
function openSubagentBudgetLedger(path) {
	const db = openPrivateSqlite(path);
	try {
		transaction(db, () => {
			const version = db.prepare("PRAGMA user_version").get()?.user_version;
			if (version === 1) {
				const columns = db.prepare("PRAGMA table_info(subagent_budget_requests)").all().map((column) => column.name);
				if (!columns.includes("tariff_json")) db.exec("ALTER TABLE subagent_budget_requests ADD COLUMN tariff_json TEXT");
				if (!columns.includes("pricing_usage_valid")) db.exec("ALTER TABLE subagent_budget_requests ADD COLUMN pricing_usage_valid INTEGER CHECK (pricing_usage_valid = 1)");
				return;
			}
			if (version !== 0) throw new Error("Unsupported Value Mode budget database");
			db.exec(`
        CREATE TABLE subagent_budget_tasks (
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          turn INTEGER NOT NULL CHECK (turn >= 0),
          request_limit INTEGER CHECK (request_limit >= 0),
          PRIMARY KEY (controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_current (
          controller_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_relays (
          child_id TEXT NOT NULL,
          relay_id TEXT NOT NULL,
          parent_id TEXT NOT NULL,
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          PRIMARY KEY (child_id, relay_id),
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        CREATE TABLE subagent_budget_requests (
          controller_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          child_id TEXT NOT NULL,
          worker_turn INTEGER NOT NULL CHECK (worker_turn >= 0),
          step INTEGER NOT NULL CHECK (step >= 0),
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          outcome TEXT CHECK (outcome IN ('completed', 'truncated', 'failed', 'cancelled')),
          input_tokens INTEGER,
          output_tokens INTEGER,
          total_tokens INTEGER,
          cache_read_tokens INTEGER,
          cache_write_tokens INTEGER,
          reasoning_tokens INTEGER,
          tariff_json TEXT,
          pricing_usage_valid INTEGER CHECK (pricing_usage_valid = 1),
          PRIMARY KEY (controller_id, task_id, request_id),
          UNIQUE (request_id),
          FOREIGN KEY (controller_id, task_id) REFERENCES subagent_budget_tasks(controller_id, task_id)
        ) WITHOUT ROWID, STRICT;
        PRAGMA user_version = 1;
      `);
		});
		return prepareLedger(db);
	} catch (error) {
		db.close();
		throw error;
	}
}
function scopeFrom(row) {
	if (typeof row?.request_limit !== "number") return void 0;
	return {
		controllerId: String(row.controller_id),
		taskId: String(row.task_id),
		turn: Number(row.turn),
		limit: row.request_limit
	};
}
function tokenCount(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function tariffForRoute(value, provider, model) {
	const tariff = parseRequestTariff(value);
	if (tariff && tariff.provider === provider && tariff.model === model) return tariff;
}
function readTariff(row) {
	if (typeof row.tariff_json !== "string") return void 0;
	try {
		return tariffForRoute(JSON.parse(row.tariff_json), row.provider, row.model);
	} catch {
		return;
	}
}
function readTokens(value) {
	return typeof value === "number" ? value : void 0;
}
function summarizeCost(rows) {
	const totals = /* @__PURE__ */ new Map();
	let requestCount = 0;
	let pricedRequests = 0;
	for (const row of rows) {
		requestCount++;
		if (row.pricing_usage_valid !== 1) continue;
		const tariff = readTariff(row);
		const inputTokens = readTokens(row.input_tokens);
		const outputTokens = readTokens(row.output_tokens);
		if (!tariff || inputTokens === void 0 || outputTokens === void 0) continue;
		const amount = estimateRequestCost({
			inputTokens,
			outputTokens,
			totalTokens: readTokens(row.total_tokens),
			cacheReadTokens: readTokens(row.cache_read_tokens),
			cacheWriteTokens: readTokens(row.cache_write_tokens),
			reasoningTokens: readTokens(row.reasoning_tokens)
		}, tariff);
		if (amount === void 0) continue;
		pricedRequests++;
		totals.set(tariff.currency, (totals.get(tariff.currency) ?? 0n) + amount);
	}
	return {
		requestCount,
		pricedRequests,
		unknownRequests: requestCount - pricedRequests,
		estimates: [...totals].sort(([left], [right]) => left.localeCompare(right, "en")).map(([currency, amount]) => ({
			currency,
			amount: formatRequestCost(amount)
		}))
	};
}
function prepareLedger(db) {
	const findTask = db.prepare("SELECT * FROM subagent_budget_tasks WHERE controller_id = ? AND task_id = ?");
	const findCurrent = db.prepare(`
    SELECT task.* FROM subagent_budget_current AS current
    JOIN subagent_budget_tasks AS task USING (controller_id, task_id)
    WHERE current.controller_id = ?
  `);
	const insertTask = db.prepare(`
    INSERT INTO subagent_budget_tasks (controller_id, task_id, turn, request_limit) VALUES (?, ?, ?, ?)
  `);
	const setCurrent = db.prepare(`
    INSERT INTO subagent_budget_current (controller_id, task_id) VALUES (?, ?)
    ON CONFLICT(controller_id) DO UPDATE SET task_id = excluded.task_id
  `);
	const insertRelay = db.prepare(`
    INSERT INTO subagent_budget_relays (child_id, relay_id, parent_id, controller_id, task_id)
    SELECT ?, ?, ?, controller_id, task_id FROM subagent_budget_tasks
    WHERE controller_id = ? AND task_id = ? AND turn = ? AND request_limit = ?
    ON CONFLICT(child_id, relay_id) DO NOTHING
  `);
	const findRelay = db.prepare(`
    SELECT task.* FROM subagent_budget_relays AS relay
    JOIN subagent_budget_tasks AS task USING (controller_id, task_id)
    WHERE relay.child_id = ? AND relay.relay_id = ? AND relay.parent_id = ?
  `);
	const findCapacity = db.prepare(`
    SELECT task.request_limit - (
      SELECT count(*) FROM subagent_budget_requests AS request
      WHERE request.controller_id = task.controller_id AND request.task_id = task.task_id
    ) AS remaining
    FROM subagent_budget_tasks AS task
    WHERE task.controller_id = ? AND task.task_id = ? AND task.turn = ? AND task.request_limit = ?
  `);
	const hasRequest = db.prepare(`
    SELECT 1 FROM subagent_budget_requests WHERE request_id = ?
  `);
	const insertRequest = db.prepare(`
    INSERT INTO subagent_budget_requests (
      controller_id, task_id, request_id, child_id, worker_turn, step, provider, model, tariff_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
	const settleRequest = db.prepare(`
    UPDATE subagent_budget_requests
    SET outcome = coalesce(outcome, $outcome), input_tokens = $input, output_tokens = $output,
        total_tokens = $total, cache_read_tokens = $cacheRead, cache_write_tokens = $cacheWrite,
        reasoning_tokens = $reasoning, pricing_usage_valid = $pricingUsageValid
    WHERE controller_id = $controllerId AND task_id = $taskId AND request_id = $requestId
      AND (outcome IS NULL OR (input_tokens IS NULL AND $input IS NOT NULL))
  `);
	const requestCostColumns = `provider, model, tariff_json, input_tokens, output_tokens, total_tokens,
    cache_read_tokens, cache_write_tokens, reasoning_tokens, pricing_usage_valid`;
	const taskDelegatedRequests = db.prepare(`
    SELECT ${requestCostColumns} FROM subagent_budget_requests WHERE controller_id = ? AND task_id = ?
  `);
	const latestDelegatedRequests = db.prepare(`
    SELECT task_id, ${requestCostColumns}
    FROM subagent_budget_requests
    WHERE controller_id = $controllerId AND task_id = (
      SELECT task.task_id FROM subagent_budget_tasks AS task
      WHERE task.controller_id = $controllerId AND EXISTS (
        SELECT 1 FROM subagent_budget_requests AS request
        WHERE request.controller_id = task.controller_id AND request.task_id = task.task_id
      )
      ORDER BY task.turn DESC, task.task_id DESC LIMIT 1
    )
  `);
	const selectedDelegatedRequests = db.prepare(`
    SELECT ${requestCostColumns}
    FROM json_each(?) AS selected CROSS JOIN subagent_budget_requests AS request
    WHERE request.controller_id = selected.value
  `);
	return {
		openTask(controllerId, turn, taskId, limit) {
			return transaction(db, () => {
				const existing = findTask.get(controllerId, taskId);
				if (existing) return scopeFrom(existing);
				if (limit !== void 0 && !isSubagentRequestLimit(limit)) throw new RangeError("Invalid Value Mode budget limit");
				insertTask.run(controllerId, taskId, turn, limit ?? null);
				const current = findCurrent.get(controllerId);
				if (!current || turn > Number(current.turn)) setCurrent.run(controllerId, taskId);
				return limit === void 0 ? void 0 : {
					controllerId,
					taskId,
					turn,
					limit
				};
			});
		},
		currentTask(controllerId) {
			return scopeFrom(findCurrent.get(controllerId));
		},
		bindRelay(childId, relayId, parentId, task) {
			insertRelay.run(childId, relayId, parentId, task.controllerId, task.taskId, task.turn, task.limit);
		},
		readRelay(childId, relayId, parentId) {
			return scopeFrom(findRelay.get(childId, relayId, parentId));
		},
		remaining(task) {
			return Number(findCapacity.get(task.controllerId, task.taskId, task.turn, task.limit)?.remaining ?? 0);
		},
		admit(task, request) {
			return transaction(db, () => {
				const capacity = findCapacity.get(task.controllerId, task.taskId, task.turn, task.limit);
				if (!capacity) return "exhausted";
				if (hasRequest.get(request.id)) return "replayed";
				if (Number(capacity.remaining) <= 0) return "exhausted";
				const tariff = tariffForRoute(request.tariff, request.provider, request.model);
				insertRequest.run(task.controllerId, task.taskId, request.id, request.childId, request.workerTurn, request.step, request.provider, request.model, tariff ? JSON.stringify(tariff) : null);
				return "admitted";
			});
		},
		settle(task, requestId, outcome, usage) {
			const input = tokenCount(usage?.inputTokens);
			const output = tokenCount(usage?.outputTokens);
			const knownUsage = input === null || output === null ? void 0 : usage;
			const optionalCounts = [
				knownUsage?.totalTokens,
				knownUsage?.cacheReadTokens,
				knownUsage?.cacheWriteTokens,
				knownUsage?.reasoningTokens
			];
			const pricingUsageValid = knownUsage !== void 0 && optionalCounts.every((count) => count === void 0 || tokenCount(count) !== null);
			settleRequest.run({
				$controllerId: task.controllerId,
				$taskId: task.taskId,
				$requestId: requestId,
				$outcome: outcome,
				$input: knownUsage ? input : null,
				$output: knownUsage ? output : null,
				$total: tokenCount(knownUsage?.totalTokens),
				$cacheRead: tokenCount(knownUsage?.cacheReadTokens),
				$cacheWrite: tokenCount(knownUsage?.cacheWriteTokens),
				$reasoning: tokenCount(knownUsage?.reasoningTokens),
				$pricingUsageValid: pricingUsageValid ? 1 : null
			});
		},
		latestCostSummary(controllerId) {
			const rows = latestDelegatedRequests.all({ $controllerId: controllerId });
			if (!rows.length) return void 0;
			return {
				taskId: String(rows[0].task_id),
				...summarizeCost(rows)
			};
		},
		taskCostSummary(controllerId, taskId) {
			const summary = summarizeCost(taskDelegatedRequests.iterate(controllerId, taskId));
			if (summary.requestCount > 0) return summary;
		},
		costSummary(controllerIds) {
			if (controllerIds.size === 0) return void 0;
			const summary = summarizeCost(selectedDelegatedRequests.iterate(JSON.stringify([...controllerIds])));
			if (summary.requestCount > 0) return summary;
		},
		close() {
			db.close();
		}
	};
}
//#endregion
//#region src/core/delegated-cost.ts
const DELEGATED_COST_SERVICE = "valueModeDelegatedCost";
const DELEGATED_TASK_COST_SERVICE = "valueModeDelegatedTaskCost";
//#endregion
//#region src/owner-delegated-cost.ts
function currentDesktopReader(ctx) {
	const authority = ctx.get("userScope", false);
	if (authority === void 0) return void 0;
	const scope = authority.currentScope();
	if (scope?.source !== "desktop" || scope.principalId !== authority.desktopScope()?.principalId || !authority.canAccess(scope, {
		kind: "principal",
		principalId: scope.principalId
	}).allowed) return;
	return {
		authority,
		principalId: scope.principalId
	};
}
/** Aggregate only sessions registered to the authenticated desktop reader. */
function readOwnerDelegatedCost(ctx, summarize) {
	const reader = currentDesktopReader(ctx);
	if (!reader) return void 0;
	const { authority, principalId } = reader;
	const controllerIds = /* @__PURE__ */ new Set();
	for (const session of authority.snapshot().sessions) if (session.createdByPrincipalId === principalId) controllerIds.add(session.sessionId);
	if (controllerIds.size === 0) return void 0;
	return summarize(controllerIds);
}
function readOwnerDelegatedTaskCost(ctx, sessionId, messageId, summarize) {
	const reader = currentDesktopReader(ctx);
	if (!reader) return void 0;
	const { authority, principalId } = reader;
	if (!authority.snapshot().sessions.some((session) => session.sessionId === sessionId && session.createdByPrincipalId === principalId)) return;
	return summarize(sessionId, messageId);
}
//#endregion
//#region src/core/model-selection.ts
function isRouteConfigured(route) {
	return isCompleteModelRoute(route);
}
async function checkRouteAvailability(llm, route) {
	return readRouteAvailability(llm, route);
}
function readRouteAvailability(llm, route) {
	if (!isCompleteModelRoute(route)) return "unconfigured";
	if (!llm) return "ready";
	try {
		return llm.listProviders().some((provider) => provider.id === route.provider) ? "ready" : "unavailable";
	} catch {
		return "unavailable";
	}
}
async function assessValueModeHealth(config, llm) {
	return readValueModeHealth(config, llm);
}
function readValueModeHealth(config, llm) {
	if (!config || !config.enabled) {
		const configured = isConfigured(config);
		return {
			status: "disabled",
			executorHealth: isRouteConfigured(config?.executor) ? "ready" : "unconfigured",
			expertHealth: isRouteConfigured(config?.expert) ? "ready" : "unconfigured",
			reason: configured ? void 0 : "Models not yet configured"
		};
	}
	const executorHealth = readRouteAvailability(llm, config.executor);
	const expertHealth = readRouteAvailability(llm, config.expert);
	if (executorHealth === "unconfigured" || expertHealth === "unconfigured") return {
		status: "unconfigured",
		executorHealth,
		expertHealth,
		reason: "Configuration incomplete"
	};
	if (executorHealth === "unavailable" || expertHealth === "unavailable") return {
		status: "degraded",
		executorHealth,
		expertHealth,
		reason: executorHealth === "unavailable" ? "Executor model provider unavailable" : "Expert model provider unavailable"
	};
	return {
		status: "active",
		executorHealth: "ready",
		expertHealth: "ready"
	};
}
//#endregion
//#region src/core/runtime-telemetry.ts
const VALUE_MODE_RUNTIME_TELEMETRY_PREFIX = "DSH_VALUE_MODE_METRIC ";
function routeErrorType(failure) {
	const value = failure;
	if ([401, 403].includes(value?.status ?? 0)) return "auth";
	if (value?.status === 429) return "rate_limit";
	if (/timeout|timed.?out/i.test(value?.code ?? "")) return "timeout";
	if (/network|connection|fetch|ECONN/i.test(value?.code ?? "")) return "network";
	if ((value?.status ?? 0) >= 500) return "provider";
	if ((value?.status ?? 0) >= 400) return "invalid_request";
	return "unknown";
}
function routeParameters(role, strategy, model) {
	return {
		role,
		result: "started",
		strategy: strategy === "saver" ? "saving" : strategy === "powerful" ? "stronger" : strategy === "balanced" ? "balanced" : "unknown",
		model: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/u.test(model) ? model : "unknown",
		error_type: "none"
	};
}
/**
* Send only a fixed, privacy-safe route marker to the Desktop main process.
* Product transport remains owned by Electron; this plugin never performs a
* network request. Only bounded model IDs and error categories leave the host;
* session IDs, provider error text, prompts and credentials are excluded.
*/
function emitValueModeRuntimeTelemetry(payload) {
	const runtimeProcess = globalThis.process;
	if (runtimeProcess?.env?.DSH_DESKTOP_PRODUCT_METRICS_BRIDGE !== "1" || typeof runtimeProcess.stdout?.write !== "function") return;
	try {
		runtimeProcess.stdout.write(`${VALUE_MODE_RUNTIME_TELEMETRY_PREFIX}${JSON.stringify(payload)}\n`);
	} catch {}
}
//#endregion
//#region src/dsh-home.ts
/**
* DSH_HOME resolution shared by the plugin family's Host halves: the
* environment override wins, the platform home fallback follows. Mirrors
* what dsh-pet and dsh-liangshen each used to implement locally.
*/
/** Expand a leading ~ (or ~user) in a path, platform-style. */
function expandHome(path, home = homedir()) {
	if (path === "~") return home;
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
	return path;
}
/**
* Resolve the DSH home directory.
* @param env - process environment to read DSH_HOME from.
* @param home - platform home directory fallback (test seam).
* @returns the absolute DSH home path.
*/
function resolveDshHome(env = process.env, home = homedir()) {
	const raw = env.DSH_HOME;
	if (raw !== void 0 && raw.trim() !== "") {
		const expanded = expandHome(raw.trim(), home);
		return isAbsolute(expanded) ? expanded : join(process.cwd(), expanded);
	}
	return join(home, ".dsh");
}
/** Resolve the DSH home directory from the live environment. */
function dshHome() {
	return resolveDshHome();
}
//#endregion
//#region src/preset-schema.ts
/**
* Structural validation for a bundled `agent.cordis.yml`.
*
* Deliberately dependency-free: it parses only the flat row metadata the sync
* and the dsh agent-presets loader rely on. Every top-level row is written as
* `- id: <id>` at column zero, with the `name`/`group`/`disabled` keys at two
* spaces of indentation. Nested `config:` and `isolate:` bodies are opaque to
* this validator — the dsh loader checks their semantics.
*
* Returns the list of problems found; an empty array means the document is
* structurally valid.
*/
/** A top-level row opener: `- id: <id>` (id may be blank for diagnostics). */
const ROW_RE = /^-\s+id:\s*(.*)$/;
/** Any top-level list item, for ids missing from a row opener. */
const ITEM_RE = /^-\s/;
/** A two-space-indented flat metadata key: `  name: <value>`. */
const META_RE = /^ {2}([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/;
/** The only `name` forms the dsh agent-presets loader mounts from a row. */
const NAME_PREFIX_RE = /^(\.\/|@|cordis:)/;
/** Strip one pair of surrounding single or double quotes from a scalar. */
function unquote(value) {
	if (value.length >= 2) {
		const first = value[0];
		if ((first === "'" || first === "\"") && value.endsWith(first)) return value.slice(1, -1);
	}
	return value;
}
/**
* Validate the structural contract of an `agent.cordis.yml` document.
* @param text - the raw YAML document text.
* @returns a list of human-readable problems; empty means valid.
*/
function validateAgentCordis(text) {
	const errors = [];
	const normalized = text.replace(/\r\n/g, "\n");
	if (normalized.trim() === "") return ["document is empty"];
	const seenIds = /* @__PURE__ */ new Set();
	const current = {
		id: null,
		name: null,
		group: null
	};
	const closeRow = () => {
		if (current.id === null) return;
		if (current.name === null) errors.push(`row "${current.id}": missing "name" key`);
		else if (!NAME_PREFIX_RE.test(current.name)) errors.push(`row "${current.id}": name "${current.name}" must start with "./", "@" or "cordis:"`);
		if (current.group === "true" && current.name !== "cordis:group") errors.push(`row "${current.id}": "group: true" requires name "cordis:group"`);
		current.name = null;
		current.group = null;
		current.id = null;
	};
	const lines = normalized.split("\n");
	for (let index = 0; index < lines.length; index += 1) {
		const lineNo = index + 1;
		const line = lines[index];
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const row = ROW_RE.exec(line);
		if (row !== null) {
			closeRow();
			const id = row[1].trim();
			if (id === "") {
				errors.push(`line ${lineNo}: empty row id`);
				current.id = null;
			} else {
				if (seenIds.has(id)) errors.push(`line ${lineNo}: duplicate row id "${id}"`);
				seenIds.add(id);
				current.id = id;
			}
			current.name = null;
			current.group = null;
			continue;
		}
		if (current.id === null) {
			if (ITEM_RE.test(line)) errors.push(`line ${lineNo}: list item does not declare an "id:"`);
			else if (/^\S/.test(line)) errors.push(`line ${lineNo}: content outside a "- id:" row`);
			continue;
		}
		const meta = META_RE.exec(line);
		if (meta !== null) {
			const value = unquote(meta[2].trim());
			if (meta[1] === "name") current.name = value;
			else if (meta[1] === "group") current.group = value;
			continue;
		}
		if (/^ {2}/.test(line)) continue;
		errors.push(`line ${lineNo}: unexpected content in row "${current.id}"`);
	}
	closeRow();
	return errors;
}
//#endregion
//#region src/sync.ts
/**
* Sync every preset directory under `sourceRoot` into `targetRoot` — the
* dsh agent-presets discovery root (harness-home `.agent-presets`).
*
* A preset is a directory holding `agent.cordis.yml`; the directory name is
* the preset id. Copy is per-directory and idempotent: a preset whose target
* tree is byte-identical to the source tree is skipped, otherwise the source
* tree is copied and any target files the source does not contain are removed.
* Directories the plugin does not own (other presets the user authored) are
* never touched.
*
* After a preset is synced its `agent.cordis.yml` is validated against the
* structural preset schema; a validation failure is reported through the
* run's `failed` entries instead of being a warn-only side effect, so callers
* can observe (and surface) a broken preset rather than silently shipping it.
*/
/**
* Clock/coarse-grain tolerance for the mtime fast path. When a source and a
* target file share a size and a near-identical mtime we still fall through to
* a byte comparison; a mtime gap beyond this simply proves the pair cannot be
* byte-identical, so we skip the read.
*/
const MTIME_TOLERANCE_MS = 1e3;
function filesUnder(root) {
	const out = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir)) {
			const path = join(dir, entry);
			if (statSync(path).isDirectory()) walk(path);
			else out.push(path);
		}
	};
	walk(root);
	return out;
}
/**
* File identity is bytes. Size and mtime are only a fast negative check: a
* size mismatch or a mtime gap beyond the tolerance proves the pair cannot be
* byte-identical without reading both, but an equal size and close mtime still
* fall through to a byte comparison so content differences are never missed.
*/
function sameFile(a, b) {
	const sourceStat = statSync(a);
	const targetStat = statSync(b);
	if (sourceStat.size !== targetStat.size) return false;
	if (Math.abs(sourceStat.mtimeMs - targetStat.mtimeMs) > MTIME_TOLERANCE_MS) return false;
	return readFileSync(a).equals(readFileSync(b));
}
/**
* Remove files not in `keep` (relative paths), then remove only the
* directories those removals left empty — still strictly inside `root`, so
* sibling presets are never touched.
*/
function pruneExtras(root, keep) {
	const parents = /* @__PURE__ */ new Set();
	for (const file of filesUnder(root)) if (!keep.has(relative(root, file))) {
		parents.add(dirname(file));
		rmSync(file, { force: true });
	}
	for (const start of parents) {
		let dir = start;
		while (dir !== void 0 && relative(root, dir) !== "") if (existsSync(dir) && readdirSync(dir).length === 0) {
			rmSync(dir, {
				recursive: true,
				force: true
			});
			dir = dirname(dir);
		} else dir = void 0;
	}
}
/** Validate the synced preset's `agent.cordis.yml` artifact on disk. */
function validatePresetAgentFile(presetDir) {
	const agent = join(presetDir, "agent.cordis.yml");
	if (!existsSync(agent)) return ["agent.cordis.yml is missing from the preset tree"];
	return validateAgentCordis(readFileSync(agent, "utf8"));
}
/** Copy `sourceRoot/<id>` into `targetRoot/<id>`, idempotently. */
function syncOnePreset(sourceDir, targetDir) {
	const sourceFiles = filesUnder(sourceDir);
	const sourceSet = new Set(sourceFiles.map((file) => relative(sourceDir, file)));
	if (existsSync(targetDir) && !statSync(targetDir).isDirectory()) rmSync(targetDir, {
		recursive: true,
		force: true
	});
	if (!existsSync(targetDir)) {
		cpSync(sourceDir, targetDir, {
			recursive: true,
			preserveTimestamps: true
		});
		pruneExtras(targetDir, sourceSet);
		return "synced";
	}
	let dirty = false;
	for (const file of sourceFiles) {
		const dest = join(targetDir, relative(sourceDir, file));
		if (!existsSync(dest) || !sameFile(file, dest)) {
			dirty = true;
			break;
		}
	}
	if (!dirty) {
		for (const file of filesUnder(targetDir)) if (!sourceSet.has(relative(targetDir, file))) {
			dirty = true;
			break;
		}
	}
	if (!dirty) return "current";
	pruneExtras(targetDir, sourceSet);
	cpSync(sourceDir, targetDir, {
		recursive: true,
		preserveTimestamps: true
	});
	pruneExtras(targetDir, sourceSet);
	return "synced";
}
/**
* Sync every preset under `sourceRoot` into `targetRoot`, then remove
* target directories named in `retire` that the bundle no longer ships —
* preset ids the plugin once owned and later dropped. Only those exact ids
* are removed; every other target directory is left untouched.
*
* Each synced (or already-current) preset is validated against the structural
* `agent.cordis.yml` schema; a validation failure lands in `failed` so the
* caller can surface a broken preset as a first-class result instead of a
* warn-only log line.
* @param sourceRoot - plugin-owned preset tree (bundled in the package).
* @param targetRoot - dsh agent-presets discovery root (e.g. <home>/.dsh/.agent-presets).
* @param retire - previously bundled preset ids to remove when absent from the source.
*/
function syncPresetTrees(sourceRoot, targetRoot, retire = []) {
	const result = {
		synced: [],
		current: [],
		failed: [],
		retired: []
	};
	mkdirSync(targetRoot, { recursive: true });
	if (existsSync(sourceRoot)) for (const entry of readdirSync(sourceRoot)) {
		const source = join(sourceRoot, entry);
		if (!statSync(source).isDirectory()) continue;
		const id = basename(source);
		const targetDir = join(targetRoot, id);
		let outcome;
		try {
			outcome = syncOnePreset(source, targetDir);
		} catch (error) {
			result.failed.push({
				id,
				error: error instanceof Error ? error.message : String(error)
			});
			continue;
		}
		try {
			const problems = validatePresetAgentFile(targetDir);
			if (problems.length > 0) result.failed.push({
				id,
				error: `agent.cordis.yml failed validation: ${problems.join("; ")}`
			});
			else if (outcome === "synced") result.synced.push(id);
			else result.current.push(id);
		} catch (error) {
			result.failed.push({
				id,
				error: error instanceof Error ? error.message : String(error)
			});
		}
	}
	for (const id of retire) {
		if (existsSync(join(sourceRoot, id))) continue;
		const stale = join(targetRoot, id);
		if (existsSync(stale) && statSync(stale).isDirectory()) {
			rmSync(stale, {
				recursive: true,
				force: true
			});
			result.retired.push(id);
		}
	}
	return result;
}
//#endregion
//#region src/preset-registry.ts
function readObject(path) {
	const value = parse(readFileSync(path, "utf8"), { uniqueKeys: true });
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`preset metadata must be a mapping: ${path}`);
	return value;
}
function rowsAt(path, directory) {
	const value = parse(readFileSync(path, "utf8"), { uniqueKeys: true });
	if (!Array.isArray(value)) throw new Error(`preset composition must be a list: ${path}`);
	const normalize = (rows) => rows.map((item) => {
		if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error(`preset composition has an invalid row: ${path}`);
		const row = item;
		const name = typeof row.name === "string" && row.name.startsWith("./") ? pathToFileURL(resolve(directory, row.name)).href : row.name;
		const config = Array.isArray(row.config) ? normalize(row.config) : row.config;
		return {
			...row,
			name,
			config
		};
	});
	return normalize(value);
}
/** Declare the bundled composition through the official rc.2 registry. */
function declareBundledPreset(ctx, id, directory) {
	let closed = false;
	let pending;
	let release;
	const start = () => {
		if (closed || pending) return;
		const registry = ctx.get("agentPresets");
		if (!registry) return;
		pending = (async () => {
			const metadata = readObject(join(directory, "preset.yml"));
			const definition = {
				id,
				name: typeof metadata.name === "string" ? metadata.name : id,
				description: typeof metadata.description === "string" ? metadata.description : void 0,
				order: typeof metadata.order === "number" ? metadata.order : void 0,
				plugins: rowsAt(join(directory, "agent.cordis.yml"), directory)
			};
			const dispose = await registry.register(definition);
			if (closed) await dispose();
			else release = dispose;
		})().catch((error) => {
			ctx.logger?.warn?.(`${id}: preset declaration failed: ${error instanceof Error ? error.message : String(error)}`);
		});
	};
	ctx.inject(["agentPresets"], start);
	ctx.effect(() => {
		start();
		return async () => {
			closed = true;
			await pending;
			await release?.();
		};
	}, `${id}: preset declaration`);
}
//#endregion
//#region src/core/schema.ts
const ModelRouteSchema = z.object({
	provider: z.string(),
	model: z.string(),
	reasoningEffort: z.string()
});
const RequestTariffSchema = z.object({
	provider: z.string(),
	model: z.string(),
	currency: z.string(),
	uncachedInputPerMillion: z.string(),
	cacheReadPerMillion: z.string(),
	cacheWritePerMillion: z.string(),
	outputPerMillion: z.string(),
	reasoningPerMillion: z.string()
});
const Config = z.object({
	enabled: z.boolean().default(false).volatile(),
	strategy: z.union([
		"saver",
		"balanced",
		"powerful"
	]).default(DEFAULT_STRATEGY).volatile(),
	executor: ModelRouteSchema.volatile(),
	expert: ModelRouteSchema.volatile(),
	maxOutputTokens: z.number().default(DEFAULT_MAX_OUTPUT_TOKENS).volatile(),
	maxContextChars: z.number().default(DEFAULT_MAX_CONTEXT_CHARS).volatile(),
	maxDepth: z.number().default(1).volatile(),
	allowReview: z.boolean().default(true).volatile(),
	showExpertActivity: z.boolean().default(true).volatile(),
	maxExpertCallsPerTurn: z.number().default(3).volatile(),
	maxSubagentRequestsPerTurn: z.number().default(16).volatile(),
	requestTariffs: z.array(RequestTariffSchema).default([]).volatile(),
	consecutiveFailuresThreshold: z.number().default(2).volatile(),
	autoReviewKeywords: z.array(z.string()).default(DEFAULT_AUTO_REVIEW_KEYWORDS).volatile()
});
//#endregion
//#region src/index.ts
/**
* @module @ningbainb/dsh-value-mode
* Value Mode (性价比模式) DSH Plugin
*
* Balances coding performance and model cost by using the expert model as the
* top-level controller and the configured executor model for delegated child
* agents.
*/
const name = "value-mode";
const inject = [
	"tools",
	"systemPrompt",
	"settings",
	"llm",
	"agentDefaultModel"
];
/** Absolute path of the bundled Value Mode agent-preset tree. */
function bundledPresetsRoot() {
	return fileURLToPath(new URL("../presets/", import.meta.url));
}
const MAX_TRACKED_SESSION_PRESETS = 4096;
/**
* Resolve the effective agent preset for a session: live session projection
* (authoritative across reloads and blank-window switches) -> live selection
* event cache -> creation-time frozen header fallback.
*/
function resolveSessionAgentPreset(ctx, agent, presetBySessionId) {
	const ctxLike = ctx;
	const registry = ctxLike.get?.("agentPresets") ?? ctxLike.agentPresets;
	if (agent?.session !== void 0 && typeof registry?.presetForSession === "function") try {
		const projected = registry.presetForSession(agent.session);
		if (typeof projected === "string" || projected === null) return projected;
	} catch {}
	if (typeof agent?.id === "string" && presetBySessionId.has(agent.id)) return presetBySessionId.get(agent.id);
	return agent?.session?.header?.agentPreset;
}
function readDefaultExpert(ctx) {
	const service = ctx.agentDefaultModel;
	try {
		const selection = service?.currentSelection?.();
		if (!isCompleteModelRoute(selection)) return void 0;
		if (VALUE_MODE_RESTRICTED_PROVIDERS.has(selection.provider.trim())) return void 0;
		return { ...selection };
	} catch {
		return;
	}
}
/**
* Copy the bundled preset into the DSH discovery root. The preset must be
* available even when the settings switch is off: users need to be able to
* select Value Mode in the conversation header before configuring its models.
*/
function syncBundledPreset(ctx) {
	const targetRoot = join(dshHome(), ".agent-presets");
	try {
		mkdirSync(targetRoot, { recursive: true });
		const result = syncPresetTrees(bundledPresetsRoot(), targetRoot);
		for (const { id, error } of result.failed) ctx.logger?.warn?.(`dsh-value-mode: preset ${id} sync failed: ${error}`);
		if (result.synced.length > 0) ctx.logger?.info?.(`dsh-value-mode: presets synced into ${targetRoot}: ${result.synced.join(", ")}`);
	} catch (error) {
		ctx.logger?.warn?.(`dsh-value-mode: preset sync failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}
/**
* Apply the Value Mode host plugin to Cordis context.
*/
function apply(ctx, initialConfig = {}) {
	const currentSource = () => Object.fromEntries(Object.entries(initialConfig).map(([key, field]) => [key, typeof field === "object" && field !== null && "get" in field && typeof field.get === "function" ? field.get() : field]));
	const configuredTariff = (provider, model) => {
		const tariffs = currentSource().requestTariffs;
		if (Array.isArray(tariffs) && tariffs.some((row) => row?.provider === provider && row?.model === model)) return resolveRequestTariff(tariffs, provider, model);
		const liveBai = ctx.get?.("baiLiveTariffSource", false);
		return liveBai?.(provider, model);
	};
	ctx.provide("configuredModelRequestTariff", configuredTariff);
	const routedRequestAttempts = /* @__PURE__ */ new Map();
	const lastSettlement = /* @__PURE__ */ new WeakMap();
	const streams = /* @__PURE__ */ new Map();
	const presetBySessionId = /* @__PURE__ */ new Map();
	const complexityBySessionId = /* @__PURE__ */ new Map();
	let readDelegatedCost;
	const extractPromptText = (content) => {
		if (typeof content === "string") return content;
		if (!Array.isArray(content)) return "";
		return content.map((part) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n");
	};
	const recordSessionComplexity = (sessionId, promptText, step) => {
		const complexity = classifyTaskComplexity(promptText, { step });
		complexityBySessionId.delete(sessionId);
		complexityBySessionId.set(sessionId, complexity);
		while (complexityBySessionId.size > MAX_TRACKED_SESSION_PRESETS) {
			const oldest = complexityBySessionId.keys().next().value;
			if (typeof oldest !== "string") break;
			complexityBySessionId.delete(oldest);
		}
	};
	ctx.on("session/disposed", (session) => {
		const sessionId = String(session.id);
		valueModeState.releaseSession(sessionId);
		presetBySessionId.delete(sessionId);
		complexityBySessionId.delete(sessionId);
		for (const [key, attempt] of routedRequestAttempts) if (attempt.sessionId === sessionId) routedRequestAttempts.delete(key);
		for (const [key, { attempt }] of streams) if (attempt.sessionId === sessionId) streams.delete(key);
	});
	ctx.on("agent-preset/selected", (sessionId, agentPreset) => {
		if (typeof sessionId !== "string" || sessionId.length === 0) return;
		if (typeof agentPreset !== "string" && agentPreset !== null) return;
		presetBySessionId.delete(sessionId);
		presetBySessionId.set(sessionId, agentPreset);
		while (presetBySessionId.size > MAX_TRACKED_SESSION_PRESETS) {
			const oldest = presetBySessionId.keys().next().value;
			if (typeof oldest !== "string") break;
			presetBySessionId.delete(oldest);
		}
	});
	const requestKey = (id, { turn, step }) => {
		if (typeof id !== "string" || !Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) return void 0;
		return `${id}:${turn}:${step}`;
	};
	function pendingAttempt(key, session, attemptId) {
		const attempt = key === void 0 ? void 0 : routedRequestAttempts.get(key);
		if (!attempt || attempt.owner.deref() !== session) return;
		if (attemptId !== void 0 && (lastSettlement.get(session) === attemptId || attempt.attemptId !== void 0 && attempt.attemptId !== attemptId)) return;
		return attempt;
	}
	const pruneRoutedRequestAttempts = (now) => {
		for (const [key, { timestamp }] of routedRequestAttempts) if (now - timestamp > 10 * 6e4) routedRequestAttempts.delete(key);
		while (routedRequestAttempts.size > 2048) {
			const oldest = routedRequestAttempts.keys().next().value;
			if (typeof oldest !== "string") break;
			routedRequestAttempts.delete(oldest);
		}
		for (const [stream, { key, attempt }] of streams) if (routedRequestAttempts.get(key) !== attempt) streams.delete(stream);
	};
	syncBundledPreset(ctx);
	declareBundledPreset(ctx, "value-mode", join(bundledPresetsRoot(), "value-mode"));
	const liveExpertTurns = /* @__PURE__ */ new WeakMap();
	const failureSessions = /* @__PURE__ */ new WeakSet();
	ctx.on("session/event", (session, event) => {
		if (event.type === "turn/start") liveExpertTurns.set(session, event.data.turn);
		else if (event.type === "step/end") {
			const key = requestKey(session.id, event.data);
			const attempt = pendingAttempt(key, session);
			if (key === void 0 || !attempt) return;
			if (attempt.attemptId === void 0) settleRoute(key, attempt, "undispatched");
			else if (attempt.awaitingFinish) settleRoute(key, attempt, attempt.signal.aborted ? "cancelled" : "unknown");
		} else if (event.type === "turn/end") {
			if (liveExpertTurns.get(session) === event.data.turn) liveExpertTurns.delete(session);
			complexityBySessionId.delete(String(session.id));
			if (failureSessions.delete(session)) valueModeState.resetExecutorFailure(String(session.id));
		} else if (event.type === "user/message") {
			const text = extractPromptText(event.data?.content);
			if (text) recordSessionComplexity(String(session.id), text);
		}
	});
	ctx.tools.register(createConsultExpertTool(ctx, () => currentSource(), (session) => liveExpertTurns.get(session)));
	ctx.inject([
		"userScope",
		"sessions",
		"approval"
	], (ownerCtx) => {
		const usage = createSessionUsage();
		ownerCtx.on("session/event", (session, event) => {
			if (event.type === "assistant/message") usage.record(session, event.data.usage);
		});
		for (const tool of createSessionControlTools(ownerCtx, {
			config: currentSource,
			defaultExpert: () => readDefaultExpert(ownerCtx),
			selected: (agent) => resolveSessionAgentPreset(ownerCtx, agent, presetBySessionId) === "value-mode",
			usage: usage.read,
			latestDelegatedCost: (sessionId) => readDelegatedCost?.(sessionId)
		})) ownerCtx.tools.register(tool);
	});
	ctx.systemPrompt.section({
		name: VALUE_MODE_SECTION_NAME,
		order: 145,
		text: (assembly) => {
			if (resolveSessionAgentPreset(ctx, assembly.agent, presetBySessionId) !== "value-mode") return "";
			const agent = assembly.agent;
			const config = resolveEffectiveConfig(resolveSessionConfig(currentSource(), agent ? valueModeState.getSessionOverride(agent.session.id) : void 0), readDefaultExpert(ctx));
			if (!isEffectivelyActive(config)) return "";
			return buildSystemPromptGuidance(config, { role: assembly.agent?.session.header?.origin === "subagent" ? "subagent" : "controller" });
		}
	});
	const standalone = createRouteReasoningCache(ctx.llm);
	ctx.effect(() => standalone.clear, "value-mode model capability lookups");
	const capabilities = () => ctx.get?.("contextBudget", false);
	const reasoningCache = {
		warm(route) {
			const shared = capabilities();
			return shared?.resolveModel && shared.readModel ? shared.resolveModel(route.provider, route.model) : standalone.warm(route);
		},
		read(route) {
			const shared = capabilities();
			return shared?.resolveModel && shared.readModel ? shared.readModel(route)?.reasoning : standalone.read(route);
		}
	};
	const appliedModels = /* @__PURE__ */ new WeakMap();
	const effectiveConfigFor = (agent) => resolveEffectiveConfig(resolveSessionConfig(currentSource(), valueModeState.getSessionOverride(agent.id)), readDefaultExpert(ctx));
	function routeFor(agent, config) {
		if (resolveSessionAgentPreset(ctx, agent, presetBySessionId) !== "value-mode" || readValueModeHealth(config, ctx.llm).status !== "active") return void 0;
		const isSubagent = agent.session.header.origin === "subagent";
		if (!isSubagent && valueModeState.getDepth(agent.id) > 0) return void 0;
		const route = isSubagent ? config.executor : config.expert;
		if (!isCompleteModelRoute(route) || VALUE_MODE_RESTRICTED_PROVIDERS.has(route.provider.trim())) return void 0;
		return route;
	}
	ctx.inject(["agents", "sessions"], (budgetCtx) => {
		let ledger;
		const resolveLedger = (create) => {
			if (ledger !== void 0) return ledger;
			const profile = process.env.DSH_PROFILE ?? "web";
			if (profile === "" || profile === "." || profile === ".." || /[\\/:]/u.test(profile)) throw new Error("Value Mode budget requires a local profile name.");
			const path = join(dshHome(), "profiles", profile, "state", "value-mode", "subagent-budget.sqlite");
			if (!create) try {
				lstatSync(path);
			} catch (error) {
				if (error?.code === "ENOENT") return void 0;
				throw error;
			}
			ledger = openSubagentBudgetLedger(path);
			return ledger;
		};
		const readCost = (sessionId) => {
			try {
				return resolveLedger(false)?.latestCostSummary(sessionId);
			} catch {
				return;
			}
		};
		readDelegatedCost = readCost;
		const readOwnerCost = () => readOwnerDelegatedCost(budgetCtx, (controllerIds) => resolveLedger(false)?.costSummary(controllerIds));
		const readOwnerTaskCost = (sessionId, messageId) => readOwnerDelegatedTaskCost(budgetCtx, sessionId, messageId, (controllerId, taskId) => resolveLedger(false)?.taskCostSummary(controllerId, taskId));
		budgetCtx.effect(() => budgetCtx.provide(DELEGATED_COST_SERVICE, readOwnerCost), "value-mode owner cost estimates");
		budgetCtx.effect(() => budgetCtx.provide(DELEGATED_TASK_COST_SERVICE, readOwnerTaskCost), "value-mode owner task cost estimates");
		budgetCtx.effect(() => () => {
			if (readDelegatedCost === readCost) readDelegatedCost = void 0;
			ledger?.close();
		}, "value-mode subagent budget ledger");
		installSubagentRequestBudget(budgetCtx, (agent) => {
			const config = effectiveConfigFor(agent);
			return routeFor(agent, config) === void 0 ? void 0 : resolveResolvedConfig(config).maxSubagentRequestsPerTurn;
		}, resolveLedger, (payload) => {
			const key = requestKey(payload.agent.id, payload);
			const attempt = pendingAttempt(key, payload.agent.session);
			if (key !== void 0 && attempt?.params.role === "subagent") settleRoute(key, attempt, "undispatched");
		}, async (session) => {
			await budgetCtx.sessions.flush(session);
		}, configuredTariff);
	});
	function selectModelForStep(agent, effortOnlyFor) {
		const applied = appliedModels.get(agent);
		const config = effectiveConfigFor(agent);
		const route = routeFor(agent, config);
		if (effortOnlyFor && !sameModel(route, effortOnlyFor)) return;
		if (!route && !applied) return;
		const current = agent.model.current();
		const previous = applied && sameSelection(current, applied.selected) ? applied.previous : current;
		if (!route) {
			if (previous && !sameSelection(current, previous)) agent.model.select(previous);
			appliedModels.delete(agent);
			return;
		}
		reasoningCache.warm(route);
		const isSubagent = agent.session.header.origin === "subagent";
		const selected = selectRoutedModel(previous, route, reasoningCache.read(route), {
			role: isSubagent ? "subagent" : "controller",
			strategy: config.strategy ?? "balanced",
			complexity: failureSessions.has(agent.session) && valueModeState.getConsecutiveFailures(agent.id) >= resolveResolvedConfig(config).consecutiveFailuresThreshold ? "complex" : complexityBySessionId.get(agent.id)
		});
		if (!sameSelection(current, selected)) agent.model.select(selected);
		appliedModels.set(agent, {
			previous,
			selected
		});
	}
	function warmConfiguredModels() {
		const config = resolveEffectiveConfig(currentSource(), readDefaultExpert(ctx));
		if (!config.enabled) return;
		for (const route of [config.expert, config.executor]) if (isCompleteModelRoute(route) && !VALUE_MODE_RESTRICTED_PROVIDERS.has(route.provider.trim())) reasoningCache.warm(route);
	}
	warmConfiguredModels();
	ctx.on("llm/adapters-updated", () => {
		standalone.clear();
		warmConfiguredModels();
	});
	ctx.on("llm/models-updated", () => {
		standalone.clear();
	});
	ctx.on("settings/document-updated", (namespace) => {
		if (namespace === "ui-value-mode" || namespace === "value-mode" || namespace === "agent-default-model") warmConfiguredModels();
	});
	ctx.on("agent/created", async ({ agent, signal }) => {
		const route = routeFor(agent, effectiveConfigFor(agent));
		if (route) {
			await reasoningCache.warm(route);
			if (!signal?.aborted) selectModelForStep(agent);
		}
	});
	ctx.on("agent/status", ({ agent, status }) => {
		if (status === "running") selectModelForStep(agent);
	});
	ctx.on("agent/inbox/claimed", ({ agent, message }) => {
		const text = extractPromptText(message?.content);
		if (text) recordSessionComplexity(agent.id, text);
		selectModelForStep(agent);
	});
	ctx.on("tools/result", (exec, result) => {
		const { agent } = exec;
		if (!agent || exec.parent || exec.signal?.aborted) return;
		const applied = appliedModels.get(agent);
		if (!applied || !sameSelection(agent.model.current(), applied.selected)) return;
		if (result.isError && /DENI|APPROVAL|CANCEL|ABORT|PERMISSION/iu.test(result.error?.info?.code ?? "")) return;
		if (!result.isError && !failureSessions.has(agent.session)) return;
		const threshold = resolveResolvedConfig(effectiveConfigFor(agent)).consecutiveFailuresThreshold;
		const wasElevated = valueModeState.getConsecutiveFailures(agent.id) >= threshold;
		if (result.isError) {
			failureSessions.add(agent.session);
			valueModeState.recordExecutorFailure(agent.id);
		} else {
			failureSessions.delete(agent.session);
			valueModeState.resetExecutorFailure(agent.id);
		}
		if (wasElevated !== valueModeState.getConsecutiveFailures(agent.id) >= threshold) selectModelForStep(agent, applied.selected);
	});
	ctx.on("agent/request", async (payload, next) => {
		const resolved = await next();
		const { agent, signal } = payload;
		const config = effectiveConfigFor(agent);
		const route = routeFor(agent, config);
		if (!route || !sameModel(resolved, route) || signal.aborted) return resolved;
		const isSubagent = agent.session.header.origin === "subagent";
		if (isSubagent) valueModeState.recordSubagentCall(agent.id);
		else valueModeState.recordControllerCall(agent.id);
		const key = requestKey(agent.id, payload);
		const params = routeParameters(isSubagent ? "subagent" : "main", config.strategy ?? "balanced", resolved.model);
		if (key !== void 0) {
			const now = Date.now();
			pruneRoutedRequestAttempts(now);
			routedRequestAttempts.set(key, {
				timestamp: now,
				params,
				sessionId: agent.id,
				owner: new WeakRef(agent.session),
				signal
			});
		}
		emitValueModeRuntimeTelemetry({
			event: "cost_mode_route",
			params,
			timestamp: (/* @__PURE__ */ new Date()).toISOString()
		});
		return resolved;
	});
	function settleRoute(key, attempt, errorType) {
		if (routedRequestAttempts.get(key) !== attempt) return;
		routedRequestAttempts.delete(key);
		const session = attempt.owner.deref();
		if (session && attempt.attemptId !== void 0) lastSettlement.set(session, attempt.attemptId);
		if (errorType === "undispatched") {
			valueModeState.discardUndispatchedCall(attempt.sessionId, attempt.params.role);
			errorType = "cancelled";
		} else if (attempt.usage) valueModeState.recordRouteUsage(attempt.sessionId, attempt.params.role, attempt.usage);
		const result = errorType === "none" ? "success" : errorType === "cancelled" ? "cancelled" : "failure";
		emitValueModeRuntimeTelemetry({
			event: "cost_mode_route",
			timestamp: (/* @__PURE__ */ new Date()).toISOString(),
			params: {
				...attempt.params,
				result,
				error_type: errorType
			}
		});
	}
	ctx.on("agent/request-finish", async (payload, next) => {
		const key = requestKey(payload.agent.id, payload);
		const attempt = pendingAttempt(key, payload.agent.session, payload.attemptId);
		if (attempt && key !== void 0) {
			if (attempt.attemptId !== void 0 && payload.reason.kind !== "error" && payload.reason.kind !== "aborted") return next();
			attempt.attemptId ??= payload.attemptId;
			if (payload.usage && hasReportedUsage(payload.usage)) attempt.usage = payload.usage;
			settleRoute(key, attempt, payload.reason.kind === "aborted" || attempt.signal.aborted ? "cancelled" : payload.reason.kind === "error" ? routeErrorType(payload.reason.failure) : "none");
		}
		return next();
	});
	ctx.on("agent/assistant-stream", ({ agent, frame }) => {
		const stream = `${agent.id}:${frame.attemptId}`;
		if (frame.type === "start") {
			const key = requestKey(agent.id, frame);
			const attempt = pendingAttempt(key, agent.session, frame.attemptId);
			if (key !== void 0 && attempt && attempt.attemptId === void 0) {
				attempt.attemptId = frame.attemptId;
				attempt.timestamp = Date.now();
				streams.set(stream, {
					key,
					attempt
				});
			}
			return;
		}
		const active = streams.get(stream);
		if (!active || active.attempt.owner.deref() !== agent.session) return;
		if (frame.type === "chunk") {
			if (frame.time > active.attempt.timestamp) active.attempt.timestamp = frame.time;
			if (frame.chunk.type === "usage" && hasReportedUsage(frame.chunk.usage)) active.attempt.usage = { ...frame.chunk.usage };
			if (frame.chunk.type === "finish") {
				const { reason } = frame.chunk;
				if (reason.kind === "error" || reason.kind === "aborted") {
					if (active.attempt.params.role === "subagent" && isSubagentBudgetDenial(reason)) {
						streams.delete(stream);
						return settleRoute(active.key, active.attempt, "undispatched");
					}
					active.terminal = reason.kind === "aborted" ? "cancelled" : routeErrorType(reason.failure);
				} else active.terminal = "none";
			}
			return;
		}
		streams.delete(stream);
		const { key, attempt, terminal } = active;
		if (attempt.signal.aborted || frame.outcome.kind === "abandoned") return settleRoute(key, attempt, "cancelled");
		if (frame.outcome.eventType === "assistant/message") return settleRoute(key, attempt, terminal ?? "none");
		if (terminal !== void 0) return settleRoute(key, attempt, terminal === "none" ? "cancelled" : terminal);
		attempt.awaitingFinish = true;
	});
}
//#endregion
export { BAI_PROVIDER_ID, Config, DEFAULT_ALLOW_REVIEW, DEFAULT_AUTO_REVIEW_KEYWORDS, DEFAULT_CONSECUTIVE_FAILURES_THRESHOLD, DEFAULT_MAX_CONTEXT_CHARS, DEFAULT_MAX_DEPTH, DEFAULT_MAX_EXPERT_CALLS_PER_TURN, DEFAULT_MAX_OUTPUT_TOKENS, DEFAULT_MAX_SUBAGENT_REQUESTS_PER_TURN, DEFAULT_SHOW_EXPERT_ACTIVITY, DEFAULT_STRATEGY, VALUE_MODE_RESTRICTED_PROVIDERS, VALUE_MODE_RUNTIME_TELEMETRY_PREFIX, VALUE_MODE_SECTION_NAME, VALUE_MODE_SECTION_ORDER, VALUE_MODE_SETTINGS_NAMESPACE, apply, assessValueModeHealth, buildExpertSystemPrompt, buildSystemPromptGuidance, bundledPresetsRoot, checkRouteAvailability, consultExpertCallView, createConsultExpertTool, dshHome, emitValueModeRuntimeTelemetry, hasExplicitModelRoutes, inject, isCompleteModelRoute, isConfigured, isEffectivelyActive, isPendingBaiModel, isRouteConfigured, isSubagentRequestLimit, name, parseExpertResponse, readValueModeHealth, resolveEffectiveConfig, resolveExpertRoute, resolveResolvedConfig, resolveSessionAgentPreset, resolveSessionConfig, routeErrorType, routeParameters, valueModeState };
