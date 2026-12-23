import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createMemoryItem, MemoryStore } from '@ningbainb/dsh-memory'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { createFixtureWorkspace, createIsolatedFreshSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { prepareWorkspaceStateProbe, readWorkspaceStateProbe } from './workspace-state-probe-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { decryptSyncSnapshot } from '../src/sync/envelope.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'dsh-encrypted-sync-e2e-'))
const home = join(temporary, 'home')
const userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace')
const timeout = 60_000
let app
let server

async function fixtureCertificate() {
  const key = join(temporary, 'fixture-key.pem')
  const cert = join(temporary, 'fixture-cert.pem')
  const run = promisify(execFile)
  if (process.platform === 'win32') {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '$rsa = [System.Security.Cryptography.RSA]::Create(2048)',
      "$request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=127.0.0.1', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)",
      '$san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()',
      '$san.AddIpAddress([System.Net.IPAddress]::Loopback)',
      '$request.CertificateExtensions.Add($san.Build())',
      '$certificate = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-1), [DateTimeOffset]::UtcNow.AddHours(1))',
      '[System.IO.File]::WriteAllText($env:DSH_SYNC_TEST_CERT, $certificate.ExportCertificatePem())',
      '[System.IO.File]::WriteAllText($env:DSH_SYNC_TEST_KEY, $rsa.ExportPkcs8PrivateKeyPem())',
    ].join('\n')
    await run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, DSH_SYNC_TEST_CERT: cert, DSH_SYNC_TEST_KEY: key }, windowsHide: true,
    })
  } else {
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert])
  }
  return { key: await readFile(key), cert: await readFile(cert, 'utf8') }
}

