import type { Element } from 'linkedom'

type TableStyle = { display?: boolean; parent?: string }

export class OdsTableStyles {
  private common = new Map<string, TableStyle>()
  private automatic = new Map<string, TableStyle>()
  private defaultDisplay = true

  load(root: Element, common: boolean): void {
    // Automatic styles in styles.xml belong to the styles document itself.
    const container = Array.from(root.children).find(child =>
      child.tagName === (common ? 'office:styles' : 'office:automatic-styles'))
    if (!container) return
    for (const style of container.children) {
      if (style.getAttribute('style:family') !== 'table') continue
      const property = Array.from(style.children).find(child => child.tagName === 'style:table-properties')
      const value = property?.getAttribute('table:display')
      const display = value === 'false' || value === '0' ? false : value === 'true' || value === '1' ? true : undefined
      if (common && style.tagName === 'style:default-style' && display !== undefined) this.defaultDisplay = display
      const name = style.getAttribute('style:name')
      if (name && style.tagName === 'style:style') {
        const styles = common ? this.common : this.automatic
        styles.set(name, { display, parent: style.getAttribute('style:parent-style-name') ?? undefined })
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
