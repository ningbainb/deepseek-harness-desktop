// Each iframe is a new opaque origin. Only accept its parent and the token
// for this opening. No persistent storage, host handles or external requests.
const config = JSON.parse(document.getElementById('whale-config').textContent)
const {token} = config
export const record = config.record
export const returnLocation = config.location
export const english = config.locale === 'en'
export const t = (zh, en) => english ? en : zh
document.documentElement.lang = t('zh-CN', 'en')
document.documentElement.classList.toggle('dark', config.dark === true)

const lifetimeController = new AbortController()
export const lifetime = lifetimeController.signal
const subscribers = new Map()
export function post(type, fields = {}, transfer = []) {
  if (lifetime.aborted) return
  parent.postMessage({...fields, type: 'dfy:' + type, token}, '*', transfer)
}
export function on(type, handler) {
  subscribers.set('dfy:' + type, handler)
}
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.token !== token) return
  subscribers.get(event.data.type)?.(event.data)
})

// The first visible frame may be rendered before the parent focuses us.
// Focus/visibility must never override an explicit suspension from the host.
let held = config.held === true
let blurred = false
let change
export const inactive = () => lifetime.aborted || held || blurred || document.hidden
export function onActivity(handler) { change = handler }
on('pause', () => { held = true; change?.() })
on('resume', () => {
  held = false
  // Readiness may arrive after the user has focused a workbench control.
  blurred = !document.hasFocus()
  change?.()
})
window.addEventListener('blur', () => { blurred = true; change?.(); post('focus', {active:false}) })
window.addEventListener('focus', () => { blurred = false; change?.(); post('focus', {active:true}) })
document.addEventListener('visibilitychange', () => change?.())
export function closeScene() {
  if (lifetime.aborted) return
  held = true
  change?.()
  subscribers.clear()
  lifetimeController.abort()
  for (const slot of requests.values()) slot.reject(lifetime.reason)
}
window.addEventListener('pagehide', closeScene, {once:true})

const requests = new Map()
let sequence = 0
on('asset', ({id, request, content}) => {
  const slot = requests.get(id)
  if (!slot || slot.request !== request) return
  if (content instanceof ArrayBuffer && content.byteLength >= 20) {
    const header = new DataView(content)
    if (header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 &&
        header.getUint32(8, true) === content.byteLength) {
      slot.resolve(content)
      return
    }
  }
  slot.reject(new Error('Missing model'))
})
export function requestModel(id) {
  lifetime.throwIfAborted()
  if (requests.has(id)) return requests.get(id).promise
  const slot = {request: ++sequence}
  slot.promise = new Promise((resolve, reject) => {
    slot.resolve = resolve
    slot.reject = reject
  }).finally(() => {
    clearTimeout(slot.timer)
    if (requests.get(id) === slot) requests.delete(id)
  })
  requests.set(id, slot)
  slot.timer = setTimeout(() => slot.reject(new Error('Model timeout')), 11500)
  post('request', {id, request: slot.request})
  return slot.promise
}

// A rapid A -> B -> A switch can reuse an id before its earlier response arrives.
export function cancelModel(id) {
  const slot = requests.get(id)
  if (!slot) return
  requests.delete(id)
  post('cancel-model', {id, request: slot.request})
  slot.reject(new DOMException('Outfit changed', 'AbortError'))
}

export function download(kind, content) {
  post('download', {kind, content}, [content])
}
export function photo(canvas, failed) {
  canvas.toBlob(async blob => {
    try {
      if (!blob) throw new Error('No frame available')
      download('photo', await blob.arrayBuffer())
    } catch {
      failed(t('未能生成照片，请重试。', 'Could not take a photo. Please try again.'))
    }
  }, 'image/png')
}
