export { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
// The package's /client runtime is a browser plugin bundle. Its exported
// npm source entry exposes the same event store directly to the Node test runner.
export { MutableSessionEventSource } from '@deepseek-ai/dsh-api-session-controller/src/client/contract/events.ts'
export { createSnapshotStore, defineStore } from '@deepseek-ai/dsh-client-store'
export type { SnapshotSelectorHook, StoredEntry } from '../src/client/settings-sdk-adapter.ts'
