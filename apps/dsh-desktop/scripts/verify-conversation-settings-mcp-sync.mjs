import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'

const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), 'dsh-settings-mcp-e2e-')))
const home = join(root, 'dsh-home')
const cliHome = join(root, 'cli-home')
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
const appDir = fileURLToPath(new URL('..', import.meta.url))
const claude = join(cliHome, '.claude.json')
const codex = join(cliHome, '.codex', 'config.toml')
const opencode = join(cliHome, '.config', 'opencode', 'opencode.json')
const provider = 'settings-mcp-fixture'
const fixtureKey = 'synthetic-settings-mcp-key'
const serverName = 'fixture-docs'
const publicUrl = 'https://fixtures.example.com/mcp'
const originalClaude = JSON.stringify({ mcpServers: { [serverName]: { type: 'http', url: publicUrl } } }) + '\n'
const originalCodex = '# preserve this setting\nmodel = "fixture"\n'
const originalOpenCode = '{"theme":"dark"}\n'
const mcpArgs = { source: 'claude-code', name: serverName, targets: ['codex', 'opencode'] }
const settingsTool = 'desktop_conversation_settings'
const mcpTool = 'desktop_mcp_sync'
const settingsArgs = { setting: 'petVisibility', action: 'set', value: false }
const attempts = [
  { id: 'setting-deny', tool: settingsTool, args: settingsArgs, choice: '拒绝', approval: /桌面宠物可见性|Desktop pet visibility/u, expected: /not approved/u },
  { id: 'setting-read', tool: settingsTool, args: { setting: 'petVisibility', action: 'read' }, expected: /"value"\s*:\s*true/u },
  { id: 'setting-apply', tool: settingsTool, args: settingsArgs, choice: '允许一次', approval: /桌面宠物可见性|Desktop pet visibility/u, expected: /"value"\s*:\s*false/u },
  { id: 'mcp-preview', tool: mcpTool, args: { ...mcpArgs, action: 'preview' }, expected: /"status"\s*:\s*"preview"/u },
  { id: 'mcp-deny', tool: mcpTool, args: { ...mcpArgs, action: 'apply' }, choice: '拒绝', approval: /公开 MCP 端点|public MCP endpoint/u, expected: /not approved/u },
  { id: 'mcp-apply', tool: mcpTool, args: { ...mcpArgs, action: 'apply' }, choice: '允许一次', approval: /公开 MCP 端点|public MCP endpoint/u, expected: /"status"\s*:\s*"applied"/u },
  { id: 'mcp-rollback', tool: mcpTool, args: { action: 'rollback' }, choice: '允许一次', approval: /旧 MCP 配置|previous MCP configuration/u, expected: /"status"\s*:\s*"rolled-back"/u },
]

let app, attempt, transactionId
const fixtureFailure = Promise.withResolvers()
const checks = new Set()

