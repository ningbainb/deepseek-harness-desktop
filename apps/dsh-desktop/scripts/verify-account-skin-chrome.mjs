import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'
import { dismissFirstRunModelChooserWhenShown } from './dock-settings-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { switchToRegressionSkin } from './skin-regression-fixture.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const saveSnapshots = args.includes('--save-snapshots')
const temporary = await mkdtemp(join(tmpdir(), 'dsh-account-skin-chrome-'))
const userData = join(temporary, 'user-data')
const dshHome = join(temporary, 'dsh-home')
const evidence = { temporary, baiDirectLogin: false, loginDialog: null, authorizationLinkForwarded: false, authInit: false, callback: false, signedIn: false }
const requests = []
let initialization
let app
let page
let stage = 'startup'
let platformOrigin
const mock = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  requests.push({ path: request.url, body })
  let data
  if (request.url === '/auth-api/v0/dsh/auth_init') {
    initialization = body
    data = { authorize_url: `${platformOrigin}/dsh/authorize?authorize_id=isolated-fixture`, authorize_id: 'isolated-fixture', expires_in: 120 }
  } else if (request.url === '/auth-api/v0/dsh/auth_exchange') {
    assert.equal(body.code, 'isolated-code')
    assert.equal(body.redirect_uri, initialization.redirect_uri)
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), initialization.code_challenge)
    data = { token: 'dsh_mock_isolated_account_fixture', authorized_url: `${platformOrigin}/dsh/authorized` }
  } else {
    response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 1 }))
    return
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: data } }))
})

