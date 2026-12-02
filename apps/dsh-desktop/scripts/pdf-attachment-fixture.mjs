import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pdfWithStreams } from '../../../packages/dsh-doc-ingest/tests/pdf-fixture.ts'

export const pdfDraftPrompt = 'Please acknowledge this synthetic attachment draft.'
export const pdfDraftReply = 'Synthetic attachment draft received.'

async function selectExcerpt(editor, token) {
  await editor.evaluate((element, text) => {
    element.focus()
    if (element instanceof HTMLTextAreaElement) {
      const index = element.value.indexOf(text)
      if (index < 0) throw new Error('missing excerpt in textarea')
      element.setSelectionRange(index, index + text.length)
      return
    }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent.indexOf(text)
      if (index < 0) continue
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + text.length)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      return
    }
    throw new Error('missing excerpt in contenteditable')
  }, token)
}

export async function verifyPdfAttachmentDraft({ page, composer, conversation, temporary, workspace, sessionId, turns, timeout }) {
  const editor = composer.getByRole('textbox')
  const rail = conversation.locator('[data-dsh-file-attachments]')
  const readDraft = () => editor.evaluate(element => element.value ?? element.innerText)
  await editor.fill(pdfDraftPrompt)
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.hidden = true
    input.dataset.pdfDropFixture = ''
    document.body.append(input)
  })
  const input = page.locator('input[data-pdf-drop-fixture]')
  const docs = [
    { name: 'retain-reference.pdf', original: 'OriginalRetainedPdfExcerpt', edited: 'EditedRetainedPdfExcerpt' },
    { name: 'remove-attachment.pdf', original: 'OriginalRemovedPdfExcerpt', edited: 'EditedRemovedPdfExcerpt' },
  ]
  for (const doc of docs) {
    const bytes = pdfWithStreams([`BT /F1 12 Tf 72 720 Td (${doc.original}) Tj ET`])
    const file = join(temporary, doc.name)
    await writeFile(file, bytes)
    await input.setInputFiles(file)
    const transfer = await input.evaluateHandle(element => {
      const data = new DataTransfer()
      data.items.add(element.files[0])
      return data
    })
    try {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/aionui-panel/attachments') && res.request().method() === 'POST'
          && res.request().headers()['x-dsh-filename'] === doc.name, { timeout }),
        (async () => {
          for (const type of ['dragenter', 'dragover', 'drop']) await editor.dispatchEvent(type, { dataTransfer: transfer })
        })(),
      ])
      assert.equal(response.ok(), true, 'upload ' + doc.name + ' returned ' + response.status())
      assert.equal(response.request().headers()['x-dsh-session'], sessionId)
      const { path } = await response.json()
      assert.match(path, /^\.\/\.dsh-attachments\/[a-f0-9]+\/file-[a-zA-Z0-9]+\/[a-z-]+\.pdf$/u)
      assert.deepEqual(await readFile(join(workspace, path)), bytes)
      doc.path = path
    } finally {
      await transfer.dispose()
    }
    const card = rail.locator('[data-state="ready"]').filter({ has: page.getByText(doc.name, { exact: true }) })
    const summary = card.getByRole('button', { name: /提取文本摘要|Extract text excerpt/u })
    const reference = card.getByRole('button', { name: /路径引用|Path reference/u })
    assert.equal(await reference.getAttribute('aria-pressed', { timeout }), 'true')
    assert.ok(!(await readDraft()).includes(doc.original))
    await summary.click({ timeout })
    await summary.and(card.locator('[aria-pressed="true"]')).waitFor({ timeout })
    await selectExcerpt(editor, doc.original)
    await page.keyboard.insertText(doc.edited)
    assert.ok((await readDraft()).includes(doc.edited), 'edit must reach the native draft before switching')
    if (doc === docs[0]) await reference.click({ timeout })
    else await card.getByRole('button', { name: /^(?:移除|Remove) remove-attachment\.pdf$/u }).click({ timeout })
  }

  await composer.locator('button[aria-busy]').click({ timeout })
  await conversation.getByText(pdfDraftReply, { exact: true }).waitFor({ timeout })
  assert.ok(turns.length, 'the local model must receive the actual chat turn')
  for (const messages of turns) {
    const actual = messages.findLast(message => message.role === 'user' && JSON.stringify(message.content).includes(pdfDraftPrompt))
    assert.ok(actual && JSON.stringify(actual.content).includes(docs[0].path), 'the retained reference belongs in the sent user message')
    assert.ok(!JSON.stringify(actual.content).includes('dsh-document-excerpt'))
    const payload = JSON.stringify(messages)
    for (const value of [docs[1].path, docs[1].name, ...docs.flatMap(doc => [doc.original, doc.edited])]) {
      assert.ok(!payload.includes(value), 'unexpected attachment content in model request: ' + value)
    }
  }
}
