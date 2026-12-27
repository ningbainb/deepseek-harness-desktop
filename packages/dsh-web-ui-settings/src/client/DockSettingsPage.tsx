import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import type { DesktopPalette } from './desktop-appearance.ts'
import type { PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { GrowthSummaryWithShortcut } from './growth-shortcut.tsx'
import { SettingsPanel } from './SafePluginBoundary.tsx'
import { BrowserComponentCard } from './BrowserComponentCard.tsx'
import { AgentTeamSettingsCard } from './AgentTeamSettingsCard.tsx'
import { PromptCustomizerSettingsCard } from './PromptCustomizerSettingsCard.tsx'
import { ControlCenterSettingsCard } from './ControlCenterSettingsCard.tsx'
import css from './dock-settings.module.css'
import { DockPluginOptions } from './DockPluginOptions.tsx'
import type { PluginOptionsDirectory } from './plugin-options-directory.ts'

export const DOCK_SETTINGS = ['control-center', 'shared-browser', 'agent-team', 'win-control', 'fast-ops', 'im-hub', 'relay', 'value-mode', 'prompt-customizer', 'personal-prompt', 'memory', 'particle-theme', 'describe-image', 'appearance', 'models', 'usage', 'sessions', 'plugin-options', 'skill-market'] as const
export type DockSetting = typeof DOCK_SETTINGS[number]

export const DOCK_SECTIONS = { appearance: 'skin-center', models: 'models', usage: 'dsh-usage', sessions: 'archived-sessions', 'skill-market': 'agent-plugin-workspace' } as const
function sectionFor(id: DockSetting): string | undefined { return DOCK_SECTIONS[id as keyof typeof DOCK_SECTIONS] }

export function isDockSetting(value: unknown): value is DockSetting {
  return typeof value === 'string' && DOCK_SETTINGS.includes(value as DockSetting)
}

/** Preserve old Dock links while presenting one combined model destination. */
export function canonicalDockSetting(value: DockSetting): DockSetting {
  return value === 'relay' ? 'models' : value
}

export function dockSettingFromUrl(): DockSetting | undefined {
  if (typeof window === 'undefined') return undefined
  const value = new URLSearchParams(window.location.search).get('desktop-dock-setting')
  return isDockSetting(value) ? canonicalDockSetting(value) : undefined
}

interface DockSelection {
  selected: DockSetting
  plugin: string
  theme: 'dark' | 'light'
}

const selectionStorageKey = 'dsh.desktop.dock.selection'

function readDockSelection(): DockSelection {
  const opening = dockSettingFromUrl()
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(selectionStorageKey) ?? 'null')
    const navigation = window.performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined
    if (opening && saved?.href === window.location.href
      && (saved.timeOrigin === window.performance.timeOrigin || navigation?.type === 'reload')
      && isDockSetting(saved.selected) && typeof saved.plugin === 'string' && (saved.theme === 'light' || saved.theme === 'dark')) {
      return { selected: canonicalDockSetting(saved.selected), plugin: saved.plugin, theme: saved.theme }
    }
  } catch {
    // A storage policy or a malformed value should still allow the opening link to work.
  }
  const params = new URLSearchParams(window.location.search)
  return {
    selected: opening ?? 'value-mode',
    plugin: params.get('desktop-dock-plugin') ?? '',
    theme: params.get('desktop-dock-theme') === 'dark' ? 'dark' : 'light',
  }
}

