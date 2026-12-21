import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import electronPath from 'electron'
import { strFromU8, unzipSync } from 'fflate'
import { _electron as electron } from 'playwright'
import { createFixtureWorkspace, createSessionInWorkspace } from './agent-workspace-navigation-fixture.mjs'
import { dismissFirstRunModelChooserWhenShown, useChineseFixtureLocale } from './dock-settings-fixture.mjs'
import { closeIsolatedElectron } from './electron-cleanup-fixture.mjs'
import { nextFieldCalls, wideField } from './fast-result-field-fixture.mjs'
import { seedPrimaryRuntimePermissionForTest } from './primary-runtime-permission-fixture.mjs'
import { waitForSessionLog } from './session-log-fixture.mjs'
import { STAR_PROMPT_VERSION } from '../src/star-prompt.mjs'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const executable = process.env.DSH_DESKTOP_E2E_EXECUTABLE
const temporary = await mkdtemp(join(tmpdir(), 'dsh-chat-artifacts-e2e-'))
const home = join(temporary, 'dsh-home')
const userData = join(temporary, 'user-data')
const fastOpsWorkspace = join(temporary, 'fast-ops-workspace')
const documentsDir = join(temporary, 'documents')
const artifactWorkspace = join(temporary, 'artifact-workspace')
const organizerWorkspace = join(temporary, 'organizer-workspace')
const timeout = 45_000
let app, page
let firstUserCalls = 0
let followUpCalls = 0
let organizerModelCalls = 0
let diagramId
const fixtureErrors = []
const releaseRender = Promise.withResolvers()
const title = 'Interactive filters'
const html = [
  '<main style="padding:24px;background:var(--ui-surface);border-radius:var(--ui-radius)">',
  '<h2>Quarterly filters</h2><p>Original version</p>',
  '<button type="button" id="apply">Apply filter</button> ',
  '<button type="button" id="diagnostic">Check diagnostics</button><p id="status">Ready</p>',
  '<script>',
  'document.getElementById("apply").addEventListener("click", () => {',
  '  document.getElementById("status").textContent = "Applied 2026";',
  '  window.dshUi.sendAction("apply-filter", { year: 2026 });',
  '});',
  'document.getElementById("diagnostic").addEventListener("click", () => { throw new Error("Fixture diagnostic"); });',
  '</script></main>',
].join('\n')
const prompt = 'Explain how the quarterly reporting project turns filter selections into results, including the flow from input to output. Deliver an editable DOCX of the decision notes and an editable XLSX of the reporting totals.'
const finish = 'Interactive filter updated.'
const docxTitle = 'Quarterly reporting notes'
const docxBody = '# 决定\n\nReview A&B <2026> before the next report.'
const xlsxPrompt = 'Deliver an editable Excel workbook of reporting totals with exact inventory labels and dropdown choices.'
const xlsxFinish = 'The Excel workbook is ready.'
const xlsxTitle = 'Quarterly reporting totals'
const xlsxDraft = {
  title: xlsxTitle,
  rows: [[{ text: 'Quarter' }, { text: 'Revenue' }], [{ text: 'Q1' }, { number: 12.5 }, { text: 'SKU_x0041_x0042_' }], [{ text: 'Total' }, { formula: '=SUM(B2:B2)' }]],
  validations: [
    { range: 'A2:A4', choices: ['Q1', 'Q2 & rest'] },
    { range: 'C2:C4', choices: ['SKU_x0041_x0042_', ' A01 ', 'A01'] },
  ],
}
const organizePrompt = 'Organize the three fixture files in this workspace and show the undo control.'
const organizeFinish = 'The fixture files were organized.'
const filesForCardUndo = [
  { name: 'decision-notes.txt', folder: 'Documents', contents: 'Synthetic notes to organize.\n' },
  { name: 'reporting-totals.csv', folder: 'Spreadsheets', contents: 'quarter,revenue\nQ1,12.5\n' },
]
const manuallyReturnedFile = { name: 'team-notes.txt', folder: 'Documents', contents: 'Notes returned outside the app.\r\n' }
const filesToOrganize = [...filesForCardUndo, manuallyReturnedFile]
const newFileBytes = Buffer.from([0xef, 0xbb, 0xbf, 0x4e, 0x65, 0x77, 0x0a])
const followUpPrompt = 'What changes when that filter has no matching rows?'
const followUpFinish = 'The existing diagram now includes the empty-result path.'
const fastOpsPrompt = '~~~函数签名~~~ 先看看项目结构。Run the syntax and terminal output verification in this project.'
const fastOpsFinish = 'Syntax and lossless terminal verification complete.'
const searchMarker = 'nbfastFollowupProbe'
const pageMarker = 'nbfastCandidate'
const searchLine = 'x'.repeat(340) + searchMarker + '(17)'
const searchPath = 'search-followup.txt'
const contextPath = 'paged-context.txt'
const padding = 'x'.repeat(200)
const contextSource = Array(60).fill(['context-probe ' + padding, padding, padding, padding].join('\n')).join('\n')
const fastOpsSource = 'export function installRoute() {\n  // ctx.on("ignored", handle)\n  ctx.on(\n    "ready",\n    handle\n  );\n}\n'
const rawTerminalOutput = 'fast-ops:start\n'
  + 'WARN repeated verification output retained in the raw terminal result\n'.repeat(96)
  + 'fast-ops:end\n'
