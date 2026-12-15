import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import type { ConversationController } from '../src/client/index.ts'

/** Official Host SDK used by this package's in-memory tool tests only. */
export { FixtureSessionData } from '../../../shared/tests/session-fixture.ts'
export { default as SessionProjections } from '@deepseek-ai/dsh-session-projection'
export { default as SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
export { default as ToolRuntime } from '@deepseek-ai/dsh-tools'
export * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'

const require = createRequire(import.meta.url)
type Resolve = (id: string) => unknown

/** The published browser files register factories with the DSH module loader. */
function clientFactory<T>(path: string, FileReader: unknown) {
  let factory: ((resolve: Resolve) => T) | undefined
  runInNewContext(readFileSync(path, 'utf8'), {
    window: { __ModuleLoader__: { load: (entry: { factory: typeof factory }) => { factory = entry.factory } } },
    URL, setTimeout, clearTimeout, crypto: webcrypto, FileReader, AbortController,
  })
  if (factory === undefined) throw new Error('published SDK did not register its client factory')
  return factory
}

export function loadConversationController(FileReader: unknown): typeof ConversationController {
  const slots = clientFactory(require.resolve('@deepseek-ai/dsh-client-ui-slots/client'), FileReader)(require)
  const conversation = clientFactory<{ ConversationController: typeof ConversationController }>(
    require.resolve('@deepseek-ai/dsh-client-ui-conversation/client'), FileReader,
  )
  return conversation(id => {
    if (id === '@deepseek-ai/dsh-client-ui-slots/client' || id === '@deepseek-ai/dsh-client-ui-slots') return slots
    // No rendering in this admission test. Keep the real controller, registry,
    // slots, Cordis and snapshot store from the installed SDK.
    if (id === '@deepseek-ai/dsh-client-ui-primitives/client' || id === '@deepseek-ai/dsh-client-ui-primitives'
      || id === 'react-dom') return {}
    return require(id)
  }).ConversationController
}
