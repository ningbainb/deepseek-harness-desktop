import { asSessionId } from "@ningbainb/dsh-user-scope";
import { scopeTarget } from "@deepseek-ai/dsh-scope";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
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
	if (full.split("/").includes("test-data")) return "test-data";
	if (full === normalize(scope.dshHome) + "/.credentials.yaml" || full.startsWith(normalize(scope.dshHome) + "/.credentials.yaml:")) return "dsh-credentials";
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
function pathFields(args) {
	if (!args || typeof args !== "object") return [];
	const record = args;
	const paths = [
		record.file_path,
		record.filePath,
		record.path,
		record.filename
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
		const displayReason = {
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
		for (const key of ["read", "readBytes"]) child.effect(() => decorateMethod(files, key, (original) => async function(scope, path, options, signal) {
			if (enabled()) {
				let cwd = scope.workspaceRoot;
				if (options?.baseFile) cwd = dirname(await realpath(resolve(cwd, options.baseFile)));
				const rule = await protectedRule(path, cwd);
				if (rule) await approval(rule, (await services.get("sessionController")?.resolveAgent(scope.sessionId))?.agent, "workspaceFiles." + key, signal, true);
			}
			return original.call(this, scope, path, options, signal);
		}));
	});
}
//#endregion
//#region src/core/dlp-scanner.ts
const defaultRules = {
	apiKeys: true,
	privateKeys: true,
	connectionStrings: true,
	highEntropy: true,
	piiAndInternalNet: false
};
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
		for (const m of text.matchAll(pattern)) if (!accept || accept(m[0])) matches.push({
			start: m.index,
			end: m.index + m[0].length,
			rule
		});
	}
	collect("privateKeys", /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g);
	collect("connectionStrings", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?|amqps?|mssql):\/\/[^\s/@:]+:[^\s/@]+@[^\s"'<>]+/gi);
	collect("apiKeys", /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{24,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{12,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|mfa\.[\w-]{20,}|[A-Za-z0-9_-]{24,28}\.[\w-]{6}\.[\w-]{25,})\b/g);
	collect("apiKeys", /(?<=\b(?:api[_-]?key|token|secret|password|authorization|cloudflare_api_token)\s{0,8}[:=]\s{0,8}["']?(?:Bearer )?)[\w.+/=-]{12,}/gi);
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
	return { prepare(selection, texts) {
		const policy = ctx.desktopPrivacyShield.getConfig().dlp;
		if (policy.mode === "off" || policy.bypassForLoopbackModels && loopback(ctx, selection)) return texts;
		const findings = texts.map((text) => scanDlp(text, policy.rules));
		if (findings.every((hits) => hits.length === 0)) return texts;
		if (policy.mode !== "reversible-redact") return void 0;
		const replacements = /* @__PURE__ */ new Map();
		return texts.map((text, index) => redactDlp(text, findings[index], replacements));
	} };
}
async function isSessionLoopback(ctx, sessionId) {
	return loopback(ctx, (await ctx.get("sessionController")?.resolveAgent(sessionId))?.agent?.model.current());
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
	ctx.provide("outboundPromptDlp", createOutboundPromptDlp(ctx));
	installSensitiveReads(ctx);
	installPromptPrivacy(ctx);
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
						loopback
					});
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
