type FieldKind = 'text' | 'choice' | 'checkbox' | 'radio'
export interface FieldRequest { kind: FieldKind; label: string; value?: string }

const delimiters = /"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|『([^』\n]*)』|'([^'\n]*)'/gu
const roleWords = /^(?:the\s+)?(?:field|textbox|dropdown|checkbox|radio button)\s+(?:named|called|labe(?:l)?led)\s+|\s+(?:field|textbox|text box|dropdown|drop-down|combo box|combobox|checkbox|check box|switch|radio button)$|^(?:名为|标为)|(?:输入框|文本框|下拉(?:列表|框|菜单)|复选框|勾选框|开关|单选(?:按钮|项))$/giu

/** Extract the label and value separately. Quoted text stays opaque to directional words. */
export function fieldRequest(goal: string): FieldRequest | undefined {
  if (!/^(?:please\s+|请)?(?:type|enter|fill|set|select|choose|check|uncheck|toggle|turn |在|向|往|将|把|勾选|取消勾选|切换|选中)/iu.test(goal.trim()) || goal.includes('\u0001')) return
  const values: string[] = []
  const command = goal.trim().replace(delimiters, (_match, ...groups: string[]) => {
    const value = groups.slice(0, 5).find(group => group !== undefined)!
    values.push(value)
    return '\u0001' + (values.length - 1) + '\u0001'
  }).replace(/^(?:please\s+|请)/iu, '').split(/\s+(?:(?:and|then)\s+)+(?:verify|confirm|check|make sure)\b|[,，;；]\s*(?:然后)?(?:确认|检查|验证|看看)/iu, 1)[0]!
    .replace(/[。.!！]\s*$/u, '').trim()
  function decode(value: string) {
    return value.trim().replace(/\u0001(\d+)\u0001/gu, (_match, index) => values[Number(index)]!)
  }
  function make(kind: FieldKind, label: string, value?: string): FieldRequest | undefined {
    const name = decode(label.replace(/^the\s+/iu, '').replace(roleWords, '').trim())
    if (!name || name.length > 240) return
    return { kind, label: name.normalize('NFKC').toLowerCase(), value: value === undefined ? undefined : decode(value) }
  }
  let match = /^(?:type|enter)\s+(.+?)\s+(?:into|in|to)\s+(.+)$/iu.exec(command)
  if (match) return make('text', match[2]!, match[1]!)
  match = /^(?:fill(?: in)?|set)\s+(.+?)\s+(?:with|to)\s+(.+)$/iu.exec(command)
  if (match && (!/^set /iu.test(command) || /\u0001|\b(?:textbox|dropdown|drop-down|combobox|field)\b/iu.test(match[1]!))) {
    return make(/\b(?:dropdown|drop-down|combobox)\b/iu.test(match[1]!) ? 'choice' : 'text', match[1]!, match[2]!)
  }
  match = /^(?:select|choose)\s+(.+?)\s+(from|in)\s+(.+)$/iu.exec(command)
  if (match && (match[2]!.toLowerCase() === 'from' || /\b(?:dropdown|drop-down|combobox)\b/iu.test(match[3]!))) return make('choice', match[3]!, match[1]!)
  match = /^(?:在|向|往)(.+?)(?:中|里)?(?:输入(?!框)|填写|填入|写入|键入)(.+)$/u.exec(command)
  if (match) return make('text', match[1]!, match[2]!)
  match = /^(?:将|把)(.+?)(?:填入|输入到|写入)(.+)$/u.exec(command)
  if (match) return make('text', match[2]!, match[1]!)
  match = /^在(.+?下拉(?:列表|框|菜单))(?:中|里)?(?:选择|选中)(.+)$/u.exec(command)
  if (match) return make('choice', match[1]!, match[2]!)
  match = /^(?:select|choose)\s+(.+\s+radio button)$/iu.exec(command) ?? /^选中(.+单选(?:按钮|项))$/u.exec(command)
  if (match) return make('radio', match[1]!, 'true')
  match = /^(check|uncheck|toggle|turn on|turn off)\s+(.+)$/iu.exec(command) ?? /^(取消勾选|勾选|切换)(.+)$/u.exec(command)
  if (match && (/\u0001|\b(?:checkbox|check box|switch)\b|复选框|开关/u.test(match[2]!.toLowerCase()) || /^(?:勾选|取消勾选)$/u.test(match[1]!))) {
    const verb = match[1]!.toLowerCase()
    return make('checkbox', match[2]!, /^(uncheck|turn off|取消勾选)$/u.test(verb) ? 'false' : /^(toggle|切换)$/u.test(verb) ? undefined : 'true')
  }
}

const roles: Record<FieldKind, RegExp> = {
  text: /^(?:edit|textbox|input|textarea|searchbox)$/iu,
  choice: /^(?:combobox|listbox|select)$/iu,
  checkbox: /^(?:checkbox|checkbutton|switch|menuitemcheckbox)$/iu,
  radio: /^(?:radio(?:button)?|menuitemradio)$/iu,
}

// Only audited target-bearing schemas participate in field writes. Unknown fields can
// change the destination (for example a new coordinate mode) and need a fresh adapter.
const parameters: Record<string, readonly string[]> = {
  browser_type: ['element', 'target', 'text', 'submit', 'slowly'],
  browser_select_option: ['element', 'target', 'values'],
  browser_fill_form: ['fields'],
  browser_click: ['element', 'target', 'doubleClick', 'button', 'modifiers'],
  type_text: ['pid', 'window_id', 'element_index', 'snapshot_id', 'session', 'scope', 'target', 'delivery_mode', 'text', 'delay_ms'],
  set_value: ['pid', 'window_id', 'element_index', 'snapshot_id', 'session', 'value'],
}
const formFieldKeys = ['element', 'name', 'type', 'target', 'value']

export function matchesField(request: FieldRequest, row: string): boolean {
  const visible = /^([\w-]+)(?::\s*(.*)|\s+"((?:\\.|[^"\\])*)")/u.exec(row)
  if (!visible || !roles[request.kind].test(visible[1]!)) return false
  const label = (visible[2] ?? visible[3] ?? '').replace(/\\(["\\])/gu, '$1').normalize('NFKC').trim().toLowerCase()
  return label === request.label
}

/** Verify the fields of a grounded mutation against the instruction before any native action. */
export function permitsField(request: FieldRequest, method: string, args: Record<string, unknown>): boolean {
  const allowed = parameters[method]
  if (allowed && !Object.keys(args).every(key => allowed.includes(key))) return false
  if (method === 'browser_fill_form') {
    if (!Array.isArray(args.fields) || args.fields.length !== 1) return false
    const item = args.fields[0]
    const type = { text: 'textbox', choice: 'combobox', checkbox: 'checkbox', radio: 'radio' }[request.kind]
    return item?.type === type && item?.value === request.value && typeof item.value === 'string'
      && Object.keys(item).every(key => formFieldKeys.includes(key))
  }
  if (request.kind === 'text') {
    if (method === 'browser_type' || method === 'type_text') return args.text === request.value && args.submit !== true
    return (method === 'set_value' || method === 'fill') && args.value === request.value
  }
  if (request.kind === 'choice') {
    if (method === 'browser_select_option') return Array.isArray(args.values) && args.values.length === 1 && args.values[0] === request.value
    return (method === 'set_value' || method === 'fill') && args.value === request.value
  }
  return (method === 'click' || method === 'browser_click') && args.doubleClick !== true
    && (args.count === undefined || args.count === 1) && (args.button === undefined || args.button === 'left')
    && args.modifier === undefined && (!Array.isArray(args.modifiers) || args.modifiers.length === 0)
}
