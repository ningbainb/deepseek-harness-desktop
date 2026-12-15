/** Official Host SDK used by this package's in-memory tool tests only. */
export { FixtureSessionData, SessionStore, enterFixtureSession } from '../../../shared/tests/session-fixture.ts'
export { default as SessionProjections } from '@deepseek-ai/dsh-session-projection'
export { default as SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
export { default as ToolRuntime } from '@deepseek-ai/dsh-tools'
export * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