const staticFence = 'Static fallback sample'
const fullHtmlFence = 'Full document fallback'
const legacyTitle = 'Previously saved static artifact'
const mindmapTitle = 'Project mind map'
const mindmapSource = '# Local plan\n## Research\n- Inspect\n  - Deep check\n## Deliver\n- Offline notes ![external](https://example.invalid/markmap.png)'
const legacyHtml = '<section><p>Saved static chart</p>'
  + Array.from({ length: 18 }, (_, index) => '<p style="min-height:48px">Report stage ' + (index + 1) + '</p>').join('')
  + '<p>End of saved chart</p></section>'

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end()
      return
    }
    assert.equal(req.headers.authorization, 'Bearer artifact-fixture-key')
    const parts = []
    for await (const part of req) parts.push(part)
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    const toolNames = new Set(body.tools?.map(tool => tool.function?.name))
    const messageText = JSON.stringify(body.messages)
    const userTurn = toolNames.has('render_artifact') && messageText.includes(prompt)
    const followUp = toolNames.has('patch_artifact') && body.messages.some(message =>
      message.role === 'user' && JSON.stringify(message.content).includes(followUpPrompt))
    const recentTools = body.messages.filter(message => message.role === 'tool')
    const alreadyPatched = recentTools.some(message => message.tool_call_id === 'call_artifact_patch')
    const rendered = recentTools.find(message => message.tool_call_id === 'call_artifact_render')
    const base = { id: 'chatcmpl-artifacts', object: 'chat.completion.chunk', created: 0, model: 'artifact-fixture' }
    const write = (delta, why = null) => res.write('data: ' + JSON.stringify({
      ...base, choices: [{ index: 0, delta, finish_reason: why }],
    }) + '\n\n')
    const writeCall = (name, id, prefix, index = 0) => write({
      role: 'assistant', tool_calls: [{ index, id, type: 'function', function: { name, arguments: prefix } }],
    })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (toolNames.size > 0 && body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(organizePrompt))) {
      organizerModelCalls++
      const result = id => {
        const content = recentTools.find(message => message.tool_call_id === id)?.content
        if (!content) return undefined
        return JSON.parse(typeof content === 'string' ? content : content.map(item => item.text).join(''))
      }
      const capability = result('call_organize_capability')
      const plan = result('call_organize_plan')
      const applied = result('call_organize_apply')
      if (!capability) {
        assert.ok(toolNames.has('capability_request'))
        assert.ok(!toolNames.has('fs_apply_organize'), 'the move tool must be gated until approval')
        writeCall('capability_request', 'call_organize_capability', JSON.stringify({ capability: 'file-organize', action: 'enable' }))
      } else if (!plan) {
        assert.equal(capability.state, 'connected')
        assert.ok(toolNames.has('fs_plan_organize'))
        writeCall('fs_plan_organize', 'call_organize_plan', JSON.stringify({ folder: '.' }))
      } else if (!applied) {
        assert.ok(toolNames.has('fs_apply_organize'))
        assert.deepEqual(plan.moves, filesToOrganize.map(({ name, folder }) => ({ from: name, to: folder + '/' + name })))
        assert.match(plan.id, /^[0-9a-f-]{36}$/u)
        writeCall('fs_apply_organize', 'call_organize_apply', JSON.stringify({ id: plan.id }))
      } else {
        assert.equal(applied.id, plan.id)
        assert.equal(applied.moved, filesToOrganize.length)
        write({ role: 'assistant', content: organizeFinish })
      }
      write({}, applied ? 'stop' : 'tool_calls')
      res.end('data: [DONE]\n\n')
      return
    }
    const fastOpsTurn = toolNames.size > 0 && body.messages.some(message =>
      message.role === 'user' && JSON.stringify(message.content).includes(fastOpsPrompt))
    if (fastOpsTurn) {
      const responseFor = id => recentTools.find(message => message.tool_call_id === id)?.content
      const textOf = content => typeof content === 'string' ? content : content.map(item => item.text).join('')
      if (!responseFor('call_fast_catalog')) {
        assert.ok(toolNames.has('fast_repo_map'), 'direct project structure request exposes the map before the first model call')
        assert.ok(!toolNames.has('fast_outline') && !toolNames.has('fast_ast_rewrite') && !toolNames.has('fast_analyze_table'))
        assert.match(JSON.stringify(body.messages), /Batch known paths and ranges in one fast_read_files/u)
        writeCall('fast_discover', 'call_fast_catalog', JSON.stringify({ action: 'list', query: '表格' }))
        writeCall('fast_search', 'call_search_files', JSON.stringify({ mode: 'grep', view: 'files', pattern: searchMarker }), 1)
        writeCall('fast_search', 'call_resident_find', JSON.stringify({ mode:'grep', view:'find', pattern:pageMarker }), 2)
        writeCall('fast_discover', 'call_ast_catalog', JSON.stringify({ action: 'list', query: 'AST' }), 3)
        write({}, 'tool_calls')
      } else if (!responseFor('call_fast_discover')) {
        const listing = JSON.parse(textOf(responseFor('call_fast_catalog')))
        assert.deepEqual(listing.catalog.map(tool => tool.name), ['fast_read_table'])
        assert.deepEqual(listing.activated, [])
        const astListing = JSON.parse(textOf(responseFor('call_ast_catalog')))
        assert.deepEqual(astListing.catalog.map(tool => tool.name), ['fast_ast_search', 'fast_ast_rewrite'])
        assert.deepEqual(astListing.activated, [])
        assert.equal(toolNames.has('fast_ast_search'), false)
        assert.equal(toolNames.has('fast_read_table'), false)
        assert.ok(toolNames.has('fast_discover'))
        assert.equal(toolNames.has('fast_outline'), false, 'specialized syntax tools remain lazy')
        assert.equal(toolNames.has('fast_find'), false)
        assert.equal(toolNames.has('fast_follow'), true)
        const residentPage = textOf(responseFor('call_resident_find'))
        assert.equal(residentPage, JSON.stringify(JSON.parse(residentPage)))
        assert.equal(JSON.parse(residentPage).filesMatched, 2)
        const overview = JSON.parse(textOf(responseFor('call_search_files')))
        assert.equal(overview.view, 'files')
        assert.equal(overview.filesMatched, 1)
        assert.equal(overview.totalMatches, 1)
        const [file] = overview.items
        assert.equal(file.path, searchPath)
        assert.equal(file.firstLine, 2)
        assert.equal(file.matchingLines, 1)
        assert.equal('text' in file, false)
        assert.match(file.revision, /^[a-f0-9]{64}$/u)
        writeCall('fast_discover', 'call_fast_discover', JSON.stringify({ query: 'all' }))
        writeCall('fast_search', 'call_search_hit', JSON.stringify({ mode: 'grep', view: 'matches',
          path: file.path, expectedRevision: file.revision, pattern: searchMarker }), 1)
        writeCall('fast_read_files', 'call_search_read', JSON.stringify({ files: [{
          path: file.path, expectedRevision: file.revision, offset: file.firstLine, limit: 1,
        }] }), 2)
        write({}, 'tool_calls')
      } else if (!responseFor('call_fast_outline')) {
        const hit = JSON.parse(textOf(responseFor('call_search_hit'))).items[0]
        const original = JSON.parse(textOf(responseFor('call_search_read'))).items[0]
        assert.equal(original.content, searchLine)
        assert.equal(hit.line, 2)
        assert.equal(hit.column, 341)
        assert.equal(hit.endColumn, hit.column + searchMarker.length)
        assert.equal(hit.text.slice(hit.column - hit.textStartColumn, hit.endColumn - hit.textStartColumn), searchMarker)
        assert.ok(toolNames.has('fast_outline') && toolNames.has('fast_ast_search'))
        writeCall('fast_outline', 'call_fast_outline', JSON.stringify({ path: 'sample.ts' }))
        writeCall('fast_ast_search', 'call_fast_search', JSON.stringify({
          path: 'sample.ts', pattern: 'ctx.on($EVENT, $HANDLER)', contextLines: 1,
        }), 1)
        writeCall('fast_find', 'call_find_page', JSON.stringify({pattern: pageMarker}), 2)
        writeCall('fast_find', 'call_find_one', JSON.stringify({pattern: searchMarker}), 3)
        writeCall('fast_search', 'call_search_context', JSON.stringify({
          mode: 'grep', path: contextPath, pattern: 'context-probe', contextLines: 1,
        }), 4)
        write({}, 'tool_calls')
      } else if (!responseFor('call_fast_shell')) {
        const outline = JSON.parse(textOf(responseFor('call_fast_outline')))
        assert.equal(outline.ok, true, JSON.stringify(outline))
        assert.equal(outline.files[0].parser, 'ast')
        assert.equal(outline.files[0].symbols[0].signature, 'export function installRoute()')
        const matches = JSON.parse(textOf(responseFor('call_fast_search')))
        assert.equal(matches.ok, true, JSON.stringify(matches))
        assert.equal(matches.totalMatches, 1)
        assert.equal(matches.items[0].line, 3)
        assert.match(matches.items[0].revision, /^[a-f0-9]{64}$/u)
        assert.equal(matches.context[0].startLine, 2)
        const page = JSON.parse(textOf(responseFor('call_find_page')))
        const direct = JSON.parse(textOf(responseFor('call_find_one')))
        assert.equal(direct.hit.path, searchPath)
        assert.equal(direct.hit.column, 341)
        assert.equal(direct.refId, undefined)
        assert.equal(page.filesMatched, 2)
        const index = page.files.findIndex(([path]) => path === searchPath)
        assert.deepEqual(page.files[index], [searchPath, 1, 1])
        const shell = toolNames.has('pwsh') ? 'pwsh' : 'bash'
        assert.ok(toolNames.has(shell))
        writeCall(shell, 'call_fast_shell', JSON.stringify({
          description: 'Read deterministic terminal-output fixture',
          command: 'node terminal-output.cjs',
        }))
        writeCall('fast_follow', 'call_follow_lines', JSON.stringify({refId:page.refId, index, after:1}), 1)
        writeCall('fast_follow', 'call_follow_match', JSON.stringify({
          refId:page.refId, index, view:'matches', pattern:searchMarker,
        }), 2)
        const context = JSON.parse(textOf(responseFor('call_search_context')))
        assert.ok(context.contextRef?.refId, 'large context is available for a filtered read')
        writeCall('fast_result', 'call_filter_context', JSON.stringify({
          action: 'page', refId: context.contextRef.refId, equals: { matchLines: [5] },
          fields: ['path', 'startLine', 'endLine', 'lines'],
        }), 3)
        write({}, 'tool_calls')
      } else if (!responseFor('call_fast_result')) {
        const filtered = JSON.parse(textOf(responseFor('call_filter_context')))
        assert.equal(filtered.totalFiltered, 1)
        assert.deepEqual(filtered.items, [{
          path:contextPath, startLine:4, endLine:6, lines:[padding, 'context-probe ' + padding, padding],
        }])
        const lines = JSON.parse(textOf(responseFor('call_follow_lines')))
        assert.equal(lines.content, pageMarker + '\r\n' + searchLine)
        const narrowed = JSON.parse(textOf(responseFor('call_follow_match')))
        assert.equal(narrowed.revision, lines.revision)
        assert.equal(narrowed.items[0].line, 2)
        assert.equal(narrowed.items[0].column, 341)
        const compact = textOf(responseFor('call_fast_shell'))
        assert.match(compact, /\[repeated 96 times\]/u)
        assert.ok(compact.length < rawTerminalOutput.length * 0.45)
        const refId = compact.match(/ref:\/\/[^\s\]]+/u)?.[0]
        assert.ok(refId, 'compressed terminal output advertises a retrievable reference')
        assert.ok(toolNames.has('fast_result'))
        writeCall('fast_result', 'call_fast_result', JSON.stringify({ action: 'page', refId }))
        write({}, 'tool_calls')
      } else {
        const full = JSON.parse(textOf(responseFor('call_fast_result')))
        assert.ok(full.complete)
        assert.equal(full.items.map(item => item.text).join(''), rawTerminalOutput)
        const calls = nextFieldCalls(id => {
          const content = responseFor(id)
          if (content === undefined) return undefined
          try { return JSON.parse(textOf(content)) }
          catch { throw new Error('Missing structured tool response for ' + id) }
        })
        if (calls.length) {
          calls.forEach(({ name, id, args }, index) => writeCall(name, id, JSON.stringify(args), index))
          write({}, 'tool_calls')
        } else {
          write({ role: 'assistant', content: fastOpsFinish })
          write({}, 'stop')
        }
      }
    } else if (toolNames.size && body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(xlsxPrompt))) {
      const result = recentTools.find(message => message.tool_call_id === 'call_artifact_xlsx')
      if (result) {
        assert.match(JSON.stringify(result.content), /Editable Excel workbook.*ready to download/u)
        write({ role: 'assistant', content: xlsxFinish })
        write({}, 'stop')
      } else {
        assert.equal(firstUserCalls++, 0, 'the workbook is created only once')
        assert.ok(toolNames.has('create_xlsx'))
        writeCall('create_xlsx', 'call_artifact_xlsx', JSON.stringify(xlsxDraft))
        write({}, 'tool_calls')
      }
    } else if (followUp) {
      if (recentTools.some(message => message.tool_call_id === 'call_artifact_followup')) {
        write({ role: 'assistant', content: followUpFinish })
        write({}, 'stop')
      } else {
        assert.equal(followUpCalls++, 0)
        assert.match(messageText, /the latest request together with the earlier turns/u)
        assert.ok(messageText.includes('Recent diagrams in this conversation'))
        assert.ok(messageText.includes(diagramId + ' (dashboard, v2)'))
        writeCall('patch_artifact', 'call_artifact_followup', JSON.stringify({
          artifactId: diagramId, edits: [{ oldString: 'Updated version', newString: 'No matching rows' }],
          summary: 'Show the empty-result path',
        }))
        write({}, 'tool_calls')
      }
    } else if (!userTurn) {
      write({ role: 'assistant', content: 'Artifact acceptance' })
      write({}, 'stop')
    } else if (!rendered) {
      assert.equal(firstUserCalls++, 0, 'the fixture user prompt is sent only once')
      assert.ok(toolNames.has('patch_artifact'))
      assert.ok(toolNames.has('fast_read_files') && toolNames.has('fast_search'), 'nbfast supplies its core tools on a fresh profile')
      const search = body.tools.find(tool => tool.function?.name === 'fast_search').function
      assert.equal(search.parameters.properties.contextLines.maximum, 5, 'nbfast advertises the evidence window to the model')
      const instructions = body.messages.filter(message => message.role === 'system' || message.role === 'developer')
        .map(message => JSON.stringify(message.content)).join('\n')
      assert.match(instructions, /Proactively call render_artifact.*even if the user did not explicitly ask for a diagram/u)
      assert.match(instructions, /explaining a project.*teaching a concept/u)
      assert.ok(toolNames.has('create_docx'))
      assert.ok(toolNames.has('create_xlsx'))
      assert.match(instructions, /Word document or DOCX.*create_docx/u)
      const args = JSON.stringify({ title, kind: 'dashboard', mode: 'interactive', html })
      const initial = args.indexOf('<h2>')
      const split = args.indexOf('<button')
      writeCall('render_artifact', 'call_artifact_render', args.slice(0, initial))
      write({ tool_calls: [{ index: 0, function: { arguments: args.slice(initial, split) } }] })
      await releaseRender.promise
      write({ tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] })
      writeCall('render_artifact', 'call_artifact_legacy', JSON.stringify({
        title: legacyTitle, kind: 'report', html: legacyHtml,
      }), 1)
      writeCall('create_docx', 'call_artifact_docx', JSON.stringify({ title: docxTitle, body: docxBody }), 2)
      writeCall('render_artifact', 'call_artifact_mindmap', JSON.stringify({
        title: mindmapTitle, kind: 'mindmap', html: '<pre class="markmap">' + mindmapSource + '</pre>',
      }), 3)
      writeCall('create_xlsx', 'call_artifact_xlsx', JSON.stringify(xlsxDraft), 4)
      write({}, 'tool_calls')
    } else if (!alreadyPatched) {
      const docxResult = recentTools.find(message => message.tool_call_id === 'call_artifact_docx')
      assert.match(JSON.stringify(docxResult?.content), /Editable Word document.*ready to download/u)
      const xlsxResult = recentTools.find(message => message.tool_call_id === 'call_artifact_xlsx')
      assert.match(JSON.stringify(xlsxResult?.content), /Editable Excel workbook.*ready to download/u)
      const artifactId = JSON.stringify(rendered.content).match(/artifact_[a-f0-9]{32}/u)?.[0]
      assert.ok(artifactId, 'native tool reply exposes the artifact ID')
      diagramId = artifactId
      writeCall('patch_artifact', 'call_artifact_patch', JSON.stringify({
        artifactId, edits: [{ oldString: 'Original version', newString: 'Updated version' }], summary: 'Update the version label',
      }))
      write({}, 'tool_calls')
    } else {
      const fence = String.fromCharCode(96).repeat(3)
      write({ role: 'assistant', content: [
        finish,
        fence + 'html-live\n<p>' + staticFence + '</p>\n' + fence,
        fence + 'html\n<html><body><p>' + fullHtmlFence + '</p></body></html>\n' + fence,
        fence + 'html\n<p>Ordinary snippet</p>\n' + fence,
        fence + 'markmap\n# Fenced outline\n- Offline branch\n' + fence,
        fence + 'echarts\n' + JSON.stringify({
          title: 'Local quarterly totals', type: 'bar', labels: ['Q1', 'Q2'],
          series: [{ name: 'Synthetic net', values: [5, 12] }, { name: 'Synthetic gross', values: [8, 20] }],
        }) + '\n' + fence,
        fence + 'excalidraw\n' + JSON.stringify({
          title: 'Local architecture',
          nodes: [{ id: 'worker', label: '本地计算', shape: 'rectangle' }, { id: 'client', label: '对话卡片', shape: 'ellipse' }],
          edges: [{ from: 'worker', to: 'client', label: '结果' }],
        }) + '\n' + fence,
      ].join('\n\n') })
      write({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  } catch (error) {
    fixtureErrors.push(String(error))
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

async function launch() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:DSH_|ELECTRON_)/u.test(key) || /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)) delete env[key]
  }
  app = await electron.launch({
    executablePath: executable || electronPath, args: executable ? [] : [join(appDir, 'src/main.mjs')],
    cwd: executable ? dirname(executable) : appDir, timeout: 600_000,
    env: {
      ...env, DSH_HOME: home, DSH_DESKTOP_USER_DATA: userData, DSH_AGENTS_HOME: join(temporary, 'agents-home'),
      DSH_DESKTOP_DISABLE_UPDATES: '1', DSH_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: '1', DSH_TELEMETRY_DISABLED: '1',
      DSH_ARTIFACT_FIXTURE_KEY: 'artifact-fixture-key',
    },
  })
  await useChineseFixtureLocale(app)
  page = await app.firstWindow({ timeout: 600_000 })
  page.on('pageerror', error => console.error('Renderer:', error.message))
  page.on('console', message => {
    if (message.type() === 'warning' && message.text().includes('@ningbainb/dsh-chat-artifacts')) console.error('Renderer:', message.text())
  })
  await page.waitForURL(/^dsh-runtime:\/\/app\//u, { timeout: 600_000 })
  await dismissFirstRunModelChooserWhenShown(page)
  await page.locator('[data-conversation-content][data-conversation-session] [data-composer-card] button[data-dsh-relay-model-entry]').waitFor({ timeout })
  const nudge = page.locator('#dsh-extension-dock-nudge button')
  if (await nudge.isVisible()) await nudge.click()
}

