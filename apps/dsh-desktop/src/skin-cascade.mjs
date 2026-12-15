import { desktopLocalPath } from './desktop-remote-path.mjs'

export const SKIN_CASCADE_ORDER = '@layer dsh-base, dsh-skin, dsh-plugin-layout, dsh-desktop-invariants;'
const BUILTIN_BASE_STYLES = /^\/assets\/(?:index|vendor)-[\w-]+\.css$/u
const V2_SKIN_STYLES = /^\/api\/skin-center\/v2\/skins\/[a-z0-9][a-z0-9-]{0,79}\/(?:stylesheet|patches)$/u

export function layerRuntimeStylesheet(request, response) {
  if (request.method !== 'GET' || response.status !== 200 || response.body === null
    || !/^text\/css(?:;|$)/iu.test(response.headers.get('content-type') ?? '')) return response
  const path = desktopLocalPath(new URL(request.url).pathname)
  const layer = V2_SKIN_STYLES.test(path) ? 'dsh-skin' : BUILTIN_BASE_STYLES.test(path) ? 'dsh-base' : undefined
  if (!layer) return response

  const encode = new TextEncoder()
  const body = response.body.pipeThrough(new TransformStream({
    start: controller => controller.enqueue(encode.encode(`${SKIN_CASCADE_ORDER}\n@layer ${layer} {\n`)),
    transform: (chunk, controller) => controller.enqueue(chunk),
    flush: controller => controller.enqueue(encode.encode('\n}\n')),
  }))
  const headers = new Headers(response.headers)
  for (const name of ['content-length', 'content-md5', 'digest', 'etag']) headers.delete(name)
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}

function installDesktopModuleLayers(order) {
  const head = globalThis.document?.head
  if (!head || typeof MutationObserver !== 'function') return
  const declaration = document.createElement('style')
  declaration.textContent = order
  head.prepend(declaration)

  const officialModuleStyle = 'style[data-plugin^="@deepseek-ai/"][data-path]'
  const prefix = '@layer dsh-base {\n'
  // Chromium invalidates the entire workbench for unrelated changes to
  // :has() when GeneralSection's last-row rule is active. Keep the original
  // sheet in cascade order and only activate it while its section is mounted.
  const general = 'style[data-plugin="@deepseek-ai/dsh-client-ui-settings-general"][data-path="src/client/GeneralSection.module.css"]'
  const navigation = 'style[data-plugin="@linxin666/dsh-web-all"][data-plugin-css$="/web-ui-settings.module.css"]'
  const tracked = new Map()
  const mounted = (item, selector) => item.matches?.(selector) || item.querySelector?.(selector)
  const sections = new MutationObserver(records => {
    for (const [sheet, entry] of tracked) {
      if (!sheet.isConnected) {
        sheet.media = ''
        tracked.delete(sheet)
        continue
      }
      if (entry.section?.isConnected && entry.section.matches(entry.selector)) continue
      if (!entry.section && !records.some(record => record.type === 'attributes'
        ? record.target.matches(entry.selector)
        : Array.from(record.addedNodes).some(item => mounted(item, entry.selector)))) continue
      entry.section = document.querySelector(entry.selector)
      const media = entry.section ? '' : 'not all'
      if (sheet.media !== media) sheet.media = media
    }
    if (!tracked.size) sections.disconnect()
  })
  function watchSection(node, css, nav) {
    const token = /^\.([a-zA-Z_-][a-zA-Z0-9_-]*_section)\{/.exec(css)?.[1]
    if (!token || node.media || !css.includes(nav ? '[class*=_navList]:has(' : '~[data-slot-item]>*)))>:last-child')) return
    const selector = '.' + token + (nav ? ', [class*="_navList"]' : '')
    const section = document.querySelector(selector)
    if (!tracked.size) sections.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    tracked.set(node, { selector, section })
    if (!section) node.media = 'not all'
  }
  function layer(node) {
    if (node.matches?.(navigation)) {
      if (!tracked.has(node)) watchSection(node, node.textContent, true)
      return
    }
    if (!node.matches?.(officialModuleStyle)) return
    const css = node.textContent
    // Keep stylesheets with top-level dependencies at their authored origin.
    // Moving an import or namespace inside a layer would invalidate it.
    if (!css || css.startsWith(prefix) || /@(?:import|namespace|charset)\s/iu.test(css)) return
    if (node.matches(general)) watchSection(node, css)
    node.textContent = prefix + css + '\n}\n'
  }
  const observer = new MutationObserver(records => {
    for (const record of records) {
      layer(record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target)
      for (const node of record.addedNodes) layer(node)
    }
  })
  observer.observe(head, { childList: true, characterData: true, subtree: true })
  for (const style of head.querySelectorAll(officialModuleStyle + ", " + navigation)) layer(style)
}

export function desktopModuleLayerBootstrap() {
  return `(${installDesktopModuleLayers.toString()})(${JSON.stringify(SKIN_CASCADE_ORDER)});`
}
