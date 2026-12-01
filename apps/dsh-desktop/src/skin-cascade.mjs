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
  function layer(node) {
    if (!node?.matches?.(officialModuleStyle)) return
    const css = node.textContent
    // Keep stylesheets with top-level dependencies at their authored origin.
    // Moving an import or namespace inside a layer would invalidate it.
    if (!css || css.startsWith(prefix) || /@(?:import|namespace|charset)\s/iu.test(css)) return
    node.textContent = prefix + css + '\n}\n'
  }
  const observer = new MutationObserver(records => {
    for (const record of records) {
      layer(record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target)
      for (const node of record.addedNodes) layer(node)
    }
  })
  observer.observe(head, { childList: true, characterData: true, subtree: true })
  for (const style of head.querySelectorAll(officialModuleStyle)) layer(style)
}

export function desktopModuleLayerBootstrap() {
  return `(${installDesktopModuleLayers.toString()})(${JSON.stringify(SKIN_CASCADE_ORDER)});`
}
