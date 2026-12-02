import { strToU8, zipSync } from 'fflate/browser'

export const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
export const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'

export function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function officeFilename(title: string, extension: 'docx' | 'xlsx'): string {
  const suffix = '.' + extension
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, '-')
  const stem = cleaned.toLowerCase().endsWith(suffix) ? cleaned.slice(0, -suffix.length) : cleaned
  // Reserve space for the extension and optional device-name prefix on UTF-8 filesystems.
  const limit = 255 - suffix.length - 1
  const short = Array.from(stem).slice(0, 80).join('')
  const { read } = new TextEncoder().encodeInto(short, new Uint8Array(limit))
  const base = short.slice(0, read).trim().replace(/[. ]+$/u, '') || 'document'
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(base)
  return (reserved ? '_' : '') + base + suffix
}

export function officeContentTypes(types: Record<string, string>): string {
  const overrides = Object.entries(types).map(([name, type]) => '<Override PartName="/' + name + '" ContentType="' + type + '"/>')
  return XML_HEADER + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>' + overrides.join('') + '</Types>'
}

export function officeRelationships(entries: [type: string, target: string][]): string {
  return XML_HEADER + '<Relationships xmlns="' + PACKAGE_RELS + '">'
    + entries.map(([type, target], index) => '<Relationship Id="rId' + (index + 1) + '" Type="'
      + (type.includes('://') ? type : OFFICE_RELS + '/' + type) + '" Target="' + target + '"/>').join('')
    + '</Relationships>'
}

export function officeArchive(parts: Record<string, string>): Uint8Array<ArrayBuffer> {
  return zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])), { level: 6 })
}