async function selectArtifactFixtureModel(composer) {
  await composer.locator('button[data-dsh-relay-model-entry]').click({ timeout })
  await page.getByRole('menuitem', { name: /^(模型|Models)(?:\s|$)/u }).click({ timeout })
  await page.locator('[role="menuitemradio"][data-dsh-relay-provider="artifact-test"]').first().click({ timeout })
  await composer.getByRole('button', { name: /Artifact Fixture/u }).waitFor({ timeout })
}

async function verifyFastOps() {
  const workspaceId = await createFixtureWorkspace(page, fastOpsWorkspace)
  const id = await createSessionInWorkspace(page, workspaceId)
  const active = page.locator('[data-conversation-content][data-conversation-session="' + id + '"]')
  const composer = active.locator('[data-composer-card]')
  await selectArtifactFixtureModel(composer)
  await composer.getByRole('textbox').fill(fastOpsPrompt)
  await composer.locator('button[aria-busy]').click({ timeout })
  await active.getByText(fastOpsFinish, { exact: true }).waitFor({ timeout })
  const stats = await page.evaluate(async () => {
    const response = await fetch('/api/nbfast/state', { headers: { 'x-nbfast': '1' } })
    if (!response.ok) throw new Error('nbfast state endpoint returned ' + response.status)
    const current = await response.json()
    const legacy = await fetch('/api/dsh-fast-ops/state', { headers: { 'x-dsh-fast-ops': '1' } })
    if (!legacy.ok || (await legacy.json()).counters.astCalls !== current.counters.astCalls) {
      throw new Error('Legacy nbfast route must resolve to the same controller')
    }
    return current
  })
  assert.equal(stats.astAvailable, true)
  assert.ok(stats.counters.toolCalls > stats.counters.astCalls, 'nbfast counts actual tool calls beyond the syntax tools')
  assert.ok(stats.counters.astCalls >= 2)
  assert.ok(stats.counters.denoiseTokensSaved > 0)
}

