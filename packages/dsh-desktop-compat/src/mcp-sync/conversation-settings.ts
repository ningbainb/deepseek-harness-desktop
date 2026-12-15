import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { includeConversationTools } from '../conversation-tool-registry.ts'
import { approveOnce, localConversationOwner, requireLocalOwner } from './authorization.ts'

const TOOL = 'desktop_conversation_settings'
const fields = {
  chatLinkOpening: {
    namespace: 'ui-chat', field: 'linkOpening', values: ['sidebar', 'new-tab'],
    en: 'Open links from conversations', zh: '打开对话链接',
  },
  petVisibility: {
    namespace: 'pet', field: 'visible', values: [true, false],
    en: 'Desktop pet visibility', zh: '桌面宠物可见性',
  },
} as const

type Setting = keyof typeof fields
type Value = typeof fields[Setting]['values'][number]
type SettingView = { ns: string; revision: number; value: unknown }
// Public dsh-settings describe/mutate seam. The Desktop compatibility plugin
// can be loaded without a settings provider in a minimal SDK composition.
type SettingsForms = {
  readonly writable: boolean
  readonly documentPath: string
  describe(options: { redactSecrets: true }): SettingView[]
  mutate(namespace: string, ops: readonly { op: 'set'; path: readonly string[]; value: Value }[], revision: number): Promise<void>
}

const values = { oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['sidebar', 'new-tab'] }] } as const
const settings = ['chatLinkOpening', 'petVisibility'] as const

function service(ctx: Context): SettingsForms | undefined {
  return ctx.get('settings' as never, false) as SettingsForms | undefined
}

function isSetting(value: unknown): value is Setting {
  return typeof value === 'string' && Object.hasOwn(fields, value)
}

function validValue(setting: Setting, value: unknown): value is Value {
  return (fields[setting].values as readonly unknown[]).includes(value)
}

function read(forms: SettingsForms, setting: Setting): { value: Value; revision: number } {
  const { namespace, field } = fields[setting]
  let view: SettingView | undefined
  try { view = forms.describe({ redactSecrets: true }).find(item => item.ns === namespace) }
  catch { throw new Error('This Desktop setting is unavailable in the active profile.') }
  const current = view?.value
  const property = current !== null && typeof current === 'object' ? Object.getOwnPropertyDescriptor(current, field)?.value : undefined
  if (!view || !Number.isSafeInteger(view.revision) || !validValue(setting, property)) {
    throw new Error('This Desktop setting is unavailable in the active profile.')
  }
  return { value: property, revision: view.revision }
}

const formattedValue = (value: Value, locale: 'en' | 'zh') => {
  const labels = {
    true: { en: 'show', zh: '显示' },
    false: { en: 'hide', zh: '隐藏' },
    sidebar: { en: 'in the sidebar', zh: '在侧边栏' },
    'new-tab': { en: 'in the system browser', zh: '在系统浏览器' },
  }
  return labels[String(value) as keyof typeof labels][locale]
}

export function createConversationSettingsTool(ctx: Context) {
  return defineTool({
    name: TOOL,
    description: 'Only when asked, read the Desktop profile preference for opening chat links or showing the desktop pet. A change requires one-time user approval and affects the active Desktop profile.',
    parameters: {
      action: { type: 'string', enum: ['read', 'set'], required: true },
      setting: { type: 'string', enum: settings, required: true },
      value: values,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        setting: { type: 'string', enum: settings, required: true }, value: { ...values, required: true },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: ({ action }) => ({ card: 'generic', title: action === 'read' ? 'Read Desktop preference' : 'Change Desktop preference' }),
    async execute(input, exec) {
      requireLocalOwner(ctx, exec)
      const { setting, action, value } = input
      if (!isSetting(setting) || !['read', 'set'].includes(action)
        || Object.keys(input).some(key => !['setting', 'action', 'value'].includes(key))) {
        throw new Error('Select a supported Desktop setting and action.')
      }
      const forms = service(ctx)
      if (!forms) throw new Error('Desktop settings are unavailable.')
      const current = read(forms, setting)
      if (action === 'read') return { setting, value: current.value }
      if (!validValue(setting, value)) throw new Error('Select a supported value for this Desktop setting.')
      if (!forms.writable) throw new Error('The active Desktop profile is read-only.')
      if (current.value === value) return { setting, value }
      const documentPath = forms.documentPath
      if (!documentPath) throw new Error('The active Desktop profile is unavailable.')
      const field = fields[setting]
      await approveOnce(ctx, exec, TOOL,
        'Change the active Desktop profile?\n' + field.en + '\n' + formattedValue(current.value, 'en') + ' => ' + formattedValue(value, 'en'),
        '要更改当前桌面配置吗？\n' + field.zh + '\n' + formattedValue(current.value, 'zh') + ' 改为 ' + formattedValue(value, 'zh'))
      // Cordis supplies a fresh caller-bound proxy on every service read.
      const activeForms = service(ctx)
      if (activeForms?.documentPath !== documentPath || !activeForms.writable) {
        throw new Error('The setting changed while approval was open.')
      }
      const latest = read(activeForms, setting)
      if (latest.revision !== current.revision || latest.value !== current.value) {
        throw new Error('The setting changed while approval was open.')
      }
      try {
        await activeForms.mutate(field.namespace, [{ op: 'set', path: [field.field], value }], current.revision)
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'SETTINGS_CONFLICT') throw new Error('The setting changed while approval was open.')
        throw new Error('The Desktop setting could not be saved.')
      }
      const confirmed = read(activeForms, setting)
      return { setting, value: confirmed.value }
    },
  })
}

export function registerConversationSettingsTool(ctx: Context): () => void {
  return includeConversationTools(ctx, [createConversationSettingsTool(ctx)], agent => Boolean(localConversationOwner(ctx, agent)))
}
