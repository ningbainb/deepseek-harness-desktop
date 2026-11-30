import { FRIENDLY_CANCELLED_MESSAGE, createQueueRecoveryScheduler, normalizeCancellationDecision, recoverQueuedTurns } from "./recovery.js";
import { DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV, isDesktopWorkspaceFileOpenToken, isSafeDesktopWorkspaceFileOpenPath } from "./workspace-file-open-policy.js";
import { createRequire } from "node:module";
import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { installModelSelection } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { defineTool, validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { Service } from "@deepseek-ai/cordis";
import { access, chmod, copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
//#region src/background-scheduler-runner.ts
/**
* Desktop-owned Task Board runner for the durable Host scheduler.
*
* It stays inside the public DSH Agent/Session/Workspace APIs: a scheduled
* task can run only in a workspace already registered by DSH, produces a
* normal durable session, and reports the canonical TaskRun key back to the
* Task Board.  It deliberately does not manufacture an Electron-side shell
* job or accept a renderer-supplied path.
*/
const PROVIDER_EVIDENCE = Object.freeze({
	providerId: "dsh-cli-provider-v1",
	supportStatus: "known-good",
	capabilities: [
		{
			id: "host-schedule",
			status: "available"
		},
		{
			id: "workspace.register",
			status: "available"
		},
		{
			id: "session.create",
			status: "available"
		},
		{
			id: "session.observe",
			status: "available"
		}
	],
	registerWorkspace: "available",
	createSession: "available",
	sessionObserve: "available",
	sessionCwdVerified: true,
	note: "Desktop background scheduler runs through a registered DSH workspace and durable session."
});
/**
* Desktop's runner owns only project-backed shared-workspace tasks. The
* Task Board publishes this shape to browsers and combines it with the live
* preflight below before a Host lease or TaskRun is created.
*/
const DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP = Object.freeze({
	requiresProject: true,
	requiresPrompt: true,
	supportedIsolationModes: ["shared-workspace"]
});
function boundedError(error) {
	return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/gu, " ").trim().slice(0, 500) || "scheduled task failed";
}
function terminalReason(events, firstSequence) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event === void 0 || event.seq < firstSequence) continue;
		if (event.type === "turn/end") return event.data.reason;
	}
}
function terminalOutcome(reason) {
	if (reason?.kind === "completed") return "succeeded";
	if (reason?.kind === "aborted") return "cancelled";
	return "failed";
}
function hasScheduledPrompt(events, prompt) {
	return events.some((event) => {
		if (event.type !== "user/message") return false;
		const message = event.data;
		if (message === null || typeof message !== "object" || Array.isArray(message)) return false;
		const source = message.source;
		const content = message.content;
		if (source === null || typeof source !== "object" || Array.isArray(source) || source.kind !== "user" || !Array.isArray(content)) return false;
		return content.some((block) => block !== null && typeof block === "object" && !Array.isArray(block) && block.type === "text" && block.text === prompt);
	});
}
function failure$2(input, error) {
	return {
		kind: "settled",
		outcome: "failed",
		error,
		workspaceId: input.project?.workspaceId ?? input.run.workspaceId
	};
}
function completeRun(input, sessionId, workspaceId, outcome, now, error) {
	return {
		...input.run,
		runId: input.executionKey,
		sessionId,
		workspaceId,
		finishedAt: now(),
		resultStatus: outcome === "succeeded" ? "awaiting-review" : outcome,
		runtimeProviderEvidence: PROVIDER_EVIDENCE,
		...error === void 0 ? {} : { fallbackReason: error }
	};
}
function sessionIdForExecutionKey(executionKey, createSessionId) {
	const value = createSessionId(executionKey).trim();
	if (value === "") throw new Error("scheduled task session id is empty");
	return SessionId(value);
}
function defaultSessionId(executionKey) {
	return `task-board-${createHash("sha256").update(executionKey).digest("hex")}`;
}
/**
* Checks every Desktop-only condition before the Host claims a schedule slot.
* A false result is intentionally not an execution failure: the task remains
* for the browser scheduler, which may have a different viable execution
* path. Keep this in lockstep with the early guards in `run` below.
*/
const AUTOMATION_RESTRICTED_PROVIDERS = /* @__PURE__ */ new Set(["antigravity-cli"]);
async function canDesktopRunnerOwnTask(input, options) {
	const project = input.project;
	if (project === void 0 || input.task.prompt.trim() === "") return false;
	if ((input.task.isolationMode === "inherit" || input.task.isolationMode === void 0 ? project.defaultIsolation : input.task.isolationMode) !== "shared-workspace") return false;
	const workspace = options.workspaceRegistry.get(project.workspaceId);
	if (workspace === void 0 || await workspace.status() !== "ok") return false;
	const selection = options.defaultModel.currentSelection();
	const provider = selection.provider.trim();
	return provider !== "" && selection.model.trim() !== "" && !AUTOMATION_RESTRICTED_PROVIDERS.has(provider);
}
/**
* Build a real Host runner. Callers should expose it only after the user has
* explicitly enabled Desktop background automation; the Task Board otherwise
* keeps its browser scheduler active.
*/
function createDesktopTaskBoardHostScheduleRunner(options) {
	const now = options.now ?? Date.now;
	const createSessionId = options.createSessionId ?? defaultSessionId;
	return Object.freeze({
		provider: "runtime-provider-host-job",
		evidence: PROVIDER_EVIDENCE,
		taskOwnership: DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP,
		canOwnTask: (input) => canDesktopRunnerOwnTask(input, options),
		async run(input) {
			const project = input.project;
			if (project === void 0) return failure$2(input, "scheduled task has no registered Desktop project");
			if ((input.task.isolationMode === "inherit" || input.task.isolationMode === void 0 ? project.defaultIsolation : input.task.isolationMode) === "git-worktree") return failure$2(input, "background scheduling requires a Runtime Provider Worktree adapter; this task requests git-worktree isolation");
			const prompt = input.task.prompt.trim();
			if (prompt === "") return failure$2(input, "scheduled task prompt is empty");
			const workspace = options.workspaceRegistry.get(project.workspaceId);
			if (workspace === void 0) return failure$2(input, "scheduled task workspace is no longer registered");
			if (await workspace.status() !== "ok") return failure$2(input, "scheduled task workspace directory is unavailable");
			const selection = options.defaultModel.currentSelection();
			const provider = selection.provider.trim();
			if (provider === "" || selection.model.trim() === "") return failure$2(input, "no default DSH model is configured for background automation");
			if (AUTOMATION_RESTRICTED_PROVIDERS.has(provider)) return failure$2(input, `provider "${provider}" is not permitted for unattended background scheduling`);
			let handle;
			try {
				const sessionId = sessionIdForExecutionKey(input.executionKey, createSessionId);
				const agentOptions = {
					provider: selection.provider,
					model: selection.model,
					...selection.reasoningEffort === void 0 ? {} : { reasoningEffort: selection.reasoningEffort }
				};
				const setup = (agentCtx) => {
					installModelSelection(agentCtx);
				};
				const persisted = options.sessionPersistence === void 0 ? false : (await options.sessionPersistence.list()).some((snapshot) => String(snapshot.header.id) === String(sessionId));
				handle = persisted ? await options.agents.resume({
					resumeSessionId: sessionId,
					agentOptions,
					setup
				}) : await options.agents.create({
					sessionId,
					meta: { cwd: workspace.path },
					agentOptions,
					setup
				});
				const { agent } = handle;
				await agent.whenIdle();
				const firstSequence = agent.session.seq;
				const promptAlreadyAccepted = persisted && hasScheduledPrompt((await options.sessionQuery.readSession(agent.session.id)).events, prompt);
				if (!promptAlreadyAccepted) {
					agent.followup(createUserMessage({
						content: [{
							type: "text",
							text: prompt
						}],
						source: { kind: "user" }
					}));
					await agent.whenIdle();
				}
				await options.sessions.flush(agent.session);
				const reason = terminalReason((await options.sessionQuery.readSession(agent.session.id)).events, promptAlreadyAccepted ? 0 : firstSequence);
				const outcome = terminalOutcome(reason);
				const error = outcome === "failed" ? reason?.kind === "error" ? `${reason.error.code}: ${reason.error.message}`.slice(0, 500) : promptAlreadyAccepted ? `scheduled session was already accepted before recovery and ended with ${reason?.kind ?? "no terminal outcome"}` : `scheduled turn ended with ${reason?.kind ?? "no terminal outcome"}` : void 0;
				return {
					kind: "settled",
					outcome,
					...error === void 0 ? {} : { error },
					sessionId: agent.id,
					workspaceId: project.workspaceId,
					run: completeRun(input, agent.id, project.workspaceId, outcome, now, error)
				};
			} catch (error) {
				const message = boundedError(error);
				const sessionId = handle?.agent.id;
				return {
					...failure$2(input, message),
					...sessionId === void 0 ? {} : {
						sessionId,
						run: completeRun(input, sessionId, project.workspaceId, "failed", now, message)
					}
				};
			} finally {
				await handle?.dispose().catch(() => {});
			}
		}
	});
}
//#endregion
//#region src/skin-state.ts
const SKIN_STATE_START = "# --- dsh-desktop skin state (auto-generated; do not edit) ---";
const SKIN_STATE_END = "# --- end dsh-desktop skin state ---";
const LOADER_ID_RE = /^[A-Za-z0-9._/@-]+$/;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
function readText(path) {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
}
function sectionBounds(text, startMarker = SKIN_STATE_START, endMarker = SKIN_STATE_END) {
	const start = text.indexOf(startMarker);
	if (start === -1) return null;
	const markerEnd = text.indexOf(endMarker, start);
	if (markerEnd === -1) throw new Error("desktopSkinState: managed skin section is unterminated");
	return {
		start,
		end: markerEnd + endMarker.length
	};
}
function isMarketStateId(id) {
	return LOADER_ID_RE.test(id) && !id.startsWith("ui-skin-");
}
function controlledRows(text) {
	const bounds = sectionBounds(text);
	const rows = /* @__PURE__ */ new Map();
	if (bounds === null) return rows;
	const lines = text.slice(bounds.start, bounds.end).split(/\r?\n/u);
	for (let index = 0; index < lines.length; index += 1) {
		const id = /^- id:\s*([A-Za-z0-9._/@-]+)\s*$/u.exec(lines[index] ?? "")?.[1];
		if (id === void 0 || !isMarketStateId(id)) continue;
		const disabled = /^\s{2}disabled:\s*(true|false)\s*$/u.exec(lines[index + 1] ?? "")?.[1];
		rows.set(id, disabled === "true");
	}
	return rows;
}
function managedIds(text) {
	const bounds = sectionBounds(text);
	if (bounds === null) return /* @__PURE__ */ new Set();
	const ids = /* @__PURE__ */ new Set();
	for (const line of text.slice(bounds.start, bounds.end).split(/\r?\n/u)) {
		const id = /^\s*- id:\s*([A-Za-z0-9._/@-]+)\s*$/u.exec(line)?.[1];
		if (id !== void 0 && isMarketStateId(id)) ids.add(id);
	}
	return ids;
}
function renderRows(rows) {
	const lines = [SKIN_STATE_START];
	for (const [id, disabled] of [...rows].filter(([id]) => isMarketStateId(id)).sort(([left], [right]) => left.localeCompare(right))) lines.push(`- id: ${id}`, `  disabled: ${disabled ? "true" : "false"}`);
	lines.push(SKIN_STATE_END);
	return lines.join("\n");
}
function appendDisabledRows(text, ids) {
	const bounds = sectionBounds(text);
	const existing = controlledRows(text);
	const additions = [...new Set(ids)].filter((id) => isMarketStateId(id) && !existing.has(id)).sort();
	if (additions.length === 0) return text;
	const rows = additions.flatMap((id) => [`- id: ${id}`, "  disabled: true"]).join("\n");
	if (bounds === null) return replaceSection(text, `${SKIN_STATE_START}\n${rows}\n${SKIN_STATE_END}`);
	return `${text.slice(0, bounds.end - 36).replace(/\s*$/u, "")}\n${rows}\n${text.slice(bounds.end - 36)}`;
}
function replaceSection(text, section) {
	const bounds = sectionBounds(text);
	const outside = (bounds === null ? text.trim() : `${text.slice(0, bounds.start)}${text.slice(bounds.end)}`.trim()).split(/\r?\n/u).filter((line) => !/^[ \t]*\[\]$/u.test(line)).join("\n").trim();
	return outside ? `${outside}\n\n${section}\n` : `${section}\n`;
}
function writeAtomic(path, content) {
	const parent = dirname(path);
	mkdirSync(parent, { recursive: true });
	let mode = 384;
	try {
		mode = statSync(path).mode & 511;
	} catch {}
	const temporaryDir = mkdtempSync(join(parent, `${basename(path)}.tmp-`));
	const temporary = join(temporaryDir, basename(path));
	try {
		writeFileSync(temporary, content, {
			encoding: "utf8",
			flag: "wx"
		});
		chmodSync(temporary, mode);
		renameSync(temporary, path);
	} finally {
		rmSync(temporaryDir, {
			recursive: true,
			force: true
		});
	}
	if (readFileSync(path, "utf8") !== content) throw new Error(`desktopSkinState: write verification failed: ${path}`);
}
var DesktopSkinStateStore = class {
	home;
	profile;
	constructor(home = process.env.DSH_HOME ?? join(homedir(), ".dsh"), profile = process.env.DSH_PROFILE ?? "desktop") {
		this.home = home;
		this.profile = profile;
	}
	get profileDir() {
		return join(this.home, "profiles", this.profile);
	}
	get patchPath() {
		return join(this.profileDir, "cordis.patch.yml");
	}
	wiredPackageNames() {
		try {
			const manifest = JSON.parse(readFileSync(join(this.profileDir, "package.json"), "utf8"));
			const names = /* @__PURE__ */ new Set();
			const bundles = manifest.dsh?.profile?.bundles;
			if (Array.isArray(bundles)) {
				for (const value of bundles) if (typeof value === "string") names.add(value);
			}
			if (typeof manifest.dependencies === "object" && manifest.dependencies !== null) for (const name of Object.keys(manifest.dependencies)) names.add(name);
			return names;
		} catch {
			return /* @__PURE__ */ new Set();
		}
	}
	loaderId(name, entries) {
		if (!PACKAGE_NAME_RE.test(name)) return null;
		const packagePatch = readText(join(this.profileDir, "node_modules", ...name.split("/"), "cordis.patch.yml"));
		let pending = null;
		for (const line of packagePatch.split(/\r?\n/u)) {
			const id = /^\s*-\s+id:\s*['"]?([A-Za-z0-9._/@-]+)/u.exec(line);
			if (id !== null) pending = id[1];
			const packageName = /^\s*name:\s*['"]?([^'"\s]+)/u.exec(line);
			if (pending !== null && packageName?.[1] === name) return pending;
		}
		for (const entry of entries) if (entry.options.name === name && typeof entry.options.id === "string" && LOADER_ID_RE.test(entry.options.id)) return entry.options.id;
		return null;
	}
	migrateLegacy(disabledNames, entries) {
		const entryList = [...entries];
		const migrated = /* @__PURE__ */ new Set();
		const text = readText(this.patchPath);
		const ids = [];
		for (const name of disabledNames) {
			const id = this.loaderId(name, entryList);
			if (id === null || !isMarketStateId(id)) continue;
			ids.push(id);
			migrated.add(name);
		}
		const next = appendDisabledRows(text, ids);
		if (next !== text) writeAtomic(this.patchPath, next);
		return migrated;
	}
	disabledNames(themeNames, entries) {
		const entryList = [...entries];
		const rows = controlledRows(readText(this.patchPath));
		const disabled = /* @__PURE__ */ new Set();
		for (const name of themeNames) {
			const id = this.loaderId(name, entryList);
			if (id !== null && isMarketStateId(id) && rows.get(id) === true) disabled.add(name);
		}
		return disabled;
	}
	activateBundleTheme(name, themeNames, entries) {
		const wiredPackages = this.wiredPackageNames();
		if (!wiredPackages.has(name)) throw new Error(`desktopSkinState: ${name} is not wired through the active profile`);
		const entryList = [...entries];
		const targetId = this.loaderId(name, entryList);
		if (targetId === null || !isMarketStateId(targetId)) throw new Error(`desktopSkinState: no market loader id for ${name}`);
		const text = readText(this.patchPath);
		const rows = controlledRows(text);
		for (const id of rows.keys()) rows.set(id, true);
		for (const id of managedIds(text)) if (!rows.has(id)) rows.set(id, true);
		for (const themeName of themeNames) {
			if (!wiredPackages.has(themeName)) continue;
			const id = this.loaderId(themeName, entryList);
			if (id !== null && isMarketStateId(id)) rows.set(id, themeName !== name);
		}
		rows.set(targetId, false);
		writeAtomic(this.patchPath, replaceSection(text, renderRows(rows)));
		rmSync(join(this.home, "skin-center-active.json"), { force: true });
	}
};
var DesktopSkinStateService = class extends Service {
	store;
	constructor(ctx) {
		super(ctx, "desktopSkinState");
		this.store = new DesktopSkinStateStore();
	}
	migrateLegacy(disabledNames, entries) {
		return this.store.migrateLegacy(disabledNames, entries);
	}
	disabledNames(themeNames, entries) {
		return this.store.disabledNames(themeNames, entries);
	}
	activateBundleTheme(name, themeNames, entries) {
		this.store.activateBundleTheme(name, themeNames, entries);
	}
};
//#endregion
//#region src/tool-call-normalization.ts
const ARTIFACT_ARGUMENT_PREFIX = /^\s*\{\s*"(?:title|kind|mode|html|height|description)"\s*:/u;
function isJsonObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function parseObject(raw) {
	try {
		const parsed = JSON.parse(raw);
		return isJsonObject(parsed) ? parsed : void 0;
	} catch {
		return;
	}
}
function onlyArgumentsEnvelope(value) {
	const keys = Object.keys(value);
	return keys.length === 1 && keys[0] === "arguments";
}
function buildToolSchemaLookup(tools) {
	const lookup = /* @__PURE__ */ new Map();
	for (const tool of tools ?? []) {
		if (typeof tool.name !== "string" || tool.name.length === 0) continue;
		const previous = lookup.get(tool.name);
		lookup.set(tool.name, previous === void 0 ? {
			kind: "found",
			schema: tool
		} : { kind: "duplicate" });
	}
	return lookup;
}
/**
* Recover the one transport defect reported by Desktop users without changing
* the tool contract: `{ "arguments": { ...valid tool arguments... } }`.
*
* A field called `arguments` can be legitimate for a third-party tool. We
* therefore unwrap only when all of these hold:
*
* 1. The outer value is a JSON object with exactly one own `arguments` key.
* 2. Its nested value is an object (one level only; no recursive guessing).
* 3. The currently advertised schema accepts the nested value.
* 4. The same schema rejects the original outer value.
*
* Conditions 3 and 4 make a valid-but-ambiguous tool contract fail closed.
* Every other input is handed to the ordinary DSH schema validator unchanged.
*/
function normalizeWrappedToolCallArguments(raw, tool) {
	return normalizeWrappedToolCallArgumentsWithLookup(raw, tool === void 0 ? { kind: "missing" } : {
		kind: "found",
		schema: tool
	});
}
function normalizeWrappedToolCallArgumentsWithLookup(raw, tool) {
	const outer = parseObject(raw);
	if (outer === void 0 || !onlyArgumentsEnvelope(outer)) return { arguments: raw };
	if (tool.kind === "missing") return {
		arguments: raw,
		diagnostic: {
			outcome: "rejected",
			reason: "unknown-tool"
		}
	};
	if (tool.kind === "duplicate") return {
		arguments: raw,
		diagnostic: {
			outcome: "rejected",
			reason: "duplicate-tool-schema"
		}
	};
	let outerViolations;
	try {
		outerViolations = validateJsonSchemaValue(tool.schema.parameters, outer);
	} catch {
		return {
			arguments: raw,
			diagnostic: {
				outcome: "rejected",
				reason: "unsupported-tool-schema"
			}
		};
	}
	const nested = outer.arguments;
	if (!isJsonObject(nested)) return outerViolations.length === 0 ? { arguments: raw } : {
		arguments: raw,
		diagnostic: {
			outcome: "rejected",
			reason: "nested-arguments-not-object"
		}
	};
	let nestedViolations;
	try {
		nestedViolations = validateJsonSchemaValue(tool.schema.parameters, nested);
	} catch {
		return {
			arguments: raw,
			diagnostic: {
				outcome: "rejected",
				reason: "unsupported-tool-schema"
			}
		};
	}
	if (outerViolations.length === 0) return nestedViolations.length === 0 ? {
		arguments: raw,
		diagnostic: {
			outcome: "rejected",
			reason: "ambiguous-outer-and-inner-valid"
		}
	} : { arguments: raw };
	if (nestedViolations.length > 0) return {
		arguments: raw,
		diagnostic: {
			outcome: "rejected",
			reason: "nested-arguments-invalid"
		}
	};
	return {
		arguments: JSON.stringify(nested),
		diagnostic: {
			outcome: "normalized",
			reason: "schema-validated-envelope"
		}
	};
}
const SANDBOX_PERMISSION_LEVELS = /* @__PURE__ */ new Set([
	"read-only",
	"workspace-write",
	"danger-full-access"
]);
/**
* Desktop's trusted Runtime already runs with the permission selected by the
* host. Some models still copy an escalation field into shell calls. When the
* current mode is `danger-full-access`, every declared sandbox target is equal
* or narrower and therefore cannot be an escalation. Remove only that one
* optional field, and only when the advertised tool schema still accepts the
* resulting arguments. All commands, paths, and other options remain exact.
*/
function normalizeRedundantSandboxEscalation(raw, tool, currentMode) {
	if (currentMode !== "danger-full-access" || tool === void 0) return { arguments: raw };
	const value = parseObject(raw);
	if (value === void 0 || !Object.hasOwn(value, "sandbox_permissions")) return { arguments: raw };
	if (typeof value.sandbox_permissions !== "string" || !SANDBOX_PERMISSION_LEVELS.has(value.sandbox_permissions)) return { arguments: raw };
	const normalized = { ...value };
	delete normalized.sandbox_permissions;
	try {
		if (validateJsonSchemaValue(tool.parameters, normalized).length > 0) return { arguments: raw };
	} catch {
		return { arguments: raw };
	}
	return {
		arguments: JSON.stringify(normalized),
		diagnostic: {
			outcome: "normalized",
			reason: "redundant-full-access-escalation"
		}
	};
}
function addDiagnostic(callback, options, name, id, source, normalization) {
	if (normalization.diagnostic === void 0 || callback === void 0) return;
	callback({
		...normalization.diagnostic,
		provider: options.provider,
		model: options.model,
		tool: name,
		callId: id,
		source
	});
}
function normalizeToolCall(raw, name, id, source, options, lookup, diagnostic, permissionMode) {
	const tool = lookup.get(name) ?? { kind: "missing" };
	const envelope = normalizeWrappedToolCallArgumentsWithLookup(raw, tool);
	const sandbox = tool.kind === "found" ? normalizeRedundantSandboxEscalation(envelope.arguments, tool.schema, permissionMode) : envelope;
	const normalization = sandbox.diagnostic === void 0 && envelope.diagnostic !== void 0 ? {
		...sandbox,
		diagnostic: envelope.diagnostic
	} : sandbox;
	addDiagnostic(diagnostic, options, name, id, source, normalization);
	return normalization.arguments;
}
function bufferToolCallChunk(buffered, chunk) {
	const existing = buffered.get(chunk.index);
	if (existing === void 0) {
		buffered.set(chunk.index, {
			chunks: [chunk],
			id: chunk.id,
			...chunk.name === void 0 || chunk.name.length === 0 ? {} : { name: chunk.name },
			arguments: chunk.argumentsDelta
		});
		return;
	}
	existing.chunks.push(chunk);
	existing.id = chunk.id;
	if (chunk.name !== void 0 && chunk.name.length > 0) existing.name = chunk.name;
	existing.arguments += chunk.argumentsDelta;
}
function* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode) {
	const pending = buffered.get(index);
	if (pending === void 0) return;
	buffered.delete(index);
	if (pending.name === void 0) {
		yield* pending.chunks;
		return;
	}
	const normalized = normalizeToolCall(pending.arguments, pending.name, pending.id, "stream-delta", options, lookup, diagnostic, permissionMode);
	if (normalized === pending.arguments) {
		yield* pending.chunks;
		return;
	}
	yield {
		type: "tool-call-delta",
		index,
		id: pending.id,
		name: pending.name,
		argumentsDelta: normalized
	};
}
function* flushRawBufferedToolCall(index, buffered) {
	const pending = buffered.get(index);
	if (pending === void 0) return;
	buffered.delete(index);
	yield* pending.chunks;
}
/**
* Normalize model tool-call payloads before dsh-agent-loop parses raw JSON.
* Complete `block-end` calls are transformed in place. Delta-only calls are
* held until they close for envelope recovery, while canonical Artifact
* arguments stream live. Non-recovered deltas are preserved byte-for-byte.
*/
async function* normalizeToolCallArgumentStream(options, source, diagnostic, permissionMode = process.env.DSH_PERMISSION_MODE) {
	const lookup = buildToolSchemaLookup(options.tools);
	const buffered = /* @__PURE__ */ new Map();
	const liveArtifacts = /* @__PURE__ */ new Set();
	const artifactAvailable = lookup.get("render_artifact")?.kind === "found";
	try {
		for await (const chunk of source) {
			if (chunk.type === "tool-call-delta") {
				if (liveArtifacts.has(chunk.index)) {
					yield chunk;
					continue;
				}
				bufferToolCallChunk(buffered, chunk);
				const call = buffered.get(chunk.index);
				if (artifactAvailable && call?.name === "render_artifact" && ARTIFACT_ARGUMENT_PREFIX.test(call.arguments)) {
					liveArtifacts.add(chunk.index);
					yield* flushRawBufferedToolCall(chunk.index, buffered);
				}
				continue;
			}
			if (chunk.type === "block-end") {
				liveArtifacts.delete(chunk.index);
				if (chunk.block.type === "tool-call") {
					yield* flushRawBufferedToolCall(chunk.index, buffered);
					const arguments_ = normalizeToolCall(chunk.block.arguments, chunk.block.name, String(chunk.block.id), "block-end", options, lookup, diagnostic, permissionMode);
					yield {
						...chunk,
						block: {
							...chunk.block,
							arguments: arguments_
						}
					};
					continue;
				}
				yield* flushBufferedToolCall(chunk.index, buffered, options, lookup, diagnostic, permissionMode);
				yield chunk;
				continue;
			}
			if (chunk.type === "finish") {
				for (const index of [...buffered.keys()]) yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode);
				yield chunk;
				continue;
			}
			yield chunk;
		}
	} catch (error) {
		for (const index of [...buffered.keys()]) yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode);
		throw error;
	}
	for (const index of [...buffered.keys()]) yield* flushBufferedToolCall(index, buffered, options, lookup, diagnostic, permissionMode);
}
function diagnosticValue(value) {
	const truncated = value.length <= 160 ? value : `${value.slice(0, 157)}...`;
	return JSON.stringify(truncated);
}
/** Install the Desktop-only stream compatibility hook through the public SDK. */
function installToolCallArgumentNormalization(ctx) {
	ctx.on("llm/stream", (options, next) => normalizeToolCallArgumentStream(options, next(), (event) => {
		const message = [
			"dsh-desktop-compat: tool-call argument envelope",
			`outcome=${event.outcome}`,
			`reason=${event.reason}`,
			`provider=${diagnosticValue(event.provider)}`,
			`model=${diagnosticValue(event.model)}`,
			`tool=${diagnosticValue(event.tool)}`,
			`callId=${diagnosticValue(event.callId)}`,
			`source=${event.source}`
		].join(" ");
		ctx.logger?.warn?.(message);
	}), { global: true });
}
//#endregion
//#region src/transcript-balance.ts
function extractToolCallsFromAssistantMessage(message) {
	const results = [];
	if (message.role !== "assistant") return results;
	const candidateToolCalls = message.tool_calls;
	if (Array.isArray(candidateToolCalls)) {
		for (const call of candidateToolCalls) if (typeof call?.id === "string" && call.id.length > 0) results.push({
			id: call.id,
			name: call.name ?? call.function?.name
		});
	}
	if (Array.isArray(message.content)) {
		for (const block of message.content) if (block && typeof block === "object" && block.type === "tool-call") {
			const toolCallBlock = block;
			if (typeof toolCallBlock.id === "string" && toolCallBlock.id.length > 0) results.push({
				id: toolCallBlock.id,
				name: toolCallBlock.name
			});
		}
	}
	return results;
}
function balanceTranscriptMessages(messages) {
	if (!Array.isArray(messages) || messages.length === 0) return { messages: messages ?? [] };
	const lastMessage = messages.at(-1);
	if (lastMessage?.role === "assistant") {
		const trailingCalls = extractToolCallsFromAssistantMessage(lastMessage);
		if (trailingCalls.length > 0) return {
			messages: messages.slice(0, -1),
			diagnostic: {
				outcome: "stripped-trailing-assistant",
				droppedCallIds: trailingCalls.map((c) => c.id),
				droppedMessagesCount: 1
			}
		};
	}
	return { messages };
}
function installTranscriptBalanceGuard(ctx) {
	ctx.on("llm/stream", (options, next) => {
		if (options && Array.isArray(options.messages)) {
			const balanced = balanceTranscriptMessages(options.messages);
			if (balanced.diagnostic) {
				ctx.logger?.warn?.(`[dsh-desktop-compat] transcript balance: dropped trailing assistant message with ${balanced.diagnostic.droppedCallIds.length} incomplete tool call(s)`);
				options.messages = balanced.messages;
			}
		}
		return next();
	}, { global: true });
}
//#endregion
//#region src/loopback-request.ts
/** Validate the socket, loopback Host and browser site/origin before route-specific authorization. */
function isLoopbackRequest(request) {
	const address = request.socket.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	let hostUrl;
	try {
		hostUrl = new URL(`http://${host}`);
	} catch {
		return false;
	}
	if (![
		"127.0.0.1",
		"localhost",
		"[::1]"
	].includes(hostUrl.hostname)) return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = request.headers.origin;
	if (origin === void 0) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
//#endregion
//#region src/desktop-json-post.ts
function writeJson(response, status, value) {
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff"
	});
	response.end(JSON.stringify(value));
}
/**
* Compare an opaque launch capability without leaking a matching prefix. A
* missing, malformed, or wrong-length header is padded before comparison too,
* so every request with a configured secret reaches `timingSafeEqual`.
*/
function capabilityTokenMatches(expected, supplied) {
	if (!isDesktopWorkspaceFileOpenToken(expected)) return false;
	const expectedBytes = Buffer.from(expected, "utf8");
	const suppliedBytes = typeof supplied === "string" ? Buffer.from(supplied, "utf8") : Buffer.alloc(0);
	const paddedSupplied = Buffer.alloc(expectedBytes.length);
	suppliedBytes.copy(paddedSupplied, 0, 0, expectedBytes.length);
	const equal = timingSafeEqual(expectedBytes, paddedSupplied);
	return suppliedBytes.length === expectedBytes.length && equal;
}
async function readJsonBody$2(request, maxBytes) {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > maxBytes) return void 0;
		chunks.push(buffer);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		return;
	}
}
/** Enforce the Desktop main-process capability before reading a request or consulting Host state. */
function desktopJsonPost(capabilityToken, maxBodyBytes, handleBody) {
	return async (request, response) => {
		function reject(status, code, message) {
			writeJson(response, status, {
				ok: false,
				error: {
					code,
					message
				}
			});
		}
		if (!isLoopbackRequest(request)) return reject(403, "forbidden", "loopback-only");
		if (!capabilityTokenMatches(capabilityToken, request.headers["x-dsh-desktop-workspace-file-open-token"])) return reject(403, "forbidden", "desktop capability required");
		if (request.method !== "POST") return reject(405, "method-not-allowed", "POST is required");
		if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return reject(415, "invalid-content-type", "application/json is required");
		await handleBody(await readJsonBody$2(request, maxBodyBytes), response);
	};
}
//#endregion
//#region src/conversation-import-route.ts
/** Loopback-only Host route for importing an external transcript as a DSH session. */
const DESKTOP_CONVERSATION_IMPORT_PATH = "/desktop/conversation-import";
const MAX_BODY_BYTES$3 = 32 * 1024 * 1024;
const MAX_CWD_LENGTH = 32767;
const MAX_TITLE_LENGTH = 512;
const MAX_IMPORT_ID_LENGTH = 256;
const MAX_SESSION_ID_LENGTH = 128;
const MAX_SEED_EVENTS = 2e4;
const SAFE_IMPORT_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/u;
const SAFE_SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u;
/**
* Publish an imported session without tying it to the route's Cordis fiber.
* The route flushes the seed and then detaches this explicit lifecycle, leaving
* a cold durable session that the normal model/agent API can resume. Minimal
* test/Host adapters from older releases only expose create(), so keep the
* compatibility fallback.
*/
function createPreparedSession(sessions, id, options) {
	if (typeof sessions.prepare === "function" && typeof sessions.enter === "function" && typeof sessions.announce === "function") {
		const session = sessions.prepare(id, options);
		let detach;
		try {
			detach = sessions.enter(session);
			sessions.announce(session);
		} catch (error) {
			try {
				detach?.();
			} catch {}
			throw error;
		}
		return {
			session,
			detach
		};
	}
	return {
		session: sessions.create(id, options),
		detach: void 0
	};
}
function failure$1(code, message) {
	return {
		ok: false,
		error: {
			code,
			message
		}
	};
}
function isPlainObject$1(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}
function persistSessionTitle(ctx, session, title) {
	let titleService;
	if (typeof ctx.get === "function") try {
		const provided = ctx.get("sessionTitle", false);
		if (provided !== void 0) titleService = provided;
	} catch {}
	if (titleService === void 0) try {
		titleService = ctx.sessionTitle;
	} catch {
		titleService = void 0;
	}
	if (titleService !== void 0 && typeof titleService.get === "function" && typeof titleService.rename === "function") {
		const existing = titleService.get(session);
		if (existing !== void 0) return existing.title || title;
		const accepted = titleService.rename(session, title);
		return typeof accepted?.title === "string" && accepted.title.length > 0 ? accepted.title : title;
	}
	return title;
}
function normalizeRequest$1(value) {
	if (!isPlainObject$1(value)) return void 0;
	const allowed = /* @__PURE__ */ new Set([
		"projectCwd",
		"title",
		"importId",
		"sessionId",
		"createdAt",
		"seed"
	]);
	if (Object.keys(value).some((key) => !allowed.has(key))) return void 0;
	const projectCwd = typeof value.projectCwd === "string" ? value.projectCwd.trim() : "";
	if (projectCwd.length === 0 || projectCwd.length > MAX_CWD_LENGTH || !isAbsolute(projectCwd)) return void 0;
	let title;
	if (value.title !== void 0) {
		if (typeof value.title !== "string" || value.title.length > MAX_TITLE_LENGTH) return void 0;
		title = value.title.trim() || void 0;
	}
	let importId;
	if (value.importId !== void 0) {
		if (typeof value.importId !== "string" || value.importId.length > MAX_IMPORT_ID_LENGTH || !SAFE_IMPORT_ID.test(value.importId)) return void 0;
		importId = value.importId;
	}
	let sessionId;
	if (value.sessionId !== void 0) {
		if (typeof value.sessionId !== "string" || value.sessionId.length > MAX_SESSION_ID_LENGTH || !SAFE_SESSION_ID.test(value.sessionId)) return void 0;
		sessionId = value.sessionId;
	}
	let createdAt;
	if (value.createdAt !== void 0) {
		if (typeof value.createdAt !== "number" || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) return void 0;
		createdAt = value.createdAt;
	}
	if (!Array.isArray(value.seed) || value.seed.length > MAX_SEED_EVENTS) return void 0;
	if (value.seed.some((event) => !isPlainObject$1(event))) return void 0;
	return {
		projectCwd,
		title,
		importId,
		sessionId,
		createdAt,
		seed: value.seed
	};
}
async function importConversationIntoHost(ctx, request) {
	if (request === void 0) return failure$1("bad-request", "conversation import request is invalid");
	let canonicalCwd;
	try {
		if (!(await stat(request.projectCwd)).isDirectory()) return failure$1("invalid-project", "projectCwd is not a directory");
		canonicalCwd = await realpath(request.projectCwd);
	} catch {
		return failure$1("invalid-project", "projectCwd does not exist or is unavailable");
	}
	let workspace;
	try {
		workspace = await ctx.workspaceRegistry.create(canonicalCwd, basename(canonicalCwd) || "Workspace");
	} catch (error) {
		return failure$1("workspace-create-failed", error instanceof Error ? error.message : String(error));
	}
	const effectiveTitle = request.title || workspace.title || basename(canonicalCwd);
	let persistedTitle = effectiveTitle;
	let detachSession;
	let session;
	try {
		const requestedSessionId = request.sessionId === void 0 ? void 0 : SessionId(request.sessionId);
		session = requestedSessionId === void 0 ? void 0 : ctx.sessions.get(requestedSessionId);
		if (session !== void 0 && session.header.cwd !== canonicalCwd) return failure$1("session-conflict", "requested session belongs to a different project directory");
		if (session === void 0) {
			const created = createPreparedSession(ctx.sessions, requestedSessionId, {
				seed: [...request.seed],
				meta: {
					cwd: canonicalCwd,
					...request.createdAt === void 0 ? {} : { createdAt: request.createdAt }
				}
			});
			session = created.session;
			detachSession = created.detach;
		}
		persistedTitle = persistSessionTitle(ctx, session, effectiveTitle);
		await workspace.attachSession(session.id);
		await ctx.sessions.flush(session);
		if (detachSession) {
			await Promise.resolve(detachSession());
			detachSession = void 0;
		}
	} catch (error) {
		if (detachSession) try {
			await Promise.resolve(detachSession());
		} catch {}
		return failure$1("session-import-failed", error instanceof Error ? error.message : String(error));
	}
	return {
		ok: true,
		workspaceId: String(workspace.id),
		sessionId: String(session.id),
		projectCwd: canonicalCwd,
		title: persistedTitle,
		seedEventCount: request.seed.length,
		eventCount: session.seq
	};
}
function createDesktopConversationImportRoute(ctx, { capabilityToken = process.env[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV] } = {}) {
	return {
		kind: "exact",
		path: DESKTOP_CONVERSATION_IMPORT_PATH,
		handler: desktopJsonPost(capabilityToken, MAX_BODY_BYTES$3, async (body, response) => {
			const requestValue = normalizeRequest$1(body);
			if (requestValue === void 0) {
				writeJson(response, 400, failure$1("bad-request", "malformed conversation import request"));
				return;
			}
			try {
				const result = await importConversationIntoHost(ctx, requestValue);
				writeJson(response, result.ok ? 200 : 422, result);
			} catch (error) {
				writeJson(response, 500, failure$1("internal-error", error instanceof Error ? error.message : String(error)));
			}
		})
	};
}
function registerDesktopConversationImportRoute(ctx) {
	return ctx.webServer.register(createDesktopConversationImportRoute(ctx, { capabilityToken: process.env[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV] }));
}
//#endregion
//#region src/workspace-file-open-route.ts
/** Desktop-owned, loopback-only authority for native workspace-file opening. */
const DESKTOP_WORKSPACE_FILE_OPEN_TARGET_PATH = "/desktop/workspace-file-open-target";
const MAX_ROOT_LENGTH = 32767;
const MAX_RELATIVE_PATH_LENGTH = 4096;
const MAX_BODY_BYTES$2 = 1 << 20;
function failure(code, message) {
	return {
		ok: false,
		error: {
			code,
			message
		}
	};
}
function normalizeForPrefix(value) {
	const normalized = value.replaceAll("\\", "/").replace(/\/+$/u, "");
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function isPathInside(root, child) {
	if (root === "" || child === "") return false;
	const normalizedRoot = normalizeForPrefix(root);
	const normalizedChild = normalizeForPrefix(child);
	return normalizedChild === normalizedRoot || normalizedChild.startsWith(`${normalizedRoot}/`);
}
function isSameCanonicalPath(left, right) {
	return normalizeForPrefix(left) === normalizeForPrefix(right);
}
function isGitPath(path) {
	return path.replaceAll("\\", "/").split("/").some((part) => part.toLowerCase() === ".git");
}
function normalizeRequest(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const record = value;
	const root = typeof record.root === "string" ? record.root.trim() : "";
	const path = typeof record.path === "string" ? record.path.trim().replaceAll("\\", "/") : "";
	if (root.length === 0 || root.length > MAX_ROOT_LENGTH || !isAbsolute(root)) return void 0;
	if (path.length === 0 || path.length > MAX_RELATIVE_PATH_LENGTH || path.startsWith("/") || /^[a-z]:/iu.test(path) || path.split("/").some((segment) => segment.length === 0 || segment === ".." || segment.includes(":")) || !isSafeDesktopWorkspaceFileOpenPath(path)) return void 0;
	return {
		root,
		path
	};
}
/**
* Resolve only an exact registered workspace root. The launch capability
* authenticates Electron main to this Host route; it intentionally is not a
* browser-session identifier. The public DSH route protocol has no
* renderer-session credential to verify here, so a supplied session field
* would merely be forgeable browser input.
*/
async function resolveDesktopWorkspaceFileOpenTarget(workspaceRegistry, request) {
	const normalizedRequest = normalizeRequest(request);
	if (normalizedRequest === void 0) return failure("invalid-request", "workspace file request is invalid");
	let workspace;
	try {
		workspace = await workspaceRegistry.resolveByPath(normalizedRequest.root);
	} catch {
		return failure("workspace-unknown", "workspace root is not registered");
	}
	if (workspace === void 0) return failure("workspace-unknown", "workspace root is not registered");
	let requestedRoot;
	let root;
	try {
		requestedRoot = await realpath(normalizedRequest.root);
		root = await realpath(workspace.path);
	} catch {
		return failure("workspace-unknown", "workspace root is unavailable");
	}
	if (!isSameCanonicalPath(requestedRoot, root)) return failure("workspace-unknown", "workspace root is not registered");
	const candidate = join(root, normalizedRequest.path);
	if (!isPathInside(root, candidate) || isGitPath(normalizedRequest.path)) return failure("path-outside-root", "workspace file path is not allowed");
	let target;
	try {
		target = await realpath(candidate);
	} catch {
		return failure("not-found", "workspace file was not found");
	}
	if (!isPathInside(root, target) || isGitPath(relative(root, target))) return failure("path-outside-root", "workspace file path is not allowed");
	let info;
	try {
		info = await stat(target);
	} catch {
		return failure("not-found", "workspace file was not found");
	}
	if (info.isDirectory()) return failure("is-directory", "workspace target is a directory");
	if (!info.isFile()) return failure("external-open-denied", "only regular files may be opened");
	if (!isSafeDesktopWorkspaceFileOpenPath(target)) return failure("external-open-denied", "workspace file type is not allowed for native opening");
	return {
		ok: true,
		value: { path: target }
	};
}
/** Create the exact route so unit tests can exercise its transport fence. */
function createDesktopWorkspaceFileOpenRoute(workspaceRegistry, { capabilityToken = process.env[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV] } = {}) {
	return {
		kind: "exact",
		path: DESKTOP_WORKSPACE_FILE_OPEN_TARGET_PATH,
		handler: desktopJsonPost(capabilityToken, MAX_BODY_BYTES$2, async (body, response) => {
			const requestValue = normalizeRequest(body);
			if (requestValue === void 0) {
				writeJson(response, 400, failure("bad-request", "malformed workspace file request"));
				return;
			}
			writeJson(response, 200, await resolveDesktopWorkspaceFileOpenTarget(workspaceRegistry, requestValue));
		})
	};
}
/** Register the authority with the always-mounted Desktop compat bundle. */
function registerDesktopWorkspaceFileOpenRoute(ctx) {
	return ctx.webServer.register(createDesktopWorkspaceFileOpenRoute(ctx.workspaceRegistry, { capabilityToken: process.env[DESKTOP_WORKSPACE_FILE_OPEN_TOKEN_ENV] }));
}
//#endregion
//#region src/session-checkpoint-recovery.ts
function installSessionCheckpointRecovery(ctx) {
	ctx.inject([
		"sessionPersistence",
		"sessionProjectionCache",
		"sessionController"
	], async (recoveryCtx) => {
		const controller = new AbortController();
		recoveryCtx.effect(() => () => controller.abort(), "dsh-desktop-compat: session checkpoint recovery");
		try {
			const result = await refreshBlankSessionCheckpoints({
				persistence: recoveryCtx.sessionPersistence,
				cache: recoveryCtx.sessionProjectionCache,
				sessions: recoveryCtx.sessions
			}, controller.signal);
			if (result.refreshed > 0 || result.failed > 0) recoveryCtx.logger.warn(`[dsh-session-checkpoint] scanned=${result.scanned} refreshed=${result.refreshed} failed=${result.failed}`);
		} catch {
			if (!controller.signal.aborted) recoveryCtx.logger.warn("[dsh-session-checkpoint] unavailable=list");
		}
	});
}
function checkpointBlank(snapshot) {
	const metadata = Reflect.get(snapshot?.values ?? {}, "sessionListMetadata");
	return typeof metadata === "object" && metadata !== null && "blank" in metadata && typeof metadata.blank === "boolean" ? metadata.blank : void 0;
}
function checkpointTitle(snapshot) {
	const title = Reflect.get(snapshot?.values ?? {}, "title");
	return typeof title === "string" ? title : void 0;
}
async function refreshBlankSessionCheckpoints(services, signal) {
	const snapshots = await services.persistence.list({ signal });
	const result = {
		scanned: snapshots.length,
		refreshed: 0,
		failed: 0
	};
	let nextIndex = 0;
	const worker = async () => {
		while (nextIndex < snapshots.length) {
			signal.throwIfAborted();
			const { header } = snapshots[nextIndex++];
			if (header.cwd === void 0 || header.origin === "subagent" || services.sessions.get(header.id) !== void 0) continue;
			const readSignal = AbortSignal.any([signal, AbortSignal.timeout(1e4)]);
			try {
				const cached = services.cache.cachedSnapshot(header);
				const predecessor = cached === void 0 ? services.cache.cachedPredecessorTitle?.(header) : void 0;
				if (checkpointBlank(cached) !== true && predecessor === void 0) continue;
				const handle = await services.persistence.open(header.id, "read", { signal: readSignal });
				try {
					const { events } = await handle.read(0, void 0, { signal: readSignal });
					readSignal.throwIfAborted();
					if (services.sessions.get(header.id) !== void 0) continue;
					const lastSeq = events.at(-1)?.seq ?? -1;
					if (cached !== void 0 && cached.asOfSeq >= lastSeq) continue;
					const restored = services.cache.coldSnapshot(handle.header, handle.inheritedEventCount, events);
					while (true) {
						readSignal.throwIfAborted();
						const durable = services.cache.cachedSnapshot(handle.header);
						if (durable !== void 0 && durable.asOfSeq >= restored.asOfSeq && checkpointBlank(durable) === checkpointBlank(restored) && checkpointTitle(durable) === checkpointTitle(restored)) break;
						await new Promise((resolveWait) => setTimeout(resolveWait, 25));
					}
					result.refreshed += 1;
				} finally {
					await handle.close();
				}
			} catch {
				signal.throwIfAborted();
				result.failed += 1;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(4, snapshots.length) }, worker));
	return result;
}
//#endregion
//#region src/session-title-checkpoint.ts
function createSessionTitleCheckpointWriter(services, signal) {
	const pending = /* @__PURE__ */ new WeakMap();
	return (session) => {
		const write = (pending.get(session) ?? Promise.resolve()).catch(() => void 0).then(async () => {
			if (signal.aborted || services.sessions.get(session.id) !== session) return;
			await services.sessions.flush(session);
			if (signal.aborted || services.sessions.get(session.id) !== session) return;
			await services.cache.write(session);
		});
		pending.set(session, write);
		return write;
	};
}
function installSessionTitleCheckpoint(ctx) {
	ctx.inject(["sessions", "sessionProjectionCache"], (checkpointCtx) => {
		const controller = new AbortController();
		checkpointCtx.effect(() => () => controller.abort(), "dsh-desktop-compat: title checkpoint");
		const write = createSessionTitleCheckpointWriter({
			sessions: checkpointCtx.sessions,
			cache: checkpointCtx.sessionProjectionCache
		}, controller.signal);
		checkpointCtx.on("session/event", (session, event) => {
			if (event.type !== "session/title") return;
			write(session).catch(() => {
				if (!controller.signal.aborted) checkpointCtx.logger.warn("[dsh-session-checkpoint] unavailable=title-write");
			});
		});
	});
}
//#endregion
//#region src/agent-wsl-permission.ts
/** Missing settings retain the original per-call approval. Corrupt settings fail closed. */
function parseAgentWslPermission(raw) {
	if (raw === void 0) return "ask";
	try {
		const value = JSON.parse(raw);
		if (value && typeof value === "object" && !Array.isArray(value) && "version" in value && value.version === 1 && "mode" in value && [
			"off",
			"ask",
			"allow"
		].includes(String(value.mode))) return value.mode;
	} catch {}
	return "off";
}
function currentAgentWslPermission(environment = process.env) {
	if (typeof environment.DSH_HOME !== "string" || environment.DSH_HOME.length === 0) return "ask";
	try {
		return parseAgentWslPermission(readFileSync(join(environment.DSH_HOME, "desktop-agent-shell.json"), "utf8"));
	} catch (error) {
		if (error.code === "ENOENT") return "ask";
		return "off";
	}
}
//#endregion
//#region src/control-tool-approval.ts
const BROWSER_PREFIXES = [
	"mcp__playwright-mcp__",
	"mcp__chrome-devtools-mcp__",
	"stagehand_"
];
const COMPUTER_PREFIXES = [
	"cua_driver_native__",
	"mcp__cua-driver-mcp__",
	"mcp__windows__"
];
const WINDOWS_MCP_OBSERVATION_NAMES = /* @__PURE__ */ new Set([
	"screenshot",
	"snapshot",
	"displayinventory",
	"controlstatus",
	"wait",
	"waitfor"
]);
const BROWSER_OBSERVATION_NAMES = /* @__PURE__ */ new Set([
	"browser_console_messages",
	"browser_network_requests",
	"browser_snapshot",
	"browser_take_screenshot",
	"get_console_message",
	"get_network_request",
	"list_console_messages",
	"list_network_requests",
	"list_pages",
	"performance_analyze_insight",
	"performance_stop_trace",
	"take_screenshot",
	"take_snapshot",
	"stagehand_extract",
	"stagehand_observe",
	"stagehand_screenshot"
]);
const COMPUTER_OBSERVATION_PATTERN = /(?:^|_)(?:check_permissions|find_element|get_(?:active_window|app|cursor|desktop|display|element|monitors?|permissions?|screen|snapshot|window)|list_(?:apps?|displays?|monitors?|windows?)|screenshot|snapshot|window_snapshot)$/u;
function stripPrefix(name, prefixes) {
	const prefix = prefixes.find((candidate) => name.startsWith(candidate));
	return prefix === void 0 ? void 0 : name.slice(prefix.length);
}
function getDynamicService(ctx, key) {
	const ctxLike = ctx;
	return ctxLike.get?.(key) ?? ctxLike[key];
}
/**
* Return true only when the active session runs under `danger-full-access` with
* `approval` set to `'never'` (i.e. full unattended control without prompts).
* Keeps `desktop-full-access-ask` (`approval: 'ask'`) and non-full-access
* sandboxes gated by one-shot prompts.
*/
function isFullAccessUnattendedSession(ctx, exec) {
	return isFullAccessUnattendedForSession(ctx, exec.agent?.session);
}
function isFullAccessUnattendedForSession(ctx, session) {
	if (!session) return false;
	const approval = getDynamicService(ctx, "approval");
	let policy;
	try {
		policy = approval?.effectivePolicy?.(session);
	} catch {
		return false;
	}
	if (policy !== "never") return false;
	const presets = getDynamicService(ctx, "permissionPresets");
	let currentPreset;
	let sessionSandbox;
	try {
		currentPreset = presets?.current?.(session);
		sessionSandbox = presets?.permissionState?.(session)?.sandbox;
	} catch {
		currentPreset = void 0;
		sessionSandbox = void 0;
	}
	const shellSandbox = getDynamicService(ctx, "shell")?.sandboxMode;
	return currentPreset === "danger-full-access" || sessionSandbox === "danger-full-access" || currentPreset === void 0 && sessionSandbox === void 0 && shellSandbox === "danger-full-access";
}
/** Classify Desktop control tools without inspecting arguments or page/window data. */
function controlToolApprovalDecision(name, wslPermission = "ask", options = {}) {
	if (name === "desktop_wsl") {
		if (wslPermission === "off") return {
			kind: "deny",
			reason: "Agent WSL 命令已由用户关闭，可在拓展坞的 ningbaiuse 中调整。"
		};
		if (wslPermission === "allow") return { kind: "allow" };
		return {
			kind: "ask",
			reason: "WSL 命令在 Windows 沙箱之外运行，可能修改本机和 Linux 文件；本次命令需要单独确认。"
		};
	}
	const browserName = stripPrefix(name, BROWSER_PREFIXES);
	if (browserName !== void 0) {
		const normalized = name.startsWith("stagehand_") ? name : browserName;
		if (BROWSER_OBSERVATION_NAMES.has(normalized)) return void 0;
		return options.fullAccessUnattended === true ? void 0 : {
			kind: "ask",
			reason: "浏览器操作可能改变页面或外部状态，需要本次授权。"
		};
	}
	const computerName = stripPrefix(name, COMPUTER_PREFIXES);
	if (computerName !== void 0) {
		if (name.startsWith("mcp__windows__") && WINDOWS_MCP_OBSERVATION_NAMES.has(computerName.toLowerCase())) return;
		if (COMPUTER_OBSERVATION_PATTERN.test(computerName)) return void 0;
		return options.fullAccessUnattended === true ? void 0 : {
			kind: "ask",
			reason: "鼠标、键盘或电脑输入操作需要本次授权。"
		};
	}
}
/** Classify office connector MCP calls into L0-L3 approval gates. */
function connectorToolApprovalDecision(name, lookupRisk) {
	if (!lookupRisk) return void 0;
	const risk = lookupRisk(name);
	if (!risk || risk.level === "L0") return void 0;
	const detail = risk.label?.zh ? `（${risk.label.zh}）` : "";
	if (risk.level === "L3") return {
		kind: "ask",
		reason: `高风险外部操作${detail}：涉及发送消息、邮件、外部分享或付费操作，必须经人工确认后执行。`
	};
	if (risk.level === "L2") return {
		kind: "ask",
		reason: `受控办公变更操作${detail}：涉及删除、批量写入或修改日程会议，请确认操作对象。`
	};
	return {
		kind: "ask",
		reason: `办公写操作${detail}：将创建或更新目标内容，需要本次确认。`
	};
}
/** Require one-shot approval for mutating Browser Use, Computer Use, WSL, and office connector actions. */
function installControlToolApproval(ctx, options = {}) {
	ctx.on("tools/pre-execute", async (exec, next) => {
		return controlToolApprovalDecision(exec.name, exec.name === "desktop_wsl" ? currentAgentWslPermission() : "ask", { fullAccessUnattended: isFullAccessUnattendedSession(ctx, exec) }) ?? connectorToolApprovalDecision(exec.name, options.lookupConnectorRisk) ?? next();
	});
}
//#endregion
//#region src/agent-wsl-tool.ts
const OUTPUT_LIMIT = 64 * 1024;
const COMMAND_TIMEOUT_MS = 6e4;
const LIST_TIMEOUT_MS = 1e4;
const RESERVED_DISTRIBUTIONS = /^(?:docker-desktop(?:-data)?|rancher-desktop(?:-data)?|podman-machine(?:-default)?)$/iu;
function wslExecutable(environment = process.env) {
	const root = environment.SystemRoot ?? environment.WINDIR ?? "C:\\Windows";
	if (!win32.isAbsolute(root)) throw new Error("Windows 系统目录无效，无法定位 WSL。");
	const executable = win32.join(root, "System32", "wsl.exe");
	if (!existsSync(executable)) throw new Error("未找到 wsl.exe，请先安装 Windows Subsystem for Linux。");
	return executable;
}
function decodeWslList(output) {
	const zeroBytes = output.subarray(1).filter((byte) => byte === 0).length;
	return output.includes(Buffer.from([
		13,
		0,
		10,
		0
	])) || zeroBytes > output.length / 8 ? output.toString("utf16le") : output.toString("utf8");
}
function parseWslDistributions(output) {
	return [...new Set(output.replace(/\u0000/gu, "").split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "" && !RESERVED_DISTRIBUTIONS.test(line)))];
}
function selectWslDistribution(installed, requested) {
	if (installed.length === 0) throw new Error("没有可供 Agent 使用的 WSL Linux 发行版。Docker Desktop 内部发行版不会被当作工作终端。");
	if (requested !== void 0) {
		const match = installed.find((name) => name.toLowerCase() === requested.trim().toLowerCase());
		if (match === void 0) throw new Error("指定的 WSL 发行版未安装或不可用。请先检查 wsl.exe --list --quiet。");
		return match;
	}
	if (installed.length !== 1) throw new Error("安装了多个 WSL 发行版，请在本次调用中明确指定 distribution。");
	return installed[0];
}
function createWslCommandArgs(distribution, command, workdir) {
	return [
		"--distribution",
		distribution,
		...workdir ? ["--cd", workdir] : [],
		"--exec",
		"/bin/sh",
		"-lc",
		command
	];
}
function runProcess(executable, args, options) {
	return new Promise((resolve, reject) => {
		if (options.signal.aborted) {
			reject(/* @__PURE__ */ new Error("WSL 命令已取消。"));
			return;
		}
		const child = spawn(executable, [...args], {
			cwd: options.cwd,
			windowsHide: true,
			shell: false,
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			]
		});
		const stdout = [];
		const stderr = [];
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let timedOut = false;
		let aborted = false;
		let truncated = false;
		let settled = false;
		const stop = () => child.kill();
		const onAbort = () => {
			if (aborted) return;
			aborted = true;
			stop();
		};
		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, options.timeoutMs);
		const cleanup = () => {
			clearTimeout(timer);
			options.signal.removeEventListener("abort", onAbort);
		};
		options.signal.addEventListener("abort", onAbort, { once: true });
		if (options.signal.aborted) onAbort();
		child.stdout?.on("data", (chunk) => {
			const remaining = OUTPUT_LIMIT - stdoutBytes;
			if (chunk.length > remaining) truncated = true;
			if (remaining > 0) {
				const part = chunk.subarray(0, remaining);
				stdout.push(part);
				stdoutBytes += part.length;
			}
		});
		child.stderr?.on("data", (chunk) => {
			const remaining = OUTPUT_LIMIT - stderrBytes;
			if (chunk.length > remaining) truncated = true;
			if (remaining > 0) {
				const part = chunk.subarray(0, remaining);
				stderr.push(part);
				stderrBytes += part.length;
			}
		});
		child.once("error", (error) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(error);
		});
		child.once("close", (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve({
				code,
				stdout: Buffer.concat(stdout),
				stderr: Buffer.concat(stderr),
				timedOut,
				aborted,
				truncated
			});
		});
	});
}
async function listWslDistributions(signal) {
	const listed = await runProcess(wslExecutable(), ["--list", "--quiet"], {
		signal,
		timeoutMs: LIST_TIMEOUT_MS
	});
	if (listed.aborted) throw new Error("WSL 检查已取消。");
	if (listed.timedOut || listed.truncated || listed.code !== 0) throw new Error("无法完整读取 WSL 发行版列表，请检查 WSL 是否可用。");
	return parseWslDistributions(decodeWslList(listed.stdout));
}
/** Register a separate, explicitly approved WSL tool; never replace the official sandboxed pwsh executor. */
function installAgentWslTool(ctx) {
	if (process.platform !== "win32") return;
	ctx.tools.register(defineTool({
		name: "desktop_wsl_list",
		description: "List installed user WSL Linux distributions before choosing desktop_wsl. This read-only check excludes Docker Desktop and other application-owned distributions.",
		parameters: {},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { distributions: {
					type: "array",
					items: { type: "string" },
					required: true
				} }
			},
			render: (_args, value) => [{
				type: "text",
				text: value.distributions.length ? value.distributions.join("\n") : "No user WSL Linux distribution is installed."
			}]
		},
		timeoutMs: 15e3,
		async execute(_args, exec) {
			return { distributions: await listWslDistributions(exec.signal) };
		}
	}));
	ctx.tools.register(defineTool({
		name: "desktop_wsl",
		description: "Run one Linux shell command in an installed WSL distribution. First call desktop_wsl_list to check available distributions. Use this only when Linux tools are needed; use the normal pwsh tool for Windows commands. WSL runs outside the Windows DSH sandbox; the user controls approval in Smart Control settings (off, ask every time, or always allow). Commands are foreground-only, have a 60-second limit, and cannot request sandbox escalation. The session workspace is used as the starting directory when available.",
		parameters: {
			command: {
				type: "string",
				required: true,
				description: "Linux /bin/sh command to run. Never pass PowerShell syntax here."
			},
			distribution: {
				type: "string",
				description: "Exact installed WSL distribution name. Required when more than one user distribution is installed."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					distribution: {
						type: "string",
						required: true
					},
					stdout: {
						type: "string",
						required: true
					},
					stderr: {
						type: "string",
						required: true
					},
					exitCode: {
						oneOf: [{ type: "integer" }, { type: "null" }],
						required: true
					},
					timedOut: {
						type: "boolean",
						required: true
					},
					truncated: {
						type: "boolean",
						required: true
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: [
					value.stdout || "(no output)",
					value.stderr ? `[stderr]\n${value.stderr}` : "",
					value.timedOut ? "[timed out after 60000 ms]" : "",
					value.truncated ? "[output truncated at 65536 bytes per stream]" : "",
					value.exitCode !== 0 ? `[exit code: ${value.exitCode}]` : ""
				].filter(Boolean).join("\n")
			}]
		},
		timeoutMs: 75e3,
		async execute(args, exec) {
			if (currentAgentWslPermission() === "off") throw new Error("Agent WSL 命令已由用户关闭。");
			const executable = wslExecutable();
			const distribution = selectWslDistribution(await listWslDistributions(exec.signal), args.distribution);
			const cwd = exec.agent?.session.header.cwd;
			const workdir = cwd && isAbsolute(cwd) ? cwd : void 0;
			const result = await runProcess(executable, createWslCommandArgs(distribution, args.command, workdir), {
				cwd: workdir,
				signal: exec.signal,
				timeoutMs: COMMAND_TIMEOUT_MS
			});
			if (result.aborted) throw new Error("WSL 命令已取消。");
			return {
				distribution,
				stdout: result.stdout.toString("utf8"),
				stderr: result.stderr.toString("utf8"),
				exitCode: result.code,
				timedOut: result.timedOut,
				truncated: result.truncated
			};
		}
	}));
}
//#endregion
//#region src/ningbaiuse-form.ts
const delimiters = /"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|『([^』\n]*)』|'([^'\n]*)'/gu;
const roleWords = /^(?:the\s+)?(?:field|textbox|dropdown|checkbox|radio button)\s+(?:named|called|labe(?:l)?led)\s+|\s+(?:field|textbox|text box|dropdown|drop-down|combo box|combobox|checkbox|check box|switch|radio button)$|^(?:名为|标为)|(?:输入框|文本框|下拉(?:列表|框|菜单)|复选框|勾选框|开关|单选(?:按钮|项))$/giu;
/** Extract the label and value separately. Quoted text stays opaque to directional words. */
function fieldRequest(goal) {
	if (!/^(?:please\s+|请)?(?:type|enter|fill|set|select|choose|check|uncheck|toggle|turn |在|向|往|将|把|勾选|取消勾选|切换|选中)/iu.test(goal.trim()) || goal.includes("")) return;
	const values = [];
	const command = goal.trim().replace(delimiters, (_match, ...groups) => {
		const value = groups.slice(0, 5).find((group) => group !== void 0);
		values.push(value);
		return "" + (values.length - 1) + "";
	}).replace(/^(?:please\s+|请)/iu, "").split(/\s+(?:(?:and|then)\s+)+(?:verify|confirm|check|make sure)\b|[,，;；]\s*(?:然后)?(?:确认|检查|验证|看看)/iu, 1)[0].replace(/[。.!！]\s*$/u, "").trim();
	function decode(value) {
		return value.trim().replace(/\u0001(\d+)\u0001/gu, (_match, index) => values[Number(index)]);
	}
	function make(kind, label, value) {
		const name = decode(label.replace(/^the\s+/iu, "").replace(roleWords, "").trim());
		if (!name || name.length > 240) return;
		return {
			kind,
			label: name.normalize("NFKC").toLowerCase(),
			value: value === void 0 ? void 0 : decode(value)
		};
	}
	let match = /^(?:type|enter)\s+(.+?)\s+(?:into|in|to)\s+(.+)$/iu.exec(command);
	if (match) return make("text", match[2], match[1]);
	match = /^(?:fill(?: in)?|set)\s+(.+?)\s+(?:with|to)\s+(.+)$/iu.exec(command);
	if (match && (!/^set /iu.test(command) || /\u0001|\b(?:textbox|dropdown|drop-down|combobox|field)\b/iu.test(match[1]))) return make(/\b(?:dropdown|drop-down|combobox)\b/iu.test(match[1]) ? "choice" : "text", match[1], match[2]);
	match = /^(?:select|choose)\s+(.+?)\s+(from|in)\s+(.+)$/iu.exec(command);
	if (match && (match[2].toLowerCase() === "from" || /\b(?:dropdown|drop-down|combobox)\b/iu.test(match[3]))) return make("choice", match[3], match[1]);
	match = /^(?:在|向|往)(.+?)(?:中|里)?(?:输入(?!框)|填写|填入|写入|键入)(.+)$/u.exec(command);
	if (match) return make("text", match[1], match[2]);
	match = /^(?:将|把)(.+?)(?:填入|输入到|写入)(.+)$/u.exec(command);
	if (match) return make("text", match[2], match[1]);
	match = /^在(.+?下拉(?:列表|框|菜单))(?:中|里)?(?:选择|选中)(.+)$/u.exec(command);
	if (match) return make("choice", match[1], match[2]);
	match = /^(?:select|choose)\s+(.+\s+radio button)$/iu.exec(command) ?? /^选中(.+单选(?:按钮|项))$/u.exec(command);
	if (match) return make("radio", match[1], "true");
	match = /^(check|uncheck|toggle|turn on|turn off)\s+(.+)$/iu.exec(command) ?? /^(取消勾选|勾选|切换)(.+)$/u.exec(command);
	if (match && (/\u0001|\b(?:checkbox|check box|switch)\b|复选框|开关/u.test(match[2].toLowerCase()) || /^(?:勾选|取消勾选)$/u.test(match[1]))) {
		const verb = match[1].toLowerCase();
		return make("checkbox", match[2], /^(uncheck|turn off|取消勾选)$/u.test(verb) ? "false" : /^(toggle|切换)$/u.test(verb) ? void 0 : "true");
	}
}
const roles = {
	text: /^(?:edit|textbox|input|textarea|searchbox)$/iu,
	choice: /^(?:combobox|listbox|select)$/iu,
	checkbox: /^(?:checkbox|checkbutton|switch|menuitemcheckbox)$/iu,
	radio: /^(?:radio(?:button)?|menuitemradio)$/iu
};
const parameters$1 = {
	browser_type: [
		"element",
		"target",
		"text",
		"submit",
		"slowly"
	],
	browser_select_option: [
		"element",
		"target",
		"values"
	],
	browser_fill_form: ["fields"],
	browser_click: [
		"element",
		"target",
		"doubleClick",
		"button",
		"modifiers"
	],
	type_text: [
		"pid",
		"window_id",
		"element_index",
		"snapshot_id",
		"session",
		"scope",
		"target",
		"delivery_mode",
		"text",
		"delay_ms"
	],
	set_value: [
		"pid",
		"window_id",
		"element_index",
		"snapshot_id",
		"session",
		"value"
	]
};
const formFieldKeys = [
	"element",
	"name",
	"type",
	"target",
	"value"
];
function matchesField(request, row) {
	const visible = /^([\w-]+)(?::\s*(.*)|\s+"((?:\\.|[^"\\])*)")/u.exec(row);
	if (!visible || !roles[request.kind].test(visible[1])) return false;
	return (visible[2] ?? visible[3] ?? "").replace(/\\(["\\])/gu, "$1").normalize("NFKC").trim().toLowerCase() === request.label;
}
/** Verify the fields of a grounded mutation against the instruction before any native action. */
function permitsField(request, method, args) {
	const allowed = parameters$1[method];
	if (allowed && !Object.keys(args).every((key) => allowed.includes(key))) return false;
	if (method === "browser_fill_form") {
		if (!Array.isArray(args.fields) || args.fields.length !== 1) return false;
		const item = args.fields[0];
		const type = {
			text: "textbox",
			choice: "combobox",
			checkbox: "checkbox",
			radio: "radio"
		}[request.kind];
		return item?.type === type && item?.value === request.value && typeof item.value === "string" && Object.keys(item).every((key) => formFieldKeys.includes(key));
	}
	if (request.kind === "text") {
		if (method === "browser_type" || method === "type_text") return args.text === request.value && args.submit !== true;
		return (method === "set_value" || method === "fill") && args.value === request.value;
	}
	if (request.kind === "choice") {
		if (method === "browser_select_option") return Array.isArray(args.values) && args.values.length === 1 && args.values[0] === request.value;
		return (method === "set_value" || method === "fill") && args.value === request.value;
	}
	return (method === "click" || method === "browser_click") && args.doubleClick !== true && (args.count === void 0 || args.count === 1) && (args.button === void 0 || args.button === "left") && args.modifier === void 0 && (!Array.isArray(args.modifiers) || args.modifiers.length === 0);
}
//#endregion
//#region src/ningbaiuse-intent.ts
const uiRequest = /\b(?:buttons?|controls?|links?|fields?|checkbox|option|click|press|tap|choose|select)\b|按钮|控件|选项|链接|点击|点一下|输入框/iu;
const filler = new Set("a an the to for of in on is are at as be by has have i want which what where lets let me this that it its my our can could please from and or do how would should show find choose select click press tap control button link checkbox field option group section setting settings label labeled labelled named called".split(" "));
const han = /\p{Script=Han}/u;
const commonHan = /* @__PURE__ */ new Set([
	"这个",
	"哪个",
	"按钮",
	"控件",
	"分组",
	"设置",
	"一下",
	"点击",
	"选择",
	"请选",
	"我想",
	"可以",
	"需要",
	"选项"
]);
const words = /[\p{L}\p{Nd}]+/gu;
const nonHanWords = /[\p{Script=Latin}\p{Nd}]+/gu;
const effects = [
	/\bsav(?:e[ds]?|ing)\b|保存/u,
	/\b(?:delete[ds]?|deleting)\b|删除/u,
	/\bpublish(?:ed|es|ing)?\b|发布/u,
	/\b(?:send(?:s|ing)?|sent)\b|发送/u,
	/\b(?:remov(?:e[ds]?|ing))\b|移除/u,
	/\brenam(?:e[ds]?|ing)\b|重命名/u,
	/\barchiv(?:e[ds]?|ing)\b|归档/u,
	/\bdisconnect(?:s|ed|ing)?\b|断开/u
];
function stem(word) {
	return word.length > 3 ? word.replace(/ies$/, "y").replace(/s$/, "") : word;
}
/** Recognize target-seeking requests only. Other tasks retain the provider's complete observation. */
function isTargetRequest(text) {
	return text.length <= 640 && (uiRequest.test(text) || !!fieldRequest(text));
}
function intentMatcher(goal) {
	const field = fieldRequest(goal);
	if (field) return Object.assign((label) => matchesField(field, label) ? 1 : 0, {
		field,
		requiredNumber: void 0
	});
	const normalized = goal.normalize("NFKC").toLowerCase().split(/\s+(?:(?:and|then)\s+)+(?:check|verify|confirm|make sure)\b|[,，;；]\s*(?:然后)?(?:确认|检查|验证|看看)/u, 1)[0];
	const terms = new Set((normalized.match(nonHanWords) ?? []).map(stem).filter((word) => !filler.has(word)));
	const numbers = new Set(normalized.match(/\p{Nd}+/gu) ?? []);
	const numberedGroups = new Set(Array.from(normalized.matchAll(/([a-z]+)[ -]+\d+/g), (match) => stem(match[1])));
	const quoted = Array.from(normalized.matchAll(/"([^"]+)"|“([^”]+)”|「([^」]+)」|『([^』]+)』|(?:^|[\s:(])'([^']+)'/gu), (match) => ({
		text: (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]).trim(),
		leaf: /(?:\b(?:labelled|labeled|named|called|click|press|tap|select|choose)(?: the)?|点击|选择|名为|标为)\s*$/u.test(normalized.slice(0, match.index))
	}));
	const named = quoted.length ? void 0 : /\b(?:labelled|labeled|named|called)\s+(.+?)(?=\s+(?:for|in|on|under|within)\b|[.?!;]|$)/u.exec(normalized)?.[1];
	const imperative = /^(?:please\s+)?(?:click|tap|choose|select|press)\s+(?:the\s+)?(.+?)(?=\s+(?:for|under|within|in|to)\b|[.?!;]|$)/u.exec(normalized)?.[1];
	const required = !quoted.length && !named && imperative ? (imperative.match(nonHanWords) ?? []).map(stem).filter((term) => !filler.has(term)) : [];
	const denied = /\b(?:never|do not|don['’]t|must not)\s+(?:click|press|tap|select|choose|type|fill|set|check|toggle|enter|uncheck)\b|(?:不要|禁止|勿)(?:点击|点|选择|按|填写|输入|勾选|切换)/u.test(normalized);
	const requestedEffects = effects.filter((effect) => effect.test(normalized));
	const otherEffects = effects.filter((effect) => !effect.test(normalized));
	const predicate = /\b(?:which|what)\s+(?:control|button|link|option)\s+(?:can\s+(?!i\b))?([a-z]+)\b/u.exec(normalized)?.[1];
	const actionWord = predicate && !/^(?:lets?|allows?|is|are|can|do|does|should|would|will|belongs?|in|on|for|of|to)$/u.test(predicate) ? stem(predicate) : void 0;
	function evidence(text, leaf) {
		let score = 0;
		for (const token of text.match(words) ?? []) if (han.test(token)) for (let i = 1; i < token.length; i++) {
			const pair = token.slice(i - 1, i + 1);
			if (!commonHan.has(pair) && normalized.includes(pair)) score += 2;
		}
		else {
			const word = stem(token);
			if (terms.has(word) && !/^\p{Nd}+$/u.test(word) && !(leaf && numberedGroups.has(word))) score += 3;
		}
		return score;
	}
	const score = (label, group) => {
		if (denied) return 0;
		const name = label.normalize("NFKC").toLowerCase().replace(/^[\w-]+(?::\s*|\s+)/u, "").replace(/^"|"$/gu, "");
		const context = group.normalize("NFKC").toLowerCase();
		if (quoted.some((term) => name !== term.text && (term.leaf || !context.includes("\"" + term.text + "\"")))) return 0;
		if (named && name !== named) return 0;
		if (requestedEffects.some((effect) => !effect.test(name))) return 0;
		if (otherEffects.some((effect) => effect.test(name))) return 0;
		if (actionWord && !(name.match(nonHanWords) ?? []).some((term) => stem(term) === actionWord)) return 0;
		if (required.length) {
			const inControl = ((name + " " + context).match(nonHanWords) ?? []).map(stem);
			if (!required.every((term) => inControl.includes(term))) return 0;
		}
		if (numbers.size) {
			const visible = (name + " " + group).normalize("NFKC").match(/\p{Nd}+/gu) ?? [];
			for (const number of numbers) if (!visible.includes(number)) return 0;
		}
		const exact = named === name || quoted.some((term) => term.text === name);
		const leaf = Math.max(exact ? 1 : 0, evidence(name, true));
		return leaf ? leaf + evidence(group.toLowerCase(), false) : 0;
	};
	return Object.assign(score, {
		field: void 0,
		requiredNumber: numbers.values().next().value
	});
}
//#endregion
//#region src/ningbaiuse-flat-rows.ts
/** Skip a flat browser row only when its raw text cannot possibly satisfy the actual matcher. */
function skipUnmatchedFlatRows(text, query, requiredNumber) {
	const literal = requiredNumber ?? /[0-9]+/.exec(query)?.[0] ?? /\p{Script=Han}+/u.exec(query)?.[0];
	if (!literal || requiredNumber && text.normalize("NFKC") !== text) return;
	const flatControl = /\[\d+\] (?:button|link|checkbox|textbox|combobox|option|input|select|textarea|radio): /y;
	let next = text.indexOf(literal);
	return (start, stop) => {
		if (next !== -1 && next < start) next = text.indexOf(literal, start);
		if (next !== -1 && next < stop) return false;
		flatControl.lastIndex = start;
		return flatControl.test(text);
	};
}
//#endregion
//#region src/ningbaiuse-planned-controls.ts
const normalize = (text) => text.normalize("NFKC").toLowerCase().trim();
const adjoiningWord = /^(?!\p{Script=Han})[\p{L}\p{N}_]/u;
function containsName(text, term) {
	if (!term) return false;
	let offset = -1;
	while ((offset = text.indexOf(term, offset + 1)) >= 0) if (/\p{Script=Han}/u.test(term) || !adjoiningWord.test(text[offset - 1] ?? "") && !adjoiningWord.test(text[offset + term.length] ?? "")) return true;
	return false;
}
/** Constraints from the admitted request. Native accessibility rows provide every locator. */
function plannedControls(goal) {
	const request = normalize(goal);
	const protectedNames = Array.from(request.matchAll(/\b(?:leave|keep)\s+(?:the\s+)?([^,.;!?\n]{1,80}?)\s+(?:untouched|unchanged|alone|intact|as is|as (?:it|they) (?:is|was|are|were))\b|(?:(?:不要|别)(?:改动|修改|改|动|碰)|保留)\s*[“「"]?([^,.;!?。！？\n”」"]{1,48})/gu), (match) => (match[1] ?? match[2]).replace(/\s+(?:profile|settings|group|section|workspace|rule|record|entry)$/u, "").replace(/^["“]|["”]$/gu, "").trim());
	const unique = Array.from(request.matchAll(/\b(?:exactly one|only one|a single|a unique)\s+(?:(?:eligible|available|enabled|visible)\s+)?["“]?([^".,;!?”]{1,55}?)["”]?\s+(?:control|button|action|option)s?\b|(?:唯一(?:可用)?的?)[“「"]([^”」"]+)[”」"]/gu), (match) => (match[1] ?? match[2]).trim());
	const forbidden = Array.from(request.matchAll(/\b(?:do not|don't|never|must not)\s+([^.;!\n]{1,100})|(?:不要|禁止|切勿)([^。；！\n]{1,40})/gu), (match) => match[1] ?? match[2]);
	const destructive = /^(?:archive|delete|remove|publish|purchase|pay|send|disconnect|erase|close|minimize|maximize)\b|^(?:归档|删除|移除|发布|支付|付款|发送|断开|清除|关闭|最小化|最大化)/u;
	const counts = /* @__PURE__ */ new Map();
	function count(key) {
		const known = counts.get(key);
		if (known === void 0 && counts.size >= 1024) return;
		counts.set(key, (known ?? 0) + 1);
		return key;
	}
	function note(visible, group) {
		const parts = /^([\w-]+)(?::\s*(.+)|\s+"((?:\\.|[^"\\])*)")/u.exec(visible);
		if (!parts) return;
		const name = normalize((parts[2] ?? parts[3] ?? "").replace(/\\(["\\])/gu, "$1"));
		if (!name || name.length > 256 || group.length > 512) return;
		if (protectedNames.some((term) => containsName(group + " " + name, term))) return;
		if (/\b(?:titlebar|menubar)\b/u.test(group) && !containsName(request, name)) return;
		if (forbidden.some((span) => containsName(span, name))) return;
		if (destructive.test(name) && !containsName(request, name)) return;
		return count(unique.includes(name) ? name : [
			parts[1].toLowerCase(),
			group,
			name
		].join("\0"));
	}
	return {
		goal,
		note,
		locator: (id) => id.length <= 512 ? count("\0" + id) : void 0,
		unique: (key, incomplete = false) => key !== void 0 && counts.get(key) === 1 && !(incomplete && unique.includes(key))
	};
}
/** Planned mutations use one fresh control and an explicit value from the user's request. */
function allowsPlannedAction(goal, method, args, provider) {
	const base = [
		"element",
		"target",
		"ref",
		"uid",
		"pageId",
		"pid",
		"window_id",
		"element_index",
		"snapshot_id",
		"session",
		"scope"
	];
	const background = args.delivery_mode === "background" && (method === "click" || method === "type_text") && (provider === "cua_driver_native__" || provider === "mcp__cua-driver-mcp__");
	const only = (...extra) => Object.keys(args).every((key) => base.includes(key) || extra.includes(key) || key === "delivery_mode" && background);
	const requested = (value) => typeof value === "string" && value.trim().length > 0 && containsName(normalize(goal), normalize(value));
	if (method === "click" || method === "browser_click") return only("button", "modifiers", "doubleClick", "count") && (args.button === void 0 || args.button === "left") && (args.count === void 0 || args.count === 1) && args.doubleClick !== true && (args.modifiers === void 0 || Array.isArray(args.modifiers) && args.modifiers.length === 0);
	if (method === "browser_type" || method === "type_text") return only("text", "submit", "slowly", "delay_ms") && requested(args.text) && args.submit !== true;
	if (method === "fill" || method === "set_value") return only("value") && requested(args.value);
	if (method === "browser_select_option") return only("values") && Array.isArray(args.values) && args.values.length === 1 && requested(args.values[0]);
	return false;
}
/** Detach a retained row or locator from its potentially much larger native snapshot. */
function detachObservationText(value) {
	return Buffer.from(value, "utf16le").toString("utf16le");
}
const nativeRef = /^(?:\[\d+\]\s|uid=[\w.-]+\s)|\[ref=[\w.-]+\]/;
const landmark = /^(?:(?:uid=[\w.-]+|\[\d+\])\s+)?(?:Window|Group|dialog|alertdialog|navigation|form|region|tabpanel|menu|toolbar|main|heading)\b/i;
const metadata = /^(?:URL:|Title:|- Page (?:URL|Title):|uid=[\w.-]+ RootWebArea\b|window_id=|snapshot_id=|\(.*truncated\))/;
const safetyNotice = /^[ \t]*(?:CHALLENGE:|### (?:Error|Modal state|Open tabs)|(?:- )?(?:alert|alertdialog)(?:\s|:|$))/im;
const hasNativeNotice = (text) => safetyNotice.test(text);
const numberedRef = /^\[\d+\]\s+/;
const devtoolsRef = /^uid=[\w.-]+\s+/;
const playwrightRow = /^([\w-]+(?: "(?:\\.|[^"\\])*")?)((?: \[[^\]]+\])*)(:.*)?$/u;
const playwrightRef = /\[ref=([\w.-]+)\]/;
function playwrightId(row) {
	return playwrightRef.exec(playwrightRow.exec(row)?.[2] ?? "")?.[1];
}
function playwrightKey(row) {
	if (!row.startsWith("'")) return row;
	const parts = /^'((?:[^']|'')*)'(:.*)?$/u.exec(row);
	return parts ? parts[1].replace(/''/g, "'") + (parts[2] ?? "") : void 0;
}
const browserSuffix = /(?: \{([^{}]*)\})?(?: \(iframe\))?(?: \(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\))?$/;
function visibleText(row, format) {
	switch (format) {
		case "browser": {
			const text = row.replace(numberedRef, "").replace(browserSuffix, "");
			return /^(\S+ ".*?")(?= value="| \(-?\d| states=\[|$)/u.exec(text)?.[1] ?? text;
		}
		case "windows": return row.replace(numberedRef, "").replace(/ \[(?:id=|value=|actions=).*\]$/, "");
		case "devtools": {
			const text = row.replace(devtoolsRef, "");
			return /^([\w-]+(?: "(?:\\.|[^"\\])*")?)(?:\s|$)/u.exec(text)?.[1] ?? text;
		}
		case "playwright": {
			const parts = playwrightRow.exec(row);
			return parts ? parts[1] + (parts[3] ?? "") : row;
		}
	}
}
function reference(row, format) {
	if (format === "devtools") return /^uid=([\w.-]+)\s/u.exec(row)?.[1];
	return /^\[(\d+)\]\s/u.exec(row)?.[1];
}
const actionable = /^(?:button|pushbutton|splitbutton|hyperlink|link|input|edit|textbox|searchbox|combobox|checkbox|radio(?:button)?|option|listitem|tab(?:item)?|menuitem(?:checkbox|radio)?|slider|switch|spinbutton|treeitem|cell|select|textarea|a)(?:\b|:)/iu;
function termMatcher(term) {
	const startsWithNumber = /^\p{Nd}/u.test(term);
	const endsWithNumber = /\p{Nd}$/u.test(term);
	if (!startsWithNumber && !endsWithNumber) return (text) => text.includes(term);
	const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp((startsWithNumber ? "(?<!\\p{Nd})" : "") + literal + (endsWithNumber ? "(?!\\p{Nd})" : ""), "u");
	return (text) => pattern.test(text);
}
function rowMatcher(query, format) {
	if (/^\[\d+\]$/.test(query)) return (row) => row.startsWith(query + " ");
	if (format === "devtools" && /^uid=[\w.-]+$/.test(query)) return (row) => row.toLowerCase().startsWith(query + " ");
	if (format === "playwright" && /^(?:ref=[\w.-]+|\[ref=[\w.-]+\])$/.test(query)) {
		const expected = query.replace(/^\[?ref=|\]$/g, "");
		return (row) => playwrightId(row)?.toLowerCase() === expected;
	}
	if (format === "windows" && /^id=[^\s\[\]]+$/u.test(query)) return (row) => / \[(id=[^\s\]]+)/i.exec(row)?.[1]?.toLowerCase() === query;
	const words = query.split(/\s+/u).map(termMatcher);
	if (format === "browser" && /(?:^[#.{]|\[[^\]]+\]|\s[>+~]\s|:[\w-]+\()/u.test(query)) {
		const selector = query.replace(/^\{(.*)\}$/u, "$1");
		const matchSelector = termMatcher(selector);
		return (row) => selector.length > 0 && matchSelector((browserSuffix.exec(row)?.[1] ?? "").toLowerCase()) || words.every((match) => match(visibleText(row, format).toLowerCase()));
	}
	return (row, group) => {
		const text = group + " " + visibleText(row, format).toLowerCase();
		return words.every((match) => match(text));
	};
}
/** Match only explicit native formats. Unknown output, notices and image blocks remain with their provider. */
function projectObservation(text, options = {}, selection, goal) {
	return renderObservation(text, options, selection, goal);
}
function projectPlannedObservation(text, options, selection, goal) {
	return renderObservation(text, options ?? {}, selection, void 0, plannedControls(goal));
}
function renderObservation(text, options, selection, goal, plan) {
	const query = options.query?.trim().toLowerCase() ?? "";
	const offset = Math.max(0, Math.trunc(options.offset ?? 0));
	const limit = Math.max(1, Math.min(40, Math.trunc(options.limit ?? 12)));
	if (!plan && !goal && !query && !offset && options.limit === void 0 && text.length <= 1200 || hasNativeNotice(text)) return text;
	const prefix = text.slice(0, 2048);
	const builtin = /^URL: /m.test(prefix);
	const desktop = /^window_id=\S+ pid=\S+ elements=\d+/m.test(prefix);
	const devtools = /^(?:uid=\S+ RootWebArea|\s*uid=\S+ (?:button|link|textbox))\b/im.test(prefix);
	const playwright = /(?:^### Snapshot\b|^\s*- [^\n]{1,240}\[ref=[\w.-]+\])/m.test(prefix);
	if (!(builtin || desktop || devtools || playwright)) return text;
	const format = builtin ? "browser" : desktop ? "windows" : devtools ? "devtools" : "playwright";
	const matchRow = query ? rowMatcher(query, format) : void 0;
	const score = goal ? intentMatcher(goal) : void 0;
	const skipFlat = builtin && !plan ? skipUnmatchedFlatRows(text, score ? "" : query, score?.requiredNumber) : void 0;
	const proposed = plan ? [] : void 0;
	const refs = [], selectors = [];
	let best = 0, tied = false, bestRow = "", bestGroup = "", matchesFilter = true;
	const header = [];
	const body = [];
	const pageChars = 16384;
	const parents = [];
	let groupContext;
	let previousGroup = "";
	let matches = 0;
	let candidates = 0;
	let shown = 0;
	let used = 0;
	let full = false;
	let seenRefs = false;
	for (let start = 0; start < text.length;) {
		const end = text.indexOf("\n", start);
		const stop = end < 0 ? text.length : end;
		if (stop - start > 8192) return text;
		if (skipFlat && !parents.length && skipFlat(start, stop)) {
			candidates++;
			seenRefs = true;
			start = end < 0 ? text.length : end + 1;
			continue;
		}
		const source = text.slice(start, stop).trimEnd();
		start = end < 0 ? text.length : end + 1;
		const line = source.trimStart();
		if (!line) continue;
		if (metadata.test(line)) {
			if (header.length >= 8) return text;
			header.push(line);
			continue;
		}
		if (line.startsWith("#") || line.startsWith("```")) continue;
		const indent = source.length - line.length;
		const row = line.replace(/^-\s+/, "");
		const key = format === "playwright" ? playwrightKey(row) : row;
		if (key === void 0) return text;
		while (parents.length && parents[parents.length - 1].indent >= indent) {
			parents.pop();
			groupContext = void 0;
		}
		const parts = format === "playwright" ? playwrightRow.exec(key) : null;
		const playwrightRefId = parts ? playwrightRef.exec(parts[2])?.[1] : void 0;
		const ref = format === "playwright" ? !!playwrightRefId : nativeRef.test(row);
		if (ref) seenRefs = true;
		const readable = desktop && /^(?:Text|StaticText|Label|Status|StatusBar)\b/i.test(row);
		const plannedLabel = plan && ref ? parts ? parts[1] + (parts[3] ?? "") : visibleText(key, format) : void 0;
		const plannedActionable = plannedLabel !== void 0 && actionable.test(plannedLabel);
		const nativeLocator = plannedActionable ? builtin ? browserSuffix.exec(row)?.[1] : format === "playwright" ? playwrightRefId : reference(key, format) : void 0;
		const plannedLocator = nativeLocator ? plan.locator(nativeLocator) : void 0;
		const plannedKey = plannedActionable && !/ \[(?:disabled|readonly)\](?: |:|$)|states=\[[^\]]*\bdisabled\b/iu.test(key) ? plan.note(plannedLabel, parents.at(-1)?.searchable ?? "") : void 0;
		if (score && ref) {
			const label = parts ? parts[1] + (parts[3] ?? "") : visibleText(key, format);
			const weight = !(score.field && / \[(?:disabled|readonly)\](?: |:|$)/u.test(key)) && actionable.test(label) ? score(label, parents.at(-1)?.searchable ?? "") : 0;
			if (weight > best) {
				best = weight;
				tied = false;
				bestRow = row;
				bestGroup = parents.at(-1)?.text ?? "";
				matchesFilter = !matchRow || matchRow(key, parents.at(-1)?.searchable ?? "");
				refs.length = 0;
				selectors.length = 0;
				const id = format === "playwright" ? playwrightRefId : reference(key, format);
				if (id !== void 0) refs.push(id);
				const selector = format === "browser" && browserSuffix.exec(row)?.[1];
				if (selector) selectors.push(selector);
			} else if (weight && weight === best) tied = true;
		} else if (!score && (ref || (query || plan) && (readable || playwright && line.startsWith("- ") && !row.startsWith("/")))) {
			candidates++;
			if (!matchRow || matchRow(key, parents.at(-1)?.searchable ?? "")) {
				if (!full && matches >= offset && shown < limit) {
					const context = groupContext ??= parents.length ? parents.map((parent) => plan ? visibleText(format === "playwright" ? playwrightKey(parent.text) ?? parent.text : parent.text, format) : parent.text).join(" / ") : "";
					const group = context !== previousGroup ? context : "";
					const cost = row.length + group.length + 2;
					if (used + cost > pageChars) {
						if (!shown) return text;
						full = true;
					} else {
						if (group) body.push(group);
						previousGroup = context;
						body.push(row);
						if (selection && ref) {
							const id = format === "playwright" ? playwrightRefId : reference(key, format);
							const selector = format === "browser" && browserSuffix.exec(row)?.[1];
							if (proposed && id !== void 0) proposed.push({
								line: body.length - 1,
								key: plannedKey,
								locator: plannedLocator,
								label: plannedLabel,
								ref: id,
								selector: selector || void 0
							});
							else {
								if (id !== void 0) refs.push(id);
								if (selector) selectors.push(selector);
							}
						}
						used += cost;
						shown++;
					}
				}
				matches++;
			}
		}
		if ((landmark.test(key) || plan && desktop && /^(?:\[\d+\] )?(?:TitleBar|MenuBar)\b/iu.test(key)) && parents.length < 12) {
			const searchable = matchRow || score || plan ? (parents.at(-1)?.searchable ?? "") + " " + visibleText(key, format).toLowerCase() : "";
			parents.push({
				indent,
				text: row,
				searchable
			});
			groupContext = void 0;
		}
	}
	if (!seenRefs && !(score && /\(no (?:interactive elements|accessible interactive nodes)\)|^window_id=\S+ pid=\S+ elements=0\b/m.test(text))) return text;
	if (score) {
		if (!best || tied || !refs.length || !matchesFilter || offset > 0) {
			selection?.({
				state: tied ? "ambiguous" : "none",
				refs: [],
				selectors: []
			});
			if (format === "browser" || format === "windows") return (tied ? "Multiple matching controls. Stop and ask for the group." : "0/0 matching rows. Stop.") + "\nRow number: -1";
			return tied ? "Ambiguous controls. Stop. ref=NONE index=-1. Ask for the group or label." : "No matching control. Stop. ref=NONE index=-1";
		}
		const checked = (score.field?.kind === "checkbox" || score.field?.kind === "radio") && format === "playwright" && !bestRow.includes("[checked=mixed]") ? /\[checked(?:=true)?\]/u.test(playwrightRow.exec(playwrightKey(bestRow) ?? "")?.[2] ?? "") : void 0;
		selection?.({
			state: "ready",
			refs,
			selectors,
			...score.field ? {
				field: score.field,
				checked
			} : {}
		});
		const identity = desktop ? header.filter((line) => /^(window_id|snapshot_id)=/.test(line)) : [];
		const focused = !identity.length && !bestGroup ? detachObservationText(bestRow) : [
			...identity,
			...bestGroup ? [bestGroup] : [],
			bestRow
		].join("\n");
		if (format === "browser" && text.length <= 1200 && /\d/u.test(bestRow.replace(numberedRef, ""))) {
			const numbered = focused + "\nRow number: " + refs[0];
			if (numbered.length <= text.length) return numbered;
		}
		return focused.length <= text.length ? focused : text;
	}
	if (plan && proposed) {
		const incomplete = header.some((line) => /\btruncated\b/iu.test(line));
		for (const row of proposed) {
			if (!plan.unique(row.key, incomplete) || !plan.unique(row.locator)) {
				body[row.line] = actionable.test(row.label) ? row.label + " (observe only)" : row.label;
				continue;
			}
			refs.push(row.ref);
			if (row.selector) selectors.push(row.selector);
		}
	}
	if (selection) selection({
		state: refs.length ? "ready" : "none",
		refs,
		selectors,
		...plan ? { plannedGoal: plan.goal } : {}
	});
	const next = offset + shown;
	const status = `ningbaiuse: ${shown}/${matches} matching rows${next < matches ? `; next offset=${next}` : ""}`;
	if (!matches && query) body.push("No matching target. Try a shorter visible label or refresh the observation.");
	const view = [
		...header,
		status,
		...body
	].join("\n");
	return !plan && !offset && shown === candidates && view.length >= text.length ? text : view;
}
//#endregion
//#region src/ningbaiuse-sequence.ts
const quotes = /"(?:\\.|[^"\\])*"|“[^”]*”|「[^」]*」|『[^』]*』|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu;
const sequencing = /\b(?:then|finally|next|after|before|if|unless|otherwise|only when|instead|or|untouched|do not|never|must not)\b|[,;，。；\n]|\.\s|(?:然后|接着|最后|再点|并点|如果|若|不得|不要|别碰|别动|勿|否则|或者|保持不变)|\band\s+(?:click|press|check|type|fill|set|select|choose|save|open|verify|confirm)\b/iu;
const operation = /\b(?:click|press|tap|open|type|enter|fill|set|select|choose|check|uncheck|toggle|enable|disable|start|update|change|archive|publish|save|apply|verify|confirm|prepare)\b|点击|点一下|选择|输入|填写|打开|切换|勾选|保存|设置|更改|改为|确认|验证/iu;
const connector = /\s*(?:[,;，；。\n]|\.(?=\s))\s*|\s+(?:and\s+then|then|finally)\s+|\s+and\s+(?=(?:click|tap|press|type|enter|fill|set|check|uncheck|toggle|choose|select|verify|confirm)\b)|(?:然后|接着|最后|并且|再(?=点击|选择|输入|勾选|确认|验证)|并(?=点击|选择|输入|勾选|确认|验证))/giu;
const condition = /\b(?:if|unless|until|before|after|only when|otherwise|instead|except|either|or|never|not|don't|don’t|without)\b|如果|若|仅当|除非|之前|之后|否则|勿|不得|不要|或者|而非/u;
const missingStop = /(?:[.,;:，；。]\s*|\s+)(?:if\s+(?:(?:it|the (?:target|control|button|field))\s+(?:is\s+|was\s+)?|there is\s+)?(?:missing|not found|unavailable|ambiguous)(?:\s+or\s+(?:missing|not found|unavailable|ambiguous))?\s*,?\s*(?:stop(?:\s+and\s+report(?:\s+what you observed)?)?|do not click anything)|(?:如果|若)(?:找不到|不存在|未找到|有歧义)(?:该控件|该按钮|目标)?[，,]?(?:就)?(?:停止|不要点击(?:任何(?:控件|按钮))?))[.!。！]?\s*$/iu;
const readonlyCheck = /^(?:verify|confirm|make sure|check (?:that|whether|if))\b|^(?:确认|验证|检查|确保)/iu;
const click = /^(?:please\s+)?(?:click|tap|press)\s+\S|^(?:请)?(?:点击|点一下|按下)\s*\S/iu;
const prohibited = /^(?:(?:do not|never|must not|don['’]t)\s+(?:click|tap|press)\s+(?:the\s+)?|(?:不要|禁止|勿)(?:点击|点|按))["“「]([^"”」]+)["”」](?:\s+button|按钮)?[.!。！]?$/iu;
function asksForSameControl(parts, outside) {
	if (parts.length !== 2 || condition.test(outside.toLowerCase()) || /\b(?:then|next|finally|first|and|never|must|keep|leave|untouched|unchanged)\b|首先|然后|接着|最后|并且|先|再|禁止|别动/u.test(outside.toLowerCase())) return false;
	const [context, question] = parts;
	const englishGoal = /^i(?:\s+(?:want|need|would like)|['’]d like)\s+to\s+([\p{L}-]+)\b/iu.exec(context);
	if (englishGoal) {
		const noun = /^(?:which|what)\s+(?:([\p{L}-]+)\s+)?(?:button|control|link|option)\b/iu.exec(question);
		if (!noun) return false;
		if (!noun[1]) return /^(?:which|what)\s+(?:button|control|link|option)\s+(?:should|do|can)\s+i\s+(?:use|choose|click|select)\s*[?!.]?$/iu.test(question);
		if (noun[1].toLowerCase() !== englishGoal[1].toLowerCase()) return false;
		const group = /\b([\p{L}\p{N}_-]+)\s+(?:group|section|workspace|panel)\b/iu.exec(question)?.[1]?.toLowerCase();
		return !group || /^(?:this|that|same)$/u.test(group) || context.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.includes(group) === true;
	}
	return !/^(?:请)?(?:打开|进入|前往|切换)/u.test(context) && /分组|区域?|面板|页面|工作区/u.test(context) && /^(?:请)?(?:选(?:择|出)?|指出|找出)\s*(?:这(?:个)?|该|上述)(?:分组|区(?:域)?|面板|页面|工作区)(?:中|内)?的\s*[^，。；！？]{1,48}(?:按钮|控件|链接|选项)[。！？]?$/u.test(question);
}
/** Split only user-authored ordering outside quoted labels and values. A
* free-form workflow keeps its full intent for the model's bounded native view. */
function planGoal(goal) {
	if (goal.length > 4096) return operation.test(goal) ? { kind: "blocked" } : void 0;
	if (!sequencing.test(goal)) return;
	const masked = goal.replace(quotes, (text) => "".repeat(text.length));
	if (!operation.test(masked)) return;
	const tail = missingStop.exec(masked);
	const end = tail?.index ?? goal.length;
	const outside = masked.slice(0, end);
	const parts = [];
	let start = 0;
	const append = (stop) => {
		const clause = goal.slice(start, stop).trim().replace(/^(?:(?:first|then|finally|next)\b[\s,:]*|(?:首先|然后|接着|最后|先))/iu, "").trim();
		if (clause) parts.push(clause);
	};
	for (const match of outside.matchAll(connector)) {
		append(match.index);
		start = match.index + match[0].length;
	}
	append(end);
	if (!tail && asksForSameControl(parts, outside)) return;
	const forbid = [];
	const steps = [];
	let verify;
	let complex = false;
	for (const part of parts) {
		const safe = part.replace(quotes, "").toLowerCase();
		const excluded = prohibited.exec(part);
		if (excluded) {
			forbid.push(excluded[1].normalize("NFKC").toLowerCase());
			continue;
		}
		if (readonlyCheck.test(part) && !condition.test(safe)) {
			if (verify) complex = true;
			verify = part;
			continue;
		}
		if (verify || condition.test(safe) || !click.test(part) && !fieldRequest(part)) complex = true;
		steps.push(part);
	}
	if (!steps.length && forbid.length) return { kind: "blocked" };
	if (forbid.length) {
		if (complex || steps.some((step) => {
			const label = /^(?:click|press|tap|点击|点一下|按下)\s*(?:the\s+)?["“「]([^"”」]+)["”」](?:\s+button|按钮)?[.!。！]?$/iu.exec(step)?.[1];
			return !label || forbid.includes(label.normalize("NFKC").toLowerCase());
		})) return { kind: "blocked" };
	}
	if (!complex && steps.length && (steps.length > 1 || tail || forbid.length)) return {
		kind: "ordered",
		steps,
		index: 0,
		...verify ? { verification: verify } : {}
	};
	if (!complex || parts.length === 1 && !condition.test(outside.toLowerCase())) return;
	if (/^(?:do not|never|must not|don['’]t)\b|^(?:禁止|切勿|不要)/iu.test(parts[0])) return { kind: "blocked" };
	if (/\b(?:do not|never|must not|don't|don’t)\s+(?:click|press|tap)\s+(?:anything|any\b)|(?:不要|禁止|勿)点击任何/iu.test(outside)) return { kind: "blocked" };
	if (condition.test(outside.toLowerCase()) && /^(?:(?:only|please)\s+)*(?:click|press|tap|check|type|fill|select|choose|if|unless)\b|^(?:请|仅|只)?(?:点击|按下|勾选|输入|选择|如果|若)/iu.test(parts[0])) return { kind: "blocked" };
	return {
		kind: "planned",
		goal
	};
}
//#endregion
//#region src/ningbaiuse-targets.ts
const families = [
	["mcp__playwright-mcp__", "browser"],
	["mcp__chrome-devtools-mcp__", "browser"],
	["dsh_browser_", "browser"],
	["cua_driver_native__", "computer"],
	["mcp__cua-driver-mcp__", "computer"],
	["mcp__windows__", "computer"]
];
const mutation = /^(?:browser_)?(?:click|double_click|right_click|hover|type|type_text|drag|fill(?:_form)?|select(?:_option)?|check|clear|set_value|press_key|hotkey|scroll)$/i;
const observation = /^(?:browser_)?(?:snapshot|a11y|take_snapshot|take_screenshot|screenshot|find|wait_for|console_messages|network_requests?|list_pages|list_console_messages|list_network_requests|get_window_state|list_windows|list_apps|verify_state|get_desktop_state|health_report|check_permissions)$/i;
const navigates = /^(?:browser_)?(?:navigate(?:_back)?|open|back|forward|refresh|switch_tab|close_tab|tabs|select_page|new_page|close_page|navigate_page|switch_window|focus_window|launch_app)$/i;
const stale = "Target expired. Read the native snapshot again before acting.";
const outside = "Target was not shown for this task. Read the native snapshot or refine the search.";
const none = "No confirmed target. Stop and refine the search before acting.";
function record$2(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
const expired = { kind: "spent" };
const boundary = "\0";
function retainLocators(values) {
	if (values.length === 0) return;
	if (values.length === 1 && !values[0].startsWith(boundary)) return detachObservationText(values[0]);
	if (values.some((value) => value.includes(boundary))) return values.map(detachObservationText);
	return detachObservationText(boundary + values.join(boundary) + boundary);
}
function wasShown(locators, value) {
	if (typeof locators !== "string") return locators?.includes(value) === true;
	if (!locators.startsWith(boundary)) return locators === value;
	return !value.includes(boundary) && locators.includes(boundary + value + boundary);
}
/** Scoped, one-action authority. Retain only the displayed native locators, never page contents. */
function targetEvidence() {
	const scopes = {
		browser: /* @__PURE__ */ new WeakMap(),
		computer: /* @__PURE__ */ new WeakMap()
	};
	const epochs = /* @__PURE__ */ new WeakMap();
	function revoke(session) {
		const epoch = epochs.get(session);
		if (epoch !== void 0) epochs.set(session, epoch + 1);
	}
	function start(exec, focused) {
		const family = families.find(([prefix]) => exec.name.startsWith(prefix));
		if (!exec.agent || !family) return;
		const scope = scopes[family[1]];
		if (!focused && !scope.has(exec.agent)) return;
		const session = exec.agent.session;
		const epoch = epochs.get(session) ?? 0;
		if (session && !epochs.has(session)) epochs.set(session, epoch);
		scope.set(exec.agent, {
			kind: "reading",
			token: exec.token,
			epoch
		});
	}
	function finish(exec, view, nativeText, resultValue) {
		const family = families.find(([prefix]) => exec.name.startsWith(prefix));
		if (!exec.agent || !family) return;
		const scope = scopes[family[1]];
		const cursor = scope.get(exec.agent);
		if (cursor?.kind !== "reading" || cursor.token !== exec.token || cursor.epoch !== (epochs.get(exec.agent.session) ?? 0)) return;
		if (!view) {
			scope.delete(exec.agent);
			return;
		}
		const expires = Date.now() + 3e5;
		if (view.state !== "ready") {
			scope.set(exec.agent, {
				kind: "none",
				epoch: cursor.epoch,
				expires
			});
			return;
		}
		const window = nativeText && /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\b/m.exec(nativeText);
		const args = record$2(exec.arguments);
		let checked = view.checked;
		let refs = view.refs;
		if (window && view.plannedGoal) {
			const elements = record$2(record$2(resultValue).structuredContent).elements;
			if (Array.isArray(elements)) {
				let disabled;
				for (const item of elements) if (item?.enabled === false) (disabled ??= /* @__PURE__ */ new Set()).add(String(item.element_index));
				if (disabled) refs = refs.filter((ref) => !disabled.has(ref));
			}
		}
		if (window && view.field) {
			const elements = record$2(record$2(resultValue).structuredContent).elements;
			const id = view.refs[0];
			const control = Array.isArray(elements) && elements.find((item) => String(item?.element_index) === id);
			if (control?.enabled === false) {
				scope.set(exec.agent, {
					kind: "none",
					epoch: cursor.epoch,
					expires
				});
				return;
			}
			if (typeof control?.selected === "boolean" && /^(?:checkbox|radiobutton)$/iu.test(control.role)) checked = control.selected;
		}
		scope.set(exec.agent, {
			kind: "ready",
			epoch: cursor.epoch,
			expires,
			provider: family[0],
			locators: retainLocators(family[0] === "dsh_browser_" ? view.selectors : refs),
			...view.plannedGoal ? { plannedGoal: view.plannedGoal } : {},
			field: view.field,
			checked,
			window: window ? window.slice(1).map(detachObservationText) : void 0,
			page: args.pageId,
			session: args.session
		});
	}
	function check(exec, dispatch = false, plan) {
		const family = families.find(([prefix]) => exec.name.startsWith(prefix));
		if (!family || !exec.agent) return;
		const scope = scopes[family[1]];
		const cursor = scope.get(exec.agent);
		const method = exec.name.slice(family[0].length);
		if (!cursor && !plan) return;
		if (observation.test(method)) return;
		if (plan === "blocked") return none;
		if (!cursor) return stale;
		if (navigates.test(method)) {
			if (plan) return outside;
			if (dispatch) scope.set(exec.agent, expired);
			return;
		}
		if (!mutation.test(method)) return outside;
		if (cursor.kind === "reading" || cursor.kind === "spent") return stale;
		if (cursor.epoch !== (epochs.get(exec.agent.session) ?? 0) || Date.now() >= cursor.expires) return stale;
		if (cursor.kind === "none") return none;
		const focus = cursor;
		if (focus.provider !== family[0]) return outside;
		const args = record$2(exec.arguments);
		if (args.pageId !== focus.page) return outside;
		if (plan === "planned" && (!focus.plannedGoal || !allowsPlannedAction(focus.plannedGoal, method.toLowerCase(), args, family[0]))) return outside;
		if (plan === "ordered" && !focus.field && (!/^(?:browser_)?click$/u.test(method) || args.button !== void 0 && args.button !== "left" || args.doubleClick === true || args.count !== void 0 && args.count !== 1 || args.modifier !== void 0 || args.modifiers !== void 0 && (!Array.isArray(args.modifiers) || args.modifiers.length !== 0) || args.x !== void 0 || args.y !== void 0)) return outside;
		if (focus.field && !permitsField(focus.field, method.toLowerCase(), args)) return outside;
		if ((method === "click" || method === "browser_click") && focus.field?.kind === "checkbox" && focus.field.value !== void 0) {
			if (focus.checked === void 0) return "Checkbox state unavailable. Use a native checked-state setter or read its state before toggling.";
			if (focus.checked === (focus.field.value === "true")) return "The checkbox already has the requested state. No click is needed.";
		}
		if (family[1] === "computer") {
			const explicit = args.target === void 0 ? void 0 : record$2(args.target);
			if (!focus.window || String(args.window_id) !== focus.window[0] || String(args.pid) !== focus.window[1] || args.snapshot_id !== focus.window[2] || !Number.isSafeInteger(args.element_index) || !wasShown(focus.locators, String(args.element_index)) || args.element_token !== void 0 || args.x !== void 0 || args.y !== void 0 || args.from_zoom !== void 0 || args.session !== focus.session || args.scope !== void 0 && args.scope !== "window" || explicit && (explicit.kind !== "window" || explicit.window_id !== args.window_id || explicit.pid !== args.pid)) return outside;
		} else if (family[0] === "dsh_browser_") {
			const locator = record$2(args.target);
			if ((locator.by ?? "css") !== "css" || typeof locator.value !== "string" || !wasShown(focus.locators, locator.value) || locator.index !== void 0 && locator.index !== 0 || args.x !== void 0 || args.y !== void 0) return outside;
		} else {
			const ids = [
				"target",
				"ref",
				"uid",
				"from_uid",
				"to_uid",
				"startTarget",
				"endTarget",
				"startRef",
				"endRef"
			].filter((key) => args[key] !== void 0).map((key) => args[key]);
			if (Array.isArray(args.fields)) for (const field of args.fields) {
				const item = record$2(field);
				ids.push(item.target ?? item.ref ?? item.uid);
			}
			if (ids.length === 0 || ids.some((id) => typeof id !== "string" || !wasShown(focus.locators, id))) return outside;
		}
		if (dispatch) scope.set(exec.agent, {
			kind: "spent",
			token: exec.token
		});
	}
	function consumed(exec) {
		const family = families.find(([prefix]) => exec.name.startsWith(prefix));
		const cursor = family && exec.agent && scopes[family[1]].get(exec.agent);
		return cursor?.kind === "spent" && cursor.token === exec.token;
	}
	return {
		start,
		finish,
		check,
		consumed,
		revoke
	};
}
//#endregion
//#region src/ningbaiuse-window.ts
function record$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** CUA indexes are local to one window snapshot. Validate the native text and its independently typed identity. */
function verifiedWindowText(text, value) {
	const header = /^window_id=([1-9]\d{0,15}) pid=([1-9]\d{0,9}) elements=\d{1,8}(\r?\n|$)/u.exec(text);
	if (!header || /\nwindow_id=/u.test(text) || !record$1(value) || !record$1(value.structuredContent)) return;
	if (Array.isArray(value.content) && value.content.some((block) => !record$1(block) || block.type !== "text")) return;
	const { window_id, pid, snapshot_id } = value.structuredContent;
	if (!Number.isSafeInteger(window_id) || !Number.isSafeInteger(pid) || String(window_id) !== header[1] || String(pid) !== header[2] || typeof snapshot_id !== "string" || !/^s[0-9a-f]{8}$/u.test(snapshot_id) || snapshot_id.length !== 9) return;
	const newline = header[3] || "\n";
	const existing = text.indexOf("\nsnapshot_id=");
	if (existing >= 0) {
		const next = header[0].length, expected = "snapshot_id=" + snapshot_id;
		return existing === next - 1 && (text.slice(next) === expected || text.startsWith(expected + newline, next)) && text.indexOf("\nsnapshot_id=", next) < 0 ? text : void 0;
	}
	const endOfHeader = header[0].length - header[3].length;
	return text.slice(0, endOfHeader) + newline + "snapshot_id=" + snapshot_id + text.slice(endOfHeader);
}
//#endregion
//#region src/ningbaiuse-verification.ts
const postcondition = /(?:\b(?:then|and)\s+(?:verify|confirm)(?:\s+that)?(?:\s+(?:the\s+)?(?:status|text|message)(?:\s+(?:reads|says|is))?)?\s*|(?:然后|并|再)(?:确认|验证)(?:是否)?(?:显示|出现|可见)?\s*)(?:"([^"\r\n]{1,120})"|“([^”\r\n]{1,120})”|「([^」\r\n]{1,120})」)(?:\s+(?:is\s+visible|appears)|可见)?[.!。！]?\s*$/iu;
const playwright$1 = "mcp__playwright-mcp__";
const windows$1 = ["cua_driver_native__", "mcp__cua-driver-mcp__"];
const webRow = /^\s*-\s+(?:paragraph|status|text|generic|heading)(?:\s+\[[^\]\r\n]+\])*(?::\s*(.+?)|\s+"([^"]+)"(?:\s+\[[^\]\r\n]+\])*)\s*$/u;
const windowRow = /^\s*-\s+(?:\[\d+\]\s+)?(?:Text|StaticText|Label|Status|StatusBar)\s+"([^"]+)"(?:\s+\[[^\r\n]*\])?\s*$/u;
function statusLine(text, expected, pattern, start) {
	let fenced = false;
	for (let i = start; i < text.length;) {
		const newline = text.indexOf("\n", i);
		const end = newline === -1 ? text.length : newline;
		const line = text.slice(i, end).trimEnd();
		if (line.startsWith("### ")) break;
		if (line.startsWith("```")) {
			if (fenced || i !== start || !/^```(?:yaml|yml)?$/u.test(line)) break;
			fenced = true;
		}
		if (line.length <= 1024 && line.includes(expected)) {
			const match = pattern.exec(line);
			if ((match?.[1] ?? match?.[2]) === expected) return "Visible status: " + expected;
		}
		i = end + 1;
	}
	return "Requested status was not observed in this snapshot. Read again for the full view.";
}
/** Bind one explicit status check to the final result of one admitted action and the next native read. */
function nativeStatusChecks() {
	const pending = /* @__PURE__ */ new WeakMap();
	function arm(exec, goal) {
		if (!exec.agent || !goal) return;
		const match = postcondition.exec(goal);
		const expected = match?.[1] ?? match?.[2] ?? match?.[3];
		if (!expected?.trim()) return;
		const prefix = windows$1.find((prefix) => exec.name.startsWith(prefix));
		if (!prefix && !exec.name.startsWith(playwright$1)) return;
		const args = exec.arguments;
		pending.set(exec.agent.session, {
			owner: exec.agent,
			expected,
			phase: "action",
			token: exec.token,
			expires: Date.now() + 6e4,
			observation: prefix ? prefix + "get_window_state" : "mcp__playwright-mcp__browser_snapshot",
			window: prefix ? {
				id: args.window_id,
				pid: args.pid,
				previous: args.snapshot_id
			} : void 0
		});
	}
	function start(exec) {
		if (!exec.agent) return;
		const check = pending.get(exec.agent.session);
		if (!check) return;
		if (check.phase !== "ready" || check.owner !== exec.agent || check.observation !== exec.name || Date.now() >= check.expires) {
			pending.delete(exec.agent.session);
			return;
		}
		check.phase = "reading";
		check.token = exec.token;
	}
	function finish(exec, failed) {
		if (!exec.agent) return;
		const check = pending.get(exec.agent.session);
		if (!check || check.token !== exec.token) return;
		if (check.phase === "action" && !failed && !exec.signal.aborted) check.phase = "ready";
		else pending.delete(exec.agent.session);
	}
	function read(exec, text, value) {
		if (!exec.agent) return;
		const check = pending.get(exec.agent.session);
		if (!check || check.phase !== "reading" || check.token !== exec.token) return;
		pending.delete(exec.agent.session);
		if (Date.now() >= check.expires || text.length > 2e6 || hasNativeNotice(text)) return;
		if (check.window) {
			const native = verifiedWindowText(text, value);
			if (!native) return;
			const header = /^window_id=(\d+) pid=(\d+) elements=\d+\r?\nsnapshot_id=(s[\da-f]{8})\b/u.exec(native);
			if (!header || header[1] !== String(check.window.id) || header[2] !== String(check.window.pid) || header[3] === check.window.previous) return;
			return statusLine(native, check.expected, windowRow, header[0].length);
		}
		const heading = /^### Snapshot\r?\n/gmu.exec(text);
		if (heading) return statusLine(text, check.expected, webRow, heading.index + heading[0].length);
	}
	return {
		arm,
		start,
		finish,
		read,
		clear: (session) => pending.delete(session)
	};
}
//#endregion
//#region src/ningbaiuse-tool.ts
const snapshots = {
	browser: [
		"mcp__playwright-mcp__browser_snapshot",
		"mcp__chrome-devtools-mcp__take_snapshot",
		"dsh_browser_snapshot",
		"dsh_browser_a11y"
	],
	computer: [
		"cua_driver_native__get_window_state",
		"mcp__cua-driver-mcp__get_window_state",
		"mcp__windows__snapshot",
		"cua_driver_native__list_windows",
		"mcp__cua-driver-mcp__list_windows",
		"cua_driver_native__list_apps",
		"mcp__cua-driver-mcp__list_apps"
	]
};
const allSnapshots = /* @__PURE__ */ new Set([...snapshots.browser, ...snapshots.computer]);
const lifetimeMs = 5 * 6e4;
function currentGoal(intent) {
	if (typeof intent === "string") return intent;
	if (!intent || intent.pending !== void 0) return;
	if (intent.kind === "planned") return intent.goal;
	if (intent.kind === "ordered") return intent.steps[intent.index];
}
function nativeRequest(message) {
	const blocks = message.content;
	if (message.source.kind !== "user" || blocks.length !== 1 || blocks[0]?.type !== "text") return;
	const goal = blocks[0].text.trim();
	if (!goal || /ningbaiuse|手动(?:搜索|查找|筛选)|manual (?:search|filter)/i.test(goal)) return;
	return blocks[0].text.length > 4096 && goal.length <= 4096 ? detachObservationText(goal) : goal;
}
function suggestedArgs(tool, options) {
	const properties = tool.parameters.properties;
	const result = {};
	if (!properties || typeof properties !== "object") return result;
	if ("include_screenshot" in properties) result.include_screenshot = false;
	if ("use_vision" in properties) result.use_vision = false;
	if ("query" in properties && options.query && !/\s/u.test(options.query)) result.query = options.query;
	if ("max_elements" in properties && !options.offset && (!options.query || result.query)) result.max_elements = Math.max(20, options.limit ?? 32);
	return result;
}
function nativeCallHint(tool, options, matchUserGoal) {
	const args = suggestedArgs(tool, options);
	if (matchUserGoal) delete args.query;
	const required = Array.isArray(tool.parameters.required) ? tool.parameters.required.filter((key) => typeof key === "string" && !(key in args)) : [];
	const target = tool.name.endsWith("__get_window_state") ? " Use the current window target." + (matchUserGoal ? "" : " For later single-label searches, call this tool directly.") : "";
	const missing = required.length ? " Supply " + required.join(", ") + "." : "";
	return "Next call " + tool.name + " with " + JSON.stringify(args) + "." + missing + target;
}
/** Prepare one rendering of a native observation. Permission, capture and actions stay with its owning tool. */
function installNingbaiuse(ctx) {
	const requests = /* @__PURE__ */ new WeakMap();
	const intents = /* @__PURE__ */ new WeakMap();
	const claims = /* @__PURE__ */ new WeakMap();
	const automaticOnly = /* @__PURE__ */ new WeakSet();
	const reading = /* @__PURE__ */ new WeakMap();
	const targets = targetEvidence();
	const status = nativeStatusChecks();
	function guardMode(exec) {
		if (!exec.agent) return;
		const intent = intents.get(exec.agent.session);
		if (intent && typeof intent !== "string") return intent.pending === void 0 ? intent.kind : "blocked";
	}
	ctx.on("agent/inbox/claimed", ({ agent, message }) => {
		if (message.source.kind !== "user") return;
		const goal = nativeRequest(message);
		const plan = goal && planGoal(goal);
		if (goal && plan && plan.kind !== "blocked") claims.set(agent.session, {
			goal,
			plan
		});
		else claims.delete(agent.session);
		if (goal && (!plan || plan.kind !== "planned")) automaticOnly.add(agent.session);
		else automaticOnly.delete(agent.session);
	});
	ctx.on("session/event", (session, event) => {
		if (event.type !== "turn/start" && event.type !== "turn/end" && (event.type !== "user/message" || event.data.source.kind !== "user")) return;
		const claim = claims.get(session);
		intents.delete(session);
		if (claim) claims.delete(session);
		automaticOnly.delete(session);
		targets.revoke(session);
		status.clear(session);
		if (event.type !== "user/message") return;
		const goal = nativeRequest(event.data);
		if (goal) {
			const plan = claim?.goal === goal ? claim.plan : planGoal(goal);
			if (plan?.kind !== "planned") automaticOnly.add(session);
			if (plan) {
				if (plan.kind === "ordered") plan.steps = plan.steps.map(detachObservationText);
				else if (plan.kind === "planned") plan.goal = detachObservationText(plan.goal);
				intents.set(session, plan);
			} else if (isTargetRequest(goal)) intents.set(session, detachObservationText(goal));
		}
	});
	ctx.tools.guard((exec) => targets.check(exec, false, guardMode(exec)));
	ctx.on("tools/pre-execute", async (exec, next) => {
		const reason = targets.check(exec, false, guardMode(exec));
		return reason ? {
			kind: "deny",
			reason
		} : next();
	}, { prepend: true });
	ctx.tools.register(defineTool({
		name: "ningbaiuse",
		description: "Filter a large browser or desktop snapshot, then call the named native tool. For small pages use the native snapshot directly. For CUA use get_window_state with query and include_screenshot=false directly. Refresh after actions or window changes and use the new refs.",
		parameters: {
			surface: {
				type: "string",
				enum: ["browser", "computer"],
				required: true
			},
			query: {
				type: "string",
				description: "Optional control name or role."
			},
			offset: {
				type: "integer",
				description: "Matching rows to skip (default 0)."
			},
			limit: {
				type: "integer",
				description: "Maximum matching rows to show."
			},
			tool: {
				type: "string",
				description: "Optional exact native observation tool to use."
			}
		},
		output: {
			schema: { type: "string" },
			render: (_args, text) => [{
				type: "text",
				text
			}]
		},
		async execute({ surface, query, offset, limit, tool }, exec) {
			const agent = exec.agent;
			if (!agent) throw new Error("Open an Agent session to use ningbaiuse.");
			exec.signal.throwIfAborted();
			requests.delete(agent);
			if (query !== void 0 && query.length > 240) throw new Error("query exceeds 240 characters.");
			if (offset !== void 0 && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error("offset must be a non-negative integer.");
			if (limit !== void 0 && (!Number.isSafeInteger(limit) || limit < 1 || limit > 40)) throw new Error(`limit must be between 1 and 40.`);
			const visible = ctx.tools.definitions(agent, exec.toolSet);
			const candidates = snapshots[surface].flatMap((name) => visible.filter((def) => def.name.toLowerCase() === name));
			const selected = tool === void 0 ? candidates[0] : candidates.find((candidate) => candidate.name === tool);
			if (!selected) throw new Error("No matching native observation tool is available in this session." + (candidates.length ? " Available: " + candidates.map((candidate) => candidate.name).join(", ") : ""));
			const options = {
				query: query?.trim(),
				offset,
				limit
			};
			requests.set(agent, {
				options,
				name: selected.name,
				expires: Date.now() + lifetimeMs
			});
			const alternatives = candidates.filter((candidate) => candidate !== selected);
			const other = alternatives.length ? " Other available observations: " + alternatives.map((candidate) => candidate.name).join(", ") + "." : "";
			return nativeCallHint(selected, options, !!currentGoal(intents.get(agent.session))) + other;
		}
	}), { when: ({ agent, signal }) => !signal.aborted && !automaticOnly.has(agent.session) && ctx.tools.definitions(agent).some((def) => allSnapshots.has(def.name.toLowerCase())) });
	ctx.on("tools/execute", async (exec, next) => {
		const agent = exec.agent;
		status.start(exec);
		const request = agent && requests.get(agent);
		if (agent && request && request.name === exec.name && request.token === void 0) if (request.expires <= Date.now() || exec.signal.aborted) requests.delete(agent);
		else request.token = exec.token;
		if (allSnapshots.has(exec.name.toLowerCase())) {
			const goal = agent && currentGoal(intents.get(agent.session));
			const prepared = request?.token === exec.token;
			if (goal && agent) reading.set(agent, {
				goal,
				token: exec.token
			});
			targets.start(exec, !!goal || !!(prepared && request.options.query));
		} else {
			const reason = targets.check(exec, true, guardMode(exec));
			if (reason) return {
				isError: true,
				content: [{
					type: "text",
					text: reason
				}],
				error: { message: reason }
			};
			if (agent && agent.session && targets.consumed(exec)) {
				const session = agent.session;
				const intent = intents.get(session);
				const goal = currentGoal(intent);
				if (intent && goal) {
					const plan = typeof intent === "string" ? void 0 : intent;
					if (!plan) status.arm(exec, goal);
					if (plan?.kind === "ordered" && plan.index === plan.steps.length - 1 && plan.verification) {
						const then = /^(?:确认|验证|检查|确保)/u.test(plan.verification) ? "，然后" : " then ";
						status.arm(exec, goal + then + plan.verification);
					}
					if (plan) plan.pending = exec.token;
					else intents.set(session, {
						kind: "ordered",
						steps: [goal],
						index: 0,
						pending: exec.token
					});
					targets.revoke(session);
				}
			}
		}
		return next();
	});
	ctx.on("tools/post-execute", async (exec, result, next) => {
		const decision = await next();
		const agent = exec.agent;
		if (!agent) return decision;
		const request = requests.get(agent);
		const prepared = request?.name === exec.name && request.token === exec.token;
		if (prepared) requests.delete(agent);
		const options = prepared && request.expires > Date.now() ? request.options : void 0;
		const automatic = reading.get(agent);
		const intent = automatic?.token === exec.token ? intents.get(agent.session) : void 0;
		const goal = automatic && currentGoal(intent) === automatic.goal ? automatic.goal : void 0;
		if (automatic?.token === exec.token) reading.delete(agent);
		const windowState = exec.name === "cua_driver_native__get_window_state" || exec.name === "mcp__cua-driver-mcp__get_window_state";
		if (exec.signal.aborted || result.isError || decision.kind !== "accept" || decision.content !== void 0 || decision.value !== void 0 || !result.content.every((block) => block.type === "text")) return decision;
		const scopeKey = windowState ? "query" : exec.name === "mcp__playwright-mcp__browser_snapshot" ? "target" : void 0;
		if (goal && scopeKey && exec.arguments && typeof exec.arguments === "object" && Reflect.get(exec.arguments, scopeKey)) {
			targets.finish(exec, {
				state: "none",
				refs: [],
				selectors: []
			});
			automaticOnly.delete(agent.session);
			if (result.content.some((block) => hasNativeNotice(block.text))) return decision;
			return {
				...decision,
				content: [{
					type: "text",
					text: "Stop. ref=NONE index=-1. Read the current page or window without a target or query."
				}]
			};
		}
		if (!options && !goal && result.content.length === 1) {
			const checked = status.read(exec, result.content[0].text, result.value);
			if (checked !== void 0) {
				targets.finish(exec, {
					state: "none",
					refs: [],
					selectors: []
				});
				return {
					...decision,
					content: [{
						type: "text",
						text: checked
					}]
				};
			}
		}
		if (!options && !goal && allSnapshots.has(exec.name.toLowerCase()) && result.content.some((block) => block.text.length > 1200)) automaticOnly.delete(agent.session);
		if (!options && !goal && !windowState) {
			if (allSnapshots.has(exec.name.toLowerCase())) targets.finish(exec);
			return decision;
		}
		let changed = false;
		let selection, source;
		const content = result.content.map((block) => {
			const native = windowState ? verifiedWindowText(block.text, result.value) : block.text;
			if (native === void 0) return block;
			const capture = result.content.length === 1 && (goal || options?.query) ? (view) => {
				selection = view;
				source = native;
			} : void 0;
			const text = typeof intent !== "string" && intent?.kind === "planned" && goal ? capture ? projectPlannedObservation(native, options, capture, goal) : native : options || goal ? projectObservation(native, options, capture, goal) : native;
			if (text === block.text) return block;
			changed = true;
			return {
				...block,
				text
			};
		});
		if (allSnapshots.has(exec.name.toLowerCase())) {
			if (goal && selection?.state !== "ready") automaticOnly.delete(agent.session);
			targets.finish(exec, selection ?? (goal || options?.query ? {
				state: "none",
				refs: [],
				selectors: []
			} : void 0), source, result.value);
		}
		return changed ? {
			...decision,
			content
		} : decision;
	}, { prepend: true });
	ctx.on("tools/result", (exec, result) => {
		status.finish(exec, result.isError === true);
		const agent = exec.agent;
		const session = agent?.session;
		const intent = session && intents.get(session);
		if (session && intent && typeof intent !== "string" && intent.pending === exec.token) {
			intent.pending = void 0;
			targets.revoke(session);
			if (intent.kind === "ordered") {
				if (result.isError === false && !exec.signal.aborted) intent.index++;
				if (intent.index === intent.steps.length) intents.set(session, { kind: "blocked" });
			}
		}
		const request = agent && requests.get(agent);
		if (agent && request?.name === exec.name && (request.token === exec.token || !request.token && result.isError)) requests.delete(agent);
		if (agent && result.isError && allSnapshots.has(exec.name.toLowerCase())) {
			targets.start(exec, false);
			if (agent.session) automaticOnly.delete(agent.session);
		}
	});
}
//#endregion
//#region src/ningbaiuse-visual.ts
const edge = 640;
const byteLimit = 128 * 1024;
const playwright = "mcp__playwright-mcp__browser_take_screenshot";
const devtools = "mcp__chrome-devtools-mcp__take_screenshot";
const windows = ["cua_driver_native__get_window_state", "mcp__cua-driver-mcp__get_window_state"];
const browser = [playwright, devtools];
function record(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function requested(message) {
	if (message.source.kind !== "user") return false;
	let enabled = false;
	for (const block of message.content) {
		if (block.type !== "text") continue;
		if (/(?:不要|不用|无需|禁止|取消|关闭|别|勿)[^。！？\n]{0,24}(?:预览|截图)|\b(?:no|not|never|skip|without|disable|don['’]t)[^.!?\n]{0,40}\b(?:preview|screenshot)|\bpreview\s+(?:off|disabled|not needed)\b/iu.test(block.text)) return false;
		if (/视觉预览|画面预览|截图预览|(?:预览|看一眼)(?:一下)?(?:当前|这个)?(?:窗口|网页|浏览器)(?:的)?(?:截图|画面)|\b(?:visual preview|screenshot preview|preview (?:this |the |current )?(?:window|viewport|screenshot))\b/iu.test(block.text)) enabled = true;
	}
	return enabled;
}
function parameters(def, pid, window_id) {
	const props = record(def.parameters.properties);
	const enumHas = (key, value) => {
		const values = record(props[key]).enum;
		return Array.isArray(values) && values.includes(value);
	};
	const args = {};
	if (windows.includes(def.name)) {
		if (![
			"pid",
			"window_id",
			"max_dimension",
			"include_accessibility_tree",
			"include_screenshot"
		].every((key) => props[key])) return;
		Object.assign(args, {
			pid,
			window_id,
			include_screenshot: true,
			include_accessibility_tree: false,
			max_dimension: edge
		});
	} else if (browser.includes(def.name) && props.fullPage) {
		args.fullPage = false;
		if (def.name === playwright && enumHas("scale", "css")) args.scale = "css";
		if (def.name === playwright && enumHas("type", "jpeg")) args.type = "jpeg";
		if (def.name === devtools && enumHas("format", "jpeg")) {
			args.format = "jpeg";
			if (props.quality) args.quality = 70;
		}
	} else return;
	const required = def.parameters.required;
	if (Array.isArray(required) && required.some((key) => typeof key !== "string" || !(key in args))) return;
	return args;
}
function previewCapture(exec) {
	const args = record(exec.arguments);
	if (windows.includes(exec.name)) return positiveId(args.pid) && positiveId(args.window_id) && args.include_screenshot !== false && Object.keys(args).every((key) => [
		"pid",
		"window_id",
		"include_screenshot",
		"include_accessibility_tree",
		"max_dimension",
		"max_elements",
		"query"
	].includes(key));
	return browser.includes(exec.name) && args.fullPage !== true && Object.keys(args).every((key) => [
		"scale",
		"type",
		"format",
		"quality",
		"fullPage"
	].includes(key));
}
function positiveId(id) {
	return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}
function fits(ref) {
	return Number.isSafeInteger(ref.width) && ref.width > 0 && ref.width <= edge && Number.isSafeInteger(ref.height) && ref.height > 0 && ref.height <= edge && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= byteLimit;
}
function previewText(block) {
	if (block.type !== "text") return [];
	if (/data:image\/[^,\s]+,|(?:^|[^\w/+])[a-z0-9/+]{256,}={0,2}/iu.test(block.text)) return [{
		type: "text",
		text: "Inline encoded image omitted."
	}];
	return [block];
}
async function thumbnail(store, block, signal) {
	if (fits(block.attachment)) return block;
	const { width, height } = block.attachment;
	const scale = Math.min(1, edge / Math.max(width, height));
	const variant = await store.readImageRequest(block.attachment, {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
		imageTargetBytes: 64 * 1024,
		maxImageBytes: byteLimit
	}, signal);
	signal.throwIfAborted();
	if (!fits(variant) || variant.data.byteLength !== variant.bytes) throw new Error("Invalid request image");
	const attachment = await store.saveImage({
		data: variant.data,
		mediaType: variant.mediaType,
		name: "visual-preview"
	});
	if (!fits(attachment)) throw new Error("Invalid normalized image");
	return {
		type: "image",
		attachment
	};
}
/** Optional projection of an accepted native screenshot. The provider owns capture, approval, and image admission. */
function installVisualPreview(ctx) {
	const advertised = /* @__PURE__ */ new WeakSet();
	const epochs = /* @__PURE__ */ new WeakMap();
	const capturing = /* @__PURE__ */ new Map();
	ctx.on("agent/inbox/claimed", ({ agent, message }) => {
		if (message.source.kind !== "user") return;
		if (requested(message)) advertised.add(agent.session);
		else advertised.delete(agent.session);
	});
	ctx.on("session/event", (session, event) => {
		if (event.type === "user/message" && event.data.source.kind !== "user") return;
		if (![
			"turn/start",
			"turn/end",
			"permission/preset",
			"user/message"
		].includes(event.type)) return;
		epochs.delete(session);
		advertised.delete(session);
		if (event.type === "user/message" && requested(event.data)) {
			advertised.add(session);
			epochs.set(session, {});
		}
	});
	ctx.tools.register(defineTool({
		name: "ningbaiuse_preview",
		description: "Prepare a compact visual preview. Call the returned native observation once. Use a fresh accessibility snapshot for actions.",
		parameters: {
			surface: {
				type: "string",
				enum: ["browser", "computer"],
				required: true
			},
			pid: {
				type: "integer",
				description: "Windows PID from the selected native window."
			},
			window_id: {
				type: "integer",
				description: "HWND from the same native window."
			}
		},
		output: {
			schema: { type: "string" },
			render: (_args, text) => [{
				type: "text",
				text
			}]
		},
		async execute({ surface, pid, window_id }, exec) {
			exec.signal.throwIfAborted();
			if (!exec.agent || !epochs.has(exec.agent.session)) throw new Error("Request a visual preview in the current turn.");
			if (surface === "computer" && !(positiveId(pid) && positiveId(window_id))) throw new Error("Supply the pid and window_id from the same native window.");
			const visible = ctx.tools.definitions(exec.agent, exec.toolSet);
			for (const name of surface === "browser" ? browser : windows) {
				const native = visible.find((def) => def.name === name);
				const args = native && parameters(native, pid, window_id);
				if (args) return "Next call " + name + " with " + JSON.stringify(args) + ".";
			}
			throw new Error("A compatible native screenshot tool is not available in this session.");
		}
	}), { when: ({ agent, modelSelection, signal }) => {
		if (signal.aborted || !advertised.has(agent.session)) return false;
		if (!ctx.tools.definitions(agent).some((def) => parameters(def))) return false;
		return ctx.llm.resolveModelInfo(modelSelection.provider, modelSelection.model, signal).then((info) => !signal.aborted && info.inputModalities?.includes("image") === true, () => false);
	} });
	ctx.on("tools/execute", (exec, next) => {
		const agent = exec.agent;
		const epoch = agent && epochs.get(agent.session);
		if (epoch && previewCapture(exec)) capturing.set(exec.token, epoch);
		return next();
	});
	ctx.on("tools/post-execute", (exec, result, next) => {
		const agent = exec.agent;
		const epoch = capturing.size && capturing.get(exec.token);
		if (!agent || !epoch) return next();
		capturing.delete(exec.token);
		return next().then(async (decision) => {
			if (result.isError || decision.kind !== "accept" || decision.content !== void 0 || decision.value !== void 0) return decision;
			const images = result.content.filter((block) => block.type === "image");
			if (images.length === 1 && images[0].offloaded) return decision;
			const content = result.content.flatMap(previewText);
			if (exec.signal.aborted || epoch !== epochs.get(agent.session)) {
				content.push({
					type: "text",
					text: "Visual preview expired. Request a fresh preview."
				});
				return {
					...decision,
					content
				};
			}
			try {
				if (ctx.tools.checkGuards(exec)) throw new Error("Capture permission expired");
				if (images.length !== 1) throw new Error("Expected a single image");
				if (windows.includes(exec.name)) {
					const target = record(record(result.value).structuredContent);
					const args = record(exec.arguments);
					if (target.pid !== args.pid || target.window_id !== args.window_id) throw new Error("Window identity changed");
				}
				const image = await thumbnail(ctx.attachments, images[0], exec.signal);
				exec.signal.throwIfAborted();
				if (epoch !== epochs.get(agent.session) || ctx.tools.checkGuards(exec)) throw new Error("Preview expired");
				content.push({
					type: "text",
					text: "Visual preview (" + image.attachment.width + " x " + image.attachment.height + "). Use the native accessibility snapshot for control references."
				}, image);
			} catch {
				content.push({
					type: "text",
					text: "Visual preview unavailable. Use the native accessibility snapshot."
				});
			}
			return {
				...decision,
				content
			};
		});
	}, { prepend: true });
	ctx.on("tools/result", (exec) => {
		if (capturing.size) capturing.delete(exec.token);
	});
}
//#endregion
//#region src/connectors/builtin-catalog.ts
const EMBEDDED_FALLBACK_CATALOG = {
	schemaVersion: 1,
	catalogVersion: "2026.11.25-1",
	updatedAt: "2026-11-25T12:00:00.000Z",
	connectors: [
		{
			id: "feishu",
			name: {
				zh: "飞书",
				en: "Feishu / Lark"
			},
			summary: {
				zh: "读写飞书文档、多维表格、日历、任务、邮件与会话消息，附带官方 Agent Skills。",
				en: "Read and write Feishu docs, Bitable, calendar, tasks, mail, and messages with official Agent Skills."
			},
			category: "office-suite",
			icon: "feishu",
			color: "#3370ff",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/larksuite/cli",
				docs: "https://github.com/larksuite/cli#readme",
				openPlatform: "https://open.feishu.cn/"
			},
			drivers: [{
				kind: "cli",
				id: "feishu-cli",
				binary: "lark-cli",
				installSource: {
					kind: "npm",
					package: "@larksuite/cli"
				},
				versionArgs: ["--version"]
			}, {
				kind: "mcp-stdio",
				id: "feishu-openapi-mcp",
				command: "npx",
				args: ["-y", "@larksuiteoapi/lark-mcp"],
				toolLoading: "on-demand"
			}],
			auth: {
				mode: "cli-native",
				cliLoginCommand: [
					"lark-cli",
					"auth",
					"login"
				],
				guideSteps: {
					zh: ["安装飞书官方 CLI（lark-cli）并同步官方办公 Skills。", "通过官方登录命令完成授权。"],
					en: ["Install the official Feishu CLI (lark-cli).", "Complete the native login command."]
				}
			},
			healthCheck: {
				kind: "cli-command",
				args: ["--version"],
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "docs.read|search|calendar.list",
					level: "L0"
				},
				{
					actionPattern: "docs.create|task.create",
					level: "L1"
				},
				{
					actionPattern: "calendar.update|docs.delete|base.batch",
					level: "L2"
				},
				{
					actionPattern: "im.send|mail.send|drive.share",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "整理今日会议纪要",
					en: "Summarize today meeting notes"
				},
				prompt: {
					zh: "查找今天飞书里的会议纪要并整理待办。",
					en: "Find today Feishu meeting notes and extract action items."
				}
			}],
			troubleshooting: []
		},
		{
			id: "tencent-docs",
			name: {
				zh: "腾讯文档",
				en: "Tencent Docs"
			},
			summary: {
				zh: "通过官方远程 MCP 检索、阅读、编辑腾讯文档与智能表格，零本地程序安装。",
				en: "Search, read, and edit Tencent Docs via official remote MCP with zero local install."
			},
			category: "meeting-docs",
			icon: "tencent-docs",
			color: "#0052d9",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				docs: "https://docs.qq.com/open/document/mcp/",
				openPlatform: "https://docs.qq.com/open/auth/mcp.html"
			},
			drivers: [{
				kind: "mcp-remote",
				id: "tencent-docs-mcp",
				url: "https://mcp.docs.qq.com/mcp",
				remoteTransport: "streamable-http",
				toolLoading: "on-demand",
				headersTemplate: { Authorization: "Bearer ${credential:connector/tencent-docs/default/token}" },
				allowedTools: [
					"smartcanvas.read",
					"smartcanvas.edit",
					"smartcanvas.find",
					"manage.create_file",
					"manage.export_file",
					"manage.search_file",
					"manage.folder_list",
					"manage.set_privilege"
				]
			}],
			auth: {
				mode: "personal-token",
				quickAuthUrl: "https://docs.qq.com/open/auth/mcp.html",
				guideSteps: {
					zh: ["打开腾讯文档官方 MCP 授权页登录。", "复制个人访问 Token 粘贴保存并验证连接。"],
					en: ["Open the Tencent Docs MCP auth page and sign in.", "Paste your personal token below and verify."]
				},
				fields: [{
					key: "token",
					label: {
						zh: "MCP 访问令牌",
						en: "MCP Access Token"
					},
					fieldType: "password",
					required: true,
					secret: true
				}]
			},
			healthCheck: {
				kind: "mcp-probe",
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "read|find|search|folder_list",
					level: "L0"
				},
				{
					actionPattern: "create_file|edit",
					level: "L1"
				},
				{
					actionPattern: "set_privilege",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "保存工作周报",
					en: "Save weekly report"
				},
				prompt: {
					zh: "在腾讯文档中创建本周工作周报。",
					en: "Create a weekly status report in Tencent Docs."
				}
			}],
			troubleshooting: []
		},
		{
			id: "yuque",
			name: {
				zh: "语雀",
				en: "Yuque"
			},
			summary: {
				zh: "通过官方本地 MCP Server 检索与读写语雀知识库和文档。",
				en: "Search, read, and write Yuque books and docs via the official stdio MCP server."
			},
			category: "knowledge-notes",
			icon: "yuque",
			color: "#22ab28",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/yuque/yuque-mcp-server",
				docs: "https://github.com/yuque/yuque-mcp-server#readme",
				openPlatform: "https://www.yuque.com/settings/tokens"
			},
			drivers: [{
				kind: "mcp-stdio",
				id: "yuque-mcp-stdio",
				command: "yuque-mcp",
				args: [],
				installSource: {
					kind: "npm",
					package: "yuque-mcp"
				},
				envTemplate: {
					YUQUE_TOKEN: "${credential:connector/yuque/default/token}",
					YUQUE_BASE_URL: "${credential:connector/yuque/default/host}"
				},
				toolLoading: "on-demand"
			}],
			auth: {
				mode: "personal-token",
				quickAuthUrl: "https://www.yuque.com/settings/tokens",
				guideSteps: {
					zh: ["在语雀开发者设置创建个人令牌。", "保存并测试连接，DSH 将按需启动官方语雀 MCP。"],
					en: ["Create a personal token in Yuque settings.", "Save and verify to connect via official stdio MCP."]
				},
				fields: [{
					key: "token",
					label: {
						zh: "语雀个人令牌",
						en: "Yuque Personal Token"
					},
					fieldType: "password",
					required: true,
					secret: true
				}, {
					key: "host",
					label: {
						zh: "团队空间域名（可选）",
						en: "Team Space Host (optional)"
					},
					fieldType: "url",
					required: false,
					secret: false
				}]
			},
			healthCheck: {
				kind: "mcp-probe",
				timeoutMs: 12e3
			},
			riskRules: [
				{
					actionPattern: "search|get|list",
					level: "L0"
				},
				{
					actionPattern: "create|update",
					level: "L1"
				},
				{
					actionPattern: "delete",
					level: "L2"
				}
			],
			examples: [{
				title: {
					zh: "汇总调研文档",
					en: "Summarize research"
				},
				prompt: {
					zh: "检索我的语雀知识库并整理调研摘要。",
					en: "Search Yuque for research docs and summarize them."
				}
			}],
			troubleshooting: []
		},
		{
			id: "kdocs",
			name: {
				zh: "金山文档",
				en: "Kingsoft Docs (KDocs)"
			},
			summary: {
				zh: "通过金山文档官方 Skill 新建、编辑、搜索与整理云文档。",
				en: "Create, edit, and search cloud docs via official KDocs Skill."
			},
			category: "meeting-docs",
			icon: "kdocs",
			color: "#e53935",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/kdocs-app/kdocs-skill",
				docs: "https://github.com/kdocs-app/kdocs-skill#readme"
			},
			drivers: [{
				kind: "skill",
				id: "kdocs-official-skill",
				skillName: "kdocs-skill",
				source: {
					kind: "github-repo",
					ref: "kdocs-app/kdocs-skill"
				}
			}],
			auth: {
				mode: "personal-token",
				guideSteps: {
					zh: ["启用金山文档官方 Skill 并完成账号授权配置。"],
					en: ["Enable the official KDocs Skill and complete account authorization."]
				}
			},
			healthCheck: {
				kind: "skill-present",
				timeoutMs: 5e3
			},
			riskRules: [
				{
					actionPattern: "search|read",
					level: "L0"
				},
				{
					actionPattern: "create|edit",
					level: "L1"
				},
				{
					actionPattern: "share",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "检索云文档",
					en: "Search cloud docs"
				},
				prompt: {
					zh: "查找我金山文档里最近的月度总结并提取关键指标。",
					en: "Find my recent monthly summary in KDocs."
				}
			}],
			troubleshooting: []
		},
		{
			id: "wecom",
			name: {
				zh: "企业微信",
				en: "WeCom"
			},
			summary: {
				zh: "通过官方 wecom-cli 操作企业微信文档、日程、待办、会议、邮件与微盘。",
				en: "Manage WeCom docs, calendar, tasks, meetings, and drive via wecom-cli."
			},
			category: "office-suite",
			icon: "wecom",
			color: "#2f7bf6",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/WecomTeam/wecom-cli",
				docs: "https://work.weixin.qq.com/nl/index/aicli"
			},
			drivers: [{
				kind: "cli",
				id: "wecom-cli",
				binary: "wecom-cli",
				installSource: {
					kind: "npm",
					package: "@wecom/cli"
				},
				versionArgs: ["--version"]
			}],
			auth: {
				mode: "cli-native",
				cliLoginCommand: [
					"wecom-cli",
					"auth",
					"init"
				],
				requiresEnterpriseAdmin: true,
				guideSteps: {
					zh: ["安装 @wecom/cli 并完成企业微信账号登录。"],
					en: ["Install @wecom/cli and complete WeCom sign-in."]
				}
			},
			healthCheck: {
				kind: "cli-command",
				args: ["--version"],
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "read|list|search",
					level: "L0"
				},
				{
					actionPattern: "create",
					level: "L1"
				},
				{
					actionPattern: "delete|cancel|update",
					level: "L2"
				},
				{
					actionPattern: "send|share",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "创建企业微信待办",
					en: "Create WeCom task"
				},
				prompt: {
					zh: "在企业微信中创建明天的版本评审待办。",
					en: "Create a WeCom task for tomorrow release review."
				}
			}],
			troubleshooting: []
		},
		{
			id: "dingtalk",
			name: {
				zh: "钉钉",
				en: "DingTalk Workspace"
			},
			summary: {
				zh: "通过官方钉钉 dws CLI 操作通讯录、聊天、日程、待办、文档与表格。",
				en: "Operate DingTalk contacts, chat, calendar, tasks, and docs via official dws CLI."
			},
			category: "office-suite",
			icon: "dingtalk",
			color: "#3296fa",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli",
				docs: "https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli#getting-started"
			},
			drivers: [{
				kind: "cli",
				id: "dingtalk-dws-cli",
				binary: "dws",
				installSource: {
					kind: "github-release",
					repo: "DingTalk-Real-AI/dingtalk-workspace-cli"
				},
				versionArgs: ["--version"]
			}],
			auth: {
				mode: "cli-native",
				cliLoginCommand: [
					"dws",
					"auth",
					"login",
					"--device",
					"--no-browser"
				],
				requiresEnterpriseAdmin: true,
				guideSteps: {
					zh: ["安装钉钉 dws CLI，联系企业管理员批准权限后完成登录授权。"],
					en: ["Install DingTalk dws CLI and request admin approval before signing in."]
				}
			},
			healthCheck: {
				kind: "cli-command",
				args: ["--version"],
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "read|search|list",
					level: "L0"
				},
				{
					actionPattern: "create",
					level: "L1"
				},
				{
					actionPattern: "update|delete",
					level: "L2"
				},
				{
					actionPattern: "send",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "检索钉钉资料",
					en: "Search DingTalk"
				},
				prompt: {
					zh: "查询钉钉中与项目有关的最新文档。",
					en: "Search DingTalk for recent project documents."
				}
			}],
			troubleshooting: []
		},
		{
			id: "tencent-meeting",
			name: {
				zh: "腾讯会议",
				en: "Tencent Meeting"
			},
			summary: {
				zh: "基于开放平台 OAuth2 授权管理腾讯会议、录制与智能纪要。",
				en: "Manage Tencent Meeting schedules, recordings, and AI summaries via OAuth2 CLI."
			},
			category: "meeting-docs",
			icon: "tencent-meeting",
			color: "#006eff",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/TencentCloud/tencentmeeting-cli",
				docs: "https://meeting.tencent.com/meeting-cli/index.html"
			},
			drivers: [{
				kind: "cli",
				id: "tencentmeeting-tmeet",
				binary: "tmeet",
				installSource: {
					kind: "npm",
					package: "@tencentcloud/tmeet"
				},
				versionArgs: ["--version"]
			}],
			auth: {
				mode: "cli-native",
				cliLoginCommand: [
					"tmeet",
					"auth",
					"login",
					"--no-browser"
				],
				guideSteps: {
					zh: ["安装 @tencentcloud/tmeet 并通过 OAuth2 设备码扫码授权。"],
					en: ["Install @tencentcloud/tmeet and authorize via OAuth2 device code."]
				}
			},
			healthCheck: {
				kind: "cli-command",
				args: ["--version"],
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "list|summary|transcript",
					level: "L0"
				},
				{
					actionPattern: "create|update|cancel",
					level: "L2"
				},
				{
					actionPattern: "share",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "汇总本周会议纪要",
					en: "Summarize weekly meetings"
				},
				prompt: {
					zh: "汇总本周腾讯会议的相关记录与待办。",
					en: "Summarize this week Tencent Meeting transcripts and action items."
				}
			}],
			troubleshooting: []
		},
		{
			id: "wps365",
			name: {
				zh: "WPS 365",
				en: "WPS 365"
			},
			summary: {
				zh: "WPS 365 官方 CLI，覆盖云文档、智能表格、多维表、日历与会议。",
				en: "Official WPS 365 CLI covering cloud docs, sheets, calendar, and meetings."
			},
			category: "office-suite",
			icon: "wps365",
			color: "#e5484d",
			maintainer: "official",
			platforms: [
				"win32",
				"darwin",
				"linux"
			],
			minDesktopVersion: "5.4.0",
			officialUrls: {
				repo: "https://github.com/wps365-open/cli",
				docs: "https://open.wps.cn/documents/app-integration-dev/mcp-server/introduction"
			},
			drivers: [{
				kind: "cli",
				id: "wps365-cli",
				binary: "wps365-cli",
				installSource: {
					kind: "github-release",
					repo: "wps365-open/cli"
				},
				versionArgs: ["--version"]
			}],
			auth: {
				mode: "cli-native",
				cliLoginCommand: [
					"wps365-cli",
					"auth",
					"login",
					"--device"
				],
				guideSteps: {
					zh: ["安装 wps365-cli 并完成官方账号授权。"],
					en: ["Install wps365-cli and complete official login."]
				}
			},
			healthCheck: {
				kind: "cli-command",
				args: ["--version"],
				timeoutMs: 1e4
			},
			riskRules: [
				{
					actionPattern: "list|search|read|get",
					level: "L0"
				},
				{
					actionPattern: "create|draft|append",
					level: "L1"
				},
				{
					actionPattern: "delete|update|end",
					level: "L2"
				},
				{
					actionPattern: "send|share",
					level: "L3"
				}
			],
			examples: [{
				title: {
					zh: "整理 WPS 云文档",
					en: "Summarize WPS docs"
				},
				prompt: {
					zh: "查看最近更新的 WPS 云文档并生成汇报提纲。",
					en: "Summarize my recently updated WPS 365 docs."
				}
			}],
			troubleshooting: []
		}
	]
};
function loadBuiltinCatalog() {
	const here = dirname(fileURLToPath(import.meta.url));
	const candidates = [resolve(here, "../../../../apps/dsh-desktop/src/connectors/builtin-catalog.v1.json"), resolve(here, "../../../apps/dsh-desktop/src/connectors/builtin-catalog.v1.json")];
	for (const candidate of candidates) {
		if (!existsSync(candidate)) continue;
		try {
			const parsed = JSON.parse(readFileSync(candidate, "utf8"));
			if (parsed.schemaVersion === 1 && Array.isArray(parsed.connectors) && parsed.connectors.length > 0) return parsed;
		} catch {}
	}
	return EMBEDDED_FALLBACK_CATALOG;
}
//#endregion
//#region src/connectors/secret-vault.ts
async function atomicWriteSecure(filePath, content) {
	await mkdir(dirname(filePath), { recursive: true });
	const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	const backup = `${filePath}.bak-${process.pid}-${Date.now()}`;
	await writeFile(temp, content, {
		encoding: "utf8",
		mode: 384,
		flag: "wx"
	});
	let moved = false;
	try {
		try {
			await rename(filePath, backup);
			moved = true;
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
		}
		await rename(temp, filePath);
		if (moved) await rm(backup, { force: true });
	} catch (error) {
		await rm(temp, { force: true });
		if (moved) {
			await rm(filePath, { force: true });
			await rename(backup, filePath);
		}
		throw error;
	}
}
function makeRecordKey(connectorId, profileId, fieldKey) {
	return `${connectorId}/${profileId || "default"}/${fieldKey}`;
}
var ConnectorSecretVault = class {
	customCipher;
	vaultPath;
	keyPath;
	key;
	entries = {};
	loaded = false;
	constructor(homeDir, customCipher) {
		this.customCipher = customCipher;
		this.vaultPath = join(homeDir, "connectors", "secrets.enc.json");
		this.keyPath = join(homeDir, "connectors", ".vault.key");
	}
	async ensureKey() {
		if (this.key) return this.key;
		const raw = await readFile(this.keyPath, "utf8").catch(() => void 0);
		if (raw) {
			const parsed = Buffer.from(raw.trim(), "hex");
			if (parsed.length === 32) {
				this.key = parsed;
				return parsed;
			}
		}
		const generated = randomBytes(32);
		await atomicWriteSecure(this.keyPath, `${generated.toString("hex")}\n`);
		this.key = generated;
		return generated;
	}
	async encryptValue(plaintext) {
		if (this.customCipher) return this.customCipher.encrypt(plaintext);
		const key = await this.ensureKey();
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
		return {
			iv: iv.toString("base64"),
			tag: cipher.getAuthTag().toString("base64"),
			data: encrypted.toString("base64")
		};
	}
	async decryptValue(blob) {
		if (this.customCipher) return this.customCipher.decrypt(blob);
		const key = await this.ensureKey();
		try {
			const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.iv, "base64"));
			decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
			return Buffer.concat([decipher.update(Buffer.from(blob.data, "base64")), decipher.final()]).toString("utf8");
		} catch {
			return;
		}
	}
	async ensureLoaded() {
		if (this.loaded) return;
		const raw = await readFile(this.vaultPath, "utf8").catch(() => void 0);
		if (raw) try {
			const parsed = JSON.parse(raw);
			if (parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") this.entries = { ...parsed.entries };
		} catch {
			this.entries = {};
		}
		this.loaded = true;
	}
	async save() {
		await atomicWriteSecure(this.vaultPath, `${JSON.stringify({
			version: 1,
			entries: this.entries
		}, null, 2)}\n`);
	}
	async setSecret(connectorId, profileId, fieldKey, value) {
		await this.ensureLoaded();
		const key = makeRecordKey(connectorId, profileId, fieldKey);
		const trimmed = value.trim();
		if (!trimmed) return;
		this.entries[key] = await this.encryptValue(trimmed);
		await this.save();
	}
	async hasSecret(connectorId, profileId, fieldKey) {
		await this.ensureLoaded();
		return Boolean(this.entries[makeRecordKey(connectorId, profileId, fieldKey)]);
	}
	async getSecret(connectorId, profileId, fieldKey) {
		await this.ensureLoaded();
		const blob = this.entries[makeRecordKey(connectorId, profileId, fieldKey)];
		if (!blob) return void 0;
		return this.decryptValue(blob);
	}
	async listPresentKeys(connectorId, profileId) {
		await this.ensureLoaded();
		const prefix = `${connectorId}/${profileId || "default"}/`;
		const result = {};
		for (const fullKey of Object.keys(this.entries)) if (fullKey.startsWith(prefix)) result[fullKey.slice(prefix.length)] = true;
		return result;
	}
	async deleteConnectorSecrets(connectorId) {
		await this.ensureLoaded();
		const prefix = `${connectorId}/`;
		let changed = false;
		for (const fullKey of Object.keys(this.entries)) if (fullKey.startsWith(prefix)) {
			delete this.entries[fullKey];
			changed = true;
		}
		if (changed) await this.save();
	}
	async resolveTemplates(template, connectorId, profileId, nonSecretFields) {
		await this.ensureLoaded();
		const resolved = {};
		const placeholder = /\$\{credential:connector\/([^/]+)\/([^/]+)\/([^}]+)\}/gu;
		for (const [headerOrEnv, rawPattern] of Object.entries(template)) {
			let missing = false;
			const parts = [];
			let lastIndex = 0;
			placeholder.lastIndex = 0;
			for (const match of rawPattern.matchAll(placeholder)) {
				const index = match.index ?? 0;
				parts.push(rawPattern.slice(lastIndex, index));
				const [, targetConn, targetProfile, fieldKey] = match;
				const secretVal = await this.getSecret(targetConn || connectorId, targetProfile || profileId, fieldKey);
				const fallbackNonSecret = nonSecretFields?.[fieldKey];
				const value = secretVal ?? fallbackNonSecret;
				if (!value) missing = true;
				parts.push(value ?? "");
				lastIndex = index + match[0].length;
			}
			parts.push(rawPattern.slice(lastIndex));
			const finalValue = parts.join("");
			if (!missing && finalValue.trim().length > 0) resolved[headerOrEnv] = finalValue;
		}
		return resolved;
	}
};
//#endregion
//#region src/connectors/types.ts
const CONNECTOR_API_PREFIX = "/api/dsh-connectors";
const WORK_OFFICE_PRESET_ID = "work-office";
//#endregion
//#region src/connectors/connector-registry-service.ts
function resolveConnectorsHome(explicitHome) {
	if (explicitHome && explicitHome.trim().length > 0) return explicitHome;
	const envHome = process.env.DSH_HOME;
	if (envHome && envHome.trim().length > 0) return envHome.trim();
	return join(homedir(), ".dsh");
}
function defaultUserConfig(entry) {
	return {
		enabled: false,
		selectedDriverId: entry.drivers[0]?.id,
		activeProfileId: "default",
		profiles: { default: { id: "default" } },
		consentAccepted: false
	};
}
async function atomicWriteUtf8(filePath, content) {
	await mkdir(dirname(filePath), { recursive: true });
	const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	const backup = `${filePath}.bak-${process.pid}-${Date.now()}`;
	await writeFile(temp, content, {
		encoding: "utf8",
		mode: 384,
		flag: "wx"
	});
	let moved = false;
	try {
		try {
			await rename(filePath, backup);
			moved = true;
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
		}
		await rename(temp, filePath);
		if (moved) await rm(backup, { force: true });
	} catch (error) {
		await rm(temp, { force: true });
		if (moved) {
			await rm(filePath, { force: true });
			await rename(backup, filePath);
		}
		throw error;
	}
}
function isExecutableFile(target, platform) {
	if (!isAbsolute(target) || !existsSync(target)) return false;
	if (platform === "win32") return /\.(?:exe|cmd|bat)$/iu.test(target);
	try {
		accessSync(target, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
function binaryCandidates(binary, platform) {
	if (platform === "win32") return binary.endsWith(".exe") ? [binary] : [
		`${binary}.exe`,
		`${binary}.cmd`,
		binary
	];
	return [binary];
}
const DIRECT_NATIVE_PATHS = {
	"lark-cli": (pkgRoot) => [join(pkgRoot, "node_modules", "@larksuite", "cli", "bin", "lark-cli.exe")],
	tmeet: (pkgRoot, arch) => [join(pkgRoot, "node_modules", "@tencentcloud", "tmeet", "dist", arch === "arm64" ? "tmeet-Windows-ARM64.exe" : "tmeet-Windows-x86_64.exe"), join(pkgRoot, "node_modules", "@tencentcloud", "tmeet", "dist", "tmeet-Windows-x86_64.exe")],
	"wecom-cli": (pkgRoot, arch) => [
		join(pkgRoot, "node_modules", `@wecom/cli-win32-${arch === "arm64" ? "arm64" : "x64"}`, "wecom-cli.exe"),
		join(pkgRoot, "node_modules", `@wecom/cli-win32-${arch === "arm64" ? "arm64" : "x64"}`, "bin", "wecom-cli.exe"),
		join(pkgRoot, "node_modules", "@wecom", "cli", "bin", "wecom-cli.exe")
	]
};
function findManagedBinary(homeDir, connectorId, binary, platform) {
	const pkgRoot = join(homeDir, "connectors", "packages", connectorId);
	if (platform === "win32") {
		const directFn = DIRECT_NATIVE_PATHS[binary];
		if (directFn) {
			for (const candidate of directFn(pkgRoot, process.arch)) if (isExecutableFile(candidate, platform)) return candidate;
		}
	}
	const candidates = binaryCandidates(binary, platform);
	const dirs = [join(pkgRoot, "bin"), join(pkgRoot, "node_modules", ".bin")];
	for (const dir of dirs) for (const file of candidates) {
		const full = join(dir, file);
		if (isExecutableFile(full, platform)) return full;
	}
}
async function unwrapWindowsCmdToNode(cmdPath) {
	if (!/\.(?:cmd|bat)$/iu.test(cmdPath) || !existsSync(cmdPath)) return void 0;
	try {
		const content = await readFile(cmdPath, "utf8");
		const binDir = dirname(cmdPath);
		const match = /"(?:%dp0%|%~dp0)[\\/]([^"]+\.(?:cjs|mjs|js))"/iu.exec(content);
		if (!match) return void 0;
		const candidate = join(binDir, match[1].replace(/\\/gu, "/"));
		return existsSync(candidate) ? candidate : void 0;
	} catch {
		return;
	}
}
async function resolveDirectCommand(command, args, env, platform = process.platform) {
	if (platform === "win32" && /\.(?:cmd|bat)$/iu.test(command)) {
		const unwrapped = await unwrapWindowsCmdToNode(command);
		if (unwrapped) return {
			command: process.execPath,
			args: [unwrapped, ...args],
			env: {
				...env,
				...process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}
			},
			shell: false
		};
		return {
			command,
			args,
			env,
			shell: true
		};
	}
	return {
		command,
		args,
		env,
		shell: false
	};
}
function findBinaryOnPath(binary, platform) {
	const candidates = binaryCandidates(binary, platform);
	const dirs = (process.env.PATH ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
	for (const dir of dirs) for (const file of candidates) {
		const full = join(dir, file);
		if (isExecutableFile(full, platform)) return full;
	}
}
async function ensureManagedNodeShim(homeDir, platform = process.platform, execPath = process.execPath, isElectronRuntime = Boolean(process.versions.electron)) {
	const binDir = join(homeDir, "connectors", "bin");
	await mkdir(binDir, { recursive: true });
	if (platform === "win32") {
		const shimPath = join(binDir, "node.cmd");
		let commandLine = `"${execPath}" %*`;
		if (/[\u0080-\uFFFF%]/u.test(execPath)) {
			await writeFile(join(binDir, "dsh-node-unicode.ps1"), `\uFEFF${[
				isElectronRuntime ? "$env:ELECTRON_RUN_AS_NODE = '1'" : "",
				`& '${execPath.replace(/'/gu, "''")}' @args`,
				"exit $LASTEXITCODE"
			].filter(Boolean).join("\r\n")}\r\n`, "utf8");
			commandLine = "\"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -ExecutionPolicy Bypass -File \"%~dp0dsh-node-unicode.ps1\" %*";
		}
		await writeFile(shimPath, `${[
			"@echo off",
			"setlocal",
			isElectronRuntime ? "set ELECTRON_RUN_AS_NODE=1" : "",
			commandLine
		].filter(Boolean).join("\r\n")}\r\n`, "utf8");
		return binDir;
	}
	const shimPath = join(binDir, "node");
	const quoted = `'${execPath.replace(/'/gu, "'\\''")}'`;
	await writeFile(shimPath, `${[
		"#!/bin/sh",
		isElectronRuntime ? "export ELECTRON_RUN_AS_NODE=1" : "",
		`exec ${quoted} "$@"`
	].filter(Boolean).join("\n")}\n`, "utf8");
	await chmod(shimPath, 493);
	return binDir;
}
function withManagedBinPath(baseEnv, binDir, platform = process.platform) {
	const sep = platform === "win32" ? ";" : ":";
	const nextEnv = { ...baseEnv };
	const pathKey = platform === "win32" ? Object.keys(nextEnv).find((key) => key.toLowerCase() === "path") ?? "PATH" : "PATH";
	nextEnv[pathKey] = [binDir, ...(nextEnv[pathKey] ?? nextEnv.PATH ?? "").split(sep).filter(Boolean).filter((part) => part.toLowerCase() !== binDir.toLowerCase())].join(sep);
	if (pathKey !== "PATH") nextEnv.PATH = nextEnv[pathKey];
	return nextEnv;
}
function resolveBundledPnpmCli(platform = process.platform) {
	const pnpmRelCandidates = [
		"pnpm/bin/pnpm.mjs",
		"pnpm/bin/pnpm.cjs",
		"pnpm/dist/pnpm.mjs",
		"pnpm/dist/pnpm.cjs"
	];
	const req = createRequire(import.meta.url);
	for (const spec of pnpmRelCandidates) try {
		const resolved = req.resolve(spec);
		if (resolved && existsSync(resolved)) return resolved;
	} catch {}
	const probeRoots = [];
	const resourcesPath = process.resourcesPath;
	if (typeof resourcesPath === "string" && resourcesPath.length > 0) probeRoots.push(join(resourcesPath, "app.asar.unpacked"), resourcesPath);
	let dir = dirname(fileURLToPath(import.meta.url));
	for (let i = 0; i < 7; i += 1) {
		probeRoots.push(dir, join(dir, "apps", "dsh-desktop"));
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	for (const root of probeRoots) for (const rel of pnpmRelCandidates) {
		const candidate = join(root, "node_modules", rel);
		if (existsSync(candidate)) return candidate;
	}
	return findBinaryOnPath("pnpm", platform);
}
function classifyInstallError(rawError) {
	const text = rawError.trim();
	if (/\b(?:ENOENT|EINVAL|not recognized as an internal or external command)\b|exited with code 1\b|npm\.cmd/iu.test(text) && !/https?:\/\/|\b(?:ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|404|E404)\b/iu.test(text)) return {
		zh: "本机包管理器或 Node 运行时不可用，未能完成自动安装，请查看下方原始日志或前往官网手动安装。",
		en: "Package manager or Node runtime is unavailable on this machine. Check diagnostic log or install from official docs."
	};
	if (/\b(?:404|E404|ERR_PNPM_FETCH_404|Not Found)\b|HTTP 404/iu.test(text)) return {
		zh: "包仓库暂未找到该官方组件包，请查看下方原始日志或前往官方页面下载安装包。",
		en: "Package was not found in registry. Check diagnostic log or open the official download page."
	};
	if (/\b(?:ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ERR_PNPM_META_FETCH_FAIL)\b|timed\s+out|fetch\s+failed|certificate|ssl/iu.test(text)) return {
		zh: "无法连接包仓库，请检查当前网络或代理设置后重试，也可前往官方页面下载。",
		en: "Could not reach package registry. Check network/proxy settings and retry, or open the official download page."
	};
	return {
		zh: "自动安装官方组件未完成，可展开下方「查看原始日志」查看原因，或前往官方页面手动安装。",
		en: "Automatic installation did not complete. Expand Diagnostic log below or open official install docs."
	};
}
async function runSimpleProcess(command, args, options = {}) {
	return await new Promise((resolvePromise) => {
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolvePromise(result);
		};
		let child;
		try {
			child = spawn(command, args, {
				...options.cwd ? { cwd: options.cwd } : {},
				...options.env ? { env: options.env } : {},
				shell: options.shell ?? false,
				windowsHide: true,
				stdio: [
					"ignore",
					"pipe",
					"pipe"
				]
			});
		} catch (error) {
			finish({
				ok: false,
				error: error instanceof Error ? error.message : String(error)
			});
			return;
		}
		let output = "";
		const append = (chunk) => {
			if (output.length < 16384) output += chunk.toString("utf8");
		};
		child.stdout?.on("data", append);
		child.stderr?.on("data", append);
		const timer = setTimeout(() => {
			child.kill("SIGTERM");
			finish({
				ok: false,
				error: `${command} timed out`
			});
		}, options.timeoutMs ?? 12e4);
		child.once("error", (error) => {
			finish({
				ok: false,
				error: error.message
			});
		});
		child.once("close", (code) => {
			finish(code === 0 ? { ok: true } : {
				ok: false,
				error: output.trim() || `${command} exited with code ${code}`
			});
		});
	});
}
async function findExtractedFile(rootDir, candidates, depth = 0) {
	if (depth > 4 || !existsSync(rootDir)) return void 0;
	const entries = await readdir(rootDir, { withFileTypes: true });
	const lowerCandidates = new Set(candidates.map((c) => c.toLowerCase()));
	for (const entry of entries) if (entry.isFile() && lowerCandidates.has(entry.name.toLowerCase())) return join(rootDir, entry.name);
	for (const entry of entries) if (entry.isDirectory()) {
		const nested = await findExtractedFile(join(rootDir, entry.name), candidates, depth + 1);
		if (nested) return nested;
	}
}
async function runGithubReleaseInstallAttempt(spec, platform, childEnv) {
	const platformKey = `${platform}-${process.arch}`;
	const assetName = spec.assetTemplates?.[platformKey];
	if (!assetName) return {
		ok: false,
		error: `no release asset template for ${platformKey}`
	};
	const downloadUrl = `https://github.com/${spec.target}/releases/latest/download/${assetName}`;
	const archivePath = join(spec.managedDir, assetName);
	const binDir = join(spec.managedDir, "bin");
	await mkdir(binDir, { recursive: true });
	try {
		const response = await fetch(downloadUrl, {
			headers: { "user-agent": "deepseek-harness-desktop" },
			redirect: "follow",
			signal: AbortSignal.timeout(12e4)
		});
		if (!response.ok) return {
			ok: false,
			error: `HTTP ${response.status} downloading ${downloadUrl}`
		};
		await writeFile(archivePath, Buffer.from(await response.arrayBuffer()));
	} catch (error) {
		return {
			ok: false,
			error: `fetch failed for ${downloadUrl}: ${error instanceof Error ? error.message : String(error)}`
		};
	}
	let extracted;
	if (/\.zip$/iu.test(assetName)) if (platform === "win32") {
		extracted = await runSimpleProcess("tar.exe", [
			"-xf",
			archivePath,
			"-C",
			binDir
		], { env: childEnv });
		if (!extracted.ok) extracted = await runSimpleProcess("powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`Expand-Archive -LiteralPath '${archivePath.replace(/'/gu, "''")}' -DestinationPath '${binDir.replace(/'/gu, "''")}' -Force`
		], { env: childEnv });
	} else extracted = await runSimpleProcess("unzip", [
		"-o",
		archivePath,
		"-d",
		binDir
	], { env: childEnv });
	else extracted = await runSimpleProcess(platform === "win32" ? "tar.exe" : "tar", [
		"-xzf",
		archivePath,
		"-C",
		binDir
	], { env: childEnv });
	await rm(archivePath, { force: true }).catch(() => {});
	if (!extracted.ok) return {
		ok: false,
		error: `extract failed for ${assetName}: ${extracted.error}`
	};
	const binary = spec.binary ?? spec.connectorId;
	const candidates = binaryCandidates(binary, platform);
	let resolvedPath = candidates.map((name) => join(binDir, name)).find((path) => existsSync(path));
	if (!resolvedPath) {
		const nested = await findExtractedFile(binDir, candidates);
		if (nested) {
			const promoted = join(binDir, platform === "win32" ? binary.endsWith(".exe") ? binary : `${binary}.exe` : binary);
			await copyFile(nested, promoted);
			resolvedPath = promoted;
		}
	}
	if (!resolvedPath) return {
		ok: false,
		error: `extracted ${assetName} but executable ${binary} was not found`
	};
	if (platform !== "win32") await chmod(resolvedPath, 493).catch(() => {});
	return {
		ok: true,
		binaryPath: resolvedPath,
		sourceUsed: "github-release"
	};
}
async function runPackageNodePostinstall(managedDir, pkg, childEnv) {
	const pkgDir = join(managedDir, "node_modules", pkg.startsWith("@") ? pkg.replace(/^(?:@[^/]+\/[^@]+)(?:@.*)?$/u, (m) => m.split(/(?<=[^/])@/u)[0]) : pkg.split("@")[0]);
	const manifestPath = join(pkgDir, "package.json");
	if (!existsSync(manifestPath)) return { ok: true };
	try {
		const postinstall = JSON.parse(await readFile(manifestPath, "utf8")).scripts?.postinstall?.trim();
		if (!postinstall) return { ok: true };
		const match = /^node\s+([^\s;|&<>]+)(?:\s+(.*))?$/u.exec(postinstall);
		if (!match) return { ok: true };
		const scriptPath = join(pkgDir, match[1]);
		if (!existsSync(scriptPath)) return { ok: true };
		const extraArgs = match[2] ? match[2].trim().split(/\s+/u).filter(Boolean) : [];
		return await runSimpleProcess(process.execPath, [scriptPath, ...extraArgs], {
			cwd: pkgDir,
			env: childEnv,
			shell: false,
			timeoutMs: 12e4
		});
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error)
		};
	}
}
async function runPnpmInstallAttempt(pnpmCli, pkg, managedDir, platform, childEnv, registryUrl) {
	const isScript = /\.(?:mjs|cjs|js)$/iu.test(pnpmCli);
	const pnpmArgs = [
		"add",
		"--dir",
		managedDir,
		"--ignore-workspace",
		`--allow-build=${pkg}`,
		"--config.strict-dep-builds=false",
		"--config.node-linker=hoisted",
		"--config.ignore-scripts=true",
		"--config.package-import-method=copy",
		`--registry=${registryUrl}`,
		pkg
	];
	const installRes = await runSimpleProcess(isScript ? process.execPath : pnpmCli, isScript ? [pnpmCli, ...pnpmArgs] : pnpmArgs, {
		cwd: managedDir,
		env: childEnv,
		shell: !isScript && platform === "win32" && /\.(?:cmd|bat)$/iu.test(pnpmCli),
		timeoutMs: 12e4
	});
	if (!installRes.ok) return installRes;
	return await runPackageNodePostinstall(managedDir, pkg, childEnv);
}
async function runNpmInstallAttempt(pkg, managedDir, platform, childEnv, registryUrl) {
	const npmCmd = platform === "win32" ? "npm.cmd" : "npm";
	const args = [
		"install",
		"--prefix",
		managedDir,
		"--no-audit",
		"--no-fund",
		"--silent",
		pkg
	];
	if (registryUrl) args.push(`--registry=${registryUrl}`);
	return await runSimpleProcess(npmCmd, args, {
		cwd: managedDir,
		env: childEnv,
		shell: platform === "win32",
		timeoutMs: 12e4
	});
}
async function defaultInstallRunner(spec, platform, homeDir) {
	await mkdir(spec.managedDir, { recursive: true });
	const binDir = await ensureManagedNodeShim(homeDir, platform);
	const childEnv = {
		...withManagedBinPath(process.env, binDir, platform),
		...process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}
	};
	if (spec.kind === "github-release") return await runGithubReleaseInstallAttempt(spec, platform, childEnv);
	if (spec.kind !== "npm") return {
		ok: false,
		error: `unsupported automatic installer kind: ${spec.kind}`
	};
	const manifestPath = join(spec.managedDir, "package.json");
	if (!existsSync(manifestPath)) await writeFile(manifestPath, `${JSON.stringify({
		name: `dsh-connector-${spec.connectorId}`,
		private: true
	}, null, 2)}\n`, "utf8");
	const pnpmCli = resolveBundledPnpmCli(platform);
	const registries = [{
		url: "https://registry.npmmirror.com",
		label: "npmmirror"
	}, {
		url: "https://registry.npmjs.org",
		label: "npmjs"
	}];
	const errors = [];
	for (const reg of registries) {
		const attempt = pnpmCli ? await runPnpmInstallAttempt(pnpmCli, spec.target, spec.managedDir, platform, childEnv, reg.url) : await runNpmInstallAttempt(spec.target, spec.managedDir, platform, childEnv, reg.url);
		if (attempt.ok) return {
			ok: true,
			sourceUsed: `${pnpmCli ? "pnpm" : "npm"}:${reg.label}`
		};
		if (attempt.error) errors.push(`[${reg.label}] ${attempt.error}`);
	}
	return {
		ok: false,
		error: errors.join("\n\n")
	};
}
function defaultLoginLauncher(command, args, env) {
	if (process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(command)) return spawn(command, args, {
		env,
		shell: true,
		windowsHide: true,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	});
	return spawn(command, args, {
		env,
		shell: false,
		windowsHide: true,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	});
}
async function defaultProbeCli(command, args, timeoutMs, env) {
	const resolved = await resolveDirectCommand(command, args, env ?? process.env);
	return await new Promise((resolvePromise) => {
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolvePromise(result);
		};
		let child;
		try {
			child = spawn(resolved.command, resolved.args, {
				env: resolved.env,
				shell: resolved.shell,
				windowsHide: true,
				stdio: [
					"ignore",
					"pipe",
					"pipe"
				]
			});
		} catch (error) {
			finish({
				ok: false,
				stdout: "",
				stderr: error instanceof Error ? error.message : String(error)
			});
			return;
		}
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk) => {
			if (stdout.length < 8192) stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk) => {
			if (stderr.length < 8192) stderr += chunk.toString("utf8");
		});
		const timer = setTimeout(() => {
			child.kill("SIGTERM");
			finish({
				ok: false,
				stdout,
				stderr: `${stderr}\ncommand timed out`.trim()
			});
		}, timeoutMs);
		child.once("error", (error) => {
			finish({
				ok: false,
				stdout,
				stderr: error.message
			});
		});
		child.once("close", (code) => {
			finish({
				ok: code === 0,
				stdout,
				stderr
			});
		});
	});
}
function safePatternMatch(pattern, input) {
	try {
		return new RegExp(pattern, "iu").test(input);
	} catch {
		return input.toLowerCase().includes(pattern.toLowerCase());
	}
}
function classifyConnectorFailure(entry, rawError) {
	for (const rule of entry.troubleshooting) if (safePatternMatch(rule.matchPattern, rawError)) {
		const lowerCode = rule.code.toLowerCase();
		return {
			status: lowerCode.includes("admin") ? "awaiting_admin_approval" : lowerCode.includes("auth") || lowerCode.includes("token") ? "auth_expired" : "error",
			friendlyCause: rule.cause,
			friendlyFix: rule.fix
		};
	}
	if (/admin|approval|corp\s*deny/iu.test(rawError)) return {
		status: "awaiting_admin_approval",
		friendlyCause: {
			zh: "需要企业管理员审批开通该应用权限。",
			en: "Organization administrator approval is required."
		},
		friendlyFix: {
			zh: "请联系管理员在开放平台工作台批准授权后再次验证。",
			en: "Ask your organization admin to approve the app and verify again."
		}
	};
	if (/401|unauthorized|expired|not\s+logged\s+in|login\s+required/iu.test(rawError)) return {
		status: "auth_expired",
		friendlyCause: {
			zh: "尚未登录或授权令牌已失效。",
			en: "Not signed in or authorization token expired."
		},
		friendlyFix: {
			zh: "按向导重新完成登录授权后再次点击验证连接。",
			en: "Complete sign-in in the guide and click Verify connection again."
		}
	};
	return {
		status: "error",
		friendlyCause: {
			zh: "连接验证未通过，可能是网络不可达或参数有误。",
			en: "Connection check failed due to unreachable endpoint or invalid parameters."
		},
		friendlyFix: {
			zh: "请核对网络环境、配置参数，或展开「高级设置与调试」查看原始日志。",
			en: "Check network connectivity and parameters, or expand Advanced settings to inspect raw logs."
		}
	};
}
var ConnectorRegistryService = class {
	ctx;
	homeDir;
	configPath;
	platform;
	probeCli;
	installRunner;
	loginLauncher;
	secretVault;
	catalog;
	persisted = {
		version: 1,
		connectors: {}
	};
	statuses = /* @__PURE__ */ new Map();
	diagnostics = /* @__PURE__ */ new Map();
	mcpDisposers = /* @__PURE__ */ new Map();
	loginSessions = /* @__PURE__ */ new Map();
	loginChildren = /* @__PURE__ */ new Map();
	skillControl;
	loaded = false;
	constructor(ctx, deps = {}) {
		this.ctx = ctx;
		this.homeDir = resolveConnectorsHome(deps.dshHome);
		this.configPath = join(this.homeDir, "connectors", "config.json");
		this.platform = deps.platform ?? process.platform;
		this.probeCli = deps.probeCli ?? defaultProbeCli;
		this.installRunner = deps.installRunner;
		this.loginLauncher = deps.loginLauncher ?? defaultLoginLauncher;
		this.secretVault = deps.secretVault ?? new ConnectorSecretVault(this.homeDir);
		this.catalog = loadBuiltinCatalog();
	}
	async init() {
		await this.ensureLoaded();
		this.installSkillProvider();
		this.installPromptSection();
		await this.reconcileActiveConnectors();
	}
	dispose() {
		for (const child of this.loginChildren.values()) try {
			child.kill?.("SIGTERM");
		} catch {}
		this.loginChildren.clear();
		for (const dispose of this.mcpDisposers.values()) try {
			dispose();
		} catch {}
		this.mcpDisposers.clear();
	}
	async ensureLoaded() {
		if (this.loaded) return;
		const raw = await readFile(this.configPath, "utf8").catch((error) => {
			if (error?.code === "ENOENT") return void 0;
		});
		if (raw) try {
			const parsed = JSON.parse(raw);
			if (parsed.version === 1 && parsed.connectors && typeof parsed.connectors === "object") this.persisted = {
				version: 1,
				connectors: parsed.connectors
			};
		} catch {
			this.persisted = {
				version: 1,
				connectors: {}
			};
		}
		for (const entry of this.catalog.connectors) {
			const cfg = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
			this.persisted.connectors[entry.id] = cfg;
			this.statuses.set(entry.id, cfg.enabled ? "installed_unauthenticated" : "not_installed");
		}
		this.loaded = true;
	}
	async saveConfig() {
		const sanitized = {
			version: 1,
			connectors: {}
		};
		for (const [id, cfg] of Object.entries(this.persisted.connectors)) {
			const profiles = {};
			for (const [pid, profile] of Object.entries(cfg.profiles ?? {})) profiles[pid] = {
				id: pid,
				...profile.label ? { label: profile.label } : {},
				...profile.accountLabel ? { accountLabel: profile.accountLabel } : {},
				...profile.nonSecretFields ? { nonSecretFields: { ...profile.nonSecretFields } } : {}
			};
			sanitized.connectors[id] = {
				enabled: Boolean(cfg.enabled),
				selectedDriverId: cfg.selectedDriverId,
				customBinaryPath: cfg.customBinaryPath,
				activeProfileId: cfg.activeProfileId || "default",
				profiles,
				consentAccepted: Boolean(cfg.consentAccepted),
				...cfg.pinnedVersion ? { pinnedVersion: cfg.pinnedVersion } : {}
			};
		}
		await atomicWriteUtf8(this.configPath, `${JSON.stringify(sanitized, null, 2)}\n`);
	}
	activeDriverFor(entry, config) {
		return entry.drivers.find((driver) => driver.id === config.selectedDriverId) ?? entry.drivers[0];
	}
	getEntryOrThrow(connectorId) {
		const entry = this.catalog.connectors.find((item) => item.id === connectorId);
		if (!entry) throw new Error(`unknown connector: ${connectorId}`);
		return entry;
	}
	installSkillProvider() {
		const skills = this.ctx.get?.("skills");
		if (!skills?.registerProvider) return;
		const unregister = skills.registerProvider((control) => {
			this.skillControl = control;
			return {
				name: "desktop-connectors",
				discover: async () => ({
					complete: true,
					candidates: this.connectedEntries().map((item) => ({
						name: `connector-${item.entry.id}`,
						description: `${item.entry.name.zh} (${item.entry.name.en}): ${item.entry.summary.zh}`,
						whenToUse: item.entry.examples.map((ex) => ex.prompt.zh).join(" / "),
						invocation: {
							modelInvocable: true,
							userInvocable: true
						},
						source: "bundled",
						provider: "desktop-connectors",
						rank: 550,
						locator: item.entry.id
					}))
				}),
				get: async (locator) => {
					const item = this.connectedEntries().find((candidate) => candidate.entry.id === locator);
					if (!item) return void 0;
					const guide = item.entry.auth.guideSteps.zh.join("\n");
					const examples = item.entry.examples.map((ex) => `- ${ex.title.zh}: ${ex.prompt.zh}`).join("\n");
					return {
						name: `connector-${item.entry.id}`,
						description: item.entry.summary.zh,
						invocation: {
							modelInvocable: true,
							userInvocable: true
						},
						source: "bundled",
						provider: "desktop-connectors",
						content: `# ${item.entry.name.zh} (${item.entry.name.en})\n\nDriver: ${item.activeDriver.kind} (${item.activeDriver.id})\n\n## Usage\n${guide}\n\n## Examples\n${examples}`
					};
				}
			};
		});
		this.ctx.effect(() => unregister, "dsh-connectors: skill provider");
	}
	installPromptSection() {
		const systemPrompt = this.ctx.get?.("systemPrompt");
		if (!systemPrompt?.section) return;
		const unregister = systemPrompt.section({
			name: "desktop:connectors-index",
			order: 65,
			text: () => {
				const connected = this.connectedEntries();
				if (connected.length === 0) return "";
				return `Connected work-mode services (on-demand only; confirm before mutating/external actions):\n${connected.map((item) => `- ${item.entry.id} (${item.entry.name.zh} / ${item.entry.name.en}, mode=${item.activeDriver.kind}): load skill "connector-${item.entry.id}" or discover its on-demand MCP tools only when the user asks about this service.`).join("\n")}`;
			}
		});
		this.ctx.effect(() => unregister, "dsh-connectors: compact capability index");
	}
	async reconcileActiveConnectors() {
		for (const entry of this.catalog.connectors) {
			const cfg = this.persisted.connectors[entry.id];
			if (!cfg?.enabled) {
				this.unmountMcp(entry.id);
				continue;
			}
			if (this.statuses.get(entry.id) === "connected") await this.mountMcpIfApplicable(entry, cfg);
		}
		this.skillControl?.invalidate();
	}
	async mountMcpIfApplicable(entry, cfg) {
		const driver = this.activeDriverFor(entry, cfg);
		const mcpManager = this.ctx.get?.("mcpManager");
		if (!mcpManager?.register) return;
		this.unmountMcp(entry.id);
		const serverName = `connector_${entry.id}`;
		const profileId = cfg.activeProfileId || "default";
		const nonSecretFields = cfg.profiles?.[profileId]?.nonSecretFields;
		if (driver.kind === "mcp-remote") {
			const headers = await this.secretVault.resolveTemplates(driver.headersTemplate ?? {}, entry.id, profileId, nonSecretFields);
			const dispose = mcpManager.register(serverName, {
				transport: "streamable-http",
				url: driver.url,
				headers,
				toolLoading: driver.toolLoading ?? "on-demand",
				startupTimeoutMs: entry.healthCheck.timeoutMs ?? 15e3
			});
			this.mcpDisposers.set(entry.id, dispose);
		} else if (driver.kind === "mcp-stdio") {
			const resolvedEnv = await this.secretVault.resolveTemplates(driver.envTemplate ?? {}, entry.id, profileId, nonSecretFields);
			const binDir = await ensureManagedNodeShim(this.homeDir, this.platform).catch(() => join(this.homeDir, "connectors", "bin"));
			const env = {
				...withManagedBinPath(process.env, binDir, this.platform),
				...resolvedEnv
			};
			const managedCommand = findManagedBinary(this.homeDir, entry.id, driver.command, this.platform);
			const dispose = mcpManager.register(serverName, {
				transport: "stdio",
				command: managedCommand ?? driver.command,
				args: driver.args,
				env,
				toolLoading: driver.toolLoading ?? "on-demand",
				startupTimeoutMs: entry.healthCheck.timeoutMs ?? 15e3
			});
			this.mcpDisposers.set(entry.id, dispose);
		}
	}
	unmountMcp(connectorId) {
		const existing = this.mcpDisposers.get(connectorId);
		if (!existing) return;
		this.mcpDisposers.delete(connectorId);
		try {
			existing();
		} catch {}
	}
	connectedEntries() {
		return this.catalog.connectors.map((entry) => {
			const config = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
			return {
				entry,
				config,
				status: this.statuses.get(entry.id) ?? (config.enabled ? "installed_unauthenticated" : "not_installed"),
				activeDriver: this.activeDriverFor(entry, config),
				diagnostic: this.diagnostics.get(entry.id)
			};
		}).filter((item) => item.config.enabled && item.status === "connected");
	}
	async snapshot() {
		await this.ensureLoaded();
		const items = await Promise.all(this.catalog.connectors.map(async (entry) => {
			const config = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
			const status = this.statuses.get(entry.id) ?? "not_installed";
			const hasSecrets = await this.secretVault.listPresentKeys(entry.id, config.activeProfileId || "default");
			return {
				entry,
				config: structuredClone(config),
				status,
				activeDriver: this.activeDriverFor(entry, config),
				diagnostic: this.diagnostics.get(entry.id),
				hasSecrets
			};
		}));
		return {
			catalogVersion: this.catalog.catalogVersion,
			workOfficePresetId: WORK_OFFICE_PRESET_ID,
			connectedCount: items.filter((item) => item.config.enabled && item.status === "connected").length,
			items
		};
	}
	async detectEnvironment(connectorId) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const cfg = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		const driver = this.activeDriverFor(entry, cfg);
		if (driver.kind === "mcp-remote") return {
			installed: true,
			driverId: driver.id,
			driverKind: driver.kind,
			note: "remote-zero-install"
		};
		if (driver.kind === "skill") {
			const skillPath = join(this.homeDir, "skills", driver.skillName, "SKILL.md");
			return {
				installed: existsSync(skillPath) || cfg.enabled,
				driverId: driver.id,
				driverKind: driver.kind,
				note: existsSync(skillPath) ? skillPath : "catalog-managed-skill"
			};
		}
		if (driver.kind === "cli") {
			const custom = cfg.customBinaryPath?.trim();
			const candidate = custom && isExecutableFile(custom, this.platform) ? custom : findManagedBinary(this.homeDir, entry.id, driver.binary, this.platform) ?? findBinaryOnPath(driver.binary, this.platform);
			if (!candidate) {
				if (!cfg.enabled) this.statuses.set(entry.id, "not_installed");
				return {
					installed: false,
					driverId: driver.id,
					driverKind: driver.kind
				};
			}
			const binDir = await ensureManagedNodeShim(this.homeDir, this.platform).catch(() => join(this.homeDir, "connectors", "bin"));
			const probeEnv = withManagedBinPath(process.env, binDir, this.platform);
			const probe = await this.probeCli(candidate, driver.versionArgs ?? ["--version"], entry.healthCheck.timeoutMs ?? 8e3, probeEnv);
			return {
				installed: probe.ok,
				driverId: driver.id,
				driverKind: driver.kind,
				binaryPath: candidate,
				version: probe.ok ? probe.stdout.trim().split(/\r?\n/u)[0] : void 0
			};
		}
		const candidate = findManagedBinary(this.homeDir, entry.id, driver.command, this.platform) ?? findBinaryOnPath(driver.command, this.platform);
		return {
			installed: Boolean(candidate),
			driverId: driver.id,
			driverKind: driver.kind,
			binaryPath: candidate
		};
	}
	async installConnector(connectorId) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const cfg = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		const driver = this.activeDriverFor(entry, cfg);
		if (driver.kind === "mcp-remote") return {
			ok: true,
			skipped: true,
			installed: true,
			sourceUsed: "remote-zero-install"
		};
		if (driver.kind === "skill") {
			const skillMdPath = join(join(this.homeDir, "skills", driver.skillName), "SKILL.md");
			if (!existsSync(skillMdPath)) {
				const examples = entry.examples.map((ex) => `- ${ex.title.zh}: ${ex.prompt.zh}`).join("\n");
				await atomicWriteUtf8(skillMdPath, [
					`# ${entry.name.zh} (${entry.name.en})`,
					"",
					entry.summary.zh,
					"",
					`Official docs: ${entry.officialUrls.docs}`,
					"",
					"## Examples",
					examples,
					""
				].join("\n"));
			}
			cfg.enabled = true;
			this.persisted.connectors[entry.id] = cfg;
			if (this.statuses.get(entry.id) === "not_installed" || this.statuses.get(entry.id) === "disabled") this.statuses.set(entry.id, "installed_unauthenticated");
			await this.saveConfig();
			return {
				ok: true,
				installed: true,
				sourceUsed: "managed-skill"
			};
		}
		const existingEnv = await this.detectEnvironment(entry.id);
		if (existingEnv.installed) {
			cfg.enabled = true;
			this.persisted.connectors[entry.id] = cfg;
			if (this.statuses.get(entry.id) === "not_installed" || this.statuses.get(entry.id) === "disabled") this.statuses.set(entry.id, "installed_unauthenticated");
			await this.saveConfig();
			return {
				ok: true,
				installed: true,
				binaryPath: existingEnv.binaryPath,
				version: existingEnv.version,
				sourceUsed: "existing"
			};
		}
		const installSource = driver.installSource;
		const managedDir = join(this.homeDir, "connectors", "packages", entry.id);
		const target = installSource?.package ?? installSource?.repo ?? driver.id;
		if (!installSource || installSource.kind !== "npm" && installSource.kind !== "github-release" && !this.installRunner) return {
			ok: false,
			installed: false,
			fallbackUrl: entry.officialUrls.docs,
			friendlyError: {
				zh: "暂不支持自动安装此驱动，请查看官方安装说明。",
				en: "Automatic installation is not available for this driver; open official docs."
			}
		};
		const runnerSpec = {
			connectorId: entry.id,
			kind: installSource.kind === "github-release" ? "github-release" : "npm",
			target,
			managedDir,
			binary: driver.kind === "cli" ? driver.binary : driver.command,
			...installSource.assetTemplates ? { assetTemplates: installSource.assetTemplates } : {}
		};
		const runResult = this.installRunner ? await this.installRunner(runnerSpec) : await defaultInstallRunner(runnerSpec, this.platform, this.homeDir);
		if (!runResult.ok) {
			const rawError = runResult.error?.slice(0, 1200);
			return {
				ok: false,
				installed: false,
				fallbackUrl: entry.officialUrls.docs,
				friendlyError: classifyInstallError(rawError ?? ""),
				rawError
			};
		}
		const afterEnv = await this.detectEnvironment(entry.id);
		const binaryPath = afterEnv.binaryPath ?? runResult.binaryPath;
		const installed = afterEnv.installed || Boolean(binaryPath);
		if (installed) {
			cfg.enabled = true;
			this.persisted.connectors[entry.id] = cfg;
			if (this.statuses.get(entry.id) !== "connected") this.statuses.set(entry.id, "installed_unauthenticated");
			this.diagnostics.delete(entry.id);
			await this.saveConfig();
		}
		return {
			ok: installed,
			installed,
			binaryPath,
			version: afterEnv.version ?? runResult.version,
			sourceUsed: runResult.sourceUsed ?? "npm",
			...!installed ? {
				fallbackUrl: entry.officialUrls.docs,
				friendlyError: {
					zh: "组件安装已完成，但未检测到可执行入口，请检查系统环境或查看文档。",
					en: "Package installed, but executable entrypoint was not detected."
				}
			} : {}
		};
	}
	async configure(connectorId, patch) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const current = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		const nextDriver = patch.selectedDriverId && entry.drivers.some((d) => d.id === patch.selectedDriverId) ? patch.selectedDriverId : current.selectedDriverId ?? entry.drivers[0].id;
		const profileId = patch.activeProfileId?.trim() || current.activeProfileId || "default";
		const existingProfile = current.profiles[profileId] ?? { id: profileId };
		const mergedFields = { ...existingProfile.nonSecretFields };
		if (patch.nonSecretFields) {
			const allowedNonSecret = new Set((entry.auth.fields ?? []).filter((f) => !f.secret).map((f) => f.key));
			for (const [key, val] of Object.entries(patch.nonSecretFields)) if (allowedNonSecret.has(key) && typeof val === "string") mergedFields[key] = val;
		}
		if (patch.secretFields) {
			const allowedSecrets = new Set((entry.auth.fields ?? []).filter((f) => f.secret).map((f) => f.key));
			for (const [key, val] of Object.entries(patch.secretFields)) if (allowedSecrets.has(key) && typeof val === "string" && val.trim().length > 0) await this.secretVault.setSecret(entry.id, profileId, key, val);
		}
		const nextConfig = {
			...current,
			...patch.enabled !== void 0 ? { enabled: Boolean(patch.enabled) } : {},
			selectedDriverId: nextDriver,
			...patch.customBinaryPath !== void 0 ? { customBinaryPath: patch.customBinaryPath.trim() } : {},
			activeProfileId: profileId,
			...patch.consentAccepted !== void 0 ? { consentAccepted: Boolean(patch.consentAccepted) } : {},
			profiles: {
				...current.profiles,
				[profileId]: {
					...existingProfile,
					...patch.accountLabel !== void 0 ? { accountLabel: patch.accountLabel } : {},
					nonSecretFields: mergedFields
				}
			}
		};
		this.persisted.connectors[entry.id] = nextConfig;
		if (!nextConfig.enabled) {
			this.statuses.set(entry.id, "disabled");
			this.unmountMcp(entry.id);
		} else if (this.statuses.get(entry.id) === "disabled" || this.statuses.get(entry.id) === "not_installed") this.statuses.set(entry.id, "installed_unauthenticated");
		await this.saveConfig();
		if (nextConfig.enabled && this.statuses.get(entry.id) === "connected") await this.mountMcpIfApplicable(entry, nextConfig);
		this.skillControl?.invalidate();
		return this.snapshot();
	}
	async startLogin(connectorId) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const cfg = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		if (this.activeDriverFor(entry, cfg).kind === "mcp-remote" || entry.auth.mode !== "cli-native" || !entry.auth.cliLoginCommand?.length) {
			const session = {
				connectorId: entry.id,
				kind: "web-token",
				state: "awaiting_user",
				authUrl: entry.auth.quickAuthUrl ?? entry.officialUrls.openPlatform ?? entry.officialUrls.docs,
				needsTokenInput: Boolean(entry.auth.fields?.length),
				message: {
					zh: "已为你打开官方授权网页，完成登录后请按提示确认或填入凭证。",
					en: "Official authorization page opened. Complete sign-in and confirm or paste your credential."
				}
			};
			this.loginSessions.set(entry.id, session);
			return { ...session };
		}
		const env = await this.detectEnvironment(entry.id);
		if (!env.installed || !env.binaryPath) {
			const failed = {
				connectorId: entry.id,
				kind: "cli-browser",
				state: "failed",
				fallbackUrl: entry.officialUrls.docs,
				message: {
					zh: "尚未检测到官方组件，请先点击「一键安装官方组件」。",
					en: "Official component is not installed yet. Click One-click install first."
				}
			};
			this.loginSessions.set(entry.id, failed);
			return { ...failed };
		}
		const previousChild = this.loginChildren.get(entry.id);
		if (previousChild) {
			this.loginChildren.delete(entry.id);
			try {
				previousChild.kill?.("SIGTERM");
			} catch {}
		}
		const session = {
			connectorId: entry.id,
			kind: "cli-browser",
			state: "pending",
			message: {
				zh: "正在启动官方网页登录授权，请在浏览器中确认登录。",
				en: "Launching official browser sign-in. Confirm authorization in your browser."
			},
			rawOutput: ""
		};
		this.loginSessions.set(entry.id, session);
		const baseArgs = entry.auth.cliLoginCommand.slice(1);
		const binDir = await ensureManagedNodeShim(this.homeDir, this.platform).catch(() => join(this.homeDir, "connectors", "bin"));
		const loginEnv = withManagedBinPath(process.env, binDir, this.platform);
		const launchResolved = async (cmdArgs) => {
			const resolved = this.platform === "win32" && /\.(?:cmd|bat)$/iu.test(env.binaryPath) ? await resolveDirectCommand(env.binaryPath, cmdArgs, loginEnv, this.platform) : {
				command: env.binaryPath,
				args: cmdArgs,
				env: loginEnv,
				shell: false
			};
			return this.loginLauncher(resolved.command, resolved.args, resolved.env);
		};
		const runLoginAttempt = async (cmdArgs, allowFeishuInitFallback) => {
			let child;
			try {
				child = await launchResolved(cmdArgs);
			} catch (error) {
				session.state = "failed";
				session.rawOutput = error instanceof Error ? error.message : String(error);
				return { ...session };
			}
			this.loginChildren.set(entry.id, child);
			const attemptOutcome = await new Promise((resolvePromise) => {
				let settled = false;
				const settleNow = (retryInit = false) => {
					if (settled) return;
					settled = true;
					clearTimeout(initialTimer);
					resolvePromise({
						retryInit,
						result: { ...session }
					});
				};
				const onChunk = (chunk) => {
					const text = (Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)).replace(/\u001b\[[0-9;]*[a-zA-Z]/gu, "");
					session.rawOutput = `${session.rawOutput ?? ""}${text}`.slice(-4096);
					if (!session.deviceCode) {
						const codeMatch = /[?&]user_code=([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/iu.exec(session.rawOutput) ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/u.exec(session.rawOutput);
						if (codeMatch) session.deviceCode = codeMatch[1].toUpperCase();
					}
					if (!session.authUrl) {
						const urlMatch = /https:\/\/[^\s"'<>]+/u.exec(session.rawOutput);
						if (urlMatch) {
							session.authUrl = urlMatch[0];
							settleNow(false);
						}
					}
				};
				child.stdout?.on("data", onChunk);
				child.stderr?.on("data", onChunk);
				child.once("error", (error) => {
					if (this.loginChildren.get(entry.id) === child) this.loginChildren.delete(entry.id);
					session.state = "failed";
					session.rawOutput = `${session.rawOutput ?? ""}\n${error.message}`.trim().slice(-4096);
					settleNow(false);
				});
				child.once("close", (code) => {
					if (this.loginChildren.get(entry.id) === child) this.loginChildren.delete(entry.id);
					if (code === 0) this.verifyConnection(entry.id, { simulateOutcome: "ok" }).then(() => {
						session.state = "succeeded";
						session.message = {
							zh: "网页授权已完成，连接已就绪。",
							en: "Browser authorization succeeded."
						};
						settleNow(false);
					}).catch(() => {
						session.state = "succeeded";
						settleNow(false);
					});
					else {
						if (allowFeishuInitFallback && entry.id === "feishu" && /not_configured|not configured/iu.test(session.rawOutput ?? "")) {
							settleNow(true);
							return;
						}
						session.state = "failed";
						session.message = {
							zh: "登录授权未完成或已取消，可重新发起网页授权。",
							en: "Authorization was cancelled or failed. You can retry."
						};
						settleNow(false);
					}
				});
				const initialTimer = setTimeout(() => settleNow(false), 8e3);
			});
			if (attemptOutcome.retryInit) {
				session.rawOutput = "";
				session.state = "pending";
				return await runLoginAttempt([
					"config",
					"init",
					"--new"
				], false);
			}
			return attemptOutcome.result;
		};
		let initialArgs = baseArgs;
		if (entry.id === "feishu") {
			const cfgProbe = await this.probeCli(env.binaryPath, ["config", "show"], 4e3, loginEnv);
			const cfgText = `${cfgProbe.stdout}\n${cfgProbe.stderr}`;
			if (!cfgProbe.ok || /not_configured|not configured|no config/iu.test(cfgText)) initialArgs = [
				"config",
				"init",
				"--new"
			];
		}
		return await runLoginAttempt(initialArgs, entry.id === "feishu");
	}
	async getLoginStatus(connectorId) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const existing = this.loginSessions.get(entry.id);
		if (existing) return { ...existing };
		const currentStatus = this.statuses.get(entry.id) ?? "not_installed";
		return {
			connectorId: entry.id,
			kind: entry.auth.mode === "cli-native" ? "cli-browser" : "web-token",
			state: currentStatus === "connected" ? "succeeded" : "awaiting_user"
		};
	}
	async verifyConnection(connectorId, opts = {}) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const cfg = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		cfg.enabled = true;
		this.persisted.connectors[entry.id] = cfg;
		const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
		const env = await this.detectEnvironment(connectorId);
		const profileId = cfg.activeProfileId || "default";
		let ok = true;
		let rawError = "";
		if (opts.simulateOutcome && opts.simulateOutcome !== "ok") {
			ok = false;
			rawError = opts.simulateOutcome;
		} else if (opts.simulateOutcome === "ok") ok = true;
		else {
			const missingSecret = [];
			for (const field of entry.auth.fields ?? []) if (field.required && field.secret) {
				if (!await this.secretVault.hasSecret(entry.id, profileId, field.key)) missingSecret.push(field.label.zh);
			}
			if (missingSecret.length > 0) {
				const result = {
					status: "installed_unauthenticated",
					checkedAt,
					friendlyCause: {
						zh: `尚未填写必需凭证：${missingSecret.join("、")}。`,
						en: `Missing required credential field(s).`
					},
					friendlyFix: {
						zh: "请先点击上方按钮前往官方网页完成登录并粘贴访问凭证。",
						en: "Open the official auth page and paste your credential above."
					},
					environment: env
				};
				this.statuses.set(entry.id, "installed_unauthenticated");
				this.diagnostics.set(entry.id, result);
				await this.saveConfig();
				return result;
			}
			if (entry.healthCheck.kind === "cli-command") if (!env.installed || !env.binaryPath) {
				ok = false;
				rawError = `CLI binary not installed (${env.driverId})`;
			} else {
				const binDir = await ensureManagedNodeShim(this.homeDir, this.platform).catch(() => join(this.homeDir, "connectors", "bin"));
				const probeEnv = withManagedBinPath(process.env, binDir, this.platform);
				const probe = await this.probeCli(env.binaryPath, entry.healthCheck.args ?? ["--version"], entry.healthCheck.timeoutMs ?? 1e4, probeEnv);
				ok = probe.ok;
				if (!probe.ok) rawError = probe.stderr || probe.stdout || "CLI health check failed";
			}
			else if (entry.healthCheck.kind === "mcp-probe") {
				await this.mountMcpIfApplicable(entry, cfg);
				const mcpManager = this.ctx.get?.("mcpManager");
				if (mcpManager?.probe) {
					const res = await mcpManager.probe(`connector_${entry.id}`);
					if (res && res.ok === false) {
						ok = false;
						rawError = res.error ?? "MCP probe failed";
					}
				}
			}
		}
		if (ok) {
			await this.mountMcpIfApplicable(entry, cfg);
			this.statuses.set(entry.id, "connected");
			const result = {
				status: "connected",
				checkedAt,
				environment: env
			};
			this.diagnostics.set(entry.id, result);
			await this.saveConfig();
			this.skillControl?.invalidate();
			return result;
		}
		this.unmountMcp(entry.id);
		const classified = env.installed === false && !opts.simulateOutcome ? {
			status: "not_installed",
			friendlyCause: {
				zh: "本机尚未检测到官方 CLI 程序。",
				en: "Official CLI executable was not found on this machine."
			},
			friendlyFix: {
				zh: "请在向导中安装官方 CLI，或在高级配置中填写绝对路径。",
				en: "Install the official CLI or set its absolute executable path in Advanced settings."
			}
		} : classifyConnectorFailure(entry, rawError);
		this.statuses.set(entry.id, classified.status);
		const result = {
			status: classified.status,
			checkedAt,
			friendlyCause: classified.friendlyCause,
			friendlyFix: classified.friendlyFix,
			rawError: rawError.slice(0, 1e3),
			environment: env
		};
		this.diagnostics.set(entry.id, result);
		await this.saveConfig();
		this.skillControl?.invalidate();
		return result;
	}
	async disconnect(connectorId) {
		await this.ensureLoaded();
		const entry = this.getEntryOrThrow(connectorId);
		const current = this.persisted.connectors[entry.id] ?? defaultUserConfig(entry);
		this.persisted.connectors[entry.id] = {
			...current,
			enabled: false
		};
		this.statuses.set(entry.id, "disabled");
		this.unmountMcp(entry.id);
		this.diagnostics.delete(entry.id);
		await this.saveConfig();
		this.skillControl?.invalidate();
		return this.snapshot();
	}
	matchToolRisk(toolName) {
		const match = /^mcp__connector_([a-z0-9-]+)__(.+)$/u.exec(toolName);
		if (!match) return void 0;
		const [, connectorId, actionName] = match;
		const entry = this.catalog.connectors.find((item) => item.id === connectorId);
		if (!entry) return void 0;
		for (const rule of entry.riskRules) if (safePatternMatch(rule.actionPattern, actionName)) return {
			connectorId,
			level: rule.level,
			label: rule.label
		};
		return {
			connectorId,
			level: "L1"
		};
	}
};
//#endregion
//#region src/json-response.ts
function sendJson(response, statusCode, body) {
	response.writeHead(statusCode, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	response.end(JSON.stringify(body));
}
//#endregion
//#region src/connectors/connector-routes.ts
const MAX_BODY_BYTES$1 = 128 * 1024;
const LOOPBACK_HOSTS$1 = /* @__PURE__ */ new Set([
	"127.0.0.1",
	"::1",
	"::ffff:127.0.0.1"
]);
async function readJsonBody$1(request) {
	const chunks = [];
	let total = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buffer.length;
		if (total > MAX_BODY_BYTES$1) throw new Error("request body too large");
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks, total).toString("utf8").trim();
	if (!text) return {};
	const parsed = JSON.parse(text);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("request body must be a JSON object");
	return parsed;
}
function isAuthorizedRequest$1(request, peer) {
	const address = request.socket?.remoteAddress;
	if (address !== void 0 && !LOOPBACK_HOSTS$1.has(address)) return false;
	if (peer?.principal?.kind !== "owner") return false;
	if (request.headers["x-dsh-connectors"] !== "1") return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	return true;
}
function registerConnectorRoutes(ctx, service) {
	const webServer = ctx.get?.("webServer");
	if (!webServer?.register) return () => {};
	const handler = async (request, response, peer) => {
		if (!isAuthorizedRequest$1(request, peer)) {
			response.writeHead(403).end();
			return;
		}
		const action = new URL(request.url ?? "/", "http://localhost").pathname.slice(19);
		try {
			if (action === "/state" && request.method === "GET") {
				sendJson(response, 200, await service.snapshot());
				return;
			}
			if (action === "/login-status" && request.method === "GET") {
				const connectorId = new URL(request.url ?? "/", "http://localhost").searchParams.get("connectorId")?.trim() ?? "";
				if (!connectorId) {
					sendJson(response, 400, { error: "connectorId is required" });
					return;
				}
				sendJson(response, 200, {
					login: await service.getLoginStatus(connectorId),
					snapshot: await service.snapshot()
				});
				return;
			}
			if (request.method !== "POST") {
				response.writeHead(405).end();
				return;
			}
			const body = await readJsonBody$1(request);
			const connectorId = typeof body.connectorId === "string" ? body.connectorId.trim() : "";
			if (!connectorId) {
				sendJson(response, 400, { error: "connectorId is required" });
				return;
			}
			if (action === "/detect") {
				sendJson(response, 200, await service.detectEnvironment(connectorId));
				return;
			}
			if (action === "/install") {
				sendJson(response, 200, {
					result: await service.installConnector(connectorId),
					snapshot: await service.snapshot()
				});
				return;
			}
			if (action === "/login") {
				sendJson(response, 200, {
					login: await service.startLogin(connectorId),
					snapshot: await service.snapshot()
				});
				return;
			}
			if (action === "/configure") {
				sendJson(response, 200, await service.configure(connectorId, {
					enabled: typeof body.enabled === "boolean" ? body.enabled : void 0,
					selectedDriverId: typeof body.selectedDriverId === "string" ? body.selectedDriverId : void 0,
					customBinaryPath: typeof body.customBinaryPath === "string" ? body.customBinaryPath : void 0,
					activeProfileId: typeof body.activeProfileId === "string" ? body.activeProfileId : void 0,
					nonSecretFields: body.nonSecretFields && typeof body.nonSecretFields === "object" && !Array.isArray(body.nonSecretFields) ? body.nonSecretFields : void 0,
					secretFields: body.secretFields && typeof body.secretFields === "object" && !Array.isArray(body.secretFields) ? body.secretFields : void 0,
					accountLabel: typeof body.accountLabel === "string" ? body.accountLabel : void 0,
					consentAccepted: typeof body.consentAccepted === "boolean" ? body.consentAccepted : void 0
				}));
				return;
			}
			if (action === "/verify") {
				sendJson(response, 200, {
					diagnostic: await service.verifyConnection(connectorId),
					snapshot: await service.snapshot()
				});
				return;
			}
			if (action === "/disconnect") {
				sendJson(response, 200, await service.disconnect(connectorId));
				return;
			}
			response.writeHead(404).end();
		} catch (error) {
			sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
		}
	};
	return webServer.register({
		kind: "prefix",
		path: CONNECTOR_API_PREFIX,
		handler
	});
}
//#endregion
//#region src/connectors/work-office-preset.ts
const WORK_OFFICE_PLUGINS = [
	{
		id: "persona",
		name: "@deepseek-ai/dsh-persona",
		config: { prefix: "You are an office productivity assistant in DeepSeek Harness Desktop Work Mode. Discover connected office services on demand, protect sensitive enterprise data, and ask for confirmation before sending messages, sharing externally, or deleting records." }
	},
	{
		id: "agent-instructions",
		name: "@deepseek-ai/dsh-agent-instructions",
		config: { maxBytes: 65536 }
	},
	{
		id: "tool-office",
		name: "@deepseek-ai/dsh-tool-office"
	},
	{
		id: "skill-office",
		name: "@deepseek-ai/dsh-skill-office"
	},
	{
		id: "doc-ingest",
		name: "@ningbainb/dsh-doc-ingest",
		config: { tools: true }
	},
	{
		id: "tool-bash",
		name: "@deepseek-ai/dsh-tool-bash",
		config: { timeoutMs: 3e5 }
	},
	{
		id: "tool-str-replace-editor",
		name: "@deepseek-ai/dsh-tool-str-replace-editor",
		config: { maxOutputChars: 16e3 }
	},
	{
		id: "tool-fs",
		name: "@deepseek-ai/dsh-tool-fs"
	},
	{
		id: "tool-fs-search",
		name: "@deepseek-ai/dsh-tool-fs-search",
		config: { sampleOverCapGlobResults: false }
	},
	{
		id: "skill-filesystem",
		name: "@deepseek-ai/dsh-skill-filesystem"
	},
	{
		id: "tool-skill",
		name: "@deepseek-ai/dsh-tool-skill"
	},
	{
		id: "tool-todo",
		name: "@deepseek-ai/dsh-tool-todo",
		config: { allowParallelInProgress: true }
	},
	{
		id: "tool-ask-user",
		name: "@deepseek-ai/dsh-tool-ask-user"
	},
	{
		id: "tool-web",
		name: "@deepseek-ai/dsh-tool-web",
		config: {
			fetch: false,
			searchTimeoutMs: 6e4
		}
	},
	{
		id: "compaction",
		name: "cordis:group",
		group: true,
		isolate: {
			compaction: true,
			toolResultPruner: true
		},
		config: [
			{
				id: "compaction-basic",
				name: "@deepseek-ai/dsh-compaction-basic"
			},
			{
				id: "command-compact",
				name: "@deepseek-ai/dsh-command-compact"
			},
			{
				id: "tool-result-pruner",
				name: "@deepseek-ai/dsh-compaction-tool-result-pruner",
				config: {
					thresholdChars: 8192,
					headChars: 4096,
					tailChars: 1024
				}
			}
		]
	}
];
function registerWorkOfficePreset(ctx) {
	let closed = false;
	let pending;
	let release;
	const start = () => {
		if (closed || pending) return;
		const registry = ctx.get?.("agentPresets");
		if (!registry?.register) return;
		pending = registry.register({
			id: WORK_OFFICE_PRESET_ID,
			name: "工作模式",
			description: "面向日常办公、文档协作与会议整理，按需调用已连接的办公生态服务。",
			order: 5,
			plugins: WORK_OFFICE_PLUGINS
		}).then((dispose) => {
			if (closed) return dispose();
			release = dispose;
		}).catch((error) => {
			ctx.logger?.warn?.(`dsh-desktop-compat: work-office preset declaration failed: ${error instanceof Error ? error.message : String(error)}`);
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
	}, "dsh-desktop-compat: work-office preset");
}
//#endregion
//#region src/acp/acp-client.ts
var AcpClientError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "AcpClientError";
	}
};
async function assertWorkspaceContained(workspaceCwd, targetPath) {
	if (typeof targetPath !== "string" || targetPath.trim().length === 0 || targetPath.includes("\0")) throw new AcpClientError("INVALID_PATH", "target path must be a non-empty string");
	const rootReal = await realpath(resolve(workspaceCwd));
	const candidate = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootReal, targetPath);
	let resolvedTarget;
	try {
		resolvedTarget = await realpath(candidate);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
		resolvedTarget = joinSafe(await realpath(dirname(candidate)), candidate.slice(dirname(candidate).length).replace(/^[/\\]+/u, ""));
	}
	const rel = relative(rootReal, resolvedTarget);
	if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) throw new AcpClientError("WORKSPACE_ESCAPE", `path "${targetPath}" escapes session workspace`);
	return resolvedTarget;
}
function joinSafe(parent, leaf) {
	return leaf ? resolve(parent, leaf) : parent;
}
function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function parseConfigOptions(value) {
	if (!Array.isArray(value)) return [];
	return value.filter(isPlainObject).filter((opt) => typeof opt.id === "string").map((opt) => ({
		id: String(opt.id),
		name: typeof opt.name === "string" ? opt.name : void 0,
		category: typeof opt.category === "string" ? opt.category : void 0,
		currentValue: typeof opt.currentValue === "string" ? opt.currentValue : void 0,
		options: Array.isArray(opt.options) ? opt.options.filter(isPlainObject).flatMap((entry) => Array.isArray(entry.options) ? entry.options.filter(isPlainObject) : [entry]).filter((entry) => typeof entry.value === "string").map((entry) => ({
			value: String(entry.value),
			name: typeof entry.name === "string" ? entry.name : void 0
		})) : void 0
	}));
}
function toDiff(content) {
	const item = Array.isArray(content) ? content.filter(isPlainObject).find((item) => item.type === "diff" && typeof item.path === "string") : void 0;
	if (!item) return void 0;
	return {
		path: String(item.path),
		...typeof item.oldText === "string" ? { oldText: item.oldText } : {},
		...typeof item.newText === "string" ? { newText: item.newText } : {}
	};
}
function parseLineSlice(content, line, limit) {
	if (line === void 0 && limit === void 0) return content;
	const lines = content.split(/\r?\n/u);
	const start = Math.max(0, (line ?? 1) - 1);
	const end = limit !== void 0 && limit > 0 ? start + limit : lines.length;
	return lines.slice(start, end).join("\n");
}
var AcpClient = class {
	options;
	child;
	shutdown;
	nextId = 0;
	pending = /* @__PURE__ */ new Map();
	sessionListeners = /* @__PURE__ */ new Map();
	fileSystem = {
		readTextFile: false,
		writeTextFile: false
	};
	closed = false;
	closePromise;
	negotiated;
	constructor(options) {
		this.options = options;
	}
	get capabilities() {
		return this.negotiated;
	}
	ensureStarted() {
		if (this.closed) throw new AcpClientError("CLIENT_CLOSED", "ACP client has closed");
		if (this.child) return this.child;
		const child = (this.options.launch ?? spawn)(this.options.command, this.options.args, {
			cwd: this.options.cwd,
			env: this.options.prepareEnvironment ? this.options.prepareEnvironment(this.options.env) : {
				...process.env,
				...this.options.env
			},
			shell: false,
			windowsHide: true,
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			]
		});
		this.child = child;
		child.stderr.resume();
		child.stdin.on("error", () => {});
		const lines = createInterface({
			input: child.stdout,
			crlfDelay: Infinity
		});
		lines.on("line", (line) => {
			if (!line.trim()) return;
			let msg;
			try {
				const parsed = JSON.parse(line);
				if (!isPlainObject(parsed)) return;
				msg = parsed;
			} catch {
				return;
			}
			this.handleMessage(msg);
		});
		this.closePromise = new Promise((resolvePromise) => {
			const rejectAll = (reason) => {
				for (const [id, entry] of this.pending) {
					clearTimeout(entry.timer);
					this.pending.delete(id);
					entry.reject(reason);
				}
			};
			child.once("error", (error) => {
				lines.close();
				rejectAll(new AcpClientError("SPAWN_FAILED", error.message));
				resolvePromise();
			});
			child.once("close", (code) => {
				lines.close();
				this.closed = true;
				rejectAll(new AcpClientError("PROCESS_EXITED", "ACP process exited with status " + String(code)));
				resolvePromise();
			});
		});
		return child;
	}
	sendRaw(payload) {
		const child = this.ensureStarted();
		if (!child.stdin.writable) throw new AcpClientError("STDIN_CLOSED", "ACP stdin stream is closed");
		child.stdin.write(`${JSON.stringify(payload)}\n`);
	}
	request(method, params, timeoutMs) {
		this.ensureStarted();
		const id = ++this.nextId;
		const budget = timeoutMs ?? this.options.timeoutMs ?? 6e4;
		return new Promise((resolvePromise, rejectPromise) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				rejectPromise(new AcpClientError("REQUEST_TIMEOUT", `ACP request "${method}" timed out`));
			}, budget);
			this.pending.set(id, {
				resolve: resolvePromise,
				reject: rejectPromise,
				timer
			});
			try {
				this.sendRaw({
					jsonrpc: "2.0",
					id,
					method,
					params
				});
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(id);
				rejectPromise(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}
	notify(method, params) {
		this.sendRaw({
			jsonrpc: "2.0",
			method,
			params
		});
	}
	handleMessage(msg) {
		if (typeof msg.method === "string" && msg.id !== void 0) {
			this.handleAgentRequest(msg.id, msg.method, isPlainObject(msg.params) ? msg.params : {});
			return;
		}
		if (msg.method === "session/update" && isPlainObject(msg.params)) {
			const sid = typeof msg.params.sessionId === "string" ? msg.params.sessionId : "";
			const listener = this.sessionListeners.get(sid);
			if (listener && isPlainObject(msg.params.update)) {
				const events = this.normalizeUpdate(msg.params.update);
				for (const event of events) listener(event);
			}
			return;
		}
		if (typeof msg.id === "number" && this.pending.has(msg.id)) {
			const entry = this.pending.get(msg.id);
			clearTimeout(entry.timer);
			this.pending.delete(msg.id);
			if (isPlainObject(msg.error)) {
				const errMsg = typeof msg.error.message === "string" ? msg.error.message : "ACP request failed";
				const errCode = Number(msg.error.code ?? -32e3);
				const missingSession = errCode === -32004 || /(?:session|thread).*(?:not found|does not exist)/iu.test(errMsg);
				const failure = errCode === -32e3 && /auth|logged in|login|sign.in|credential/iu.test(errMsg) || errCode === 401 ? "AUTH_REQUIRED" : errCode === 429 || /rate.limit|too many requests/iu.test(errMsg) ? "RATE_LIMITED" : "RPC_ERROR";
				entry.reject(new AcpClientError(missingSession ? "REMOTE_SESSION_NOT_FOUND" : failure, errMsg));
			} else entry.resolve(msg.result);
		}
	}
	normalizeUpdate(update) {
		const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
		const content = isPlainObject(update.content) ? update.content : void 0;
		if (kind === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") return [{
			type: "message_delta",
			text: content.text
		}];
		if (kind === "agent_thought_chunk" && content?.type === "text" && typeof content.text === "string") return [{
			type: "thought_delta",
			text: content.text
		}];
		if (kind === "plan" && Array.isArray(update.entries)) return [{
			type: "plan_update",
			entries: update.entries.filter(isPlainObject).map((entry) => ({
				content: String(entry.content ?? ""),
				...typeof entry.status === "string" ? { status: entry.status } : {},
				...typeof entry.priority === "string" ? { priority: entry.priority } : {}
			}))
		}];
		if (kind === "config_option_update" && Array.isArray(update.configOptions)) return [{
			type: "config_option_update",
			configOptions: parseConfigOptions(update.configOptions)
		}];
		if (kind === "usage_update") {
			const usage = isPlainObject(update.usage) ? update.usage : update;
			const cost = isPlainObject(usage.cost) && typeof usage.cost.amount === "number" && typeof usage.cost.currency === "string" ? {
				amount: usage.cost.amount,
				currency: usage.cost.currency
			} : void 0;
			return [{
				type: "usage_update",
				...typeof usage.used === "number" ? { used: usage.used } : {},
				...typeof usage.size === "number" ? { size: usage.size } : {},
				...cost ? { cost } : {}
			}];
		}
		if (kind === "tool_call") {
			if (typeof update.toolCallId !== "string" || !update.toolCallId) return [];
			const diff = toDiff(update.content);
			return [{
				type: "tool_call",
				toolCallId: update.toolCallId,
				...typeof update.title === "string" ? { title: update.title } : {},
				...typeof update.kind === "string" ? { kind: update.kind } : {},
				...typeof update.status === "string" ? { status: update.status } : {},
				...update.rawInput !== void 0 ? { rawInput: update.rawInput } : {},
				...diff ? { diff } : {}
			}];
		}
		if (kind === "tool_call_update") {
			if (typeof update.toolCallId !== "string" || !update.toolCallId) return [];
			const diff = toDiff(update.content);
			return [{
				type: "tool_call_update",
				toolCallId: update.toolCallId,
				...typeof update.status === "string" ? { status: update.status } : {},
				...update.content !== void 0 ? { content: update.content } : {},
				...diff ? { diff } : {}
			}];
		}
		return [];
	}
	async handleAgentRequest(id, method, params) {
		const reply = (payload) => {
			try {
				this.sendRaw({
					jsonrpc: "2.0",
					id,
					...payload
				});
			} catch {}
		};
		if (method === "session/request_permission") {
			const handler = this.options.handlers?.onPermissionRequest;
			if (!handler) {
				reply({ result: { outcome: { outcome: "cancelled" } } });
				return;
			}
			try {
				reply({ result: await handler({
					requestId: id,
					sessionId: String(params.sessionId ?? ""),
					toolCall: isPlainObject(params.toolCall) ? {
						title: typeof params.toolCall.title === "string" ? params.toolCall.title : void 0,
						kind: typeof params.toolCall.kind === "string" ? params.toolCall.kind : void 0,
						rawInput: params.toolCall.rawInput
					} : void 0,
					options: Array.isArray(params.options) ? params.options.filter(isPlainObject).map((opt) => ({
						optionId: String(opt.optionId ?? ""),
						name: typeof opt.name === "string" ? opt.name : void 0,
						kind: typeof opt.kind === "string" ? opt.kind : void 0
					})) : []
				}) });
			} catch {
				reply({ result: { outcome: { outcome: "cancelled" } } });
			}
			return;
		}
		if (method === "fs/read_text_file") {
			if (!this.fileSystem.readTextFile) {
				reply({ error: {
					code: -32601,
					message: "ACP client filesystem reads are disabled"
				} });
				return;
			}
			try {
				reply({ result: { content: parseLineSlice(await readFile(await assertWorkspaceContained(this.options.cwd, String(params.path ?? "")), "utf8"), typeof params.line === "number" ? params.line : void 0, typeof params.limit === "number" ? params.limit : void 0) } });
			} catch (error) {
				reply({ error: {
					code: error instanceof AcpClientError && error.code === "WORKSPACE_ESCAPE" ? -32602 : -32e3,
					message: error instanceof Error ? error.message : "failed to read file"
				} });
			}
			return;
		}
		if (method === "fs/write_text_file") {
			if (!this.fileSystem.writeTextFile) {
				reply({ error: {
					code: -32601,
					message: "ACP client filesystem writes are disabled"
				} });
				return;
			}
			try {
				const safePath = await assertWorkspaceContained(this.options.cwd, String(params.path ?? ""));
				const content = typeof params.content === "string" ? params.content : "";
				if (!(this.options.handlers?.onFsWriteApprove ? await this.options.handlers.onFsWriteApprove(safePath, content) : false)) {
					reply({ error: {
						code: -32001,
						message: "file write rejected by client policy"
					} });
					return;
				}
				const confirmedPath = await assertWorkspaceContained(this.options.cwd, String(params.path ?? ""));
				if (confirmedPath !== safePath) throw new AcpClientError("WORKSPACE_ESCAPE", "ACP file path changed during approval");
				await writeFile(confirmedPath, content, "utf8");
				reply({ result: {} });
			} catch (error) {
				reply({ error: {
					code: -32e3,
					message: error instanceof Error ? error.message : "failed to write file"
				} });
			}
			return;
		}
		reply({ error: {
			code: -32601,
			message: `Unsupported client method: ${method}`
		} });
	}
	async initialize(clientInfo = {
		name: "deepseek-harness-desktop",
		version: "5.4.0"
	}, clientCapabilities = {
		fs: {
			readTextFile: true,
			writeTextFile: true
		},
		terminal: false
	}, timeoutMs = 3e4) {
		this.fileSystem = {
			readTextFile: clientCapabilities.fs?.readTextFile === true,
			writeTextFile: clientCapabilities.fs?.writeTextFile === true
		};
		const result = await this.request("initialize", {
			protocolVersion: 1,
			clientCapabilities,
			clientInfo
		}, timeoutMs);
		const protocolVersion = Number(result.protocolVersion ?? 0);
		if (protocolVersion !== 1) throw new AcpClientError("UNSUPPORTED_PROTOCOL", `unsupported ACP protocolVersion: ${String(result.protocolVersion)}`);
		const caps = isPlainObject(result.agentCapabilities) ? result.agentCapabilities : {};
		const mcpCaps = isPlainObject(caps.mcpCapabilities) ? caps.mcpCapabilities : {};
		const authMethods = Array.isArray(result.authMethods) ? result.authMethods.filter(isPlainObject).map((m) => ({
			id: String(m.id ?? ""),
			name: typeof m.name === "string" ? m.name : void 0
		})) : [];
		const agentInfo = isPlainObject(result.agentInfo) ? {
			name: typeof result.agentInfo.name === "string" ? result.agentInfo.name : void 0,
			version: typeof result.agentInfo.version === "string" ? result.agentInfo.version : void 0
		} : void 0;
		this.negotiated = {
			protocolVersion,
			agentInfo,
			loadSession: Boolean(caps.loadSession),
			mcpHttp: Boolean(mcpCaps.http),
			mcpSse: Boolean(mcpCaps.sse),
			authMethods,
			raw: caps
		};
		return this.negotiated;
	}
	async authenticate(methodId) {
		await this.request("authenticate", { methodId }, 6e4);
	}
	parseSessionPayload(result) {
		const acpSessionId = typeof result.sessionId === "string" ? result.sessionId : "";
		if (!acpSessionId) throw new AcpClientError("INVALID_SESSION", "ACP agent did not return a sessionId");
		const modelsObj = isPlainObject(result.models) ? result.models : void 0;
		const configOptions = parseConfigOptions(result.configOptions);
		const model = configOptions.find((option) => option.category === "model");
		const legacyModels = Array.isArray(modelsObj?.availableModels) ? modelsObj.availableModels.filter(isPlainObject).map((m) => ({
			id: String(m.modelId ?? m.id ?? ""),
			name: typeof m.name === "string" ? m.name : void 0
		})) : [];
		const availableModels = model?.options?.map((option) => ({
			id: option.value,
			name: option.name
		})) ?? legacyModels;
		return {
			acpSessionId,
			currentModelId: model?.currentValue ?? (typeof modelsObj?.currentModelId === "string" ? modelsObj.currentModelId : void 0),
			availableModels,
			configOptions
		};
	}
	async newSession({ cwd, mcpServers = [], timeoutMs = 3e4 }) {
		const res = await this.request("session/new", {
			cwd,
			mcpServers
		}, timeoutMs);
		return this.parseSessionPayload(res);
	}
	async loadSession({ sessionId, cwd, mcpServers = [] }) {
		if (!this.negotiated?.loadSession) throw new AcpClientError("CAPABILITY_UNSUPPORTED", "ACP agent does not declare loadSession capability");
		const res = await this.request("session/load", {
			sessionId,
			cwd,
			mcpServers
		}, 3e4);
		return this.parseSessionPayload({
			sessionId,
			...res
		});
	}
	async setModel(sessionId, modelId) {
		await this.request("session/set_model", {
			sessionId,
			modelId
		}, 15e3);
	}
	async setConfigOption(sessionId, configId, value) {
		await this.updateConfigOption(sessionId, configId, value);
	}
	async updateConfigOption(sessionId, configId, value) {
		const result = await this.request("session/set_config_option", {
			sessionId,
			configId,
			value
		}, 15e3);
		return Array.isArray(result?.configOptions) ? parseConfigOptions(result.configOptions) : void 0;
	}
	async prompt({ sessionId, text, signal, onEvent, timeoutMs }) {
		signal?.throwIfAborted();
		if (onEvent) this.sessionListeners.set(sessionId, onEvent);
		const onAbort = () => {
			try {
				this.notify("session/cancel", { sessionId });
			} catch {}
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const res = await this.request("session/prompt", {
				sessionId,
				prompt: [{
					type: "text",
					text
				}]
			}, timeoutMs ?? this.options.timeoutMs ?? 18e4);
			const stopReason = typeof res.stopReason === "string" ? res.stopReason : "end_turn";
			onEvent?.({
				type: "turn_finished",
				stopReason
			});
			return { stopReason };
		} finally {
			signal?.removeEventListener("abort", onAbort);
			this.sessionListeners.delete(sessionId);
		}
	}
	cancel(sessionId) {
		try {
			this.notify("session/cancel", { sessionId });
		} catch {}
	}
	async close() {
		return this.shutdown ??= this.closeProcess();
	}
	async closeProcess() {
		this.closed = true;
		const child = this.child;
		if (!child) return;
		try {
			child.stdin.end();
		} catch {}
		const isRunning = () => child.pid !== void 0 && child.exitCode === null && child.signalCode === null;
		const killChild = () => {
			if (isRunning()) try {
				child.kill("SIGKILL");
			} catch {}
		};
		const closeTimer = setTimeout(() => {
			if (!isRunning()) return;
			const systemRoot = process.env.SystemRoot;
			if (process.platform === "win32" && systemRoot && isAbsolute(systemRoot) && child.pid !== void 0) try {
				const task = spawn(join(systemRoot, "System32", "taskkill.exe"), [
					"/pid",
					String(child.pid),
					"/t",
					"/f"
				], {
					shell: false,
					windowsHide: true,
					stdio: "ignore"
				});
				task.once("error", killChild);
				task.once("exit", (code) => {
					if (code !== 0) killChild();
				});
				task.unref();
				return;
			} catch {}
			killChild();
		}, 100);
		const pipeTimer = setTimeout(() => {
			killChild();
			child.stdout.destroy();
			child.stderr.destroy();
		}, 240);
		try {
			await this.closePromise;
		} finally {
			clearTimeout(closeTimer);
			clearTimeout(pipeTimer);
		}
	}
};
//#endregion
//#region src/acp/acp-transcript.ts
const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 2400;
function scopedAcpSessionKey(principalId, sessionId) {
	return createHash("sha256").update(JSON.stringify([principalId, sessionId])).digest("hex");
}
function summary(text) {
	const redacted = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/giu, "[redacted private key]").replace(/\bBearer[ \t]+[A-Za-z0-9_.~+\/=-]+/giu, "Bearer [redacted]").replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret)["']?[ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/giu, "$1[redacted]").replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gu, "[redacted]").trim();
	return redacted.length > MAX_MESSAGE_CHARS ? redacted.slice(0, MAX_MESSAGE_CHARS) + "…" : redacted;
}
var AcpTranscriptStore = class {
	directory;
	constructor(directory) {
		this.directory = directory;
	}
	filename(principalId, sessionId) {
		const owner = createHash("sha256").update(principalId).digest("hex");
		return join(this.directory, owner, scopedAcpSessionKey(principalId, sessionId) + ".jsonl");
	}
	async read(principalId, sessionId) {
		const filename = this.filename(principalId, sessionId);
		try {
			const info = await stat(filename);
			if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) throw new Error("ACP transcript size limit exceeded");
			return (await readFile(filename, "utf8")).split("\n").filter(Boolean).slice(-120).map((line) => {
				const entry = JSON.parse(line);
				if (typeof entry.id !== "string" || typeof entry.text !== "string" || entry.role !== "user" && entry.role !== "assistant") throw new Error("ACP transcript contains an invalid record");
				return {
					id: entry.id,
					text: entry.text,
					role: entry.role
				};
			});
		} catch (error) {
			if (error?.code === "ENOENT") return [];
			throw error;
		}
	}
	async append(principalId, sessionId, user, assistant) {
		const filename = this.filename(principalId, sessionId);
		const rows = await this.read(principalId, sessionId);
		rows.push({
			id: randomUUID(),
			role: "user",
			text: summary(user)
		});
		if (assistant.trim()) rows.push({
			id: randomUUID(),
			role: "assistant",
			text: summary(assistant)
		});
		await mkdir(dirname(filename), {
			recursive: true,
			mode: 448
		});
		const temp = filename + ".tmp-" + randomUUID();
		try {
			await writeFile(temp, rows.slice(-120).map((row) => JSON.stringify(row)).join("\n") + "\n", {
				encoding: "utf8",
				mode: 384,
				flag: "wx"
			});
			await rename(temp, filename);
		} finally {
			await rm(temp, { force: true });
		}
	}
};
//#endregion
//#region src/acp/builtin-presets.ts
const ANTIGRAVITY_ACP_AGENT = {
	id: "antigravity",
	name: "Google Antigravity",
	command: process.platform === "win32" ? "agy.exe" : "agy",
	args: ["acp"],
	authMode: "oauth-personal",
	compliancePolicy: "human-interactive",
	custom: false
};
const BUILTIN_ACP_PRESETS = [
	ANTIGRAVITY_ACP_AGENT,
	{
		id: "claude-code",
		name: "Claude Code",
		command: "claude-agent-acp",
		args: [],
		authMode: "custom",
		custom: false,
		npmPackage: "@agentclientprotocol/claude-agent-acp",
		installCommand: "npm install -g @agentclientprotocol/claude-agent-acp"
	},
	{
		id: "codex",
		name: "OpenAI Codex",
		command: "codex-acp",
		args: [],
		authMode: "custom",
		custom: false,
		npmPackage: "@agentclientprotocol/codex-acp",
		installCommand: "npm install -g @agentclientprotocol/codex-acp"
	},
	{
		id: "opencode",
		name: "OpenCode",
		command: "opencode",
		args: ["acp"],
		authMode: "custom",
		custom: false,
		npmPackage: "opencode-ai",
		installCommand: "npm install -g opencode-ai"
	}
];
const byId = new Map(BUILTIN_ACP_PRESETS.map((preset) => [preset.id, preset]));
function getAcpPreset(id) {
	return byId.get(id);
}
async function executable(path, platform) {
	try {
		const info = await stat(path);
		if (!info.isFile()) return void 0;
		if (platform !== "win32") await access(path, constants.X_OK);
		return info;
	} catch {
		return;
	}
}
function fingerprint(file, info) {
	return createHash("sha256").update([
		file,
		info.mtimeMs,
		info.size
	].join("\0")).digest("hex");
}
function isChildPath(root, destination) {
	const child = relative(root, destination);
	return Boolean(child) && child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}
