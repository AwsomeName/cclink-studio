// Input is text only. Do not resolve user modules or execute workspace configuration.
const { parentPort, workerData } = require('node:worker_threads')
const ts = require('./typescript.cjs')
// Read the page declaration as data. Never evaluate JS in the worker or the workbench.
function literal(node, depth = 0) {
  if (!node || depth > 5) throw Error('App.tsx 中 space 结构过深')
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node)
  )
    return literal(node.expression, depth + 1)
  if (ts.isArrayLiteralExpression(node) && node.elements.length <= 32)
    return node.elements.map((item) => literal(item, depth + 1))
  if (ts.isObjectLiteralExpression(node)) {
    const result = Object.create(null)
    for (const prop of node.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ||
        !/^[a-zA-Z]+$/.test(prop.name.text) ||
        Object.hasOwn(result, prop.name.text)
      )
        throw Error('App.tsx 中 space 只接受不重复的静态属性')
      result[prop.name.text] = literal(prop.initializer, depth + 1)
    }
    return result
  }
  throw Error('App.tsx 中 space 只接受静态对象和数组')
}
// Read page overrides statically. An opaque table or a changed wrapper can
// affect every page. Never import the user's entry here.
function entry(source) {
  const file = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest)
  let space
  let wrapper
  let overrides = []
  const actions = []
  for (const statement of file.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'Space' &&
      statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      wrapper = ts
        .createPrinter({ removeComments: true })
        .printNode(ts.EmitHint.Unspecified, statement, file)
    }
    if (
      ts.isExportDeclaration(statement) &&
      (!statement.exportClause ||
        !ts.isNamedExports(statement.exportClause) ||
        statement.exportClause.elements.some((item) => ['pages', 'Space'].includes(item.name.text)))
    )
      overrides = null
    if (
      !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue
    for (const item of statement.declarationList.declarations) {
      if (ts.isIdentifier(item.name) && ['pages', 'actions'].includes(item.name.text)) {
        const toolbar = item.name.text === 'actions'
        const dynamic = () => {
          if (toolbar) throw Error('actions 请使用静态对象，键为页面 id')
          overrides = null
        }
        let node = item.initializer
        while (
          node &&
          (ts.isAsExpression(node) ||
            ts.isSatisfiesExpression(node) ||
            ts.isParenthesizedExpression(node))
        )
          node = node.expression
        if (!node || !ts.isObjectLiteralExpression(node)) dynamic()
        else
          for (const prop of node.properties) {
            if (!prop.name || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
              dynamic()
              break
            }
            if (toolbar) actions.push(prop.name.text)
            else overrides?.push(prop.name.text)
          }
      }
      if (!ts.isIdentifier(item.name) || item.name.text !== 'space') continue
      if (space !== undefined || !(statement.declarationList.flags & ts.NodeFlags.Const))
        throw Error('请只声明一次 export const space')
      space = literal(item.initializer)
    }
  }
  return { space, wrapper, overrides, actions }
}
try {
  const { files, edited } = workerData
  const { space, wrapper, overrides, actions } = entry(files['App.tsx'])
  const stock =
    space &&
    require('node:fs').readFileSync(
      require('node:path').join(__dirname, 'template/App.tsx'),
      'utf8',
    )
  const output = {}
  const components = {}
  for (const [fileName, source] of Object.entries(files)) {
    if (fileName.endsWith('.css')) {
      output[fileName] = source
      continue
    }
    // Paths come from the main process's pinned manifest, never project imports.
    let part = ''
    if (space && edited.includes(fileName)) {
      const base = require('node:fs').readFileSync(
        require('node:path').join(__dirname, 'template', fileName),
        'utf8',
      )
      const delta = require('./component-edits.cjs')(ts, fileName, base, source)
      if (delta) {
        part = delta.part
        components[fileName] = { edits: delta.edits, interactive: !!part }
      }
    }
    const result = ts.transpileModule(source + part, {
      fileName,
      reportDiagnostics: true,
      // CSS is served as stylesheets, never imported as executable JavaScript.
      transformers: {
        before: [
          () => (file) =>
            ts.factory.updateSourceFile(
              file,
              file.statements.filter(
                (statement) =>
                  !(
                    ts.isImportDeclaration(statement) &&
                    !statement.importClause &&
                    ts.isStringLiteral(statement.moduleSpecifier) &&
                    statement.moduleSpecifier.text.endsWith('.css')
                  ),
              ),
            ),
        ],
      },
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
        sourceMap: false,
      },
    })
    const problem = result.diagnostics.find((d) => d.category === ts.DiagnosticCategory.Error)
    if (problem) {
      const line = problem.file?.getLineAndCharacterOfPosition(problem.start ?? 0).line ?? 0
      throw Error(
        fileName +
          ' 第 ' +
          (line + 1) +
          ' 行 · TS' +
          problem.code +
          ' ' +
          ts.flattenDiagnosticMessageText(problem.messageText, ' ').slice(0, 180),
      )
    }
    output[fileName] = result.outputText
  }
  parentPort.postMessage({
    output,
    components,
    actions,
    layout: space,
    overrides: stock && wrapper && wrapper === entry(stock).wrapper ? overrides : null,
  })
} catch (e) {
  parentPort.postMessage({ error: e.message })
}
