export const APP_ADAPTER_SLOT = 'chat-artifacts.app.presentation';
export function createAppAdapterDirectory(slots) {
    return {
        forServer(server) {
            const keys = new Set(slots.entriesOfSlot(APP_ADAPTER_SLOT).map(entry => entry.options.key));
            return ['native-full', 'native-partial', 'schema', 'web']
                .filter(variant => keys.has(server + '#' + variant)).join(',');
        },
        subscribe(listener) { return slots.subscribe(APP_ADAPTER_SLOT, listener); },
    };
}