function scanZstdFrames(buffer) {
  const frames = []
  for (let offset = 0; offset < buffer.length;) {
    const start = offset
    assert.ok(buffer.length - offset >= 5, 'truncated Zstd frame header in fixture')
    assert.equal(buffer.readUInt32LE(offset), 0xfd2fb528, 'invalid Zstd frame magic at byte ' + offset)
    offset += 4
    const descriptor = buffer.readUInt8(offset++)
    assert.equal(descriptor & 0x18, 0, 'reserved Zstd frame-header bit at byte ' + (offset - 1))
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : (1 << contentSizeFlag)
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    assert.ok(offset <= buffer.length, 'truncated Zstd frame descriptor in fixture')
    for (;;) {
      assert.ok(buffer.length - offset >= 3, 'truncated Zstd block header in fixture')
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      assert.notEqual(blockType, 3, 'reserved Zstd block type at byte ' + (offset - 3))
      offset += blockType === 1 ? 1 : blockSize
      assert.ok(offset <= buffer.length, 'truncated Zstd block payload in fixture')
      if (lastBlock) break
    }
    if (checksum) {
      offset += 4
      assert.ok(offset <= buffer.length, 'truncated Zstd frame checksum in fixture')
    }
    frames.push({ start, end: offset })
  }
  return frames
}

async function seedLegacyPresentationMeta(sessionId) {
  const path = await waitForSessionLog(join(home, 'sessions'), sessionId)
  const source = await readFile(path)
  let converted = 0
  const convertRows = text => text.split('\n').map(line => {
      if (!line.includes('call_artifact_legacy')) return line
      const row = JSON.parse(line)
      if (row.type !== 'tool/result' || row.data.message.source.callId !== 'call_artifact_legacy') return line
      assert.equal(row.data.meta.title, legacyTitle)
      delete row.data.meta.mode
      delete row.data.meta.version
      converted++
      return JSON.stringify(row)
    }).join('\n')
  const frames = []
  if (path.endsWith('.zstd')) {
    for (const { start, end } of scanZstdFrames(source)) {
      const slice = source.subarray(start, end)
      const text = zstdDecompressSync(slice).toString('utf8')
      const legacy = convertRows(text)
      frames.push(legacy === text
        ? slice
        : zstdCompressSync(Buffer.from(legacy), { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }))
    }
    assert.ok(frames.length >= 2, 'session log must retain separate header and event Zstd frames')
    const headerFrame = zstdDecompressSync(frames[0])
    assert.ok(headerFrame.length > 0 && headerFrame.indexOf(10) === headerFrame.length - 1,
      'first Zstd frame must remain a single newline-terminated header line')
  } else {
    frames.push(Buffer.from(convertRows(source.toString('utf8'))))
  }
  assert.equal(converted, 1, 'one isolated fixture result uses the original metadata format')
  await writeFile(path, Buffer.concat(frames))
}

async function verifyExpandedStaticArtifact(artifact, timeout) {
  await artifact.scrollIntoViewIfNeeded({ timeout })
  const frame = artifact.locator('iframe[data-artifact-frame-mode="static"]')
  assert.equal(await frame.getAttribute('data-artifact-frame-sizing'), 'content')
  assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts')
  const root = frame.contentFrame().locator('html')
  await root.evaluate(element => new Promise((resolve, reject) => {
    const deadline = Date.now() + 6000
    const check = () => {
      const scroller = element.ownerDocument.scrollingElement
      if (scroller.clientHeight > 720 && scroller.scrollHeight <= scroller.clientHeight + 2
        && scroller.scrollWidth <= scroller.clientWidth + 2) resolve()
      else if (Date.now() >= deadline) reject(new Error('the inline diagram has nested scrolling'))
      else requestAnimationFrame(check)
    }
    check()
  }))
  await frame.contentFrame().getByText('End of saved chart', { exact: true }).scrollIntoViewIfNeeded({ timeout })
  assert.equal(await root.evaluate(element => typeof element.ownerDocument.defaultView.dshUi), 'undefined')
  assert.equal(await artifact.evaluate(element => getComputedStyle(element).boxShadow), 'none')
}

