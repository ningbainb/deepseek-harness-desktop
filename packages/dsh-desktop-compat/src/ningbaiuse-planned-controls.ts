const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim()
// In mixed Chinese UI requests a Latin label can touch Han text without a space.
const adjoiningWord = /^(?!\p{Script=Han})[\p{L}\p{N}_]/u

function containsName(text: string, term: string): boolean {
  if (!term) return false
  let offset = -1
  while ((offset = text.indexOf(term, offset + 1)) >= 0) {
    if (/\p{Script=Han}/u.test(term) || (!adjoiningWord.test(text[offset - 1] ?? '') && !adjoiningWord.test(text[offset + term.length] ?? ''))) return true
  }
  return false
}

/** Constraints from the admitted request. Native accessibility rows provide every locator. */
export function plannedControls(goal: string) {
  const request = normalize(goal)
  const protectedNames = Array.from(request.matchAll(/\b(?:leave|keep)\s+(?:the\s+)?([^,.;!?\n]{1,80}?)\s+(?:untouched|unchanged|alone|intact|as is|as (?:it|they) (?:is|was|are|were))\b|(?:(?:不要|别)(?:改动|修改|改|动|碰)|保留)\s*[“「"]?([^,.;!?。！？\n”」"]{1,48})/gu),
    match => (match[1] ?? match[2]!).replace(/\s+(?:profile|settings|group|section|workspace|rule|record|entry)$/u, '').replace(/^["“]|["”]$/gu, '').trim())
  const unique = Array.from(request.matchAll(/\b(?:exactly one|only one|a single|a unique)\s+(?:(?:eligible|available|enabled|visible)\s+)?["“]?([^".,;!?”]{1,55}?)["”]?\s+(?:control|button|action|option)s?\b|(?:唯一(?:可用)?的?)[“「"]([^”」"]+)[”」"]/gu),
    match => (match[1] ?? match[2]!).trim())
  const forbidden = Array.from(request.matchAll(/\b(?:do not|don't|never|must not)\s+([^.;!\n]{1,100})|(?:不要|禁止|切勿)([^。；！\n]{1,40})/gu),
    match => match[1] ?? match[2]!)
  const destructive = /^(?:archive|delete|remove|publish|purchase|pay|send|disconnect|erase|close|minimize|maximize)\b|^(?:归档|删除|移除|发布|支付|付款|发送|断开|清除|关闭|最小化|最大化)/u
  const counts = new Map<string, number>()
  function count(key: string): string | undefined {
    const known = counts.get(key)
    if (known === undefined && counts.size >= 1024) return
    counts.set(key, (known ?? 0) + 1)
    return key
  }
  function note(visible: string, group: string): string | undefined {
    const parts = /^([\w-]+)(?::\s*(.+)|\s+"((?:\\.|[^"\\])*)")/u.exec(visible)
    if (!parts) return
    const name = normalize((parts[2] ?? parts[3] ?? '').replace(/\\(["\\])/gu, '$1'))
    if (!name || name.length > 256 || group.length > 512) return
    if (protectedNames.some(term => containsName(group + ' ' + name, term))) return
    if (/\b(?:titlebar|menubar)\b/u.test(group) && !containsName(request, name)) return
    // A related but different write such as "Delete backup" needs its own request.
    if (forbidden.some(span => containsName(span, name))) return
    if (destructive.test(name) && !containsName(request, name)) return
    return count(unique.includes(name) ? name : [parts[1]!.toLowerCase(), group, name].join('\0'))
  }
  return { goal, note, locator: (id: string) => id.length <= 512 ? count('\0' + id) : undefined,
    unique: (key: string | undefined, incomplete = false) => key !== undefined && counts.get(key) === 1 && !(incomplete && unique.includes(key)) }
}

/** Planned mutations use one fresh control and an explicit value from the user's request. */
export function allowsPlannedAction(goal: string, method: string, args: Record<string, unknown>, provider?: string): boolean {
  const base = ['element', 'target', 'ref', 'uid', 'pageId', 'pid', 'window_id', 'element_index', 'snapshot_id', 'session', 'scope']
  // CUA exposes an explicit background delivery mode on its window-targeted
  // input tools. The caller still verifies PID, HWND, snapshot and element index.
  const background = args.delivery_mode === 'background' && (method === 'click' || method === 'type_text')
    && (provider === 'cua_driver_native__' || provider === 'mcp__cua-driver-mcp__')
  const only = (...extra: string[]) => Object.keys(args).every(key =>
    base.includes(key) || extra.includes(key) || (key === 'delivery_mode' && background))
  const requested = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && containsName(normalize(goal), normalize(value))
  if (method === 'click' || method === 'browser_click') {
    return only('button', 'modifiers', 'doubleClick', 'count') && (args.button === undefined || args.button === 'left')
      && (args.count === undefined || args.count === 1) && args.doubleClick !== true
      && (args.modifiers === undefined || (Array.isArray(args.modifiers) && args.modifiers.length === 0))
  }
  if (method === 'browser_type' || method === 'type_text') {
    return only('text', 'submit', 'slowly', 'delay_ms') && requested(args.text) && args.submit !== true
  }
  if (method === 'fill' || method === 'set_value') return only('value') && requested(args.value)
  if (method === 'browser_select_option') return only('values') && Array.isArray(args.values) && args.values.length === 1 && requested(args.values[0])
  return false
}
