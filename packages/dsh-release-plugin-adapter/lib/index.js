import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
//#region src/core/contracts.ts
const PLUGIN_IDS = [
	"prompt-pilot",
	"dafeiyu-pet",
	"builtin-browser"
];
const STATUS_PATH = "/api/desktop-release-plugins";
const REQUIREMENTS = {
	"prompt-pilot": [
		"connection.fetch.register",
		"agents.get",
		"tools.register",
		"llm.resolveModelInfo",
		"llm.stream",
		"sessionProjections.register",
		"sessionProjections.stateOf",
		"sessionController.resolveAgent",
		"modelController.catalog"
	],
	"dafeiyu-pet": [
		"webServer.register",
		"webServer.tapIndex",
		"credentials.resolve",
		"credentials.set",
		"connection.requestRejection"
	],
	"builtin-browser": [
		"browser.registerBrowserProvider",
		"tools.register",
		"systemPrompt.section"
	]
};
function methodAt(services, path) {
	let value = services;
	try {
		for (const key of path.split(".")) {
			if (value === null || typeof value !== "object" && typeof value !== "function") return false;
			value = value[key];
		}
		return typeof value === "function";
	} catch {
		return false;
	}
}
/** Read capability shape only: never call a model, tool, credential or session method. */
function assessPlugin(id, services) {
	const missing = REQUIREMENTS[id].filter((path) => !methodAt(services, path) && !(path === "modelController.catalog" && methodAt(services, "sessionController.modelCatalog")));
	return {
		id,
		status: missing.length ? "waiting" : "contracts-present",
		missing
	};
}
//#endregion
//#region src/core/island.ts
/** Small, serializable boundary shared by the desktop companion and the isolated scenes. */
const ASSET_PATH = "/api/desktop-whale-island/asset";
const RECORD_PATH = "/api/desktop-whale-island/record";
const RECORD_FORMAT = "dsh.whale-island.v1";
const OUTFITS = [
	"maid",
	"raincoat",
	"hanfu",
	"sailor",
	"winter",
	"pajamas",
	"witch"
];
const UNLOCKS = {
	maid: 0,
	raincoat: 0,
	hanfu: 0,
	sailor: 40,
	winter: 90,
	pajamas: 150,
	witch: 260
};
function newRecord() {
	return {
		counts: [
			0,
			0,
			0,
			0,
			0,
			0
		],
		score: 0,
		best: 0,
		combo: 0,
		hour: 0,
		eco: true,
		sound: false,
		outfit: "maid"
	};
}
const isOutfit = (value) => typeof value === "string" && Object.hasOwn(UNLOCKS, value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1e9;
const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
/** Never return the input object. Unknown fields must not reach storage or another scene. */
function parseRecord(value) {
	if (!isObject(value)) return null;
	const { counts, score, best, combo, hour, eco, sound, outfit } = value;
	if (!Array.isArray(counts) || counts.length !== 6 || !Array.from(counts).every(isCount) || !isCount(score) || !isCount(best) || !isCount(combo) || !isCount(hour) || hour > 2 || typeof eco !== "boolean" || typeof sound !== "boolean" || !isOutfit(outfit) || score < UNLOCKS[outfit]) return null;
	return {
		counts: [...counts],
		score,
		best,
		combo,
		hour,
		eco,
		sound,
		outfit
	};
}
function retainsProgress(before, after) {
	return after.score >= before.score && after.best >= before.best && after.combo >= before.combo && before.counts.every((n, i) => after.counts[i] >= n);
}
function sameRecord(a, b) {
	return a.score === b.score && a.best === b.best && a.combo === b.combo && a.hour === b.hour && a.sound === b.sound && a.eco === b.eco && a.outfit === b.outfit && a.counts.every((n, i) => b.counts[i] === n);
}
//#endregion
//#region src/host/whale-island.ts
const files = /* @__PURE__ */ new Map([["game.html", "text/plain; charset=utf-8"], ["studio.html", "text/plain; charset=utf-8"]]);
for (const id of OUTFITS) {
	files.set(id + ".glb", "application/octet-stream");
	files.set(id + ".png", "image/png");
}
for (let n = 0; n < 6; n++) files.set("guide-" + n + ".svg", "image/svg+xml");
function unavailable(status) {
	return new Response(null, {
		status,
		headers: { "cache-control": "no-store" }
	});
}
function appRequest(req) {
	return req.headers.get("x-dsh-island") === "1" && req.headers.get("sec-fetch-site") !== "cross-site";
}
function makeIslandAssetRoute(root = new URL("./whale-island/", import.meta.url)) {
	return {
		path: ASSET_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		async fetch(request) {
			if (request.method !== "GET") return unavailable(405);
			const file = new URL(request.url).searchParams.get("file") ?? "";
			const type = files.get(file);
			if (!type) return unavailable(404);
			const image = type.startsWith("image/");
			if (request.headers.get("sec-fetch-site") === "cross-site" || !image && !appRequest(request)) return unavailable(403);
			try {
				const bytes = await readFile(new URL(file, root), { signal: request.signal });
				return new Response(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), { headers: {
					"content-type": type,
					"x-content-type-options": "nosniff",
					"content-security-policy": "default-src 'none'; sandbox",
					"cache-control": image ? "private, max-age=3600" : "private, no-store"
				} });
			} catch {
				return unavailable(503);
			}
		}
	};
}
function json(body, status = 200) {
	return Response.json(body, {
		status,
		headers: { "cache-control": "private, no-store" }
	});
}
function digest(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}
async function atomicWrite(directory, file, content) {
	await mkdir(directory, {
		recursive: true,
		mode: 448
	});
	const temp = join(directory, randomUUID() + ".tmp");
	const copying = typeof content !== "string";
	if (copying) await copyFile(content.copyFrom, temp, constants.COPYFILE_EXCL);
	try {
		if (copying) await chmod(temp, 384);
		const handle = await open(temp, copying ? "r+" : "wx", 384);
		try {
			if (!copying) await handle.writeFile(content, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		if (copying && (await readSave(content.copyFrom)).revision !== content.revision) return false;
		await rename(temp, join(directory, file));
		return true;
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}
async function readSave(file) {
	let bytes;
	try {
		const handle = await open(file, "r");
		try {
			const stat = await handle.stat({ bigint: true });
			if (stat.size > 8192) return {
				record: null,
				revision: digest([
					"oversized",
					stat.dev,
					stat.ino,
					stat.size,
					stat.mtimeNs,
					stat.ctimeNs
				].join(":"))
			};
			bytes = await handle.readFile();
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (error.code === "ENOENT") return {
			record: newRecord(),
			revision: "empty"
		};
		throw error;
	}
	let data;
	try {
		data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		data = void 0;
	}
	return {
		record: isObject(data) && data.format === "dsh.whale-island.v1" && data.version === 1 ? parseRecord(data.record) : null,
		revision: digest(bytes)
	};
}
/** One store per running DSH home. Serialize replacements and reject stale windows. */
function makeIslandRecordRoute(directory = resolve(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "state", "whale-island")) {
	const name = "save.v1.json";
	const backup = "before-import.json";
	let queue = Promise.resolve();
	let batch;
	async function handle(request) {
		if (request.method !== "GET" && request.method !== "POST") return unavailable(405);
		if (!appRequest(request)) return unavailable(403);
		const query = new URL(request.url).searchParams;
		const previous = query.has("previous");
		if (previous && request.method !== "GET") return unavailable(405);
		if (previous && (query.size !== 1 || query.get("previous") !== "1")) return unavailable(400);
		const { record, revision } = await readSave(join(directory, previous ? backup : name));
		if (request.method === "GET") {
			if (previous && revision === "empty") return json({ error: "missing" }, 404);
			return record ? json({
				revision,
				record
			}) : json({
				revision,
				error: "invalid"
			}, 422);
		}
		if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return unavailable(415);
		const body = await request.text();
		if (Buffer.byteLength(body) > 8192) return unavailable(413);
		let data;
		try {
			data = JSON.parse(body);
		} catch {
			return unavailable(400);
		}
		if (!isObject(data)) return unavailable(400);
		const incoming = parseRecord(data.record);
		if (!incoming) return unavailable(400);
		const pending = data.replace !== true && typeof data.batch === "string" && /^[\da-f-]{36}$/u.test(data.batch) && typeof data.revision === "string" && typeof data.index === "number" && Number.isSafeInteger(data.index) && data.index > 0 ? {
			id: data.batch,
			base: data.revision,
			index: data.index
		} : void 0;
		const follows = batch && pending && batch.id === pending.id && batch.base === pending.base && batch.revision === revision && batch.index < pending.index;
		if (revision !== data.revision && !follows) return json({ error: "conflict" }, 409);
		if (revision !== "empty" && record && sameRecord(record, incoming) && (!pending || pending.index === 1)) return json({
			revision,
			record
		});
		if (data.replace === true) {
			if (revision !== "empty" && !await atomicWrite(directory, backup, {
				copyFrom: join(directory, name),
				revision
			})) return json({ error: "conflict" }, 409);
		} else if (!record || !retainsProgress(record, incoming)) return json({ error: "conflict" }, 409);
		const next = JSON.stringify({
			format: RECORD_FORMAT,
			version: 1,
			writeId: randomUUID(),
			record: incoming
		}) + "\n";
		await atomicWrite(directory, name, next);
		const nextRevision = digest(next);
		batch = pending && {
			...pending,
			revision: nextRevision
		};
		return json({
			revision: nextRevision,
			record: incoming
		});
	}
	return {
		path: RECORD_PATH,
		methods: ["GET", "POST"],
		requestBody: "buffered",
		drain: () => queue,
		fetch(request) {
			const result = queue.then(() => handle(request)).catch(() => unavailable(503));
			queue = result.then(() => {});
			return result;
		}
	};
}
//#endregion
//#region src/index.ts
const name = "release-plugin-adapter";
const inject = ["connection"];
function isHostPluginActive(ctx, rowId, packageName) {
	try {
		const loader = ctx.get("loader", false);
		if (typeof loader?.entries !== "function") return void 0;
		for (const entry of loader.entries()) {
			const id = entry?.options?.id;
			const mod = entry?.options?.name;
			if (id === rowId || mod === packageName) {
				if (entry.fiber !== void 0 && entry.options?.disabled !== true) return true;
			}
		}
		return false;
	} catch {
		return;
	}
}
/** The existing Connection carrier applies owner authentication before dispatch. */
function makeStatusRoute(snapshot, activeSnapshot) {
	return {
		path: STATUS_PATH,
		methods: ["GET"],
		requestBody: "buffered",
		async fetch(request) {
			if (request.method !== "GET") return new Response(null, {
				status: 405,
				headers: { allow: "GET" }
			});
			const active = activeSnapshot?.();
			return Response.json(active ? {
				schemaVersion: 1,
				plugins: snapshot(),
				active
			} : {
				schemaVersion: 1,
				plugins: snapshot()
			}, { headers: { "cache-control": "no-store" } });
		}
	};
}
/** Supplement vendor rows; never duplicate their tools, projections, routes, or client factories. */
function apply(ctx) {
	const services = [...new Set(Object.values(REQUIREMENTS).flat().map((path) => path.split(".")[0]))];
	const snapshot = () => {
		const current = {};
		for (const service of services) try {
			current[service] = ctx.get(service, false);
		} catch {
			current[service] = void 0;
		}
		return PLUGIN_IDS.map((id) => assessPlugin(id, current));
	};
	const activeSnapshot = () => {
		const dafeiyu = isHostPluginActive(ctx, "dafeiyu-pet", "dsh-dafeiyu-pet");
		return dafeiyu === void 0 ? {} : { "dafeiyu-pet": dafeiyu };
	};
	ctx.effect(() => ctx.connection.fetch.register(makeStatusRoute(snapshot, activeSnapshot)), "release plugins: prerequisite route");
	ctx.effect(() => ctx.connection.fetch.register(makeIslandAssetRoute()), "Whale Island: packaged resources");
	ctx.effect(() => {
		const saves = makeIslandRecordRoute();
		const unregister = ctx.connection.fetch.register(saves);
		return async () => {
			try {
				await unregister();
			} finally {
				await saves.drain();
			}
		};
	}, "Whale Island: local record");
}
//#endregion
export { apply, inject, makeStatusRoute, name };
