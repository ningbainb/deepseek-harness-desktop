import assert from 'node:assert/strict'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import childProcess from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { ensureDesktopProfile } from '../src/profile.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { openDockSetting, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { waitForAsyncPageFunction } from './async-page-predicate.mjs'
import { relayProviderProfile } from '../../../packages/dsh-web-ui-settings/src/relay-protocol.ts'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-image-adaptation-'))
const dshHome = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace')
const requests = []
const capabilities = []
const errors = []
const fixtureName = '@fixture/dsh-image-adaptation'
const sonnet = 'claude-sonnet-5-5'
let app
let main
let settings
let stage = 'setup'

// Every model request terminates on this local synthetic provider.
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
  const body = JSON.parse(Buffer.concat(chunks).toString())
  requests.push(body)
  if (body.stream !== true) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Synthetic image description.' } }] }))
    return
  }
  writeFixtureCompletion(res, { id: 'image-fixture', model: body.model },
    { role: 'assistant', content: 'Synthetic image verification complete.' }, 'stop')
})

async function installClientProbe() {
  await ensureDesktopProfile({ dshHome })
  const profile = join(dshHome, 'profiles', 'desktop')
  const target = join(profile, 'node_modules', '@fixture', 'dsh-image-adaptation')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'package.json'), JSON.stringify({
    name: fixtureName, version: '0.0.0-test', type: 'module', main: 'index.mjs',
    exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: ['@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-ui-workspace', '@ningbainb/dsh-tool-describe-image'] } },
  }))
  await writeFile(join(target, 'index.mjs'), 'export function apply() {}\n')
  await writeFile(join(target, 'cordis.patch.yml'), `- insert:\n    - id: image-adaptation-fixture\n      name: '${fixtureName}'\n`)
  // This test-only package exposes public services, without replacing any
  // browser factory, settings implementation, Host route or model verdict.
  await writeFile(join(target, 'client.js'), `window.__ModuleLoader__.load({ id: ${JSON.stringify(fixtureName)}, factory: () => ({
    inject: ['sessions', 'conversation', 'uiWorkspace'],
    apply(ctx) {
      const recentDrafts = new Map();
      globalThis.__imageAdaptation = {
        async create(workspaceId) { const id = await ctx.sessions.create({ workspaceId }); ctx.uiWorkspace.openSession(id); return id; },
        hookInstalled() { return ctx.conversation.__dshDescribeImageSendHooked === true; },
        snapshot(sessionId) { return ctx.sessions.binding(sessionId)?.session.getSnapshot(); },
        retained(sessionId) { return ctx.conversation.resolveDraftAttachments(recentDrafts.get(sessionId) ?? []).length; },
        async send(sessionId, text, corruptImage = false) {
          const session = ctx.sessions.binding(sessionId)?.session;
          if (!session) throw new Error('real Session binding is absent');
          const bytes = corruptImage ? Uint8Array.of(0, 1, 2)
            : Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
          const drafts = ctx.conversation.createDrafts(sessionId, [new File([bytes], 'pixel.png', { type: 'image/png' })]);
          const ids = drafts.map(draft => draft.id);
          recentDrafts.set(sessionId, ids);
          const outcome = await ctx.conversation.sendSession(session, text, ids, 'queue', new AbortController().signal);
          return { outcome, retained: ctx.conversation.resolveDraftAttachments(ids).length };
        },
      };
    }
  }) });\n`)
  const manifestPath = join(profile, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.dependencies[fixtureName] = '0.0.0-test'
  manifest.dsh.profile.bundles.push(fixtureName)
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
}

async function selectModel(sessionId, model, fallbackReady = true) {
  await rpc(main, 'session/selectModel', { sessionId, provider: 'image-fixture', model })
  const capability = await main.evaluate(async id => (await fetch('/describe-image/capability?session=' + encodeURIComponent(id))).json(), sessionId)
  assert.deepEqual(capability, { ok: true, value: model === sonnet
    ? { acceptsImages: true, known: true }
    : { acceptsImages: false, known: true, fallbackReady } })
  capabilities.push({ model, ...capability.value })
}

