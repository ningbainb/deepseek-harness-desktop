import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { openDesktopSurface } from '@ningbainb/dsh-desktop-client'
import { isObject, isOutfit, parseIslandLocation, type Outfit } from '../../core/island.ts'
import { artUrl, type IslandTranslator } from './model.ts'
import type { IslandController } from './controller.ts'
import { islandHeaders } from './store.ts'
import { sceneRequest, type WorkRequest, type IslandPulse } from './work-state.ts'
import { exportScene, watchStation } from './station.ts'
import css from './IslandPanel.module.css'

/** Only the last model's immutable bytes may survive a direct studio-to-game switch. */
export interface OutfitAsset { id: Outfit; blob: Blob }
interface SceneProps {
  asset: MutableRefObject<OutfitAsset | undefined>
  controller: IslandController
  view: 'game' | 'studio'
  en: boolean
  t: IslandTranslator
  held: boolean
  work: IslandPulse
  workspaceId?: string
  explore: number
  workbench(intent: WorkRequest): void
  expanded: boolean
  expand(): void
  preview(id: Outfit | null): void
  review(text: string): void
}
const marker = '__DSH_WHALE_CONFIG__'
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 2048 && value.trim().length > 0

/** One isolated renderer per visit. Saves and focus changes do not recreate the iframe. */
export function Scene(props: SceneProps) {
  const { controller, view, en, t, held, workspaceId } = props
  const latest = useRef(props)
  latest.current = props
  const frame = useRef<HTMLIFrameElement>(null)
  const sync = useRef<() => void>(undefined)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const iframe = frame.current
    if (!iframe) return
    const { store } = controller
    const token = crypto.randomUUID()
    const page = new AbortController()
    const current = () => !page.signal.aborted && controller.current() &&
      store.getSnapshot().view === view && iframe === frame.current
    let delivered: IslandPulse | undefined
    let explored = latest.current.explore
    let ready = false
    let observing = false
    let offered = false
    let focused = false
    let stopWatching: (() => void) | undefined
    let paused: boolean | undefined
    let expanded: boolean | undefined
    let remembering = false
    let lastOutfit: Outfit | undefined
    let fitting = true
    const pending = new Map<Outfit, { request: number; cancel: AbortController }>()

    function send(type: string, fields: Record<string, unknown> = {}, transfer: Transferable[] = []) {
      if (current()) iframe?.contentWindow?.postMessage({ type: 'dfy:' + type, token, ...fields }, '*', transfer)
    }
    const interactive = () => ready && !latest.current.held && !document.hidden && document.hasFocus()
      && document.activeElement === iframe
    function activity() {
      if (!current()) return
      const suspend = latest.current.held || document.hidden || !document.hasFocus()
      if (ready && paused !== suspend) {
        paused = suspend
        send(suspend ? 'pause' : 'resume')
      }
      if (ready && view === 'game' && remembering !== latest.current.held) {
        remembering = latest.current.held
        if (remembering) send('remember')
      }
      if (ready && view === 'game' && expanded !== latest.current.expanded) {
        expanded = latest.current.expanded
        send('viewport', { expanded })
      }
      if (ready && view === 'game' && !suspend) {
        if (delivered !== latest.current.work) {
          delivered = latest.current.work
          send('work', { value: delivered })
        }
        if (focused && explored !== latest.current.explore) {
          explored = latest.current.explore
          observing = false
          send('explore')
        }
      }
      if (observing && focused && interactive()) {
        if (!offered && view === 'game') {
          offered = true
          const note = controller.journey.station(workspaceId)
          if (note) send('station-restore', { note: note.note, includeReport: note.includeReport })
        }
        stopWatching ??= watchStation(controller.ctx, value => send('status', { value }))
      } else {
        stopWatching?.()
        stopWatching = undefined
      }
    }
    function onFocusChange() { queueMicrotask(activity) }
    function fittingState() {
      latest.current.preview(ready && !fitting && lastOutfit ? lastOutfit : null)
    }
    function fail() {
      if (!current()) return
      window.clearTimeout(timeout)
      latest.current.preview(null)
      stopWatching?.()
      page.abort()
      setState('failed')
    }
    async function model(id: Outfit, request: number) {
      const prior = pending.get(id)
      if (prior?.request === request) return
      prior?.cancel.abort()
      const cancel = new AbortController()
      pending.set(id, { request, cancel })
      try {
        const asset = latest.current.asset
        if (asset.current?.id !== id) {
          const res = await fetch(artUrl(id + '.glb'), {
            headers: islandHeaders, cache: 'no-store',
            signal: AbortSignal.any([page.signal, cancel.signal, AbortSignal.timeout(10000)]),
          })
          if (!res.ok) throw new Error('Missing model')
          const blob = await res.blob()
          if (!current() || cancel.signal.aborted) return
          if (blob.size < 20 || blob.size > 4_194_304) throw new Error('Invalid model size')
          asset.current = { id, blob }
        }
        const content = await asset.current.blob.arrayBuffer()
        if (!cancel.signal.aborted) send('asset', { id, request, content }, [content])
      } catch {
        if (cancel.signal.aborted) return
        if (current() && latest.current.asset.current?.id === id) latest.current.asset.current = undefined
        send('asset', { id, request, content: null })
      }
      finally { if (pending.get(id)?.cancel === cancel) pending.delete(id) }
    }
    async function action(action: string, data: Record<string, unknown>) {
      let ok = false
      try {
        if (action === 'download' && (data.kind === 'photo' || data.kind === (view === 'studio' ? 'model' : 'collection'))) {
          ok = exportScene(data.kind, data.content)
        } else if (view === 'game' && observing) {
          if (action === 'copy' && text(data.text)) { await navigator.clipboard.writeText(data.text); ok = true }
          if (action === 'extensions') ok = await openDesktopSurface('extensions')
          if (action === 'draft' && text(data.text)) { latest.current.review(data.text); return }
        }
      } catch { /* The scene displays the local error, never a host path or exception. */ }
      send('result', { action, ok })
    }
    function receive(event: MessageEvent<unknown>) {
      const data = event.data
      if (!current() || event.origin !== 'null' || event.source !== iframe?.contentWindow
        || !isObject(data) || data.token !== token) return
      switch (data.type) {
        case 'dfy:request':
          if (isOutfit(data.id) && typeof data.request === 'number' && Number.isSafeInteger(data.request)) {
            void model(data.id, data.request)
          }
          break
        case 'dfy:cancel-model': {
          if (view !== 'studio' || !isOutfit(data.id)) break
          const slot = pending.get(data.id)
          if (slot && slot.request === data.request) slot.cancel.abort()
          break
        }
        case 'dfy:error': fail(); break
        case 'dfy:ready': {
          if (ready) break
          ready = true
          window.clearTimeout(timeout)
          setState('ready')
          fittingState()
          const active = document.activeElement
          const initial = iframe.closest('[data-dsh-whale-island]')?.querySelector('[data-island-back]')
          if (!latest.current.held && !document.hidden && document.hasFocus()
            && (active === document.body || active === initial || active === iframe)) {
            iframe.focus({ preventScroll: true })
          }
          focused = document.activeElement === iframe
          activity()
          break
        }
        case 'dfy:wear':
          if (isOutfit(data.outfit)) { lastOutfit = data.outfit; fittingState() }
          break
        case 'dfy:fitting':
          fitting = data.busy === true
          fittingState()
          break
        case 'dfy:back':
          if (!latest.current.held) {
            if (view === 'studio' && latest.current.expanded) latest.current.expand()
            else controller.back()
          }
          break
        case 'dfy:expand': if (ready && !latest.current.held) latest.current.expand(); break
        case 'dfy:save': {
          if (view !== 'game') break
          const before = store.getSnapshot().record
          if (store.update(data.record) && workspaceId && controller.journey.getSnapshot().trip?.workspaceId === workspaceId) {
            controller.journey.caught(before, store.getSnapshot().record)
          }
          break
        }
        case 'dfy:station-note': {
          if (view === 'game' && ready && observing) {
            controller.journey.remember(workspaceId, data.note, data.includeReport)
          }
          break
        }
        case 'dfy:location': {
          if (view === 'game' && ready && remembering && latest.current.held) {
            const location = parseIslandLocation(data.value)
            if (location) controller.position = location
          }
          break
        }
        case 'dfy:workbench': {
          if (view !== 'game' || !interactive()) break
          const intent = sceneRequest(data)
          if (intent) latest.current.workbench(intent)
          break
        }
        case 'dfy:focus': focused = data.active === true; activity(); break
        case 'dfy:observe': if (view === 'game') { observing = data.active === true; activity() }; break
        case 'dfy:copy': case 'dfy:draft': case 'dfy:extensions':
          if (interactive()) void action(data.type.slice(4), data)
          break
        case 'dfy:download':
          // A user-requested image or model can finish encoding after the frame loses focus.
          if (ready && !latest.current.held && !document.hidden) void action('download', data)
          break
      }
    }
    async function mount() {
      const res = await fetch(artUrl(view + '.html'), { signal: page.signal, cache: 'no-store', headers: islandHeaders })
      if (!res.ok) throw new Error('Scene unavailable')
      const html = await res.text()
      if (!current() || !iframe) return
      if (html.indexOf(marker) < 0 || html.indexOf(marker) !== html.lastIndexOf(marker)) throw new Error('Invalid scene')
      const config = JSON.stringify({ token, record: store.getSnapshot().record,
        held: latest.current.held || document.hidden || !document.hasFocus(),
        location: view === 'game' ? controller.position : undefined,
        dark: document.body.hasAttribute('data-ds-dark-theme'), locale: en ? 'en' : 'zh' }).replace(/</g, '\\u003c')
      iframe.srcdoc = html.replace(marker, () => config)
      if (view === 'game') controller.position = undefined
    }
    const options = { signal: page.signal }
    const timeout = window.setTimeout(fail, 22000)
    window.addEventListener('message', receive, options)
    window.addEventListener('blur', onFocusChange, options)
    window.addEventListener('focus', onFocusChange, options)
    document.addEventListener('visibilitychange', activity, options)
    sync.current = activity
    latest.current.preview(null)
    void mount().catch(fail)
    return () => {
      sync.current = undefined
      window.clearTimeout(timeout)
      stopWatching?.()
      page.abort()
    }
  }, [controller, view, en, retry, workspaceId])

  useEffect(() => { sync.current?.() }, [held, props.expanded, props.work, props.explore])

  return <div className={css.scene}>
    {state !== 'failed' && <iframe ref={frame} data-island-scene={view} data-ready={state === 'ready'}
      title={view === 'game' ? t('island.gameTitle') : t('island.studio')}
      sandbox="allow-scripts" referrerPolicy="no-referrer" />}
    {state === 'loading' && <div className={css.message} role="status">
      <span className={css.loader} />
      {view === 'game' ? t('island.preparing') : t('island.loadingActor')}
    </div>}
    {state === 'failed' && <div className={css.message} role="alert">
      <strong>{t('island.noGraphics')}</strong>
      <span>{t('island.fallback')}</span>
      <div className={css.row}>
        <button type="button" onClick={() => { props.asset.current = undefined; setState('loading'); setRetry(retry + 1) }}>{t('island.retry')}</button>
        <button type="button" className={css.primary} onClick={() => controller.open('guide')}>{t('island.guide')}</button>
      </div>
    </div>}
  </div>
}
