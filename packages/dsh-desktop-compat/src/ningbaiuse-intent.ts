import { fieldRequest, matchesField } from './ningbaiuse-form.ts'

// Match UI text already visible to the Agent. No dictionary of app labels, embeddings or retained DOM.
const uiRequest = /\b(?:buttons?|controls?|links?|fields?|checkbox|option|click|press|tap|choose|select)\b|按钮|控件|选项|链接|点击|点一下|输入框/iu
const filler = new Set(('a an the to for of in on is are at as be by has have i want which what where lets let me ' +
  'this that it its my our can could please from and or do how would should show find choose select click press tap ' +
  'control button link checkbox field option group section setting settings label labeled labelled named called').split(' '))
const han = /\p{Script=Han}/u
const commonHan = new Set(['这个', '哪个', '按钮', '控件', '分组', '设置', '一下', '点击', '选择', '请选', '我想', '可以', '需要', '选项'])
const words = /[\p{L}\p{Nd}]+/gu
const nonHanWords = /[\p{Script=Latin}\p{Nd}]+/gu
// Opposite mutations can share all their nouns. Never promote a control on noun overlap alone.
const effects = [
  /\bsav(?:e[ds]?|ing)\b|保存/u, /\b(?:delete[ds]?|deleting)\b|删除/u,
  /\bpublish(?:ed|es|ing)?\b|发布/u, /\b(?:send(?:s|ing)?|sent)\b|发送/u,
  /\b(?:remov(?:e[ds]?|ing))\b|移除/u, /\brenam(?:e[ds]?|ing)\b|重命名/u,
  /\barchiv(?:e[ds]?|ing)\b|归档/u, /\bdisconnect(?:s|ed|ing)?\b|断开/u,
]
function stem(word: string): string {
  return word.length > 3 ? word.replace(/ies$/, 'y').replace(/s$/, '') : word
}
/** Recognize target-seeking requests only. Other tasks retain the provider's complete observation. */
export function isTargetRequest(text: string): boolean {
  return text.length <= 640 && (uiRequest.test(text) || !!fieldRequest(text))
}

export function intentMatcher(goal: string) {
  const field = fieldRequest(goal)
  if (field) return Object.assign((label: string) => matchesField(field, label) ? 1 : 0, { field, requiredNumber: undefined })
  // Verification text describes the next observation. It is not a label for the current action.
  const normalized = goal.normalize('NFKC').toLowerCase().split(/\s+(?:(?:and|then)\s+)+(?:check|verify|confirm|make sure)\b|[,，;；]\s*(?:然后)?(?:确认|检查|验证|看看)/u, 1)[0]!
  const terms = new Set((normalized.match(nonHanWords) ?? []).map(stem).filter(word => !filler.has(word)))
  const numbers = new Set(normalized.match(/\p{Nd}+/gu) ?? [])
  const numberedGroups = new Set(Array.from(normalized.matchAll(/([a-z]+)[ -]+\d+/g), match => stem(match[1]!)))
  const quoted = Array.from(normalized.matchAll(/"([^"]+)"|“([^”]+)”|「([^」]+)」|『([^』]+)』|(?:^|[\s:(])'([^']+)'/gu), match => ({
    text: (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5])!.trim(),
    leaf: /(?:\b(?:labelled|labeled|named|called|click|press|tap|select|choose)(?: the)?|点击|选择|名为|标为)\s*$/u
      .test(normalized.slice(0, match.index)),
  }))
  const named = quoted.length ? undefined : /\b(?:labelled|labeled|named|called)\s+(.+?)(?=\s+(?:for|in|on|under|within)\b|[.?!;]|$)/u.exec(normalized)?.[1]
  const imperative = /^(?:please\s+)?(?:click|tap|choose|select|press)\s+(?:the\s+)?(.+?)(?=\s+(?:for|under|within|in|to)\b|[.?!;]|$)/u.exec(normalized)?.[1]
  const required = !quoted.length && !named && imperative ? (imperative.match(nonHanWords) ?? []).map(stem).filter(term => !filler.has(term)) : []
  const denied = /\b(?:never|do not|don['’]t|must not)\s+(?:click|press|tap|select|choose|type|fill|set|check|toggle|enter|uncheck)\b|(?:不要|禁止|勿)(?:点击|点|选择|按|填写|输入|勾选|切换)/u.test(normalized)
  const requestedEffects = effects.filter(effect => effect.test(normalized))
  const otherEffects = effects.filter(effect => !effect.test(normalized))
  const predicate = /\b(?:which|what)\s+(?:control|button|link|option)\s+(?:can\s+(?!i\b))?([a-z]+)\b/u.exec(normalized)?.[1]
  const actionWord = predicate && !/^(?:lets?|allows?|is|are|can|do|does|should|would|will|belongs?|in|on|for|of|to)$/u.test(predicate)
    ? stem(predicate) : undefined
  function evidence(text: string, leaf: boolean): number {
    let score = 0
    for (const token of text.match(words) ?? []) {
      if (han.test(token)) {
        // Match consecutive visible characters even when the request separates parts of a Chinese label.
        for (let i = 1; i < token.length; i++) {
          const pair = token.slice(i - 1, i + 1)
          if (!commonHan.has(pair) && normalized.includes(pair)) score += 2
        }
      } else {
        const word = stem(token)
        if (terms.has(word) && !/^\p{Nd}+$/u.test(word) && !(leaf && numberedGroups.has(word))) score += 3
      }
    }
    return score
  }
  const score = (label: string, group: string) => {
    if (denied) return 0
    const name = label.normalize('NFKC').toLowerCase().replace(/^[\w-]+(?::\s*|\s+)/u, '').replace(/^"|"$/gu, '')
    const context = group.normalize('NFKC').toLowerCase()
    if (quoted.some(term => name !== term.text && (term.leaf || !context.includes('"' + term.text + '"')))) return 0
    if (named && name !== named) return 0
    if (requestedEffects.some(effect => !effect.test(name))) return 0
    if (otherEffects.some(effect => effect.test(name))) return 0
    if (actionWord && !(name.match(nonHanWords) ?? []).some(term => stem(term) === actionWord)) return 0
    if (required.length) {
      const inControl: string[] = ((name + ' ' + context).match(nonHanWords) ?? []).map(stem)
      if (!required.every(term => inControl.includes(term))) return 0
    }
    if (numbers.size) {
      const visible: string[] = (name + ' ' + group).normalize('NFKC').match(/\p{Nd}+/gu) ?? []
      for (const number of numbers) if (!visible.includes(number)) return 0
    }
    const exact = named === name || quoted.some(term => term.text === name)
    const leaf = Math.max(exact ? 1 : 0, evidence(name, true))
    return leaf ? leaf + evidence(group.toLowerCase(), false) : 0
  }
  return Object.assign(score, { field: undefined, requiredNumber: numbers.values().next().value })
}
