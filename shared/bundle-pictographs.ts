import ts from 'typescript'

// Include the repository's full symbol ranges as well as Unicode pictographs.
const pictographs = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\u{1f000}-\u{1faff}\u2600-\u27bf\u2b00-\u2bff\ufe0f\u200d]/gu

function tokenAt(node: ts.Node, offset: number): ts.Node {
  return ts.forEachChild(node, child =>
    child.pos <= offset && offset < child.end ? tokenAt(child, offset) : undefined) ?? node
}

export function escapeBundlePictographs(code: string, fileName: string): string {
  let source: ts.SourceFile | undefined
  return code.replace(pictographs, (character: string, offset: number) => {
    source ??= ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const token = tokenAt(source, offset)
    const ordinaryLiteral = ts.isStringLiteral(token) || token.kind === ts.SyntaxKind.RegularExpressionLiteral
      || (ts.isNoSubstitutionTemplateLiteral(token) && !ts.isTaggedTemplateExpression(token.parent))
    let start = offset
    while (code[start - 1] === '\\') start--
    if (!ordinaryLiteral || offset < token.getStart(source) || (offset - start) % 2 !== 0) {
      throw new Error(`Cannot safely escape U+${character.codePointAt(0)!.toString(16)} in ${fileName} at ${offset}`)
    }
    // UTF-16 escapes work in strings and in both legacy and Unicode regexps.
    return character.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join('')
  })
}

// Minifiers can emit shaders, SVG and renderer data as multiline templates.
// Keep their exact string values while avoiding line-end blanks in tracked JS.
export function escapeTemplateLineEnds(code: string, fileName: string): string {
  let source: ts.SourceFile | undefined
  return code.replace(/[ \t]+(?=\r?\n)/g, (spaces: string, offset: number) => {
    source ??= ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const token = tokenAt(source, offset)
    if (!ts.isTemplateLiteralToken(token) || offset < token.getStart(source)) return spaces
    const template = ts.isNoSubstitutionTemplateLiteral(token) ? token
      : ts.isTemplateSpan(token.parent) ? token.parent.parent : token.parent
    if (ts.isTaggedTemplateExpression(template.parent) || code[offset - 1] === '\\') return spaces
    return spaces.replace(/ /g, '\\x20').replace(/\t/g, '\\t')
  })
}

export function bundlePictographPlugin(fileName: string) {
  return {
    name: 'dsh-escape-bundle-pictographs',
    generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
      const chunk = bundle[fileName]
      if (chunk?.type === 'chunk' && chunk.code !== undefined) {
        chunk.code = escapeBundlePictographs(chunk.code, fileName)
      }
    },
  }
}