async function readOfficeDownload(card, buttonName, suggestedName, savedAs) {
  const download = card.getByRole('button', { name: buttonName })
  await download.waitFor({ timeout })
  assert.equal(await card.count(), 1)
  const filePath = join(temporary, savedAs)
  await app.evaluate(({ dialog }, path) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async (_window, options) => {
      dialog.showSaveDialog = original
      globalThis.__artifactOfficeDownloadPath = options.defaultPath
      return { canceled: false, filePath: path }
    }
  }, filePath)
  await download.click({ timeout })
  const deadline = Date.now() + timeout
  let parts
  while (!parts) {
    try { parts = unzipSync(await readFile(filePath)) }
    catch (error) {
      if (!['ENOENT', 'EBUSY', 13].includes(error.code) || Date.now() >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const defaultPath = await app.evaluate(() => globalThis.__artifactOfficeDownloadPath)
  assert.equal(defaultPath.split(/[\\/]/u).at(-1), suggestedName)
  return parts
}

async function verifyWordDocumentDownload(conversation, savedAs) {
  const card = conversation.locator('[data-artifact-turn-tail] [data-docx-artifact]').filter({ hasText: docxTitle })
  const parts = await readOfficeDownload(card, /下载 DOCX|Download DOCX/u, docxTitle + '.docx', savedAs)
  const document = strFromU8(parts['word/document.xml'])
  assert.match(document, /<w:pStyle w:val="Title"\/>.*Quarterly reporting notes/u)
  assert.match(document, /<w:pStyle w:val="Heading1"\/>.*决定/u)
  assert.match(document, /<w:pStyle w:val="Normal"\/>.*Review A&amp;B &lt;2026&gt;/u)
  assert.ok(parts['word/styles.xml'])
}

async function verifyExcelWorkbookDownload(conversation, savedAs) {
  const card = conversation.locator('[data-artifact-turn-tail] [data-office-artifact="xlsx"]').filter({ hasText: xlsxTitle })
  const parts = await readOfficeDownload(card, /下载 XLSX|Download XLSX/u, xlsxTitle + '.xlsx', savedAs)
  assert.match(strFromU8(parts['xl/workbook.xml']), /fullCalcOnLoad="1"/u)
  const sheet = strFromU8(parts['xl/worksheets/sheet1.xml'])
  assert.ok(sheet.includes('<c r="B2"><v>12.5</v></c>'), 'the amount is an editable numeric cell')
  assert.ok(sheet.includes('<c r="B3"><f>SUM(B2:B2)</f></c>'), 'the total is an editable native formula')
  assert.ok(sheet.includes('sqref="A2:A4"><formula1>"Q1,Q2 &amp; rest"</formula1>'), 'a native dropdown holds the expected choices')
  assert.ok(sheet.includes('xml:space="preserve">SKU_x005F_x0041_x005F_x0042_</t>'), 'the identifier survives Excel string decoding')
  assert.ok(sheet.includes('sqref="C2:C4"><formula1>Dropdown_1</formula1>'))
  const choices = strFromU8(parts['xl/worksheets/sheet2.xml'])
  assert.ok(choices.includes('xml:space="preserve"> A01 </t>') && choices.includes('xml:space="preserve">A01</t>'), 'dropdown values retain their distinct padding')
}

async function verifyFileOrganization() {
  const workspaceId = await createFixtureWorkspace(page, organizerWorkspace)
  const sessionId = await createSessionInWorkspace(page, workspaceId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const composer = conversation.locator('[data-composer-card]')
  await selectArtifactFixtureModel(composer)
  await composer.getByRole('textbox').fill(organizePrompt)
  await composer.getByRole('button', { name: /^(?:发送消息|Send message)$/iu }).click({ timeout })

  const approvals = conversation.locator('[data-approval-key]')
  const enable = approvals.filter({ hasText: /启用可撤回的文件整理|Enable organize files with undo/u })
  await enable.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click({ timeout })
  const apply = approvals.filter({ hasText: /整理并移动 3 个工作区文件|Move 3 workspace files/u })
  await apply.waitFor({ timeout })
  for (const { name, folder, contents } of filesToOrganize) {
    assert.deepEqual(await readFile(join(organizerWorkspace, name)), Buffer.from(contents))
    await assert.rejects(readFile(join(organizerWorkspace, folder, name)), { code: 'ENOENT' })
    assert.ok((await apply.innerText()).includes(name), 'the approval lists the exact fixture file')
  }
  await apply.getByRole('button', { name: /^(允许一次|Allow once)$/u }).click({ timeout })
  await conversation.getByText(organizeFinish, { exact: true }).waitFor({ timeout })
  const card = conversation.locator('[data-artifact-turn-tail] [data-file-organization-undo]')
  const undo = card.getByRole('button', { name: /一键撤回|Undo organization/u })
  await undo.waitFor({ timeout })
  assert.equal(await card.count(), 1)
  const manualOriginal = join(organizerWorkspace, manuallyReturnedFile.name)
  const manualCategoryPath = join(organizerWorkspace, manuallyReturnedFile.folder, manuallyReturnedFile.name)
  async function assertPendingFiles(pending) {
    for (const { name, folder, contents } of pending) {
      await assert.rejects(readFile(join(organizerWorkspace, name)), { code: 'ENOENT' })
      assert.deepEqual(await readFile(join(organizerWorkspace, folder, name)), Buffer.from(contents))
    }
  }
  async function assertManuallyReturnedFiles() {
    assert.deepEqual(await readFile(manualOriginal), Buffer.from(manuallyReturnedFile.contents))
    assert.deepEqual(await readFile(manualCategoryPath), newFileBytes)
  }
  await assertPendingFiles(filesToOrganize)
  const callsBeforeUndo = organizerModelCalls

  await app.evaluate(({ dialog }) => {
    const original = dialog.showMessageBox
    const fixture = { original, prompts: [], finish: undefined }
    globalThis.__artifactUndoFixture = fixture
    dialog.showMessageBox = (...args) => {
      const options = args.at(-1)
      if (!/撤回文件整理|Undo file organization/u.test(options?.title ?? '')) return original.apply(dialog, args)
      fixture.prompts.push({ detail: options.detail, defaultId: options.defaultId, cancelId: options.cancelId })
      return new Promise(resolve => { fixture.finish = resolve })
    }
  })

  async function decideNativeUndo(response, expectedCount, pending) {
    const window = await app.browserWindow(page)
    const focused = await window.evaluate(async browserWindow => {
      browserWindow.focus()
      const deadline = Date.now() + 5_000
      while (!browserWindow.isFocused() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
      return browserWindow.isFocused()
    })
    assert.equal(focused, true, 'the isolated Desktop window owns the undo gesture')
    await undo.click({ timeout })
    const prompts = await app.evaluate(async () => {
      const fixture = globalThis.__artifactUndoFixture
      const deadline = Date.now() + 10_000
      while (!fixture.finish && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
      return fixture.prompts
    })
    assert.equal(prompts.length, expectedCount, 'each undo requires its own native dialog')
    const prompt = prompts.at(-1)
    assert.equal(prompt.defaultId, 0)
    assert.equal(prompt.cancelId, 0)
    assert.deepEqual(prompt.detail.split('\n'), pending.map(({ name, folder }) => `${folder}/${name} → ${name}`))
    if (response === 1) {
      const journalId = await card.getAttribute('data-file-organization-undo')
      await page.evaluate(({ sessionId, journalId }) => {
        window.__artifactRepeatedUndo = window.dshDesktop.undoFileOrganization(sessionId, journalId)
      }, { sessionId, journalId })
    }
    await assertPendingFiles(pending)
    await app.evaluate((_, response) => {
      const fixture = globalThis.__artifactUndoFixture
      const finish = fixture.finish
      fixture.finish = undefined
      finish({ response, checkboxChecked: false })
    }, response)
    if (response === 1) {
      assert.deepEqual(await page.evaluate(() => window.__artifactRepeatedUndo), { status: 'restored', restored: pending.length })
      assert.equal(await app.evaluate(() => globalThis.__artifactUndoFixture.prompts.length), expectedCount)
    }
  }

  try {
    await decideNativeUndo(0, 1, filesToOrganize)
    await card.getByRole('status').filter({ hasText: /已取消撤回|Undo cancelled/u }).waitFor({ timeout })
    await assertPendingFiles(filesToOrganize)
    await rename(manualCategoryPath, manualOriginal)
    await writeFile(manualCategoryPath, newFileBytes, { flag: 'wx' })
    await assertManuallyReturnedFiles()
    await decideNativeUndo(1, 2, filesForCardUndo)
    await card.getByRole('status').filter({ hasText: /已恢复到原位置|Restored to original locations/u }).waitFor({ timeout })
    assert.equal(await undo.count(), 0)
    assert.equal(organizerModelCalls, callsBeforeUndo, 'undo runs locally without another model turn')
    for (const { name, folder, contents } of filesForCardUndo) {
      assert.deepEqual(await readFile(join(organizerWorkspace, name)), Buffer.from(contents))
      await assert.rejects(readFile(join(organizerWorkspace, folder, name)), { code: 'ENOENT' })
    }
    await assertManuallyReturnedFiles()
  } finally {
    await app.evaluate(({ dialog }) => {
      const fixture = globalThis.__artifactUndoFixture
      fixture.finish?.({ response: 0, checkboxChecked: false })
      dialog.showMessageBox = fixture.original
      delete globalThis.__artifactUndoFixture
    })
  }
  console.log('PASS three-file approval, cancelled undo, and card restore of two files with both manual changes preserved')
}

async function prepareFixture() {
  await Promise.all([mkdir(home), mkdir(userData), mkdir(fastOpsWorkspace), mkdir(documentsDir, { recursive: true }),
    mkdir(artifactWorkspace), mkdir(organizerWorkspace)])
  await Promise.all(filesToOrganize.map(({ name, contents }) => writeFile(join(organizerWorkspace, name), contents)))
  await writeFile(join(fastOpsWorkspace, 'sample.ts'), fastOpsSource)
  await writeFile(join(fastOpsWorkspace, searchPath), pageMarker + '\r\n' + searchLine + '\r\n')
  await writeFile(join(fastOpsWorkspace, 'second-candidate.txt'), pageMarker)
  await writeFile(join(fastOpsWorkspace, wideField.path), wideField.text)
  await writeFile(join(fastOpsWorkspace, contextPath), contextSource)
  await writeFile(join(fastOpsWorkspace, 'terminal-output.cjs'), 'process.stdout.write(' + JSON.stringify(rawTerminalOutput) + ')\n')
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  await writeFile(join(userData, 'star-prompt-state.json'), JSON.stringify({ schemaVersion: 1, shownVersions: [STAR_PROMPT_VERSION] }))
  await seedPrimaryRuntimePermissionForTest({ userData })
  await writeFile(join(home, 'cordis.patch.yml'),
    `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(documentsDir)}\n    documentsLookupTimeoutMs: 10000\n`)
  await writeFile(join(home, 'settings.yaml'), JSON.stringify({
    'llm-pi-ai': { providers: {
      'artifact-test': { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
        apiKeyEnv: 'DSH_ARTIFACT_FIXTURE_KEY', api: 'openai-completions',
        models: [{ id: 'artifact-fixture', name: 'Artifact Fixture' }] },
    } },
  }))

  await launch()
}

async function reopenedConversation(sessionId) {
  const restored = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  const targetRow = page.locator('[data-row-key="session:' + sessionId + '"]')
  const reopenDeadline = Date.now() + timeout
  while (!await restored.isVisible().catch(() => false)) {
    if (Date.now() >= reopenDeadline) {
      const activeSession = await page.locator('[data-conversation-content][data-conversation-session]')
        .first().getAttribute('data-conversation-session').catch(() => null)
      const rowKeys = await page.locator('[data-row-key]').evaluateAll(elements =>
        elements.map(el => `${el.getAttribute('data-row-key')}:${el.getAttribute('aria-expanded') ?? ''}`)).catch(() => [])
      throw new Error(`Timed out reopening session ${sessionId} after restart (active=${activeSession}, rows=${JSON.stringify(rowKeys)})`)
    }
    if (await targetRow.isVisible().catch(() => false)) {
      await targetRow.click({ timeout: Math.max(5_000, reopenDeadline - Date.now()) })
      await restored.waitFor({ state: 'visible', timeout: Math.max(5_000, reopenDeadline - Date.now()) })
      break
    }
    const collapsedGroups = page.locator('[role="treeitem"][data-row-key^="workspace:"][aria-expanded="false"]')
    const collapsedCount = await collapsedGroups.count().catch(() => 0)
    if (collapsedCount > 0) {
      await collapsedGroups.first().click({ force: true }).catch(() => {})
    } else {
      const sidebarToggle = page.locator('button[aria-label*="展开侧边栏"], button[aria-label*="Expand sidebar" i], button[aria-label*="打开侧边栏"], button[aria-label*="Open sidebar" i]').first()
      if (await sidebarToggle.isVisible().catch(() => false)) {
        await sidebarToggle.click({ force: true }).catch(() => {})
      }
    }
    await page.waitForTimeout(250)
  }
  return restored
}

async function sendArtifactPrompt(text) {
  const artifactWorkspaceId = await createFixtureWorkspace(page, artifactWorkspace)
  const sessionId = await createSessionInWorkspace(page, artifactWorkspaceId)
  const conversation = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]')
  await conversation.waitFor({ state: 'visible', timeout })
  const composer = conversation.locator('[data-composer-card]')
  const editor = composer.getByRole('textbox')
  await selectArtifactFixtureModel(composer)
  assert.equal(await page.evaluate(() => window.__dshArtifactSandboxGuarded), true, 'native guard is installed before rendering artifacts')
  await editor.fill(text)
  await composer.locator('button[aria-busy]').click({ timeout })
  return { sessionId, conversation, editor }
}

async function verifyExcelOnly() {
  const { sessionId, conversation } = await sendArtifactPrompt(xlsxPrompt)
  await conversation.getByText(xlsxFinish, { exact: true }).waitFor({ timeout })
  await verifyExcelWorkbookDownload(conversation, 'reporting-totals.xlsx')
  await closeIsolatedElectron(app)
  app = undefined
  await launch()
  const restored = await reopenedConversation(sessionId)
  await verifyExcelWorkbookDownload(restored, 'reporting-totals-replayed.xlsx')
  assert.equal(firstUserCalls, 1)
  assert.deepEqual(fixtureErrors, [])
  console.log('PASS live and replayed editable XLSX downloads with native formulas, literal identifiers and exact dropdown choices')
  console.log('Artifact E2E evidence: ' + temporary)
}

async function verifyAllArtifacts() {
  const { sessionId, conversation, editor } = await sendArtifactPrompt(prompt)
  const growing = conversation.locator('[data-artifact-streaming]')
  await growing.waitFor({ timeout })
  const previewSelector = 'iframe[data-artifact-frame-mode="static"]'
  await growing.frameLocator(previewSelector).getByText('Quarterly filters', { exact: true }).waitFor({ timeout })
  assert.equal(await growing.locator(previewSelector).getAttribute('sandbox'), '')
  await growing.screenshot({ path: join(temporary, 'artifact-streaming.png') })
  releaseRender.resolve()

  const tail = conversation.locator('[data-artifact-turn-tail]')
  const artifact = tail.locator('[data-artifact-id]').filter({ hasText: title })
  const frameSelector = 'iframe[data-artifact-frame-mode="interactive"]'
  const frame = artifact.frameLocator(frameSelector)
  await conversation.getByText(finish, { exact: true }).waitFor({ timeout })
  await verifyWordDocumentDownload(conversation, 'decision-notes.docx')
  await verifyExcelWorkbookDownload(conversation, 'reporting-totals.xlsx')
  console.log('PASS live editable DOCX and XLSX downloads with native formatting, formulas and dropdown validation')
  await conversation.locator('[data-dsh-share-message]').last().click({ timeout })
  const share = page.getByRole('dialog').filter({ has: page.locator('[data-dsh-share-preview]') })
  await page.locator('[data-dsh-share-preview], [data-dsh-share-error]').first().waitFor({ timeout })
  assert.equal(await page.locator('[data-dsh-share-error]').evaluateAll(nodes => nodes.map(node => node.dataset.dshShareError).join()), '', 'single-answer share is available')
  await share.locator('pre').filter({ hasText: finish }).waitFor({ timeout })
  assert.equal(await share.getByText(prompt, { exact: true }).count(), 0)
  await share.getByRole('combobox', { name: /分享范围|Scope/u }).selectOption('all')
  await share.getByText(prompt, { exact: true }).waitFor({ timeout })
  await share.screenshot({ path: join(temporary, 'share-replay.png'), animations: 'disabled' })
  await share.getByRole('combobox', { name: /文件格式|Format/u }).selectOption('json')
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath }
    }
  }, join(temporary, 'reviewed-share.json'))
  await share.getByRole('button', { name: /保存到本机|Save locally/u }).click()
  const downloadDeadline = Date.now() + timeout
  let exported
  while (exported === undefined) {
    try { exported = JSON.parse(await readFile(join(temporary, 'reviewed-share.json'), 'utf8')) }
    catch (error) {
      if (Date.now() >= downloadDeadline || (!(error instanceof SyntaxError) && !['ENOENT', 'EBUSY'].includes(error.code))) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  assert.equal(exported.schema, 'dsh-visible-conversation')
  assert.ok(exported.events.some(row => row.kind === 'assistant' && row.text.includes(finish)))
  assert.ok(exported.events.some(row => row.kind === 'toolCompleted'))
  assert.ok(!JSON.stringify(exported).includes('window.dshUi.sendAction'), 'raw artifact and tool data stay private')
  assert.ok(!JSON.stringify(exported).includes('Review A&B'), 'Word draft body is omitted from conversation share')
  await share.getByRole('combobox', { name: /分享范围|Scope/u }).selectOption('range')
  const range = share.getByRole('spinbutton')
  await range.nth(0).fill('1')
  await range.nth(1).fill('1')
  await share.getByText(prompt, { exact: true }).waitFor({ timeout })
  assert.equal(await share.locator('pre').filter({ hasText: finish }).count(), 0)
  await share.getByRole('button', { name: /关闭|Close/u }).click()
  console.log('PASS conversation share single/range/full preview, local JSON download and read-only tool timeline')
  await artifact.scrollIntoViewIfNeeded({ timeout })
  assert.equal(await tail.locator('[data-artifact-id]').count(), 3, 'each distinct artifact stays attached exactly once')
  assert.equal(await artifact.count(), 1, 'one tail frame survives the render and patch in the same turn')
  const mapCard = tail.locator('[data-artifact-id]').filter({ hasText: mindmapTitle })
  const mapFrame = 'iframe[data-mindmap-frame]'
  assert.equal(await mapCard.locator(mapFrame).count(), 0, 'the mind map renderer does not mount until opened')
  await mapCard.getByRole('button', { name: /打开思维导图|Open mind map/u }).click({ timeout })
  const map = mapCard.frameLocator(mapFrame)
  const branch = map.getByRole('button', { name: 'Research', exact: true })
  await branch.waitFor({ timeout })
  assert.equal(await mapCard.locator(mapFrame).getAttribute('sandbox'), 'allow-scripts')
  assert.equal(await branch.getAttribute('aria-expanded'), 'false')
  assert.equal(await map.getByText('Inspect', { exact: true }).count(), 0)
  await branch.press('Enter')
  await map.getByText('Inspect', { exact: true }).waitFor({ timeout })
  await branch.click({ timeout })
  await map.getByText('Inspect', { exact: true }).waitFor({ state: 'detached', timeout })
  await map.getByRole('button', { name: 'Deliver', exact: true }).press('Enter')
  await map.getByText('Offline notes', { exact: true }).waitFor({ timeout })
  assert.equal(await map.locator('img, a').count(), 0, 'mind map labels omit media and navigation')
  await artifact.scrollIntoViewIfNeeded({ timeout })
  await frame.getByText('Updated version', { exact: true }).waitFor({ timeout })
  assert.equal(await artifact.getAttribute('data-artifact-version'), '2')
  assert.equal(await artifact.locator(frameSelector).getAttribute('sandbox'), 'allow-scripts allow-forms')
  await artifact.getByRole('combobox', { name: /查看版本|View version/u }).selectOption('1')
  await frame.getByText('Original version', { exact: true }).waitFor({ timeout })
  await artifact.getByRole('combobox', { name: /查看版本|View version/u }).selectOption('2')
  await frame.getByText('Updated version', { exact: true }).waitFor({ timeout })
  await artifact.getByRole('button', { name: /^(源码|Source)$/u }).click({ timeout })
  await artifact.getByLabel(/HTML 源码|HTML source/u).getByText(/Updated version/u).waitFor({ timeout })
  await artifact.getByRole('button', { name: /^(分屏|Split)$/u }).click({ timeout })
  await frame.getByText('Updated version', { exact: true }).waitFor({ timeout })
  await artifact.getByRole('button', { name: /^(预览|Preview)$/u }).click({ timeout })

  await frame.getByRole('button', { name: 'Apply filter' }).click({ timeout })
  await frame.getByText('Applied 2026', { exact: true }).waitFor({ timeout })
  const action = artifact.locator('[data-artifact-action-request]')
  await action.getByText('2026', { exact: false }).waitFor({ timeout })
  assert.equal(await editor.innerText(), '', 'frame action must wait for explicit host confirmation')
  await action.getByRole('button', { name: /填入输入框|Fill message input/u }).click({ timeout })
  assert.match(await editor.innerText(), /apply-filter.*2026/su)
  await editor.fill('')
  await frame.getByRole('button', { name: 'Check diagnostics' }).click({ timeout })
  await artifact.getByText(/此预览的脚本出错|reported a script error/u).click({ timeout })
  await artifact.getByText(/Fixture diagnostic/u).waitFor({ timeout })
  await artifact.getByRole('button', { name: /让 AI 修复|Ask AI to repair/u }).click({ timeout })
  assert.match(await editor.innerText(), /patch_artifact.*Fixture diagnostic/su)
  await editor.fill('')

  await page.evaluate(() => document.body.style.setProperty('--dsw-accent', '#123456'))
  const frameRoot = frame.locator('html')
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await frameRoot.evaluate(element => getComputedStyle(element).getPropertyValue('--ui-accent').trim() === '#123456')) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await frameRoot.evaluate(element => getComputedStyle(element).getPropertyValue('--ui-accent').trim()), '#123456')
  await frame.getByText('Applied 2026', { exact: true }).waitFor({ timeout })
  await page.evaluate(() => document.body.style.removeProperty('--dsw-accent'))
  const previousDark = await page.evaluate(() => {
    const previous = document.body.getAttribute('data-ds-dark-theme')
    document.body.toggleAttribute('data-ds-dark-theme', previous === null)
    return previous
  })
  const expectedScheme = previousDark === null ? 'dark' : 'light'
  await frameRoot.evaluate((element, expected) => new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000
    const check = () => {
      if (getComputedStyle(element).colorScheme === expected) resolve()
      else if (Date.now() >= deadline) reject(new Error('Artifact theme did not change to ' + expected))
      else requestAnimationFrame(check)
    }
    check()
  }), expectedScheme)
  await frame.getByText('Applied 2026', { exact: true }).waitFor({ timeout })
  await page.evaluate(previous => {
    if (previous === null) document.body.removeAttribute('data-ds-dark-theme')
    else document.body.setAttribute('data-ds-dark-theme', previous)
  }, previousDark)

  await artifact.getByRole('button', { name: /全屏预览|Fullscreen preview/u }).click({ timeout })
  const dialog = page.getByRole('dialog', { name: title })
  await dialog.getByRole('button', { name: /平板|Tablet/u }).click({ timeout })
  assert.ok((await dialog.locator('[data-artifact-viewport="tablet"]').boundingBox()).width <= 769)
  await dialog.getByRole('button', { name: /手机|Phone/u }).click({ timeout })
  assert.ok((await dialog.locator('[data-artifact-viewport="phone"]').boundingBox()).width <= 391)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout })

  await artifact.getByRole('button', { name: /重新运行|Run again/u }).click({ timeout })
  await frame.getByText('Ready', { exact: true }).waitFor({ timeout })
  await artifact.scrollIntoViewIfNeeded({ timeout })
  await page.screenshot({ path: join(temporary, 'artifact-conversation.png') })
  const previewableFences = conversation.locator('[data-artifact-fence]')
  assert.equal(await previewableFences.count(), 5, 'ordinary HTML snippets keep their source-only view')
  for (const [language, content] of [['html-live', staticFence], ['html', fullHtmlFence]]) {
    const fenceBlock = conversation.locator('[data-artifact-fence="' + language + '"]')
    await fenceBlock.getByRole('button', { name: /预览 HTML|Preview HTML/u }).click({ timeout })
    await fenceBlock.frameLocator(previewSelector).getByText(content, { exact: true }).waitFor({ timeout })
    await fenceBlock.getByRole('button', { name: /返回代码|Back to code/u }).click({ timeout })
  }
  const mapFence = conversation.locator('[data-artifact-fence="markmap"]')
  await mapFence.getByRole('button', { name: /打开思维导图|Open mind map/u }).click({ timeout })
  await mapFence.frameLocator(mapFrame).getByText('Offline branch', { exact: true }).waitFor({ timeout })
  console.log('PASS offline Markmap artifact and fenced preview, keyboard and mouse branch controls and sanitized labels')
  const chart = conversation.locator('[data-interactive-visualization="echarts"]')
  const drawing = conversation.locator('[data-interactive-visualization="excalidraw"]')
  assert.equal(await chart.locator('iframe').count() + await drawing.locator('iframe').count(), 0)
  await chart.getByRole('button', { name: /打开交互图表|Open interactive chart/u }).click({ timeout })
  const chartFrame = chart.frameLocator('iframe')
  await chartFrame.getByText('Local quarterly totals', { exact: true }).waitFor({ timeout })
  const chartSeries = chartFrame.getByText('Synthetic net', { exact: true })
  await chartSeries.click({ timeout })
  await chartFrame.getByText('Synthetic gross', { exact: true }).waitFor({ timeout })
  await drawing.getByRole('button', { name: /打开架构图|Open architecture diagram/u }).click({ timeout })
  const drawingFrame = drawing.frameLocator('iframe')
  const sheet = drawingFrame.getByRole('img', { name: 'Local architecture' })
  await sheet.getByText('本地计算', { exact: true }).waitFor({ timeout })
  await sheet.getByText('对话卡片', { exact: true }).waitFor({ timeout })
  const fitBox = await sheet.getAttribute('viewBox')
  await drawingFrame.getByRole('button', { name: /放大|Zoom in/u }).click({ timeout })
  assert.notEqual(await sheet.getAttribute('viewBox'), fitBox)
  await drawingFrame.getByRole('button', { name: /适应视图|Fit to view/u }).click({ timeout })
  assert.equal(await sheet.getAttribute('viewBox'), fitBox)
  for (const card of [chart, drawing]) {
    assert.equal(await card.locator('iframe').getAttribute('sandbox'), 'allow-scripts')
    await card.getByRole('button', { name: /返回代码|Back to code/u }).click({ timeout })
    assert.equal(await card.locator('iframe').count(), 0)
  }
  console.log('PASS lazy ECharts chart and isolated Excalidraw diagram with zoom and fit controls')
  await closeIsolatedElectron(app)
  app = undefined
  await seedLegacyPresentationMeta(sessionId)

  await launch()
  const restored = await reopenedConversation(sessionId)
  const reloaded = restored.locator('[data-artifact-turn-tail] [data-artifact-id]').filter({ hasText: title })
  await verifyWordDocumentDownload(restored, 'decision-notes-replayed.docx')
  await verifyExcelWorkbookDownload(restored, 'reporting-totals-replayed.xlsx')
  console.log('PASS editable DOCX and XLSX downloads after reopening the conversation')
  await reloaded.scrollIntoViewIfNeeded({ timeout })
  await reloaded.frameLocator(frameSelector).getByText('Updated version', { exact: true }).waitFor({ timeout })
  await reloaded.getByRole('combobox', { name: /查看版本|View version/u }).selectOption('1')
  await reloaded.frameLocator(frameSelector).getByText('Original version', { exact: true }).waitFor({ timeout })
  const legacy = restored.locator('[data-artifact-turn-tail] [data-artifact-id]').filter({ hasText: legacyTitle })
  await verifyExpandedStaticArtifact(legacy, timeout)
  await (await app.browserWindow(page)).evaluate(window => window.setSize(880, 780))
  await page.waitForFunction(() => innerWidth <= 900)
  await verifyExpandedStaticArtifact(legacy, timeout)
  assert.equal(firstUserCalls, 1, 'replay and artifact actions issue no model requests by themselves')
  assert.equal(followUpCalls, 0, 'only a user message starts a follow-up')
  const restoredComposer = restored.locator('[data-composer-card]')
  await restoredComposer.getByRole('textbox').fill(followUpPrompt)
  await restoredComposer.locator('button[aria-busy]').click({ timeout })
  await restored.getByText(followUpFinish, { exact: true }).waitFor({ timeout })
  const revised = restored.locator('[data-artifact-version="3"][data-artifact-id="' + diagramId + '"]')
  await revised.scrollIntoViewIfNeeded({ timeout })
  await revised.frameLocator(frameSelector).getByText('No matching rows', { exact: true }).waitFor({ timeout })
  assert.equal(followUpCalls, 1)
  await (await app.browserWindow(page)).evaluate(window => window.setSize(1280, 820))
  await page.waitForFunction(() => innerWidth >= 1100)
  await verifyFileOrganization()
  await verifyFastOps()
  assert.deepEqual(fixtureErrors, [])
  console.log('PASS Artifact streaming, inline sizing, natural follow-up patch, sandboxed actions, versions, themes, fullscreen, mind maps, fences and legacy replay')
  console.log('PASS grep file overview, match-centered excerpt and revision-checked follow-up through the composer')
  console.log('PASS nbfast compact find and automatic follow recover original CRLF text and a narrower match')
  console.log('PASS browsing the bilingual nbfast catalog leaves schemas unchanged')
  console.log('PASS nbfast lazy discovery, native AST, scoped terminal reference paging and metrics')
  console.log('PASS nbfast legacy projection and complete multi-page recovery of a structured field over 64 KiB')
  console.log('Artifact E2E evidence: ' + temporary)
}

try {
  await prepareFixture()
  if (process.argv.includes('--excel-only')) {
    await verifyExcelOnly()
  } else if (process.argv.includes('--organizer-only')) {
    await verifyFileOrganization()
    assert.deepEqual(fixtureErrors, [])
  } else {
    await verifyAllArtifacts()
  }
} catch (error) {
  await page?.screenshot({ path: join(temporary, 'failure.png'), timeout: 5_000 }).catch(() => {})
  const streamVisibility = await page?.locator('[data-artifact-streaming]').evaluateAll(cards => cards.map(card => {
    const ancestors = []
    for (let element = card; element && ancestors.length < 10; element = element.parentElement) {
      const { display, visibility, contentVisibility } = getComputedStyle(element)
      ancestors.push([element.className, element.hidden, element.getAttribute('data-turn-process-hidden'), display, visibility, contentVisibility])
    }
    return ancestors
  })).catch(() => [])
  if (streamVisibility?.length) console.error('Artifact stream visibility:', streamVisibility)
  console.error('Artifact E2E evidence:', temporary, fixtureErrors)
  throw error
} finally {
  releaseRender.resolve()
  server.close()
  await app?.close()
}
