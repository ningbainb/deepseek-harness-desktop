import type { Element } from 'linkedom'
import { odsAttribute, odsElement } from './ods-names.ts'

type TableStyle = { display?: boolean; parent?: string }

export class OdsTableStyles {
  private common = new Map<string, TableStyle>()
  private automatic = new Map<string, TableStyle>()
  private defaultDisplay = true

  load(root: Element, common: boolean): void {
    // Automatic styles in styles.xml belong to the styles document itself.
    const container = Array.from(root.children).find(child =>
      odsElement(child, 'office', common ? 'styles' : 'automatic-styles'))
    if (!container) return
    for (const style of container.children) {
      if (odsAttribute(style, 'style', 'family') !== 'table') continue
      const property = Array.from(style.children).find(child => odsElement(child, 'style', 'table-properties'))
      const value = property && odsAttribute(property, 'table', 'display')
      const display = value === 'false' || value === '0' ? false : value === 'true' || value === '1' ? true : undefined
      if (common && odsElement(style, 'style', 'default-style') && display !== undefined) this.defaultDisplay = display
      const name = odsAttribute(style, 'style', 'name')
      if (name && odsElement(style, 'style', 'style')) {
        const styles = common ? this.common : this.automatic
        styles.set(name, { display, parent: odsAttribute(style, 'style', 'parent-style-name') ?? undefined })
      }
    }
  }

  isHidden(name: string | null): boolean {
    let style = name ? this.automatic.get(name) ?? this.common.get(name) : undefined
    const chain = new Set<TableStyle>()
    // A parent is a common style. Memoize resolved chains after both parts have been read.
    while (style && style.display === undefined && !chain.has(style)) {
      chain.add(style)
      style = style.parent ? this.common.get(style.parent) : undefined
    }
    const display = style?.display ?? this.defaultDisplay
    for (const item of chain) item.display = display
    return !display
  }
}
