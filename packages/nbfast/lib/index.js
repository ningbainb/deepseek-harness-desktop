import "./table-analysis-types-05iBZF30.js";
import { t as delimitedRows } from "./delimited-rows-BuNyuLF0.js";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, extname, isAbsolute, join, matchesGlob, normalize, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { constants, existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ignore from "ignore";
import { Buffer as Buffer$1, isUtf8 } from "node:buffer";
import { isDeepStrictEqual, promisify, stripVTControlCharacters } from "node:util";
import { Worker } from "node:worker_threads";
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
const PACKAGE_ID = "@ningbainb/nbfast";
const ROUTE_PREFIX = "/api/nbfast";
const REQUEST_HEADER = "x-nbfast";
const SETTINGS_FILE = "dsh-fast-ops.settings.json";
const INLINE_BYTE_OPTIONS = [
	8192,
	16384,
	32768,
	65536
];
const TTL_MS_OPTIONS = [
	9e5,
	36e5,
	216e5
];
function defaultSettings() {
	return {
		version: 1,
		enabled: true,
		lazySpecializedTools: true,
		batchingGuidance: true,
		maxInlineBytes: 16384,
		resultCacheTtlMs: 36e5,
		maxCachedRefs: 128,
		denoise: {
			enabled: true,
			git: true,
			test: true,
			build: true
		}
	};
}
function clampInt(value, min, max) {
	const num = Number(value);
	if (!Number.isFinite(num)) return null;
	return Math.max(min, Math.min(max, Math.round(num)));
}
/** Coerce arbitrary settings input into valid clamped FastOpsSettings. */
function normalizeSettings(input) {
	const settings = defaultSettings();
	const problems = [];
	if (input === null || typeof input !== "object") return {
		settings,
		problems
	};
	const raw = input;
	if (raw.denoise !== void 0) if (raw.denoise === null || typeof raw.denoise !== "object" || Array.isArray(raw.denoise)) problems.push("denoise");
	else {
		const values = raw.denoise;
		for (const key of [
			"enabled",
			"git",
			"test",
			"build"
		]) if (typeof values[key] === "boolean") settings.denoise[key] = values[key];
		else if (values[key] !== void 0) problems.push(`denoise.${key}`);
	}
	if (typeof raw.enabled === "boolean") settings.enabled = raw.enabled;
	else if (raw.enabled !== void 0) problems.push("enabled");
	if (typeof raw.lazySpecializedTools === "boolean") settings.lazySpecializedTools = raw.lazySpecializedTools;
	else if (raw.lazySpecializedTools !== void 0) problems.push("lazySpecializedTools");
	if (typeof raw.batchingGuidance === "boolean") settings.batchingGuidance = raw.batchingGuidance;
	else if (raw.batchingGuidance !== void 0) problems.push("batchingGuidance");
	const maxBytes = clampInt(raw.maxInlineBytes, 4096, 65536);
	if (raw.maxInlineBytes !== void 0) if (maxBytes !== null && maxBytes === Number(raw.maxInlineBytes)) settings.maxInlineBytes = maxBytes;
	else if (maxBytes !== null) {
		settings.maxInlineBytes = maxBytes;
		problems.push("maxInlineBytes");
	} else problems.push("maxInlineBytes");
	const ttl = clampInt(raw.resultCacheTtlMs, 6e4, 864e5);
	if (raw.resultCacheTtlMs !== void 0) if (ttl !== null && ttl === Number(raw.resultCacheTtlMs)) settings.resultCacheTtlMs = ttl;
	else if (ttl !== null) {
		settings.resultCacheTtlMs = ttl;
		problems.push("resultCacheTtlMs");
	} else problems.push("resultCacheTtlMs");
	const maxRefs = clampInt(raw.maxCachedRefs, 16, 512);
	if (raw.maxCachedRefs !== void 0) if (maxRefs !== null && maxRefs === Number(raw.maxCachedRefs)) settings.maxCachedRefs = maxRefs;
	else if (maxRefs !== null) {
		settings.maxCachedRefs = maxRefs;
		problems.push("maxCachedRefs");
	} else problems.push("maxCachedRefs");
	return {
		settings,
		problems
	};
}
//#endregion
//#region src/host/private-settings-file.ts
const pending$1 = /* @__PURE__ */ new Map();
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
	const result = (pending$1.get(key) ?? Promise.resolve()).then(() => operation(target));
	const tail = result.then(() => {}, () => {});
	pending$1.set(key, tail);
	return result.finally(() => {
		if (pending$1.get(key) === tail) pending$1.delete(key);
	});
}
/** Read behind pending saves. Path, filesystem, parsing and schema failures use the plugin's defaults. */
async function readPrivateSettingsOrDefault(filename, normalize, defaults) {
	try {
		return await withSettingsFile(filename(), async (target) => {
			const raw = await readFile(target, "utf8");
			return normalize(JSON.parse(raw)).settings;
		});
	} catch {
		return defaults();
	}
}
function updatePrivateSettings(filename, platform, prepare) {
	return withSettingsFile(filename, async (target) => {
		const update = await prepare(target);
		await replacePrivateJson(target, update.settings, platform);
		return update;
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
//#region src/host/settings-store.ts
function settingsFilePath(home = resolveSettingsHome()) {
	return join(home, SETTINGS_FILE);
}
async function readSettings(home = resolveSettingsHome()) {
	return readPrivateSettingsOrDefault(() => settingsFilePath(home), normalizeSettings, defaultSettings);
}
async function writeSettingsAtomic(input, home = resolveSettingsHome(), platform = process.platform) {
	return updatePrivateSettings(settingsFilePath(home), platform, () => normalizeSettings(input));
}
//#endregion
//#region src/core/tool-names.ts
const RESIDENT_TOOLS = [
	"fast_read_files",
	"fast_search",
	"fast_edit_batch",
	"fast_discover"
];
const SPECIALIZED_TOOLS = [
	"fast_stat",
	"fast_diff",
	"fast_replace",
	"fast_read_table",
	"fast_analyze_table",
	"fast_result",
	"fast_outline",
	"fast_ast_search",
	"fast_ast_rewrite",
	"fast_repo_map",
	"fast_find",
	"fast_follow"
];
const ALL_FAST_OPS_TOOLS = [...RESIDENT_TOOLS, ...SPECIALIZED_TOOLS];
//#endregion
//#region src/core/tool-intent.ts
const readHints = [
	["fast_repo_map", /(?:项目|仓库|代码库|工程|目录|代码)的?(?:目录)?(?:结构|架构|布局|地图|概览|树)|(?:梳理|熟悉|了解|分析|介绍|浏览)(?:一下)?(?:这个|当前|整个)?(?:仓库|项目|代码库)(?:$|[，。？！,\s])|\b(?:repo(?:sitory)?|project|codebase|directory|folder)\s+(?:map|structure|layout|tree|overview|architecture)\b/iu],
	["fast_outline", /(?:函数|方法|类|代码|模块|接口|符号)(?:的)?(?:列表|声明|签名|定义|大纲|清单)|(?:列出|有哪些|查看).{0,16}(?:函数|方法|符号)|\b(?:function|class|method|code|symbol|module)s?\s+(?:signatures?|outline|declarations?|definitions?|list)\b|\b(?:list|show)\b.{0,28}\b(?:functions|methods|symbols|classes)\b/iu],
	["fast_stat", /文件(?:的)?(?:大小|行数|属性|元数据|哈希|校验和)|(?:文件|源码).{0,12}多少行|\b(?:file (?:size|metadata|checksum|hash)|line counts?|how many lines)\b/iu],
	["fast_ast_search", /(?:搜索|查找|匹配|检索).{0,24}(?:\bast\b|语法树|语法模式)|(?:\bast\b|语法树).{0,16}(?:搜索|匹配|检索)|\b(?:ast[- ]grep|ast search|syntax pattern|structural search)\b/iu],
	["fast_read_table", /(?:读取|预览|查看|读表|列出|\b(?:read|preview|show|load)\b).{0,60}\b[ct]sv\b|\b[ct]sv\b.{0,32}(?:表头|前.{0,4}行|读取|预览|\b(?:headers?|rows?|preview)\b)/iu]
];
function isAnalysis(text) {
	return /(?:表格|数据表|大表|电子表|[ct]sv|excel|xlsx|parquet|spreadsheet|\btable\b)/iu.test(text) && /分析|汇总|统计|分组|平均|求和|\b(?:analy[sz]e|analysis|aggregate|group by|sum|average|totals?)\b/iu.test(text);
}
function readMatches(text) {
	return readHints.filter(([name, pattern]) => pattern.test(text) && !(name === "fast_read_table" && isAnalysis(text))).map(([name]) => name);
}
function suggestedReads(input) {
	const text = input.slice(0, 2048).replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)|<attachment\b[\s\S]*?(?:<\/attachment>|$)|\[(?:file|office|image) attachment\b[^\]]*\]?/giu, "\n").replace(/^[ \t]*>.*$/gmu, "").trim();
	if (!text || /翻译|\btranslate\b/iu.test(text)) return [];
	const requests = text.split(/[，。！？；,;!?\n]/u).filter((part) => !/不要|别(?:用|看|读|查|列|分析|展示)|无需|不必|不用|禁止|请勿|\b(?:avoid|without|do not|don't|never)\b/iu.test(part));
	const names = new Set(requests.flatMap(readMatches));
	return readHints.map(([name]) => name).filter((name) => names.has(name)).slice(0, 2);
}
function discoverTools(input, list, catalog) {
	const query = input.trim().toLowerCase();
	if (!query) return list ? [...SPECIALIZED_TOOLS] : [];
	if (query === "*" || query === "all") return [...SPECIALIZED_TOOLS];
	if (query.startsWith("select:")) return SPECIALIZED_TOOLS.filter((name) => name === query.slice(7).trim());
	const text = query.slice(0, 2048);
	const tokens = text.split(/[\s,，、;；]+/u).filter(Boolean);
	if (!tokens.length) return [];
	const named = SPECIALIZED_TOOLS.filter((name) => tokens.includes(name));
	if (named.length) return named;
	if (!isAnalysis(text) && (readMatches(text).includes("fast_read_table") || /^(?:read|preview|show|load)\s+(?:a\s+)?table$/u.test(text))) return ["fast_read_table"];
	const matched = SPECIALIZED_TOOLS.filter((name) => {
		const item = catalog[name];
		const searchable = (name + " " + item.description + " " + item.keywords).toLowerCase().replace(/\bfast_/gu, "");
		return tokens.every((word) => word.startsWith("fast_") ? name.startsWith(word) : searchable.includes(word));
	});
	if (matched.length) return matched;
	if (isAnalysis(text)) return ["fast_analyze_table"];
	if (/批量替换|跨文件替换|\bbulk replace\b/u.test(text)) return ["fast_replace"];
	if (/语法树改写|结构化重写|\bast rewrite\b/u.test(text)) return ["fast_ast_rewrite"];
	if (/预览差异|对比修改|\bpreview diff\b/u.test(text)) return ["fast_diff"];
	if (/结果分页|读取缓存|\bpage results\b/u.test(text)) return ["fast_result"];
	return readMatches(text);
}
//#endregion
//#region src/host/safe-child-environment.ts
const systemKeys = new Set("PATH HOME SHELL USER LOGNAME LANG TERM COLORTERM TMPDIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME SYSTEMROOT COMSPEC SYSTEMDRIVE WINDIR TEMP TMP PATHEXT USERPROFILE APPDATA LOCALAPPDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 PSMODULEPATH NUMBER_OF_PROCESSORS OS PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 HOMEDRIVE HOMEPATH".split(" "));
function isUnauthenticatedProxy(value) {
	try {
		const url = new URL(value);
		return !!url.hostname && !url.username && !url.password;
	} catch {
		return false;
	}
}
/** Minimal standalone child environment when the host has no privacy service. */
function safeChildEnvironment(explicit = {}, parent = process.env) {
	return {
		...Object.fromEntries(Object.entries(parent).filter(([key, value]) => {
			if (value === void 0) return false;
			const upper = key.toUpperCase();
			const systemKey = process.platform === "win32" ? upper : key;
			return systemKeys.has(systemKey) || /^LC_[A-Z_]+$/u.test(systemKey) || upper === "NO_PROXY" || /^(?:HTTP|HTTPS|ALL)_PROXY$/u.test(upper) && isUnauthenticatedProxy(value);
		})),
		...explicit
	};
}
//#endregion
//#region src/host/workspace-path.ts
function isInside(baseDir, candidate) {
	const rel = relative(baseDir, candidate);
	return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../");
}
function nearestExistingRealpath(path) {
	let cursor = path;
	while (!existsSync(cursor)) {
		const parent = dirname(cursor);
		if (parent === cursor) break;
		cursor = parent;
	}
	return existsSync(cursor) ? realpathSync(cursor) : cursor;
}
/** Resolve a user-supplied path strictly within `rootDir`, blocking traversals and symlink escapes. */
function resolveSafeWorkspacePath(rootDir, relPath = ".") {
	if (typeof relPath !== "string" || relPath.includes("\0")) return {
		ok: false,
		error: "invalid-path"
	};
	const rootResolved = resolve(rootDir);
	let rootReal = rootResolved;
	try {
		rootReal = realpathSync(rootResolved);
	} catch {}
	const target = resolve(rootResolved, relPath.trim() === "" ? "." : relPath);
	if (!isInside(rootResolved, target)) return {
		ok: false,
		error: "path-outside-workspace"
	};
	const targetAncestorReal = nearestExistingRealpath(target);
	if (!isInside(rootReal, targetAncestorReal)) return {
		ok: false,
		error: "symlink-outside-workspace"
	};
	return {
		ok: true,
		absolutePath: target,
		relativePath: relative(rootResolved, target).replaceAll("\\", "/") || "."
	};
}
function sha256Hex(content) {
	return createHash("sha256").update(content).digest("hex");
}
function isLikelyBinary(buf) {
	const sampleLen = Math.min(buf.byteLength, 4096);
	for (let i = 0; i < sampleLen; i++) if (buf[i] === 0) return true;
	return false;
}
//#endregion
//#region src/host/code-files.ts
const OMIT_DIRECTORIES = /* @__PURE__ */ new Set([
	".git",
	".hg",
	".svn",
	".pnpm-store",
	"node_modules",
	".venv",
	"dist",
	"lib",
	".next",
	"target",
	"coverage"
]);
const MAX_CODE_BYTES = 1024 * 1024;
const MAX_SCAN_ENTRIES = 2e4;
const MAX_SCAN_DEPTH = 32;
function protectedPath(path) {
	return path.split("/").some((segment) => {
		const name = segment.toLowerCase();
		return OMIT_DIRECTORIES.has(name) || process.platform === "win32" && name.includes(":") || /^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.pypirc$|\.git-credentials$|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$))/u.test(name) || /\.(?:pem|key|pfx|p12|jks|kdbx)$/u.test(name) || /^(?:credentials|secrets|service[-_]account)(?:[._-]|$)/u.test(name);
	});
}
async function ignoreScope(root, path, onSkip) {
	const name = path === "." ? ".gitignore" : `${path}/.gitignore`;
	const prefix = path === "." ? "" : `${path}/`;
	const matcher = ignore({ ignorecase: process.platform === "win32" });
	try {
		if (!(await lstat(join(root, name))).isFile()) return void 0;
		const file = await readWorkspaceCodeFile(root, name, 65536);
		if (file) return {
			prefix,
			matcher: matcher.add(file.text)
		};
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
	}
	onSkip?.(name, "unreadable-ignore");
	return {
		prefix,
		matcher: matcher.add("*")
	};
}
function isIgnored(path, scopes) {
	let ignored = false;
	for (const { prefix, matcher } of scopes) {
		if (!path.startsWith(prefix)) continue;
		const status = matcher.test(path.slice(prefix.length));
		if (status.ignored || status.unignored) ignored = status.ignored;
	}
	return ignored;
}
async function selectCodeFiles(root, selection, maxFiles, signal, options = {}) {
	const input = selection.path ?? ".";
	const globs = selection.include ?? [];
	const isGlob = !options.literalPath && /[*?[\]{}]/u.test(input);
	const base = resolveSafeWorkspacePath(root, isGlob ? "." : input);
	if (!base.ok) return {
		paths: [],
		bounded: false,
		error: base.error
	};
	if (protectedPath(base.relativePath)) return {
		paths: [],
		bounded: false,
		error: "protected-path"
	};
	if (globs.some((glob) => typeof glob !== "string" || glob.length > 200) || !options.literalPath && input.length > 512 || globs.length > 32) return {
		paths: [],
		bounded: false,
		error: "invalid-glob"
	};
	const patterns = globs.map((glob) => glob.replaceAll("\\", "/").replace(/^\.\//u, ""));
	const positives = patterns.filter((glob) => !glob.startsWith("!"));
	const negatives = patterns.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1));
	const includes = (path) => (!isGlob || matchesGlob(path, input)) && (positives.length === 0 || positives.some((glob) => matchesGlob(path, glob))) && !negatives.some((glob) => matchesGlob(path, glob));
	const paths = [];
	const scopes = [];
	let visited = 0;
	let bounded = false;
	async function walk(path, parents, depth) {
		signal?.throwIfAborted();
		if (depth > MAX_SCAN_DEPTH) {
			options.onSkip?.(path, "depth-limit");
			bounded = true;
			return;
		}
		const local = await ignoreScope(root, path, options.onSkip);
		const rules = local ? [...parents, local] : parents;
		const children = await readdir(join(root, path), { withFileTypes: true }).catch(() => {
			options.onSkip?.(path, "read-failed");
			return [];
		});
		children.sort((a, b) => a.name.localeCompare(b.name));
		for (const child of children) {
			if (++visited > MAX_SCAN_ENTRIES || paths.length >= maxFiles) {
				options.onSkip?.(path, paths.length >= maxFiles ? "file-limit" : "entry-limit");
				bounded = true;
				return;
			}
			const relative = path === "." ? child.name : `${path}/${child.name}`;
			if (child.isSymbolicLink() || protectedPath(relative) || child.name === ".gitignore" || options.includeHidden === false && child.name.startsWith(".")) continue;
			const directory = child.isDirectory();
			if (isIgnored(directory ? `${relative}/` : relative, rules)) continue;
			if (directory) await walk(relative, rules, depth + 1);
			else if (child.isFile() && includes(relative)) paths.push(relative);
		}
	}
	const entry = await lstat(base.absolutePath).catch(() => void 0);
	if (!entry || entry.isSymbolicLink()) return {
		paths,
		bounded,
		error: "not-found"
	};
	if (options.requireFile && !entry.isFile()) return {
		paths,
		bounded,
		error: "not-a-file"
	};
	if (options.literalPath && !entry.isFile() && !entry.isDirectory()) return {
		paths,
		bounded,
		error: "unsupported-file-type"
	};
	const pieces = base.relativePath === "." ? [] : base.relativePath.split("/");
	for (let i = 0; i < pieces.length; i++) {
		const local = await ignoreScope(root, pieces.slice(0, i).join("/") || ".", options.onSkip);
		if (local) scopes.push(local);
		const path = pieces.slice(0, i + 1).join("/");
		if (options.literalPath && i < pieces.length - 1) {
			const ancestor = await lstat(join(root, path)).catch(() => void 0);
			if (!ancestor?.isDirectory() || ancestor.isSymbolicLink()) return {
				paths,
				bounded,
				error: "not-found"
			};
		}
		if (isIgnored(i < pieces.length - 1 || entry.isDirectory() ? `${path}/` : path, scopes)) return {
			paths,
			bounded,
			error: "ignored-path"
		};
	}
	if (entry.isFile() && includes(base.relativePath)) paths.push(base.relativePath);
	if (entry.isDirectory()) await walk(base.relativePath, scopes, pieces.length);
	return {
		paths,
		bounded
	};
}
async function readWorkspaceCodeFile(root, path, maxBytes = MAX_CODE_BYTES) {
	const resolved = resolveSafeWorkspacePath(root, path);
	if (!resolved.ok) return void 0;
	const file = await lstat(resolved.absolutePath).catch(() => void 0);
	if (!file?.isFile() || file.size > maxBytes) return void 0;
	const handle = await open(resolved.absolutePath, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW)).catch(() => void 0);
	if (!handle) return void 0;
	try {
		const current = await handle.stat();
		if (!current.isFile() || current.dev !== file.dev || current.ino !== file.ino || current.size > maxBytes) return void 0;
		const buf = Buffer.allocUnsafe(current.size + 1);
		let length = 0;
		while (length < buf.length) {
			const { bytesRead } = await handle.read(buf, length, buf.length - length, length);
			if (!bytesRead) break;
			length += bytesRead;
		}
		if (length !== current.size) return void 0;
		const bytes = buf.subarray(0, length);
		if (isLikelyBinary(bytes)) return void 0;
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true
		}).decode(bytes);
		let revision;
		return {
			path: resolved.relativePath,
			absolutePath: resolved.absolutePath,
			byteLength: length,
			get revision() {
				return revision ??= sha256Hex(text);
			},
			mode: current.mode & 511,
			text
		};
	} catch {
		return;
	} finally {
		await handle.close();
	}
}
//#endregion
//#region src/host/ast-outline.ts
const LANGUAGES = {
	".ts": "TypeScript",
	".mts": "TypeScript",
	".cts": "TypeScript",
	".tsx": "Tsx",
	".js": "JavaScript",
	".mjs": "JavaScript",
	".cjs": "JavaScript",
	".jsx": "Tsx",
	".html": "Html",
	".htm": "Html",
	".css": "Css",
	".c": "c",
	".h": "c",
	".cc": "cpp",
	".cxx": "cpp",
	".cpp": "cpp",
	".hpp": "cpp",
	".hh": "cpp",
	".cs": "csharp",
	".go": "go",
	".java": "java",
	".json": "json",
	".py": "python",
	".rs": "rust"
};
function languageFor(path) {
	return LANGUAGES[extname(path).toLowerCase()];
}
const BUILTIN_LANGUAGES = /* @__PURE__ */ new Set([
	"TypeScript",
	"Tsx",
	"JavaScript",
	"Html",
	"Css"
]);
const GRAMMARS = {
	c: "@ast-grep/lang-c",
	cpp: "@ast-grep/lang-cpp",
	csharp: "@ast-grep/lang-csharp",
	go: "@ast-grep/lang-go",
	java: "@ast-grep/lang-java",
	json: "@ast-grep/lang-json",
	python: "@ast-grep/lang-python",
	rust: "@ast-grep/lang-rust"
};
let nativeCore;
let nativeApi;
function loadNativeCore() {
	nativeCore ??= import("@ast-grep/napi").catch(() => void 0);
	return nativeCore;
}
async function isNativeAstAvailable() {
	return await loadNativeCore() !== void 0;
}
function preflightDynamicRegistration(registrations, environment) {
	const entry = pathToFileURL(createRequire(import.meta.url).resolve("@ast-grep/napi")).href;
	const script = ["const napi = await import(process.argv[1])", "napi.registerDynamicLanguage(JSON.parse(process.argv[2]))"].join("\n");
	const env = {
		...environment,
		...process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}
	};
	delete env.NODE_OPTIONS;
	return new Promise((resolve) => {
		execFile(process.execPath, [
			"--input-type=module",
			"-e",
			script,
			entry,
			JSON.stringify(registrations)
		], {
			cwd: tmpdir(),
			env,
			windowsHide: true,
			timeout: 3e3,
			maxBuffer: 32 * 1024
		}, (error) => resolve(error === null));
	});
}
function loadSyntaxApi(environment = safeChildEnvironment()) {
	nativeApi ??= loadNativeCore().then(async (api) => {
		if (!api) return void 0;
		const results = await Promise.allSettled(Object.entries(GRAMMARS).map(async ([language, pkg]) => {
			const { default: registration } = await import(pkg);
			const libraryPath = registration.libraryPath.replace(/(^|[\\/])([^\\/]+\.asar)(?=[\\/])/u, "$1$2.unpacked");
			if (!existsSync(libraryPath)) return void 0;
			return [language, {
				...registration,
				libraryPath
			}];
		}));
		const registrations = Object.fromEntries(results.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : []));
		let dynamicEnabled = false;
		if (Object.keys(registrations).length > 0 && await preflightDynamicRegistration(registrations, environment).catch(() => false)) try {
			api.registerDynamicLanguage(registrations);
			dynamicEnabled = true;
		} catch {}
		return {
			parse: api.parse,
			supports: (language) => BUILTIN_LANGUAGES.has(language) || dynamicEnabled && Object.hasOwn(registrations, language)
		};
	});
	return nativeApi;
}
const DECLARATIONS = /* @__PURE__ */ new Map([
	["abstract_class_declaration", "class"],
	["class_declaration", "class"],
	["class_definition", "class"],
	["interface_declaration", "interface"],
	["type_alias_declaration", "type"],
	["function_declaration", "function"],
	["generator_function_declaration", "function"],
	["function_signature", "function"],
	["function_definition", "function"],
	["function_item", "function"],
	["method_declaration", "method"],
	["method_definition", "method"],
	["method_signature", "method"],
	["abstract_method_signature", "method"],
	["enum_declaration", "enum"],
	["internal_module", "namespace"],
	["namespace_definition", "namespace"],
	["namespace_declaration", "namespace"],
	["struct_item", "struct"],
	["struct_specifier", "struct"],
	["type_spec", "type"],
	["record_declaration", "record"],
	["class_specifier", "class"],
	["trait_item", "interface"],
	["variable_declarator", "variable"],
	["const_item", "variable"],
	["property_signature", "property"],
	["public_field_definition", "property"],
	["element", "element"],
	["self_closing_tag", "element"],
	["rule_set", "selector"],
	["pair", "key"]
]);
function compactSignature(text) {
	const concise = text.replace(/\s+/gu, " ").trim();
	return concise.length <= 240 ? concise : concise.slice(0, 237).replace(/[\uD800-\uDBFF]$/u, "") + "...";
}
function getNativeSymbols(root, source, max) {
	const symbols = [];
	function visit(node, level, parentKind) {
		if (symbols.length >= max || level > 12) return;
		const kind = DECLARATIONS.get(node.kind());
		if (!kind) {
			if ([
				"program",
				"document",
				"module",
				"source_file",
				"translation_unit",
				"compilation_unit",
				"object",
				"stylesheet",
				"export_statement",
				"lexical_declaration",
				"variable_declaration",
				"declaration_list",
				"decorated_definition",
				"type_declaration",
				"const_declaration",
				"impl_item"
			].includes(node.kind())) for (const child of node.children()) visit(child, level, parentKind);
			return;
		}
		const tag = kind === "element" ? node.kind() === "self_closing_tag" ? node : node.children().find((child) => ["start_tag", "self_closing_tag"].includes(child.kind())) : void 0;
		let name = node.field("name") ?? (kind === "key" ? node.field("key") : void 0) ?? tag?.children().find((child) => child.kind() === "tag_name") ?? (kind === "selector" ? node.children().find((child) => child.kind() === "selectors") : void 0);
		let declarator = node.field("declarator");
		for (let i = 0; !name && declarator && i < 8; i++) if ([
			"identifier",
			"field_identifier",
			"qualified_identifier"
		].includes(declarator.kind())) name = declarator;
		else declarator = declarator.field("declarator");
		if (!name) return;
		const range = node.range();
		const parent = node.parent();
		const declaration = kind === "variable" && parent ? parent : node;
		const exported = declaration.parent()?.kind() === "export_statement";
		const body = node.field("body") ?? (kind === "selector" ? node.children().find((child) => child.kind() === "block") : void 0);
		const value = [
			"variable",
			"property",
			"type",
			"key"
		].includes(kind) ? node.field("value") : null;
		const endIndex = body?.range().start.index ?? value?.range().start.index ?? range.end.index;
		let header = kind === "key" ? name.text() : tag ? `<${name.text()}>` : source.slice(range.start.index, endIndex).replace(/\s*=\s*$/u, "");
		if (value && ["arrow_function", "function_expression"].includes(value.kind())) {
			const start = value.range().start.index;
			const body = value.field("body");
			if (body) header += ` = ${source.slice(start, body.range().start.index).trimEnd()}`;
		}
		if (node.kind() === "variable_declarator") {
			const declarationKind = declaration.children()[0]?.text();
			header = `${declarationKind === "let" || declarationKind === "var" ? declarationKind : "const"} ${header}`;
		}
		const visibility = /^\s*(private|protected|public)\s/u.exec(header)?.[1];
		symbols.push({
			name: name.text().slice(0, 120),
			kind: node.kind() === "function_definition" && parentKind === "class" ? "method" : kind,
			signature: compactSignature(exported ? `export ${header}` : header),
			visibility: exported ? "exported" : name.text().startsWith("#") || visibility === "private" ? "private" : visibility === "protected" ? "protected" : visibility === "public" || level > 0 ? "public" : "local",
			startLine: range.start.line + 1,
			endLine: range.end.line + 1,
			level
		});
		if (body && [
			"class",
			"interface",
			"namespace",
			"struct",
			"record"
		].includes(kind)) for (const child of body.children()) visit(child, level + 1, kind);
		if (kind === "element" && tag?.kind() === "start_tag") for (const child of node.children()) visit(child, level + 1);
		if (kind === "key" && value?.kind() === "object") for (const child of value.children()) visit(child, level + 1);
	}
	visit(root, 0);
	return symbols;
}
function getTextSymbols(text, max) {
	const symbols = [];
	const lines = text.split(/\r?\n/u);
	const declaration = /^(\s*)(?:(export|public|private|protected)\s+)?(?:default\s+)?(?:abstract\s+|async\s+)?(class|interface|enum|struct|record|namespace|type|trait|impl|function|def|func|fn|const|let|var)\s+([$A-Za-z_][\w$]*)/u;
	for (let line = 0; line < lines.length && symbols.length < max; line++) {
		const match = declaration.exec(lines[line]);
		if (!match) continue;
		const [, indent, modifier, kind, name] = match;
		let signature = lines[line].split("{", 1)[0];
		if ([
			"const",
			"let",
			"var"
		].includes(kind)) signature = signature.split("=", 1)[0];
		symbols.push({
			name,
			kind,
			signature: compactSignature(signature),
			visibility: modifier === "export" ? "exported" : modifier === "public" || modifier === "private" || modifier === "protected" ? modifier : "local",
			startLine: line + 1,
			endLine: line + 1,
			level: Math.min(12, Math.floor(indent.replaceAll("	", "  ").length / 2))
		});
	}
	return symbols;
}
function outlineSource(path, text, api, max) {
	const language = languageFor(path);
	if (api && language && api.supports(language)) try {
		return {
			parser: "ast",
			symbols: getNativeSymbols(api.parse(language, text).root(), text, max)
		};
	} catch {}
	return {
		parser: "fallback",
		symbols: getTextSymbols(text, max)
	};
}
async function outlineWorkspace(root, params, signal, environment) {
	const { paths, bounded, error } = await selectCodeFiles(root, params, 40, signal);
	if (error) return {
		ok: false,
		error
	};
	const api = await loadSyntaxApi(environment);
	let remaining = Math.max(1, Math.min(200, params.maxSymbols ?? 120));
	const files = [];
	for (const path of paths) {
		signal?.throwIfAborted();
		const file = await readWorkspaceCodeFile(root, path);
		if (!file) continue;
		const outline = outlineSource(path, file.text, api, remaining);
		files.push({
			path,
			revision: file.revision,
			...outline
		});
		remaining -= outline.symbols.length;
		if (remaining <= 0) break;
	}
	return {
		ok: true,
		files,
		bounded: bounded || remaining <= 0
	};
}
//#endregion
//#region src/host/workspace-writes.ts
const pending = /* @__PURE__ */ new Map();
function writeKey(path) {
	let absolute = resolve(path);
	try {
		absolute = realpathSync.native(absolute);
	} catch {}
	return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
/** Reserve all paths together so batches that share a target observe each other in invocation order. */
async function withWorkspaceWrite(targets, write) {
	const keys = new Set(targets.map(writeKey));
	const predecessors = new Set([...keys].map((key) => pending.get(key)));
	const run = Promise.allSettled(predecessors).then(write);
	for (const key of keys) pending.set(key, run);
	try {
		return await run;
	} finally {
		for (const key of keys) if (pending.get(key) === run) pending.delete(key);
	}
}
//#endregion
//#region src/host/file-ops.ts
const DEFAULT_IGNORED_DIRS = /* @__PURE__ */ new Set([
	".git",
	"node_modules",
	"dist",
	"lib",
	".next",
	"target"
]);
function isFileRevision(value) {
	return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}
const LINE_INDEX_STRIDE = 256;
function indexReadSnapshot(bytes) {
	const checkpoints = [0];
	let totalLines = 1;
	for (let offset = 0; offset < bytes.length; offset++) {
		if (bytes[offset] !== 10) continue;
		if (totalLines % LINE_INDEX_STRIDE === 0) checkpoints.push(offset + 1);
		totalLines++;
	}
	return {
		bytes,
		checkpoints,
		totalLines,
		revision: sha256Hex(bytes)
	};
}
async function readRangeSnapshot(path, maxFileBytes, signal) {
	const bytes = maxFileBytes === void 0 ? await readFile(path, { signal }) : await readBoundedFile(path, maxFileBytes, signal, true);
	if (!Buffer.isBuffer(bytes)) return bytes;
	const error = isLikelyBinary(bytes) ? "binary-file" : !isUtf8(bytes) ? "invalid-utf8" : void 0;
	if (!error) return indexReadSnapshot(bytes);
	let revision;
	return {
		error,
		get revision() {
			return revision ??= sha256Hex(bytes);
		}
	};
}
/** Seek from the closest indexed line, without allocating strings for unrequested lines. */
function lineByteOffset(file, lineIndex) {
	if (lineIndex >= file.totalLines) return file.bytes.length;
	const block = Math.floor(lineIndex / LINE_INDEX_STRIDE);
	let offset = file.checkpoints[block] ?? 0;
	for (let line = block * LINE_INDEX_STRIDE; line < lineIndex; line++) offset = file.bytes.indexOf(10, offset) + 1;
	return offset;
}
async function readFilesBatch(rootDir, files, options = {}) {
	const capped = files.slice(0, 32);
	const resolvedPaths = /* @__PURE__ */ new Map();
	const snapshots = /* @__PURE__ */ new Map();
	const results = await Promise.all(capped.map(async (item) => {
		let resolved = resolvedPaths.get(item.path);
		if (!resolved) {
			resolved = resolveSafeWorkspacePath(rootDir, item.path);
			resolvedPaths.set(item.path, resolved);
		}
		if (!resolved.ok) return {
			path: item.path,
			error: resolved.error
		};
		if (item.expectedRevision !== void 0 && !isFileRevision(item.expectedRevision)) return {
			path: resolved.relativePath,
			error: "invalid-expected-revision"
		};
		try {
			let snapshot = snapshots.get(resolved.absolutePath);
			if (!snapshot) {
				snapshot = readRangeSnapshot(resolved.absolutePath, options.maxFileBytes, options.signal);
				snapshots.set(resolved.absolutePath, snapshot);
			}
			const file = await snapshot;
			if (!("revision" in file)) return {
				path: resolved.relativePath,
				error: file.error
			};
			if (item.expectedRevision !== void 0 && item.expectedRevision !== file.revision) return {
				path: resolved.relativePath,
				error: "revision-mismatch",
				currentRevision: file.revision
			};
			if ("error" in file) return {
				path: resolved.relativePath,
				error: file.error
			};
			const offset = Math.max(1, Math.floor(item.offset ?? 1));
			const limit = Math.max(1, Math.min(2e3, Math.floor(item.limit ?? 200)));
			const startIdx = Math.min(file.totalLines, offset - 1);
			const endIdx = Math.min(file.totalLines, startIdx + limit);
			let endByte = lineByteOffset(file, endIdx);
			if (endIdx < file.totalLines) {
				endByte--;
				if (file.bytes[endByte - 1] === 13) endByte--;
			}
			const text = file.bytes.toString("utf8", lineByteOffset(file, startIdx), endByte);
			return {
				path: resolved.relativePath,
				revision: file.revision,
				totalLines: file.totalLines,
				startLine: startIdx + 1,
				endLine: endIdx,
				nextOffset: endIdx < file.totalLines ? endIdx + 1 : null,
				truncated: endIdx < file.totalLines,
				content: item.preserveLineEndings ? text : text.replaceAll("\r\n", "\n")
			};
		} catch (error) {
			options.signal?.throwIfAborted();
			return {
				path: resolved.relativePath,
				error: error?.code === "ENOENT" ? "not-found" : "read-failed"
			};
		}
	}));
	if (!options.cache || !options.sessionId) return {
		items: results,
		spilled: false
	};
	const maxInlineBytes = options.maxInlineBytes ?? 16384;
	const serializedBytes = Buffer.byteLength(JSON.stringify(results), "utf8");
	if (serializedBytes > maxInlineBytes) {
		const ref = options.cache.tryPut({
			sessionId: options.sessionId,
			principalId: options.principalId,
			producerTool: "fast_read_files",
			items: results,
			ttlMs: options.ttlMs ?? 36e5,
			preview: `fast_read_files: ${results.length} files (${serializedBytes} bytes) spilled to cache`
		});
		return {
			items: results.map(({ content: _omit, ...summary }) => ({
				...summary,
				truncated: true
			})),
			...ref ? {
				ref,
				spilled: true
			} : {
				error: "result-exceeds-cache-capacity",
				spilled: false
			}
		};
	}
	return {
		items: results,
		spilled: false
	};
}
function globToRegExp(glob) {
	let out = "^";
	let i = 0;
	const normalized = glob.replaceAll("\\", "/").replace(/^\.\//u, "");
	while (i < normalized.length) {
		const ch = normalized[i];
		if (ch === "*") {
			if (normalized[i + 1] === "*") {
				if (normalized[i + 2] === "/") {
					out += "(?:.*/)?";
					i += 3;
					continue;
				}
				out += ".*";
				i += 2;
				continue;
			}
			out += "[^/]*";
			i += 1;
			continue;
		}
		if (ch === "?") {
			out += "[^/]";
			i += 1;
			continue;
		}
		out += ch.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
		i += 1;
	}
	out += "$";
	return new RegExp(out, "u");
}
function compileGlobMatcher(patterns) {
	if (!patterns || patterns.length === 0) return () => true;
	const positives = [];
	const negatives = [];
	for (const raw of patterns) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		if (trimmed.startsWith("!")) negatives.push(globToRegExp(trimmed.slice(1)));
		else positives.push(globToRegExp(trimmed));
	}
	return (relPath) => {
		if (negatives.some((re) => re.test(relPath))) return false;
		return positives.length === 0 || positives.some((re) => re.test(relPath));
	};
}
var ScanCoverage = class {
	reasons = /* @__PURE__ */ new Set();
	skippedPaths = [];
	skippedCount = 0;
	skip(path, reason) {
		this.reasons.add(reason);
		this.skippedCount++;
		if (this.skippedPaths.length < 16) this.skippedPaths.push({
			path,
			reason
		});
	}
	summary(maxExampleBytes) {
		return this.reasons.size === 0 ? { complete: true } : {
			complete: false,
			truncationReasons: [...this.reasons],
			skippedCount: this.skippedCount,
			skippedPaths: maxExampleBytes === void 0 ? this.skippedPaths : rowsWithinBudget(this.skippedPaths, maxExampleBytes)
		};
	}
};
async function discoverFiles(rootDir, base, includeHidden, maxFiles, requireSingleFile = false, signal) {
	const files = [];
	const coverage = new ScanCoverage();
	async function walk(directory) {
		signal?.throwIfAborted();
		let entries;
		try {
			entries = await readdir(join(rootDir, directory), { withFileTypes: true });
		} catch {
			coverage.skip(directory, "read-failed");
			return;
		}
		signal?.throwIfAborted();
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (coverage.reasons.has("file-limit")) return;
			if (entry.isSymbolicLink() || !includeHidden && entry.name.startsWith(".")) continue;
			const path = directory === "." ? entry.name : directory + "/" + entry.name;
			if (entry.isDirectory() && !DEFAULT_IGNORED_DIRS.has(entry.name)) await walk(path);
			if (entry.isFile()) {
				if (files.length === maxFiles) {
					coverage.reasons.add("file-limit");
					return;
				}
				files.push(path);
			}
		}
	}
	try {
		const info = await stat(join(rootDir, base));
		if (requireSingleFile && !info.isFile()) return { error: "revision-requires-single-file" };
		if (info.isDirectory()) await walk(base);
		else if (info.isFile()) files.push(base);
		else return { error: "unsupported-file-type" };
	} catch (error) {
		signal?.throwIfAborted();
		return { error: error.code === "ENOENT" ? "not-found" : "read-failed" };
	}
	return {
		files,
		coverage
	};
}
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
async function readBoundedFile(absolute, maxBytes, signal, strictPath = false) {
	signal?.throwIfAborted();
	const handle = await open(absolute, constants.O_RDONLY | (strictPath && process.platform !== "win32" ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0));
	try {
		const info = await handle.stat({ bigint: true });
		if (!info.isFile()) return { error: "unsupported-file-type" };
		if (info.size > maxBytes) return { error: "file-size-limit" };
		if (strictPath) {
			if (relative(absolute, await realpath(absolute)) !== "") return { error: "file-changed" };
			const named = await lstat(absolute, { bigint: true });
			if (!named.isFile() || named.dev !== info.dev || named.ino !== info.ino) return { error: "file-changed" };
		}
		const size = Number(info.size);
		const bytes = Buffer.allocUnsafe(size + 1);
		let used = 0;
		while (used < bytes.length) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(bytes, used, bytes.length - used, null);
			if (bytesRead === 0) break;
			used += bytesRead;
		}
		if (used !== size) return { error: "file-changed" };
		return bytes.subarray(0, used);
	} finally {
		await handle.close();
	}
}
async function readScanFile(absolute, path, coverage, signal, strictPath = false) {
	try {
		const snapshot = await readBoundedFile(absolute, MAX_SCAN_FILE_BYTES, signal, strictPath);
		if (!Buffer.isBuffer(snapshot)) {
			coverage.skip(path, snapshot.error);
			return;
		}
		if (isLikelyBinary(snapshot)) return;
		if (!isUtf8(snapshot)) {
			coverage.skip(path, "invalid-utf8");
			return;
		}
		return snapshot;
	} catch {
		signal?.throwIfAborted();
		coverage.skip(path, "read-failed");
		return;
	}
}
function rowsWithinBudget(rows, budget) {
	let bytes = 2;
	const preview = [];
	for (const row of rows) {
		bytes += Buffer.byteLength(JSON.stringify(row)) + (preview.length > 0 ? 1 : 0);
		if (bytes > budget) break;
		preview.push(row);
	}
	return preview;
}
function previewWithinBudget(rows, maxRows, maxBytes) {
	return rowsWithinBudget(rows.slice(0, maxRows), Math.max(512, maxBytes));
}
const MAX_CONTEXT_LINES_AROUND_MATCH = 5;
const MAX_CONTEXT_BLOCK_LINES = 16;
const MAX_CONTEXT_LINE_LENGTH = 240;
/** Keep the selected hit in view while reporting offsets in the original line. */
function matchExcerpt(line, hit) {
	const width = MAX_CONTEXT_LINE_LENGTH;
	const column = hit.index + 1;
	const endColumn = column + hit[0].length;
	const padding = Math.max(0, Math.floor((width - hit[0].length) / 2));
	let start = Math.max(0, Math.min(hit.index - padding, line.length - width));
	let end = Math.min(line.length, start + width);
	if (start > 0 && line.codePointAt(start - 1) > 65535) start++;
	if (end < line.length && line.codePointAt(end - 1) > 65535) end--;
	return {
		text: line.slice(start, end),
		column,
		endColumn,
		textStartColumn: start + 1,
		truncated: start !== 0 || end !== line.length
	};
}
function collectSearchContext(path, revision, lines, matchLines, radius) {
	const ranges = [];
	for (const line of matchLines) {
		const start = Math.max(1, line - radius);
		const end = Math.min(lines.length, line + radius);
		const previous = ranges.at(-1);
		if (previous && start <= previous.end + 1) {
			previous.end = Math.max(previous.end, end);
			previous.hits.push(line);
		} else ranges.push({
			start,
			end,
			hits: [line]
		});
	}
	const context = [];
	for (const range of ranges) for (let startLine = range.start; startLine <= range.end; startLine += MAX_CONTEXT_BLOCK_LINES) {
		const endLine = Math.min(range.end, startLine + MAX_CONTEXT_BLOCK_LINES - 1);
		const original = lines.slice(startLine - 1, endLine);
		let truncated = false;
		const excerpt = original.map((line) => {
			if (line.length <= MAX_CONTEXT_LINE_LENGTH) return line;
			truncated = true;
			return line.slice(0, MAX_CONTEXT_LINE_LENGTH).replace(/[\uD800-\uDBFF]$/u, "") + "…";
		});
		context.push({
			path,
			revision,
			startLine,
			endLine,
			matchLines: range.hits.filter((line) => line >= startLine && line <= endLine),
			lines: excerpt,
			truncated
		});
	}
	return context;
}
function countMatchingLines(source, regex) {
	let firstLine = 0;
	let firstStart = 0;
	let firstEnd = 0;
	let matchingLines = 0;
	let start = 0;
	for (let line = 1;; line++) {
		const newline = source.indexOf("\n", start);
		let end = newline < 0 ? source.length : newline;
		if (newline >= 0 && source.charCodeAt(end - 1) === 13) end--;
		if (regex.test(source.slice(start, end))) {
			if (matchingLines === 0) {
				firstLine = line;
				firstStart = start;
				firstEnd = end;
			}
			matchingLines++;
		}
		if (newline < 0) return {
			firstLine,
			matchingLines,
			firstStart,
			firstEnd
		};
		start = newline + 1;
	}
}
async function scanFileOverview(rootDir, files, regex, coverage, page, options, findPage = false) {
	const items = [];
	let hit;
	let filesMatched = 0;
	let totalMatches = 0;
	for (const path of files.sort()) {
		options.signal?.throwIfAborted();
		const snapshot = await readScanFile(join(rootDir, path), path, coverage, options.signal, findPage);
		options.signal?.throwIfAborted();
		if (!snapshot) continue;
		const source = snapshot.toString("utf8");
		const { firstLine, matchingLines, firstStart, firstEnd } = countMatchingLines(source, regex);
		if (!matchingLines) continue;
		if (filesMatched >= page.offset && items.length < page.limit) {
			const revision = sha256Hex(snapshot);
			items.push({
				path,
				firstLine,
				matchingLines,
				revision
			});
			if (findPage && page.offset === 0 && totalMatches === 0 && matchingLines === 1) {
				const line = source.slice(firstStart, firstEnd);
				const match = regex.exec(line);
				if (match) hit = {
					path,
					line: firstLine,
					revision,
					...matchExcerpt(line, match)
				};
			}
		}
		filesMatched++;
		totalMatches += matchingLines;
	}
	return {
		items,
		filesMatched,
		totalMatches,
		hit: totalMatches === 1 ? hit : void 0
	};
}
function searchFilePage(items, offset, totalFiles, options) {
	const next = offset + items.length;
	const result = {
		ok: true,
		items,
		nextOffset: next < totalFiles ? next : null,
		spilled: false
	};
	const maxInlineBytes = options.maxInlineBytes ?? 16384;
	const serializedBytes = Buffer.byteLength(JSON.stringify(items));
	if (serializedBytes <= maxInlineBytes || !items.length) return result;
	if (options.cache && options.sessionId) {
		const ref = options.cache.tryPut({
			sessionId: options.sessionId,
			principalId: options.principalId,
			ttlMs: options.ttlMs ?? 36e5,
			producerTool: "fast_search",
			items,
			preview: `fast_search: ${items.length} files from offset ${offset}`
		});
		if (!ref) return {
			ok: false,
			error: "result-exceeds-cache-capacity",
			items: []
		};
		options.onPageSpill?.(serializedBytes);
		return {
			...result,
			items: previewWithinBudget(items, 15, maxInlineBytes),
			ref,
			refOffset: offset,
			spilled: true
		};
	}
	const preview = previewWithinBudget(items, items.length, maxInlineBytes);
	if (!preview.length) return {
		ok: false,
		error: "row-exceeds-max-bytes",
		items: []
	};
	const nextOffset = offset + preview.length;
	return {
		...result,
		items: preview,
		nextOffset: nextOffset < totalFiles ? nextOffset : null
	};
}
function compileSearchPattern(query, literal, caseSensitive) {
	if (!query) return { error: "pattern-required" };
	try {
		const escaped = literal ? query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&") : query;
		return { regex: new RegExp(escaped, caseSensitive ? "u" : "iu") };
	} catch {
		return { error: "invalid-regex" };
	}
}
/** A unique line answers the query directly. Broader queries disclose files and retain only their page for follow-up. */
async function findWorkspace(rootDir, params, options = {}) {
	options.signal?.throwIfAborted();
	if (typeof params.pattern !== "string" || !params.pattern.length) return {
		ok: false,
		error: "pattern-required"
	};
	if (params.pattern.length > 1e3) return {
		ok: false,
		error: "pattern-too-long"
	};
	const literal = params.literal ?? true;
	const caseSensitive = params.caseSensitive === true;
	const compiled = compileSearchPattern(params.pattern, literal, caseSensitive);
	if ("error" in compiled) return {
		ok: false,
		error: compiled.error
	};
	if (params.offset !== void 0 && (!Number.isSafeInteger(params.offset) || params.offset < 0) || params.limit !== void 0 && (!Number.isSafeInteger(params.limit) || params.limit < 1)) return {
		ok: false,
		error: "invalid-search-page"
	};
	const offset = params.offset ?? 0;
	const limit = Math.min(48, params.limit ?? 48);
	let workspace;
	try {
		workspace = await realpath(rootDir);
	} catch (error) {
		return {
			ok: false,
			error: error.code === "ENOENT" ? "not-found" : "read-failed"
		};
	}
	const scanCoverage = new ScanCoverage();
	const scan = await selectCodeFiles(workspace, params, 8e3, options.signal, {
		literalPath: true,
		includeHidden: params.includeHidden === true,
		onSkip: (path, reason) => scanCoverage.skip(path, reason)
	});
	options.signal?.throwIfAborted();
	if (scan.error) return {
		ok: false,
		error: scan.error
	};
	const { items, filesMatched, totalMatches, hit } = await scanFileOverview(workspace, scan.paths, compiled.regex, scanCoverage, {
		offset,
		limit
	}, options, true);
	const budget = Math.min(8192, options.maxInlineBytes ?? 4096);
	const coverage = scanCoverage.summary(Math.min(512, budget));
	if (coverage.complete && hit) {
		const direct = {
			ok: true,
			hit
		};
		if (Buffer.byteLength(JSON.stringify(direct)) <= budget) return direct;
	}
	const files = rowsWithinBudget(items.map(({ path, matchingLines, firstLine }) => [
		path,
		matchingLines,
		firstLine
	]), budget);
	const next = offset + files.length;
	const page = {
		ok: true,
		files,
		filesMatched,
		totalMatches,
		nextOffset: next < filesMatched ? next : null,
		...coverage
	};
	if (!items.length) return page;
	if (!files.length) return {
		ok: false,
		error: "row-exceeds-max-bytes"
	};
	if (!options.cache || !options.sessionId) return {
		ok: false,
		error: "search-reference-unavailable"
	};
	const ref = options.cache.tryPutFind({
		sessionId: options.sessionId,
		principalId: options.principalId,
		ttlMs: options.ttlMs ?? 36e5,
		rootDir: workspace,
		pattern: params.pattern,
		literal,
		caseSensitive,
		items: items.slice(0, files.length)
	});
	if (!ref) return {
		ok: false,
		error: "result-exceeds-cache-capacity"
	};
	return {
		...page,
		refId: ref.refId
	};
}
async function searchWorkspace(rootDir, params, options = {}) {
	options.signal?.throwIfAborted();
	if (params.view !== void 0) {
		if (params.view !== "files" && params.view !== "matches") return {
			ok: false,
			error: "invalid-search-view",
			items: []
		};
		if (params.mode !== "grep") return {
			ok: false,
			error: "view-requires-grep",
			items: []
		};
	}
	const base = resolveSafeWorkspacePath(rootDir, params.path ?? ".");
	if (!base.ok) return {
		ok: false,
		error: base.error,
		items: []
	};
	const pin = params.expectedRevision;
	if (pin !== void 0) {
		if (!isFileRevision(pin)) return {
			ok: false,
			error: "invalid-expected-revision",
			items: []
		};
		if (params.mode !== "grep" || !params.path || params.view !== void 0 && params.view !== "matches") return {
			ok: false,
			error: "revision-requires-single-file",
			items: []
		};
	}
	const matcher = compileGlobMatcher(params.include);
	const scan = await discoverFiles(rootDir, base.relativePath, params.includeHidden === true, 8e3, pin !== void 0, options.signal);
	if ("error" in scan) return {
		ok: false,
		error: scan.error,
		items: []
	};
	options.signal?.throwIfAborted();
	const { files, coverage } = scan;
	const eligible = files.filter(matcher);
	if (pin !== void 0 && !eligible.length) return {
		ok: false,
		error: "revision-path-excluded",
		items: []
	};
	const offset = Math.max(0, Math.floor(params.offset ?? 0));
	const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 80)));
	if (params.mode === "glob") {
		const page = searchFilePage(eligible.slice(offset, offset + limit).map((path) => ({ path })), offset, eligible.length, options);
		if (!page.ok) return page;
		return {
			...page,
			mode: "glob",
			totalMatches: eligible.length,
			filesMatched: eligible.length,
			...coverage.summary()
		};
	}
	const compiled = compileSearchPattern(params.pattern ?? "", params.literal, params.caseSensitive);
	if ("error" in compiled) return {
		ok: false,
		error: compiled.error,
		items: []
	};
	const { regex } = compiled;
	if (params.view === "files") {
		const scan = await scanFileOverview(rootDir, eligible, regex, coverage, {
			offset,
			limit
		}, options);
		const page = searchFilePage(scan.items, offset, scan.filesMatched, options);
		if (!page.ok) return page;
		return {
			...page,
			mode: "grep",
			view: "files",
			filesMatched: scan.filesMatched,
			totalMatches: scan.totalMatches,
			...coverage.summary()
		};
	}
	const matches = [];
	const context = [];
	const requestedContext = params.contextLines ?? 0;
	const radius = Number.isFinite(requestedContext) ? Math.max(0, Math.min(MAX_CONTEXT_LINES_AROUND_MATCH, Math.floor(requestedContext))) : 0;
	const matchedFiles = /* @__PURE__ */ new Set();
	const windowSize = options.matchPageOnly ? limit : 2e3;
	const windowStart = options.matchPageOnly ? offset : Math.floor(offset / windowSize) * windowSize;
	let totalMatches = 0;
	let moreMatches = false;
	for (const relPath of eligible) {
		options.signal?.throwIfAborted();
		const buf = await readScanFile(join(rootDir, relPath), relPath, coverage, options.signal, options.matchPageOnly);
		options.signal?.throwIfAborted();
		if (!buf) {
			if (pin !== void 0) return {
				ok: false,
				path: relPath,
				error: coverage.skippedPaths[0]?.reason ?? "binary-file",
				items: []
			};
			continue;
		}
		if (pin !== void 0) {
			const currentRevision = sha256Hex(buf);
			if (currentRevision !== pin) return {
				ok: false,
				path: relPath,
				error: "revision-mismatch",
				currentRevision,
				items: []
			};
		}
		const lines = buf.toString("utf8").split(/\r?\n/u);
		const pagedMatchLines = [];
		for (let idx = 0; idx < lines.length; idx++) {
			const line = lines[idx];
			const hit = params.view === "matches" ? regex.exec(line) : null;
			if (params.view === "matches" ? !hit : !regex.test(line)) continue;
			if (matches.length === windowSize) {
				moreMatches = true;
				coverage.reasons.add("match-limit");
				break;
			}
			matchedFiles.add(relPath);
			const index = totalMatches++;
			if (index < windowStart) continue;
			if (radius > 0 && index >= offset && index < offset + limit) pagedMatchLines.push(idx + 1);
			if (hit) matches.push({
				path: relPath,
				line: idx + 1,
				...matchExcerpt(line, hit)
			});
			else {
				const text = line.length > 240 ? line.slice(0, 240).replace(/[\uD800-\uDBFF]$/u, "") + "..." : line;
				matches.push({
					path: relPath,
					line: idx + 1,
					text
				});
			}
		}
		if (pagedMatchLines.length > 0) context.push(...collectSearchContext(relPath, pin ?? sha256Hex(buf), lines, pagedMatchLines, radius));
		if (moreMatches) break;
	}
	const pageStart = offset - windowStart;
	const paged = matches.slice(pageStart, pageStart + limit);
	const serializedBytes = Buffer.byteLength(JSON.stringify(paged), "utf8");
	const maxInlineBytes = options.maxInlineBytes ?? 16384;
	let ref;
	let contextRef;
	if (options.cache && options.sessionId) {
		const scope = {
			sessionId: options.sessionId,
			principalId: options.principalId,
			producerTool: "fast_search",
			ttlMs: options.ttlMs ?? 36e5
		};
		const contextInput = context.length > 0 && (serializedBytes > maxInlineBytes || serializedBytes + Buffer.byteLength(JSON.stringify(context), "utf8") > maxInlineBytes) ? {
			...scope,
			items: context,
			preview: `fast_search: ${context.length} context excerpts for the requested match page`
		} : void 0;
		if (serializedBytes > maxInlineBytes) {
			const matchInput = {
				...scope,
				items: matches,
				preview: `fast_search: ${matches.length} matches from offset ${windowStart}`
			};
			const stored = contextInput ? options.cache.tryPutPair(matchInput, contextInput) : [options.cache.tryPut(matchInput)];
			if (!stored?.[0]) return {
				ok: false,
				error: "result-exceeds-cache-capacity",
				items: []
			};
			ref = stored[0];
			contextRef = stored[1];
		} else if (contextInput) {
			contextRef = options.cache.tryPut(contextInput);
			if (!contextRef) return {
				ok: false,
				error: "result-exceeds-cache-capacity",
				items: []
			};
		}
		if (ref || contextRef) options.onPageSpill?.(serializedBytes + (contextRef?.totalBytes ?? 0));
	}
	const contextOutput = radius === 0 ? {} : contextRef ? { contextRef } : { context };
	const matchView = params.view === "matches" ? { view: "matches" } : {};
	if (ref) return {
		ok: true,
		mode: "grep",
		totalMatches,
		filesMatched: matchedFiles.size,
		...coverage.summary(),
		items: previewWithinBudget(paged, 15, maxInlineBytes),
		nextOffset: moreMatches ? totalMatches : null,
		refOffset: windowStart,
		ref,
		...matchView,
		...contextOutput,
		spilled: true
	};
	return {
		ok: true,
		mode: "grep",
		totalMatches,
		filesMatched: matchedFiles.size,
		...coverage.summary(),
		items: paged,
		nextOffset: moreMatches || offset + paged.length < totalMatches ? offset + paged.length : null,
		...matchView,
		...contextOutput,
		spilled: contextRef !== void 0
	};
}
async function stageFileReplacement(targetPath, content, expectedRevision, checkWrite) {
	let mode;
	try {
		mode = (await stat(targetPath)).mode & 511;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		if (expectedRevision !== void 0) return {
			ok: false,
			error: "not-found"
		};
		await mkdir(dirname(targetPath), { recursive: true });
	}
	const temporary = join(dirname(targetPath), ".nbfast-" + randomUUID() + ".tmp");
	const denied = checkWrite?.();
	if (denied) return {
		ok: false,
		error: denied
	};
	const handle = await open(temporary, "wx", mode);
	let published = false;
	try {
		try {
			await handle.writeFile(content, "utf8");
			if (mode !== void 0 && process.platform !== "win32") await handle.chmod(mode);
		} finally {
			await handle.close();
		}
		if (expectedRevision !== void 0) {
			let bytes;
			try {
				bytes = await readFile(targetPath);
			} catch (error) {
				if (error.code === "ENOENT") return {
					ok: false,
					error: "not-found"
				};
				throw error;
			}
			const currentRevision = sha256Hex(bytes);
			if (currentRevision !== expectedRevision) return {
				ok: false,
				error: "revision-mismatch",
				currentRevision
			};
		}
		const denied = checkWrite?.();
		if (denied) return {
			ok: false,
			error: denied
		};
		await rename(temporary, targetPath);
		published = true;
	} finally {
		if (!published) await rm(temporary, { force: true });
	}
}
function buildCompactDiff(beforeText, afterText, path) {
	const a = beforeText.split(/\r?\n/u);
	const b = afterText.split(/\r?\n/u);
	let prefix = 0;
	while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
	let suffix = 0;
	while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
	const output = [`--- ${path}`, `+++ ${path}`];
	if (prefix === a.length && a.length === b.length) {
		output.push(beforeText === afterText ? "(no changes)" : "(line endings changed)");
		return output.join("\n");
	}
	const appendHunk = (start, beforeEnd, afterEnd) => {
		const beforeStart = beforeEnd === start ? start : start + 1;
		const afterStart = afterEnd === start ? start : start + 1;
		output.push(`@@ -${beforeStart},${beforeEnd - start} +${afterStart},${afterEnd - start} @@`);
		for (let i = start; i < beforeEnd; i++) output.push("- " + a[i]);
		for (let i = start; i < afterEnd; i++) output.push("+ " + b[i]);
	};
	const end = a.length - suffix;
	if (a.length !== b.length) appendHunk(prefix, end, b.length - suffix);
	else {
		let i = prefix;
		while (i < end) {
			const start = i;
			while (i < end && a[i] !== b[i]) i++;
			if (i > start) appendHunk(start, i, i);
			while (i < end && a[i] === b[i]) i++;
		}
	}
	return output.join("\n");
}
async function editFilesBatch(rootDir, params, checkWrite) {
	const resolved = resolveSafeWorkspacePath(rootDir, params.path);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	const edit = () => editCurrentFile(rootDir, params, checkWrite);
	return params.dryRun ? edit() : withWorkspaceWrite([resolved.absolutePath], edit);
}
async function editCurrentFile(rootDir, params, checkWrite) {
	const resolved = resolveSafeWorkspacePath(rootDir, params.path);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	if (!/^[a-f0-9]{64}$/u.test(params.expectedRevision)) return {
		ok: false,
		error: "invalid-expected-revision"
	};
	if (!Array.isArray(params.edits) || params.edits.length === 0 || params.edits.length > 100) return {
		ok: false,
		error: "invalid-edits-count"
	};
	let buf;
	try {
		buf = await readFile(resolved.absolutePath);
	} catch {
		return {
			ok: false,
			error: "not-found"
		};
	}
	if (isLikelyBinary(buf)) return {
		ok: false,
		error: "binary-file"
	};
	const currentRevision = sha256Hex(buf);
	if (currentRevision !== params.expectedRevision) return {
		ok: false,
		error: "revision-mismatch",
		currentRevision
	};
	if (!isUtf8(buf)) return {
		ok: false,
		error: "invalid-utf8"
	};
	const original = buf.toString("utf8");
	const spans = [];
	for (let i = 0; i < params.edits.length; i++) {
		const edit = params.edits[i];
		if (!edit.oldText) return {
			ok: false,
			error: `edit[${i}]-empty-oldText`
		};
		const first = original.indexOf(edit.oldText);
		if (first < 0) return {
			ok: false,
			error: `edit[${i}]-not-found`
		};
		if (original.indexOf(edit.oldText, first + 1) >= 0) return {
			ok: false,
			error: `edit[${i}]-not-unique`
		};
		spans.push({
			start: first,
			end: first + edit.oldText.length,
			newText: edit.newText
		});
	}
	spans.sort((a, b) => a.start - b.start);
	for (let i = 1; i < spans.length; i++) if (spans[i].start < spans[i - 1].end) return {
		ok: false,
		error: "overlapping-edits"
	};
	let updated = "";
	let cursor = 0;
	for (const span of spans) {
		updated += original.slice(cursor, span.start) + span.newText;
		cursor = span.end;
	}
	updated += original.slice(cursor);
	const newRevision = sha256Hex(Buffer.from(updated, "utf8"));
	if (params.dryRun) return {
		ok: true,
		dryRun: true,
		path: resolved.relativePath,
		previousRevision: currentRevision,
		nextRevision: newRevision,
		appliedEdits: spans.length,
		diff: buildCompactDiff(original, updated, resolved.relativePath)
	};
	const conflict = await stageFileReplacement(resolved.absolutePath, updated, currentRevision, checkWrite);
	if (conflict) return { ...conflict };
	return {
		ok: true,
		dryRun: false,
		path: resolved.relativePath,
		previousRevision: currentRevision,
		revision: newRevision,
		appliedEdits: spans.length
	};
}
async function statFile(rootDir, relPath) {
	const resolved = resolveSafeWorkspacePath(rootDir, relPath);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	try {
		const st = await stat(resolved.absolutePath);
		if (st.isDirectory()) return {
			ok: true,
			exists: true,
			path: resolved.relativePath,
			kind: "directory",
			bytes: 0,
			mtimeMs: st.mtimeMs
		};
		if (!st.isFile()) return {
			ok: true,
			exists: true,
			path: resolved.relativePath,
			kind: "other",
			bytes: st.size,
			mtimeMs: st.mtimeMs
		};
		const file = await open(resolved.absolutePath, "r");
		try {
			const metadata = await file.stat();
			const hash = createHash("sha256");
			const chunk = Buffer.allocUnsafe(128 * 1024);
			let bytes = 0;
			let lines = 1;
			let binary = false;
			while (bytes < metadata.size) {
				const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, metadata.size - bytes), null);
				if (!bytesRead) break;
				const block = chunk.subarray(0, bytesRead);
				hash.update(block);
				if (bytes < 4096) binary ||= isLikelyBinary(block.subarray(0, 4096 - bytes));
				if (!binary) {
					for (let i = 0; i < bytesRead; i++) if (block[i] === 10) lines++;
				}
				bytes += bytesRead;
			}
			const after = await file.stat();
			if (bytes !== metadata.size || after.size !== bytes || after.mtimeMs !== metadata.mtimeMs || after.ctimeMs !== metadata.ctimeMs) return {
				ok: false,
				error: "file-changed"
			};
			return {
				ok: true,
				exists: true,
				path: resolved.relativePath,
				kind: "file",
				bytes,
				mtimeMs: metadata.mtimeMs,
				binary,
				lines: binary ? void 0 : lines,
				revision: hash.digest("hex")
			};
		} finally {
			await file.close();
		}
	} catch (error) {
		if (error?.code === "ENOENT") return {
			ok: true,
			exists: false,
			path: resolved.relativePath
		};
		return {
			ok: false,
			error: "stat-failed"
		};
	}
}
async function diffPreview(rootDir, relPath, proposedContent) {
	const resolved = resolveSafeWorkspacePath(rootDir, relPath);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	try {
		const buf = await readFile(resolved.absolutePath);
		if (isLikelyBinary(buf)) return {
			ok: false,
			error: "binary-file"
		};
		if (!isUtf8(buf)) return {
			ok: false,
			error: "invalid-utf8"
		};
		const before = buf.toString("utf8");
		return {
			ok: true,
			path: resolved.relativePath,
			currentRevision: sha256Hex(buf),
			diff: buildCompactDiff(before, proposedContent, resolved.relativePath)
		};
	} catch {
		return {
			ok: false,
			error: "not-found"
		};
	}
}
async function replaceAcrossFiles(rootDir, params, checkWrite) {
	if (!params.oldText) return {
		ok: false,
		error: "oldText-required"
	};
	const base = resolveSafeWorkspacePath(rootDir, params.path ?? ".");
	if (!base.ok) return {
		ok: false,
		error: base.error
	};
	const dryRun = params.dryRun !== false;
	const matcher = compileGlobMatcher(params.include);
	const scan = await discoverFiles(rootDir, base.relativePath, false, 4e3);
	if ("error" in scan) return {
		ok: false,
		error: scan.error
	};
	const { files, coverage } = scan;
	const changed = [];
	let totalReplacements = 0;
	for (const relPath of files.filter(matcher)) {
		const abs = join(rootDir, relPath);
		const replace = async () => {
			const resolved = resolveSafeWorkspacePath(rootDir, relPath);
			if (!resolved.ok) return {
				ok: false,
				error: resolved.error
			};
			const buf = await readScanFile(resolved.absolutePath, relPath, coverage);
			if (!buf) return;
			const text = buf.toString("utf8");
			if (!text.includes(params.oldText)) return;
			const parts = text.split(params.oldText);
			if (!dryRun) {
				const conflict = await stageFileReplacement(resolved.absolutePath, parts.join(params.newText), sha256Hex(buf), checkWrite).catch((error) => {
					const code = error?.code;
					if (typeof code !== "string" || !/^E[A-Z0-9_]{1,30}$/u.test(code)) throw error;
					return {
						ok: false,
						error: "write-failed",
						code
					};
				});
				if (conflict) return conflict;
			}
			totalReplacements += parts.length - 1;
			changed.push({
				path: relPath,
				replacements: parts.length - 1
			});
		};
		const conflict = dryRun ? await replace() : await withWorkspaceWrite([abs], replace);
		if (conflict) return {
			...conflict,
			...coverage.summary(),
			complete: false,
			path: relPath,
			dryRun,
			filesChanged: changed.length,
			totalReplacements,
			files: changed.slice(0, 100)
		};
	}
	return {
		ok: true,
		dryRun,
		...coverage.summary(),
		filesChanged: changed.length,
		totalReplacements,
		files: changed.slice(0, 100)
	};
}
/** RFC-4180 CSV/TSV parser handling quoted commas and embedded newlines. */
function parseDelimitedTable(text, delimiter) {
	return Array.from(delimitedRows(text.replace(/^\uFEFF/u, ""), delimiter));
}
async function readTableFile(rootDir, params, options = {}) {
	const resolved = resolveSafeWorkspacePath(rootDir, params.path);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	let buf;
	try {
		buf = await readFile(resolved.absolutePath);
	} catch {
		return {
			ok: false,
			error: "not-found"
		};
	}
	if (isLikelyBinary(buf)) return {
		ok: false,
		error: "binary-file"
	};
	const delimiter = params.delimiter ?? (resolved.relativePath.toLowerCase().endsWith(".tsv") ? "	" : ",");
	if (!isUtf8(buf)) return {
		ok: false,
		error: "invalid-utf8"
	};
	if (buf.length >= 3 && buf.readUIntBE(0, 3) === 15711167) buf = buf.subarray(3);
	const offset = Math.max(0, Math.floor(params.offset ?? 0));
	const end = offset + Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)));
	const selected = /* @__PURE__ */ new Set();
	const skipped = /* @__PURE__ */ new Set();
	const syntax = buf.toString("latin1");
	const decode = (start, end) => buf.toString("utf8", start, end);
	const records = delimitedRows(syntax, delimiter, (row) => {
		if (row === 0) return void 0;
		return row > offset && row <= end ? selected : skipped;
	}, decode);
	const first = records.next();
	if (first.done) return {
		ok: true,
		path: resolved.relativePath,
		headers: [],
		totalRows: 0,
		rows: []
	};
	const headers = first.value;
	const indices = /* @__PURE__ */ new Map();
	headers.forEach((name, index) => {
		if (!indices.has(name)) indices.set(name, index);
	});
	const wantedCols = Array.isArray(params.columns) && params.columns.length > 0 ? params.columns.filter((name) => indices.has(name)) : headers;
	const projection = Array.from(new Set(wantedCols), (name) => {
		const index = indices.get(name);
		selected.add(index);
		return {
			name,
			index
		};
	});
	const project = (cells) => Object.fromEntries(projection.map(({ name, index }) => [name, cells[index] ?? ""]));
	const sliced = [];
	let totalRows = 0;
	for (const cells of records) {
		if (totalRows >= offset && totalRows < end) sliced.push(project(cells));
		totalRows++;
	}
	const maxInlineBytes = options.maxInlineBytes ?? 16384;
	const bytes = Buffer.byteLength(JSON.stringify(sliced), "utf8");
	if (bytes > maxInlineBytes && options.cache && options.sessionId) {
		function* projectedRows() {
			const allRecords = delimitedRows(syntax, delimiter, () => selected, decode);
			allRecords.next();
			for (const cells of allRecords) yield project(cells);
		}
		const ref = options.cache.tryPutRows({
			sessionId: options.sessionId,
			principalId: options.principalId,
			producerTool: "fast_read_table",
			items: projectedRows(),
			ttlMs: options.ttlMs ?? 36e5,
			preview: `${resolved.relativePath}: ${totalRows} rows (${wantedCols.length} cols)`
		});
		if (!ref) return {
			ok: false,
			error: "result-exceeds-cache-capacity",
			rows: [],
			totalRows
		};
		options.onPageSpill?.(bytes);
		const rows = previewWithinBudget(sliced, 10, maxInlineBytes);
		return {
			ok: true,
			path: resolved.relativePath,
			headers: wantedCols,
			totalRows,
			rows,
			nextOffset: offset + rows.length < totalRows ? offset + rows.length : null,
			ref,
			spilled: true
		};
	}
	return {
		ok: true,
		path: resolved.relativePath,
		headers: wantedCols,
		totalRows,
		rows: sliced,
		nextOffset: offset + sliced.length < totalRows ? offset + sliced.length : null,
		spilled: false
	};
}
//#endregion
//#region src/host/ast-tools.ts
async function searchAst(root, params, signal, environment) {
	if (typeof params.pattern !== "string" || !params.pattern.trim() || params.pattern.length > 1e3) return {
		ok: false,
		error: "invalid-pattern"
	};
	const selected = await selectCodeFiles(root, params, 500, signal);
	if (selected.error) return {
		ok: false,
		error: selected.error
	};
	const api = await loadSyntaxApi(environment);
	const nativePaths = selected.paths.filter((path) => {
		const language = languageFor(path);
		return language && api?.supports(language);
	});
	const native = api !== void 0 && nativePaths.length > 0;
	const paths = native ? nativePaths : selected.paths;
	const offset = Math.max(0, params.offset ?? 0);
	const limit = Math.max(1, Math.min(100, params.limit ?? 30));
	const radius = Math.min(5, Math.max(0, params.contextLines ?? 0));
	const items = [];
	const context = [];
	let count = 0;
	let bounded = selected.bounded;
	let parsedFiles = 0;
	let inputBytes = 0;
	for (const path of paths) {
		signal?.throwIfAborted();
		const file = await readWorkspaceCodeFile(root, path);
		if (!file) continue;
		inputBytes += file.byteLength;
		if (inputBytes > 24 * 1024 * 1024) {
			bounded = true;
			break;
		}
		const fileOffset = Math.max(0, offset - count);
		const remaining = limit - items.length;
		let lines;
		let page;
		try {
			if (native) {
				const nodes = api.parse(languageFor(path), file.text).root().findAll(params.pattern);
				page = {
					total: nodes.length,
					matches: nodes.slice(fileOffset, fileOffset + remaining).map((node) => ({
						...node.range(),
						text: () => node.text()
					}))
				};
			} else page = literalMatchPage(file.text, params.pattern, fileOffset, remaining);
		} catch {
			continue;
		}
		parsedFiles++;
		count += page.total;
		const indexedLines = /* @__PURE__ */ new Set();
		for (const match of page.matches) {
			const { start, end } = match;
			const firstLine = start.line + 1;
			const endLine = end.line + 1;
			items.push({
				path,
				line: firstLine,
				endLine,
				startColumn: start.column + 1,
				endColumn: end.column + 1,
				text: match.text().slice(0, 360).replace(/[\uD800-\uDBFF]$/u, ""),
				revision: file.revision
			});
			indexedLines.add(firstLine);
			indexedLines.add(end.column === 0 ? Math.max(firstLine, endLine - 1) : endLine);
		}
		if (radius > 0 && indexedLines.size > 0) {
			lines ??= file.text.split(/\r?\n/u);
			context.push(...collectSearchContext(path, file.revision, lines, [...indexedLines].sort((a, b) => a - b), radius));
		}
		if (count > 2e4) {
			bounded = true;
			break;
		}
	}
	if (paths.length && !parsedFiles) return {
		ok: false,
		error: "invalid-pattern-or-unreadable-source"
	};
	return {
		ok: true,
		parser: native ? "ast" : "fallback",
		items,
		context,
		totalMatches: count,
		nextOffset: offset + items.length < count ? offset + items.length : null,
		bounded,
		skippedUnsupportedFiles: native ? selected.paths.length - nativePaths.length : 0
	};
}
function literalMatchPage(source, query, offset, limit) {
	const matches = [];
	let line = 0;
	let lineStart = 0;
	let nextNewline = source.indexOf("\n");
	function position(index) {
		while (nextNewline >= 0 && nextNewline < index) {
			line++;
			lineStart = nextNewline + 1;
			nextNewline = source.indexOf("\n", lineStart);
		}
		return {
			line,
			column: index - lineStart
		};
	}
	let total = 0;
	let index = source.indexOf(query);
	while (index >= 0) {
		const end = index + query.length;
		if (total >= offset && matches.length < limit) matches.push({
			start: position(index),
			end: position(end),
			text: () => query
		});
		total++;
		index = source.indexOf(query, end);
	}
	return {
		total,
		matches
	};
}
const METAVARIABLE = /([$]{1,3})([A-Z_][A-Z0-9_]*)/gu;
function expandReplacement(template, node, source, variables) {
	return template.replace(METAVARIABLE, (token, dollars, name) => {
		if (!variables.has(token)) throw new Error(`unbound-metavariable:${token}`);
		if (dollars.length === 3) {
			const nodes = node.getMultipleMatches(name);
			if (!nodes.length) return "";
			return source.slice(nodes[0].range().start.index, nodes.at(-1).range().end.index);
		}
		const captured = node.getMatch(name);
		if (!captured) throw new Error(`unbound-metavariable:${token}`);
		return captured.text();
	});
}
function temporaryPath(file) {
	return join(dirname(file.absolutePath), `.${basename(file.absolutePath)}.nbfast-${randomUUID()}.tmp`);
}
async function stillCurrent(root, file, revision) {
	return (await readWorkspaceCodeFile(root, file.path, 2 * 1024 * 1024))?.revision === revision;
}
async function rewriteAst(root, params, options = {}) {
	if (typeof params.pattern !== "string" || !params.pattern.trim() || params.pattern.length > 1e3 || typeof params.replacement !== "string" || params.replacement.length > 8192) return {
		ok: false,
		error: "invalid-rewrite"
	};
	const selected = await selectCodeFiles(root, params, 160, options.signal);
	if (selected.error) return {
		ok: false,
		error: selected.error
	};
	if (selected.bounded) return {
		ok: false,
		error: "rewrite-scan-limit-narrow-selection"
	};
	const api = await loadSyntaxApi(options.environment);
	if (!api) return {
		ok: false,
		error: "ast-unavailable"
	};
	const candidates = [];
	const variables = new Set(Array.from(params.pattern.matchAll(METAVARIABLE), (match) => match[0]));
	let changes = 0;
	let skippedUnsupportedFiles = 0;
	for (const path of selected.paths) {
		options.signal?.throwIfAborted();
		const language = languageFor(path);
		if (!language || !api.supports(language)) {
			skippedUnsupportedFiles++;
			continue;
		}
		const file = await readWorkspaceCodeFile(root, path);
		if (!file) return {
			ok: false,
			path,
			error: "unreadable-source"
		};
		if (params.dryRun === false && params.expectedRevisions?.[path] !== void 0 && params.expectedRevisions[path] !== file.revision) return {
			ok: false,
			path,
			error: "revision-mismatch",
			currentRevision: file.revision
		};
		try {
			const syntax = api.parse(language, file.text).root();
			const matches = syntax.findAll(params.pattern);
			if (!matches.length) continue;
			changes += matches.length;
			if (changes > 200 || candidates.length >= 25) return {
				ok: false,
				error: "rewrite-match-limit-narrow-selection"
			};
			if (syntax.findAll({ rule: { kind: "ERROR" } }).length) return {
				ok: false,
				path,
				error: "invalid-source-syntax"
			};
			const edits = matches.map((node) => node.replace(expandReplacement(params.replacement, node, file.text, variables))).sort((a, b) => a.startPos - b.startPos || a.endPos - b.endPos);
			if (edits.some((edit, i) => i > 0 && edit.startPos < edits[i - 1].endPos)) return {
				ok: false,
				path,
				error: "overlapping-ast-matches"
			};
			const output = syntax.commitEdits(edits);
			if (output === file.text) continue;
			if (Buffer.byteLength(output, "utf8") > 2 * 1024 * 1024 || api.parse(language, output).root().findAll({ rule: { kind: "ERROR" } }).length) return {
				ok: false,
				path,
				error: "invalid-rewrite-output"
			};
			candidates.push({
				...file,
				output,
				matches: matches.length
			});
		} catch (error) {
			return {
				ok: false,
				path,
				error: error instanceof Error && error.message.startsWith("unbound-metavariable:") ? error.message : "invalid-rewrite-pattern"
			};
		}
	}
	if (skippedUnsupportedFiles > 0 && skippedUnsupportedFiles === selected.paths.length) return {
		ok: false,
		error: "unsupported-language",
		skippedUnsupportedFiles
	};
	if (params.dryRun !== false) {
		let available = 6e4;
		const files = candidates.map((file) => {
			const unified = buildCompactDiff(file.text, file.output, file.path).replace(/^([+-]) /gmu, "$1");
			const diff = unified.slice(0, available).replace(/[\uD800-\uDBFF]$/u, "");
			available -= diff.length;
			return {
				path: file.path,
				revision: file.revision,
				matches: file.matches,
				diff,
				truncated: diff.length < unified.length
			};
		});
		const expectedRevisions = Object.fromEntries(files.map((file) => [file.path, file.revision]));
		return {
			ok: true,
			dryRun: true,
			affectedFiles: files.length,
			files,
			expectedRevisions,
			skippedUnsupportedFiles
		};
	}
	const expected = params.expectedRevisions ?? {};
	for (const file of candidates) if (!Object.hasOwn(expected, file.path) || expected[file.path] !== file.revision) return {
		ok: false,
		error: "revision-mismatch",
		path: file.path,
		currentRevision: file.revision
	};
	if (Object.keys(expected).some((path) => !candidates.some((file) => file.path === path))) return {
		ok: false,
		error: "preview-file-set-changed"
	};
	if (!candidates.length) return {
		ok: true,
		dryRun: false,
		written: [],
		skippedUnsupportedFiles
	};
	return withWorkspaceWrite([root, ...candidates.map((file) => file.absolutePath)], async () => {
		const paths = candidates.map((file) => file.path);
		const temps = /* @__PURE__ */ new Map();
		const written = [];
		let conflict;
		let denied;
		const assertWritable = () => {
			denied = options.checkWrite?.();
			if (denied) throw new Error(denied);
		};
		try {
			for (const file of candidates) {
				options.signal?.throwIfAborted();
				if (!await stillCurrent(root, file, file.revision)) return {
					ok: false,
					path: file.path,
					error: "revision-mismatch"
				};
			}
			assertWritable();
			await options.beforeWrite?.(paths);
			for (const file of candidates) {
				options.signal?.throwIfAborted();
				assertWritable();
				const temp = temporaryPath(file);
				temps.set(file, temp);
				await writeFile(temp, file.output, {
					mode: file.mode,
					flag: "wx",
					signal: options.signal
				});
				if (process.platform !== "win32") await chmod(temp, file.mode);
			}
			for (const file of candidates) {
				options.signal?.throwIfAborted();
				if (!await stillCurrent(root, file, file.revision)) {
					conflict = file.path;
					throw new Error("revision-mismatch");
				}
				assertWritable();
				await rename(temps.get(file), file.absolutePath);
				written.push(file);
			}
			return {
				ok: true,
				dryRun: false,
				written: paths,
				skippedUnsupportedFiles
			};
		} catch {
			const rollbackFailed = [];
			for (const file of written.reverse()) {
				const temp = temporaryPath(file);
				try {
					if (!await stillCurrent(root, file, sha256Hex(file.output))) throw new Error("changed-after-write");
					if (options.checkWrite?.("rollback")) throw new Error("rollback-denied");
					await writeFile(temp, file.text, {
						mode: file.mode,
						flag: "wx"
					});
					if (process.platform !== "win32") await chmod(temp, file.mode);
					if (!await stillCurrent(root, file, sha256Hex(file.output))) throw new Error("changed-after-write");
					if (options.checkWrite?.("rollback")) throw new Error("rollback-denied");
					await rename(temp, file.absolutePath);
				} catch {
					rollbackFailed.push(file.path);
				} finally {
					await rm(temp, { force: true }).catch(() => {});
				}
			}
			return conflict ? {
				ok: false,
				error: "revision-mismatch",
				path: conflict,
				rollbackFailed
			} : {
				ok: false,
				error: denied ?? (options.signal?.aborted ? "cancelled" : "write-failed"),
				rollbackFailed
			};
		} finally {
			await Promise.allSettled([...temps.values()].map((path) => rm(path, { force: true })));
		}
	});
}
//#endregion
//#region src/host/edit-workspace.ts
function agentDirectory(agent) {
	return agent.session?.header?.cwd || agent.workspace?.path || agent.cwd;
}
async function resolveAgentWorkspace(ctx, agent, signal) {
	try {
		signal?.throwIfAborted();
		const sessionAllowed = localWorkspaceCheck(ctx, agent);
		if (!sessionAllowed()) return void 0;
		const directory = getHostService(ctx, "workingDirectory");
		const root = directory ? await directory.ensure(agent, signal) : agentDirectory(agent);
		signal?.throwIfAborted();
		if (typeof root !== "string" || !isAbsolute(root) || !sessionAllowed()) return void 0;
		return {
			root,
			sessionAllowed
		};
	} catch {
		signal?.throwIfAborted();
		return;
	}
}
async function resolveCodeWorkspace(ctx, agent, signal) {
	return agent ? (await resolveAgentWorkspace(ctx, agent, signal))?.root : void 0;
}
function localWorkspaceCheck(ctx, agent) {
	const users = () => getHostService(ctx, "userScope");
	const { source, principalId, deviceId } = users()?.currentScope?.() ?? {};
	const session = agent.session;
	const sessionId = session?.id;
	return () => {
		if (agent.session && getHostService(ctx, "workingDirectory")?.host?.(agent.session)) return false;
		const service = users();
		const active = service?.currentScope?.();
		if (source === "remote" && (active?.source !== "remote" || active.principalId !== principalId || active.deviceId !== deviceId)) return false;
		return active?.source !== "remote" || Boolean(sessionId && agent.session === session && agent.session?.id === sessionId && service?.canAccess?.(active, {
			kind: "session",
			sessionId
		}).allowed);
	};
}
function sameDirectory(root, current) {
	return typeof current === "string" && isAbsolute(current) && relative(root, current) === "";
}
function writePolicyError(ctx, session, root, hadPolicy) {
	const policy = getHostService(ctx, "sandboxPolicy");
	if (policy) {
		const { mode, workspaceRoot } = policy.resolve({ session });
		if (mode !== "workspace-write" && mode !== "danger-full-access") return "workspace-read-only";
		return sameDirectory(root, workspaceRoot) ? void 0 : "workspace-unavailable";
	}
	if (hadPolicy || getHostService(ctx, "fs")?.sandboxMode !== void 0) return "workspace-read-only";
	const presets = getHostService(ctx, "permissionPresets");
	const mode = (presets?.current && presets.resolve ? presets.resolve(presets.current(session)).sandbox : presets?.permissionState?.(session)?.sandbox) ?? getHostService(ctx, "shell")?.sandboxMode;
	return mode === void 0 || mode === "workspace-write" || mode === "danger-full-access" ? void 0 : "workspace-read-only";
}
async function withEditWorkspace(ctx, exec, preview, run) {
	const agent = exec?.agent;
	const session = agent?.session;
	const unavailable = {
		ok: false,
		error: "workspace-unavailable"
	};
	if (!agent || !preview && !session?.id) return unavailable;
	const hadPolicy = Boolean(getHostService(ctx, "sandboxPolicy"));
	const hadDirectory = Boolean(getHostService(ctx, "workingDirectory"));
	const workspace = await resolveAgentWorkspace(ctx, agent, exec?.signal);
	if (!workspace) return unavailable;
	const { root, sessionAllowed } = workspace;
	const checkWrite = (purpose) => {
		if (purpose !== "rollback" && exec?.signal?.aborted) return "cancelled";
		try {
			if (!session || session !== agent.session || !sessionAllowed()) return "workspace-unavailable";
			const directory = getHostService(ctx, "workingDirectory");
			if (hadDirectory && !directory) return "workspace-unavailable";
			const current = directory ? directory.get ? directory.get(session) : root : session.header?.cwd || agent.workspace?.path;
			if (!sameDirectory(root, current)) return "workspace-unavailable";
			return writePolicyError(ctx, session, root, hadPolicy);
		} catch {
			return "workspace-read-only";
		}
	};
	const error = preview ? void 0 : checkWrite();
	return error ? {
		ok: false,
		error
	} : run(root, agent, checkWrite);
}
//#endregion
//#region src/host/command-output.ts
const MIN_DENOISE_CHARS = 2500;
/** Classify recognizable command invocations, never interpreting the output as a command. */
function ruleFor(command) {
	if (/[;&|\r\n]/u.test(command)) return void 0;
	const text = command.trim().replace(/^(?:(?:pnpm|npm|npx|yarn|bun)(?:\.cmd)?\s+(?:run\s+|exec\s+(?:--\s+)?|dlx\s+)?)/iu, "");
	const gitOperation = /^git(?:\.exe)?\s+(status|diff|log)(?:\s|$)/iu.exec(text)?.[1].toLowerCase();
	if (gitOperation) return {
		rule: "git",
		gitOperation
	};
	if (/^(?:test(?:\s|$)|(?:vitest|jest|pytest)(?:\s|$)|node(?:\.exe)?\s+--test(?:\s|$)|cargo\s+test(?:\s|$))/iu.test(text)) return { rule: "test" };
	if (/^(?:(?:tsc|eslint|build)(?:\s|$)|cargo\s+(?:build|check)(?:\s|$))/iu.test(text)) return { rule: "build" };
}
/** Produce a shorter projection only. The caller must retain original output before using it. */
function denoiseCommandOutput(raw, command, settings) {
	if (!settings.enabled || raw.length <= MIN_DENOISE_CHARS) return void 0;
	const { rule, gitOperation } = ruleFor(command) ?? {};
	if (rule && !settings[rule]) return void 0;
	const lines = stripVTControlCharacters(raw).split(/\r\n|[\r\n]/u);
	const tap = lines[0] === "TAP version 13";
	const out = [];
	let passing = 0;
	let duplicateDiagnostics = 0;
	let hiddenGitChanges = 0;
	let hunkLines = 0;
	let shortCommits = 0;
	let insideHunk = false;
	let stderr = false;
	let statusSection = "";
	const seenDiagnostics = /* @__PURE__ */ new Set();
	const statusCounts = /* @__PURE__ */ new Map();
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\[stderr\]\s*$/iu.test(line)) stderr = true;
		if (!stderr && rule === "test" && isPassingTest(line)) {
			if (tap && out.at(-1) === lines[i - 1] && isDefaultTapSuccess(lines, i)) {
				out.pop();
				i += 4;
			}
			passing++;
			continue;
		}
		if (!stderr && rule === "build" && /^(?:.+\(\d+,\d+\):\s+(?:error|warning)\s+[A-Z]+\d+|.+:\d+:\d+:\s+(?:error|warning)|(?:error|warning)\[[A-Z]\d+\]:)/u.test(line)) {
			if (seenDiagnostics.has(line)) {
				duplicateDiagnostics++;
				continue;
			}
			seenDiagnostics.add(line);
		}
		if (!stderr && rule === "git") {
			if (gitOperation === "status") {
				if (/^(Changes to be committed|Changes not staged for commit|Unmerged paths):$/u.test(line)) statusSection = line;
				const xy = /^([ MADRCUT?!]{2})\s+\S/u.exec(line)?.[1];
				const change = /^\t(modified|new file|deleted|renamed|copied|typechange):/u.exec(line)?.[1];
				const kind = xy ? JSON.stringify(xy) : change && (statusSection ? statusSection + " " + change : change);
				if (kind) {
					const count = (statusCounts.get(kind) ?? 0) + 1;
					statusCounts.set(kind, count);
					if (count > 12) continue;
				}
			}
			if (gitOperation === "log" && /^[a-f0-9]{7,40} \S/u.test(line) && ++shortCommits > 30) continue;
			if (/^(?:diff --git|commit )/u.test(line)) insideHunk = false;
			if (/^@@ /u.test(line)) {
				insideHunk = true;
				hunkLines = 0;
			} else if (insideHunk && /^[ +\-]/u.test(line) && ++hunkLines > 4) {
				hiddenGitChanges++;
				continue;
			}
		}
		if (line.trim() === "" && out.at(-1)?.trim() === "") continue;
		if (!stderr && /^(?:warn(?:ing)?\b|npm warn\b)/iu.test(line)) {
			let repetitions = 1;
			while (lines[i + repetitions] === line) repetitions++;
			if (repetitions > 1) {
				out.push(`${line} [repeated ${repetitions} times]`);
				i += repetitions - 1;
				continue;
			}
		}
		out.push(line);
	}
	if (passing) out.push(`[${passing} successful test records omitted]`);
	if (duplicateDiagnostics) out.push(`[${duplicateDiagnostics} duplicate build diagnostics omitted]`);
	if (hiddenGitChanges) out.push(`[${hiddenGitChanges} Git hunk lines omitted]`);
	if (shortCommits > 30) out.push(`[${shortCommits - 30} earlier Git commits omitted]`);
	for (const [kind, count] of statusCounts) if (count > 12) out.push(`[${count - 12} more Git status entries of type ${kind}]`);
	const text = out.join("\n").trimEnd();
	return raw.length - text.length >= 220 ? text : void 0;
}
/** Fold complete success records in a settled Node TAP preview, preserving the other bytes. */
function denoiseTestOutputPreview(raw, command, settings) {
	if (!settings.enabled || !settings.test || raw.length <= MIN_DENOISE_CHARS || ruleFor(command)?.rule !== "test") return void 0;
	const parts = raw.split(/(\r\n|[\r\n])/u);
	const lines = parts.filter((_, index) => index % 2 === 0);
	const summary = lines.slice(-16);
	if (!summary.some((line) => /^# tests \d+$/u.test(line)) || !summary.some((line) => /^# fail \d+$/u.test(line))) return void 0;
	const retained = [];
	let passing = 0;
	for (let i = 0; i < lines.length; i++) if (isDefaultTapSuccess(lines, i + 1)) {
		passing++;
		i += 5;
	} else retained.push(lines[i], parts[i * 2 + 1] ?? "");
	if (passing === 0) return void 0;
	const text = retained.join("") + `\n[${passing} successful test records omitted from the truncated stdout preview]`;
	return raw.length - text.length >= 220 ? text : void 0;
}
function isDefaultTapSuccess(lines, index) {
	const result = lines[index] ?? "";
	const title = /^ok \d+ - (.+)$/u.exec(result)?.[1];
	return title !== void 0 && isPassingTest(result) && lines[index - 1] === `# Subtest: ${title}` && lines[index + 1] === "  ---" && /^  duration_ms: \d+(?:\.\d+)?(?:e[+-]?\d+)?$/u.test(lines[index + 2] ?? "") && lines[index + 3] === "  type: 'test'" && lines[index + 4] === "  ...";
}
function isPassingTest(line) {
	if (/^ok \d+ - /u.test(line)) return !/\s#\s*(?:skip|todo)\b/iu.test(line);
	if (/^test \S+ \.\.\. ok$/u.test(line)) return true;
	return /^(?:(?:PASS|PASSED)\s+\S|\s*[\u2713\u221a]\s+\S|.+::\w+\s+PASSED(?:\s+\[.*\])?$)/u.test(line);
}
//#endregion
//#region src/host/repo-map.ts
const execFileAsync = promisify(execFile);
async function resolveGitExecutable(workspace, environment = process.env) {
	const root = await realpath(workspace).catch(() => void 0);
	if (!root) return void 0;
	const path = Object.entries(environment).find(([key]) => key.toLowerCase() === "path")?.[1];
	const executable = process.platform === "win32" ? "git.exe" : "git";
	for (const entry of (path ?? "").split(delimiter)) {
		const directory = entry.replace(/^"(.*)"$/u, "$1");
		if (!isAbsolute(directory)) continue;
		const candidate = await realpath(join(directory, executable)).catch(() => void 0);
		if (!candidate) continue;
		const fromWorkspace = relative(root, candidate);
		if (!isAbsolute(fromWorkspace) && fromWorkspace !== ".." && !fromWorkspace.startsWith(".." + sep)) continue;
		try {
			if (!(await stat(candidate)).isFile()) continue;
			await access(candidate, constants.X_OK);
			return candidate;
		} catch {}
	}
}
async function recentChanges(root, signal, environment) {
	const env = Object.fromEntries(Object.entries(environment).filter(([key]) => !/^GIT_/iu.test(key)));
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
	env.GIT_CEILING_DIRECTORIES = normalize(root);
	env.GIT_TERMINAL_PROMPT = "0";
	env.GIT_NO_LAZY_FETCH = "1";
	env.GIT_OPTIONAL_LOCKS = "0";
	try {
		const git = await resolveGitExecutable(root, environment);
		if (!git) return /* @__PURE__ */ new Map();
		const { stdout } = await execFileAsync(git, [
			"--no-pager",
			"-c",
			"core.fsmonitor=false",
			"-c",
			`core.hooksPath=${env.GIT_CONFIG_GLOBAL}`,
			"log",
			"-80",
			"--name-only",
			"--format=",
			"-z",
			"--no-ext-diff",
			"--no-textconv",
			"--",
			"."
		], {
			cwd: root,
			env,
			timeout: 800,
			maxBuffer: 1024 * 1024,
			windowsHide: true,
			signal
		});
		const counts = /* @__PURE__ */ new Map();
		for (const value of stdout.split("\0")) {
			const path = value.replace(/^\n+/u, "");
			if (path) counts.set(path, (counts.get(path) ?? 0) + 1);
		}
		return counts;
	} catch {
		return /* @__PURE__ */ new Map();
	}
}
const KNOWN_CREDENTIAL = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|sk-(?:proj-)?|AIza)[0-9A-Za-z_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bBearer\s+[A-Za-z0-9._-]{12,})/gu;
const QUOTED_VALUE = /(["'\x60])(?:\\.|(?!\1).)*\1/gu;
function safeMapText(text) {
	return text.replace(KNOWN_CREDENTIAL, "[redacted]").replace(QUOTED_VALUE, "[…]").replace(/[\u0000-\u0020\u007f]+/gu, " ").trim();
}
function estimateTokens(text) {
	return Math.ceil(Buffer.byteLength(text, "utf8") / 2);
}
const TEXT_OUTLINE_EXTENSIONS = /* @__PURE__ */ new Set([
	".rb",
	".php",
	".swift",
	".kt",
	".vue",
	".svelte"
]);
function isMapSource(path) {
	const language = languageFor(path);
	return language ? language !== "json" : TEXT_OUTLINE_EXTENSIONS.has(extname(path).toLowerCase());
}
async function mapRepository(root, params, signal, environment = safeChildEnvironment()) {
	const selected = await selectCodeFiles(root, params, 700, signal);
	if (selected.error) return {
		ok: false,
		error: selected.error
	};
	const maxTokens = Math.max(40, Math.min(12e3, params.maxTokens ?? 4e3));
	const [api, churn] = await Promise.all([loadSyntaxApi(environment), recentChanges(root, signal, environment)]);
	const score = (path) => 3 * Math.log2(1 + (churn.get(path) ?? 0)) + (isMapSource(path) ? 2 : 0) - Math.min(5, path.split("/").length) * .5;
	const ordered = selected.paths.sort((a, b) => score(b) - score(a) || a.localeCompare(b)).slice(0, 200);
	const names = /* @__PURE__ */ new Map();
	const previews = [];
	for (const path of ordered) {
		signal?.throwIfAborted();
		if (!isMapSource(path)) {
			previews.push({
				path,
				symbols: []
			});
			continue;
		}
		const file = await readWorkspaceCodeFile(root, path, 256 * 1024);
		if (!file) continue;
		const { symbols } = outlineSource(path, file.text, api, 18);
		for (const match of file.text.matchAll(/\b(?:import|from|require)\s*\(?\s*(?:[{*][^'\x22\r\n]{0,256}\bfrom\s*)?['\x22]([^'\x22]{1,168})['\x22]/gu)) {
			const name = match[1].split("/").at(-1)?.replace(/\.(?:[cm]?[jt]sx?)$/u, "");
			if (name) names.set(name, (names.get(name) ?? 0) + 1);
		}
		previews.push({
			path,
			symbols: symbols.filter((symbol) => symbol.level === 0).sort((a, b) => Number(b.visibility === "exported") - Number(a.visibility === "exported"))
		});
	}
	const ranked = previews.sort((a, b) => {
		const rank = (path) => score(path) + Math.log2(1 + (names.get(path.split("/").at(-1)?.replace(/\.[^.]+$/u, "") ?? "") ?? 0));
		return rank(b.path) - rank(a.path) || a.path.localeCompare(b.path);
	});
	const lines = [];
	let charBudget = maxTokens * 2;
	let files = 0;
	let bounded = selected.bounded || previews.length < selected.paths.length;
	const append = (line) => {
		const bytes = Buffer.byteLength(line, "utf8") + (lines.length ? 1 : 0);
		if (bytes > charBudget) return false;
		charBudget -= bytes;
		lines.push(line);
		return true;
	};
	for (const { path, symbols } of ranked) {
		if (!append(safeMapText(path))) {
			bounded = true;
			break;
		}
		files++;
		for (const symbol of symbols.slice(0, 8)) {
			if (append(`  ${safeMapText(symbol.signature)}`)) continue;
			bounded = true;
			break;
		}
	}
	const map = lines.join("\n");
	return {
		ok: true,
		map,
		files,
		estimatedTokens: estimateTokens(map),
		bounded
	};
}
//#endregion
//#region src/host/search-follow.ts
function within(value, min, max) {
	return Number.isSafeInteger(value) && value >= min && value <= max;
}
async function followSearch(rootDir, params, options) {
	const { cache, sessionId, principalId, signal } = options;
	signal?.throwIfAborted();
	let workspace;
	try {
		workspace = await realpath(rootDir);
	} catch {
		return {
			ok: false,
			error: "workspace-unavailable"
		};
	}
	const found = cache.readFindFile({
		rootDir: workspace,
		refId: params.refId,
		index: params.index,
		sessionId,
		principalId
	});
	if (!found.ok) return found;
	const { path, firstLine, revision } = found.file;
	const selection = await selectCodeFiles(workspace, { path }, 1, signal, {
		literalPath: true,
		requireFile: true
	});
	if (selection.error || selection.paths[0] !== path) return {
		ok: false,
		error: selection.error ?? "not-found"
	};
	const maxInlineBytes = options.maxInlineBytes ?? 16384;
	const view = params.view ?? "lines";
	if (view === "matches") {
		if (params.line !== void 0 || params.before !== void 0 || params.after !== void 0) return {
			ok: false,
			error: "line-options-require-lines-view"
		};
		const offset = params.offset ?? 0;
		const limit = params.limit ?? 5;
		if (!within(offset, 0, Number.MAX_SAFE_INTEGER) || !within(limit, 1, 20)) return {
			ok: false,
			error: "invalid-match-page"
		};
		if (params.pattern !== void 0 && (typeof params.pattern !== "string" || !params.pattern.length)) return {
			ok: false,
			error: "invalid-pattern"
		};
		if (params.pattern !== void 0 && params.pattern.length > 1e3) return {
			ok: false,
			error: "pattern-too-long"
		};
		const hits = await searchWorkspace(workspace, {
			mode: "grep",
			view: "matches",
			path,
			expectedRevision: revision,
			offset,
			limit,
			pattern: params.pattern ?? found.query.pattern,
			caseSensitive: found.query.caseSensitive,
			literal: params.pattern !== void 0 || found.query.literal
		}, {
			signal,
			matchPageOnly: true
		});
		if (!("nextOffset" in hits)) return {
			ok: false,
			path,
			error: hits.error
		};
		const rows = [];
		for (const hit of hits.items) if ("line" in hit) rows.push({
			line: hit.line,
			column: hit.column,
			endColumn: hit.endColumn,
			text: hit.text,
			...hit.truncated ? {
				textStartColumn: hit.textStartColumn,
				truncated: true
			} : {}
		});
		const items = rowsWithinBudget(rows, maxInlineBytes);
		if (rows.length && !items.length) return {
			ok: false,
			error: "row-exceeds-max-bytes",
			path,
			line: rows[0].line
		};
		return {
			ok: true,
			path,
			revision,
			items,
			nextOffset: items.length < rows.length ? offset + items.length : hits.nextOffset
		};
	}
	if (view !== "lines") return {
		ok: false,
		error: "invalid-follow-view"
	};
	if (params.offset !== void 0 || params.limit !== void 0 || params.pattern !== void 0) return {
		ok: false,
		error: "match-options-require-matches-view"
	};
	const line = params.line ?? firstLine;
	const before = params.before ?? 0;
	const after = params.after ?? 0;
	if (!within(line, 1, Number.MAX_SAFE_INTEGER)) return {
		ok: false,
		error: "invalid-line"
	};
	if (!within(before, 0, 20) || !within(after, 0, 20)) return {
		ok: false,
		error: "invalid-context"
	};
	const start = Math.max(1, line - before);
	signal?.throwIfAborted();
	const result = await readFilesBatch(workspace, [{
		path,
		offset: start,
		limit: line - start + after + 1,
		expectedRevision: revision,
		preserveLineEndings: true
	}], {
		maxFileBytes: MAX_SCAN_FILE_BYTES,
		signal
	});
	signal?.throwIfAborted();
	const row = result.items[0];
	if (row.error) return {
		ok: false,
		path,
		error: row.error,
		...row.currentRevision ? { currentRevision: row.currentRevision } : {}
	};
	if (row.totalLines === void 0 || row.startLine === void 0 || row.endLine === void 0 || row.content === void 0) return {
		ok: false,
		path,
		error: "read-failed"
	};
	if (line > row.totalLines) return {
		ok: false,
		path,
		error: "line-out-of-range",
		totalLines: row.totalLines
	};
	const range = {
		path,
		revision,
		startLine: row.startLine,
		endLine: row.endLine
	};
	const exact = {
		ok: true,
		...range,
		content: row.content
	};
	if (Buffer.byteLength(JSON.stringify(exact)) <= maxInlineBytes) return exact;
	const ref = cache.tryPut({
		sessionId,
		principalId,
		producerTool: "fast_follow",
		ttlMs: options.ttlMs ?? 36e5,
		items: [{
			...range,
			content: row.content
		}]
	});
	if (!ref) return {
		ok: false,
		path,
		error: "result-exceeds-cache-capacity"
	};
	return {
		ok: true,
		...range,
		refId: ref.refId,
		rowIndex: 0,
		field: "content"
	};
}
//#endregion
//#region src/host/table-analysis.ts
const MAX_ACTIVE_WORKERS = 2;
const ANALYSIS_TIMEOUT_MS = 25e3;
const TABLE_EXTENSION = /\.(csv|tsv|parquet|xlsx)$/iu;
const READ_CHUNK_BYTES = 1024 * 1024;
let activeWorkers = 0;
function boundedInteger(value, min, max) {
	return value === void 0 || Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
}
function validColumn(value) {
	return typeof value === "string" && value.length > 0 && value.length <= 128;
}
function sameIdentity(left, right) {
	return left.dev === right.dev && left.ino === right.ino;
}
async function readStableBytes(root, absolutePath, signal) {
	const target = await realpath(absolutePath);
	const verified = resolveSafeWorkspacePath(root, target);
	if (!verified.ok) return {
		ok: false,
		error: verified.error
	};
	if (protectedPath(verified.relativePath)) return {
		ok: false,
		error: "protected-path"
	};
	const format = TABLE_EXTENSION.exec(target)?.[1]?.toLowerCase();
	if (!format) return {
		ok: false,
		error: "unsupported-table-extension"
	};
	const pathStat = await lstat(target, { bigint: true });
	if (!pathStat.isFile()) return {
		ok: false,
		error: "not-a-table-file"
	};
	const flags = constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
	signal.throwIfAborted();
	const file = await open(target, flags);
	try {
		const start = await file.stat({ bigint: true });
		const current = await realpath(absolutePath);
		if (!start.isFile() || !sameIdentity(start, pathStat) || relative(target, current) !== "" || !resolveSafeWorkspacePath(root, current).ok) return {
			ok: false,
			error: "table-file-changed"
		};
		if (start.size > BigInt(33554432)) return {
			ok: false,
			error: "table-size-limit"
		};
		const size = Number(start.size);
		const bytes = Buffer$1.allocUnsafeSlow(size);
		for (let offset = 0; offset < size;) {
			signal.throwIfAborted();
			const { bytesRead } = await file.read(bytes, offset, Math.min(READ_CHUNK_BYTES, size - offset), offset);
			if (bytesRead === 0) return {
				ok: false,
				error: "table-file-changed"
			};
			offset += bytesRead;
		}
		const end = await file.stat({ bigint: true });
		if (start.size !== end.size || start.mtimeNs !== end.mtimeNs || start.ctimeNs !== end.ctimeNs) return {
			ok: false,
			error: "table-file-changed"
		};
		return {
			bytes,
			format
		};
	} finally {
		await file.close();
	}
}
function parseInWorker(bytes, format, params, signal) {
	signal.throwIfAborted();
	const worker = new Worker(new URL(import.meta.url.endsWith(".ts") ? "./table-analysis-worker.ts" : "./table-analysis-worker.js", import.meta.url), {
		workerData: {
			bytes,
			format,
			params
		},
		transferList: [bytes.buffer],
		execArgv: [],
		env: {},
		stdout: true,
		stderr: true,
		resourceLimits: {
			maxOldGenerationSizeMb: 128,
			maxYoungGenerationSizeMb: 16,
			stackSizeMb: 3
		}
	});
	worker.stdout.resume();
	worker.stderr.resume();
	let rejectOnAbort;
	return new Promise((resolve, reject) => {
		rejectOnAbort = () => reject(signal.reason);
		signal.addEventListener("abort", rejectOnAbort, { once: true });
		if (signal.aborted) rejectOnAbort();
		worker.once("message", resolve);
		worker.once("error", () => resolve({
			ok: false,
			error: "table-analysis-failed"
		}));
		worker.once("exit", () => resolve({
			ok: false,
			error: "table-analysis-failed"
		}));
	}).finally(async () => {
		if (rejectOnAbort) signal.removeEventListener("abort", rejectOnAbort);
		await worker.terminate();
	});
}
async function analyzeTableFile(root, params, signal) {
	signal?.throwIfAborted();
	if (typeof params?.path !== "string" || params.path.length === 0 || params.path.length > 4096 || /[:\u0000-\u001F]/u.test(params.path) || isAbsolute(params.path)) return {
		ok: false,
		error: "invalid-path"
	};
	if (!TABLE_EXTENSION.test(params.path)) return {
		ok: false,
		error: "unsupported-table-extension"
	};
	if (Object.keys(params).some((key) => ![
		"path",
		"columns",
		"groupBy",
		"head",
		"groupLimit"
	].includes(key)) || params.columns !== void 0 && (!Array.isArray(params.columns) || params.columns.length > 12 || !Array.from(params.columns).every(validColumn)) || params.groupBy !== void 0 && !validColumn(params.groupBy) || !boundedInteger(params.head, 0, 10) || !boundedInteger(params.groupLimit, 1, 50)) return {
		ok: false,
		error: "invalid-table-analysis-parameters"
	};
	const resolved = resolveSafeWorkspacePath(root, params.path);
	if (!resolved.ok) return {
		ok: false,
		error: resolved.error
	};
	if (protectedPath(resolved.relativePath)) return {
		ok: false,
		error: "protected-path"
	};
	if (activeWorkers >= MAX_ACTIVE_WORKERS) return {
		ok: false,
		error: "table-analysis-busy"
	};
	activeWorkers++;
	const timeout = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS);
	const combined = signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
	try {
		const input = await readStableBytes(root, resolved.absolutePath, combined);
		if ("error" in input) return input;
		const { columns, groupBy, head, groupLimit } = params;
		const result = await parseInWorker(input.bytes, input.format, {
			columns,
			groupBy,
			head,
			groupLimit
		}, combined);
		combined.throwIfAborted();
		return result.ok ? {
			...result,
			path: resolved.relativePath
		} : result;
	} catch (error) {
		signal?.throwIfAborted();
		return {
			ok: false,
			error: timeout.aborted ? "table-analysis-timeout" : error?.code === "ENOENT" ? "not-found" : "table-analysis-failed"
		};
	} finally {
		activeWorkers--;
	}
}
//#endregion
//#region src/host/result-cache.ts
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_ROW_BYTES = 480;
const FILTER_STRIDE = 64;
const ASCII_JSON_BYTES = Uint8Array.from(Array.from({ length: 128 }, (_, point) => jsonCodePointBytes(point)));
function encodeRows(items) {
	const snapshot = JSON.stringify(items);
	return {
		snapshot,
		totalItems: items.length,
		totalBytes: Buffer.byteLength(snapshot)
	};
}
function snapshotRows(entry) {
	if (typeof entry.snapshot === "string") entry.snapshot = JSON.parse(entry.snapshot);
	return entry.snapshot;
}
function matches(row, filters) {
	return filters.every(([key, value]) => Object.hasOwn(row, key) && (row[key] === value || value !== null && typeof value === "object" && isDeepStrictEqual(row[key], value)));
}
function isProjectionKey(key) {
	return typeof key === "string" && (key.length <= 128 || key.length <= 256 && Array.from(key).length <= 128);
}
function filteredIndex(entry, rows, filters) {
	const previous = entry.lastFilter;
	if (previous?.filters.length === filters.length && filters.every(([key, value], i) => previous.filters[i][0] === key && previous.filters[i][1] === value)) return previous;
	const index = {
		filters,
		starts: [],
		total: 0
	};
	for (let i = 0; i < rows.length; i++) {
		if (!matches(rows[i], filters)) continue;
		if (index.total % FILTER_STRIDE === 0) index.starts.push(i);
		index.total++;
	}
	if (filters.every(([key, value]) => key.length <= 128 && (value === null || typeof value === "number" || typeof value === "boolean" || typeof value === "string" && value.length <= 256))) entry.lastFilter = index;
	return index;
}
var ResultCache = class {
	entries = /* @__PURE__ */ new Map();
	totalBytes = 0;
	earliestExpiry = Infinity;
	hits = 0;
	misses = 0;
	ttlEvictions = 0;
	capacityEvictions = 0;
	getMaxRefs;
	now;
	constructor(options = {}) {
		this.getMaxRefs = options.getMaxRefs ?? (() => 128);
		this.now = options.now ?? (() => Date.now());
	}
	isExpired(entry, now) {
		return entry.ref.ttlMs > 0 && now - entry.ref.createdAt > entry.ref.ttlMs;
	}
	deleteEntry(id) {
		const entry = this.entries.get(id);
		if (!entry) return false;
		this.entries.delete(id);
		this.totalBytes = Math.max(0, this.totalBytes - entry.ref.totalBytes);
		return true;
	}
	prune(now, maxRefs = Math.max(1, this.getMaxRefs())) {
		if (now > this.earliestExpiry) {
			this.earliestExpiry = Infinity;
			for (const [id, entry] of this.entries) if (this.isExpired(entry, now)) {
				this.deleteEntry(id);
				this.ttlEvictions++;
			} else if (entry.ref.ttlMs > 0) this.earliestExpiry = Math.min(this.earliestExpiry, entry.ref.createdAt + entry.ref.ttlMs);
		}
		if (this.entries.size <= maxRefs && this.totalBytes <= MAX_TOTAL_BYTES) return;
		for (const id of this.entries.keys()) {
			if (this.entries.size <= maxRefs && this.totalBytes <= MAX_TOTAL_BYTES) break;
			this.deleteEntry(id);
			this.capacityEvictions++;
		}
	}
	put(params) {
		return this.store(params, encodeRows(params.items));
	}
	/** Spill producers must only advertise references that fit the cache. */
	tryPut(params) {
		const ref = this.put(params);
		return this.entries.has(ref.refId) ? ref : void 0;
	}
	/** Consume lazy producers only while their complete JSON array can fit in the cache. */
	tryPutRows(params) {
		const blocks = [];
		const pending = [];
		let totalItems = 0;
		let totalBytes = 2;
		for (const row of params.items) {
			const encoded = JSON.stringify(row);
			totalBytes += Buffer.byteLength(encoded) + (totalItems ? 1 : 0);
			if (totalBytes > MAX_TOTAL_BYTES) {
				this.capacityEvictions++;
				return;
			}
			totalItems++;
			pending.push(encoded);
			if (pending.length === 512) {
				blocks.push(pending.join(","));
				pending.length = 0;
			}
		}
		if (pending.length) blocks.push(pending.join(","));
		return this.store(params, {
			snapshot: "[" + blocks.join(",") + "]",
			totalItems,
			totalBytes
		});
	}
	tryPutFind(params) {
		const { sessionId, principalId, ttlMs = 36e5, items, rootDir, pattern, literal, caseSensitive } = params;
		const ref = this.tryPutRows({
			sessionId,
			principalId,
			ttlMs,
			items,
			producerTool: "fast_find"
		});
		const entry = ref && this.entries.get(ref.refId);
		if (!entry) return void 0;
		entry.find = {
			rootDir,
			pattern,
			literal,
			caseSensitive
		};
		return ref;
	}
	/** Publish related references together so one cannot evict the other before either is returned. */
	tryPutPair(first, second) {
		const firstPayload = encodeRows(first.items);
		const secondPayload = encodeRows(second.items);
		const maxRefs = Math.max(1, this.getMaxRefs());
		if (maxRefs < 2 || firstPayload.totalBytes + secondPayload.totalBytes > MAX_TOTAL_BYTES) {
			this.capacityEvictions += 2;
			return;
		}
		const now = this.now();
		const a = this.createEntry(first, firstPayload, now);
		const b = this.createEntry(second, secondPayload, now);
		this.retain(a);
		this.retain(b);
		this.prune(now, maxRefs);
		return [{ ...a.ref }, { ...b.ref }];
	}
	createEntry(params, { totalItems, totalBytes, snapshot }, now) {
		const id = randomUUID();
		return {
			ref: {
				refId: `ref://${encodeURIComponent(params.sessionId)}/${encodeURIComponent(params.producerTool)}/${id}`,
				createdAt: now,
				ttlMs: Math.max(0, params.ttlMs),
				producerTool: params.producerTool,
				totalItems,
				totalBytes,
				preview: params.preview ?? `${params.producerTool}: ${totalItems} items (${totalBytes} bytes)`
			},
			sessionId: params.sessionId,
			principalId: params.principalId,
			snapshot
		};
	}
	retain(entry) {
		const { ref } = entry;
		this.entries.set(ref.refId, entry);
		if (ref.ttlMs > 0) this.earliestExpiry = Math.min(this.earliestExpiry, ref.createdAt + ref.ttlMs);
		this.totalBytes += ref.totalBytes;
	}
	store(params, payload) {
		const now = this.now();
		const entry = this.createEntry(params, payload, now);
		if (payload.totalBytes > MAX_TOTAL_BYTES) this.capacityEvictions++;
		else this.retain(entry);
		this.prune(now);
		return { ...entry.ref };
	}
	/** Preserve exact content while keeping every row within the smallest supported page. */
	putText(params) {
		const { text } = params;
		const sourceBytes = Buffer.byteLength(text, "utf8");
		if (sourceBytes > MAX_TOTAL_BYTES) return void 0;
		const items = [];
		const rowOverhead = Buffer.byteLength("{\"text\":\"\"}", "utf8");
		let accounted = 2;
		let rowStart = 0;
		let rowBytes = rowOverhead;
		const append = (end) => {
			accounted += rowBytes + (items.length ? 1 : 0);
			if (accounted > MAX_TOTAL_BYTES) return false;
			items.push({ text: text.slice(rowStart, end) });
			rowStart = end;
			rowBytes = rowOverhead;
			return true;
		};
		if (sourceBytes === text.length) for (let i = 0; i < text.length; i++) {
			const bytes = ASCII_JSON_BYTES[text.charCodeAt(i)];
			if (rowBytes + bytes > MAX_TEXT_ROW_BYTES && !append(i)) return void 0;
			rowBytes += bytes;
		}
		else for (let i = 0; i < text.length;) {
			const codePoint = text.codePointAt(i);
			const width = codePoint > 65535 ? 2 : 1;
			const bytes = jsonCodePointBytes(codePoint);
			if (rowBytes + bytes > MAX_TEXT_ROW_BYTES && !append(i)) return void 0;
			rowBytes += bytes;
			i += width;
		}
		if (!append(text.length)) return void 0;
		return this.store(params, {
			snapshot: items,
			totalItems: items.length,
			totalBytes: accounted
		});
	}
	lookup(params) {
		const now = this.now();
		this.prune(now);
		const entry = this.entries.get(params.refId);
		if (!entry || entry.sessionId !== params.sessionId || entry.principalId !== params.principalId) {
			this.misses++;
			return;
		}
		this.hits++;
		this.entries.delete(params.refId);
		this.entries.set(params.refId, entry);
		return entry;
	}
	readFindFile(params) {
		const entry = this.lookup(params);
		if (!entry) return {
			ok: false,
			error: "reference-not-found"
		};
		if (!entry.find || entry.ref.producerTool !== "fast_find") return {
			ok: false,
			error: "find-reference-required"
		};
		if (relative(entry.find.rootDir, params.rootDir) !== "") return {
			ok: false,
			error: "workspace-mismatch"
		};
		if (!Number.isSafeInteger(params.index) || params.index < 0 || params.index >= entry.ref.totalItems) return {
			ok: false,
			error: "invalid-row-index"
		};
		return {
			ok: true,
			file: { ...snapshotRows(entry)[params.index] },
			query: { ...entry.find }
		};
	}
	readField(params) {
		const entry = this.lookup(params);
		const { refId, rowIndex, field, maxBytes } = params;
		if (!entry) return {
			ok: false,
			refId,
			error: "reference-not-found"
		};
		if (typeof rowIndex !== "number" || !Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= entry.ref.totalItems) return {
			ok: false,
			refId,
			error: "invalid-row-index"
		};
		const row = snapshotRows(entry)[rowIndex];
		if (typeof field !== "string" || !Object.prototype.propertyIsEnumerable.call(row, field)) return {
			ok: false,
			refId,
			error: "field-not-found"
		};
		const start = params.start === void 0 ? 0 : params.start;
		if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0) return {
			ok: false,
			refId,
			error: "invalid-field-start"
		};
		if (maxBytes !== void 0 && (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes))) return {
			ok: false,
			refId,
			error: "invalid-max-bytes"
		};
		const value = row[field];
		const object = value !== null && typeof value === "object" ? value : void 0;
		const encoded = typeof value === "string" ? value : (object && entry.jsonFields?.get(object)) ?? JSON.stringify(value);
		if (encoded === void 0) return {
			ok: false,
			refId,
			error: "field-not-found"
		};
		if (start > encoded.length || start > 0 && encoded.codePointAt(start - 1) > 65535) return {
			ok: false,
			refId,
			error: "invalid-field-start"
		};
		const budget = pageByteBudget(maxBytes);
		let end = start;
		let bytes = 2;
		while (end < encoded.length) {
			const point = encoded.codePointAt(end);
			bytes += jsonCodePointBytes(point);
			if (bytes > budget) break;
			end += point > 65535 ? 2 : 1;
		}
		const complete = end === encoded.length;
		if (object && !complete) (entry.jsonFields ??= /* @__PURE__ */ new WeakMap()).set(object, encoded);
		return {
			ok: true,
			refId,
			encoding: typeof value === "string" ? "text" : "json",
			text: encoded.slice(start, end),
			nextStart: complete ? null : end,
			complete
		};
	}
	page(params) {
		const entry = this.lookup(params);
		if (!entry) return {
			ok: false,
			refId: params.refId,
			error: "reference-not-found"
		};
		const { refId, fields: requestedFields, equals } = params;
		if (equals !== void 0 && (equals === null || typeof equals !== "object" || Object.prototype.toString.call(equals) !== "[object Object]")) return {
			ok: false,
			refId,
			error: "invalid-equals"
		};
		const filters = [];
		for (const key in equals) {
			if (!Object.hasOwn(equals, key)) continue;
			if (filters.length === 16) return {
				ok: false,
				refId,
				error: "invalid-equals"
			};
			filters.push([key, equals[key]]);
		}
		if (requestedFields !== void 0 && (!Array.isArray(requestedFields) || requestedFields.length > 32 || requestedFields.includes(void 0) || !requestedFields.every(isProjectionKey))) return {
			ok: false,
			refId,
			error: "invalid-fields"
		};
		const fields = requestedFields?.length ? requestedFields : null;
		const rows = snapshotRows(entry);
		const view = filters.length ? filteredIndex(entry, rows, filters) : void 0;
		const totalFiltered = view?.total ?? rows.length;
		const offset = Math.max(0, Math.floor(params.offset ?? 0));
		const limit = Math.max(1, Math.min(512, Math.floor(params.limit ?? 64)));
		const maxBytes = pageByteBudget(params.maxBytes);
		const pageItems = [];
		let bytesUsed = 2;
		let index = offset;
		let rawIndex = offset;
		if (view && offset < totalFiltered) {
			rawIndex = view.starts[Math.floor(offset / FILTER_STRIDE)];
			let skip = offset % FILTER_STRIDE;
			while (skip > 0) if (matches(rows[rawIndex++], filters)) skip--;
		}
		while (index < totalFiltered && pageItems.length < limit) {
			const rowIndex = rawIndex++;
			const sourceRow = rows[rowIndex];
			if (view && !matches(sourceRow, filters)) continue;
			const projected = fields ? Object.fromEntries(fields.filter((k) => Object.hasOwn(sourceRow, k)).map((k) => [k, sourceRow[k]])) : sourceRow;
			const serialized = JSON.stringify(projected);
			const itemBytes = Buffer.byteLength(serialized, "utf8") + (pageItems.length > 0 ? 1 : 0);
			if (bytesUsed + itemBytes > maxBytes) {
				if (pageItems.length === 0) {
					const fieldNames = Object.keys(projected).filter(isProjectionKey).slice(0, 32);
					return {
						ok: false,
						refId: params.refId,
						error: "row-exceeds-max-bytes",
						rowIndex,
						fieldNames
					};
				}
				break;
			}
			pageItems.push(JSON.parse(serialized));
			bytesUsed += itemBytes;
			index++;
		}
		const complete = index >= totalFiltered;
		return {
			ok: true,
			refId: params.refId,
			items: pageItems,
			totalFiltered,
			offset,
			nextOffset: complete ? null : index,
			complete
		};
	}
	release(sessionId, refId, principalId) {
		this.prune(this.now());
		const entry = this.entries.get(refId);
		if (!entry || entry.sessionId !== sessionId || entry.principalId !== principalId) return false;
		return this.deleteEntry(refId);
	}
	clearSession(sessionId) {
		this.prune(this.now());
		let removed = 0;
		for (const [id, entry] of this.entries) if (entry.sessionId === sessionId && this.deleteEntry(id)) removed++;
		return removed;
	}
	reclaimAll() {
		this.prune(this.now());
		const count = this.entries.size;
		this.entries.clear();
		this.totalBytes = 0;
		this.earliestExpiry = Infinity;
		return count;
	}
	stats() {
		this.prune(this.now());
		let totalItems = 0;
		for (const entry of this.entries.values()) totalItems += entry.ref.totalItems;
		const lookups = this.hits + this.misses;
		return {
			totalRefs: this.entries.size,
			totalBytes: this.totalBytes,
			totalItems,
			hits: this.hits,
			misses: this.misses,
			hitRate: lookups ? this.hits / lookups : null,
			ttlEvictions: this.ttlEvictions,
			capacityEvictions: this.capacityEvictions
		};
	}
};
function pageByteBudget(maxBytes) {
	return Math.max(512, Math.min(65536, Math.floor(maxBytes ?? 16384)));
}
function jsonCodePointBytes(value) {
	if (value === 34 || value === 92 || value === 8 || value === 9 || value === 10 || value === 12 || value === 13) return 2;
	if (value < 32 || value >= 55296 && value <= 57343) return 6;
	if (value < 128) return 1;
	if (value < 2048) return 2;
	return value <= 65535 ? 3 : 4;
}
//#endregion
//#region src/host/tool-registry.ts
const SPECIALIZED_CATALOG = {
	fast_find: {
		description: "Find text. One matching line returns an excerpt. Otherwise files are [path, matchingLines, firstLine]; follow by refId and zero-based page index.",
		keywords: "search grep locate preview 查找 检索 定位 概览"
	},
	fast_follow: {
		description: "Read a selected file at its observed revision. Default: first hit and optional surrounding lines. Use matches to search within it.",
		keywords: "search detail narrow excerpt context 跟进 下钻 缩小 上下文"
	},
	fast_stat: {
		description: "Inspect file/directory metadata, size, line count, binary status, and SHA-256 revision.",
		keywords: "metadata checksum 文件属性 元数据 大小 哈希 行数"
	},
	fast_diff: {
		description: "Preview unified line diff between current file and proposed content without writing.",
		keywords: "compare 差异 对比 比较"
	},
	fast_replace: {
		description: "Batch literal replacement across glob-matched files (dryRun defaults to true).",
		keywords: "bulk replace 跨文件 替换"
	},
	fast_read_table: {
		description: "Parse RFC-4180 CSV/TSV files with quoted fields, column projection, and row paging. When spilled, continue in fast_result with ref.refId and offset=nextOffset, even for an empty preview. A null nextOffset means EOF.",
		keywords: "spreadsheet table columns 表格 读表 列 行"
	},
	fast_analyze_table: {
		description: "Analyze up to 100000 rows of workspace CSV, TSV, Parquet or Excel (.xlsx) data locally with DuckDB. Preview headers, compute column counts, sums, minimum, maximum, average, and optional groups. Excel uses the first worksheet and its first populated row as headers. Use after the user asks to analyze a table.",
		keywords: "spreadsheet table analyze group aggregate sum average CSV TSV Parquet Excel XLSX 数据分析 大表分析 汇总 分组 求和 平均 列统计 十万行"
	},
	fast_result: {
		description: "Page, filter (equals), project (fields), or release cached ref:// results. On row-exceeds-max-bytes use action field with the returned raw rowIndex and one field name; concatenate text chunks using nextStart until null. For json encoding, parse the joined text.",
		keywords: "cache cursor chunk 缓存 引用 分页 分段"
	},
	fast_outline: {
		description: "Read declaration names, signatures and exact line ranges without loading function bodies.",
		keywords: "outline declarations symbols 大纲 声明 符号"
	},
	fast_ast_search: {
		description: "Find syntax patterns with ast-grep metavariables. Returns exact revisions and optional line context.",
		keywords: "syntax pattern 语法 搜索 模式匹配"
	},
	fast_ast_rewrite: {
		description: "Preview a syntax-pattern rewrite, or apply it using the exact file revisions from that preview.",
		keywords: "syntax rewrite 语法 改写 重构"
	},
	fast_repo_map: {
		description: "Return a credential-filtered repository map of paths and signatures within a token budget.",
		keywords: "repository map 仓库 地图 项目结构"
	}
};
const FAST_OPS_RESULTS_SERVICE = "fastOpsResults";
var FastOpsController = class {
	cache;
	counters = {
		toolCalls: 0,
		batchCalls: 0,
		filesReadInBatches: 0,
		cacheSpills: 0,
		toolsActivated: 0,
		astCalls: 0,
		denoiseTokensSaved: 0,
		spillTokensSaved: 0
	};
	activated = /* @__PURE__ */ new WeakMap();
	suggested = /* @__PURE__ */ new WeakMap();
	applied = /* @__PURE__ */ new WeakMap();
	liveAgents = /* @__PURE__ */ new Set();
	applying = false;
	childEnvironment() {
		return getHostService(this.ctx, "desktopPrivacyShield")?.childEnvironment();
	}
	ctx;
	getSettings;
	constructor(options) {
		this.ctx = options.ctx;
		this.getSettings = options.getSettings;
		this.cache = new ResultCache({ getMaxRefs: () => this.getSettings().maxCachedRefs });
	}
	cacheScope(agent, requireSession = false) {
		const sessionId = agent?.session?.id || (requireSession ? void 0 : agent?.id || "default");
		if (!sessionId) return void 0;
		const userScope = getHostService(this.ctx, "userScope");
		const scope = userScope?.currentScope?.() ?? userScope?.desktopScope?.();
		if (userScope && !scope?.principalId) return void 0;
		if (scope && userScope?.canAccess && (requireSession || scope.source === "remote")) {
			if (!userScope.canAccess(scope, {
				kind: "session",
				sessionId
			}).allowed) return void 0;
		}
		return {
			sessionId,
			principalId: scope?.principalId
		};
	}
	async isAstAvailable() {
		return isNativeAstAvailable();
	}
	tableAnalysisState(agent) {
		const settings = this.getSettings();
		if (!settings.enabled || !this.cacheScope(agent, true)) return "unavailable";
		return settings.lazySpecializedTools && !this.activated.get(agent)?.has("fast_analyze_table") ? "available" : "connected";
	}
	enableTableAnalysis(agent) {
		if (this.tableAnalysisState(agent) === "unavailable") return false;
		this.revealTool("fast_analyze_table", agent);
		return true;
	}
	putText(input) {
		const settings = this.getSettings();
		if (!settings.enabled || !input.agent) return void 0;
		const scope = this.cacheScope(input.agent, true);
		if (!scope) return void 0;
		const ref = this.cache.putText({
			...scope,
			producerTool: input.producerTool,
			text: input.text,
			preview: input.preview,
			ttlMs: settings.resultCacheTtlMs
		});
		if (!ref) return void 0;
		this.recordSpill(input.agent);
		return ref;
	}
	recordSpill(agent) {
		this.counters.cacheSpills++;
		this.revealTool("fast_result", agent);
	}
	revealTool(name, agent) {
		if (!agent) return;
		const activated = this.activatedSetFor(agent);
		if (!activated.has(name)) {
			activated.add(name);
			this.counters.toolsActivated++;
			try {
				this.reapply(agent);
			} catch {}
		}
	}
	projectCommandResult(exec, result, decision) {
		if (!["bash", "pwsh"].includes(exec.name) || result.isError || decision.kind !== "accept" || decision.content !== void 0 || decision.value !== void 0) return decision;
		const args = exec.arguments;
		const original = result.content[0];
		if (typeof args?.command !== "string" || result.content.length !== 1 || original?.type !== "text") return decision;
		const shell = result.value;
		if (shell?.kind !== void 0 && shell.kind !== "foreground" || shell?.stderr?.truncated) return decision;
		const settings = this.getSettings();
		if (shell?.stdout?.truncated) {
			const { text: preview, spillPath } = shell.stdout;
			if (!settings.enabled || !this.cacheScope(exec.agent, true) || shell.kind !== "foreground" || !Number.isInteger(shell.exitCode) || shell.signal !== null || shell.timedOut || typeof preview !== "string" || typeof spillPath !== "string" || !isAbsolute(spillPath) || !original.text.startsWith(`${preview}\n[output truncated; full output: ${spillPath}]`)) return decision;
			const compact = denoiseTestOutputPreview(preview, args.command, settings.denoise);
			if (compact === void 0) return decision;
			const text = compact + original.text.slice(preview.length);
			this.counters.denoiseTokensSaved += Math.max(0, Math.floor((original.text.length - text.length) / 4));
			return {
				...decision,
				content: [{
					...original,
					text
				}]
			};
		}
		if (/(?:^|\n)\[output truncated; full output:/u.test(original.text)) return decision;
		const compact = denoiseCommandOutput(original.text, args.command, settings.denoise);
		if (compact === void 0) return decision;
		const ref = this.putText({
			agent: exec.agent,
			producerTool: exec.name,
			text: original.text
		});
		if (!ref) return decision;
		const rawBytes = Buffer.byteLength(original.text, "utf8");
		const projectedBytes = Buffer.byteLength(compact, "utf8");
		const text = `${compact}\n[compressed ${rawBytes} B -> ${projectedBytes} B, saved ~${Math.round((1 - projectedBytes / rawBytes) * 100)}%; full raw output: ${ref.refId} via fast_result]`;
		this.counters.denoiseTokensSaved += Math.max(0, Math.floor((original.text.length - text.length) / 4));
		return {
			...decision,
			content: [{
				...original,
				text
			}]
		};
	}
	recordSpillSavings(requestedBytes, inlinePayload) {
		if (requestedBytes <= 0) return;
		const serialized = typeof inlinePayload === "string" ? inlinePayload : JSON.stringify(inlinePayload);
		const inlineBytes = Buffer.byteLength(serialized ?? "", "utf8");
		this.counters.spillTokensSaved += Math.floor(Math.max(0, requestedBytes - inlineBytes) / 4);
	}
	activatedSetFor(agent) {
		if (!agent || typeof agent !== "object") return /* @__PURE__ */ new Set();
		let set = this.activated.get(agent);
		if (!set) {
			set = /* @__PURE__ */ new Set();
			this.activated.set(agent, set);
		}
		return set;
	}
	denyListFor(agent) {
		const settings = this.getSettings();
		if (!settings.enabled) return [...ALL_FAST_OPS_TOOLS];
		if (!settings.lazySpecializedTools) return ["fast_discover"];
		const revealed = this.activatedSetFor(agent);
		const hints = settings.batchingGuidance ? this.suggested.get(agent)?.names : void 0;
		return SPECIALIZED_TOOLS.filter((name) => !revealed.has(name) && !hints?.has(name));
	}
	releaseAgent(agent) {
		if (!agent || typeof agent !== "object") return;
		const prev = this.applied.get(agent);
		if (!prev) return;
		this.applied.delete(agent);
		try {
			prev.dispose();
		} catch {}
	}
	applyToAgent(agent) {
		if (this.applying || !agent || typeof agent !== "object") return;
		this.liveAgents.add(agent);
		const settings = this.getSettings();
		if (!settings.enabled || !settings.batchingGuidance || !settings.lazySpecializedTools) this.suggested.delete(agent);
		this.applying = true;
		try {
			const scoped = agent.ctx?.get?.("tools") ?? agent.ctx?.tools;
			if (typeof scoped?.restrict !== "function") return;
			let deny = this.denyListFor(agent);
			if (typeof scoped.view === "function") {
				const known = scoped.view(agent)?.restrictableNames;
				if (known) deny = deny.filter((name) => known.has(name));
			}
			const key = deny.slice().sort().join(",");
			const prev = this.applied.get(agent);
			if (prev && prev.key === key) return;
			this.releaseAgent(agent);
			if (deny.length === 0) return;
			this.applied.set(agent, {
				key,
				dispose: scoped.restrict({ deny })
			});
		} finally {
			this.applying = false;
		}
	}
	reapply(agent) {
		if (agent !== void 0) {
			this.applyToAgent(agent);
			return;
		}
		for (const live of this.liveAgents) this.applyToAgent(live);
	}
	mount() {
		const disposers = [];
		const ctxAny = this.ctx;
		if (typeof ctxAny.on === "function") {
			disposers.push(ctxAny.on("agent/created", (payload) => {
				this.applyToAgent(payload?.agent);
			}));
			disposers.push(ctxAny.on("agent/disposed", (payload) => {
				this.releaseAgent(payload?.agent);
				if (payload?.agent) {
					this.liveAgents.delete(payload.agent);
					this.suggested.delete(payload.agent);
				}
			}));
			disposers.push(ctxAny.on("agent/inbox/claimed", ({ agent, message, turn }) => {
				const previous = this.suggested.get(agent);
				if (previous && previous.turn !== turn) this.suggested.delete(agent);
				const settings = this.getSettings();
				if (settings.enabled && settings.batchingGuidance && settings.lazySpecializedTools && agent.session?.id && agent.session.header?.origin !== "subagent" && getHostService(this.ctx, "userScope")?.currentScope?.()?.source !== "remote" && message.source?.kind === "user" && message.source.principal === void 0 && Array.isArray(message.content)) {
					let text = "";
					for (const block of message.content) {
						if (block.type !== "text" || typeof block.text !== "string") continue;
						text += block.text.slice(0, 2048 - text.length) + "\n";
						if (text.length >= 2048) break;
					}
					const names = this.suggested.get(agent)?.names ?? /* @__PURE__ */ new Set();
					for (const name of suggestedReads(text)) {
						if (names.size >= 2) break;
						if (!this.activated.get(agent)?.has(name)) names.add(name);
					}
					if (names.size) this.suggested.set(agent, {
						turn,
						names
					});
				}
				if (previous || this.suggested.has(agent)) this.applyToAgent(agent);
			}));
			disposers.push(ctxAny.on("agent/turn-stopping", ({ agent, turn }) => {
				if (this.suggested.get(agent)?.turn !== turn) return;
				this.suggested.delete(agent);
				this.applyToAgent(agent);
			}));
			disposers.push(ctxAny.on("agent/pre-step", async (payload, next) => {
				try {
					this.applyToAgent(payload?.agent);
				} catch {}
				return typeof next === "function" ? next() : void 0;
			}));
			disposers.push(ctxAny.on("tools/change", () => {
				this.reapply();
			}));
			disposers.push(ctxAny.on("tools/post-execute", async (exec, result, next) => {
				const decision = await next();
				try {
					return this.projectCommandResult(exec, result, decision);
				} catch {
					return decision;
				}
			}));
		}
		const mountPrompt = (systemPrompt) => {
			if (!systemPrompt.section) return;
			const stopPrompt = systemPrompt.section({
				name: "dsh:fast-ops",
				order: 45,
				text: () => {
					const settings = this.getSettings();
					if (!settings.enabled || !settings.batchingGuidance) return "";
					return [
						"nbfast: Prefer workspace tools over shell loops. Locate paths with fast_search mode=glob, text with mode=grep (view=find then fast_follow, or view=matches for context).",
						"Batch known paths and ranges in one fast_read_files call (up to 32). For requested edits use fast_edit_batch with the returned revision.",
						"Project structure: fast_repo_map. Symbols: fast_outline. Syntax: fast_ast_search. Preview fast_ast_rewrite before applying with revisions.",
						"Use fast_read_table for CSV/TSV rows and fast_analyze_table for requested CSV, TSV, Parquet or Excel summaries and grouping.",
						...settings.lazySpecializedTools ? ["If a specialist is missing, use fast_discover with query=\"select:fast_outline\" or a task keyword."] : []
					].join("\n");
				}
			});
			if (typeof stopPrompt === "function") disposers.push(stopPrompt);
		};
		const existingPrompt = getHostService(this.ctx, "systemPrompt");
		if (existingPrompt) mountPrompt(existingPrompt);
		else if (typeof this.ctx.inject === "function") try {
			const stopInject = this.ctx.inject(["systemPrompt"], (scoped) => {
				if (scoped?.systemPrompt) mountPrompt(scoped.systemPrompt);
			});
			if (typeof stopInject === "function") disposers.push(stopInject);
			else if (stopInject && typeof stopInject.dispose === "function") disposers.push(() => stopInject.dispose?.());
		} catch {}
		const mountTools = (tools) => {
			if (!tools.register) return;
			const reg = (spec, compact = false) => {
				const stop = tools.register({
					...spec,
					execute: (args, exec) => {
						if (spec.name !== "fast_discover") this.counters.toolCalls++;
						return spec.execute(args, exec);
					},
					output: {
						schema: {
							type: "object",
							additionalProperties: true
						},
						render: (args, value) => [{
							type: "text",
							text: typeof value === "string" ? value : JSON.stringify(value, null, (typeof compact === "function" ? compact(args) : compact) ? void 0 : 2)
						}]
					}
				});
				if (typeof stop === "function") disposers.push(stop);
			};
			const codeSelection = {
				path: {
					type: "string",
					description: "Workspace path or glob, default \".\"."
				},
				include: {
					type: "array",
					items: { type: "string" },
					maxItems: 32
				}
			};
			const pattern = {
				type: "string",
				minLength: 1,
				maxLength: 1e3,
				description: "ast-grep pattern such as ctx.on($EVENT, $HANDLER)."
			};
			const noWorkspace = {
				ok: false,
				error: "workspace-unavailable"
			};
			const inSearchSession = (execute) => async (args, exec) => {
				this.counters.batchCalls++;
				const scope = this.cacheScope(exec?.agent, true);
				if (!scope) return {
					ok: false,
					error: "session-unavailable"
				};
				const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
				if (!root) return noWorkspace;
				const settings = this.getSettings();
				return execute(root, args ?? {}, {
					...scope,
					cache: this.cache,
					maxInlineBytes: settings.maxInlineBytes,
					ttlMs: settings.resultCacheTtlMs,
					signal: exec?.signal
				}, exec?.agent);
			};
			const searchPattern = {
				type: "string",
				minLength: 1,
				maxLength: 1e3
			};
			const offset = {
				type: "integer",
				minimum: 0
			};
			const find = inSearchSession(async (root, args, options, agent) => {
				const result = await findWorkspace(root, args, options);
				if ("refId" in result && result.refId) this.revealTool("fast_follow", agent);
				return result;
			});
			const searchTool = (name, required, properties, execute) => reg({
				name,
				description: SPECIALIZED_CATALOG[name].description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required,
					properties
				},
				execute
			}, true);
			searchTool("fast_find", ["pattern"], {
				pattern: searchPattern,
				path: { type: "string" },
				include: codeSelection.include,
				literal: {
					type: "boolean",
					default: true
				},
				caseSensitive: { type: "boolean" },
				includeHidden: { type: "boolean" },
				offset,
				limit: {
					type: "integer",
					minimum: 1,
					maximum: 48
				}
			}, find);
			searchTool("fast_follow", ["refId", "index"], {
				refId: { type: "string" },
				index: offset,
				view: {
					type: "string",
					enum: ["lines", "matches"]
				},
				line: {
					type: "integer",
					minimum: 1
				},
				before: {
					type: "integer",
					minimum: 0,
					maximum: 20
				},
				after: {
					type: "integer",
					minimum: 0,
					maximum: 20
				},
				pattern: {
					...searchPattern,
					description: "Optional literal in matches view."
				},
				offset,
				limit: {
					type: "integer",
					minimum: 1,
					maximum: 20
				}
			}, inSearchSession(async (root, args, options, agent) => {
				const result = await followSearch(root, args, options);
				if ("refId" in result && result.refId) this.recordSpill(agent);
				return result;
			}));
			reg({
				name: "fast_read_files",
				description: "Read 1-32 UTF-8 workspace file line ranges in one call, returning per-file SHA-256 revision and content (or ref:// cache handle when oversized).",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["files"],
					properties: { files: {
						type: "array",
						minItems: 1,
						maxItems: 32,
						items: {
							type: "object",
							additionalProperties: false,
							required: ["path"],
							properties: {
								path: { type: "string" },
								expectedRevision: {
									type: "string",
									pattern: "^[a-f0-9]{64}$",
									description: "Only return text from this observed file revision."
								},
								preserveLineEndings: {
									type: "boolean",
									description: "Keep original line endings in the range for exact edits."
								},
								offset: {
									type: "integer",
									description: "1-based start line; default 1."
								},
								limit: {
									type: "integer",
									description: "1-2000 lines; default 200."
								}
							}
						}
					} }
				},
				execute: async (args, exec) => {
					this.counters.batchCalls++;
					const files = Array.isArray(args?.files) ? args.files : [];
					this.counters.filesReadInBatches += files.length;
					const settings = this.getSettings();
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					const result = await readFilesBatch(root, files, {
						...this.cacheScope(exec?.agent),
						maxInlineBytes: settings.maxInlineBytes,
						ttlMs: settings.resultCacheTtlMs,
						cache: this.cache
					});
					if (result.spilled) {
						this.recordSpill(exec?.agent);
						this.recordSpillSavings(result.ref?.totalBytes ?? 0, result);
					}
					return result;
				}
			});
			reg({
				name: "fast_search",
				description: "Search workspace files by glob or grep. Opt into merged line context and exact file revisions when needed for explanation or a follow-up edit.",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["mode"],
					properties: {
						mode: {
							type: "string",
							enum: ["glob", "grep"]
						},
						view: {
							type: "string",
							enum: [
								"files",
								"matches",
								"find"
							],
							description: "Grep: find returns a single hit or [path,count,firstLine] tuples for fast_follow (literal by default). Files lists revisions. Matches centers a 240-unit excerpt with 1-based UTF-16 columns and exclusive endColumn. Omit for line previews."
						},
						expectedRevision: {
							type: "string",
							pattern: "^[a-f0-9]{64}$",
							description: "For matches view on an explicit file: require its previous SHA-256."
						},
						path: {
							type: "string",
							description: "Relative workspace file or directory; default \".\"."
						},
						include: {
							type: "array",
							items: { type: "string" }
						},
						pattern: {
							type: "string",
							description: "Required for grep."
						},
						literal: { type: "boolean" },
						caseSensitive: { type: "boolean" },
						includeHidden: { type: "boolean" },
						offset: { type: "integer" },
						limit: { type: "integer" },
						contextLines: {
							type: "integer",
							minimum: 0,
							maximum: 5,
							description: "Optional lines before and after each grep match. Returns merged excerpts for this match page, or contextRef for fast_result. Defaults to 0."
						}
					}
				},
				execute: async (args, exec) => {
					if (args?.view === "find") {
						if (args.mode !== "grep") return {
							ok: false,
							error: "view-requires-grep"
						};
						if (args.expectedRevision !== void 0 || args.contextLines !== void 0) return {
							ok: false,
							error: "use-matches-for-revision-or-context"
						};
						return find(args, exec);
					}
					this.counters.batchCalls++;
					const settings = this.getSettings();
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					let requestedBytes = 0;
					const res = await searchWorkspace(root, args, {
						...this.cacheScope(exec?.agent),
						maxInlineBytes: settings.maxInlineBytes,
						ttlMs: settings.resultCacheTtlMs,
						cache: this.cache,
						signal: exec?.signal,
						onPageSpill: (bytes) => {
							requestedBytes = bytes;
						}
					});
					if ("spilled" in res && res.spilled) {
						this.recordSpill(exec?.agent);
						this.recordSpillSavings(requestedBytes, res);
					}
					return res;
				}
			}, (args) => !!args && typeof args === "object" && "view" in args && args.view === "find");
			reg({
				name: "fast_edit_batch",
				description: "Apply 1-100 non-overlapping unique text replacements atomically with required SHA-256 expectedRevision CAS check.",
				parameters: {
					type: "object",
					additionalProperties: false,
					required: [
						"path",
						"expectedRevision",
						"edits"
					],
					properties: {
						path: { type: "string" },
						expectedRevision: {
							type: "string",
							description: "64-hex SHA-256 revision from fast_read_files or fast_stat."
						},
						dryRun: {
							type: "boolean",
							description: "Preview diff without writing; default false."
						},
						edits: {
							type: "array",
							items: {
								type: "object",
								additionalProperties: false,
								required: ["oldText", "newText"],
								properties: {
									oldText: { type: "string" },
									newText: { type: "string" }
								}
							}
						}
					}
				},
				execute: (args, exec) => {
					this.counters.batchCalls++;
					return withEditWorkspace(this.ctx, exec, args?.dryRun === true, (root, _agent, checkWrite) => editFilesBatch(root, args, checkWrite));
				}
			});
			reg({
				name: "fast_discover",
				description: "Discover nbfast tools for repository maps, symbols, syntax search, file stats, diffs, bulk edits, tables and cached results. List or activate for the next step.",
				parameters: {
					type: "object",
					additionalProperties: false,
					properties: {
						query: {
							type: "string",
							description: "English or Chinese keyword, select:<tool_name>, or all."
						},
						action: {
							type: "string",
							enum: ["activate", "list"],
							description: "Default: activate. List without a query to browse all specialized tools."
						}
					}
				},
				execute: (args, exec) => {
					const list = args?.action === "list";
					const matched = discoverTools(String(args?.query ?? ""), list, SPECIALIZED_CATALOG);
					const catalog = matched.map((name) => ({
						name,
						description: SPECIALIZED_CATALOG[name].description
					}));
					if (list) return {
						activated: [],
						catalog,
						note: "Use select:<tool_name> to activate a tool."
					};
					if (!exec?.agent) return {
						activated: [],
						catalog,
						note: "Activation requires an active agent."
					};
					const set = this.activatedSetFor(exec.agent);
					for (const name of matched) if (!set.has(name)) {
						set.add(name);
						this.counters.toolsActivated++;
					}
					this.reapply(exec.agent);
					return {
						activated: matched,
						catalog,
						note: matched.length > 0 ? "Activated for the next step in this session." : `No match. Available: ${SPECIALIZED_TOOLS.join(", ")}`
					};
				}
			});
			reg({
				name: "fast_stat",
				description: SPECIALIZED_CATALOG.fast_stat.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["path"],
					properties: { path: { type: "string" } }
				},
				execute: async (args, exec) => {
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					return root ? statFile(root, String(args?.path ?? "")) : noWorkspace;
				}
			});
			reg({
				name: "fast_diff",
				description: SPECIALIZED_CATALOG.fast_diff.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["path", "content"],
					properties: {
						path: { type: "string" },
						content: { type: "string" }
					}
				},
				execute: async (args, exec) => {
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					return root ? diffPreview(root, String(args?.path ?? ""), String(args?.content ?? "")) : noWorkspace;
				}
			});
			reg({
				name: "fast_replace",
				description: SPECIALIZED_CATALOG.fast_replace.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["oldText", "newText"],
					properties: {
						oldText: { type: "string" },
						newText: { type: "string" },
						path: {
							type: "string",
							description: "Relative workspace file or directory."
						},
						include: {
							type: "array",
							items: { type: "string" }
						},
						dryRun: {
							type: "boolean",
							description: "Preview without modifying files; default true."
						}
					}
				},
				execute: (args, exec) => withEditWorkspace(this.ctx, exec, args?.dryRun !== false, (root, _agent, checkWrite) => replaceAcrossFiles(root, args, checkWrite))
			});
			reg({
				name: "fast_read_table",
				description: SPECIALIZED_CATALOG.fast_read_table.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["path"],
					properties: {
						path: { type: "string" },
						delimiter: {
							type: "string",
							enum: [",", "	"]
						},
						offset: { type: "integer" },
						limit: { type: "integer" },
						columns: {
							type: "array",
							items: { type: "string" }
						}
					}
				},
				execute: async (args, exec) => {
					const settings = this.getSettings();
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					let requestedBytes = 0;
					const res = await readTableFile(root, args, {
						...this.cacheScope(exec?.agent),
						maxInlineBytes: settings.maxInlineBytes,
						ttlMs: settings.resultCacheTtlMs,
						cache: this.cache,
						onPageSpill: (bytes) => {
							requestedBytes = bytes;
						}
					});
					if ("spilled" in res && res.spilled) {
						this.recordSpill(exec?.agent);
						this.recordSpillSavings(requestedBytes, res);
					}
					return res;
				}
			});
			reg({
				name: "fast_analyze_table",
				description: SPECIALIZED_CATALOG.fast_analyze_table.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["path"],
					properties: {
						path: {
							type: "string",
							maxLength: 4096,
							description: "CSV, TSV, Parquet or XLSX path relative to the current workspace."
						},
						columns: {
							type: "array",
							maxItems: 12,
							items: {
								type: "string",
								minLength: 1,
								maxLength: 128
							},
							description: "Exact header names for count, sum, minimum, maximum and average. Omit to preview headers and rows."
						},
						groupBy: {
							type: "string",
							minLength: 1,
							maxLength: 128,
							description: "Exact header to group by. Group results are ordered by row count."
						},
						head: {
							type: "integer",
							minimum: 0,
							maximum: 10,
							description: "Preview row count, default 3."
						},
						groupLimit: {
							type: "integer",
							minimum: 1,
							maximum: 50,
							description: "Maximum groups to return, default 20."
						}
					}
				},
				execute: async (args, exec) => {
					const agent = exec?.agent;
					const scope = this.cacheScope(agent, true);
					if (!scope) return {
						ok: false,
						error: "session-unavailable"
					};
					const users = getHostService(this.ctx, "userScope");
					const device = users?.currentScope?.()?.deviceId;
					const root = await resolveCodeWorkspace(this.ctx, agent, exec?.signal);
					if (!root) return noWorkspace;
					const result = await analyzeTableFile(root, args, exec?.signal);
					if (!result.ok) return result;
					const currentRoot = await resolveCodeWorkspace(this.ctx, agent, exec?.signal);
					const currentScope = this.cacheScope(agent, true);
					if (!currentRoot || relative(root, currentRoot) !== "" || currentScope?.sessionId !== scope.sessionId || currentScope.principalId !== scope.principalId || users?.currentScope?.()?.deviceId !== device) return noWorkspace;
					const text = JSON.stringify(result);
					if (Buffer.byteLength(text, "utf8") <= this.getSettings().maxInlineBytes) return result;
					const ref = this.putText({
						agent,
						producerTool: "fast_analyze_table",
						text
					});
					if (!ref) return {
						ok: false,
						error: "result-exceeds-cache-capacity"
					};
					return {
						ok: true,
						path: result.path,
						totalRows: result.totalRows,
						columnCount: result.columnCount,
						...result.groupCount === void 0 ? {} : { groupCount: result.groupCount },
						sourceIsUntrusted: true,
						refId: ref.refId,
						resultEncoding: "json-text"
					};
				}
			}, true);
			reg({
				name: "fast_outline",
				description: SPECIALIZED_CATALOG.fast_outline.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					properties: {
						...codeSelection,
						maxSymbols: {
							type: "integer",
							minimum: 1,
							maximum: 200
						}
					}
				},
				execute: async (args, exec) => {
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					this.counters.astCalls++;
					return outlineWorkspace(root, args ?? {}, exec?.signal, this.childEnvironment());
				}
			});
			reg({
				name: "fast_ast_search",
				description: SPECIALIZED_CATALOG.fast_ast_search.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["pattern"],
					properties: {
						...codeSelection,
						pattern,
						offset: {
							type: "integer",
							minimum: 0
						},
						limit: {
							type: "integer",
							minimum: 1,
							maximum: 100
						},
						contextLines: {
							type: "integer",
							minimum: 0,
							maximum: 5
						}
					}
				},
				execute: async (args, exec) => {
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					this.counters.astCalls++;
					const result = await searchAst(root, args ?? {}, exec?.signal, this.childEnvironment());
					if (!result.context?.length) return result;
					const text = JSON.stringify(result.context);
					if (Buffer.byteLength(text, "utf8") <= this.getSettings().maxInlineBytes) return result;
					const contextRef = this.putText({
						agent: exec?.agent,
						producerTool: "fast_ast_search",
						text
					});
					if (contextRef) this.recordSpillSavings(Buffer.byteLength(text, "utf8"), contextRef);
					return contextRef ? {
						...result,
						context: [],
						contextRef,
						contextEncoding: "json-text"
					} : result;
				}
			});
			reg({
				name: "fast_ast_rewrite",
				description: SPECIALIZED_CATALOG.fast_ast_rewrite.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["pattern", "replacement"],
					properties: {
						...codeSelection,
						pattern,
						replacement: {
							type: "string",
							maxLength: 8192
						},
						dryRun: {
							type: "boolean",
							description: "Preview changes by default."
						},
						expectedRevisions: {
							type: "object",
							description: "Required to apply changes. Use the exact path-to-revision pairs returned by the preview.",
							additionalProperties: {
								type: "string",
								pattern: "^[a-f0-9]{64}$"
							}
						}
					}
				},
				execute: (args, exec) => withEditWorkspace(this.ctx, exec, args?.dryRun !== false, (root, agent, checkWrite) => {
					this.counters.astCalls++;
					return rewriteAst(root, args ?? {}, {
						signal: exec?.signal,
						environment: this.childEnvironment(),
						checkWrite,
						beforeWrite: async (paths) => {
							await getHostService(this.ctx, "workspaceCheckpoints")?.beforeWorkspaceWrite({
								agent,
								workspacePath: root,
								paths,
								tool: "fast_ast_rewrite"
							});
						}
					});
				})
			});
			reg({
				name: "fast_repo_map",
				description: SPECIALIZED_CATALOG.fast_repo_map.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					properties: {
						...codeSelection,
						maxTokens: {
							type: "integer",
							minimum: 40,
							maximum: 12e3
						}
					}
				},
				execute: async (args, exec) => {
					const root = await resolveCodeWorkspace(this.ctx, exec?.agent, exec?.signal);
					if (!root) return noWorkspace;
					this.counters.astCalls++;
					return mapRepository(root, args ?? {}, exec?.signal, this.childEnvironment());
				}
			});
			reg({
				name: "fast_result",
				description: SPECIALIZED_CATALOG.fast_result.description,
				parameters: {
					type: "object",
					additionalProperties: false,
					required: ["action", "refId"],
					properties: {
						action: {
							type: "string",
							enum: [
								"page",
								"release",
								"field"
							]
						},
						refId: { type: "string" },
						offset: { type: "integer" },
						limit: { type: "integer" },
						maxBytes: { type: "integer" },
						fields: {
							type: "array",
							maxItems: 32,
							items: {
								type: "string",
								maxLength: 128
							}
						},
						equals: {
							type: "object",
							maxProperties: 16
						},
						rowIndex: {
							type: "integer",
							minimum: 0,
							description: "For field reads: original zero-based row, before equals filtering."
						},
						field: {
							type: "string",
							description: "Exact top-level field name for action field."
						},
						start: {
							type: "integer",
							minimum: 0,
							description: "UTF-16 offset for action field. Start at zero and pass the returned nextStart to continue."
						}
					}
				},
				execute: (args, exec) => {
					const scope = this.cacheScope(exec?.agent);
					const refId = String(args?.refId ?? "");
					if (!scope) return {
						ok: false,
						refId,
						error: "reference-not-found"
					};
					if (args?.action === "release") return {
						ok: true,
						released: this.cache.release(scope.sessionId, refId, scope.principalId)
					};
					if (args?.action === "field") return this.cache.readField({
						...scope,
						refId,
						rowIndex: args.rowIndex,
						field: args.field,
						start: args.start,
						maxBytes: args.maxBytes
					});
					return this.cache.page({
						...scope,
						refId,
						offset: typeof args?.offset === "number" ? args.offset : void 0,
						limit: typeof args?.limit === "number" ? args.limit : void 0,
						maxBytes: typeof args?.maxBytes === "number" ? args.maxBytes : void 0,
						fields: args?.fields,
						equals: args?.equals
					});
				}
			});
		};
		const existingTools = getHostService(this.ctx, "tools");
		if (existingTools) mountTools(existingTools);
		else if (typeof this.ctx.inject === "function") try {
			const stopInject = this.ctx.inject(["tools"], (scoped) => {
				if (scoped?.tools) mountTools(scoped.tools);
			});
			if (typeof stopInject === "function") disposers.push(stopInject);
			else if (stopInject && typeof stopInject.dispose === "function") disposers.push(() => stopInject.dispose?.());
		} catch {}
		return () => {
			for (const agent of this.liveAgents) this.releaseAgent(agent);
			this.liveAgents.clear();
			this.cache.reclaimAll();
			for (const dispose of disposers) try {
				dispose();
			} catch {}
		};
	}
};
//#endregion
//#region src/index.ts
const routePrefixes = [ROUTE_PREFIX, "/api/dsh-fast-ops"];
var SettingsBodyTooLarge = class extends Error {};
async function readJsonBody(request) {
	const chunks = [];
	let total = 0;
	if (Symbol.asyncIterator in request && typeof request[Symbol.asyncIterator] === "function") for await (const chunk of request) {
		const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
		total += buf.byteLength;
		if (total > 64 * 1024) throw new SettingsBodyTooLarge();
		chunks.push(buf);
	}
	const text = Buffer.concat(chunks).toString("utf8").trim();
	return text === "" ? void 0 : JSON.parse(text);
}
function isAuthorizedRequest(ctx, request, peer) {
	const addr = request.socket?.remoteAddress;
	if (addr !== void 0 && ![
		"127.0.0.1",
		"::1",
		"::ffff:127.0.0.1"
	].includes(addr)) return false;
	if (request.headers["x-nbfast"] !== "1" && request.headers["x-dsh-fast-ops"] !== "1") return false;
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
function apply(ctx) {
	const home = resolveSettingsHome();
	let cachedSettings = defaultSettings();
	const controller = new FastOpsController({
		ctx,
		getSettings: () => cachedSettings
	});
	ctx.provide(FAST_OPS_RESULTS_SERVICE, { putText: (input) => controller.putText(input) });
	ctx.provide("fastOpsTableCapability", {
		state: controller.tableAnalysisState.bind(controller),
		enable: controller.enableTableAnalysis.bind(controller)
	});
	const initialSettings = readSettings(home).then((loaded) => {
		cachedSettings = loaded;
		controller.reapply();
	}).catch(() => {});
	const handleRequest = async (request, response, peer) => {
		if (!isAuthorizedRequest(ctx, request, peer)) {
			sendJson(response, 403, { error: "forbidden" });
			return;
		}
		const url = new URL(request.url ?? "/", "http://localhost");
		const prefix = routePrefixes.find((base) => url.pathname.startsWith(base + "/"));
		const path = prefix && url.pathname.slice(prefix.length);
		const method = (request.method ?? "GET").toUpperCase();
		try {
			await initialSettings;
			if (method === "GET" && path === "/state") {
				sendJson(response, 200, {
					settings: cachedSettings,
					counters: controller.counters,
					astAvailable: await controller.isAstAvailable(),
					cache: controller.cache.stats()
				});
				return;
			}
			if (method === "GET" && path === "/settings") {
				cachedSettings = await readSettings(home);
				controller.reapply();
				sendJson(response, 200, { settings: cachedSettings });
				return;
			}
			if (method === "POST" && path === "/settings") {
				let body;
				try {
					body = await readJsonBody(request);
				} catch (error) {
					sendJson(response, error instanceof SettingsBodyTooLarge ? 413 : 400, { error: "invalid-settings-body" });
					return;
				}
				if (!body || typeof body !== "object" || Array.isArray(body)) {
					sendJson(response, 400, { error: "invalid-settings-body" });
					return;
				}
				const saved = await writeSettingsAtomic(body, home);
				cachedSettings = saved.settings;
				controller.reapply();
				sendJson(response, 200, saved);
				return;
			}
			if (method === "POST" && path === "/cache/reclaim") {
				sendJson(response, 200, {
					reclaimed: controller.cache.reclaimAll(),
					cache: controller.cache.stats()
				});
				return;
			}
			sendJson(response, 404, { error: "not-found" });
		} catch (error) {
			sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
		}
	};
	ctx.effect(() => controller.mount());
	const mountWebServer = (webServer) => {
		const stops = routePrefixes.flatMap((prefix) => {
			if (webServer.register) return [webServer.register({
				path: prefix,
				kind: "prefix",
				handler: handleRequest
			})];
			return [
				["GET", "/state"],
				["GET", "/settings"],
				["POST", "/settings"],
				["POST", "/cache/reclaim"]
			].map(([method, path]) => webServer.route?.(method, prefix + path, handleRequest));
		});
		return () => {
			for (const stop of stops) stop?.();
		};
	};
	const existingWebServer = getHostService(ctx, "webServer");
	if (existingWebServer) ctx.effect(() => mountWebServer(existingWebServer));
	else if (typeof ctx.inject === "function") ctx.inject(["webServer"], (scoped) => {
		const ws = scoped?.webServer ?? getHostService(ctx, "webServer");
		if (!ws) return;
		return mountWebServer(ws);
	});
}
//#endregion
export { ALL_FAST_OPS_TOOLS, FAST_OPS_RESULTS_SERVICE, FastOpsController, INLINE_BYTE_OPTIONS, PACKAGE_ID, REQUEST_HEADER, RESIDENT_TOOLS, ROUTE_PREFIX, ResultCache, SETTINGS_FILE, SPECIALIZED_TOOLS, TTL_MS_OPTIONS, apply, buildCompactDiff, defaultSettings, diffPreview, editFilesBatch, normalizeSettings, parseDelimitedTable, readFilesBatch, readSettings, readTableFile, replaceAcrossFiles, resolveSettingsHome as resolveDshHome, resolveSafeWorkspacePath, searchWorkspace, sha256Hex, statFile, writeSettingsAtomic };
