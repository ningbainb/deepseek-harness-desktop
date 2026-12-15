import { PLUGIN_IDS, REQUIREMENTS, STATUS_PATH, assessPlugin } from "./core/contracts.js";
import { makeIslandAssetRoute, makeIslandRecordRoute } from "./host/whale-island.js";
export const name = 'release-plugin-adapter';
export const inject = ['connection'];
function isHostPluginActive(ctx, rowId, packageName) {
    try {
        const loader = ctx.get('loader', false);
        if (typeof loader?.entries !== 'function')
            return undefined;
        for (const entry of loader.entries()) {
            const id = entry?.options?.id;
            const mod = entry?.options?.name;
            if (id === rowId || mod === packageName) {
                if (entry.fiber !== undefined && entry.options?.disabled !== true)
                    return true;
            }
        }
        return false;
    }
    catch {
        return undefined;
    }
}
/** The existing Connection carrier applies owner authentication before dispatch. */
export function makeStatusRoute(snapshot, activeSnapshot) {
    return {
        path: STATUS_PATH, methods: ['GET'], requestBody: 'buffered',
        async fetch(request) {
            if (request.method !== 'GET')
                return new Response(null, { status: 405, headers: { allow: 'GET' } });
            const active = activeSnapshot?.();
            return Response.json(active ? { schemaVersion: 1, plugins: snapshot(), active } : { schemaVersion: 1, plugins: snapshot() }, { headers: { 'cache-control': 'no-store' } });
        },
    };
}
/** Supplement vendor rows; never duplicate their tools, projections, routes, or client factories. */
export function apply(ctx) {
    const services = [...new Set(Object.values(REQUIREMENTS).flat().map(path => path.split('.')[0]))];
    const snapshot = () => {
        const current = {};
        for (const service of services) {
            try {
                current[service] = ctx.get(service, false);
            }
            catch {
                current[service] = undefined;
            }
        }
        return PLUGIN_IDS.map(id => assessPlugin(id, current));
    };
    const activeSnapshot = () => {
        const dafeiyu = isHostPluginActive(ctx, 'dafeiyu-pet', 'dsh-dafeiyu-pet');
        return dafeiyu === undefined ? {} : { 'dafeiyu-pet': dafeiyu };
    };
    ctx.effect(() => ctx.connection.fetch.register(makeStatusRoute(snapshot, activeSnapshot)), 'release plugins: prerequisite route');
    ctx.effect(() => ctx.connection.fetch.register(makeIslandAssetRoute()), 'Whale Island: packaged resources');
    ctx.effect(() => {
        const saves = makeIslandRecordRoute();
        const unregister = ctx.connection.fetch.register(saves);
        return async () => {
            try {
                await unregister();
            }
            finally {
                await saves.drain();
            }
        };
    }, 'Whale Island: local record');
}
