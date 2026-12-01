import { parentPort } from 'node:worker_threads'
import { packZip, unpackZip } from './archive.ts'
import { generateQr, recognizeQr } from './qr.ts'
import { joinVolumes, splitVolumes } from './volumes.ts'
import { artifactBuffers, type Book, type Work, type WorkReply } from './worker-protocol.ts'

function escapeMarkup(text: string): string {
  return text.replace(/[&<>]/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
}

async function epub(book: Book): Promise<Uint8Array<ArrayBuffer>> {
  const { EPub } = await import('epub-gen-memory')
  const chapters = book.chapters.map(({ title, body }, index) => ({
    title,
    filename: `chapter-${index + 1}.xhtml`,
    content: body.replace(/\r\n?/gu, '\n').split(/\n{2,}/u)
      .map(paragraph => `<p>${escapeMarkup(paragraph).replaceAll('\n', '<br />')}</p>`).join('\n'),
  }))
  const publication = new EPub({ title: book.title, author: book.author ?? 'Anonymous', lang: book.language ?? 'zh-CN', version: 3 }, chapters)
  await publication.render()
  return Uint8Array.from(await publication.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/epub+zip' }))
}

async function work(request: Work): Promise<Exclude<WorkReply, { error: string }>> {
  switch (request.kind) {
    case 'zip': return { files: [{ path: request.name, bytes: await packZip(request.files) }] }
    case 'unzip': return { files: await unpackZip(request.bytes, request.encoding) }
    case 'split': return { files: splitVolumes(request.name, request.bytes, request.volumeMiB) }
    case 'join': return { files: [{ path: request.manifest.archive.name, bytes: joinVolumes(request.manifest, request.parts) }] }
    case 'epub': return { files: [{ path: request.name, bytes: await epub(request.book) }] }
    case 'qr-generate': return { files: [{ path: request.name, bytes: await generateQr(request.text) }] }
    case 'qr-recognize': {
      const decoded = await recognizeQr(request.bytes)
      return { files: [], decoded }
    }
  }
}

if (!parentPort) throw new Error('Utility parser requires a Worker.')
const channel = parentPort
channel.on('message', async (request: Work) => {
  try {
    const reply = await work(request)
    channel.postMessage(reply, artifactBuffers(reply.files))
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(/[\x00-\x1f\x7f]/gu, ' ').slice(0, 256) : 'Utility operation failed.'
    channel.postMessage({ error: message } satisfies WorkReply)
  }
})