async function waitForModelRequest(predicate) {
  const deadline = Date.now() + 30000
  while (!requests.some(predicate)) {
    assert.ok(Date.now() < deadline, 'the local synthetic provider received the expected model request')
    await new Promise(resolvePoll => setTimeout(resolvePoll, 100))
  }
}

async function waitForIdle(sessionId) {
  await main.waitForFunction(id => {
    const snapshot = globalThis.__imageAdaptation.snapshot(id)
    return snapshot && !snapshot.running && !snapshot.awaitingFirstTurn && snapshot.pendingSubmissions.length === 0
  }, sessionId, { timeout: 30000 })
  assert.equal(await main.evaluate(id => globalThis.__imageAdaptation.snapshot(id).lastAgentError, sessionId), null)
}

async function saveVisionSettings() {
  await settings.locator('[data-dsh-dock-settings="describe-image"] [data-dock-save]').click()
  await settings.waitForFunction(() => document.querySelector('[data-dsh-dock-settings="describe-image"] [data-dock-dirty]')?.getAttribute('data-dock-dirty') === 'false')
}

async function waitForVisionSetting(sessionId, property, value) {
  await waitForAsyncPageFunction(main, async ({ sessionId, property, value }) => {
    const response = await fetch('/describe-image/capability?session=' + encodeURIComponent(sessionId))
    const envelope = await response.json()
    return envelope.ok === true && envelope.value[property] === value
  }, { sessionId, property, value }, { timeout: 12000, polling: 200 })
}

async function saveInterception(sessionId, enabled) {
  const select = settings.locator('#settings-describe-image-intercept')
  await select.selectOption(String(enabled))
  await saveVisionSettings()
  assert.equal(await select.inputValue(), String(enabled))
  await waitForVisionSetting(sessionId, enabled ? 'fallbackReady' : 'interceptImageSend', enabled)
}

