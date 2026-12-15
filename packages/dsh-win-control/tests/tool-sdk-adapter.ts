import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// Use the same installed official modules as the Desktop Host. A second
// Cordis or dsh-scope instance would invalidate the per-agent isolation test.
const desktop = createRequire(new URL('../../../apps/dsh-desktop/package.json', import.meta.url))
const base = createRequire(desktop.resolve('@deepseek-ai/dsh-base/package.json'))

export { FixtureSessionData, SessionStore, enterFixtureSession } from '../../../shared/tests/session-fixture.ts'

export async function loadToolSdk() {
  const { Context } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/cordis')).href)
  const { createScope } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-scope')).href)
  const { ToolCallId } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-llm')).href)
  const { default: projections } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-session-projection')).href)
  const { default: prompt } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-system-prompt')).href)
  const { default: tools } = await import(pathToFileURL(desktop.resolve('@deepseek-ai/dsh-tools')).href)
  const registry = await import(pathToFileURL(base.resolve('@deepseek-ai/dsh-tool-registry-native')).href)
  return { Context, createScope, ToolCallId, services: [projections, prompt, tools, registry] }
}
