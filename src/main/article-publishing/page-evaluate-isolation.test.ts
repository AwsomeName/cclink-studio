import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT_DIR = resolve(import.meta.dirname, '../../..')
const SCAN_TARGETS = [
  resolve(ROOT_DIR, 'src/main/article-publishing'),
  resolve(ROOT_DIR, 'src/main/playwright/juejin-editor-mode.ts'),
  resolve(ROOT_DIR, 'src/main/playwright/playwright-actions.ts'),
]

function collectFilesRecursively(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) collectFilesRecursively(full, out)
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full)
    }
  }
}

function collectTargetFiles(): string[] {
  const files: string[] = []
  for (const target of SCAN_TARGETS) {
    if (target.endsWith('.ts')) {
      files.push(target)
      continue
    }
    collectFilesRecursively(target, files)
  }
  return files.sort()
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    collectBindingNames(element.name, out)
  }
}

function collectStatementDeclarations(statements: readonly ts.Statement[], out: Set<string>): void {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) collectBindingNames(decl.name, out)
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text)
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text)
    } else if (ts.isEnumDeclaration(stmt)) {
      out.add(stmt.name.text)
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.name) out.add(stmt.importClause.name.text)
      const bindings = stmt.importClause.namedBindings
      if (bindings) {
        if (ts.isNamespaceImport(bindings)) out.add(bindings.name.text)
        else for (const spec of bindings.elements) out.add(spec.name.text)
      }
    }
  }
}

function isPropertyOrTypeIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent
  if (!parent) return false
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true
  if (ts.isPropertySignature(parent) && parent.name === node) return true
  if (ts.isMethodSignature(parent) && parent.name === node) return true
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true
  if (ts.isLabeledStatement(parent) && parent.label === node) return true
  if ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node)
    return true
  if (ts.isTypeReferenceNode(parent) || ts.isTypeParameterDeclaration(parent)) return true
  if (ts.isTypeQueryNode(parent)) return true
  // Skip identifiers inside type annotations / assertions / interfaces / type aliases
  let cur: ts.Node | undefined = parent
  while (cur) {
    if (ts.isTypeNode(cur) || ts.isInterfaceDeclaration(cur) || ts.isTypeAliasDeclaration(cur))
      return true
    cur = cur.parent
  }
  return false
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent
  if (!parent) return false
  if (ts.isParameter(parent) && parent.name === node) return true
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true
  if (ts.isFunctionExpression(parent) && parent.name === node) return true
  if (ts.isClassDeclaration(parent) && parent.name === node) return true
  if (ts.isClassExpression(parent) && parent.name === node) return true
  if (ts.isBindingElement(parent) && parent.name === node) return true
  if (ts.isCatchClause(parent) && parent.variableDeclaration?.name === node) return true
  return false
}

/**
 * Finds outer-scope lexical identifiers captured by a function passed to page.evaluate / locator.evaluate.
 * Playwright serializes callback source into the browser page, so any captured Node/module binding
 * becomes a ReferenceError at runtime (even when mock unit tests calling fn() in Node pass).
 */