try {
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const port = server.address().port
  await Promise.all([mkdir(dshHome), mkdir(userData), mkdir(workspace)])
  await writeFile(join(dshHome, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider: 'image-fixture', model: 'text' },
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_IMAGE_FIXTURE_KEY' },
    'llm-pi-ai': { providers: { 'image-fixture': {
      baseURL: `http://127.0.0.1:${port}/v1`, apiKeyEnv: 'DSH_IMAGE_FIXTURE_KEY', api: 'openai-completions', displayName: 'Image Fixture',
      models: [
        { id: 'text', name: 'Text Fixture', input: ['text'], contextWindow: 262144, maxTokens: 1024 },
        { ...relayProviderProfile([{ id: sonnet, name: 'Vision Fixture' }]).models[0], contextWindow: 262144, maxTokens: 1024 },
      ],
    } } },
  }))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await installClientProbe()
  stage = 'launch'
  // Playwright does not expose windowsHide for Electron. Limit this override
  // to this runner's isolated launch, then restore the original function.
  const originalSpawn = childProcess.spawn
  childProcess.spawn = (command, args, options) => originalSpawn(command, args, { ...options, windowsHide: true })
  try {
    app = await electron.launch({ executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, env: {
      ...process.env, DSH_HOME: dshHome, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1',
      DSH_IMAGE_FIXTURE_KEY: 'synthetic-image-key', VISION_API_KEY: 'synthetic-image-key',
    } })
  } finally {
    childProcess.spawn = originalSpawn
  }
  await useChineseFixtureLocale(app)
  main = await app.firstWindow()
  main.on('pageerror', error => errors.push(error.message))
  await main.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120000 })
  await main.waitForFunction(() => globalThis.__imageAdaptation?.hookInstalled() === true, undefined, { timeout: 60000 })
  stage = 'create-session'
  const workspaceId = await createFixtureWorkspace(main, workspace)
  const sessionId = await main.evaluate(id => globalThis.__imageAdaptation.create(id), workspaceId)
  const attachRequests = []
  main.on('request', request => { if (new URL(request.url()).pathname === '/describe-image/attach') attachRequests.push(request) })

  stage = 'native-images'
  await selectModel(sessionId, sonnet)
  let count = attachRequests.length
  const native = await main.evaluate(id => globalThis.__imageAdaptation.send(id, 'Native image fixture.'), sessionId)
  assert.deepEqual(native.outcome, { kind: 'success' })
  assert.equal(attachRequests.length, count)
  await waitForModelRequest(body => body.model === sonnet && body.messages?.some(message =>
    Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')))
  await waitForIdle(sessionId)
  await main.waitForFunction(id => globalThis.__imageAdaptation.retained(id) === 0, sessionId)

  stage = 'unconfigured-fallback'
  await selectModel(sessionId, 'text', false)
  count = attachRequests.length
  const unconfigured = await main.evaluate(id => globalThis.__imageAdaptation.send(id, 'Unconfigured image fixture.'), sessionId)
  assert.equal(unconfigured.outcome.kind, 'error')
  assert.match(unconfigured.outcome.text, /视觉模型|vision model/u)
  assert.equal(unconfigured.retained, 1)
  assert.equal(attachRequests.length, count)
  assert.equal(requests.some(body => body.messages?.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes('Unconfigured image fixture.'))), false)

  stage = 'configure-fallback'
  settings = (await openDockSetting(app, main, 'describe-image')).settings
  await settings.locator('#settings-describe-image-baseurl').fill(`http://127.0.0.1:${port}/v1`)
  await settings.locator('#settings-describe-image-model').fill(sonnet)
  await saveVisionSettings()
  await waitForVisionSetting(sessionId, 'fallbackReady', true)

  stage = 'text-images'
  await selectModel(sessionId, 'text')
  count = attachRequests.length
  const converted = await main.evaluate(id => globalThis.__imageAdaptation.send(id, 'Text image fixture.'), sessionId)
  assert.deepEqual(converted, { outcome: { kind: 'success' }, retained: 0 })
  assert.equal(attachRequests.length, count + 1)
  await waitForModelRequest(body => body.model === 'text' && body.messages?.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Text image fixture.')))
  await waitForIdle(sessionId)

  stage = 'dock-toggle'
  await settings.locator('#settings-describe-image-intercept').waitFor()
  await saveInterception(sessionId, false)
  count = attachRequests.length
  const disabled = await main.evaluate(id => globalThis.__imageAdaptation.send(id, 'Disabled image fixture.'), sessionId)
  assert.equal(attachRequests.length, count)
  assert.equal(disabled.outcome.kind, 'error', 'text model rejects raw images when interception is explicitly disabled')
  assert.equal(disabled.retained, 1, 'failed native admission retains the real SDK draft')
  await saveInterception(sessionId, true)

  stage = 'upload-failure'
  const [rejected, failure] = await Promise.all([
    main.waitForResponse(response => new URL(response.url()).pathname === '/describe-image/attach'),
    main.evaluate(id => globalThis.__imageAdaptation.send(id, 'Upload failure fixture.', true), sessionId),
  ])
  assert.equal(rejected.status(), 422)
  assert.equal(failure.outcome.kind, 'error')
  assert.equal(failure.retained, 1)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: true, mode: 'development-electron', capabilities, nativeImages: true, convertedImages: true, dockSwitch: true, unconfiguredDraftPreserved: true, failedDraftsPreserved: true, syntheticRequests: requests.length, paidRequests: 0 }))
} catch (error) {
  console.error(JSON.stringify({ stage, temporary, errors, modelRequests: requests.map(body => ({ model: body.model, stream: body.stream, messages: body.messages?.map(message => ({ role: message.role, parts: Array.isArray(message.content) ? message.content.map(part => part.type) : 'text' })) })), page: await main?.evaluate(() => ({ url: location.href, text: document.body?.innerText.slice(0, 1600), probe: Boolean(globalThis.__imageAdaptation) })).catch(() => undefined) }))
  throw error
} finally {
  await app?.close().catch(() => {})
  await new Promise(resolveClose => server.close(resolveClose))
  if (!resolve(temporary).startsWith(resolve(tmpdir()) + sep)) throw new Error('fixture cleanup escaped the temporary root')
  await rm(temporary, { recursive: true, force: true }).catch(() => {})
}
