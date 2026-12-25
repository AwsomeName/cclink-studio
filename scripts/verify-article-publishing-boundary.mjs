#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'

const rootDir = resolve(import.meta.dirname, '..')
const sourceDir = resolve(rootDir, 'src/main')

const PLATFORM_IMPL_FILES = new Set([
  'src/main/article-publishing/bilibili-composer-recovery.ts',
  'src/main/article-publishing/bilibili-independent-draft.ts',
  'src/main/article-publishing/bilibili-publication.ts',
  'src/main/article-publishing/bilibili-publishing-adapter.ts',
  'src/main/article-publishing/bilibili-upload-receipt.ts',
  'src/main/article-publishing/csdn-initial-draft-save.ts',
  'src/main/article-publishing/csdn-publishing-adapter.ts',
  'src/main/article-publishing/jike-publication.ts',
  'src/main/article-publishing/jike-publishing-adapter.ts',
  'src/main/article-publishing/juejin-publishing-adapter.ts',
  'src/main/article-publishing/toutiao-draft-recovery.ts',
  'src/main/article-publishing/toutiao-publication-review.ts',
  'src/main/article-publishing/toutiao-publication.ts',
  'src/main/article-publishing/toutiao-publishing-adapter.ts',
  'src/main/article-publishing/toutiao-submission.ts',
  'src/main/article-publishing/toutiao-unsubmitted-upload.ts',
  'src/main/article-publishing/weibo-composer-recovery.ts',
  'src/main/article-publishing/weibo-publication.ts',
  'src/main/article-publishing/weibo-publishing-adapter.ts',
  'src/main/article-publishing/weibo-unsubmitted-task.ts',
  'src/main/article-publishing/xiaohongshu-draft-discovery.ts',
  'src/main/article-publishing/xiaohongshu-draft-recovery.ts',
  'src/main/article-publishing/xiaohongshu-local-draft.ts',
  'src/main/article-publishing/xiaohongshu-publication.ts',
  'src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/xiaohongshu-submission.ts',
  'src/main/article-publishing/xiaohongshu-upload-reobservation.ts',
  'src/main/article-publishing/zhihu-publishing-adapter.ts',
  'src/main/playwright/bilibili-body-input.ts',
  'src/main/playwright/bilibili-image-upload.ts',
  'src/main/playwright/juejin-editor-mode.ts',
  'src/main/playwright/toutiao-draft-input.ts',
])

/**
 * Ratcheted inventory of legacy host -> platform-implementation static imports.
 * New host files must NOT import platform-specific adapters, selectors, writers,
 * or submission observers directly; go through PublishingAdapterRegistry.
 * As Step 2–3 migrate platforms into src/main/article-publishing/platforms/<id>/,
 * entries must only shrink (removing an entry here when the import is removed).
 */
