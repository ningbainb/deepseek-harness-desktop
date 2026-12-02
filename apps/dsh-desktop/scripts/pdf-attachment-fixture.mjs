import { createHash } from 'node:crypto'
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
  const unfinishedText = 'Compare [draft totals'
  for (const doc of docs) {
    if (doc === docs[1]) {
      await editor.focus()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText(' ' + unfinishedText)
      assert.ok((await readDraft()).includes(unfinishedText))
    }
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
    } finally {
      await transfer.dispose()
    }
    const card = rail.locator('[data-state="ready"]').filter({ has: page.getByText(doc.name, { exact: true }) })
    const summary = card.getByRole('button', { name: /提取文本摘要|Extract text excerpt/u })
    const reference = card.getByRole('button', { name: /路径引用|Path reference/u })
    assert.equal(await reference.getAttribute('aria-pressed', { timeout }), 'true')
    // Chromium can evict custom-protocol response bodies. The delivered draft
    // and the bytes in this session's disk bucket remain observable.
    const draft = await readDraft()
    const bucket = createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
    const paths = [...draft.matchAll(/<([.]\/\.dsh-attachments\/[a-f0-9]+\/file-[a-zA-Z0-9]+\/[a-z-]+\.pdf)>/gu)]
      .map(match => match[1]).filter(path => path.startsWith('./.dsh-attachments/' + bucket + '/') && path.endsWith('/' + doc.name))
    assert.equal(paths.length, 1, 'one uploaded reference must appear in the target session draft')
    doc.path = paths[0]
    assert.deepEqual(await readFile(join(workspace, doc.path)), bytes)
    assert.ok(!draft.includes(doc.original))
    await summary.click({ timeout })
    await summary.and(card.locator('[aria-pressed="true"]')).waitFor({ timeout })
    await selectExcerpt(editor, doc.original)
    await page.keyboard.insertText(doc.edited)
    assert.ok((await readDraft()).includes(doc.edited), 'edit must reach the native draft before switching')
    if (doc === docs[0]) {
      await reference.click({ timeout })
      await reference.and(card.locator('[aria-pressed="true"]')).waitFor({ timeout })
    } else {
      await card.getByRole('button', { name: /^(?:移除|Remove) remove-attachment\.pdf$/u }).click({ timeout })
      await card.waitFor({ state: 'detached', timeout })
      assert.ok((await readDraft()).includes(unfinishedText), 'removing the attachment must preserve adjacent user text')
    }
    const draftAfterAction = await readDraft()
    assert.ok(!draftAfterAction.includes(doc.edited), 'retired text must leave the editor')
    assert.ok(!draftAfterAction.includes('dsh-document-excerpt'), 'retired excerpt markup must leave the editor')
  }

  await composer.getByRole('button', { name: /^(?:发送消息|Send message)$/iu }).click({ timeout })
  await conversation.getByText(pdfDraftReply, { exact: true }).waitFor({ timeout })
  assert.ok(turns.length, 'the local model must receive the actual chat turn')
  for (const messages of turns) {
    const actual = messages.findLast(message => message.role === 'user' && JSON.stringify(message.content).includes(pdfDraftPrompt))
    assert.ok(actual && JSON.stringify(actual.content).includes(docs[0].path), 'the retained reference belongs in the sent user message')
    assert.ok(JSON.stringify(actual.content).includes(unfinishedText), 'the original text must reach the model')
    assert.ok(!JSON.stringify(actual.content).includes('dsh-document-excerpt'))
    const payload = JSON.stringify(messages)
    for (const value of [docs[1].path, docs[1].name, ...docs.flatMap(doc => [doc.original, doc.edited])]) {
      assert.ok(!payload.includes(value), 'unexpected attachment content in model request: ' + value)
    }
  }
}