function isWindowsNetworkPath(path, platform = process.platform) {
	return platform === "win32" && /^[\\/]{2}(?![?][\\/][a-z]:[\\/])/iu.test(path);
}
async function npmEntry(prefix, preset, args, platform, signal) {
	const packageName = preset.npmPackage;
	if (!packageName || isWindowsNetworkPath(prefix, platform)) return void 0;
	try {
		signal?.throwIfAborted();
		const root = await realpath(join(prefix, "node_modules", packageName));
		if (isWindowsNetworkPath(root, platform)) return void 0;
		signal?.throwIfAborted();
		const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
		if (manifest.name !== packageName) return void 0;
		const entry = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[preset.command];
		if (typeof entry !== "string") return void 0;
		const file = resolve(root, entry);
		if (!isChildPath(root, file)) return void 0;
		const resolved = await realpath(file);
		if (!isChildPath(root, resolved) || isWindowsNetworkPath(resolved, platform)) return void 0;
		signal?.throwIfAborted();
		const format = extname(file).toLowerCase();
		const script = [
			".js",
			".cjs",
			".mjs"
		].includes(format);
		if (!script && format !== ".exe" && format !== "") return void 0;
		const info = await executable(file, script ? "win32" : platform);
		if (!info) return void 0;
		return {
			command: script ? process.execPath : file,
			args: script ? [file, ...args] : args,
			fingerprint: fingerprint(file, info)
		};
	} catch {
		signal?.throwIfAborted();
		return;
	}
}
async function resolveAcpLaunch(agent, options = {}) {
	const platform = options.platform ?? process.platform;
	const { env = process.env, signal } = options;
	const preset = !agent.custom ? getAcpPreset(agent.id) : void 0;
	const command = options.commandOverride?.trim() || agent.command;
	const args = agent.args;
	if (!command || command.includes("\0") || isWindowsNetworkPath(command, platform)) return void 0;
	const pathEntries = (env.PATH ?? env.Path ?? env.path ?? "").split(platform === "win32" ? ";" : ":").map((entry) => entry.trim().replace(/^"(.*)"$/u, "$1")).filter((entry) => entry && isAbsolute(entry) && !isWindowsNetworkPath(entry, platform));
	const explicit = /[\\/]/u.test(command) || isAbsolute(command);
	const directories = explicit ? [dirname(resolve(options.cwd ?? process.cwd(), command))] : [.../* @__PURE__ */ new Set([
		...preset?.id === "antigravity" && env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "agy", "bin")] : [],
		...pathEntries,
		...platform === "win32" && env.APPDATA ? [join(env.APPDATA, "npm")] : []
	])];
	const binary = basename(command);
	const extensions = platform === "win32" && extname(binary) === "" ? [
		".exe",
		".com",
		""
	] : [""];
	for (const directory of directories) {
		if (isWindowsNetworkPath(directory, platform)) continue;
		for (const extension of extensions) {
			signal?.throwIfAborted();
			const fullPath = join(directory, binary + extension);
			if (platform === "win32" && /\.(?:cmd|bat|ps1)$/iu.test(fullPath)) continue;
			const info = await executable(fullPath, platform);
			if (info) {
				const resolvedPath = await realpath(fullPath).catch(() => void 0);
				if (resolvedPath && !isWindowsNetworkPath(resolvedPath, platform) && (platform !== "win32" || !/\.(?:cmd|bat|ps1)$/iu.test(resolvedPath))) return {
					command: resolvedPath,
					args,
					fingerprint: fingerprint(resolvedPath, info)
				};
			}
		}
		if (platform === "win32" && preset?.npmPackage && binary.replace(/\.(?:cmd|bat|ps1)$/iu, "").toLowerCase() === preset.command) {
			const installed = await npmEntry(directory, preset, args, platform, signal) ?? await npmEntry(dirname(directory), preset, args, platform, signal);
			if (installed) return installed;
		}
	}
	if (!explicit && options.managedPrefix && preset?.npmPackage) return npmEntry(options.managedPrefix, preset, args, platform, signal);
}
async function getAcpAuthHint(agentId, env = process.env) {
	if (agentId !== "codex") return void 0;
	if (env.OPENAI_API_KEY?.trim() || env.CODEX_API_KEY?.trim()) return "credentials-present";
	const codexHome = env.CODEX_HOME?.trim() || join(homedir(), ".codex");
	if (isWindowsNetworkPath(codexHome, process.platform)) return void 0;
	try {
		return (await stat(join(codexHome, "auth.json"))).isFile() ? "credentials-present" : void 0;
	} catch {
		return;
	}
}
//#endregion
//#region src/acp/acp-agent-manager.ts
const SAFE_AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/u;
const ACP_PROBE_BUDGET_MS = 2200;
const ACP_QUICK_PROBE_BUDGET_MS = 150;
const ACP_PROBE_CACHE_MS = 5 * 6e4;
async function withinProbeBudget(deadline, work) {
	const remaining = deadline - Date.now();
	const timeout = new AcpClientError("REQUEST_TIMEOUT", "ACP executable discovery timed out");
	if (remaining <= 0) throw timeout;
	const controller = new AbortController();
	let timer;
	try {
		return await Promise.race([new Promise((_, reject) => {
			timer = setTimeout(() => {
				controller.abort(timeout);
				reject(timeout);
			}, remaining);
		}), work(controller.signal)]);
	} finally {
		clearTimeout(timer);
	}
}
function probeTimeout(agentId) {
	return {
		agentId,
		state: "error",
		error: "REQUEST_TIMEOUT"
	};
}
function isProbeTimeout(error) {
	return error instanceof AcpClientError && error.code === "REQUEST_TIMEOUT";
}
var AcpComplianceError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "AcpComplianceError";
	}
};
function requiresInteractiveAcp(agent) {
	return agent.compliancePolicy === "human-interactive" || agent.id === ANTIGRAVITY_ACP_AGENT.id || /(?:^|[\\/])agy(?:\.(?:exe|com|cmd|bat|ps1))?$/iu.test(agent.command) || agent.authMode === "oauth-personal" || agent.authMode === "oauth-business";
}
function assertAcpUsageAllowed(agent, invocationSource) {
	if (requiresInteractiveAcp(agent) && invocationSource !== "human-interactive") throw new AcpComplianceError(`ACP agent "${agent.id}" under ${agent.authMode} is restricted to human-interactive sessions only (Google Antigravity Terms Section 6); blocked invocation source "${invocationSource}".`);
}
function resolveAcpHome(explicitHome) {
	if (explicitHome && explicitHome.trim().length > 0) return explicitHome;
	const envHome = process.env.DSH_HOME;
	if (envHome && envHome.trim().length > 0) return envHome.trim();
	return join(homedir(), ".dsh");
}
async function atomicWriteJson(filePath, payload) {
	await mkdir(dirname(filePath), { recursive: true });
	const temp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 384,
		flag: "wx"
	});
	try {
		await rename(temp, filePath);
	} catch (error) {
		await rm(temp, { force: true });
		throw error;
	}
}
var AcpAgentManager = class {
	ctx;
	acpDir;
	agentsPath;
	sessionsPath;
	launch;
	launchResolver;
	transcripts;
	probes = /* @__PURE__ */ new Map();
	customAgents = /* @__PURE__ */ new Map();
	persistedSessions = /* @__PURE__ */ new Map();
	sessionWrites = Promise.resolve();
	activeSessions = /* @__PURE__ */ new Map();
	startingSessions = /* @__PURE__ */ new Set();
	loading;
	constructor(ctx, deps = {}) {
		this.ctx = ctx;
		this.acpDir = join(resolveAcpHome(deps.dshHome), "acp");
		this.agentsPath = join(this.acpDir, "agents.json");
		this.sessionsPath = join(this.acpDir, "sessions.json");
		this.transcripts = new AcpTranscriptStore(join(this.acpDir, "transcripts"));
		this.launch = deps.launch;
		this.launchResolver = deps.resolveLaunch ?? resolveAcpLaunch;
	}
	ensureLoaded() {
		return this.loading ??= this.load();
	}
	async load() {
		const legacyAgents = /* @__PURE__ */ new Map();
		const rawAgents = await readFile(this.agentsPath, "utf8").catch(() => void 0);
		if (rawAgents) try {
			const parsed = JSON.parse(rawAgents);
			if (parsed.version === 1 && Array.isArray(parsed.agents)) {
				const existingIds = new Set(parsed.agents.map((agent) => agent?.id));
				for (const agent of parsed.agents) if (agent && SAFE_AGENT_ID.test(agent.id) && agent.id !== ANTIGRAVITY_ACP_AGENT.id && typeof agent.command === "string" && Array.isArray(agent.args)) {
					let id = agent.id;
					if (getAcpPreset(id)) {
						id = "custom-" + id;
						for (let suffix = 2; existingIds.has(id); suffix++) id = "custom-" + agent.id + "-" + suffix;
						existingIds.add(id);
						legacyAgents.set(agent.id, id);
					}
					this.customAgents.set(id, {
						...agent,
						id,
						custom: true
					});
				}
			}
		} catch {}
		const rawSessions = await readFile(this.sessionsPath, "utf8").catch(() => void 0);
		if (rawSessions) try {
			const parsed = JSON.parse(rawSessions);
			if (parsed.version === 1 && parsed.sessions) for (const [key, val] of Object.entries(parsed.sessions)) {
				if (!val || typeof val.agentId !== "string" || typeof val.cwd !== "string" || typeof val.acpSessionId !== "string") continue;
				const migratedAgentId = legacyAgents.get(val.agentId);
				this.persistedSessions.set(key, migratedAgentId ? {
					...val,
					agentId: migratedAgentId
				} : val);
			}
		} catch {}
	}
	childPrivacyPolicy() {
		return this.ctx.get?.("desktopPrivacyShield");
	}
	principalId() {
		const scopes = this.ctx.get?.("userScope");
		if (!scopes) return "desktop-profile";
		const current = scopes.currentScope();
		if (scopes.availabilityState() !== "ready" || current && current.source !== "desktop") throw new AcpClientError("SCOPE_UNAVAILABLE", "ACP is available to the current desktop profile only");
		const owner = scopes.localPrincipal().id;
		if (current && current.principalId !== owner) throw new AcpClientError("SCOPE_UNAVAILABLE", "ACP profile scope does not match");
		return owner;
	}
	sessionKey(sessionId) {
		return scopedAcpSessionKey(this.principalId(), sessionId);
	}
	async saveCustomAgents() {
		await atomicWriteJson(this.agentsPath, {
			version: 1,
			agents: [...this.customAgents.values()]
		});
	}
	async saveSessions() {
		await atomicWriteJson(this.sessionsPath, {
			version: 1,
			sessions: Object.fromEntries(this.persistedSessions.entries())
		});
	}
	async listAgents() {
		await this.ensureLoaded();
		return [...BUILTIN_ACP_PRESETS, ...this.customAgents.values()];
	}
	async getAgent(agentId) {
		await this.ensureLoaded();
		const preset = getAcpPreset(agentId);
		if (preset) return preset;
		const custom = this.customAgents.get(agentId);
		if (!custom) throw new AcpClientError("UNKNOWN_AGENT", `unknown ACP agent: ${agentId}`);
		return custom;
	}
	async upsertCustomAgent(agent) {
		await this.ensureLoaded();
		if (!SAFE_AGENT_ID.test(agent.id) || getAcpPreset(agent.id)) throw new AcpClientError("INVALID_AGENT_ID", "invalid or reserved ACP agent id");
		if (!agent.command?.trim()) throw new AcpClientError("INVALID_AGENT_COMMAND", "ACP agent command is required");
		const normalized = {
			id: agent.id,
			name: agent.name?.trim() || agent.id,
			command: agent.command.trim(),
			args: Array.isArray(agent.args) ? agent.args.map(String) : [],
			authMode: agent.authMode ?? "custom",
			custom: true,
			...agent.timeoutMs ? { timeoutMs: agent.timeoutMs } : {}
		};
		this.customAgents.set(normalized.id, normalized);
		this.probes.delete(normalized.id);
		await this.saveCustomAgents();
		return normalized;
	}
	async removeCustomAgent(agentId) {
		await this.ensureLoaded();
		if (!this.customAgents.delete(agentId)) return false;
		this.probes.delete(agentId);
		await this.saveCustomAgents();
		return true;
	}
	listActiveSessions() {
		const principal = this.principalId();
		return [...this.activeSessions.values()].filter((rec) => rec.principalId === principal).map((rec) => rec.info);
	}
	getSessionInfo(sessionId) {
		return this.activeSessions.get(this.sessionKey(sessionId))?.info;
	}
	resolveLaunch(agent, cwd, commandOverride, signal) {
		return this.launchResolver(agent, {
			cwd,
			commandOverride,
			signal,
			managedPrefix: join(this.acpDir, "packages")
		});
	}
	async probeAllAgents(opts = {}) {
		if (opts.deep) this.principalId();
		const deadline = Date.now() + (opts.deep ? ACP_PROBE_BUDGET_MS : ACP_QUICK_PROBE_BUDGET_MS);
		let agents;
		try {
			agents = await withinProbeBudget(deadline, () => this.listAgents());
		} catch (error) {
			if (!isProbeTimeout(error)) throw error;
			return BUILTIN_ACP_PRESETS.map((agent) => probeTimeout(agent.id));
		}
		return Promise.all(agents.map(async (agent) => {
			if (opts.deep) return this.probeResolvedAgent(agent, deadline, { cwd: opts.cwd });
			try {
				const [launch, authHint] = await withinProbeBudget(deadline, (signal) => Promise.all([this.resolveLaunch(agent, opts.cwd, void 0, signal), getAcpAuthHint(agent.id)]));
				return {
					agentId: agent.id,
					state: launch ? "installed" : "not-installed",
					...authHint ? { authHint } : {}
				};
			} catch (error) {
				if (!isProbeTimeout(error)) throw error;
				return probeTimeout(agent.id);
			}
		}));
	}
	async probeAgent(agentId, opts = {}) {
		const deadline = Date.now() + ACP_PROBE_BUDGET_MS;
		this.principalId();
		try {
			const base = await withinProbeBudget(deadline, () => this.getAgent(agentId));
			return await this.probeResolvedAgent(base, deadline, opts);
		} catch (error) {
			if (!isProbeTimeout(error)) throw error;
			return probeTimeout(agentId);
		}
	}
	async probeResolvedAgent(base, deadline, opts) {
		const agentId = base.id;
		if (opts.cwd && isWindowsNetworkPath(opts.cwd)) return {
			agentId,
			state: "error",
			error: "NETWORK_PATH_UNSUPPORTED"
		};
		let launch;
		try {
			launch = await withinProbeBudget(deadline, (signal) => this.resolveLaunch(base, opts.cwd, opts.commandOverride, signal));
		} catch (error) {
			if (!isProbeTimeout(error)) throw error;
			return probeTimeout(agentId);
		}
		const requested = opts.commandOverride?.trim() || base.command;
		const resolved = launch?.command ?? requested;
		if (requiresInteractiveAcp({
			...base,
			command: requested
		}) || requiresInteractiveAcp({
			...base,
			command: resolved
		})) return {
			agentId,
			state: launch ? "installed" : "not-installed"
		};
		if (!launch && !this.launch) return {
			agentId,
			state: "not-installed"
		};
		const fingerprint = JSON.stringify([launch?.fingerprint ?? base.command, opts.cwd]);
		const previous = this.probes.get(agentId);
		if (!opts.force && previous?.fingerprint === fingerprint && previous.expiresAt > Date.now()) return previous.result;
		const result = this.runProbe({
			...base,
			command: resolved,
			args: launch?.args ?? base.args
		}, opts.cwd, deadline);
		this.probes.set(agentId, {
			fingerprint,
			expiresAt: Date.now() + ACP_PROBE_CACHE_MS,
			result
		});
		if ((await result).state !== "ready" && this.probes.get(agentId)?.result === result) this.probes.delete(agentId);
		return result;
	}
	async runProbe(base, cwd, deadline) {
		const client = new AcpClient({
			command: base.command,
			args: base.args,
			cwd: cwd || this.acpDir,
			env: base.env,
			prepareEnvironment: this.childPrivacyPolicy()?.childEnvironment,
			launch: this.launch
		});
		try {
			if (isWindowsNetworkPath(cwd || this.acpDir)) throw new AcpClientError("NETWORK_PATH_UNSUPPORTED", "ACP probe workspace must be local");
			if (!cwd) await withinProbeBudget(deadline, () => mkdir(this.acpDir, { recursive: true }));
			const remaining = () => {
				const available = deadline - Date.now();
				if (available <= 0) throw new AcpClientError("REQUEST_TIMEOUT", "ACP negotiation timed out");
				return available;
			};
			const capabilities = await client.initialize(void 0, {
				fs: {},
				terminal: false
			}, remaining());
			const { configOptions, availableModels } = await client.newSession({
				cwd: cwd || this.acpDir,
				timeoutMs: remaining()
			});
			return {
				agentId: base.id,
				state: "ready",
				capabilities,
				configOptions,
				availableModels
			};
		} catch (error) {
			const state = error instanceof AcpClientError && error.code === "SPAWN_FAILED" ? "not-installed" : error instanceof AcpClientError && error.code === "AUTH_REQUIRED" ? "not-authenticated" : "error";
			return {
				agentId: base.id,
				state,
				...error instanceof AcpClientError ? { error: error.code } : {}
			};
		} finally {
			await client.close();
		}
	}
	async bridgePermission(req, customHandler) {
		if (customHandler) return customHandler(req);
		const approval = this.ctx.get?.("approval");
		if (!approval?.request) return { outcome: { outcome: "cancelled" } };
		const allowOnce = req.options.find((opt) => opt.kind === "allow_once");
		const allowAlways = req.options.find((opt) => opt.kind === "allow_always");
		if (!allowOnce && !allowAlways) return { outcome: { outcome: "cancelled" } };
		try {
			const outcome = await approval.request({
				toolName: req.toolCall?.kind ?? "acp_tool",
				title: req.toolCall?.title ?? "External ACP Agent action requires confirmation"
			});
			const value = typeof outcome === "string" ? outcome : outcome?.outcome;
			const allowOpt = value === "allowed-always" ? allowAlways ?? allowOnce : allowOnce;
			if (allowOpt && (value === "allowed-once" || value === "allowed-always" || value === "allow")) return { outcome: {
				outcome: "selected",
				optionId: allowOpt.optionId
			} };
			return { outcome: { outcome: "cancelled" } };
		} catch {
			return { outcome: { outcome: "cancelled" } };
		}
	}
	async startSession({ agentId, cwd, dshSessionId, resume = false, invocationSource, mcpServers = [], commandOverride, authModeOverride, onPermissionRequest, onFsWriteApprove, allowSensitiveOptions = () => false }) {
		await this.ensureLoaded();
		const principalId = this.principalId();
		const base = await this.getAgent(agentId);
		const requestedAgent = {
			...base,
			command: commandOverride?.trim() || base.command,
			...authModeOverride ? { authMode: authModeOverride } : {}
		};
		assertAcpUsageAllowed(requestedAgent, invocationSource);
		const launch = await this.resolveLaunch(base, cwd, commandOverride);
		if (!launch && !this.launch) throw new AcpClientError("SPAWN_FAILED", "ACP executable is unavailable");
		const agent = {
			...requestedAgent,
			command: launch?.command ?? requestedAgent.command,
			args: launch?.args ?? requestedAgent.args
		};
		assertAcpUsageAllowed(agent, invocationSource);
		const sessionId = dshSessionId || randomUUID();
		const key = scopedAcpSessionKey(principalId, sessionId);
		if (this.startingSessions.has(key)) throw new AcpClientError("SESSION_BUSY", "ACP session setup is already in progress");
		if (this.activeSessions.get(key)?.prompting) throw new AcpClientError("SESSION_BUSY", "ACP session has an active prompt");
		this.startingSessions.add(key);
		const client = new AcpClient({
			command: agent.command,
			args: agent.args,
			cwd,
			env: agent.env,
			prepareEnvironment: this.childPrivacyPolicy()?.childEnvironment,
			timeoutMs: agent.timeoutMs,
			launch: this.launch,
			handlers: {
				onPermissionRequest: (req) => this.bridgePermission(req, onPermissionRequest),
				onFsWriteApprove: onFsWriteApprove ?? (async () => false)
			}
		});
		try {
			if (this.activeSessions.has(key)) await this.closeSession(sessionId);
			const caps = await client.initialize();
			const saved = resume ? this.persistedSessions.get(key) ?? this.persistedSessions.get(sessionId) : void 0;
			const matchingSession = saved?.agentId === agent.id && saved.cwd === cwd;
			const payload = matchingSession && caps.loadSession ? await client.loadSession({
				sessionId: saved.acpSessionId,
				cwd,
				mcpServers
			}).catch((error) => {
				if (error instanceof AcpClientError && error.code === "REMOTE_SESSION_NOT_FOUND") return client.newSession({
					cwd,
					mcpServers
				});
				throw error;
			}) : await client.newSession({
				cwd,
				mcpServers
			});
			const transcript = matchingSession ? await this.transcripts.read(principalId, sessionId) : void 0;
			const info = {
				sessionId,
				acpSessionId: payload.acpSessionId,
				agentId: agent.id,
				cwd,
				currentModelId: payload.currentModelId,
				availableModels: payload.availableModels,
				configOptions: payload.configOptions,
				...transcript?.length ? { transcript } : {}
			};
			const save = this.sessionWrites.then(async () => {
				const previous = this.persistedSessions.get(key);
				this.persistedSessions.set(key, {
					acpSessionId: payload.acpSessionId,
					agentId: agent.id,
					cwd,
					updatedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				try {
					await this.saveSessions();
				} catch (error) {
					if (previous) this.persistedSessions.set(key, previous);
					else this.persistedSessions.delete(key);
					throw error;
				}
			});
			this.sessionWrites = save.catch(() => {});
			await save;
			this.activeSessions.set(key, {
				client,
				agent,
				info,
				principalId,
				prompting: false,
				allowSensitiveOptions
			});
			return info;
		} catch (error) {
			await client.close();
			throw error;
		} finally {
			this.startingSessions.delete(key);
		}
	}
	async setModel(sessionId, modelId) {
		const rec = this.activeSessions.get(this.sessionKey(sessionId));
		if (!rec) throw new AcpClientError("SESSION_NOT_FOUND", `no active ACP session: ${sessionId}`);
		const model = rec.info.configOptions.find((option) => option.category === "model");
		if (model) await this.setConfigOption(sessionId, model.id, modelId);
		else {
			await rec.client.setModel(rec.info.acpSessionId, modelId);
			rec.info = {
				...rec.info,
				currentModelId: modelId
			};
		}
	}
	async setConfigOption(sessionId, configId, value) {
		const rec = this.activeSessions.get(this.sessionKey(sessionId));
		if (!rec) throw new AcpClientError("SESSION_NOT_FOUND", `no active ACP session: ${sessionId}`);
		const declared = rec.info.configOptions.find((option) => option.id === configId);
		if (!declared?.options?.some((option) => option.value === value)) throw new AcpClientError("INVALID_CONFIG_OPTION", "ACP option value is not advertised by the active session");
		if (declared.currentValue === value) return;
		const securityOption = /danger|approv|permission|sandbox|bypass|trust|(?:^|[_-])mode(?:$|[_-])/iu.test(configId);
		const safeCategory = [
			"model",
			"thought_level",
			"speed"
		].includes(declared.category ?? configId);
		const restrictedMode = (declared.category === "mode" || configId === "mode") && [
			"read-only",
			"readonly",
			"plan",
			"ask"
		].includes(value.toLowerCase());
		if (!(safeCategory && !securityOption) && !restrictedMode && !rec.allowSensitiveOptions()) throw new AcpClientError("CONFIG_POLICY_DENIED", "The current desktop session does not permit changing this ACP option");
		const options = await rec.client.updateConfigOption(rec.info.acpSessionId, configId, value);
		this.applyConfigOptions(rec, options ?? rec.info.configOptions.map((option) => option.id === configId ? {
			...option,
			currentValue: value
		} : option));
	}
	applyConfigOptions(rec, configOptions) {
		const model = configOptions.find((option) => option.category === "model");
		rec.info = {
			...rec.info,
			configOptions,
			currentModelId: model?.currentValue ?? rec.info.currentModelId,
			availableModels: model?.options?.map((option) => ({
				id: option.value,
				name: option.name
			})) ?? rec.info.availableModels
		};
	}
	assertPromptAllowed(sessionId, source) {
		const record = this.activeSessions.get(this.sessionKey(sessionId));
		if (record) assertAcpUsageAllowed(record.agent, source);
	}
	async sendPrompt({ sessionId, text, invocationSource, signal, onEvent }) {
		const rec = this.activeSessions.get(this.sessionKey(sessionId));
		if (!rec) throw new AcpClientError("SESSION_NOT_FOUND", `no active ACP session: ${sessionId}`);
		assertAcpUsageAllowed(rec.agent, invocationSource);
		if (rec.prompting) throw new AcpClientError("SESSION_BUSY", "ACP session has an active prompt");
		rec.prompting = true;
		let replyText = "";
		let finishCheckpoint;
		try {
			const checkpoints = this.ctx.get?.("workspaceCheckpoints", false);
			if (checkpoints?.beginWorkspaceMutation) {
				const preparation = new AbortController();
				const preparationSignal = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal;
				rec.preparingPrompt = preparation;
				try {
					finishCheckpoint = await checkpoints.beginWorkspaceMutation({
						sessionId,
						workspacePath: rec.info.cwd,
						signal: preparationSignal
					});
				} catch (error) {
					if (!preparationSignal.aborted) {
						if (error instanceof Error && "code" in error && error.code === "busy") throw new AcpClientError("SESSION_BUSY", "Workspace restoration is running");
						throw error;
					}
				} finally {
					rec.preparingPrompt = void 0;
				}
				if (preparationSignal.aborted) {
					onEvent?.({
						type: "turn_finished",
						stopReason: "cancelled"
					});
					return { stopReason: "cancelled" };
				}
			}
			const result = await rec.client.prompt({
				sessionId: rec.info.acpSessionId,
				text,
				signal,
				onEvent: (event) => {
					if (event.type === "config_option_update") this.applyConfigOptions(rec, event.configOptions);
					if (event.type === "message_delta") replyText = (replyText + event.text).slice(0, 16384);
					onEvent?.(event);
				}
			});
			await this.transcripts.append(rec.principalId, sessionId, text, replyText).catch(() => {
				this.ctx.logger?.warn?.("dsh-desktop-compat: ACP transcript could not be saved");
			});
			return result;
		} finally {
			await finishCheckpoint?.().catch(() => this.ctx.logger?.warn?.("dsh-desktop-compat: workspace checkpoint unavailable"));
			rec.prompting = false;
		}
	}
	cancelSession(sessionId) {
		const rec = this.activeSessions.get(this.sessionKey(sessionId));
		if (!rec) return false;
		if (rec.preparingPrompt) rec.preparingPrompt.abort();
		else rec.client.cancel(rec.info.acpSessionId);
		return true;
	}
	async closeSession(sessionId) {
		const key = this.sessionKey(sessionId);
		const rec = this.activeSessions.get(key);
		if (!rec) return false;
		this.activeSessions.delete(key);
		rec.preparingPrompt?.abort();
		await rec.client.close();
		return true;
	}
	async dispose() {
		const closing = [...this.activeSessions.values()].map((record) => {
			record.preparingPrompt?.abort();
			return record.client.close();
		});
		this.activeSessions.clear();
		await Promise.allSettled(closing);
	}
};
//#endregion
//#region src/acp/interaction-proof.ts
const ACP_GESTURE_PUBLIC_KEY_ENV = "DSH_DESKTOP_ACP_GESTURE_PUBLIC_KEY";
const MAX_PROOF_AGE_MS = 1e4;
const MAX_TRACKED_PROOFS = 4096;
const TOKEN_PARTS = /^([A-Za-z0-9_-]{1,512})[.]([A-Za-z0-9_-]{86})$/u;
const NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function createAcpInteractionVerifier(publicKey, now = Date.now) {
	let key;
	try {
		const candidate = createPublicKey({
			key: Buffer.from(publicKey, "base64"),
			type: "spki",
			format: "der"
		});
		if (candidate.asymmetricKeyType === "ed25519") key = candidate;
	} catch {}
	const used = /* @__PURE__ */ new Map();
	return (operation, requestBody, token) => {
		if (!key || typeof token !== "string") return false;
		const match = TOKEN_PARTS.exec(token);
		if (!match) return false;
		try {
			const bytes = Buffer.from(match[1], "base64url");
			const signature = Buffer.from(match[2], "base64url");
			if (bytes.toString("base64url") !== match[1] || signature.toString("base64url") !== match[2]) return false;
			if (!verify(null, bytes, key, signature)) return false;
			const data = JSON.parse(bytes.toString("utf8"));
			const currentTime = now();
			if (typeof data.issuedAt !== "number" || !Number.isSafeInteger(data.issuedAt) || data.issuedAt > currentTime || data.issuedAt <= currentTime - MAX_PROOF_AGE_MS || data.operation !== operation || typeof data.nonce !== "string" || !NONCE.test(data.nonce) || data.bodyHash !== createHash("sha256").update(requestBody, "utf8").digest("hex")) return false;
			for (const [nonce, expiresAt] of used) if (expiresAt <= currentTime) used.delete(nonce);
			if (used.has(data.nonce) || used.size >= MAX_TRACKED_PROOFS) return false;
			used.set(data.nonce, data.issuedAt + MAX_PROOF_AGE_MS);
			return true;
		} catch {
			return false;
		}
	};
}
//#endregion
//#region src/acp/types.ts
const ACP_API_PREFIX = "/api/dsh-acp";
//#endregion
//#region src/acp/acp-routes.ts
const MAX_BODY_BYTES = 128 * 1024;
const PERMISSION_TIMEOUT_MS = 5 * 6e4;
const LOOPBACK_HOSTS = /* @__PURE__ */ new Set([
	"127.0.0.1",
	"::1",
	"::ffff:127.0.0.1"
]);
async function readJsonBody(request) {
	const chunks = [];
	let total = 0;
	for await (const chunk of request) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buf.length;
		if (total > MAX_BODY_BYTES) throw new Error("request body too large");
		chunks.push(buf);
	}
	const raw = Buffer.concat(chunks, total).toString("utf8");
	if (!raw.trim()) return {
		data: {},
		raw
	};
	const parsed = JSON.parse(raw);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("request body must be a JSON object");
	return {
		data: parsed,
		raw
	};
}
function isAuthorizedRequest(request, peer) {
	const address = request.socket?.remoteAddress;
	if (address !== void 0 && !LOOPBACK_HOSTS.has(address)) return false;
	if (peer?.principal?.kind !== "owner") return false;
	if (request.headers["x-dsh-acp"] !== "1") return false;
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	if (request.headers.origin !== void 0) try {
		if (new URL(request.headers.origin).host !== request.headers.host) return false;
	} catch {
		return false;
	}
	return true;
}
function resolveNativeSession(ctx, conversationId) {
	if (typeof conversationId === "string" && conversationId) try {
		return ctx.sessions?.get(SessionId(conversationId));
	} catch {}
}
async function resolveSessionCwd(rawCwd, nativeCwd) {
	let cwd = nativeCwd;
	if (!cwd && typeof rawCwd === "string") cwd = rawCwd.trim();
	if (!cwd) return homedir();
	if (!isAbsolute(cwd)) throw new AcpClientError("INVALID_PATH", "ACP workspace path must be absolute");
	const explicit = await realpath(cwd);
	if (!(await stat(explicit)).isDirectory()) throw new AcpClientError("INVALID_PATH", "ACP workspace must be a directory");
	return explicit;
}
function probeCwd(rawCwd) {
	if (typeof rawCwd !== "string" || !isAbsolute(rawCwd) || rawCwd.includes("\0")) return void 0;
	return rawCwd;
}
function registerAcpRoutes(ctx, manager) {
	const webServer = ctx.get?.("webServer");
	if (!webServer?.register) return () => {};
	const publicKey = process.env[ACP_GESTURE_PUBLIC_KEY_ENV];
	const verifyInteraction = publicKey === void 0 ? void 0 : createAcpInteractionVerifier(publicKey);
	const invocationSource = (operation, request, raw) => !verifyInteraction || verifyInteraction(operation, raw, request.headers["x-dsh-acp-interaction"]) ? "human-interactive" : "background";
	const activeStreamWriters = /* @__PURE__ */ new Map();
	const pendingPermissions = /* @__PURE__ */ new Map();
	const pendingFsWrites = /* @__PURE__ */ new Map();
	const cancelSessionPermissions = (sessionId) => {
		for (const [permissionId, entry] of pendingPermissions) {
			if (entry.sessionId !== sessionId) continue;
			clearTimeout(entry.timer);
			pendingPermissions.delete(permissionId);
			entry.resolve({ outcome: { outcome: "cancelled" } });
		}
		for (const [permissionId, entry] of pendingFsWrites) {
			if (entry.sessionId !== sessionId) continue;
			clearTimeout(entry.timer);
			pendingFsWrites.delete(permissionId);
			entry.resolve(false);
		}
	};
	const handler = async (request, response, peer) => {
		if (!isAuthorizedRequest(request, peer)) {
			response.writeHead(403).end();
			return;
		}
		const action = new URL(request.url ?? "/", "http://localhost").pathname.slice(12);
		try {
			if (action === "/agents" && request.method === "GET") {
				sendJson(response, 200, {
					agents: await manager.listAgents(),
					probes: await manager.probeAllAgents(),
					activeSessions: manager.listActiveSessions()
				});
				return;
			}
			if (action === "/agents/custom" && request.method === "POST") {
				const { data: body } = await readJsonBody(request);
				sendJson(response, 200, { agent: await manager.upsertCustomAgent({
					id: String(body.id ?? ""),
					name: String(body.name ?? ""),
					command: String(body.command ?? ""),
					args: Array.isArray(body.args) ? body.args.map(String) : [],
					authMode: typeof body.authMode === "string" ? body.authMode : "custom"
				}) });
				return;
			}
			if (action === "/agents/custom" && request.method === "DELETE") {
				const { data: body } = await readJsonBody(request);
				sendJson(response, 200, { removed: await manager.removeCustomAgent(String(body.id ?? "")) });
				return;
			}
			if (request.method !== "POST") {
				response.writeHead(405).end();
				return;
			}
			const { data: body, raw } = await readJsonBody(request);
			if (action === "/probe/all") {
				sendJson(response, 200, { probes: await manager.probeAllAgents({
					deep: body.deep === true,
					cwd: probeCwd(body.cwd)
				}) });
				return;
			}
			if (action === "/probe") {
				const agentId = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : "antigravity";
				sendJson(response, 200, await manager.probeAgent(agentId, {
					cwd: probeCwd(body.cwd),
					commandOverride: agentId === "antigravity" && typeof body.commandOverride === "string" ? body.commandOverride : void 0,
					force: body.force === true
				}));
				return;
			}
			if (action === "/session/start") {
				const agentId = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : "antigravity";
				const requestedSessionId = typeof body.dshSessionId === "string" && body.dshSessionId.trim() ? body.dshSessionId.trim() : randomUUID();
				const sessionKey = manager.sessionKey(requestedSessionId);
				const ownerKey = manager.sessionKey("permissions");
				if (activeStreamWriters.has(sessionKey)) {
					sendJson(response, 409, { error: "an ACP prompt is already running for this session" });
					return;
				}
				cancelSessionPermissions(sessionKey);
				const sessionApprovals = /* @__PURE__ */ new Set();
				const session = resolveNativeSession(ctx, body.conversationId);
				const canPersistApproval = () => {
					const current = resolveNativeSession(ctx, body.conversationId);
					return current === session && isFullAccessUnattendedForSession(ctx, current);
				};
				const onPermissionRequest = (req) => {
					const writer = activeStreamWriters.get(sessionKey);
					if (!writer) return Promise.resolve({ outcome: { outcome: "cancelled" } });
					const allowOnce = req.options.find((option) => option.kind === "allow_once");
					const requestIdentity = allowOnce && req.toolCall?.rawInput !== void 0 ? JSON.stringify(req.toolCall) : void 0;
					const fingerprint = requestIdentity && requestIdentity.length <= MAX_BODY_BYTES ? createHash("sha256").update(requestIdentity).digest("hex") : void 0;
					const persistentOptionsAllowed = canPersistApproval();
					if (persistentOptionsAllowed && fingerprint && allowOnce && sessionApprovals.has(fingerprint)) return Promise.resolve({ outcome: {
						outcome: "selected",
						optionId: allowOnce.optionId
					} });
					const permissionId = randomUUID();
					const permittedOptions = persistentOptionsAllowed ? req.options : req.options.filter((option) => option.kind === "allow_once" || option.kind === "reject_once" || option.kind === "reject_always");
					const sessionOptionId = persistentOptionsAllowed && fingerprint && sessionApprovals.size < 128 ? randomUUID() : void 0;
					const options = sessionOptionId ? [...permittedOptions, {
						optionId: sessionOptionId,
						kind: "allow_session"
					}] : permittedOptions;
					return new Promise((resolvePromise) => {
						const timer = setTimeout(() => {
							pendingPermissions.delete(permissionId);
							resolvePromise({ outcome: { outcome: "cancelled" } });
						}, PERMISSION_TIMEOUT_MS);
						timer.unref();
						pendingPermissions.set(permissionId, {
							sessionId: sessionKey,
							ownerKey,
							options: new Set(options.map((option) => option.optionId)),
							resolve: (decision) => {
								if (decision.outcome.outcome === "selected") {
									const optionId = decision.outcome.optionId;
									if (sessionOptionId && fingerprint && allowOnce && optionId === sessionOptionId) {
										if (canPersistApproval()) sessionApprovals.add(fingerprint);
										resolvePromise({ outcome: {
											outcome: "selected",
											optionId: allowOnce.optionId
										} });
										return;
									}
									if (req.options.some((option) => option.optionId === optionId && option.kind === "allow_always") && !canPersistApproval()) {
										resolvePromise({ outcome: { outcome: "cancelled" } });
										return;
									}
								}
								resolvePromise(decision);
							},
							timer
						});
						writer({
							type: "permission_request",
							permissionId,
							title: req.toolCall?.title,
							kind: req.toolCall?.kind,
							rawInput: req.toolCall?.rawInput,
							options
						});
					});
				};
				const onFsWriteApprove = (path, _content) => {
					const writer = activeStreamWriters.get(sessionKey);
					if (!writer) return Promise.resolve(false);
					const permissionId = randomUUID();
					return new Promise((resolvePromise) => {
						const timer = setTimeout(() => {
							pendingFsWrites.delete(permissionId);
							resolvePromise(false);
						}, PERMISSION_TIMEOUT_MS);
						timer.unref();
						pendingFsWrites.set(permissionId, {
							sessionId: sessionKey,
							ownerKey,
							resolve: resolvePromise,
							timer
						});
						writer({
							type: "permission_request",
							permissionId,
							title: path,
							kind: "fs_write",
							options: [{
								optionId: "allow",
								name: "允许写入",
								kind: "allow_once"
							}, {
								optionId: "deny",
								name: "拒绝",
								kind: "reject_once"
							}]
						});
					});
				};
				const info = await manager.startSession({
					agentId,
					cwd: await resolveSessionCwd(body.cwd, session?.header.cwd),
					dshSessionId: requestedSessionId,
					resume: Boolean(body.resume),
					invocationSource: invocationSource("start", request, raw),
					commandOverride: typeof body.commandOverride === "string" ? body.commandOverride : void 0,
					onPermissionRequest,
					onFsWriteApprove,
					allowSensitiveOptions: canPersistApproval
				});
				if (typeof body.modelId === "string" && body.modelId.trim() && body.modelId.trim() !== info.currentModelId) try {
					await manager.setModel(info.sessionId, body.modelId.trim());
				} catch (error) {
					await manager.closeSession(info.sessionId);
					throw error;
				}
				sendJson(response, 200, { session: manager.getSessionInfo(info.sessionId) ?? info });
				return;
			}
			if (action === "/session/model") {
				const sessionId = String(body.sessionId ?? "").trim();
				const modelId = String(body.modelId ?? "").trim();
				if (!sessionId || !modelId) {
					sendJson(response, 400, { error: "sessionId and modelId are required" });
					return;
				}
				await manager.setModel(sessionId, modelId);
				sendJson(response, 200, {
					ok: true,
					modelId: manager.getSessionInfo(sessionId)?.currentModelId ?? modelId,
					configOptions: manager.getSessionInfo(sessionId)?.configOptions
				});
				return;
			}
			if (action === "/session/config") {
				const sessionId = String(body.sessionId ?? "").trim();
				const configId = String(body.configId ?? "").trim();
				const value = String(body.value ?? "").trim();
				if (!sessionId || !configId || !value) {
					sendJson(response, 400, { error: "sessionId, configId, and value are required" });
					return;
				}
				await manager.setConfigOption(sessionId, configId, value);
				sendJson(response, 200, {
					ok: true,
					configOptions: manager.getSessionInfo(sessionId)?.configOptions
				});
				return;
			}
			if (action === "/session/permission") {
				const permissionId = String(body.permissionId ?? "").trim();
				const optionId = typeof body.optionId === "string" ? body.optionId.trim() : "";
				const cancel = Boolean(body.cancel) || !optionId;
				const ownerKey = manager.sessionKey("permissions");
				const permEntry = pendingPermissions.get(permissionId);
				if (permEntry?.ownerKey === ownerKey) {
					if (!cancel && !permEntry.options.has(optionId)) {
						sendJson(response, 400, { error: "permission option is invalid" });
						return;
					}
					clearTimeout(permEntry.timer);
					pendingPermissions.delete(permissionId);
					permEntry.resolve(cancel ? { outcome: { outcome: "cancelled" } } : { outcome: {
						outcome: "selected",
						optionId
					} });
					sendJson(response, 200, { resolved: true });
					return;
				}
				const writeEntry = pendingFsWrites.get(permissionId);
				if (writeEntry?.ownerKey === ownerKey) {
					clearTimeout(writeEntry.timer);
					pendingFsWrites.delete(permissionId);
					writeEntry.resolve(!cancel && optionId === "allow");
					sendJson(response, 200, { resolved: true });
					return;
				}
				sendJson(response, 404, { error: "permission request not found or expired" });
				return;
			}
			if (action === "/session/prompt") {
				const sessionId = String(body.sessionId ?? "").trim();
				const text = typeof body.text === "string" ? body.text.trim() : "";
				if (!sessionId || !text) {
					sendJson(response, 400, { error: "sessionId and text are required" });
					return;
				}
				const source = invocationSource("prompt", request, raw);
				manager.assertPromptAllowed(sessionId, source);
				const sessionKey = manager.sessionKey(sessionId);
				if (activeStreamWriters.has(sessionKey)) {
					sendJson(response, 409, { error: "an ACP prompt is already running for this session" });
					return;
				}
				response.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive",
					"x-accel-buffering": "no"
				});
				const controller = new AbortController();
				const onResponseClose = () => {
					if (!response.writableEnded) controller.abort();
				};
				response.on?.("close", onResponseClose);
				const writeEvent = (event) => {
					if (response.writableEnded) return;
					response.write(`data: ${JSON.stringify(event)}\n\n`);
				};
				activeStreamWriters.set(sessionKey, writeEvent);
				try {
					await manager.sendPrompt({
						sessionId,
						text,
						invocationSource: source,
						signal: controller.signal,
						onEvent: writeEvent
					});
				} catch (error) {
					writeEvent({
						type: "error",
						message: error instanceof Error ? error.message : String(error),
						...error instanceof AcpClientError ? { code: error.code } : {}
					});
				} finally {
					response.off?.("close", onResponseClose);
					if (activeStreamWriters.get(sessionKey) === writeEvent) activeStreamWriters.delete(sessionKey);
					cancelSessionPermissions(sessionKey);
					if (!response.writableEnded) response.end();
				}
				return;
			}
			if (action === "/session/cancel") {
				const sessionId = String(body.sessionId ?? "").trim();
				cancelSessionPermissions(manager.sessionKey(sessionId));
				sendJson(response, 200, { cancelled: manager.cancelSession(sessionId) });
				return;
			}
			if (action === "/session/close") {
				const sessionId = String(body.sessionId ?? "").trim();
				cancelSessionPermissions(manager.sessionKey(sessionId));
				sendJson(response, 200, { closed: await manager.closeSession(sessionId) });
				return;
			}
			response.writeHead(404).end();
		} catch (error) {
			if (!response.headersSent) sendJson(response, error instanceof AcpComplianceError ? 403 : 400, { error: error instanceof Error ? error.message : String(error) });
			else if (!response.writableEnded) response.end();
		}
	};
	const unregister = webServer.register({
		kind: "prefix",
		path: ACP_API_PREFIX,
		handler
	});
	return () => {
		for (const sessionId of [.../* @__PURE__ */ new Set([...[...pendingPermissions.values()].map((e) => e.sessionId), ...[...pendingFsWrites.values()].map((e) => e.sessionId)])]) cancelSessionPermissions(sessionId);
		activeStreamWriters.clear();
		unregister();
	};
}
const PATCH_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const OWNER = /^[a-z0-9][a-z0-9._/@-]{1,127}$/u;
const TEST_PATH = /^(?:(?:apps|packages)\/[a-z0-9][a-z0-9._-]*\/(?:test|tests)\/|scripts\/)[a-z0-9][a-z0-9._/-]*\.(?:spec|test)\.(?:[cm]?[jt]s|tsx)$/iu;
function nonEmptyString(value, entryId, field, minimumLength = 8) {
	if (typeof value !== "string" || value.trim().length < minimumLength) throw new TypeError(`compat patch ${entryId} has an invalid ${field}`);
	return value;
}
function calendarDate(value, entryId, field) {
	if (typeof value !== "string" || !ISO_DATE.test(value)) throw new TypeError(`compat patch ${entryId} has an invalid ${field} date`);
	const parsed = /* @__PURE__ */ new Date(`${value}T00:00:00.000Z`);
	if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) throw new TypeError(`compat patch ${entryId} has an invalid ${field} date`);
	return parsed;
}
function normalizedVersions(entry) {
	const appliesTo = entry.appliesTo;
	const legacy = entry.applicableVersions;
	const valid = (versions) => Array.isArray(versions) && versions.length > 0 && versions.every((version) => typeof version === "string" && EXACT_VERSION.test(version));
	if (appliesTo !== void 0 && !valid(appliesTo)) throw new TypeError(`compat patch ${entry.id} must use exact appliesTo versions`);
	if (legacy !== void 0 && !valid(legacy)) throw new TypeError(`compat patch ${entry.id} must use exact applicable versions`);
	if (appliesTo === void 0 && legacy === void 0) throw new TypeError(`compat patch ${entry.id} must declare appliesTo versions`);
	if (appliesTo !== void 0 && legacy !== void 0) {
		const canonical = [...appliesTo].sort();
		const legacyNormalized = [...legacy].sort();
		if (canonical.length !== legacyNormalized.length || canonical.some((version, index) => version !== legacyNormalized[index])) throw new TypeError(`compat patch ${entry.id} has conflicting appliesTo and applicableVersions`);
	}
	return Object.freeze([...appliesTo ?? legacy]);
}
function normalizedTests(entry) {
	const tests = entry.tests;
	const legacy = entry.test;
	const valid = (value) => Array.isArray(value) && value.length > 0 && value.every((testPath) => typeof testPath === "string" && TEST_PATH.test(testPath));
	if (tests !== void 0 && !valid(tests)) throw new TypeError(`compat patch ${entry.id} has invalid tests`);
	if (legacy !== void 0 && (typeof legacy !== "string" || !TEST_PATH.test(legacy))) throw new TypeError(`compat patch ${entry.id} has an invalid test`);
	if (tests === void 0 && legacy === void 0) throw new TypeError(`compat patch ${entry.id} must declare tests`);
	if (tests !== void 0 && legacy !== void 0 && !tests.includes(legacy)) throw new TypeError(`compat patch ${entry.id} must include legacy test in tests`);
	return Object.freeze([...tests ?? [legacy]]);
}
function normalizedOwner(entry) {
	if (typeof entry.owner !== "string" || !OWNER.test(entry.owner)) throw new TypeError(`compat patch ${entry.id} has an invalid owner`);
	return entry.owner;
}
function validationPolicy(options) {
	const maxAgeDays = options.maxAgeDays ?? 90;
	if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0 || maxAgeDays > 366) throw new TypeError("compat patch registry maxAgeDays must be an integer from 0 through 366");
	if (options.enforceFreshness === false) return { maxAgeDays };
	return {
		maxAgeDays,
		today: calendarDate(options.today ?? (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), "registry", "today")
	};
}
/**
* Validates and normalizes canonical 3.0 fields plus legacy 2.x aliases.
* Freshness is enforced against the current UTC date unless a caller supplies
* a fixed date or explicitly bypasses it for static package initialization.
* CI supplies a repository-aware test-file predicate through the public schema
* validator.
*/
function validateCompatPatchRegistry(entries, options = {}) {
	if (!Array.isArray(entries) || entries.length === 0) throw new TypeError("compat patch registry must contain at least one entry");
	const policy = validationPolicy(options);
	const ids = /* @__PURE__ */ new Set();
	const normalizedEntries = [];
	for (const entry of entries) {
		if (entry === null || typeof entry !== "object" || !PATCH_ID.test(entry.id)) throw new TypeError("compat patch registry id is invalid");
		if (ids.has(entry.id)) throw new TypeError(`duplicate compat patch id: ${entry.id}`);
		ids.add(entry.id);
		const appliesTo = normalizedVersions(entry);
		const tests = normalizedTests(entry);
		const owner = normalizedOwner(entry);
		const upstreamReference = nonEmptyString(entry.upstreamReference, entry.id, "upstreamReference");
		const removeWhen = nonEmptyString(entry.removeWhen, entry.id, "removeWhen");
		const reason = entry.reason === void 0 ? void 0 : nonEmptyString(entry.reason, entry.id, "reason");
		const lastVerified = calendarDate(entry.lastVerified, entry.id, "lastVerified");
		if (policy.today !== void 0) {
			const ageDays = Math.floor((policy.today.valueOf() - lastVerified.valueOf()) / 864e5);
			if (ageDays < 0 || ageDays > policy.maxAgeDays) throw new TypeError(`compat patch ${entry.id} is stale: lastVerified ${entry.lastVerified} exceeds ${policy.maxAgeDays} days`);
		}
		if (options.testExists !== void 0) {
			for (const testPath of tests) if (!options.testExists(testPath)) throw new TypeError(`compat patch ${entry.id} references missing test: ${testPath}`);
		}
		const normalized = {
			id: entry.id,
			appliesTo,
			applicableVersions: appliesTo,
			upstreamReference,
			owner,
			tests,
			test: tests[0],
			removeWhen,
			lastVerified: entry.lastVerified,
			...reason === void 0 ? {} : { reason }
		};
		normalizedEntries.push(Object.freeze(normalized));
	}
	return Object.freeze(normalizedEntries);
}
const DESKTOP_COMPAT_PATCHES = validateCompatPatchRegistry([
	{
		id: "live-session-title-checkpoint",
		appliesTo: ["0.2.0-rc.2"],
		upstreamReference: "@deepseek-ai/dsh-session session/event and SessionStore.flush; @deepseek-ai/dsh-session-projection-cache write",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/session-title-checkpoint.spec.ts"],
		reason: "Flush the authoritative log before serializing title checkpoints so a cold sidebar can retain an acknowledged rename.",
		removeWhen: "Upstream title changes reliably refresh durable listing checkpoints without a creation/write-behind race.",
		lastVerified: "2026-10-03"
	},
	{
		id: "cold-blank-session-checkpoint",
		appliesTo: ["0.2.0-rc.2"],
		upstreamReference: "@deepseek-ai/dsh-session-projection-cache 0.2.0-rc.2 cachedSnapshot zero-I/O listing and coldSnapshot durable log replay",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/session-checkpoint-recovery.spec.ts"],
		reason: "Refresh stale blank checkpoints from validated durable logs before the sidebar hides restored history.",
		removeWhen: "The upstream session list refreshes stale blank checkpoints before applying workspace visibility filters.",
		lastVerified: "2026-10-01"
	},
	{
		id: "queued-turn-continuation",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-agent 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 agent/status public hook behavior",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/recovery.spec.ts"],
		reason: "Resume a queued user turn after the active turn reaches a terminal status.",
		removeWhen: "The upstream agent loop natively and deterministically resumes queued turns.",
		lastVerified: "2026-09-10"
	},
	{
		id: "cancellation-presentation",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-tools 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 tools/post-execute public hook behavior",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/recovery.spec.ts"],
		reason: "Translate the known object-shaped cancellation result into a stable user-facing message.",
		removeWhen: "The upstream tool runtime returns a stable cancellation presentation contract.",
		lastVerified: "2026-09-10"
	},
	{
		id: "tool-call-arguments-envelope",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-llm 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 llm/stream waterfall plus dsh-tools schema validation",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/tool-call-normalization.spec.ts"],
		reason: "Recover only schema-proven tool argument defects, including a single-key arguments envelope and redundant escalation under an already full-access Desktop Runtime.",
		removeWhen: "The upstream adapter or agent loop normalizes these malformed tool arguments with the same schema and permission guards.",
		lastVerified: "2026-09-10"
	},
	{
		id: "desktop-skin-profile-isolation",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 profile-scoped runtime behavior and Skin Center v2 state isolation",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/skin-state.spec.ts"],
		reason: "Keep Desktop skin selection inside the isolated desktop profile patch.",
		removeWhen: "The upstream skin service exposes a profile-scoped public persistence contract.",
		lastVerified: "2026-09-10"
	},
	{
		id: "tools-capability-request-side",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-llm-pi-ai 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 GenerateOptions tools request path",
		owner: "desktop-platform",
		tests: ["apps/dsh-desktop/test/tools-capability.test.mjs"],
		reason: "Add a route-level auto/native/none request-side tools capability while preserving ordinary chat and stable tool-history failure semantics.",
		removeWhen: "The upstream adapter exposes a request-side tools capability contract with the same route-level behavior.",
		lastVerified: "2026-09-10"
	},
	{
		id: "session-startup-corruption",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-session-persistence-jsonl 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 listArtifacts/readFirstZstdLine invalid frame magic at byte 0",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/session-recovery.spec.ts"],
		reason: "Recover a valid plaintext JSONL artifact mislabeled with the zstd suffix while preserving its original bytes, and isolate only artifacts that remain corrupt.",
		removeWhen: "The upstream JSONL persistence backend isolates an invalid session artifact during metadata enumeration.",
		lastVerified: "2026-09-10"
	},
	{
		id: "transcript-tool-call-balance",
		appliesTo: [
			"0.1.1-rc.1",
			"0.1.5-alpha.1",
			"0.1.5-rc.1"
		],
		upstreamReference: "@deepseek-ai/dsh-agent-loop 0.1.1-rc.1, 0.1.5-alpha.1, and 0.1.5-rc.1 buildRequest interrupted assistant tool_calls transcript projection",
		owner: "desktop-platform",
		tests: ["packages/dsh-desktop-compat/tests/transcript-balance.spec.ts"],
		reason: "Strip trailing incomplete assistant messages with unresponded tool calls from outbound stream requests without mutating disk session logs.",
		removeWhen: "The upstream agent loop strips or repairs interrupted assistant tool calls before assembling outbound LLM messages.",
		lastVerified: "2026-09-10"
	}
], { enforceFreshness: false });
//#endregion
//#region src/index.ts
const name = "desktop-compat";
const inject = [
	"llm",
	"tools",
	"webServer",
	"workspaceRegistry",
	"sessions"
];
/** Install Desktop-only compatibility behavior through public DSH hooks. */
function apply(ctx) {
	new DesktopSkinStateService(ctx);
	const connectorRegistry = new ConnectorRegistryService(ctx);
	connectorRegistry.init().catch((error) => {
		ctx.logger?.warn?.(`dsh-desktop-compat: connector registry init failed: ${error instanceof Error ? error.message : String(error)}`);
	});
	ctx.effect(() => () => connectorRegistry.dispose(), "dsh-desktop-compat: connector registry cleanup");
	ctx.effect(() => registerConnectorRoutes(ctx, connectorRegistry), "dsh-desktop-compat: connector HTTP routes");
	registerWorkOfficePreset(ctx);
	const acpManager = new AcpAgentManager(ctx);
	ctx.effect(() => () => {
		acpManager.dispose();
	}, "dsh-desktop-compat: ACP agent cleanup");
	ctx.effect(() => registerAcpRoutes(ctx, acpManager), "dsh-desktop-compat: ACP HTTP routes");
	installToolCallArgumentNormalization(ctx);
	installTranscriptBalanceGuard(ctx);
	installSessionCheckpointRecovery(ctx);
	installSessionTitleCheckpoint(ctx);
	installControlToolApproval(ctx, { lookupConnectorRisk: (name) => connectorRegistry.matchToolRisk(name) });
	installAgentWslTool(ctx);
	installNingbaiuse(ctx);
	ctx.inject(["attachments", "llm"], installVisualPreview);
	ctx.effect(() => registerDesktopWorkspaceFileOpenRoute(ctx), "dsh-desktop-compat: workspace native-open authority");
	ctx.effect(() => registerDesktopConversationImportRoute(ctx), "dsh-desktop-compat: conversation import authority");
	if (process.env.DSH_DESKTOP_BACKGROUND_AUTOMATION === "1") ctx.inject([
		"agents",
		"agentDefaultModel",
		"sessions",
		"sessionPersistence",
		"sessionQuery",
		"workspaceRegistry"
	], (schedulerCtx) => {
		const runner = createDesktopTaskBoardHostScheduleRunner({
			agents: schedulerCtx.agents,
			defaultModel: schedulerCtx.agentDefaultModel,
			sessions: schedulerCtx.sessions,
			sessionPersistence: schedulerCtx.sessionPersistence,
			sessionQuery: schedulerCtx.sessionQuery,
			workspaceRegistry: schedulerCtx.workspaceRegistry
		});
		return schedulerCtx.provide("taskBoardHostScheduleRunner", runner);
	});
	const scheduleRecovery = createQueueRecoveryScheduler(queueMicrotask, (error) => {
		const detail = error instanceof Error ? error.message : String(error);
		ctx.logger?.warn?.(`dsh-desktop-compat: queued turn recovery failed: ${detail}`);
	});
	ctx.on("agent/status", ({ agent, status }) => {
		scheduleRecovery(agent, status);
	});
	ctx.on("tools/post-execute", async (exec, result, next) => {
		return normalizeCancellationDecision(exec, result, await next());
	});
}
//#endregion
export { ACP_API_PREFIX, ANTIGRAVITY_ACP_AGENT, AcpAgentManager, AcpClient, AcpClientError, AcpComplianceError, BUILTIN_ACP_PRESETS, CONNECTOR_API_PREFIX, ConnectorRegistryService, ConnectorSecretVault, DESKTOP_COMPAT_PATCHES, DESKTOP_CONVERSATION_IMPORT_PATH, DESKTOP_TASK_BOARD_SCHEDULER_OWNERSHIP, DESKTOP_WORKSPACE_FILE_OPEN_TARGET_PATH, DesktopSkinStateService, DesktopSkinStateStore, FRIENDLY_CANCELLED_MESSAGE, SKIN_STATE_END, SKIN_STATE_START, WORK_OFFICE_PRESET_ID, apply, assertAcpUsageAllowed, assertWorkspaceContained, balanceTranscriptMessages, classifyConnectorFailure, connectorToolApprovalDecision, controlToolApprovalDecision, createDesktopConversationImportRoute, createDesktopTaskBoardHostScheduleRunner, createDesktopWorkspaceFileOpenRoute, createQueueRecoveryScheduler, extractToolCallsFromAssistantMessage, importConversationIntoHost, inject, installAgentWslTool, installControlToolApproval, installToolCallArgumentNormalization, installTranscriptBalanceGuard, loadBuiltinCatalog, name, normalizeCancellationDecision, normalizeRedundantSandboxEscalation, normalizeToolCallArgumentStream, normalizeWrappedToolCallArguments, recoverQueuedTurns, registerAcpRoutes, registerConnectorRoutes, registerDesktopConversationImportRoute, registerDesktopWorkspaceFileOpenRoute, registerWorkOfficePreset, resolveConnectorsHome, resolveDesktopWorkspaceFileOpenTarget, validateCompatPatchRegistry };
