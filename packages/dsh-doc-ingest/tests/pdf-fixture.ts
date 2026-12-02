export const SCAN_IMAGE = 'q 612 0 0 792 0 0 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID FF000000FF000000FFFFFFFF> EI Q'

export function pdfWithStreams(streams: string[], options: { encrypted?: boolean; chinese?: boolean; missingPage?: number } = {}): Buffer {
  const pageIds = streams.map((_, index) => 4 + index * 2)
  const descendantFontId = 4 + streams.length * 2
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${streams.length} >>`,
    options.chinese
      ? `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GBK-EUC-H /DescendantFonts [${descendantFontId} 0 R] >>`
      : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...streams.flatMap((stream, index) => [
      options.missingPage === index + 1
        ? '<< /Type /Pages /Parent 2 0 R /Count 1 /Kids [null] >>'
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    ]),
  ]
  if (options.chinese) {
    objects.push('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>')
  }
  if (options.encrypted) {
    const key = '00'.repeat(32)
    objects.push(`<< /Filter /Standard /V 1 /R 2 /O <${key}> /U <${key}> /P -4 >>`)
  }
  let source = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const start = Buffer.byteLength(source)
    source += `${index + 1} 0 obj\n${object}\nendobj\n`
    return start
  })
  const xref = Buffer.byteLength(source)
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  source += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  const encryption = options.encrypted ? ` /Encrypt ${objects.length} 0 R /ID [<0123456789abcdef> <0123456789abcdef>]` : ''
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encryption} >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(source, 'utf8')
}
