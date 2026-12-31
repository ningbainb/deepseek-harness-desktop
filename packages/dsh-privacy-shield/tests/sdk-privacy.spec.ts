import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { FixtureSessionData, SessionStore, enterFixtureSession } from '../../../shared/tests/session-fixture.ts'
import { installPromptPrivacy } from '../src/prompt-privacy.ts'
import { installSensitiveReads } from '../src/sensitive-reads.ts'

const desktop = createRequire(new URL('../../../apps/dsh-desktop/package.json', import.meta.url))
const sdk = createRequire(desktop.resolve('@deepseek-ai/dsh-base/package.json'))
const web = createRequire(desktop.resolve('@deepseek-ai/dsh-web-app/package.json'))
const moduleOf = (name: string, from = sdk) => import(pathToFileURL(from.resolve(name)).href)

it('applies real SDK approval decisions to native tool dispatch and idle workspace previews, and folds only remote prompt contexts', async () => {
  const { Context } = await moduleOf('@deepseek-ai/cordis', desktop)
  const ctx = new Context()
  const root = await mkdtemp(join(tmpdir(), 'privacy-sdk-'))
  const secretPath = join(root, '.env')
  const fixture = 'local fixture'
  const audit: unknown[][] = []
  const requests: string[] = []
  const readArgs: string[] = []
  const signal = new AbortController().signal
  let outcome = 'rejected'
  let endpoint = 'https://example.invalid'
  try {
    await writeFile(secretPath, fixture)
    await ctx.plugin(FixtureSessionData)
    await ctx.plugin(SessionStore)
    for (const name of ['dsh-session-projection', 'dsh-system-prompt', 'dsh-user-approval', 'dsh-fs-local']) {
      const service = await moduleOf('@deepseek-ai/' + name, name === 'dsh-user-approval' ? createRequire(import.meta.url) : sdk)
      await ctx.plugin(service.default)
    }
    const session = enterFixtureSession(ctx, undefined, { meta: { cwd: root } })
    const agent = { session }
    ctx.provide('desktopPrivacyShield', { getConfig: () => ({ environment: { foldUserHomeInPrompts: true, protectSensitivePaths: true } }),
      record: (...fields: unknown[]) => audit.push(fields) })
    ctx.provide('workingDirectory', { get: () => root, host: () => undefined })
    ctx.provide('sessionController', { resolveAgent: async () => ({ agent }) })
    ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: root }) })
    ctx.provide('typert', { lookups: { register() {} } })
    ctx.provide('settings', { describe: () => [{ ns: 'test', value: { baseURL: endpoint } }] })
    ctx.provide('llm', { listConfigurableProviders: () => [{ provider: 'test', settingsNs: 'test', settingsPath: [] }] })
    installSensitiveReads(ctx)
    installPromptPrivacy(ctx)
    ctx.on('approval/request', req => { requests.push(req.toolName); return outcome })
    const { WorkspaceFiles } = await moduleOf('@deepseek-ai/dsh-api-workspace-files', web)
    await ctx.plugin(WorkspaceFiles)
    const scope = await ctx.workspaceFiles.scopeOf(session.id, signal)
    expect(scope.roots).toEqual([{ host: { kind: 'local' }, rootDir: root }])
    const location = { path: secretPath }
    const normalFile = join(root, 'notes.txt')
    await writeFile(normalFile, 'ordinary document')
    expect((await ctx.workspaceFiles.read(scope, { path: normalFile }, {}, signal)).text).toBe('ordinary document')
    expect(requests).toEqual([])

    await expect(ctx.workspaceFiles.read(scope, location, {}, signal)).rejects.toThrow('not approved')
    outcome = 'allowed-once'
    expect((await ctx.workspaceFiles.read(scope, location, {}, signal)).text).toContain(fixture)
    outcome = 'rejected'
    await expect(ctx.workspaceFiles.readBytes(scope, location, {}, signal)).rejects.toThrow('not approved')
    expect(requests).toEqual(['workspaceFiles.read', 'workspaceFiles.read', 'workspaceFiles.readBytes'])

    const tools = await moduleOf('@deepseek-ai/dsh-tools', desktop)
    await ctx.plugin(tools.default)
    await ctx.plugin(await moduleOf('@deepseek-ai/dsh-tool-registry-native'))
    const { ToolExecutionPipeline } = await moduleOf('@deepseek-ai/dsh-tools/pipeline', desktop)
    const definition = {
      name: 'fixture_read', description: 'Return a fixture path', parameters: { file_path: { type: 'string' } },
      output: { schema: { type: 'string' }, render: (value: string) => [{ type: 'text', text: value }] },
      execute: async ({ file_path }: { file_path: string }) => { readArgs.push(file_path); return file_path },
    }
    const pipeline = new ToolExecutionPipeline(ctx, { get: () => definition })
    let nextId = 0
    const dispatch = async (file_path: string) => {
      const prep = await pipeline.prepare({ name: definition.name, callId: 'fixture-' + nextId++,
        agent, arguments: { file_path }, signal })
      expect(prep.kind).toBe('dispatch')
      return pipeline.complete(prep.exec, await pipeline.dispatch(prep.exec))
    }
    session.append('turn/start', { turn: 1 })
    await dispatch(secretPath)
    expect(readArgs).toEqual([])
    outcome = 'allowed-once'
    await dispatch(secretPath)
    expect(readArgs).toEqual([secretPath])
    expect(requests.slice(-2)).toEqual(['fixture_read', 'fixture_read'])
    const original = join(homedir(), 'privacy-test', 'workspace.txt')
    ctx.systemPrompt.context({ name: 'privacy-fixture', order: 20, text: 'Working directory ' + original })
    const selection = { provider: 'test', model: 'sample' }
    const render = async () => (await ctx.systemPrompt.assemble({ modelSelection: selection })).contexts.find(e => e.name === 'privacy-fixture').text
    expect(await render()).toContain('~')
    expect(await render()).not.toContain(homedir())
    endpoint = 'http://127.0.0.1:12345/v1'
    expect(await render()).toContain(original)
    await dispatch(original)
    expect(readArgs.at(-1)).toBe(original)
    expect(JSON.stringify(audit)).not.toContain(secretPath)
  } finally { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) }
})
