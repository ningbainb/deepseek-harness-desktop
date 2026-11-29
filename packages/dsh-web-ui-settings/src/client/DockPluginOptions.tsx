import { useEffect, useState } from 'react'
import type { PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import { SafePluginBoundary } from './SafePluginBoundary.tsx'
import { nativePluginSettingsSection, type PluginOptionsDirectory } from './plugin-options-directory.ts'
import type { SchemaPage } from './plugin-schema-options.ts'
import css from './dock-settings.module.css'

export type { PluginOptionsDirectory } from './plugin-options-directory.ts'

export function pluginOptionsKeys(keys: readonly string[], plugin?: string): string[] {
  return [...new Set(keys.filter(key => typeof key === 'string' && key.includes('#') && (!plugin || key.startsWith(`${plugin}#`))))].sort()
}

export function DockPluginOptions({ directory, plugin, renderSlot, t }: {
  directory?: PluginOptionsDirectory
  plugin?: string
} & PropsRenderSlots<'plugins.row.config' | 'settings.section'> & PropsLocale<'web-ui-plugins'>) {
  const [keys, setKeys] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const [visited, setVisited] = useState<string[]>([])
  useEffect(() => {
    const update = () => setKeys(pluginOptionsKeys(directory?.keys() ?? [], plugin))
    update()
    return directory?.subscribe(update)
  }, [directory, plugin])
  const active = keys.includes(selected) ? selected : keys[0]
  const label = (key: string) => {
    const section = nativePluginSettingsSection(key)
    return section === 'prompt-pilot' ? t('pluginOptionsPrompt') : section === 'dsh-builtin-browser'
      ? t('pluginOptionsBrowser') : section === 'release-plugin-adapter' ? t('pluginOptionsExtensions') : key
  }
  useEffect(() => {
    if (active) setVisited(previous => previous.includes(active) ? previous : [...previous, active])
  }, [active])
  return <div>
    <h1 className={css.heading}>{t('dockPluginOptions')}</h1>
    {plugin && <p>{plugin}</p>}
    <p>{t('pluginOptionsDescription')}</p>
    {!active ? <p role="status">{t('pluginOptionsUnavailable')}</p> : <>
      <label>{t('pluginOptionsEntry')} <select value={active} onChange={event => setSelected(event.target.value)}>
        {keys.map(key => <option key={key} value={key}>{label(key)}</option>)}
      </select></label>
      {visited.filter(key => keys.includes(key)).map(key => <section key={key} hidden={key !== active} data-dsh-plugin-options={key}>
        <SafePluginBoundary pluginName={key} fallback={<p role="alert">{t('dockSettingUnavailable')}</p>}>
          {key.includes('#schema:') && directory?.schema?.(key)
            ? <SchemaOptions page={directory.schema(key)} t={t} />
            : nativePluginSettingsSection(key)
            ? renderSlot('settings.section', { close: () => {} }, { only: nativePluginSettingsSection(key), fallback: <p role="status">{t('pluginOptionsUnavailable')}</p> })
            : renderSlot('plugins.row.config', { view: 'page' }, { entryKey: key, fallback: <p role="status">{t('pluginOptionsUnavailable')}</p> })}
        </SafePluginBoundary>
      </section>)}
    </>}
  </div>
}

function SchemaOptions({ page, t }: { page?: SchemaPage } & PropsLocale<'web-ui-plugins'>) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!page) return <p role="status">{t('pluginOptionsUnavailable')}</p>
  return <fieldset disabled={busy || !page.writable}>
    <legend>{t('pluginSchemaSettings')}</legend>
    {page.fields.map(field => <label key={field.name} className={css.schemaField}>
      <input type="checkbox" checked={field.value} onChange={async event => {
        const next = event.currentTarget.checked
        setBusy(true)
        try { setFailed(!await page.set(field.name, next)) }
        catch { setFailed(true) } finally { setBusy(false) }
      }} /> {field.name}
    </label>)}
    {page.partial && <p>{t('pluginSchemaPartial')}</p>}
    {failed && <p role="alert">{t('pluginSchemaRefused')}</p>}
  </fieldset>
}
