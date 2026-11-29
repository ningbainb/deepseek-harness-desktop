import ts from 'typescript'

/** Enumerate literal module references without interpreting comments or string contents. */
export function visitSourceImports(source, onImport) {
  function record(node, literal, kind, typeOnly = false) {
    if (literal && ts.isStringLiteralLike(literal)) onImport(node, literal.text, kind, typeOnly)
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const bindings = clause?.namedBindings
      const namedTypes = bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0
        && bindings.elements.every(item => item.isTypeOnly)
      record(node, node.moduleSpecifier, 'static-import', Boolean(clause?.isTypeOnly || (!clause?.name && namedTypes)))
    } else if (ts.isExportDeclaration(node)) {
      const names = node.exportClause
      const namedTypes = names && ts.isNamedExports(names) && names.elements.length > 0
        && names.elements.every(item => item.isTypeOnly)
      record(node, node.moduleSpecifier, 'static-export', Boolean(node.isTypeOnly || namedTypes))
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal, 'dynamic-import', true)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      record(node, node.moduleReference.expression, 'require', node.isTypeOnly)
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) record(node, node.arguments[0], 'dynamic-import')
      if (ts.isIdentifier(node.expression) && node.expression.text === 'require') record(node, node.arguments[0], 'require')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
