// Worker only. Compare two TSX trees. If any change is not accounted for, keep
// the file in the isolated page. Nothing from the project is evaluated here.
module.exports = function compare(ts, name, base, source) {
  const parse = (text) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const original = parse(base)
  const project = parse(source)
  const edits = []
  let component
  let block
  const fields = require('./component-fields.json')
  const extra = []
  const locals = new Set()
  let repeated = 0
  const fail = () => {
    throw Error('requires isolated page')
  }
  const same = (a, b) => a.kind === b.kind && a.getText() === b.getText()
  const tag = (node) =>
    ts.isJsxElement(node)
      ? node.openingElement.tagName.getText()
      : ts.isJsxSelfClosingElement(node)
        ? node.tagName.getText()
        : ''
  const text = (node) =>
    node.text
      .split(/\r?\n/)
      .map((s, i, lines) => {
        if (i) s = s.trimStart()
        if (i !== lines.length - 1) s = s.trimEnd()
        return s
      })
      .filter(Boolean)
      .join(' ')
  const children = (node) =>
    node.children.filter((n) =>
      ts.isJsxText(n) ? !!text(n) : !ts.isJsxExpression(n) || !!n.expression,
    )
  function style(attr) {
    const value = attr.initializer?.expression
    if (!value || !ts.isObjectLiteralExpression(value)) fail()
    const props = {}
    for (const prop of value.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        !ts.isIdentifier(prop.name) ||
        !/^[a-z][a-zA-Z]*$/.test(prop.name.text)
      )
        fail()
      const v = prop.initializer
      if (!ts.isStringLiteral(v) && !ts.isNumericLiteral(v)) fail()
      props[prop.name.text] = ts.isNumericLiteral(v) ? Number(v.text) : v.text
    }
    return props
  }
  function attributes(a, b, patch) {
    const props = (n) => n.openingElement.attributes.properties
    const old = [...props(a)]
    for (const attr of props(b)) {
      if (old.length && same(old[0], attr)) {
        old.shift()
        continue
      }
      if (!ts.isJsxAttribute(attr)) fail()
      const key = attr.name.getText()
      const replaces = old[0]?.name?.getText() === key
      if (key === 'style' && !replaces) patch.style = style(attr)
      else if (
        ['title', 'aria-label', 'placeholder'].includes(key) &&
        attr.initializer &&
        ts.isStringLiteral(attr.initializer)
      ) {
        if (replaces && !ts.isStringLiteral(old[0].initializer)) fail()
        ;(patch.labels ??= {})[key] = attr.initializer.text
      } else fail()
      if (replaces) old.shift()
    }
    if (old.length) fail()
  }
  function added(node, before, available) {
    // A new wrapper may retain an existing child (including a complex
    // conditional editor). Refer back to its reviewed value by index.
    const previous = before.findIndex((c, i) => available.has(i) && same(c, node))
    if (previous >= 0) {
      available.delete(previous)
      return previous
    }
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      !repeated &&
      fields[component]?.includes(node.expression.getText())
    )
      return { field: node.expression.getText() }
    if (ts.isJsxText(node) && !node.text.includes('&')) return text(node)
    if (ts.isJsxExpression(node) && node.expression && ts.isStringLiteral(node.expression))
      return node.expression.text
    if (
      ts.isJsxElement(node) &&
      /^(?:div|span|section|aside|p|b|strong|small|em|h[1-6])$/.test(tag(node)) &&
      node.openingElement.attributes.properties.every((a) => a.name?.getText() === 'style')
    ) {
      const attr = node.openingElement.attributes.properties[0]
      return {
        tag: tag(node),
        style: attr ? style(attr) : undefined,
        children: children(node).map((n) => added(n, before, available)),
      }
    }
    if (block || repeated || !tag(node)) fail()
    // A slot cannot capture host locals, including records, paths and callbacks.
    // Never send these values into the sandbox or run partial closures there.
    function check(n) {
      if (
        ts.isIdentifier(n) &&
        locals.has(n.text) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
      )
        fail()
      ts.forEachChild(n, check)
    }
    check(node)
    block = { component, code: node.getText() }
    return { slot: true }
  }
  function element(a, b) {
    if (!component || !ts.isJsxElement(b) || tag(a) !== tag(b)) fail()
    const patch = { component, at: a.getStart(original), tag: tag(a) }
    attributes(a, b, patch)
    const before = children(a)
    const after = children(b)
    // A single expression can itself be an array. Keep that value intact.
    const available = new Set(before.keys())
    const match = after.map((node) => {
      const i = before.findIndex((c, i) => available.has(i) && same(c, node))
      if (i >= 0) available.delete(i)
      return i
    })
    const result = after.map((node, index) => {
      if (match[index] >= 0) return match[index]
      const i = before.findIndex(
        (c, i) => available.has(i) && c.kind === node.kind && tag(c) === tag(node),
      )
      if (i < 0) return added(node, before, available)
      available.delete(i)
      if (ts.isJsxText(node)) return added(node, before, available)
      walk(before[i], node)
      return i
    })
    if ([...available].some((i) => !ts.isJsxText(before[i]))) fail()
    if (result.length !== before.length || result.some((v, i) => v !== i)) {
      patch.count = before.length
      patch.children = result
    }
    if (patch.labels || patch.style || patch.children) edits.push(patch)
  }
  function walk(a, b) {
    if (same(a, b)) return
    if (a.kind !== b.kind) fail()
    if (ts.isJsxElement(a) && /^[a-z]/.test(tag(a))) return element(a, b)
    if (ts.isJsxText(a)) {
      if (text(a) !== text(b)) fail()
      return
    }
    if (ts.isStringLiteral(a) && a.text === b.text) return
    const left = a.getChildren(original)
    const right = b.getChildren(project)
    if (!left.length || left.length !== right.length) fail()
    const nested = ts.isArrowFunction(a) || ts.isFunctionExpression(a)
    if (nested) repeated++
    for (let i = 0; i < left.length; i++) walk(left[i], right[i])
    if (nested) repeated--
  }
  function compareFunction(a, b) {
    if (
      !b.body ||
      a.name.text !== b.name?.text ||
      a.getText().slice(0, a.body.getStart() - a.getStart()) !==
        b.getText().slice(0, b.body.getStart() - b.getStart())
    )
      fail()
    component = a.name.text
    locals.clear()
    function bind(n) {
      if (ts.isIdentifier(n)) locals.add(n.text)
      else if (n.elements) for (const entry of n.elements) if (entry.name) bind(entry.name)
    }
    for (const p of a.parameters) bind(p.name)
    for (const stmt of a.body.statements)
      if (ts.isVariableStatement(stmt))
        for (const decl of stmt.declarationList.declarations) bind(decl.name)
    const statements = [...b.body.statements]
    for (const [index, stmt] of a.body.statements.entries()) {
      while (
        statements.length &&
        !same(stmt, statements[0]) &&
        statements.length > a.body.statements.length - index
      ) {
        const added = statements.shift()
        if (!ts.isVariableStatement(added)) fail()
        const decl = added.declarationList.declarations[0]
        if (
          added.declarationList.declarations.length !== 1 ||
          !ts.isArrayBindingPattern(decl.name) ||
          !decl.initializer ||
          !ts.isCallExpression(decl.initializer) ||
          decl.initializer.expression.getText() !== 'useState' ||
          decl.initializer.arguments.some(
            (arg) =>
              !ts.isLiteralExpression(arg) &&
              ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(arg.kind),
          )
        )
          fail()
        extra.push({ component, code: added.getText() })
      }
      if (!statements.length) fail()
      walk(stmt, statements.shift())
    }
    if (statements.length) fail()
    component = undefined
  }
  try {
    if (project.parseDiagnostics.length || source.includes('__SpaceLocalPart')) return
    const pending = [...project.statements]
    const known = new Set(original.statements.map((s) => s.name?.text))
    const helper = (n) =>
      ts.isFunctionDeclaration(n) && n.name && !known.has(n.name.text) && /^[A-Z]/.test(n.name.text)
    for (const stmt of original.statements) {
      while (pending.length && helper(pending[0])) pending.shift()
      const next = pending.shift()
      if (!next) fail()
      if (same(stmt, next)) continue
      if (
        ts.isFunctionDeclaration(stmt) &&
        ts.isFunctionDeclaration(next) &&
        stmt.body &&
        /^[A-Z]/.test(stmt.name?.text)
      )
        compareFunction(stmt, next)
      else walk(stmt, next)
    }
    if (!pending.every(helper) || extra.some((e) => e.component !== block?.component)) fail()
    if (!edits.length || edits.length > 64 || JSON.stringify(edits).length > 16384) return
    return {
      edits,
      part: block
        ? '\nexport function __SpaceLocalPart() {\n' +
          extra.map((e) => e.code).join('\n') +
          '\nreturn (' +
          block.code +
          ')\n}\n'
        : '',
    }
  } catch {
    return undefined
  }
}
