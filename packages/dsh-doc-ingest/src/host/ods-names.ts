import type { Element } from 'linkedom'

type OdsNamespace = 'office' | 'style' | 'table'

export function unsupportedOdsStructure(): never {
  throw new Error('This OpenDocument archive uses an unsupported workbook structure. Try exporting it as XLSX.')
}

const uri = (ns: OdsNamespace) => `urn:oasis:names:tc:opendocument:xmlns:${ns}:1.0`

// LinkeDOM's XML mode preserves qualified names but does not resolve their namespace URIs.
function matches(node: Element, qualified: string, ns: OdsNamespace, local: string, attribute = false): boolean {
  const colon = qualified.indexOf(':')
  if (qualified.slice(colon + 1) !== local || (attribute && colon < 0)) return false
  const declaration = colon < 0 ? 'xmlns' : 'xmlns:' + qualified.slice(0, colon)
  for (let scope: Element | null = node; scope; scope = scope.parentElement) {
    const value = scope.getAttribute(declaration)
    if (value !== null) return value === uri(ns)
  }
  return false
}

export function odsElement(node: Element, ns: OdsNamespace, local: string): boolean {
  return matches(node, node.tagName, ns, local)
}

export function odsAttribute(node: Element, ns: OdsNamespace, local: string): string | null {
  for (const attr of node.attributes) {
    if (matches(node, attr.name, ns, local, true)) return attr.value
  }
  return null
}