export function findCapturedOuterBindingsInEvaluate(
  sourceText: string,
  fileName: string,
): Array<{ line: number; callee: string; identifier: string }> {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true)
  const violations: Array<{ line: number; callee: string; identifier: string }> = []

  const moduleBindings = new Set<string>()
  collectStatementDeclarations(sf.statements, moduleBindings)

  function scanEvaluateCallback(
    fn: ts.ArrowFunction | ts.FunctionExpression,
    outerScopes: readonly Set<string>[],
    callee: string,
  ): void {
    const fnScopes: Set<string>[] = []

    const visitInside = (node: ts.Node): void => {
      if (
        ts.isFunctionLike(node) ||
        ts.isBlock(node) ||
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isCatchClause(node)
      ) {
        const local = new Set<string>()
        if (ts.isFunctionLike(node)) {
          if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
            local.add(node.name.text)
          }
          for (const param of node.parameters) collectBindingNames(param.name, local)
          if ('body' in node && node.body && ts.isBlock(node.body)) {
            collectStatementDeclarations(node.body.statements, local)
          }
        } else if (ts.isBlock(node)) {
          collectStatementDeclarations(node.statements, local)
        } else if (ts.isCatchClause(node)) {
          if (node.variableDeclaration) collectBindingNames(node.variableDeclaration.name, local)
        } else if (
          (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
          node.initializer &&
          ts.isVariableDeclarationList(node.initializer)
        ) {
          for (const decl of node.initializer.declarations) collectBindingNames(decl.name, local)
        }
        fnScopes.push(local)
        ts.forEachChild(node, visitInside)
        fnScopes.pop()
        return
      }

      if (ts.isIdentifier(node) && !isPropertyOrTypeIdentifier(node) && !isDeclarationName(node)) {
        const name = node.text
        const boundLocally = fnScopes.some((scope) => scope.has(name))
        if (!boundLocally) {
          const capturedFromOuter = outerScopes.some((scope) => scope.has(name))
          if (capturedFromOuter) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
            violations.push({ line: line + 1, callee, identifier: name })
          }
        }
      }

      ts.forEachChild(node, visitInside)
    }

    visitInside(fn)
  }

  const outerScopes: Set<string>[] = [moduleBindings]

  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'evaluate' || node.expression.name.text === 'evaluateAll') &&
      node.arguments.length >= 1
    ) {
      const firstArg = node.arguments[0]
      if (ts.isArrowFunction(firstArg) || ts.isFunctionExpression(firstArg)) {
        scanEvaluateCallback(firstArg, outerScopes, node.expression.getText(sf))
        // Still scan remaining args (evaluated in Node), but do not re-walk callback as outer code
        for (let i = 1; i < node.arguments.length; i += 1) walk(node.arguments[i])
        return
      }
    }

    if (
      ts.isFunctionLike(node) ||
      ts.isBlock(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isCatchClause(node)
    ) {
      const scope = new Set<string>()
      if (ts.isFunctionLike(node)) {
        if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
          scope.add(node.name.text)
        }
        for (const param of node.parameters) collectBindingNames(param.name, scope)
        if ('body' in node && node.body && ts.isBlock(node.body)) {
          collectStatementDeclarations(node.body.statements, scope)
        }
      } else if (ts.isBlock(node)) {
        collectStatementDeclarations(node.statements, scope)
      } else if (ts.isCatchClause(node)) {
        if (node.variableDeclaration) collectBindingNames(node.variableDeclaration.name, scope)
      } else if (
        (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
        node.initializer &&
        ts.isVariableDeclarationList(node.initializer)
      ) {
        for (const decl of node.initializer.declarations) collectBindingNames(decl.name, scope)
      }
      outerScopes.push(scope)
      ts.forEachChild(node, walk)
      outerScopes.pop()
      return
    }

    ts.forEachChild(node, walk)
  }

  walk(sf)
  return violations
}

/**
 * Serializes a callback to source (matching Playwright's page.evaluate transport)
 * and executes it inside a fresh VM realm with no Node/module outer closures.
 */
export async function runSerializedEvaluate<T>(
  fn: (...args: never[]) => T | Promise<T>,
  args: unknown[],
  browserGlobals: Record<string, unknown> = {},
): Promise<T> {
  const source = fn.toString()
  const context = vm.createContext({
    URL,
    RegExp,
    Array,
    Object,
    Map,
    Set,
    Promise,
    JSON,
    Math,
    Date,
    Error,
    TypeError,
    String,
    Number,
    Boolean,
    ...browserGlobals,
  })
  const compiled = vm.runInContext(`(${source})`, context) as (...a: unknown[]) => T | Promise<T>
  return await compiled(...args)
}

interface MinimalEsbuild {
  build(options: {
    entryPoints: string[]
    bundle: boolean
    write: boolean
    format: 'cjs'
    platform: 'node'
    target: string
    minify: boolean
    keepNames: boolean
    external: string[]
  }): Promise<{ outputFiles: Array<{ text: string }> }>
}

function loadEsbuild(): MinimalEsbuild {
  const req = createRequire(import.meta.url)
  const viteEntry = req.resolve('vite')
  return createRequire(viteEntry)('esbuild') as MinimalEsbuild
}

async function bundleAdapterToCjs(
  entryPoint: string,
  options: { keepNames: boolean; minify: boolean },
): Promise<string> {
  const esbuild = loadEsbuild()
  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: options.minify,
    keepNames: options.keepNames,
    external: ['playwright-core'],
  })
  return result.outputFiles[0].text
}

function loadCjsModuleFromSource<T>(code: string, filename: string): T {
  const mod = { exports: {} as T }
  const req = createRequire(filename)
  const wrapper = new Function('exports', 'require', 'module', '__filename', '__dirname', code)
  wrapper(mod.exports, req, mod, filename, dirname(filename))
  return mod.exports
}

