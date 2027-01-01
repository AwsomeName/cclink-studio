#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import ts from 'typescript'

const rootDir = resolve(import.meta.dirname, '..')
const sourceDir = resolve(rootDir, 'src')

const expectedRendererContextMenuOwners = new Set([
  'src/renderer/src/App.tsx',
  'src/renderer/src/components/activity-bar/activity-entry.tsx',
  'src/renderer/src/components/common/ConversationMessageRenderer.tsx',
  'src/renderer/src/components/common/MessageImageCard.tsx',
  'src/renderer/src/components/common/ResizeHandle.tsx',
  'src/renderer/src/components/data-sources/DataSourceQueryTab.tsx',
  'src/renderer/src/components/data-sources/DataSourcesPanel.tsx',
  'src/renderer/src/components/project-strip/ProjectStrip.tsx',
  'src/renderer/src/components/settings/SettingsRow.tsx',
  'src/renderer/src/components/sidebar/FileTree.tsx',
  'src/renderer/src/components/sidebar/HardwareProductionSection.tsx',
  'src/renderer/src/components/sidebar/Sidebar.tsx',
  'src/renderer/src/components/status-bar/StatusBar.tsx',
  'src/renderer/src/components/topbar/ConversationQuickSwitcher.tsx',
  'src/renderer/src/components/workbench/AltiumPreview.tsx',
  'src/renderer/src/components/workbench/AndroidDisplay.tsx',
  'src/renderer/src/components/workbench/ImagePreviewView.tsx',
  'src/renderer/src/components/workbench/use-page-screenshot.tsx',
  'src/renderer/src/components/workbench/SourceTextEditor.tsx',
  'src/renderer/src/components/workbench/MarkdownEditor.tsx',
  // The image viewer forwards its portal event to MarkdownEditor's shared menu.
  'src/renderer/src/features/markdown/MarkdownImage.tsx',
  'src/renderer/src/features/markdown/markdown-source-pane.tsx',
  'src/renderer/src/components/workbench/TabBar.tsx',
  'src/renderer/src/features/remote-desktop/DesktopLaunchButton.tsx',
  'src/renderer/src/components/workbench/WorkbenchContent.tsx',
  'src/renderer/src/features/agent-conversations/local-session-sidebar.tsx',
  'src/renderer/src/features/agent-conversations/pasted-text-cards.test.tsx',
  'src/renderer/src/features/agent-conversations/pasted-text-cards.tsx',
  'src/renderer/src/features/agent-conversations/project-sessions-dock.tsx',
  'src/renderer/src/features/agent-conversations/session-sidebar-primitives.tsx',
  'src/renderer/src/features/voice-bar/VoiceBarTopbarEntry.tsx',
  'src/renderer/src/features/context-actions/app-development-context-surface.ts',
  'src/renderer/src/features/context-actions/use-conversation-selection-menu.ts',
  'src/renderer/src/features/context-actions/use-register-context-actions.ts',
  'src/renderer/src/features/hosting/PageRow.tsx',
  'src/renderer/src/features/local-browse/FolderBrowserTab.tsx',
  'src/renderer/src/features/media-production/video-file-actions.tsx',
  // Portaled view controls only stop propagation to the Workbench Tab menu.
  'src/renderer/src/features/remote-desktop/desktop-controls.tsx',
])
const expectedNativeMenuOwners = new Set([
  'src/main/browser/browser-context-menu.ts',
  'src/main/runtime/mac-command-menu.ts', // macOS application menu only, never a popup.
])
const expectedContextMenuStores = new Set([
  'src/renderer/src/features/context-actions/context-menu-store.ts',
])

async function listSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await listSourceFiles(path)))
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path)
  }
  return files
}

function propertyName(node) {
  if (!node?.name) return null
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) return node.name.text
  return null
}

function compareSets(actual, expected, label, failures) {
  const unexpected = [...actual].filter((value) => !expected.has(value)).sort()
  const missing = [...expected].filter((value) => !actual.has(value)).sort()
  if (unexpected.length > 0) failures.push(`${label} 未登记：${unexpected.join(', ')}`)
  if (missing.length > 0) failures.push(`${label} 库存失效：${missing.join(', ')}`)
}

const rendererOwners = new Set()
const nativeMenuOwners = new Set()
const contextMenuStores = new Set()
const legacyMenuFiles = []

for (const filePath of await listSourceFiles(sourceDir)) {
  const projectPath = relative(rootDir, filePath)
  const source = await readFile(filePath, 'utf8')
  if (projectPath === 'src/main/runtime/mac-command-menu.ts' && /\.popup\s*\(/.test(source)) {
    throw new Error('The macOS application menu must not open context menus')
  }
  if (/(^|\/)(ContextMenu|TabContextMenu)\.tsx$/.test(projectPath)) {
    legacyMenuFiles.push(projectPath)
  }
  if (/create\s*<\s*ContextMenuState\s*>/.test(source)) contextMenuStores.add(projectPath)

  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const visit = (node) => {
    // Document-level listeners also open the shared menu, without a JSX attribute.
    if (
      projectPath.startsWith('src/renderer/') &&
      !/\.test\.tsx?$/.test(projectPath) &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'addEventListener' &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text === 'contextmenu'
    ) {
      rendererOwners.add(projectPath)
    }
    if (ts.isJsxAttribute(node) && node.name.text === 'onContextMenu') {
      rendererOwners.add(projectPath)
    }
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      ['onContextMenu', 'contextmenu'].includes(propertyName(node))
    ) {
      rendererOwners.add(projectPath)
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sourceFile) === 'Menu' &&
      node.expression.name.text === 'buildFromTemplate'
    ) {
      nativeMenuOwners.add(projectPath)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
}

const failures = []
compareSets(
  rendererOwners,
  expectedRendererContextMenuOwners,
  'Renderer context-menu owner',
  failures,
)
compareSets(nativeMenuOwners, expectedNativeMenuOwners, 'Native context-menu owner', failures)
compareSets(contextMenuStores, expectedContextMenuStores, 'ContextMenu Store owner', failures)
if (legacyMenuFiles.length > 0) failures.push(`发现遗留菜单组件：${legacyMenuFiles.join(', ')}`)

if (failures.length > 0) {
  console.error('Context action boundary verification failed:')
  failures.forEach((failure) => console.error(`- ${failure}`))
  console.error('新增区域必须更新 docs/ops/context-action-inventory.md 与本脚本库存。')
  process.exit(1)
}

console.log(
  `Context action boundary verification passed: renderer=${rendererOwners.size}, native=${nativeMenuOwners.size}, stores=${contextMenuStores.size}`,
)
