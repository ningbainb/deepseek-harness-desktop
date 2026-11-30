/** Skip a flat browser row only when its raw text cannot possibly satisfy the actual matcher. */
export function skipUnmatchedFlatRows(text: string, query: string, requiredNumber?: string):
  ((start: number, stop: number) => boolean) | undefined {
  const literal = requiredNumber ?? /[0-9]+/.exec(query)?.[0] ?? /\p{Script=Han}+/u.exec(query)?.[0]
  if (!literal || (requiredNumber && text.normalize('NFKC') !== text)) return
  // Headers, landmarks, indented rows and unfamiliar native formats retain their normal parser.
  const flatControl = /\[\d+\] (?:button|link|checkbox|textbox|combobox|option|input|select|textarea|radio): /y
  let next = text.indexOf(literal)
  return (start, stop) => {
    if (next !== -1 && next < start) next = text.indexOf(literal, start)
    if (next !== -1 && next < stop) return false
    flatControl.lastIndex = start
    return flatControl.test(text)
  }
}
