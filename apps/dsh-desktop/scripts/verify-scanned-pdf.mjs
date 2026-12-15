import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { strFromU8, unzipSync } from 'fflate'
import { _electron as electron } from 'playwright'
import { imageSize } from '../../../packages/dsh-doc-ingest/src/host/media-image.ts'
import { pdfWithStreams, SCAN_IMAGE } from '../../../packages/dsh-doc-ingest/tests/pdf-fixture.ts'
import { pdfDraftPrompt, pdfDraftReply, verifyPdfAttachmentDraft } from './pdf-attachment-fixture.mjs'
import { previousWorkbook, verifyWorkbookDiff, monthlyWorkbook, verifyWorkbookResult, workbookFilename, workbookReadPrompt, workbookReadReply } from './workbook-read-fixture.mjs'
import { writeFixtureCompletion } from './chat-completion-fixture.mjs'
import { createFixtureWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { navigateNativeBrowserSession } from './native-browser-session-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { rpc } from './runtime-rpc-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const attachmentOnly = process.argv.includes('--pdf-attachment-only')
const workbookOnly = process.argv.includes('--workbook-read-only')
assert.ok(!(attachmentOnly && workbookOnly), 'Choose one focused E2E mode per run.')
const workbookCallId = 'workbook-read-summary'
let workbookResults = 0
let compared = false
const attachmentTurns = []
const appDir = fileURLToPath(new URL('..', import.meta.url))
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const temporaryRoot = await realpath(tmpdir())
const temporary = await realpath(await mkdtemp(join(temporaryRoot, 'dsh-scanned-pdf-e2e-')))
const home = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const workspace = join(temporary, 'workspace')
const timeout = 60_000
const fixtureKey = 'synthetic-pdf-key'
const filename = 'synthetic-scan.pdf'
const transcript = 'Minutes approved for the synthetic fixture.'
const mainTranscript = 'Main visual model verified the synthetic fixture.'
const docxTitle = 'Transcribed synthetic minutes'
const docxCallId = 'scan-docx'
const attempts = [
  { prompt: 'Request scanned PDF transcription, denial case.', result: 'Scan denial verified.', id: 'scan-denied', allowed: false },
  { prompt: 'Transcribe the synthetic scanned PDF and deliver it as an editable Word document.', result: 'Scan transcript verified.', id: 'scan-approved', allowed: true },
  { prompt: 'Transcribe the synthetic scan using this vision model.', result: 'Primary scan transcript verified.', id: 'scan-main', allowed: true, primary: true },
]
const failures = []
const fixtureFailure = Promise.withResolvers()
let approvalsGranted = 0
let visionRequests = 0
let mainVisionRequests = 0
let page
let app
let stage = 'setup'

function toolCall(name, id, args) {
  return { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
}

function waitForFixture(action) {
  return Promise.race([action, fixtureFailure.promise.then(error => { throw error })])
}

function measuredPage(encoded) {
  const jpeg = Buffer.from(encoded, 'base64')
  assert.deepEqual(jpeg.subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]))
  assert.ok(jpeg.length > 1000 && jpeg.length <= 200 * 1024)
  const { width, height } = imageSize({ name: 'page.jpeg', format: 'jpeg', bytes: Uint8Array.from(jpeg) })
  assert.ok(Math.max(width, height) <= 1280)
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || !['/model/v1/chat/completions', '/vision/v1/chat/completions'].includes(req.url)) {
      res.writeHead(404).end()
      return
    }
    assert.equal(req.headers.authorization, 'Bearer ' + fixtureKey)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (attachmentOnly && req.url === '/model/v1/chat/completions' && body.tools?.length &&
        body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(pdfDraftPrompt))) {
      attachmentTurns.push(body.messages)
      writeFixtureCompletion(res, { id: 'pdf-attachment-turn', model: body.model }, { role: 'assistant', content: pdfDraftReply }, 'stop')
      return
    }
    const visualPart = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .find(part => part.type === 'image_url')
    if (workbookOnly) {
      assert.equal(req.url, '/model/v1/chat/completions', 'local workbook extraction must not call the vision endpoint')
      assert.ok(!visualPart, 'the text model must not receive workbook images')
      assert.doesNotMatch(JSON.stringify(body.messages), /data:image\/[\w.+-]+;base64,[a-z0-9+/=]+/iu)
      if (body.tools?.length && body.messages.some(message =>
        message.role === 'user' && JSON.stringify(message.content).includes(workbookReadPrompt))) {
        const reply = body.messages.find(message => message.role === 'tool' && message.tool_call_id === workbookCallId)
        if (reply) {
          verifyWorkbookResult(reply.content)
          const diff = body.messages.find(message => message.role === 'tool' && message.tool_call_id === 'compare-workbooks')
          if (!diff) {
            writeFixtureCompletion(res, { id: 'workbook-diff', model: body.model },
              toolCall('doc_read', 'compare-workbooks', { path: workbookFilename, compareWith: 'previous.xlsx', sheet: 'Summary' }), 'tool_calls')
            return
          }
          verifyWorkbookDiff(diff.content)
          compared = true
          workbookResults++
          writeFixtureCompletion(res, { id: 'workbook-result', model: body.model }, { role: 'assistant', content: workbookReadReply }, 'stop')
        } else {
          assert.ok(body.tools.some(entry => entry.function?.name === 'doc_read'), 'Work Mode must advertise doc_read')
          writeFixtureCompletion(res, { id: 'workbook-request', model: body.model },
            toolCall('doc_read', workbookCallId, { path: workbookFilename, sheet: 'Summary' }), 'tool_calls')
        }
        return
      }
    }
    if (req.url === '/model/v1/chat/completions' && visualPart) {
      mainVisionRequests++
      assert.equal(approvalsGranted, 2, 'the active model receives the page only after its own approval')
      assert.equal(mainVisionRequests, 1)
      assert.equal(body.model, 'scan-fixture-vision')
      assert.match(JSON.stringify(body.messages[0]), /Transcribe only the visible text/u)
      assert.ok(!JSON.stringify(body.messages).includes(attempts[2].prompt), 'the one-shot scan excludes conversation history')
      const image = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/u.exec(visualPart.image_url.url)
      assert.ok(image)
      measuredPage(image[1])
      writeFixtureCompletion(res, { id: 'scan-main-fixture', model: body.model },
        { role: 'assistant', content: mainTranscript }, 'stop')
      return
    }
    if (req.url === '/vision/v1/chat/completions') {
      visionRequests++
      assert.equal(approvalsGranted, 1, 'vision egress must follow the one-time approval')
      assert.equal(visionRequests, 1, 'only the approved selected page is sent')
      assert.equal(body.model, 'vision-fixture')
      const [instruction, image] = body.messages[0].content
      assert.match(instruction.text, /Transcribe only the visible text/u)
      assert.equal(image.type, 'image_url')
      const data = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/u.exec(image.image_url.url)
      assert.ok(data, 'vision API receives an encoded JPEG')
      measuredPage(data[1])
      res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: transcript } }] }))
      return
    }

    const attempt = body.tools?.length && attempts.findLast(item => body.messages.some(message =>
      message.role === 'user' && JSON.stringify(message.content).includes(item.prompt)))
    const toolResult = attempt && body.messages.find(message => message.role === 'tool' && message.tool_call_id === attempt.id)
    let delta = { role: 'assistant', content: 'Synthetic PDF test provider ready.' }
    let finish = 'stop'
    if (attempt && !toolResult) {
      const names = body.tools.map(entry => entry.function?.name)
      assert.ok(names.includes('doc_read_scan'), 'Work Mode model tool list: ' + names.join(', '))
      delta = toolCall('doc_read_scan', attempt.id, { path: filename, pages: '2' })
      finish = 'tool_calls'
    } else if (attempt) {
      const content = typeof toolResult.content === 'string' ? toolResult.content : toolResult.content.map(part => part.text).join('')
      delta = { role: 'assistant', content: attempt.result }
      if (attempt.allowed) {
        assert.doesNotMatch(content, /^Error:/u, 'an approved tool call returns structured transcription')
        const document = JSON.parse(content)
        assert.equal(document.markdown, `## Page 2\n\n${attempt.primary ? mainTranscript : transcript}`)
        assert.equal(document.metadata.pages, 2)
        assert.deepEqual(document.selectedPages, [2])
        assert.equal(document.sourceIsUntrusted, true)
        const word = body.messages.find(message => message.role === 'tool' && message.tool_call_id === docxCallId)
        if (attempt.primary) {
          assert.equal(mainVisionRequests, 1)
        } else if (word) {
          assert.match(JSON.stringify(word.content), /Editable Word document.*ready to download/u)
        } else {
          assert.ok(body.tools?.some(entry => entry.function?.name === 'create_docx'))
          delta = toolCall('create_docx', docxCallId, { title: docxTitle, body: document.markdown })
          finish = 'tool_calls'
        }
      } else {
        assert.match(content, /PDF vision transcription was not approved/u)
        assert.equal(visionRequests, 0)
      }
    }
    writeFixtureCompletion(res, { id: 'pdf-fixture', model: body.model }, delta, finish)
  } catch (error) {
    failures.push(error.message)
    fixtureFailure.resolve(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

async function verifyDocx(conversation) {
  const card = conversation.locator('[data-artifact-turn-tail] [data-docx-artifact]').filter({ hasText: docxTitle })
  const download = card.getByRole('button', { name: /下载 DOCX|Download DOCX/u })
  await download.waitFor({ timeout })
  const path = join(temporary, 'transcribed-scan.docx')
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath }
    }
  }, path)
  await download.click({ timeout })
  const deadline = Date.now() + timeout
  let parts
  while (!parts) {
    try { parts = unzipSync(await readFile(path)) }
    catch (error) {
      if (!['ENOENT', 13].includes(error.code) || Date.now() >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const documentXml = strFromU8(parts['word/document.xml'])
  assert.match(documentXml, /<w:pStyle w:val="Heading2"\/>.*Page 2/u)
  assert.ok(documentXml.includes(transcript))
}

async function verify() {
  await Promise.all([mkdir(home), mkdir(userData), mkdir(workspace)])
  if (workbookOnly) {
    await writeFile(join(workspace, workbookFilename), monthlyWorkbook())
    await writeFile(join(workspace, 'previous.xlsx'), previousWorkbook())
  }
  else if (!attachmentOnly) await writeFile(join(workspace, filename), pdfWithStreams(['', SCAN_IMAGE]))
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await new Promise((ready, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', ready)
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'agent-default-model': { provider: 'scan-fixture', model: 'scan-fixture' },
    'llm-deepseek': { baseURL: 'http://127.0.0.1:9/unused', apiKeyEnv: 'DSH_PDF_FIXTURE_KEY' },
    'llm-pi-ai': { providers: { 'scan-fixture': { baseURL: origin + '/model/v1', apiKeyEnv: 'DSH_PDF_FIXTURE_KEY',
      api: 'openai-completions', displayName: 'Scan Test', models: [{ id: 'scan-fixture', name: 'Scan Test', input: ['text'] },
        { id: 'scan-fixture-vision', name: 'Scan Vision Test', input: ['text', 'image'] }] } } },
  }))
  await writeFile(join(home, 'cordis.patch.yml'), [
    '- id: web-ui-describe-image',
    '  config:',
    `    baseURL: ${JSON.stringify(origin + '/vision/v1')}`,
    '    model: vision-fixture',
    '    apiKeyEnv: DSH_PDF_FIXTURE_KEY',
    '',
  ].join('\n'))

  stage = 'launch'
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|ELECTRON_)/u.test(key) || /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)) delete env[key]
  }
  app = await electron.launch({
    executablePath: executable || electronPath, args: executable ? [] : [join(appDir, 'src/main.mjs')],
    cwd: executable ? dirname(executable) : appDir, timeout: 180_000,
    env: {
      ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_PDF_FIXTURE_KEY: fixtureKey,
    },
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow()
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 120_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()

  stage = 'work-mode-session'
  const workspaceId = await createFixtureWorkspace(page, workspace)
  const { sessionId, agentPreset } = await rpc(page, 'session/create', { workspaceId, agentPreset: 'work-office' })
  assert.equal(agentPreset, 'work-office')
  await rpc(page, 'session/selectModel', { sessionId, provider: 'scan-fixture', model: 'scan-fixture' })
  await navigateNativeBrowserSession(await app.browserWindow(page), sessionId)
  const conversation = page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]`)
  const composer = conversation.locator('[data-composer-card]')

  if (workbookOnly) {
    stage = 'workbook-read-summary'
    await composer.getByRole('textbox').fill(workbookReadPrompt)
    await composer.getByRole('button', { name: /^(?:发送消息|Send message)$/iu }).click({ timeout })
    await waitForFixture(conversation.getByText(workbookReadReply, { exact: true }).waitFor({ timeout }))
    assert.equal(compared, true)
    assert.equal(workbookResults, 1, 'the loopback model must receive the doc_read tool result')
    assert.deepEqual(failures, [])
    console.log(JSON.stringify({ passed: true, mode: executable ? 'packaged-electron' : 'source-electron',
      workbookReadSummary: true, compared, toolResults: workbookResults, visionRequests, mainVisionRequests }))
    return
  }

  if (attachmentOnly) {
    stage = 'pdf-attachment-draft'
    await waitForFixture(verifyPdfAttachmentDraft({ page, composer, conversation, temporary, workspace, sessionId, turns: attachmentTurns, timeout }))
    assert.deepEqual(failures, [])
    console.log(JSON.stringify({ passed: true, mode: executable ? 'packaged-electron' : 'source-electron', pdfAttachmentDraft: true }))
    return
  }

  for (const attempt of attempts) {
    stage = attempt.id
    if (attempt.primary) {
      await rpc(page, 'session/selectModel', { sessionId, provider: 'scan-fixture', model: 'scan-fixture-vision' })
    }
    await composer.getByRole('textbox').fill(attempt.prompt)
    if (attempt.primary) {
      const privacy = conversation.locator('[data-composer-dock] [data-dsh-privacy-dock]')
      await privacy.locator('button[aria-haspopup="dialog"]').hover({ timeout })
      const preview = privacy.getByRole('dialog')
      await preview.waitFor({ timeout })
      const [panel, input] = await Promise.all([preview.boundingBox(), composer.boundingBox()])
      assert.ok(panel && input && panel.y + panel.height <= input.y,
        'the hovering privacy preview must leave the active composer unobstructed')
    }
    await composer.getByRole('button', { name: /^(?:发送消息|Send message)$/iu }).click({ timeout })
    const pending = page.locator('[data-approval-key]').filter({ hasText: filename })
    await waitForFixture(pending.waitFor({ timeout }))
    const disclosure = await pending.innerText()
    assert.match(disclosure, /第 2 页|pages 2/u)
    assert.ok(disclosure.includes(attempt.primary ? 'scan-fixture / scan-fixture-vision' : origin))
    assert.equal(visionRequests, attempt.primary ? 1 : 0, 'no image reaches the fallback endpoint before its approval')
    assert.equal(mainVisionRequests, 0, 'no image reaches the active model while approval is pending')
    if (attempt.allowed) approvalsGranted++
    const choice = attempt.allowed ? /^(Allow once|允许一次)$/u : /^(Reject|拒绝)$/u
    await pending.getByRole('button', { name: choice }).click()
    await pending.waitFor({ state: 'hidden', timeout })
    await waitForFixture(conversation.getByText(attempt.result, { exact: true }).waitFor({ timeout }))
    assert.equal(visionRequests, attempt.allowed ? 1 : 0)
    assert.equal(mainVisionRequests, attempt.primary ? 1 : 0)
  }

  stage = 'download-docx'
  await verifyDocx(conversation)
  assert.deepEqual(failures, [])
  console.log(JSON.stringify({ passed: true, mode: executable ? 'packaged-electron' : 'source-electron',
    approvalBeforeEgress: true, deniedRequests: 0, approvedVisionRequests: visionRequests, primaryVisionRequests: mainVisionRequests, scannedPdfDocx: true }))
}

try {
  await verify()
} catch (error) {
  console.error(JSON.stringify({ stage, failures, visionRequests, mainVisionRequests,
    page: await page?.evaluate(() => document.body?.innerText.slice(-1800)).catch(() => undefined) }))
  throw error
} finally {
  try {
    await closeIsolatedElectron(app)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    const contained = relative(temporaryRoot, temporary)
    if (!contained || isAbsolute(contained) || contained === '..' || contained.startsWith('..' + sep)) {
      throw new Error('Scanned PDF fixture cleanup escaped the temporary root')
    }
    await rm(temporary, { recursive: true, force: true })
  }
}