function send(res, delta, finish) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [part, reason] of [[delta, null], [{}, finish]]) {
    res.write('data: ' + JSON.stringify({
      id: provider, object: 'chat.completion.chunk', created: 0, model: provider,
      choices: [{ index: 0, delta: part, finish_reason: reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    assert.equal(req.headers.authorization, 'Bearer ' + fixtureKey)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const tools = body.tools?.map(entry => entry.function?.name) ?? []
    const triggered = attempt && tools.length && body.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes('Run the fixture check ' + attempt.id))
    if (!triggered) return send(res, { role: 'assistant', content: 'Test provider ready.' }, 'stop')
    assert.ok(tools.includes(settingsTool) && tools.includes(mcpTool), 'Both tools must be mounted in the live local owner session')
    const id = 'call-' + attempt.id
    const result = body.messages.find(message => message.role === 'tool' && message.tool_call_id === id)
    if (!result) {
      const args = attempt.id === 'mcp-rollback' ? { ...attempt.args, transactionId } : attempt.args
      return send(res, {
        role: 'assistant',
        tool_calls: [{ index: 0, id, type: 'function', function: { name: attempt.tool, arguments: JSON.stringify(args) } }],
      }, 'tool_calls')
    }
    const resultText = typeof result.content === 'string' ? result.content : result.content.map(part => part.text ?? '').join('')
    assert.match(resultText, attempt.expected)
    if (attempt.id === 'mcp-apply') {
      transactionId = /"transactionId"\s*:\s*"([0-9a-f-]{36})"/u.exec(resultText)?.[1]
      assert.ok(transactionId)
    }
    checks.add(attempt.id)
    send(res, { role: 'assistant', content: 'Verified ' + attempt.id + '.' }, 'stop')
  } catch (error) {
    fixtureFailure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

function watch(action) {
  return Promise.race([action, fixtureFailure.promise.then(error => { throw error })])
}

async function assertOriginalCliFiles() {
  assert.equal(await readFile(claude, 'utf8'), originalClaude)
  assert.equal(await readFile(codex, 'utf8'), originalCodex)
  assert.equal(await readFile(opencode, 'utf8'), originalOpenCode)
}

try {
  await Promise.all([home, userData, workspace, dirname(codex), dirname(opencode), join(root, 'appdata'), join(root, 'local-appdata')]
    .map(path => mkdir(path, { recursive: true })))
  await Promise.all([writeFile(claude, originalClaude), writeFile(codex, originalCodex), writeFile(opencode, originalOpenCode)])
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready) })
  const route = { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKeyEnv: 'DSH_SETTINGS_MCP_FIXTURE_KEY' }
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider, model: provider },
    'llm-deepseek': { ...route, baseURL: 'http://127.0.0.1:9/unused' },
    'llm-pi-ai': { providers: { [provider]: { ...route, api: 'openai-completions', displayName: 'Settings MCP Test',
      models: [{ id: provider, name: 'Settings MCP Test' }] } } },
    pet: { visible: true },
  }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:DSH_|ELECTRON_|DEEPSEEK|OPENAI|ANTHROPIC|CLAUDE|CODEX|OPENCODE|XDG_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)
      && !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout: 180_000,
    env: { ...env, HOME: cliHome, USERPROFILE: cliHome, APPDATA: join(root, 'appdata'), LOCALAPPDATA: join(root, 'local-appdata'),
      CLAUDE_CONFIG_DIR: cliHome, CODEX_HOME: dirname(codex), OPENCODE_CONFIG_DIR: dirname(opencode),
      DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_SETTINGS_MCP_FIXTURE_KEY: fixtureKey },
  })
  const launchHome = await app.evaluate(() => process.getBuiltinModule('node:os').homedir())
  assert.equal(await realpath(launchHome), cliHome)
  await useChineseFixtureLocale(app)
  const page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
  assert.equal(agentPreset, 'work-office')
  await rpc(page, 'session/selectModel', { sessionId, provider, model: provider })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  for (const check of attempts) {
    attempt = check
    await composer.getByRole('textbox').fill('Run the fixture check ' + check.id)
    await composer.locator('button[aria-busy]').click({ timeout: 60_000 })
    if (check.choice) {
      const pending = page.locator('[data-approval-key]').filter({ hasText: check.approval })
      await watch(pending.waitFor({ timeout: 45_000 }))
      if (check.id === 'mcp-deny' || check.id === 'mcp-apply') {
        await assertOriginalCliFiles()
        const description = await pending.innerText()
        for (const value of [publicUrl, codex, opencode]) assert.ok(description.includes(value), 'Approval must identify the exact endpoint and target files')
      }
      await pending.getByRole('button', { name: check.choice, exact: true }).click()
    }
    await watch(conversation.getByText('Verified ' + check.id + '.', { exact: true }).waitFor({ timeout: 45_000 }))
    if (check.id === 'mcp-preview' || check.id === 'mcp-deny' || check.id === 'mcp-rollback') await assertOriginalCliFiles()
    if (check.id === 'mcp-apply') {
      assert.equal(await readFile(claude, 'utf8'), originalClaude)
      assert.equal(await readFile(codex, 'utf8'), originalCodex + '\n[mcp_servers."fixture-docs"]\nurl = "' + publicUrl + '"\n')
      assert.deepEqual(JSON.parse(await readFile(opencode, 'utf8')), {
        theme: 'dark', mcp: { servers: { [serverName]: { type: 'remote', url: publicUrl } } },
      })
    }
  }
  assert.deepEqual([...checks], attempts.map(check => check.id))
  console.log(JSON.stringify({ passed: true, mode: 'source-electron', checks: [...checks] }))
} catch (error) {
  console.error('Settings and MCP fixture stage ' + (attempt?.id ?? 'startup'))
  throw error
} finally {
  try { await closeIsolatedElectron(app) }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
