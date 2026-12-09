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
		"sessionController.modelCatalog"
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
	const missing = REQUIREMENTS[id].filter((path) => !methodAt(services, path));
	return {
		id,
		status: missing.length ? "waiting" : "contracts-present",
		missing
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
}
//#endregion
export { apply, inject, makeStatusRoute, name };
