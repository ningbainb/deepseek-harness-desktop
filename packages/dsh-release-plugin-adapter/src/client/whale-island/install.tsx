import type { Context, MainPanelId, PropsLocale } from '../sdk-adapter.ts'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { NS } from '../locales.ts'
import { IslandStore } from './store.ts'
import { Journey } from './work-state.ts'
import type { IslandLocation } from '../../core/island.ts'
import { SessionActions } from './SessionActions.tsx'
import { installWaitTitle } from './session-attention.ts'
import { ReturnPath } from './return-path.ts'
import { trackComposer } from './return-to-chat.ts'
import { Companion } from './Companion.tsx'
import { IslandPanel } from './IslandPanel.tsx'
import { useWorkbench } from './use-workbench.ts'
import { WorkDialog } from './WorkDialog.tsx'
import type { View } from './model.ts'
import type { IslandController } from './controller.ts'

const PANEL = 'desktop-whale-island' as MainPanelId
const OPEN = 'dsh-open-whale-island'
const NAVIGATE = 'dsh-web-ui:surface-navigation'

export function installIsland(ctx: Context, onPanelChange: (active: boolean) => void) {
  const store = new IslandStore()
  ctx.effect(() => store.dispose, 'whale island: store')
  ctx.inject(['sessions', 'workspaces', 'uiSession'], scope => {
    scope.effect(() => installWaitTitle(scope), 'whale island: scoped waiting title')
  })
  ctx.inject(['layout'], scope => {
    const layout = scope.layout
    const selected = () => layout.panelInfo.getSnapshot().activePanelId
    const current = () => selected() === PANEL
    const history = trackComposer(scope)
    const journey = new Journey()
    const path = new ReturnPath()
    let origin: MainPanelId | null = null
    let chat: ReturnType<typeof history.capture> | undefined
    let wasActive = false
    const sync = () => {
      const isActive = current()
      if (wasActive === isActive) return
      wasActive = isActive
      if (!isActive) chat = undefined
      onPanelChange(isActive)
      if (isActive) document.dispatchEvent(new CustomEvent(NAVIGATE, { detail: { surface: PANEL } }))
    }
    const open = (view: View, location?: IslandLocation, saved?: ReturnType<typeof history.capture>) => {
      path.set()
      controller.position = view === 'game' ? location : undefined
      if (!current()) {
        origin = selected()
        chat = saved ?? history.capture()
        // A different desktop window may have written since the last workbench preview.
        if (store.getSnapshot().phase === 'ready') void store.load(true)
        layout.selectPanel(PANEL)
        sync()
      }
      store.show(view)
    }
    const back = () => {
      if (!current()) return
      const saved = chat
      const target = origin && scope.slots.entries('main').some(entry => entry.options.key === origin) ? origin : null
      layout.selectPanel(target)
      sync()
      if (!target) saved?.restore(layout.beginNavigation())
    }
    const controller: IslandController = {
      ctx: scope, store, journey, open, back, current,
      returnToIsland(sessionId) {
        if (store.getSnapshot().view === 'game') path.set({ sessionId, location: controller.position })
      },
      revealBoard() {
        if (!current()) return
        layout.selectPanel(null)
        sync()
      },
      append(text) {
        if (!current() || !chat?.append(text)) return false
        if (chat.sessionId) controller.returnToIsland(chat.sessionId)
        origin = null
        back()
        return true
      },
    }
    function ReturnButton({ sessionId, t }: PropsLocale<typeof NS> & { sessionId: string }) {
      return <SessionActions ctx={scope} sessionId={sessionId} t={t} path={path} history={history}
        resume={target => { if (!current()) open('game', target.location) }} />
    }
    // The pet can show the trusted task and session picker over the current page.
    // Mount watches only on demand. Never mount a scene or read a game save here.
    function QuickWork({ t, quick }: PropsLocale<typeof NS> & { quick: IslandController }) {
      const work = useWorkbench(quick, false)
      useLayoutEffect(() => {
        const syncPanel = () => { if (!quick.current()) quick.back() }
        const stop = layout.panelInfo.subscribe(syncPanel)
        syncPanel()
        return stop
      }, [quick])
      if (!work.connected) return null
      return <WorkDialog work={{ ...work, close: quick.back }} t={t}
        initial={{ action: work.signals.waiting || (!work.trip && (work.signals.running || !work.board)) ? 'sessions' : 'focus' }} />
    }
    function Overlay(props: PropsLocale<typeof NS>) {
      const { record, companion } = useSyncExternalStore(store.subscribe, store.getSnapshot)
      const [quick, setQuick] = useState<IslandController>()
      const workbench = () => {
        if (quick || current()) return
        const panel = selected()
        const saved = history.capture()
        const visible = () => selected() === panel
        const close = () => setQuick(undefined)
        setQuick({
          ctx: scope, store, journey, overlay: true, current: visible,
          back() {
            close()
            if (!panel && visible() && saved.hasSelection) saved.restore(layout.beginNavigation())
          },
          revealBoard: close,
          open(view) {
            close()
            if (visible()) open(view, undefined, saved)
          },
          returnToIsland(sessionId) {
            close()
            const from = saved.origin
            if (panel) return
            if (saved.sessionId === sessionId) {
              saved.restore(layout.beginNavigation())
              return
            }
            if (!from) return
            const prior = path.getSnapshot()
            const carry = prior?.sessionId === from.id && (!prior.chat || prior.chat.workspaceId === from.workspaceId)
            if (carry && prior.chat?.id === sessionId) {
              path.set()
              history.resume(sessionId, prior.chat.workspaceId, prior.chat.view, layout.beginNavigation())
            } else {
              path.set(carry ? { ...prior, sessionId } : { sessionId, chat: from })
            }
          },
          append(text) {
            if (!visible() || !saved.append(text)) return false
            close()
            if (panel) layout.selectPanel(null)
            saved.restore(layout.beginNavigation())
            return true
          },
        })
      }
      return <>
        <Companion record={record} t={props.t} active={companion} open={open} workbench={workbench} />
        {quick && <QuickWork {...props} quick={quick} />}
      </>
    }
    function Main({ t }: PropsLocale<typeof NS>) {
      return <IslandPanel controller={controller} en={t('island.language') === 'en'} t={t} />
    }
    scope.effect(() => {
      const unsubscribe = layout.panelInfo.subscribe(sync)
      const onSurface = (event: Event) => {
        if (!current()) return
        const detail = (event as CustomEvent).detail
        if (event.type === NAVIGATE ? typeof detail?.surface === 'string' && detail.surface !== PANEL
          : detail === 'taskboard' || detail === 'ssh') controller.revealBoard()
      }
      document.addEventListener(NAVIGATE, onSurface)
      document.addEventListener('dsh-panel-activate', onSurface)
      sync()
      return () => {
        document.removeEventListener(NAVIGATE, onSurface)
        document.removeEventListener('dsh-panel-activate', onSurface)
        unsubscribe()
        history.dispose()
        journey.dispose()
        path.dispose()
        if (wasActive) onPanelChange(false)
      }
    }, 'whale island: follow panel')
    scope.slots.inject('conversation.hero.options', () => scope.slots.register({
      name: 'conversation.hero.options', id: 'whale-return-hero', locale: NS, order: 87,
    }, ReturnButton))
    scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions', id: 'whale-return-chat', locale: NS, order: -13,
    }, ReturnButton))
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'desktop-whale-companion', locale: NS,
    }, Overlay))
    scope.slots.inject('main', () => {
      const cleanup = scope.slots.register({ name: 'main', key: PANEL, locale: NS }, Main)
      const navigate = (event: Event) => {
        const view = (event as CustomEvent<unknown>).detail
        if (view === 'game' || view === 'guide' || view === 'studio') open(view)
      }
      const accompany = (event: Event) => {
        const id = (event as CustomEvent<{ taskId?: unknown }>).detail?.taskId
        if (!event.cancelable || event.defaultPrevented || typeof id !== 'string' || !id || id.length > 512) return
        // Resolve this opaque key against the current workspace when the user opens the picker.
        // Opening a task preview should never load the 3D engine or mutate the task.
        if (!current()) open('guide')
        if (!current()) return
        journey.invite(id)
        event.preventDefault()
      }
      window.addEventListener('dsh-whale-companion-task', accompany)
      window.addEventListener(OPEN, navigate)
      document.documentElement.dataset.dshWhaleIslandReady = 'true'
      return () => {
        delete document.documentElement.dataset.dshWhaleIslandReady
        window.removeEventListener('dsh-whale-companion-task', accompany)
        window.removeEventListener(OPEN, navigate)
        cleanup()
      }
    })
    scope.inject(['commandUi'], commands => {
      const t = commands.locale.bind(NS)
      commands.effect(() => commands.commandUi.register({
        name: 'whale', label: () => t('whale'), available: () => true,
        ui: { kind: 'action', run: () => open('guide') },
      }), 'whale island: command')
    })
  })
  return store
}
