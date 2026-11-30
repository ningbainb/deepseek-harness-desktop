import { fieldRequest } from './ningbaiuse-form.ts'

export type GoalPlan =
  | { kind: 'ordered'; steps: string[]; index: number; verification?: string }
  | { kind: 'planned'; goal: string }
  | { kind: 'blocked' }

const quotes = /"(?:\\.|[^"\\])*"|“[^”]*”|「[^」]*」|『[^』]*』|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu
const sequencing = /\b(?:then|finally|next|after|before|if|unless|otherwise|only when|instead|or|untouched|do not|never|must not)\b|[,;，。；\n]|\.\s|(?:然后|接着|最后|再点|并点|如果|若|不得|不要|别碰|别动|勿|否则|或者|保持不变)|\band\s+(?:click|press|check|type|fill|set|select|choose|save|open|verify|confirm)\b/iu
const operation = /\b(?:click|press|tap|open|type|enter|fill|set|select|choose|check|uncheck|toggle|enable|disable|start|update|change|archive|publish|save|apply|verify|confirm|prepare)\b|点击|点一下|选择|输入|填写|打开|切换|勾选|保存|设置|更改|改为|确认|验证/iu
const connector = /\s*(?:[,;，；。\n]|\.(?=\s))\s*|\s+(?:and\s+then|then|finally)\s+|\s+and\s+(?=(?:click|tap|press|type|enter|fill|set|check|uncheck|toggle|choose|select|verify|confirm)\b)|(?:然后|接着|最后|并且|再(?=点击|选择|输入|勾选|确认|验证)|并(?=点击|选择|输入|勾选|确认|验证))/giu
const condition = /\b(?:if|unless|until|before|after|only when|otherwise|instead|except|either|or|never|not|don't|don’t|without)\b|如果|若|仅当|除非|之前|之后|否则|勿|不得|不要|或者|而非/u
const missingStop = /(?:[.,;:，；。]\s*|\s+)(?:if\s+(?:(?:it|the (?:target|control|button|field))\s+(?:is\s+|was\s+)?|there is\s+)?(?:missing|not found|unavailable|ambiguous)(?:\s+or\s+(?:missing|not found|unavailable|ambiguous))?\s*,?\s*(?:stop(?:\s+and\s+report(?:\s+what you observed)?)?|do not click anything)|(?:如果|若)(?:找不到|不存在|未找到|有歧义)(?:该控件|该按钮|目标)?[，,]?(?:就)?(?:停止|不要点击(?:任何(?:控件|按钮))?))[.!。！]?\s*$/iu
const readonlyCheck = /^(?:verify|confirm|make sure|check (?:that|whether|if))\b|^(?:确认|验证|检查|确保)/iu
const click = /^(?:please\s+)?(?:click|tap|press)\s+\S|^(?:请)?(?:点击|点一下|按下)\s*\S/iu
const prohibited = /^(?:(?:do not|never|must not|don['’]t)\s+(?:click|tap|press)\s+(?:the\s+)?|(?:不要|禁止|勿)(?:点击|点|按))["“「]([^"”」]+)["”」](?:\s+button|按钮)?[.!。！]?$/iu

// A period or comma can introduce a question about the same control. Preserve
// the original request so the single-target matcher can use both label and group.
function asksForSameControl(parts: string[], outside: string): boolean {
  if (parts.length !== 2 || condition.test(outside.toLowerCase())
    || /\b(?:then|next|finally|first|and|never|must|keep|leave|untouched|unchanged)\b|首先|然后|接着|最后|并且|先|再|禁止|别动/u.test(outside.toLowerCase())) return false
  const [context, question] = parts as [string, string]
  const englishGoal = /^i(?:\s+(?:want|need|would like)|['’]d like)\s+to\s+([\p{L}-]+)\b/iu.exec(context)
  if (englishGoal) {
    const noun = /^(?:which|what)\s+(?:([\p{L}-]+)\s+)?(?:button|control|link|option)\b/iu.exec(question)
    if (!noun) return false
    if (!noun[1]) return /^(?:which|what)\s+(?:button|control|link|option)\s+(?:should|do|can)\s+i\s+(?:use|choose|click|select)\s*[?!.]?$/iu.test(question)
    if (noun[1].toLowerCase() !== englishGoal[1]!.toLowerCase()) return false
    const group = /\b([\p{L}\p{N}_-]+)\s+(?:group|section|workspace|panel)\b/iu.exec(question)?.[1]?.toLowerCase()
    return !group || /^(?:this|that|same)$/u.test(group)
      || context.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.includes(group) === true
  }
  return !/^(?:请)?(?:打开|进入|前往|切换)/u.test(context) && /分组|区域?|面板|页面|工作区/u.test(context)
    && /^(?:请)?(?:选(?:择|出)?|指出|找出)\s*(?:这(?:个)?|该|上述)(?:分组|区(?:域)?|面板|页面|工作区)(?:中|内)?的\s*[^，。；！？]{1,48}(?:按钮|控件|链接|选项)[。！？]?$/u.test(question)
}

/** Split only user-authored ordering outside quoted labels and values. A
 * free-form workflow keeps its full intent for the model's bounded native view. */
export function planGoal(goal: string): GoalPlan | undefined {
  if (goal.length > 4096) return operation.test(goal) ? { kind: 'blocked' } : undefined
  if (!sequencing.test(goal)) return
  const masked = goal.replace(quotes, text => '\u0001'.repeat(text.length))
  if (!operation.test(masked)) return
  const tail = missingStop.exec(masked)
  const end = tail?.index ?? goal.length
  const outside = masked.slice(0, end)
  const parts: string[] = []
  let start = 0
  const append = (stop: number) => {
    const clause = goal.slice(start, stop).trim()
      .replace(/^(?:(?:first|then|finally|next)\b[\s,:]*|(?:首先|然后|接着|最后|先))/iu, '').trim()
    if (clause) parts.push(clause)
  }
  for (const match of outside.matchAll(connector)) {
    append(match.index)
    start = match.index + match[0].length
  }
  append(end)
  if (!tail && asksForSameControl(parts, outside)) return
  const forbid: string[] = []
  const steps: string[] = []
  let verify: string | undefined
  let complex = false
  for (const part of parts) {
    const safe = part.replace(quotes, '\u0001').toLowerCase()
    const excluded = prohibited.exec(part)
    if (excluded) { forbid.push(excluded[1]!.normalize('NFKC').toLowerCase()); continue }
    if (readonlyCheck.test(part) && !condition.test(safe)) {
      if (verify) complex = true
      verify = part
      continue
    }
    if (verify || condition.test(safe) || (!click.test(part) && !fieldRequest(part))) complex = true
    steps.push(part)
  }
  if (!steps.length && forbid.length) return { kind: 'blocked' }
  if (forbid.length) {
    // An unrelated named prohibition can accompany exact clicks. Never drop
    // an exclusion from fuzzy goals, text entry, or conflicting instructions.
    if (complex || steps.some(step => {
      const label = /^(?:click|press|tap|点击|点一下|按下)\s*(?:the\s+)?["“「]([^"”」]+)["”」](?:\s+button|按钮)?[.!。！]?$/iu.exec(step)?.[1]
      return !label || forbid.includes(label.normalize('NFKC').toLowerCase())
    })) return { kind: 'blocked' }
  }
  if (!complex && steps.length && (steps.length > 1 || tail || forbid.length)) {
    return { kind: 'ordered', steps, index: 0, ...(verify ? { verification: verify } : {}) }
  }
  // Single grounded controls and their optional literal completion check
  // continue through the original short-page path.
  if (!complex || (parts.length === 1 && !condition.test(outside.toLowerCase()))) return
  if (/^(?:do not|never|must not|don['’]t)\b|^(?:禁止|切勿|不要)/iu.test(parts[0]!)) return { kind: 'blocked' }
  if (/\b(?:do not|never|must not|don't|don’t)\s+(?:click|press|tap)\s+(?:anything|any\b)|(?:不要|禁止|勿)点击任何/iu.test(outside)) return { kind: 'blocked' }
  // An unverified prerequisite or an either/or choice on an explicit control
  // must not fall through to general workflow navigation.
  if (condition.test(outside.toLowerCase())
    && /^(?:(?:only|please)\s+)*(?:click|press|tap|check|type|fill|select|choose|if|unless)\b|^(?:请|仅|只)?(?:点击|按下|勾选|输入|选择|如果|若)/iu.test(parts[0]!)) return { kind: 'blocked' }
  return { kind: 'planned', goal }
}
