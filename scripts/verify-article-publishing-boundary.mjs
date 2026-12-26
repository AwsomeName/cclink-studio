#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const rootDir = resolve(import.meta.dirname, '..')
const sourceDir = resolve(rootDir, 'src/main')

const platformDir = resolve(sourceDir, 'article-publishing/platforms')

/**
 * Strict allowlist of non-relative external packages permitted inside platforms/.
 * Any other bare package or Node built-in module is rejected by default.
 */
const ALLOWED_PLATFORM_EXTERNAL_PACKAGES = new Set(['playwright-core', 'markdown-it'])

/**
 * Module loading / builtin escape identifiers & property keys forbidden in platforms/.
 */
const FORBIDDEN_PLATFORM_LOADER_NAMES = new Set([
  'getBuiltinModule',
  'createRequire',
  'dlopen',
  'binding',
])

/**
 * Runtime escape globals forbidden anywhere in platforms/.
 */
const FORBIDDEN_PLATFORM_GLOBALS = new Set(['process', 'eval', 'Function', 'Reflect'])

/**
 * Host globals forbidden outside browser-side page.evaluate() callbacks.
 */
const FORBIDDEN_HOST_GLOBALS = new Set(['module', 'globalThis'])

const PLATFORM_IMPL_FILES = new Set([
  'src/main/article-publishing/xiaohongshu-draft-discovery.ts',
  'src/main/article-publishing/xiaohongshu-draft-recovery.ts',
  'src/main/article-publishing/xiaohongshu-local-draft.ts',
  'src/main/article-publishing/xiaohongshu-publication.ts',
  'src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/xiaohongshu-submission.ts',
  'src/main/article-publishing/xiaohongshu-upload-reobservation.ts',
])

/**
 * Ratcheted inventory of legacy host -> platform-implementation static imports.
 * New host files must NOT import platform-specific adapters, selectors, writers,
 * or submission observers directly; go through PublishingAdapterRegistry.
 * All 7 active platforms now have 0 host->platform edges; only disabled Xiaohongshu remains.
 */
const expectedLegacyHostImports = new Set([
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-submission.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/csdn-draft-recovery-coordinator.ts -> src/main/article-publishing/xiaohongshu-draft-recovery.ts',
  'src/main/mcp/modules/browser/index.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/article-publishing/xiaohongshu-draft-discovery.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
])

const ALLOWED_ASSEMBLY_FILES = new Set(['src/main/article-publishing/publishing-adapter.ts'])

async function listTsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listTsFiles(full)))
    else if (full.startsWith(platformDir + sep) && /\.[cm]?[jt]sx?$/u.test(entry.name))
      out.push(full)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

function isPlatformImplPath(relPath) {
  return (
    PLATFORM_IMPL_FILES.has(relPath) || relPath.startsWith('src/main/article-publishing/platforms/')
  )
}

function resolveImportPath(fromFile, specifier, repoRoot = rootDir) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const candidate = base.endsWith('.ts') ? base : `${base}.ts`
  return relative(repoRoot, candidate).replaceAll('\\', '/')
}

function unwrapExpression(node) {
  let current = node
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      (ts.isSatisfiesExpression && ts.isSatisfiesExpression(current)))
  ) {
    current = current.expression
  }
  return current
}

function resolveStaticString(node) {
  const unwrapped = unwrapExpression(node)
  if (!unwrapped) return null
  if (ts.isStringLiteralLike(unwrapped)) return unwrapped.text
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = resolveStaticString(unwrapped.left)
    const right = resolveStaticString(unwrapped.right)
    if (left !== null && right !== null) return left + right
  }
  return null
}

function isDescendantOf(node, ancestor) {
  let current = node
  while (current) {
    if (current === ancestor) return true
    current = current.parent
  }
  return false
}

function isInsidePageEvaluate(node, sf) {
  let current = node.parent
  while (current) {
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      current.expression.getText(sf).includes('page')
    ) {
      const method = current.expression.name.text
      const callbackArg =
        method === 'evaluate' || method === 'evaluateHandle'
          ? current.arguments[0]
          : method === 'evaluateAll'
            ? ts.isFunctionLike(current.arguments[0])
              ? current.arguments[0]
              : current.arguments[1]
            : undefined
      if (
        callbackArg &&
        ts.isFunctionLike(callbackArg) &&
        callbackArg.body &&
        isDescendantOf(node, callbackArg.body)
      ) {
        return true
      }
    }
    current = current.parent
  }
  return false
}

