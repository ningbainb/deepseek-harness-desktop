import type { PropsRenderSlots } from './sdk-adapter.ts'
export type { AppAdapterOwner } from './sdk-adapter.ts'

export const APP_ADAPTER_SLOT = 'chat-artifacts.app.presentation'
type Variant = 'native-full' | 'native-partial' | 'schema' | 'web'
export type AppRenderSlot = PropsRenderSlots<typeof APP_ADAPTER_SLOT>['renderSlot']
export interface AppAdapterDirectory {
  forServer(server: string): string
  subscribe(listener: () => void): () => void
}
export function createAppAdapterDirectory(slots: {
  entriesOfSlot(name: typeof APP_ADAPTER_SLOT): readonly { options: { key?: string } }[]
  subscribe(name: typeof APP_ADAPTER_SLOT, listener: () => void): () => void
}): AppAdapterDirectory {
  return {
    forServer(server) {
      const keys = new Set(slots.entriesOfSlot(APP_ADAPTER_SLOT).map(entry => entry.options.key))
      return (['native-full', 'native-partial', 'schema', 'web'] satisfies Variant[])
        .filter(variant => keys.has(server + '#' + variant)).join(',')
    },
    subscribe(listener) { return slots.subscribe(APP_ADAPTER_SLOT, listener) },
  }
}

