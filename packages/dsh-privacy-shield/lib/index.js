import { asSessionId } from "@ningbainb/dsh-user-scope";
import { scopeTarget } from "@deepseek-ai/dsh-scope";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { createHash, randomBytes } from "node:crypto";
//#region src/core/types.ts
const privacyRoute = "/api/dsh-privacy-shield";
//#endregion
//#region src/core/sensitive-paths.ts
function absoluteInput(path, scope) {
	const paths = scope.windows ? win32 : posix;
	const expanded = /^~(?:[/\\]|$)/.test(path) ? paths.join(scope.home, path.slice(1)) : path;
	return paths.resolve(scope.cwd, expanded);
}
/** Return only a rule identifier, suitable for the audit ring. */
function sensitivePath(path, scope) {
	const normalize = (p) => {
		const abs = absoluteInput(p, scope);
		if (!scope.windows) return abs;
		return abs.replace(/^\\\\\?\\/, "").replaceAll("\\", "/").toLowerCase().split("/").map((part) => part.replace(/[ .]+$/, "")).join("/");
	};
	const full = normalize(path);
	const home = normalize(scope.home);
	const dshHome = normalize(scope.dshHome);
	const name = full.slice(full.lastIndexOf("/") + 1).split(":")[0];
	for (const directory of [
		".ssh",
		".aws",
		".gnupg",
		".kube"
	]) if (full === home + "/" + directory || full.startsWith(home + "/" + directory + "/")) return directory.slice(1);
	if (full.startsWith(home + "/") && [
		".npmrc",
		".pypirc",
		".git-credentials"
	].includes(name) && full.slice(home.length + 1).split(":")[0] === name) return "home-credentials";
	if (full === home + "/.docker/config.json" || full.startsWith(home + "/.docker/config.json:")) return "docker-credentials";
	const homeParts = dshHome.split("/");
	const stagedDataIndex = homeParts.lastIndexOf("test-data");
	const testDataRoot = stagedDataIndex === -1 ? dshHome + "/test-data" : homeParts.slice(0, stagedDataIndex + 1).join("/");
	if (full === testDataRoot || full.startsWith(testDataRoot + "/") || full.startsWith(testDataRoot + ":")) return "test-data";
	if ([
		".credentials.yaml",
		"dsh-ssh.json",
		"im-hub.json",
		"desktop-credential-key.json"
	].some((file) => full === dshHome + "/" + file || full.startsWith(dshHome + "/" + file + ":")) || full === home + "/.dsh/dsh-ssh.json" || full.startsWith(home + "/.dsh/dsh-ssh.json:")) return "dsh-credentials";
	if (/^\.env(?:\.|$)/.test(name) && ![".env.example", ".env.template"].includes(name)) return "dotenv";
	if (/\.(?:pem|key)$/i.test(name) || name === "id_rsa" || name === "id_ed25519") return "private-key";
	if (/(?:^|\/)(?:default|profile \d+)\/(?:network\/)?(?:cookies|login data)(?::|$)/i.test(full)) return "browser-credentials";
}
//#endregion
//#region src/core/service-method.ts
/** Decorate one live SDK service instance and restore its exact descriptor on disposal. */
function decorateMethod(service, key, wrap) {
	const before = Object.getOwnPropertyDescriptor(service, key);
	const wrapped = wrap(service[key]);
	Object.defineProperty(service, key, {
		configurable: true,
		writable: true,
		value: wrapped
	});
	return () => {
		if (Object.getOwnPropertyDescriptor(service, key)?.value !== wrapped) return;
		if (before) Object.defineProperty(service, key, before);
		else Reflect.deleteProperty(service, key);
	};
}
//#endregion
//#region src/sensitive-reads.ts
async function previewRule(scope, location, baseFile) {
	const { path, hostId } = typeof location === "string" ? {
		path: location,
		hostId: void 0
	} : location;
	let cwd;
	if ("roots" in scope) {
		const root = scope.roots.find(({ host }) => host.kind === "local" ? hostId === void 0 : host.id === hostId && !!hostId);
		if (!root) throw new Error("Workspace host is not authorized");
		if (root.host.kind === "exec-host") return "remote-file";
		cwd = root.rootDir;
	} else {
		if (hostId !== void 0) throw new Error("Workspace host is not authorized");
		cwd = scope.workspaceRoot;
	}
	if (baseFile === void 0) return protectedRule(path, cwd);
	const base = dirname(await realpath(resolve(cwd, baseFile)));
	return protectedRule(resolve(base, path.replaceAll("\\", "/")), base);
}
function pathFields(args) {
	if (!args || typeof args !== "object") return [];
	const record = args;
	const paths = [
		record.file_path,
		record.filePath,
		record.path,
		record.filename,
		record.localPath,
		record.local_path,
		record.compareWith,
		record.compare_with
	].filter((s) => typeof s === "string");
	for (const list of [record.files, record.paths]) if (Array.isArray(list)) for (const item of list) if (typeof item === "string") paths.push(item);
	else paths.push(...pathFields(item));
	return paths;
}
async function protectedRule(path, cwd) {
	const home = homedir();
	const scope = {
		home,
		dshHome: process.env.DSH_HOME || join(home, ".dsh"),
		windows: process.platform === "win32",
		cwd
	};
	const lexical = sensitivePath(path, scope);
	if (lexical) return lexical;
	const canonical = await realpath(absoluteInput(path, scope)).catch((error) => {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return void 0;
		throw error;
	});
	return canonical && sensitivePath(canonical, scope);
}
function installSensitiveReads(ctx) {
	const enabled = () => ctx.desktopPrivacyShield.getConfig().environment.protectSensitivePaths;
	async function approval(rule, agent, toolName, signal, preview = false) {
		const audit = ctx.desktopPrivacyShield;
		audit.record("path-guard", "prompted", rule, "sensitive-read");
		const displayReason = rule === "remote-file" ? {
			en: "Allow this file access on the remote execution host once?",
			zh: "允许本次访问远程执行主机上的文件？"
		} : {
			en: "Allow this read of protected data (" + rule + ") once?",
			zh: "允许本次读取受保护的数据（" + rule + "）？"
		};
		const service = ctx.get("approval");
		let result;
		if (agent && service && !signal?.aborted) {
			const request = {
				agent,
				toolName,
				signal,
				reason: displayReason.en,
				displayReason
			};
			if (!preview) result = await service.request(request);
			else if ((service.overrideOf(agent.session) ?? service.config.policy) === "ask") result = await ctx.waterfall(scopeTarget(agent, agent), "approval/request", request, async () => "unavailable");
		}
		if (signal?.aborted) result = "cancelled";
		audit.record("path-guard", result === "allowed-once" ? "allowed" : "blocked-by-config", rule, "sensitive-read");
		if (result !== "allowed-once") throw new Error("Protected read was not approved");
	}
	const services = ctx;
	ctx.on("tools/execute", async (exec, next) => {
		if (!enabled()) return next();
		const paths = pathFields(exec.arguments);
		if (!paths.length) return next();
		if (exec.host) {
			await approval("remote-file", exec.agent, exec.name, exec.signal);
			return next();
		}
		const directory = services.get("workingDirectory");
		const cwd = exec.agent && directory ? directory.get(exec.agent.session) : process.cwd();
		const approved = /* @__PURE__ */ new Set();
		for (const path of paths) {
			if (approved.has(path)) continue;
			const rule = await protectedRule(path, cwd);
			if (rule) await approval(rule, exec.agent, exec.name, exec.signal);
			approved.add(path);
		}
		return next();
	});
	services.inject(["workspaceFiles"], (child) => {
		const files = child.get("workspaceFiles");
		for (const key of ["read", "readBytes"]) child.effect(() => decorateMethod(files, key, (original) => async function(scope, location, options, signal) {
			if (enabled()) {
				const rule = await previewRule(scope, location, key === "readBytes" ? options?.baseFile : void 0);
				if (rule) await approval(rule, (await services.get("sessionController")?.resolveAgent(scope.sessionId))?.agent, "workspaceFiles." + key, signal, true);
			}
			return original.call(this, scope, location, options, signal);
		}));
	});
}
//#endregion
//#region src/core/dlp-scanner.ts
const defaultRules = {
	apiKeys: true,
	privateKeys: true,
	connectionStrings: true,
	highEntropy: false,
	piiAndInternalNet: false
};
const documentationPlaceholders = /* @__PURE__ */ new Set([
	"YOUR_API_KEY",
	"YOUR_ACCESS_TOKEN",
	"YOUR_AUTH_TOKEN",
	"YOUR_PASSWORD",
	"YOUR_CLIENT_SECRET"
]);
function entropy(value) {
	const counts = /* @__PURE__ */ new Map();
	for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
	let bits = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		bits -= p * Math.log2(p);
	}
	return bits;
}
function scanDlp(text, rules = defaultRules) {
	const matches = [];
	function collect(rule, pattern, accept) {
		if (!rules[rule]) return;
		for (const m of text.matchAll(pattern)) if (!accept || accept(m[0], m.index)) matches.push({
			start: m.index,
			end: m.index + m[0].length,
			rule
		});
	}
	collect("privateKeys", /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[ \t]*(?:\r?\n|\\(?:r\\)?n)(?:(?!-----BEGIN )[\s\S])*?(?:\r?\n|\\(?:r\\)?n)[ \t]*-----END \1-----/g);
	collect("privateKeys", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[ \t]*(?:\r?\n|\\(?:r\\)?n)[ \t]*[A-Za-z0-9+/]{16,}={0,2}(?:[ \t]*(?:\r?\n|\\(?:r\\)?n)[ \t]*[A-Za-z0-9+/]{16,}={0,2})*/g);
	collect("connectionStrings", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?|amqps?|mssql):\/\/[^\s/@:]+:[^\s/@]+@[^\s"'<>]+/gi);
	collect("apiKeys", /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{12,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|mfa\.[\w-]{20,}|[A-Za-z0-9_-]{24,28}\.[\w-]{6}\.[\w-]{25,})\b/g);
	collect("apiKeys", /(?<=\b(?:api[_-]?key|token|secret|password|authorization|cloudflare_api_token)["']?\s{0,8}[:=]\s{0,8}["']?(?:Bearer )?)[\w.+/=-]{12,}/gi, (value, index) => !isDocumentationPlaceholder(text, index, value) && !isEnvironmentReference(text, index, value));
	collect("highEntropy", /[A-Za-z0-9_+/=-]{24,}/g, (s) => /[a-zA-Z]/.test(s) && /\d/.test(s) && entropy(s) >= 4.4);
	collect("piiAndInternalNet", /\b(?:1[3-9]\d{9}|\d{17}[\dXx]|(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2})\b/g, (s) => !s.includes(".") || s.split(".").every((n) => Number(n) <= 255));
	const merged = [];
	for (const hit of matches.sort((a, b) => a.start - b.start || b.end - a.end)) {
		const prior = merged.at(-1);
		if (prior && hit.start < prior.end) prior.end = Math.max(prior.end, hit.end);
		else merged.push(hit);
	}
	return merged;
}
function isDocumentationPlaceholder(text, index, value) {
	if (!documentationPlaceholders.has(value)) return false;
	const valueStart = text.slice(index - 7, index).toLowerCase() === "bearer " ? index - 7 : index;
	const quote = text[valueStart - 1];
	const end = index + value.length;
	const next = text[end];
	if (quote === "\"" || quote === "'") return next === quote;
	if (next === "`") {
		const prefix = text.slice(Math.max(0, valueStart - 128), valueStart);
		return /`[\w-]+[ \t]*[:=][ \t]*$/u.test(prefix) && /^[\s.,;:!?)]?$/u.test(text[end + 1] ?? "");
	}
	return next === void 0 || /^\s$/u.test(next);
}
function isEnvironmentReference(text, index, value) {
	if (!/^process\.env\.[A-Z_][A-Z0-9_]*$/u.test(value)) return false;
	const prefix = text.slice(Math.max(0, index - 128), index);
	if (!/(?:\b(?:const|let|var)[ \t]+\w+[ \t]*=|\{[ \t\r\n]*\w+[ \t]*:)[ \t]*$/u.test(prefix)) return false;
	const suffix = text.slice(index + value.length);
	return /^[ \t]*(?:[;,}\r\n]|$)/u.test(suffix);
}
function redactDlp(text, findings, mapping = /* @__PURE__ */ new Map()) {
	let result = "";
	let offset = 0;
	const existing = new Set(text.match(/\{\{REDACTED_SECRET_\d+\}\}/g));
	let seq = mapping.size + 1;
	for (const hit of findings) {
		let token;
		do
			token = "{{REDACTED_SECRET_" + seq++ + "}}";
		while (mapping.has(token) || existing.has(token));
		mapping.set(token, text.slice(hit.start, hit.end));
		result += text.slice(offset, hit.start) + token;
		offset = hit.end;
	}
	return result + text.slice(offset);
}
//#endregion
//#region src/host/outbound-dlp.ts
const MAX_PROJECTED_TEXT = 16 * 1024 * 1024;
const MAX_PLACEHOLDERS = 4096;
const MAX_GRANTS = 64;
const GRANT_DURATION = 3e4;
function createOriginalSendGrants(now = Date.now) {
	const grants = /* @__PURE__ */ new Map();
	return {
		authorize(session, provider, model, digest) {
			if (!/^[a-f0-9]{64}$/u.test(digest)) throw new TypeError("invalid-approval-digest");
			const time = now();
			for (const [id, grant] of grants) if (grant.expires <= time || grants.size >= MAX_GRANTS) grants.delete(id);
			grants.set(session, {
				provider,
				model,
				digest,
				expires: time + GRANT_DURATION
			});
		},
		consume(session, provider, model, text) {
			const grant = grants.get(session);
			if (!grant || grant.expires <= now() || grant.provider !== provider || grant.model !== model || grant.digest !== createHash("sha256").update(text).digest("hex")) return false;
			grants.delete(session);
			return true;
		}
	};
}
/** Build a detached provider projection. Message identities and durable inputs are unchanged. */
function projectOutboundPrompt(request, rules, allowDirectUser = () => false) {
	const replacements = /* @__PURE__ */ new Map();
	const reuse = /* @__PURE__ */ new Map();
	const salt = randomBytes(8).toString("hex");
	let scanned = 0;
	let needsApproval = false;
	let unapprovedUserText = false;
	let unprojectable = false;
	function text(value, approveUser = false, allowReplace = true) {
		scanned += value.length;
		if (scanned > MAX_PROJECTED_TEXT) {
			unprojectable = needsApproval = true;
			return value;
		}
		const findings = scanDlp(value, rules);
		if (!findings.length || approveUser && allowDirectUser(value)) return value;
		needsApproval = true;
		if (approveUser) unapprovedUserText = true;
		if (!allowReplace) {
			unprojectable = true;
			return value;
		}
		let result = "";
		let offset = 0;
		for (const hit of findings) {
			const original = value.slice(hit.start, hit.end);
			let marker = reuse.get(original);
			if (!marker) {
				if (replacements.size >= MAX_PLACEHOLDERS) {
					unprojectable = true;
					return value;
				}
				marker = "{{DSH-SECRET-" + salt + "." + (replacements.size + 1) + "}}";
				replacements.set(marker, original);
				reuse.set(original, marker);
			}
			result += value.slice(offset, hit.start) + marker;
			offset = hit.end;
		}
		return result + value.slice(offset);
	}
	function json(value, depth = 0) {
		if (typeof value === "string") return text(value);
		if (!value || typeof value !== "object") return value;
		if (depth >= 64) {
			unprojectable = needsApproval = true;
			return value;
		}
		if (Array.isArray(value)) {
			const output = value.map((item) => json(item, depth + 1));
			return output.some((item, index) => item !== value[index]) ? output : value;
		}
		const entries = Object.entries(value);
		const output = entries.map(([key, item]) => {
			text(key, false, false);
			if (typeof item !== "string" || !/^(?:api[_-]?key|token|secret|password|authorization|cloudflare_api_token)$/iu.test(key)) return [key, json(item, depth + 1)];
			const prefix = key + "=";
			return [key, text(prefix + item).slice(prefix.length)];
		});
		return output.some((entry, index) => entry[1] !== entries[index]?.[1]) ? Object.fromEntries(output) : value;
	}
	function content(block, allowDirect = false) {
		if (block.type === "text" || block.type === "reasoning") {
			const value = text(block.text, allowDirect && block.type === "text");
			return value === block.text ? block : {
				...block,
				text: value
			};
		}
		if (block.type === "tool-call") {
			text(block.name, false, false);
			let args = block.arguments;
			try {
				const parsed = JSON.parse(args);
				const projected = json(parsed);
				if (projected !== parsed) args = JSON.stringify(projected);
			} catch {
				text(args, false, false);
			}
			return args === block.arguments ? block : {
				...block,
				arguments: args
			};
		}
		if (block.type === "file" || block.type === "image") {
			if (block.attachment.name) text(block.attachment.name, false, false);
			return block;
		}
		return json(block);
	}
	const last = request.messages.findLastIndex((message) => message.role !== "system" && message.role !== "developer");
	const directUser = request.messages[last]?.role === "user" && request.messages[last].source?.kind === "user" ? last : -1;
	const messages = request.messages.map((message, index) => {
		const parts = message.content.map((block) => content(block, index === directUser));
		return parts.some((block, position) => block !== message.content[position]) ? {
			...message,
			content: parts
		} : message;
	});
	const projectTools = (tools) => tools.map((tool) => ({
		...tool,
		description: text(tool.description),
		parameters: json(tool.parameters)
	}));
	const tools = request.tools && projectTools(request.tools);
	const toolHistory = request.toolHistory && {
		tools: projectTools(request.toolHistory.tools),
		updates: request.toolHistory.updates.map((update) => ({
			...update,
			additions: projectTools(update.additions)
		}))
	};
	const system = request.system === void 0 ? void 0 : text(request.system);
	const stop = request.stop?.map((value) => text(value));
	const sanitizedMessages = replacements.size ? messages.map((message) => {
		if (message.role !== "assistant" || message.source.replayState === void 0) return message;
		const { replayState: _discarded, ...source } = message.source;
		return {
			...message,
			source
		};
	}) : messages;
	return {
		needsApproval,
		unapprovedUserText,
		unprojectable,
		replacements,
		request: {
			...request,
			messages: sanitizedMessages,
			tools,
			toolHistory,
			system,
			stop
		}
	};
}
function createOutboundAnswerDecoder(replacements) {
	const first = replacements.keys().next().value;
	const matcher = /\{\{DSH-SECRET-[a-f0-9]{16}\.\d{1,4}\}\}/gu;
	const prefix = first?.slice(0, first.lastIndexOf(".") + 1);
	const partials = /* @__PURE__ */ new Map();
	const restore = (text) => text.replace(matcher, (mark) => replacements.get(mark) ?? mark);
	const flush = (index) => {
		const tail = partials.get(index) ?? "";
		partials.delete(index);
		return restore(tail);
	};
	return {
		restore,
		flush,
		indexes: () => partials.keys(),
		clear: () => {
			partials.clear();
			replacements.clear();
		},
		push(index, value) {
			if (!prefix) return value;
			const text = (partials.get(index) ?? "") + value;
			partials.delete(index);
			let keep = 0;
			const end = Math.min(text.length, prefix.length + 5);
			for (let n = 1; n <= end; n++) {
				const tail = text.slice(-n);
				if (prefix.startsWith(tail) || tail.startsWith(prefix) && /^(?:\d{0,4}|\d{1,4}\})$/u.test(tail.slice(prefix.length))) keep = n;
			}
			if (keep) partials.set(index, text.slice(-keep));
			return restore(text.slice(0, text.length - keep));
		}
	};
}
/** Restore only user-visible prose, including placeholders split across deltas. */
async function* restoreOutboundAnswer(stream, replacements) {
	const decoder = createOutboundAnswerDecoder(replacements);
	try {
		for await (const chunk of stream) if (chunk.type === "text-delta" && replacements.size) {
			const text = decoder.push(chunk.index, chunk.text);
			if (text) yield {
				...chunk,
				text
			};
		} else if (chunk.type === "block-end" && chunk.block.type === "text") {
			const tail = decoder.flush(chunk.index);
			if (tail) yield {
				type: "text-delta",
				index: chunk.index,
				text: tail
			};
			yield {
				...chunk,
				block: {
					...chunk.block,
					text: decoder.restore(chunk.block.text)
				}
			};
		} else if (chunk.type === "finish") {
			for (const index of decoder.indexes()) yield {
				type: "text-delta",
				index,
				text: decoder.flush(index)
			};
			const { replayState: _discarded, ...terminal } = chunk;
			yield terminal;
		} else yield chunk;
	} finally {
		decoder.clear();
	}
}
function blocked(signal) {
	return {
		type: "finish",
		reason: {
			kind: signal?.aborted ? "aborted" : "error",
			failure: {
				code: "OUTBOUND_DLP",
				message: "Privacy Shield withheld sensitive model input."
			}
		}
	};
}
function installGlobalOutboundDlp(ctx, grants, isLoopback, shouldRestore = () => true) {
	const redispatched = /* @__PURE__ */ new WeakSet();
	ctx.on("llm/stream", async function* (request, next) {
		const shield = ctx.desktopPrivacyShield;
		const policy = shield.getConfig().dlp;
		if (redispatched.delete(request) || !policy || policy.mode === "off" || policy.bypassForLoopbackModels && isLoopback(request)) {
			yield* next();
			return;
		}
		const { sessionId, provider, model, signal } = request;
		const confirm = policy.mode === "warn-confirm";
		const reviewedText = /* @__PURE__ */ new Set();
		let projected = projectOutboundPrompt(request, policy.rules, confirm && sessionId ? (value) => {
			reviewedText.add(value);
			return grants.consume(sessionId, provider, model, value);
		} : void 0);
		if (!projected.needsApproval) {
			yield* next();
			return;
		}
		let decision = "unavailable";
		if (confirm && (projected.unapprovedUserText || projected.unprojectable) && sessionId && !signal?.aborted) {
			const controller = ctx.get("sessionController", false);
			const service = ctx.get("approval");
			try {
				const agent = (await controller?.resolveAgent(sessionId))?.agent;
				if (service && agent && String(agent.session.id) === sessionId && !signal?.aborted) {
					const en = projected.unprojectable ? "Privacy Shield could not safely mask this entire request. Send the assembled request to the selected model once?" : "Send the sensitive text in your current message to the selected model once? History and tool results will stay masked.";
					const zh = projected.unprojectable ? "隐私守护无法完整脱敏这次请求。是否允许将完整请求发送给当前模型一次？" : "是否允许将当前消息中的敏感文本发送给当前模型一次？历史消息和工具结果仍会脱敏。";
					shield.record("dlp", "prompted", "model-request", "outbound-confirmation");
					const answer = await service.request({
						agent,
						toolName: "privacy-outbound-request",
						signal,
						reason: en,
						displayReason: {
							en,
							zh,
							"zh-CN": zh
						}
					});
					if (answer !== "unavailable") decision = answer === "allowed-once" ? "approved" : "declined";
				}
			} catch {}
		}
		if (decision === "approved" && !signal?.aborted) {
			projected.replacements.clear();
			const sameRoute = request.provider === provider && request.model === model && request.sessionId === sessionId;
			if (sameRoute && projected.unprojectable) {
				yield* next();
				return;
			}
			projected = projectOutboundPrompt(request, policy.rules, (value) => sameRoute && reviewedText.has(value));
			if (!projected.needsApproval) {
				yield* next();
				return;
			}
		}
		if (!projected.unprojectable && !signal?.aborted && decision !== "declined") {
			shield.record("dlp", "scrubbed", "model-request", confirm ? "outbound-background-redacted" : "outbound-redacted");
			redispatched.add(projected.request);
			const current = ctx.get("userScope")?.currentScope();
			if (confirm || current?.source === "remote" || sessionId && !shouldRestore(sessionId)) projected.replacements.clear();
			yield* restoreOutboundAnswer(this.stream(projected.request), projected.replacements);
			return;
		}
		projected.replacements.clear();
		shield.record("dlp", "blocked-by-config", "model-request", "outbound-denied");
		yield blocked(signal);
	}, { prepend: true });
}
//#endregion
//#region src/prompt-privacy.ts
function foldHome(text, home) {
	if (!home || home === "/") return text;
	const escaped = [
		home,
		home.replaceAll("\\", "/"),
		JSON.stringify(home).slice(1, -1)
	].map((value) => value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&"));
	const prefix = new RegExp("(^|[\\s\"\\x27(=:])(?:" + escaped.join("|") + ")(?=$|[\\\\/\\s\"\\x27)])", home.includes("\\") ? "gi" : "g");
	return text.replace(prefix, "$1~");
}
function loopback(ctx, selection) {
	if (!selection) return false;
	const provider = ctx.get("llm")?.listConfigurableProviders().find((p) => p.provider === selection.provider);
	if (!provider) return false;
	let profile = (ctx.get("settings")?.describe({ redactSecrets: true }).find((s) => s.ns === provider.settingsNs))?.value;
	for (const key of provider.settingsPath) profile = profile && typeof profile === "object" ? Reflect.get(profile, key) : void 0;
	const endpoint = (profile && typeof profile === "object" ? Reflect.get(profile, "baseURL") : void 0) ?? (provider.baseURLEnv?.length ? void 0 : provider.defaultBaseURL);
	if (typeof endpoint !== "string") return false;
	try {
		const url = new URL(endpoint);
		return ["http:", "https:"].includes(url.protocol) && [
			"localhost",
			"127.0.0.1",
			"[::1]"
		].includes(url.hostname);
	} catch {
		return false;
	}
}
function createOutboundPromptDlp(ctx) {
	const pending = /* @__PURE__ */ new WeakMap();
	const external = /* @__PURE__ */ new Map();
	return {
		async withExternalDelivery(sessionId, run) {
			external.set(sessionId, (external.get(sessionId) ?? 0) + 1);
			try {
				return await run();
			} finally {
				const remaining = (external.get(sessionId) ?? 1) - 1;
				if (remaining === 0) external.delete(sessionId);
				else external.set(sessionId, remaining);
			}
		},
		shouldRestore(sessionId) {
			return !external.has(sessionId);
		},
		async protectAcpPrompt(text, approve) {
			const shield = ctx.desktopPrivacyShield;
			const { mode, rules } = shield.getConfig().dlp;
			if (mode === "off") return { text };
			const projected = projectOutboundPrompt({
				provider: "acp",
				model: "interactive",
				messages: [],
				system: text
			}, rules);
			if (!projected.needsApproval) return { text };
			if (!projected.unprojectable && (mode === "reversible-redact" || !approve)) {
				shield.record("dlp", "scrubbed", "acp-request", approve ? "outbound-redacted" : "outbound-background-redacted");
				const masked = { text: projected.request.system };
				if (approve) return {
					...masked,
					decoder: createOutboundAnswerDecoder(projected.replacements)
				};
				projected.replacements.clear();
				return masked;
			}
			projected.replacements.clear();
			if (mode === "warn-confirm" && approve) {
				shield.record("dlp", "prompted", "acp-request", "outbound-confirmation");
				if (await approve()) return { text };
			}
			shield.record("dlp", "blocked-by-config", "acp-request", "outbound-denied");
		},
		prepare(selection, texts, { unattended = false } = {}) {
			const shield = ctx.desktopPrivacyShield;
			const policy = shield.getConfig().dlp;
			if (policy.mode === "off" || policy.bypassForLoopbackModels && loopback(ctx, selection)) return texts;
			const findings = texts.map((text) => scanDlp(text, policy.rules));
			if (findings.every((hits) => hits.length === 0)) return texts;
			if (!unattended && policy.mode !== "reversible-redact") return void 0;
			const replacements = /* @__PURE__ */ new Map();
			const redacted = texts.map((text, index) => redactDlp(text, findings[index], replacements));
			for (const mark of replacements.keys()) if (texts.some((text) => text.includes(mark))) replacements.delete(mark);
			if (unattended) shield.record("dlp", "scrubbed", "model-request", "outbound-background-redacted");
			else pending.set(redacted, replacements);
			return redacted;
		},
		restore(parts, answer) {
			const replacements = pending.get(parts);
			if (!replacements) return answer;
			pending.delete(parts);
			return answer.replace(/\{\{REDACTED_SECRET_\d+\}\}/gu, (mark) => replacements.get(mark) ?? mark);
		}
	};
}
async function sessionLlmSelection(ctx, sessionId) {
	return (await ctx.get("sessionController")?.resolveAgent(sessionId))?.agent?.model.current();
}
async function isSessionLoopback(ctx, sessionId) {
	return loopback(ctx, await sessionLlmSelection(ctx, sessionId));
}
function installPromptPrivacy(ctx) {
	ctx.on("system-prompt/assemble", async (_assembly, context, next) => {
		const result = await next();
		if (!ctx.desktopPrivacyShield.getConfig().environment.foldUserHomeInPrompts || loopback(ctx, context.modelSelection ?? context.agent?.model.current())) return result;
		for (const entry of result.contexts) entry.text = foldHome(entry.text, homedir());
		return result;
	}, { prepend: true });
}
//#endregion
//#region src/index.ts
const inject = [
	"desktopPrivacyShield",
	"webServer",
	"userScope"
];
async function readObject(request) {
	const chunks = [];
	let size = 0;
	for await (const part of request) {
		const bytes = Buffer.from(part);
		size += bytes.length;
		if (size > 32768) throw new RangeError("body-too-large");
		chunks.push(bytes);
	}
	const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	if (!value || Array.isArray(value) || typeof value !== "object") throw new TypeError("invalid-input");
	return value;
}
function apply(ctx) {
	const grants = createOriginalSendGrants();
	const guard = createOutboundPromptDlp(ctx);
	ctx.provide("outboundPromptDlp", guard);
	installSensitiveReads(ctx);
	installPromptPrivacy(ctx);
	installGlobalOutboundDlp(ctx, grants, (request) => loopback(ctx, request), guard.shouldRestore);
	if (ctx.webServer.port !== 0) return;
	const service = ctx.desktopPrivacyShield;
	const handler = async (req, res, peer) => {
		const send = (status, data) => {
			res.writeHead(status, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store"
			});
			res.end(JSON.stringify(data));
		};
		const current = ctx.userScope.currentScope();
		const local = ctx.userScope.desktopScope();
		if (!local || current?.source !== "desktop" || current.principalId !== local.principalId || ctx.userScope.availabilityState() !== "ready" || peer?.principal.kind !== "owner" || req.headers["x-dsh-privacy-shield"] !== "1" || req.headers["sec-fetch-site"] === "cross-site" || req.socket.remoteAddress !== "127.0.0.1") {
			send(403, { error: "forbidden" });
			return;
		}
		const url = new URL(req.url ?? "/", "http://localhost");
		const action = url.pathname.slice(24);
		try {
			switch (req.method + " " + action) {
				case "GET state":
					send(200, service.state());
					return;
				case "PUT config":
					await service.update(await readObject(req));
					break;
				case "POST repair-application":
					if (!service.repairApplication) {
						send(404, { error: "not-found" });
						return;
					}
					await service.repairApplication();
					break;
				case "POST reset-anonymous-id":
					await service.resetAnonymousId();
					break;
				case "POST clear-audit":
					await service.clearAudit();
					break;
				case "POST self-check":
					send(200, await service.selfCheck());
					return;
				case "GET send-policy": {
					const id = asSessionId(url.searchParams.get("sessionId") ?? "");
					const loopback = id !== void 0 && ctx.userScope.canAccess(local, {
						kind: "session",
						sessionId: id
					}).allowed && await isSessionLoopback(ctx, id);
					send(200, {
						dlp: service.getConfig().dlp,
						loopback,
						hostProjection: true
					});
					return;
				}
				case "POST authorize-prompt": {
					const body = await readObject(req);
					const id = asSessionId(typeof body.sessionId === "string" ? body.sessionId : "");
					if (!id || typeof body.digest !== "string" || !ctx.userScope.canAccess(local, {
						kind: "session",
						sessionId: id
					}).allowed) {
						send(403, { error: "forbidden" });
						return;
					}
					const route = await sessionLlmSelection(ctx, id);
					if (!route?.provider || !route.model || service.getConfig().dlp.mode !== "warn-confirm") {
						send(409, { error: "unavailable" });
						return;
					}
					grants.authorize(id, route.provider, route.model, body.digest);
					send(200, { accepted: true });
					return;
				}
				case "POST dlp-event": {
					const { decision } = await readObject(req);
					if (typeof decision !== "string" || ![
						"redacted",
						"sent-original",
						"cancelled",
						"loopback-bypass"
					].includes(decision)) {
						send(400, { error: "invalid-decision" });
						return;
					}
					service.record("dlp", decision === "redacted" ? "scrubbed" : decision === "loopback-bypass" ? "allowed" : "prompted", "composer", decision);
					send(200, { accepted: true });
					return;
				}
				default:
					send(404, { error: "not-found" });
					return;
			}
			send(200, service.state());
		} catch (error) {
			const invalid = error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError;
			send(invalid ? 400 : 503, { error: invalid ? "invalid-input" : "operation-failed" });
		}
	};
	ctx.effect(() => ctx.webServer.register({
		path: privacyRoute,
		kind: "prefix",
		auth: "required",
		handler
	}));
}
//#endregion
export { apply, inject };