/** Dedicated runtime document in the Dock; all forms keep their official slot bindings. */
export function DockSettingsPage({ renderSlot, t, pluginOptions }: PropsRenderSlots<'web-ui.plugin.item' | 'settings.section' | 'plugins.row.config' | 'desktop.usage.delegated-cost'> & PropsLocale<'web-ui-plugins'> & { pluginOptions?: PluginOptionsDirectory }) {
  const [selection, setSelection] = useState(readDockSelection)
  const { selected, plugin, theme } = selection
  const [visited, setVisited] = useState<DockSetting[]>([selected])
  const [palette, setPalette] = useState<DesktopPalette | null>(null)
  useLayoutEffect(() => {
    const root = document.documentElement
    const previousTheme = root.getAttribute('data-dsh-desktop-theme')
    const previousDark = document.body.getAttribute('data-ds-dark-theme')
    const previousScheme = root.style.colorScheme
    const sync = () => {
      if (root.getAttribute('data-dsh-desktop-theme') !== theme) root.setAttribute('data-dsh-desktop-theme', theme)
      if (root.style.colorScheme !== theme) root.style.colorScheme = theme
      if (document.body.hasAttribute('data-ds-dark-theme') !== (theme === 'dark')) {
        document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark')
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['style', 'data-dsh-desktop-theme'] })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    sync()
    return () => {
      observer.disconnect()
      if (previousTheme === null) root.removeAttribute('data-dsh-desktop-theme')
      else root.setAttribute('data-dsh-desktop-theme', previousTheme)
      if (previousDark === null) document.body.removeAttribute('data-ds-dark-theme')
      else document.body.setAttribute('data-ds-dark-theme', previousDark)
      root.style.colorScheme = previousScheme
    }
  }, [theme])
  // Preserve the active form across a Host reload. A History API mutation
  // would emit a frame navigation even when it keeps the same URL.
  useLayoutEffect(() => {
    if (!dockSettingFromUrl()) return
    try {
      window.sessionStorage.setItem(selectionStorageKey, JSON.stringify({
        href: window.location.href, timeOrigin: window.performance.timeOrigin, ...selection,
      }))
    } catch {
      // The mounted React state still owns tab selection when storage is unavailable.
    }
  }, [selection])
  const navigateTo = (next: DockSetting) => {
    const canonical = canonicalDockSetting(next)
    setSelection(current => current.selected === canonical ? current : { ...current, selected: canonical })
    setVisited(previous => previous.includes(canonical) ? previous : [...previous, canonical])
  }
  useEffect(() => {
    const navigate = (event: Event) => {
      const next = (event as CustomEvent).detail
      if (!isDockSetting(next)) return
      navigateTo(next)
    }
    window.addEventListener('dsh:dock-setting', navigate)
    const syncPlugin = (event: Event) => {
      const value = (event as CustomEvent).detail
      if (typeof value === 'string') setSelection(current => current.plugin === value ? current : { ...current, plugin: value })
    }
    window.addEventListener('dsh:dock-plugin', syncPlugin)
    const syncTheme = (event: Event) => {
      const theme = (event as CustomEvent).detail === 'dark' ? 'dark' : 'light'
      setSelection(current => current.theme === theme ? current : { ...current, theme })
      setPalette(null)
    }
    window.addEventListener('dsh:dock-theme', syncTheme)
    const syncPalette = (event: Event) => setPalette((event as CustomEvent<DesktopPalette | null>).detail)
    window.addEventListener('dsh:dock-palette', syncPalette)
    return () => {
      window.removeEventListener('dsh:dock-setting', navigate)
      window.removeEventListener('dsh:dock-plugin', syncPlugin)
      window.removeEventListener('dsh:dock-theme', syncTheme)
      window.removeEventListener('dsh:dock-palette', syncPalette)
    }
  }, [])
  useEffect(() => {
    if (selected !== 'describe-image') return
    const section = document.getElementById('dock-form-describe-image')
    if (!section) return
    let opened = false
    const reveal = () => {
      if (opened) return
      const button = section.querySelector('li button[aria-expanded="false"]')
      if (!(button instanceof HTMLButtonElement)) return
      opened = true
      observer.disconnect()
      button.click()
    }
    // The upstream alpha card deliberately starts collapsed in the ordinary
    // plugin list. The dedicated Desktop page has already selected this one
    // card, so reveal it once without changing the upstream plugin package.
    const observer = new MutationObserver(reveal)
    observer.observe(section, { childList: true, subtree: true })
    reveal()
    return () => observer.disconnect()
  }, [selected])
  const personal = selected === 'personal-prompt' || selected === 'memory'
  const sectionTitles = { appearance: 'dockSkins', models: 'dockModelCapabilities', usage: 'dockUsage', sessions: 'dockSessions', 'plugin-options': 'dockPluginOptions', 'skill-market': 'dockSkillMarket' } as const
  const sectionTitle = sectionTitles[selected as keyof typeof sectionTitles]
  const paletteStyle = palette ? {
    '--dsw-alias-bg-layer-1': palette.background, '--dsw-alias-bg-layer-2': palette.background, '--dsw-alias-bg-layer-3': palette.background,
    '--dsw-alias-label-primary': palette.foreground, '--dsw-alias-label-secondary': palette.foreground,
    '--dsw-alias-brand-primary': palette.accent, '--dsw-alias-border-l2': palette.border,
  } as CSSProperties : undefined
  return <main className={css.page} style={paletteStyle} data-theme={theme} data-dsh-dock-settings={selected}>
    <p className={css.breadcrumb}>{selected === 'value-mode' || selected === 'prompt-customizer' ? '设置 / 模型 / 高级' : selected === 'plugin-options' ? '插件' : selected === 'skill-market' ? '技能中心' : selected === 'shared-browser' || selected === 'agent-team' || selected === 'control-center' || selected === 'win-control' || selected === 'fast-ops' || selected === 'im-hub' ? '更多工具' : t(selected === 'particle-theme' || selected === 'appearance' ? 'dockDesktopGroup' : 'dockAiGroup')}{!personal && selected !== 'value-mode' && selected !== 'prompt-customizer' && <> / {selected === 'shared-browser' ? '共享浏览器' : selected === 'agent-team' ? '团队功能开关' : selected === 'control-center' ? t('controlLabel') : selected === 'win-control' ? 'Windows 桌面操控' : selected === 'fast-ops' ? '代码加速 (nbfast)' : selected === 'im-hub' ? 'IM 远程通道中心' : t(sectionTitle ?? (selected === 'particle-theme' ? 'dockAppearance' : 'dockVision'))}</>}</p>
    {personal && <>
      <h1 className={css.heading}>{t('dockPersonal')}</h1>
      <div className={css.tabs} role="tablist" aria-label={t('dockPersonal')}>
        {(['personal-prompt', 'memory'] as const).map(id => <button key={id} id={`${id}-tab`} type="button" role="tab" aria-selected={selected === id} aria-controls={`dock-form-${id}`} tabIndex={selected === id ? 0 : -1} onClick={() => navigateTo(id)} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 'personal-prompt' : event.key === 'End' ? 'memory' : selected === 'memory' ? 'personal-prompt' : 'memory'
          navigateTo(next)
          document.getElementById(`${next}-tab`)?.focus()
        }}>{id === 'personal-prompt' ? t('dockResponsePreferences') : t('dockMemory')}</button>)}
      </div>
      <GrowthSummaryWithShortcut t={t} />
    </>}
    {selected === 'value-mode' && <div className={css.collaborationIntro}>
      <h1 className={css.heading}>模型高级：性价比模式</h1>
      <details className={css.disclosure} data-dock-page-details>
        <summary>{t('dockDetails')}</summary>
        <p>性价比模式负责主控、执行模型分工与成本控制，保留已保存的模型 ID 和配置。</p>
        <p>团队成员、任务与协作操作位于会话中；团队功能开关位于更多工具。</p>
      </details>
    </div>}
    {selected === 'models' && <details className={css.modelDiscoveryHint} data-dock-connection-details><summary>{t('dockConnectionDetails')}</summary><p>bai 登录或填写 Key 后会自动同步可用模型，模型 ID 就是显示名称。其他自定义供应商可在提供方卡片中填写端点后使用“获取可用模型”；显示名称可留空，默认使用模型 ID。</p></details>}
    {visited.map(id => <section key={id} id={`dock-form-${id}`} hidden={id !== selected} className={css.content} role={id === 'memory' || id === 'personal-prompt' ? 'tabpanel' : undefined} aria-labelledby={id === 'memory' || id === 'personal-prompt' ? `${id}-tab` : undefined}>
      {id === 'usage' && id === selected && <SettingsPanel id="delegated-cost" t={t}>
        {() => renderSlot('desktop.usage.delegated-cost', {})}
      </SettingsPanel>}
      {id === 'models' && <SettingsPanel id="relay" t={t}>
        {() => renderSlot('web-ui.plugin.item', {}, { only: 'relay', fallback: <p role="status">{t('dockSettingUnavailable')}</p> })}
      </SettingsPanel>}
      {id === 'value-mode' && <SettingsPanel id="prompt-customizer" t={t}><PromptCustomizerSettingsCard /></SettingsPanel>}
      <SettingsPanel id={id} t={t}>{() => {
        if (id === 'shared-browser') return <BrowserComponentCard active={id === selected} />
        if (id === 'control-center') return <ControlCenterSettingsCard intro={t('controlIntro')} />
        if (id === 'agent-team') return <AgentTeamSettingsCard detailsLabel={t('dockDetails')} cautionLabel={t('dockAgentTeamCaution')} />
        if (id === 'prompt-customizer') return <PromptCustomizerSettingsCard />
        if (id === 'plugin-options') return <DockPluginOptions directory={pluginOptions} plugin={plugin} renderSlot={renderSlot} t={t} />
        const section = sectionFor(id)
        const missing = <p role="status">{t('dockSettingUnavailable')}</p>
        if (!section) return renderSlot('web-ui.plugin.item', {}, { only: id, fallback: missing })
        const fallback = id === 'appearance' ? <SettingsPanel id="skins" t={t}>
          {() => renderSlot('web-ui.plugin.item', {}, { only: 'skins', fallback: missing })}
        </SettingsPanel> : missing
        return renderSlot('settings.section', { close: () => {} }, { only: section, fallback })
      }}</SettingsPanel>
    </section>)}
  </main>
}
