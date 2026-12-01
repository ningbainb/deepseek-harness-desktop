import { isMainThread, parentPort } from "node:worker_threads";
//#region src/host/sqlite-worker-runtime.ts
if (!isMainThread && parentPort) {
	const port = parentPort;
	const endpoints = /* @__PURE__ */ new Map();
	let queue = Promise.resolve();
	port.on("message", (request) => {
		queue = queue.then(async () => {
			try {
				let endpoint = endpoints.get(request.channel);
				if (request.operation === "$close") {
					await endpoint?.close();
					endpoints.delete(request.channel);
					port.postMessage({
						id: request.id,
						ok: true
					});
					return;
				}
				if (!endpoint) {
					const create = (await import(request.endpoint)).openSqliteEndpoint;
					endpoint = create(request.options);
					endpoints.set(request.channel, endpoint);
				}
				const result = await endpoint.dispatch(request.operation, request.args);
				port.postMessage({
					id: request.id,
					ok: true,
					result
				});
			} catch (error) {
				const code = error?.code;
				port.postMessage({
					id: request.id,
					ok: false,
					code: typeof code === "string" && /^[a-z0-9-]{1,48}$/i.test(code) ? code : void 0
				});
			}
		});
	});
}
//#endregion
export {};