try {
  await Promise.all([home, userData, workspace].map(path => mkdir(path, { recursive: true })))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await prepareWorkspaceStateProbe({ home })
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(?:DSH_|ELECTRON_|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)$)|(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
  const tls = await fixtureCertificate()
  const requests = []
  let backup
  const password = 'fixture-synthetic-webdav-password'
  const passphrase = 'fixture-only-backup-passphrase'
  const expectedAuth = 'Basic ' + Buffer.from('fixture-user:' + password).toString('base64')
  server = createServer(tls, async (request, response) => {
    const { method, url, headers } = request
    requests.push({ method, url })
    if (url !== '/fixtures/test.dshsync' || headers.authorization !== expectedAuth) return response.writeHead(403).end()
    if (method === 'PUT') {
      if (backup || headers['if-none-match'] !== '*') return response.writeHead(412).end()
      backup = Buffer.concat(await Array.fromAsync(request))
      return response.writeHead(201).end()
    }
    if (method === 'GET' && backup) return response.writeHead(200).end(backup)
    return response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  app = await electron.launch({
    executablePath: electronPath, args: [join(appDir, 'src/main.mjs')], cwd: appDir, timeout,
    env: {
      ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents-home'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
    },
  })
  const page = await app.firstWindow({ timeout })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout })
  await dismissFirstRunModelChooserWhenShown(page)
  const continueButton = page.getByRole('button', { name: /^(?:继续|Continue)$/u })
  await continueButton.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {})
  if (await continueButton.isVisible()) await continueButton.click()
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
  // The runtime URL can be ready before the default blank session exists.
  // Take the archive fixture's baseline only after that session is selected.
  const initialRow = page.locator('[role="treeitem"][data-row-key^="session:"][aria-selected="true"]')
  await initialRow.waitFor({ state: 'visible', timeout })
  const initialKey = await initialRow.getAttribute('data-row-key')
  assert.match(initialKey ?? '', /^session:.+/u)
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const sessionId = await createIsolatedFreshSessionInWorkspace({
    page, workspaceId, workspacePath: workspace, rpc, readWorkspace: () => readWorkspaceStateProbe(page),
  })
  assert.notEqual('session:' + sessionId, initialKey, 'Sync must run in its own workspace session')
  const conversation = page.locator('[data-conversation-session="' + sessionId + '"]')
  const editor = conversation.locator('[data-composer-card] [role="textbox"][contenteditable]:not([contenteditable="false"])')
  await editor.fill('/dshsync')
  await editor.press('Enter')
  const card = conversation.locator('[data-dsh-encrypted-sync-card]')
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  await card.getByRole('button', { name: /^(Hide|隐藏)$/u }).click()
  await card.waitFor({ state: 'hidden' })
  await editor.fill('/dshsync synthetic-inline-argument')
  await editor.press('Enter')
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await conversation.getByText('synthetic-inline-argument').count(), 0)
  assert.equal(await conversation.locator('input[type=password]').count(), 0)
  assert.equal(await page.evaluate(() => typeof window.encryptedSync), 'undefined')
  const nextWindow = app.waitForEvent('window', { timeout: 12_000 })
  const open = card.getByRole('button', { name: /^(Open backup window|打开备份窗口)$/u })
  const [form] = await Promise.all([nextWindow, open.click()])
  await form.waitForURL(url => url.pathname.endsWith('/sync/dialog.html'), { timeout: 12_000 })
  assert.equal(await form.evaluate(() => typeof window.encryptedSync?.submit), 'function')
  assert.equal(await form.evaluate(() => typeof window.dshDesktop), 'undefined')
  await form.locator('input[name=url]').fill('http://127.0.0.1/refused.dshsync')
  await form.locator('input[name=username]').fill('fixture-user')
  await form.locator('input[name=password]').fill('fixture-password')
  await form.locator('input[name=passphrase]').fill('fixture-only-passphrase')
  await form.locator('button[type=submit]').click()
  await form.getByRole('status').filter({ hasText: /.dshsync/u }).waitFor({ timeout: 12_000 })
  assert.equal(await form.locator('input[name=password]').inputValue(), '')
  assert.equal(await form.locator('input[name=passphrase]').inputValue(), '')
  assert.equal(await card.getByText('fixture-only-passphrase', { exact: true }).count(), 0)

  // The application uses the stock TLS verifier. Trust the temporary localhost certificate in this test process only.
  await app.evaluate(({ dialog }, cert) => {
    const tls = process.getBuiltinModule('node:tls')
    tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert])
    const original = dialog.showMessageBox
    globalThis.syncFixture = { response: 0, prompts: [] }
    dialog.showMessageBox = (window, options) => {
      if (window?.webContents?.getURL()?.endsWith('/sync/dialog.html')) {
        globalThis.syncFixture.prompts.push({ type: options.type, message: options.message, detail: options.detail })
        return Promise.resolve({ response: globalThis.syncFixture.response })
      }
      return original(window, options)
    }
  }, tls.cert)

  const { principal: { id: owner } } = JSON.parse(await readFile(join(home, 'user-scope', 'principal.json'), 'utf8'))
  const memory = new MemoryStore({ rootDir: join(home, 'memory'), storage: 'sqlite' })
  const common = { scope: 'global', principalId: owner, source: 'explicit', createdAt: 1, updatedAt: 1 }
  const backedUpMemory = createMemoryItem({ ...common, id: 'fixture-before', content: 'One memory in the encrypted fixture.' })
  const newerMemory = createMemoryItem({ ...common, id: 'fixture-after', content: 'A later local memory remains after restore.' })
  const fillCredentialFields = async () => {
    await form.locator('input[name=url]').fill('https://127.0.0.1:' + server.address().port + '/fixtures/test.dshsync')
    await form.locator('input[name=username]').fill('fixture-user')
    await form.locator('input[name=password]').fill(password)
    await form.locator('input[name=passphrase]').fill(passphrase)
  }

  try {
    await memory.update(owner, current => ({ ...current, items: [backedUpMemory] }))
    await fillCredentialFields()
    await form.locator('button[type=submit]').click()
    await form.getByRole('status').filter({ hasText: /Action cancelled|已取消/u }).waitFor({ timeout: 12_000 })
    assert.deepEqual(requests, [], 'Cancel keeps the remote object untouched.')
    await app.evaluate(() => { globalThis.syncFixture.response = 1 })
    await fillCredentialFields()
    await form.locator('button[type=submit]').click()
    await form.getByRole('status').filter({ hasText: /Encrypted backup saved|加密备份已保存/u }).waitFor({ timeout: 12_000 })
    assert.equal(backup.includes(Buffer.from(backedUpMemory.content)), false)
    assert.equal(backup.includes(Buffer.from(password)), false)
    const decoded = await decryptSyncSnapshot(backup, passphrase)
    assert.equal(decoded.memory[0].content, backedUpMemory.content)
    assert.deepEqual(Object.keys(decoded).sort(), ['apps', 'memory', 'plays'])

    await memory.update(owner, current => ({ ...current, items: [newerMemory] }))
    await form.locator('select[name=operation]').selectOption('restore')
    await fillCredentialFields()
    await form.locator('button[type=submit]').click()
    await form.getByRole('status').filter({ hasText: /Added 1 record|已添加 1 条记录/u }).waitFor({ timeout: 12_000 })
    assert.deepEqual((await memory.load(owner)).items.map(item => item.id).sort(), ['fixture-after', 'fixture-before'])

    const removed = await page.evaluate(async ({ id, updatedAt }) => {
      const response = await fetch('/api/dsh-memory/items', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'remove', id, expectedUpdatedAt: updatedAt }),
      })
      return response.json()
    }, { id: backedUpMemory.id, updatedAt: backedUpMemory.updatedAt })
    assert.deepEqual(removed, { ok: true, removed: true })
    await fillCredentialFields()
    await form.locator('button[type=submit]').click()
    await form.getByRole('status').filter({ hasText: /Added 0 records\. Skipped 1\.|已添加 0 条记录，已跳过 1 条/u }).waitFor({ timeout: 12_000 })
    assert.deepEqual((await memory.load(owner)).items.map(item => item.id), ['fixture-after'])
    assert.deepEqual(requests, [
      { method: 'PUT', url: '/fixtures/test.dshsync' },
      { method: 'GET', url: '/fixtures/test.dshsync' },
      { method: 'GET', url: '/fixtures/test.dshsync' },
    ])
    const prompts = await app.evaluate(() => globalThis.syncFixture.prompts)
    assert.equal(prompts.length, 4)
    assert.ok(prompts.every(prompt => prompt.type === 'question' && prompt.detail.includes('.dshsync')))
    assert.equal(JSON.stringify(prompts).includes(passphrase), false)
  } finally {
    await memory.close()
  }
  process.stdout.write('Encrypted backup, owner-gated restore, and deletion receipts verified over localhost TLS.\n')
} catch (error) {
  const log = await readFile(join(userData, 'logs/runtime.log'), 'utf8').catch(() => '')
  if (log) process.stderr.write(log.slice(-5_000))
  throw error
} finally {
  await closeIsolatedElectron(app)
  if (server) await new Promise(resolve => server.close(resolve))
  await rm(temporary, { recursive: true, force: true })
}
