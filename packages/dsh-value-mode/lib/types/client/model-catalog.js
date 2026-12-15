export const MODEL_CATALOG_TIMEOUT_MS = 10_000;
export const CODEX_MODEL_CATALOG_CHANGED = 'dsh-codex-model-catalog-changed';
const MAX_CATALOG_REVISION_RETRIES = 2;
export class ModelCatalogChangedError extends Error {
    name = 'ModelCatalogChangedError';
}
/** A bounded advisory read, not a replacement for the native selection directory. */
export function createModelCatalogLoader(ctx, translate) {
    let revision = 0;
    let disposed = false;
    let cached;
    let pending;
    let cancel;
    const invalidate = () => { revision++; cached = undefined; pending = undefined; cancel?.(); cancel = undefined; };
    const removers = [
        ctx.on('connection/reset', invalidate),
        ctx.remote.$on('llm/adapters-updated', invalidate),
        ctx.remote.$on('llm/models-updated', invalidate),
        ctx.remote.$on('settings/document-updated', invalidate),
        ctx.remote.$on('credentials/reference-updated', invalidate),
        ctx.remote.$on('credentials/record-updated', key => {
            invalidate();
            if (key === 'llm-pi-ai/openai-codex' && typeof window !== 'undefined') {
                window.dispatchEvent(new Event(CODEX_MODEL_CATALOG_CHANGED));
            }
        }),
        ctx.get('connection').generation.subscribe(invalidate),
    ];
    ctx.effect(() => () => { disposed = true; invalidate(); removers.forEach(remove => remove()); }, 'value-mode: model catalog lifetime');
    function fetchModels(request = MAX_CATALOG_REVISION_RETRIES) {
        if (disposed)
            return Promise.reject(new Error(translate('catalogUnavailable')));
        // A revision refresh may still be pending after the picker has shown its deadline.
        if (request === 'retry' && pending)
            invalidate();
        if (request === 'retry' && cached?.value.failures?.length)
            cached = undefined;
        if (cached && cached.expires > Date.now())
            return Promise.resolve(cached.value);
        if (pending)
            return pending;
        const retriesLeft = typeof request === 'number' ? request : MAX_CATALOG_REVISION_RETRIES;
        const started = revision;
        let timer;
        const interrupted = new Promise((_, reject) => {
            cancel = () => reject(new ModelCatalogChangedError(translate('catalogChanged')));
            timer = setTimeout(() => reject(new Error(translate('catalogTimeout'))), MODEL_CATALOG_TIMEOUT_MS);
        });
        const operation = Promise.race([
            Promise.resolve().then(async () => {
                // Resolve the optional Cordis service at read time so older hosts can still mount.
                const models = ctx.get('remote.models');
                const response = await (models?.catalog
                    ? models.catalog()
                    : ctx.remote.session.modelCatalog());
                if (!response.ok)
                    throw new Error(response.error.message || translate('catalogLoadFailed'));
                return { groups: response.value.groups ?? [], failures: response.value.failures ?? [] };
            }),
            interrupted,
        ]).then(value => {
            if (disposed || started !== revision)
                throw new ModelCatalogChangedError(translate('catalogChanged'));
            // Short-lived UI reuse only. The Host remains the source of models and permissions.
            cached = { value, expires: Date.now() + (value.failures.length ? 3_000 : 30_000) };
            return value;
        }).catch(error => {
            // Packaged startup can publish a newer settings document or Runtime
            // generation while this advisory read is in flight. Read the new catalog
            // instead of making the user retry a stale request by hand.
            if (!disposed && started !== revision && retriesLeft > 0)
                return fetchModels(retriesLeft - 1);
            throw error;
        }).finally(() => {
            clearTimeout(timer);
            if (pending === operation) {
                pending = undefined;
                cancel = undefined;
            }
        });
        pending = operation;
        return operation;
    }
    fetchModels.refresh = () => {
        cached = undefined;
        return fetchModels('retry');
    };
    return fetchModels;
}