const expectedLegacyHostImports = new Set([
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/bilibili-publication.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/bilibili-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/bilibili-upload-receipt.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/csdn-initial-draft-save.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/csdn-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/jike-publication.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/jike-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/toutiao-publication-review.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/toutiao-publication.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/toutiao-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/toutiao-submission.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/weibo-publication.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/weibo-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/xiaohongshu-submission.ts',
  'src/main/article-publishing/article-publishing-browser-policy.ts -> src/main/article-publishing/zhihu-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/bilibili-composer-recovery.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/bilibili-publication.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/bilibili-publishing-adapter.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/jike-publication.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/toutiao-publication-review.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/weibo-composer-recovery.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/weibo-publication.ts',
  'src/main/article-publishing/article-publishing-service.ts -> src/main/article-publishing/xiaohongshu-publishing-adapter.ts',
  'src/main/article-publishing/csdn-draft-recovery-coordinator.ts -> src/main/article-publishing/csdn-publishing-adapter.ts',
  'src/main/article-publishing/csdn-draft-recovery-coordinator.ts -> src/main/article-publishing/toutiao-draft-recovery.ts',
  'src/main/article-publishing/csdn-draft-recovery-coordinator.ts -> src/main/article-publishing/xiaohongshu-draft-recovery.ts',
  'src/main/mcp/modules/browser/index.ts -> src/main/article-publishing/bilibili-upload-receipt.ts',
  'src/main/mcp/modules/browser/index.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/article-publishing/xiaohongshu-draft-discovery.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/article-publishing/xiaohongshu-publish-control.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/playwright/bilibili-body-input.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/playwright/bilibili-image-upload.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/playwright/juejin-editor-mode.ts',
  'src/main/playwright/playwright-actions.ts -> src/main/playwright/toutiao-draft-input.ts',
  'src/main/web-affairs/article-publishing-checkpoint-rules.ts -> src/main/article-publishing/bilibili-publication.ts',
  'src/main/web-affairs/article-publishing-checkpoint-rules.ts -> src/main/article-publishing/jike-publication.ts',
  'src/main/web-affairs/article-publishing-checkpoint-rules.ts -> src/main/article-publishing/toutiao-publication.ts',
  'src/main/web-affairs/article-publishing-checkpoint-rules.ts -> src/main/article-publishing/weibo-publication.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/bilibili-independent-draft.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/bilibili-publication.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/bilibili-publishing-adapter.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/jike-publication.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/toutiao-publication.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/toutiao-unsubmitted-upload.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/weibo-publication.ts',
  'src/main/web-affairs/web-affair-service.ts -> src/main/article-publishing/weibo-unsubmitted-task.ts',
])

const ALLOWED_ASSEMBLY_FILES = new Set(['src/main/article-publishing/publishing-adapter.ts'])

async function listTsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listTsFiles(full)))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

function isPlatformImplPath(relPath) {
  return (
    PLATFORM_IMPL_FILES.has(relPath) ||
    relPath.startsWith('src/main/article-publishing/platforms/')
  )
}

function resolveImportPath(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const candidate = base.endsWith('.ts') ? base : `${base}.ts`
  return relative(rootDir, candidate).replaceAll('\\', '/')
}

function checkPlatformSandboxImport(fromRel, specifier, targetRel, failures) {
  if (!fromRel.startsWith('src/main/article-publishing/platforms/')) return
  if (specifier === 'electron' || specifier.startsWith('electron/')) {
    failures.push(`平台目录禁止依赖 Electron：${fromRel} -> ${specifier}`)
    return
  }
  if (!targetRel) return
  const platformFolder = fromRel.split('/').slice(0, 5).join('/') + '/'
  const allowed =
    targetRel.startsWith(platformFolder) ||
    targetRel.startsWith('src/shared/') ||
    targetRel === 'src/main/article-publishing/publishing-page-types.ts' ||
    targetRel === 'src/main/article-publishing/publishing-adapter.ts'
  if (!allowed) {
    failures.push(`平台目录只能依赖契约、共享纯函数与同平台文件：${fromRel} -> ${targetRel}`)
  }
}

const failures = []
const actualLegacyHostImports = new Set()

for (const filePath of await listTsFiles(sourceDir)) {
  const fromRel = relative(rootDir, filePath).replaceAll('\\', '/')
  const sourceText = await readFile(filePath, 'utf8')
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)

  const checkSpecifier = (specifier) => {
    const targetRel = resolveImportPath(filePath, specifier)
    checkPlatformSandboxImport(fromRel, specifier, targetRel, failures)
    if (!targetRel) return
    if (
      !isPlatformImplPath(fromRel) &&
      !ALLOWED_ASSEMBLY_FILES.has(fromRel) &&
      isPlatformImplPath(targetRel)
    ) {
      actualLegacyHostImports.add(`${fromRel} -> ${targetRel}`)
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
  failures.push(`存量违规清单已过期，请从 expectedLegacyHostImports 移除：\n  - ${stale.join('\n  - ')}`)
}

if (failures.length > 0) {
  console.error('article-publishing boundary check failed:\n' + failures.join('\n'))
  process.exit(1)
}

console.log(
  `article-publishing boundary check passed (legacy host->platform edges: ${actualLegacyHostImports.size}).`,
)