try {
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  platformOrigin = `http://127.0.0.1:${mock.address().port}`
  await Promise.all([mkdir(userData), mkdir(dshHome)])
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await writeFile(join(dshHome, 'cordis.patch.yml'), `- id: deepseek-account\n  config:\n    platformOrigin: ${platformOrigin}\n    desktopPlatform: ${process.platform}\n    allowLoopbackHttp: true\n- id: ui-settings-account\n  config:\n    step: done\n    completion: skipped\n`)
  await seedPrimaryRuntimePermissionForTest({ userData })
  const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
  app = await electron.launch({ executablePath: executable || electronPath,
    args: executable ? [] : [join(appDir, 'src', 'main.mjs')], cwd: appDir,
    env: { ...process.env, DSH_DESKTOP_USER_DATA: userData, DSH_HOME: dshHome, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_VERIFY_UPDATER: '0', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1' } })
  app.process().stdout?.on('data', chunk => process.stdout.write(chunk))
  app.process().stderr?.on('data', chunk => process.stderr.write(chunk))
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    page = app.windows().find(candidate => /^dsh-runtime:\/\/app\//u.test(candidate.url()))
    if (page) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(page, 'isolated Runtime window must become ready')
  await dismissFirstRunModelChooserWhenShown(page)
  page.on('console', message => { if (message.type() === 'error') console.error(`renderer: ${message.text()}`) })
  page.on('pageerror', error => console.error(`renderer exception: ${error.message}`))
  console.log(`Runtime window ready: ${temporary}`)
  await page.waitForFunction(() => window.__skinRuntime?.controller && document.querySelector('[data-dsh-frame]'), undefined, { timeout: 120_000 })
  await verifyXpLogin()
  console.log(`Account OAuth and bai login passed under XP: ${temporary}`)
} catch (error) {
  evidence.failure = { stage, message: error.message, stack: error.stack }
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
    await page.getByRole('dialog').count().then(dialogs => writeFile(join(temporary, 'failure-state.json'),
      JSON.stringify({ stage, dialogs }, null, 2))).catch(() => {})
  }
  console.error(`Account login failure evidence: ${temporary}`)
  throw error
} finally {
  await app?.close().catch(() => {})
  await new Promise(resolve => { mock.close(resolve); mock.closeAllConnections() })
  await writeFile(join(temporary, 'evidence.json'), JSON.stringify(evidence, null, 2))
}

async function snapshot(name) {
  if (saveSnapshots) await page.screenshot({ path: join(temporary, name) })
}

async function verifyXpLogin() {
  stage = 'xp-account-menu'
  await switchToRegressionSkin(page, 'xp')
  const account = page.locator('[data-signed-out="true"][aria-haspopup="menu"]').first()
  await account.click()
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: /^(?:登录|Sign in)$/u }) }).first()
  const official = menu.getByRole('menuitem', { name: /^(?:登录|Sign in)$/u })
  await menu.locator('[data-dsh-account-relay]').waitFor({ timeout: 15_000 })
  assert.equal(await official.isVisible(), true)
  assert.equal(await official.isEnabled(), true)
  const officialDetail = menu.locator('[data-dsh-account-official]')
  assert.match(await officialDetail.innerText(), /(?:DeepSeek 官方直连|Connect directly to DeepSeek)/u)
  const recommended = menu.locator('[data-dsh-account-relay]')
  assert.match(await recommended.innerText(), /(?:国内直连.*Claude \/ GPT|Direct access to Claude, GPT)/u)
  await snapshot('account-menu-xp.png')
  stage = 'xp-bai-login'
  await app.evaluate(({ shell }) => {
    globalThis.baiAccountBrowserLinks = []
    shell.openExternal = async target => { globalThis.baiAccountBrowserLinks.push(target) }
  })
  const windowsBeforeBai = app.windows().length
  await recommended.getByRole('menuitem', { name: /^(?:登录聚合模型中转（bai）|Sign in to Relay \(bai\))$/u }).click()
  const baiDialog = page.locator('[data-dsh-relay-access-root]').getByRole('dialog')
  const cancelBai = baiDialog.getByRole('button', { name: /^(?:取消连接|Cancel connection)$/u })
  await cancelBai.waitFor({ timeout: 30_000 })
  const baiDeadline = Date.now() + 15_000
  let baiLinks = []
  while (Date.now() < baiDeadline && baiLinks.length === 0) {
    baiLinks = await app.evaluate(() => globalThis.baiAccountBrowserLinks)
    if (baiLinks.length === 0) await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(baiLinks.length, 1, 'the account login opens the supplier browser once')
  const baiUrl = new URL(baiLinks[0])
  assert.equal(baiUrl.origin, 'https://api.1521003.xyz')
  assert.equal(baiUrl.pathname, '/dsh-desktop-connect.html')
  assert.equal(app.windows().length, windowsBeforeBai, 'bai authorization does not open the Extension Dock')
  evidence.baiDirectLogin = true
  await snapshot('bai-account-direct-login.png')
  await cancelBai.click()
  await baiDialog.getByRole('button', { name: /^(?:关闭|Close)$/u }).click()
  await baiDialog.waitFor({ state: 'hidden' })
  stage = 'xp-official-login'
  if (await account.getAttribute('aria-expanded') !== 'true') await account.click()
  await official.click()
  await page.getByRole('dialog').waitFor({ timeout: 15_000 })
  const loginDialog = await page.getByRole('dialog').evaluate(dialog => {
    const rectangle = dialog.getBoundingClientRect()
    const target = document.elementFromPoint(rectangle.left + rectangle.width / 2, rectangle.top + rectangle.height / 2)
    return { top: rectangle.top, bottom: rectangle.bottom, viewport: innerHeight, unobscured: target === dialog || dialog.contains(target) }
  })
  assert.ok(loginDialog.top >= 32 && loginDialog.bottom <= loginDialog.viewport, 'official login dialog fits below the Desktop caption')
  assert.equal(loginDialog.unobscured, true, 'XP skin must not intercept official login dialog interaction')
  evidence.loginDialog = loginDialog
  await snapshot('official-login-xp.png')
  await page.waitForFunction(() => document.body.innerText.includes('isolated-fixture') || /等待登录|Continue in your browser|Waiting/.test(document.body.innerText), undefined, { timeout: 15_000 })
  const initializationDeadline = Date.now() + 15_000
  while (initialization === undefined && Date.now() < initializationDeadline) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(initialization, 'official account start reached the isolated auth_init endpoint')
  assert.equal(initialization.code_challenge_method, 'S256')
  assert.equal(initialization.login_source, 'desktop')
  const callback = new URL(initialization.redirect_uri)
  assert.equal(callback.hostname, '127.0.0.1')
  assert.equal(callback.pathname, '/oauth/callback')
  assert.ok(callback.port && callback.port !== new URL(platformOrigin).port)
  evidence.authInit = true
  await app.evaluate(({ shell }) => {
    globalThis.accountAuthorizationLinks = []
    shell.openExternal = async target => { globalThis.accountAuthorizationLinks.push(target) }
  })
  const authorizationLink = 'https://platform.deepseek.com/dsh/authorize?authorize_id=isolated-fixture&theme=dark'
  const windowCount = app.windows().length
  await page.evaluate(target => { window.open(target, '_blank', 'noopener,noreferrer') }, authorizationLink)
  const forwardingDeadline = Date.now() + 15_000
  let forwarded = []
  while (Date.now() < forwardingDeadline) {
    forwarded = await app.evaluate(() => globalThis.accountAuthorizationLinks)
    if (forwarded.length > 0) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.deepEqual(forwarded, [authorizationLink], 'official HTTPS authorization link reaches the system browser boundary')
  assert.equal(app.windows().length, windowCount, 'official authorization must not create an Electron popup')
  evidence.authorizationLinkForwarded = true
  stage = 'xp-oauth-callback'
  assert.equal((await fetch(`${callback.origin}/api/account/getState`)).status, 404)
  assert.equal((await fetch(`${callback.origin}/oauth/callback?code=isolated-code&state=foreign-state`)).status, 400)
  const accepted = await fetch(`${initialization.redirect_uri}?code=isolated-code&state=${encodeURIComponent(initialization.state)}`, { redirect: 'manual' })
  assert.equal(accepted.status, 302)
  assert.equal(new URL(accepted.headers.get('location')).pathname, '/dsh/authorized')
  evidence.callback = true
  await page.locator('[data-signed-out="false"][aria-haspopup="menu"]').waitFor({ timeout: 30_000 })
  evidence.signedIn = true
  assert.equal(requests.filter(request => request.path === '/auth-api/v0/dsh/auth_exchange').length, 1)
  await snapshot('signed-in-xp.png')
  await app.close()
  app = undefined
  await assert.rejects(fetch(`${callback.origin}/oauth/callback?code=isolated-code&state=x`))
}