function createMinimalZhihuGlobals() {
  const makeNode = (text: string) => ({
    textContent: text,
    cloneNode: () => ({
      textContent: text,
      querySelectorAll: () => [],
    }),
    querySelectorAll: () => [],
  })
  const editor = makeNode('测试正文')
  const titleInput = { value: '测试标题' }
  return {
    location: {
      href: 'https://zhuanlan.zhihu.com/p/123456/edit',
      hostname: 'zhuanlan.zhihu.com',
      pathname: '/p/123456/edit',
    },
    document: {
      querySelector: (selector: string) => {
        if (selector.includes('public-DraftEditor-content')) return editor
        if (selector.includes('textarea[placeholder')) return titleInput
        return null
      },
      querySelectorAll: () => [],
    },
    fetch: async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes('/api/v4/me')
          ? { url_token: 'alice' }
          : {
              id: 123456,
              title: '测试标题',
              content: '<p>测试正文</p>',
              author: { url_token: 'alice' },
            },
    }),
    DOMParser: class {
      parseFromString(html: string) {
        return {
          body: {
            textContent: html.replace(/<[^>]+>/gu, ''),
            querySelectorAll: () => [],
          },
        }
      }
    },
  }
}

describe('page.evaluate isolation safety net (Step 0)', () => {
  it('AST scan rejects callbacks that capture outer-scope bindings', () => {
    const badSource = `
      const OUTER_HELPER = (x: string) => x.trim()
      export async function broken(page: { evaluate: (fn: () => string) => Promise<string> }) {
        const localSelector = '.editor'
        return page.evaluate(() => OUTER_HELPER(document.querySelector(localSelector)?.textContent ?? ''))
      }
    `
    const found = findCapturedOuterBindingsInEvaluate(badSource, 'broken.ts')
    expect(found.map((v) => v.identifier).sort()).toEqual(['OUTER_HELPER', 'localSelector'])
  })

  it('AST scan confirms no article-publishing or playwright platform evaluate callback captures outer bindings', () => {
    const allViolations: string[] = []
    for (const file of collectTargetFiles()) {
      const text = readFileSync(file, 'utf8')
      const found = findCapturedOuterBindingsInEvaluate(text, file)
      for (const v of found) {
        allViolations.push(
          `${relative(ROOT_DIR, file)}:${v.line} ${v.callee} captures "${v.identifier}"`,
        )
      }
    }
    expect(allViolations).toEqual([])
  })

  it('isolated VM execution catches outer closures that naive Node fn() mocks hide', async () => {
    const outerValue = 'leaked'
    const leaky = () => outerValue
    await expect(runSerializedEvaluate(leaky, [])).rejects.toThrow(/outerValue is not defined/u)
  })

  it('bundled Zhihu adapter runs cleanly in isolated VM with keepNames:false and fails with keepNames:true', async () => {
    const entry = resolve(
      ROOT_DIR,
      'src/main/article-publishing/platforms/zhihu/zhihu-publishing-adapter.ts',
    )

    // 1. Production-safe bundle (keepNames: false, target: node22, minify: true) must pass
    const safeBundle = await bundleAdapterToCjs(entry, { keepNames: false, minify: true })
    const safeMod = loadCjsModuleFromSource<{
      ZhihuPublishingAdapter: new () => { probe: (page: unknown) => Promise<{ saveState: string }> }
    }>(safeBundle, entry)
    const safePage = {
      url: () => 'https://zhuanlan.zhihu.com/p/123456/edit',
      evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) =>
        runSerializedEvaluate(fn, arg === undefined ? [] : [arg], createMinimalZhihuGlobals()),
    }
    const probe = await new safeMod.ZhihuPublishingAdapter().probe(safePage)
    expect(probe.saveState).toBe('saved')

    // 2. Negative control: keepNames: true injects outer helper (__name) and MUST fail in isolated VM
    const unsafeBundle = await bundleAdapterToCjs(entry, { keepNames: true, minify: true })
    const unsafeMod = loadCjsModuleFromSource<{
      ZhihuPublishingAdapter: new () => { probe: (page: unknown) => Promise<unknown> }
    }>(unsafeBundle, entry)
    await expect(new unsafeMod.ZhihuPublishingAdapter().probe(safePage)).rejects.toThrow(
      /is not defined/u,
    )
  })
})
