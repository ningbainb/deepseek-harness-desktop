//#region src/core/html.ts
/** Recognize complete, quote-aware HTML tags and their attributes without a DOM. */
const HTML_TAG = /<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi;
const HTML_ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
const ARTIFACT_URL_ATTRIBUTE = /^(?:src|href|action|formaction|poster|cite|xlink:href|background|longdesc|manifest|profile|usemap|lowsrc|dynsrc|ping|srcset|imagesrcset|datasrc|itemid)$/i;
function isArtifactResourceUrl(value) {
	return /^(?:#|blob:|data:(?:image|font|audio|video)\/)/i.test(value.trim());
}
function isArtifactAttributeUrl(name, value) {
	if (/^(?:ping|srcset|imagesrcset|datasrc)$/i.test(name)) return false;
	if (!value.trim()) return !/^(?:action|formaction)$/i.test(name);
	if (/^(?:action|formaction)$/i.test(name)) return value.trim().startsWith("#");
	return isArtifactResourceUrl(value);
}
/** Relative media in older static records remains blocked by the frame's resource CSP. */
function isLegacyRelativeMediaUrl(tag, attribute, value) {
	if (!(/^(?:img|audio|video|source|track|image|use|feimage|input)$/.test(tag) && /^(?:src|poster|href|xlink:href)$/.test(attribute))) return false;
	const url = value.trim();
	return url.length > 0 && !/^(?:\/\/|&)/.test(url) && !/[:\\\u0000-\u001f\u007f]/.test(url);
}
const MINDMAP_RUNTIME_PATH = "/api/dsh-artifacts/markmap-runtime";
function validMindmapSource(source) {
	return source.length <= 32768 && !!source.trim() && !source.includes("\0");
}
/** Read an escaped Markdown payload without accepting an arbitrary HTML artifact. */
function extractMindmapMarkup(html) {
	if (html.length > 32832) return void 0;
	const source = /^\s*<pre class=(['"])markmap\1>([^<]*)<\/pre>\s*$/iu.exec(html)?.[2];
	return source !== void 0 && validMindmapSource(source) ? source : void 0;
}
//#endregion
//#region src/core/types.ts
/**
* Shared, DOM-free contracts and validation for Chat Artifact.
*
* The same validator runs before a value enters the session log and again
* before a replayed value reaches an iframe. Keeping it DOM-free means the
* host and browser halves cannot drift on the security boundary.
*/
const ARTIFACT_KINDS = [
	"architecture",
	"flow",
	"mindmap",
	"timeline",
	"comparison",
	"roadmap",
	"dashboard",
	"table",
	"wireframe",
	"report",
	"other"
];
const ARTIFACT_MODES = ["static", "interactive"];
const ARTIFACT_MAX_BYTES = 512 * 1024;
const ARTIFACT_DEFAULT_HEIGHT = 420;
const ARTIFACT_MIN_HEIGHT = 240;
const ARTIFACT_MAX_HEIGHT = 720;
var ArtifactValidationError = class extends Error {
	issues;
	constructor(issues) {
		super(issues.join("; "));
		this.name = "ArtifactValidationError";
		this.issues = [...issues];
	}
};
/** Return UTF-8 byte length without relying on a Node-only Buffer API. */
function utf8ByteLength(value) {
	return new TextEncoder().encode(value).byteLength;
}
/** Validate artifact markup before it enters the isolated iframe. */
function validateArtifactHtml(html, mode = "static") {
	const issues = [];
	const reasons = /* @__PURE__ */ new Set();
	const add = (message, index) => {
		if (reasons.has(message)) return;
		reasons.add(message);
		if (index === void 0) {
			issues.push("html: " + message);
			return;
		}
		const line = html.slice(0, index).split(/\r\n?|\n/).length;
		issues.push("html (line " + line + "): " + message);
	};
	if (html.length > 524288 || utf8ByteLength(html) > 524288) {
		add("HTML exceeds the 524288-byte limit");
		return issues;
	}
	if (html.trim().length === 0) add("HTML must not be empty");
	const reject = (pattern, message) => {
		const match = pattern.exec(html);
		if (match) add(message, match.index);
	};
	reject(/\u0000/, "NUL characters are not allowed");
	reject(/<\s*\/?\s*(?:iframe|frame|frameset|object|embed|applet|portal|fencedframe|base|link)\b/i, "nested frame, object, embed, base, and link elements are not allowed");
	reject(/<\s*(?:\/?\s*(?:html|head|body)\b|!doctype\b)/i, "document shell elements are not allowed");
	reject(/<\s*meta\b/i, "meta elements are not allowed");
	reject(/\bsrcdoc\s*=/i, "srcdoc attributes are not allowed");
	if (mode === "static") {
		reject(/<\s*\/?\s*(?:script|form)\b/i, "script and form elements are not allowed in static mode");
		reject(/\bon[a-z][\w:-]*\s*=/i, "inline event-handler attributes are not allowed in static mode");
	}
	reject(/(?:javascript|vbscript)\s*:/i, "script URL schemes are not allowed");
	reject(/@import\b/i, "CSS @import is not allowed");
	reject(/(?:expression\s*\(|-moz-binding\b|behavior\s*:)/i, "legacy CSS execution hooks are not allowed");
	reject(/(?:\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bEventSource\s*\(|\bsendBeacon\s*\(|\bwindow\s*\.\s*open\b|\bdocument\s*\.\s*cookie\b|\b(?:parent|top)\s*[.\[]|\bopener\b|\belectron\b|\brequire\s*\(|\bprocess\s*[.\[]|\b(?:window|document|self)\s*\.\s*location\b|\blocation\s*(?:=|\.\s*(?:assign|replace|href)\b)|\b(?:SharedWorker|Worker|ServiceWorker|RTCPeerConnection|WebTransport|BroadcastChannel)\s*\(|\bimport\s*\()/i, "network, navigation, parent-window, Electron, and Node execution APIs are not allowed");
	for (const tag of html.matchAll(HTML_TAG)) {
		if (tag[1]) continue;
		const tagName = tag[2].toLowerCase();
		const attributes = tag[3];
		for (const attribute of attributes.matchAll(HTML_ATTRIBUTE)) {
			const name = attribute[1].toLowerCase();
			const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
			const start = tag.index + 1 + tagName.length + attribute.index;
			const localUrl = isArtifactAttributeUrl(name, value) || mode === "static" && isLegacyRelativeMediaUrl(tagName, name, value);
			if (ARTIFACT_URL_ATTRIBUTE.test(name) && (!localUrl || tagName === "script" && name === "src")) add("external URLs, executable resources, and non-media data URLs are not allowed in " + name, start);
			if (mode === "interactive" && /^(?:set|animate|animatecolor|animatetransform)$/i.test(tagName) && name === "attributename" && (ARTIFACT_URL_ATTRIBUTE.test(value.trim()) || /^on/i.test(value.trim()))) add("SVG animation targeting a URL or event handler is not allowed", start);
		}
	}
	for (const match of html.matchAll(/\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)) if (!isArtifactResourceUrl(match[1] ?? match[2] ?? match[3] ?? "")) {
		add("CSS resource URLs must be local fragment, blob, or media data URLs", match.index);
		break;
	}
	return issues;
}
/** Normalize and validate the tool arguments before producing a durable record. */
function normalizeArtifactArgs(args) {
	const issues = [];
	const title = typeof args.title === "string" ? args.title.trim() : "";
	const html = typeof args.html === "string" ? args.html : "";
	const kind = args.kind;
	const height = args.height ?? 420;
	const mode = args.mode;
	const description = args.description === void 0 ? void 0 : typeof args.description === "string" ? args.description.trim() : "";
	if (title.length === 0) issues.push("title must not be empty");
	if (Array.from(title).length > 160) issues.push("title must be at most 160 characters");
	if (!ARTIFACT_KINDS.includes(kind)) issues.push("kind must be one of " + ARTIFACT_KINDS.join(", "));
	if (mode !== void 0 && !ARTIFACT_MODES.includes(mode)) issues.push("mode must be static or interactive");
	if (!Number.isSafeInteger(height) || height < 240 || height > 720) issues.push("height must be an integer between 240 and 720");
	if (description !== void 0 && Array.from(description).length > 500) issues.push("description must be at most 500 characters");
	if (kind === "mindmap") {
		if (mode === "interactive" || extractMindmapMarkup(html) === void 0) issues.push("mindmap requires static mode and escaped Markdown in a single <pre class=\"markmap\"> block of at most 32 KiB characters");
	} else issues.push(...validateArtifactHtml(html, mode));
	if (issues.length > 0) throw new ArtifactValidationError(issues);
	return {
		title,
		kind,
		html,
		height,
		...mode === void 0 ? {} : { mode },
		...description === void 0 || description.length === 0 ? {} : { description }
	};
}
function isArtifactId(value) {
	return typeof value === "string" && value.length <= 80 && /^artifact_[A-Za-z0-9_-]+$/.test(value);
}
/** Softly validate a presentationMeta value received from a durable session. */
function isArtifactRecord(value) {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value;
	return isArtifactId(candidate.artifactId) && (candidate.parentArtifactId === void 0 || isArtifactId(candidate.parentArtifactId)) && (candidate.version === void 0 || Number.isSafeInteger(candidate.version) && candidate.version >= 1) && (candidate.mode === void 0 || ARTIFACT_MODES.includes(candidate.mode)) && typeof candidate.title === "string" && candidate.title.trim().length > 0 && Array.from(candidate.title).length <= 160 && typeof candidate.kind === "string" && ARTIFACT_KINDS.includes(candidate.kind) && typeof candidate.html === "string" && (candidate.kind === "mindmap" ? candidate.mode !== "interactive" && extractMindmapMarkup(candidate.html) !== void 0 : validateArtifactHtml(candidate.html, candidate.mode).length === 0) && typeof candidate.height === "number" && Number.isSafeInteger(candidate.height) && candidate.height >= 240 && candidate.height <= 720 && Number.isSafeInteger(candidate.bytes) && candidate.bytes === utf8ByteLength(candidate.html) && typeof candidate.sha256 === "string" && /^[a-f0-9]{64}$/.test(candidate.sha256) && (candidate.description === void 0 || typeof candidate.description === "string" && Array.from(candidate.description).length <= 500);
}
/** Extract bounded source text from malformed metadata for the error fallback. */
function artifactSourceFromMeta(value) {
	if (typeof value !== "object" || value === null) return void 0;
	const html = value.html;
	if (typeof html !== "string" || utf8ByteLength(html) > 524288) return void 0;
	return html;
}
//#endregion
//#region src/core/mcp-apps.ts
const MCP_APP_API = "/api/mcp-apps";
const MCP_APP_MIME = "text/html;profile=mcp-app";
const MCP_APP_TIMEOUT = 3e4;
const MCP_APP_USER_REJECTED = -32001;
function asObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function uiUri(value) {
	if (typeof value !== "string" || value.length > 4096 || !/^ui:\/\/[^\s?#]+(?:[?#][^\s]*)?$/u.test(value)) return false;
	try {
		const uri = new URL(value);
		return uri.protocol === "ui:" && uri.hostname.length > 0 && !uri.username && !uri.password;
	} catch {
		return false;
	}
}
function mcpAppResourceUri(metadata) {
	const data = asObject(metadata);
	const uri = asObject(data?.ui)?.resourceUri ?? data?.["ui/resourceUri"];
	return uiUri(uri) ? uri : void 0;
}
function declaredOrigins(input, connect) {
	if (!Array.isArray(input)) return [];
	const valid = /* @__PURE__ */ new Set();
	for (const candidate of input.slice(0, 32)) {
		if (typeof candidate !== "string" || candidate.length > 253 || !/^(?:https|wss):\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?\/?$/u.test(candidate)) continue;
		try {
			const url = new URL(candidate);
			if (url.protocol !== "https:" && !(connect && url.protocol === "wss:") || !url.hostname.includes(".") || /^[\d.]+$/u.test(url.hostname) || /(?:^|\.)(?:local|localhost|internal|home|lan)$/u.test(url.hostname)) continue;
			valid.add(url.origin);
		} catch {
			continue;
		}
	}
	return [...valid];
}
function normalizeMcpAppPolicy(value) {
	const csp = asObject(value);
	return {
		connectDomains: declaredOrigins(csp?.connectDomains, true),
		resourceDomains: declaredOrigins(csp?.resourceDomains, false)
	};
}
function resourceHtml(item) {
	if (typeof item.text === "string") return item.text;
	if (typeof item.blob !== "string" || item.blob.length > 4 * Math.ceil(2097152 / 3)) return;
	try {
		const bytes = Uint8Array.from(atob(item.blob), (character) => character.charCodeAt(0));
		if (bytes.length <= 2097152) return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {}
}
function readMcpAppResource(uri, result) {
	if (!uiUri(uri)) return;
	const contents = asObject(result)?.contents;
	if (!Array.isArray(contents)) return;
	for (const raw of contents.slice(0, 32)) {
		const item = asObject(raw);
		if (item?.uri !== uri || typeof item.mimeType !== "string") continue;
		const mime = item.mimeType.toLowerCase().replace(/\s+/gu, "");
		if (mime !== "text/html;profile=mcp-app" && mime !== "text/html") continue;
		const html = resourceHtml(item);
		if (!html || html.length > 2097152 || utf8ByteLength(html) > 2097152) return;
		const csp = asObject(asObject(item._meta)?.ui)?.csp;
		return {
			html,
			...normalizeMcpAppPolicy(csp)
		};
	}
}
var McpAppError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
	}
};
//#endregion
//#region src/core/private-table.ts
const tableTypes = [
	"text",
	"date",
	"number",
	"check"
];
function invalid(message) {
	throw new McpAppError(-32602, message);
}
function tableFields(input) {
	if (!Array.isArray(input) || !input.length || input.length > 12) invalid("Expected 1 to 12 fields");
	const ids = /* @__PURE__ */ new Set();
	const labels = /* @__PURE__ */ new Set();
	return input.map((item) => {
		const field = asObject(item);
		const id = field?.id;
		const type = tableTypes.find((value) => value === field?.type);
		const label = typeof field?.label === "string" ? field.label.trim() : "";
		if (!field || Object.keys(field).length !== 3 || typeof id !== "string" || !/^[a-z][a-z0-9_]{0,31}$/u.test(id) || id in Object.prototype || id === "prototype" || ids.has(id) || !type || !label || label.length > 40 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(label) || labels.has(label.toLowerCase())) invalid("Use distinct field labels, stable lowercase IDs and supported field types");
		ids.add(id);
		labels.add(label.toLowerCase());
		return {
			id,
			type,
			label
		};
	});
}
function keepsTableFields(previous, next) {
	return previous.every((old) => next.some((field) => field.id === old.id && field.type === old.type));
}
function tableCells(fields, input) {
	const data = asObject(input);
	if (!data || Object.keys(data).some((id) => !fields.some((field) => field.id === id))) invalid("Unknown table field");
	const cells = {};
	for (const { id, type } of fields) {
		if (!Object.hasOwn(data, id)) continue;
		const raw = data[id];
		if (type === "check") {
			if (typeof raw !== "boolean") invalid("Expected a checkbox value");
			cells[id] = raw;
			continue;
		}
		if (typeof raw !== "string" && !(type === "number" && typeof raw === "number")) invalid("Invalid cell");
		const source = String(raw);
		const text = type === "text" && /[\r\n\t]/u.test(source) ? source.replace(/\r\n?/gu, "\n") : source.trim();
		if (!text.trim()) continue;
		if (text.length > 250 || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) invalid("Invalid text");
		if (type === "date" && (!/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text)) invalid("Expected YYYY-MM-DD");
		if (type === "number" && !/^-?\d{1,10}(?:\.\d{1,2})?$/u.test(text)) invalid("Expected a number with at most two decimal places");
		cells[id] = text;
	}
	if (!Object.keys(cells).length) invalid("Enter at least one value");
	return cells;
}
function tableRowKey(value) {
	if (typeof value !== "string" || !/^row:\d{13}:[a-f0-9]{32}$/u.test(value)) invalid("Invalid row ID");
	return value;
}
function newRowKey(uuid) {
	return tableRowKey("row:" + Date.now() + ":" + uuid.replaceAll("-", ""));
}
//#endregion
//#region src/core/private-app.ts
const APP_STORAGE_QUOTA = 5 * 1024 * 1024;
const APP_VALUE_LIMIT = 96 * 1024;
const PRIVATE_APP_TOOL = "dsh_private_app";
const PRIVATE_APP_KIND = "dsh-private-app";
const PRIVATE_APP_API = "/api/dsh-private-apps";
const PRIVATE_APP_STATE_KEY = "private-app-state";
const privateAppKinds = [
	"ledger",
	"timer",
	"checklist",
	"kanban",
	"flashcards",
	"table"
];
const flashcardGrades = [
	"again",
	"hard",
	"good",
	"easy"
];
function parseFlashcardReview(data) {
	const input = asObject(data);
	const grade = flashcardGrades.find((item) => item === input?.grade);
	if (!grade || typeof input?.cardId !== "string" || !input.cardId || input.cardId.length > 64 || typeof input.expected !== "string" || !/^[a-f0-9]{64}$/u.test(input.expected)) throw new McpAppError(-32602, "Invalid flashcard review");
	return {
		cardId: input.cardId,
		grade,
		expected: input.expected
	};
}
function parsePrivateAppSyncRecords(value) {
	if (!Array.isArray(value) || value.length > 128) throw new McpAppError(-32602, "Invalid private app backup");
	const ids = /* @__PURE__ */ new Set();
	const encoder = new TextEncoder();
	return value.map((item) => {
		const record = asObject(item);
		if (!record || Object.keys(record).length !== 4 || !appIdValid(record.id) || ids.has(record.id) || typeof record.revision !== "number" || !Number.isSafeInteger(record.revision) || record.revision < 1 || typeof record.pinned !== "boolean") throw new McpAppError(-32602, "Invalid private app backup");
		ids.add(record.id);
		const bundle = parsePrivateAppBundle(record.bundle);
		let bytes = 0;
		for (const entry of bundle.entries) {
			const json = JSON.stringify(entry.value);
			const size = typeof json === "string" ? encoder.encode(json).byteLength : -1;
			if (size < 0 || size > 98304) throw new McpAppError(-32602, "Invalid private app backup");
			bytes += size + encoder.encode(entry.key).byteLength;
		}
		if (bytes > 5242880) throw new McpAppError(-32602, "Invalid private app backup");
		return {
			id: record.id,
			pinned: record.pinned,
			revision: record.revision,
			bundle
		};
	});
}
const appIdValid = (value) => typeof value === "string" && /^app_[a-f0-9]{32}$/u.test(value);
function appStorageKey(value) {
	if (typeof value !== "string" || !value || value.length > 128 || /[\u0000-\u001f\u007f]/u.test(value)) throw new McpAppError(-32602, "Invalid storage key");
	return value;
}
function privateAppDefinition(value) {
	const data = asObject(value);
	const title = typeof data?.title === "string" ? data.title.trim() : "";
	const description = typeof data?.description === "string" ? data.description.trim() : void 0;
	if (!data || !privateAppKinds.some((kind) => kind === data.kind) || title.length < 1 || title.length > 100 || data.description !== void 0 && (description === void 0 || description.length > 500)) throw new McpAppError(-32602, "Invalid app definition");
	if (data.kind !== "table" && data.fields !== void 0) throw new McpAppError(-32602, "Only tables have fields");
	return {
		kind: data.kind,
		title,
		...description ? { description } : {},
		...data.kind === "table" ? { fields: tableFields(data.fields) } : {}
	};
}
function workPackBundle(app) {
	function invalid() {
		throw new McpAppError(-32602, "Invalid work pack template");
	}
	function text(input, limit = 250) {
		if (typeof input !== "string" || !input.trim() || input.length > limit) invalid();
		return input.trim();
	}
	if (!Array.isArray(app.items) || !app.items.length || app.items.length > 128 || typeof app.packId !== "string" || !/^[a-z0-9-]{1,64}$/u.test(app.packId)) invalid();
	const definition = privateAppDefinition(app);
	const ids = /* @__PURE__ */ new Set();
	const entries = app.items.map((item) => {
		const row = asObject(item);
		if (!row) invalid();
		const id = text(row.id, 64);
		if (ids.has(id)) invalid();
		ids.add(id);
		switch (definition.kind) {
			case "checklist":
				if (typeof row.done !== "boolean") invalid();
				return {
					id,
					text: text(row.text),
					stage: Number(row.done)
				};
			case "kanban": {
				const stage = [
					"verify",
					"draft",
					"ready"
				].findIndex((column) => column === row.column);
				if (stage < 0) invalid();
				return {
					id,
					text: text(row.title),
					stage
				};
			}
			case "flashcards": return {
				id,
				text: text(row.front),
				detail: text(row.back, 350),
				due: 0,
				repetitions: 0
			};
			case "ledger":
				if (typeof row.currency !== "string" || !/^[A-Z]{3}$/u.test(row.currency) || typeof row.amount !== "number" || !/^-?\d{1,7}(?:\.\d{1,2})?$/u.test(String(row.amount))) invalid();
				return {
					id,
					text: text(row.label),
					currency: row.currency,
					cents: Math.round(row.amount * 100)
				};
			default: return invalid();
		}
	});
	return {
		format: "dshapp",
		version: 1,
		definition,
		entries: [{
			key: PRIVATE_APP_STATE_KEY,
			value: { entries }
		}]
	};
}
function parsePrivateAppBundle(value) {
	const data = asObject(value);
	const app = asObject(data?.app);
	if (data?.format === "dshapp" && data.version === 1 && app && data.definition === void 0 && data.entries === void 0) return workPackBundle(app);
	if (data?.format !== "dshapp" || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 512) throw new McpAppError(-32602, "Invalid .dshapp file");
	const keys = /* @__PURE__ */ new Set();
	const definition = privateAppDefinition(data.definition);
	return {
		format: "dshapp",
		version: 1,
		definition,
		entries: data.entries.map((raw) => {
			const entry = asObject(raw);
			const key = appStorageKey(entry?.key);
			if (!entry || !Object.hasOwn(entry, "value") || keys.has(key)) throw new McpAppError(-32602, "Invalid .dshapp data");
			keys.add(key);
			if (definition.fields) return {
				key: tableRowKey(key),
				value: tableCells(definition.fields, entry.value)
			};
			return {
				key,
				value: entry.value
			};
		})
	};
}
function appStorageInput(operation, data) {
	if (operation === "keys") return {};
	if (operation === "get") return { key: appStorageKey(data.key) };
	if (operation === "delete" || operation === "set" && Object.hasOwn(data, "value")) {
		const expected = data.expected;
		if (expected !== void 0 && expected !== null && (typeof expected !== "string" || !/^[a-f0-9]{64}$/u.test(expected))) throw new McpAppError(-32602, "Invalid storage revision");
		return {
			key: appStorageKey(data.key),
			...operation === "set" ? { value: data.value } : {},
			...expected !== void 0 ? { expected } : {},
			...data.appRevision !== void 0 ? { appRevision: data.appRevision } : {}
		};
	}
	throw new McpAppError(-32602, "Invalid storage operation");
}
//#endregion
export { ARTIFACT_MAX_BYTES as A, validateArtifactHtml as B, MCP_APP_USER_REJECTED as C, readMcpAppResource as D, mcpAppResourceUri as E, artifactSourceFromMeta as F, isArtifactAttributeUrl as G, ARTIFACT_URL_ATTRIBUTE as H, isArtifactId as I, isArtifactRecord as L, ARTIFACT_MIN_HEIGHT as M, ARTIFACT_MODES as N, ARTIFACT_DEFAULT_HEIGHT as O, ArtifactValidationError as P, normalizeArtifactArgs as R, MCP_APP_TIMEOUT as S, asObject as T, HTML_ATTRIBUTE as U, MINDMAP_RUNTIME_PATH as V, HTML_TAG as W, tableFields as _, PRIVATE_APP_STATE_KEY as a, MCP_APP_API as b, appStorageInput as c, parsePrivateAppSyncRecords as d, privateAppDefinition as f, tableCells as g, newRowKey as h, PRIVATE_APP_KIND as i, ARTIFACT_MAX_HEIGHT as j, ARTIFACT_KINDS as k, parseFlashcardReview as l, keepsTableFields as m, APP_VALUE_LIMIT as n, PRIVATE_APP_TOOL as o, privateAppKinds as p, PRIVATE_APP_API as r, appIdValid as s, APP_STORAGE_QUOTA as t, parsePrivateAppBundle as u, tableRowKey as v, McpAppError as w, MCP_APP_MIME as x, tableTypes as y, utf8ByteLength as z };