function isDirectRequireLiteralCall(identifierNode) {
  const parent = identifierNode.parent
  return Boolean(
    parent &&
    ts.isCallExpression(parent) &&
    parent.expression === identifierNode &&
    parent.arguments.length === 1 &&
    ts.isStringLiteralLike(parent.arguments[0]),
  )
}

function isNonReferenceIdentifier(node) {
  const parent = node.parent
  if (!parent) return false
  if (
    (ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return true
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true
  if (ts.isParameter(parent) && parent.name === node) return true
  return false
}

function isForbiddenLoaderKey(key) {
  return key === 'require' || FORBIDDEN_PLATFORM_LOADER_NAMES.has(key)
}

export function checkPlatformSandboxImport(fromRel, specifier, targetRel, failures) {
  if (fromRel.startsWith('src/main/article-publishing/pack/')) {
    if (targetRel && targetRel.startsWith('src/main/article-publishing/platforms/')) {
      failures.push(`适配包加载器禁止静态依赖 platforms/：${fromRel} -> ${targetRel}`)
    }
    return
  }
  if (!fromRel.startsWith('src/main/article-publishing/platforms/')) return
  if (!targetRel) {
    if (!ALLOWED_PLATFORM_EXTERNAL_PACKAGES.has(specifier)) {
      failures.push(`平台目录禁止导入未列入白名单的外部或内置模块：${fromRel} -> ${specifier}`)
    }
    return
  }
  const isPackEntry = fromRel === 'src/main/article-publishing/platforms/index.ts'
  const platformFolder = isPackEntry
    ? 'src/main/article-publishing/platforms/'
    : fromRel.split('/').slice(0, 5).join('/') + '/'
  const allowed =
    targetRel.startsWith(platformFolder) ||
    targetRel.startsWith('src/shared/') ||
    targetRel === 'src/main/article-publishing/publishing-page-types.ts' ||
    targetRel === 'src/main/article-publishing/publishing-platform-contract.ts'
  if (!allowed) {
    failures.push(`平台目录只能依赖契约、共享纯函数与同平台文件：${fromRel} -> ${targetRel}`)
  }
}

export function inspectSourceFileBoundary(filePath, sourceText, repoRoot = rootDir) {
  const fromRel = relative(repoRoot, filePath).replaceAll('\\', '/')
  const failures = []
  const legacyHostImports = []
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)

  const checkSpecifier = (specifier) => {
    const targetRel = resolveImportPath(filePath, specifier, repoRoot)
    checkPlatformSandboxImport(fromRel, specifier, targetRel, failures)
    if (!targetRel) return
    if (
      !isPlatformImplPath(fromRel) &&
      !ALLOWED_ASSEMBLY_FILES.has(fromRel) &&
      isPlatformImplPath(targetRel)
    ) {
      legacyHostImports.push(`${fromRel} -> ${targetRel}`)
    }
  }

  for (const stmt of sf.statements) {
    if (
      (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      checkSpecifier(stmt.moduleSpecifier.text)
    }
  }

  if (fromRel.startsWith('src/main/article-publishing/platforms/')) {
    const visit = (node) => {
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        checkSpecifier(node.argument.literal.text)
      }
      if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
        checkSpecifier(node.expression.text)
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        const specifier = node.arguments[0]
        if (specifier && ts.isStringLiteralLike(specifier)) {
          checkSpecifier(specifier.text)
        } else if (
          // CSDN reads its own URL-filtered editor module inside page.evaluate.
          !(
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            fromRel === 'src/main/article-publishing/platforms/csdn/csdn-publishing-adapter.ts' &&
            specifier?.getText(sf) === 'entryScripts[0]' &&
            ts.findAncestor(
              node,
              (parent) =>
                ts.isCallExpression(parent) && parent.expression.getText(sf) === 'page.evaluate',
            )
          )
        ) {
          failures.push(`平台目录禁止无法静态核验的模块加载：${fromRel} -> ${node.getText(sf)}`)
        }
      }
      if (ts.isPropertyAccessExpression(node)) {
        if (isForbiddenLoaderKey(node.name.text)) {
          failures.push(`平台目录禁止间接模块加载属性访问：${fromRel} -> ${node.getText(sf)}`)
        }
      }
      if (ts.isElementAccessExpression(node) && node.argumentExpression) {
        const staticKey = resolveStaticString(node.argumentExpression)
        if (staticKey !== null && isForbiddenLoaderKey(staticKey)) {
          failures.push(`平台目录禁止下标形式模块加载访问：${fromRel} -> ${node.getText(sf)}`)
        }
      }
      if (ts.isBindingElement(node)) {
        const propName = node.propertyName
        if (propName) {
          if (ts.isIdentifier(propName) && isForbiddenLoaderKey(propName.text)) {
            failures.push(`平台目录禁止解构模块加载属性：${fromRel} -> ${node.getText(sf)}`)
          } else if (ts.isStringLiteralLike(propName) && isForbiddenLoaderKey(propName.text)) {
            failures.push(`平台目录禁止字符串解构模块加载属性：${fromRel} -> ${node.getText(sf)}`)
          } else if (ts.isComputedPropertyName(propName)) {
            const staticKey = resolveStaticString(propName.expression)
            if (staticKey !== null && isForbiddenLoaderKey(staticKey)) {
              failures.push(`平台目录禁止计算属性解构模块加载：${fromRel} -> ${node.getText(sf)}`)
            }
          }
        } else if (ts.isIdentifier(node.name) && isForbiddenLoaderKey(node.name.text)) {
          failures.push(`平台目录禁止解构模块加载属性：${fromRel} -> ${node.getText(sf)}`)
        }
      }
      if (ts.isIdentifier(node) && !isNonReferenceIdentifier(node)) {
        if (node.text === 'require' && !isDirectRequireLiteralCall(node)) {
          failures.push(
            `平台目录禁止间接或别名使用 require：${fromRel} -> ${node.parent.getText(sf)}`,
          )
        }
        if (FORBIDDEN_PLATFORM_LOADER_NAMES.has(node.text)) {
          failures.push(`平台目录禁止使用内置模块加载入口：${fromRel} -> ${node.text}`)
        }
        if (FORBIDDEN_PLATFORM_GLOBALS.has(node.text)) {
          failures.push(`平台目录禁止访问受限运行时全局对象：${fromRel} -> ${node.text}`)
        }
        if (FORBIDDEN_HOST_GLOBALS.has(node.text) && !isInsidePageEvaluate(node, sf)) {
          failures.push(`平台目录禁止在宿主侧访问受限全局对象：${fromRel} -> ${node.text}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  return { failures, legacyHostImports }
}

async function runCli() {
  const failures = []
  const actualLegacyHostImports = new Set()

  for (const filePath of await listTsFiles(sourceDir)) {
    const sourceText = await readFile(filePath, 'utf8')
    const result = inspectSourceFileBoundary(filePath, sourceText, rootDir)
    failures.push(...result.failures)
    for (const edge of result.legacyHostImports) {
      actualLegacyHostImports.add(edge)
    }
  }

  const unexpected = [...actualLegacyHostImports]
    .filter((edge) => !expectedLegacyHostImports.has(edge))
    .sort()
  const stale = [...expectedLegacyHostImports]
    .filter((edge) => !actualLegacyHostImports.has(edge))
    .sort()

  if (unexpected.length > 0) {
    failures.push(`新增未登记的宿主 -> 平台实现静态依赖：\n  - ${unexpected.join('\n  - ')}`)
  }
  if (stale.length > 0) {
    failures.push(
      `存量违规清单已过期，请从 expectedLegacyHostImports 移除：\n  - ${stale.join('\n  - ')}`,
    )
  }

  if (failures.length > 0) {
    console.error('[verify:article-publishing-boundary] FAILED:')
    for (const failure of failures) {
      console.error(`- ${failure}`)
    }
    process.exit(1)
  }

  console.log(
    `article-publishing boundary check passed (legacy host->platform edges: ${actualLegacyHostImports.size}).`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runCli()
}
