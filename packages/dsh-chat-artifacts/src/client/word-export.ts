import { strToU8, zipSync } from 'fflate/browser'
import { isWordDocumentDraft, type WordDocumentDraft } from '../core/word-document.ts'

export const WORD_DOCUMENT_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

function escapeText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function paragraph(style: string, text: string): string {
  const inline = text.split('\t').map(part => `<w:t xml:space="preserve">${escapeText(part)}</w:t>`).join('<w:tab/>')
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${inline}</w:r></w:p>`
}

function headingStyle(level: number, size: number): string {
  return `<w:style w:type="paragraph" w:styleId="Heading${level}">
    <w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>
  </w:style>`
}

const styles = `${xml}<w:styles xmlns:w="${wordNs}">
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:qFormat/>
    <w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:color w:val="000000"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:after="280"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr>
  </w:style>
  ${headingStyle(1, 32)}${headingStyle(2, 28)}${headingStyle(3, 24)}
</w:styles>`

export function wordDocumentFilename(title: string): string {
  const base = Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, '-')
    .replace(/\.docx$/iu, '')).slice(0, 80).join('').trim().replace(/[. ]+$/u, '') || 'document'
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(base)
  return (reserved ? '_' : '') + base + '.docx'
}

/** Build a macro-free Office package from literal text and fixed styles. */
export function exportWordDocument(draft: WordDocumentDraft): Uint8Array<ArrayBuffer> {
  if (!isWordDocumentDraft(draft)) throw new Error('Invalid Word document draft.')
  const paragraphs = [paragraph('Title', draft.title)]
  for (const line of draft.body.split('\n')) {
    if (!line.trim()) continue
    const heading = /^(#{1,3}) +(.*)$/u.exec(line)
    const label = heading?.[2].trim()
    paragraphs.push(heading && label ? paragraph(`Heading${heading[1].length}`, label) : paragraph('Normal', line))
  }
  const parts = {
    '[Content_Types].xml': `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
    </Types>`,
    '_rels/.rels': `${xml}<Relationships xmlns="${packageRels}">
      <Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
    'word/_rels/document.xml.rels': `${xml}<Relationships xmlns="${packageRels}">
      <Relationship Id="rId1" Type="${officeRels}/styles" Target="styles.xml"/>
    </Relationships>`,
    'word/document.xml': `${xml}<w:document xmlns:w="${wordNs}"><w:body>${paragraphs.join('')}
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
    </w:body></w:document>`,
    'word/styles.xml': styles,
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])), { level: 6 })
}
