import { workspaceRefKey } from '@shared/workspace-ref'
import type { AgentMountedResource } from '../../../types'
import {
  getEmbeddedEditorSurface,
  getFocusedEditorSurface,
  SEND_SELECTION_COMMAND_ID,
  type EditorContextSurface,
  type MarkdownEditorAction,
} from '../editor-context-surface'
import { useAgentStore } from '../../../stores/agent-store'
import { useTabStore } from '../../../stores/tab-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import type { Command } from '../../../stores/command-store'
import { useToastStore } from '../../../components/common/Toast'
import { useDiaryCalendar } from '../../workspace-open/diary-calendar-store'
import { useDiaryNavigation } from '../../workspace-open/personal-diary-navigation'
import {
  resolveDiaryDateByPath,
  resolveLocalWorkspaceDisplayName,
  useDiaryRecordCaptureStore,
} from '../../workspace-open/diary-record-capture'
import { MAX_FILE_RANGE_BYTES, MAX_FILE_RANGE_LINES } from '../../agent-conversations/payload'
import { hashMarkdownSnapshotSha256 } from '../../markdown/markdown-codec'
import { focusAgentComposer } from '../../markdown/markdown-navigation'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { copyRenderedImage } from '../../../utils/image-clipboard'
import type { CommandContext, ContextTarget } from '../context-target'
import { getEditorContextSurface } from '../editor-context-surface'
import type { MenuContribution } from '../menu-contribution-registry'
import type { MarkdownTableTarget } from '../../markdown/markdown-table-ops'
import { MARKDOWN_TABLE_COMMANDS } from './markdown-table-commands'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import {
  attachMarkdownImages,
  describeMarkdownImageAttach,
} from '../../agent-conversations/markdown-image-attachments'

type EditorTarget = Extract<ContextTarget, { kind: 'editor' | 'markdown-selection' }>

function editorTarget(context?: CommandContext): EditorTarget | null {
  const target = context?.target
  return target?.kind === 'editor' || target?.kind === 'markdown-selection' ? target : null
}

function targetRange(target: EditorTarget) {
  return target.kind === 'editor' ? target.range : target.range
}

function activeEditorSurface(tabId: string) {
  const tabState = useTabStore.getState()
  const tab = tabState.tabs.find((item) => item.id === tabId)
  if (tab) {
    if (tabState.activeTabId !== tabId || tab.type !== 'editor') {
      throw new Error('编辑器 Tab 已切换')
    }
  } else {
    // Editors embedded in the diary workspace pages (今天 / 主页 / 日记 / 计划) have no tab of their own;
    // their id is page-scoped, so the home tab hosting them must be the active one.
    const active = tabState.tabs.find((item) => item.id === tabState.activeTabId)
    if (active?.type !== 'workspace-home') throw new Error('编辑器 Tab 已切换')
  }
  const surface = getEditorContextSurface(tabId)
  if (!surface) throw new Error('编辑器操作面已销毁')
  return surface
}

function resolveSurface(context?: CommandContext) {
  const target = editorTarget(context)
  if (!target) throw new Error('编辑器目标已失效')
  const surface = activeEditorSurface(target.tabId)
  const expected = targetRange(target)?.selectedText ?? ''
  if (expected && surface.getSelectionText() !== expected) throw new Error('编辑器选区已变化')
  return { target, surface }
}

function imageTarget(context?: CommandContext) {
  const target = context?.target
  return target?.kind === 'rendered-image' ||
    (target?.kind === 'altium-drawing' && target.imageSrc) ||
    (target?.kind === 'editor' && target.editorKind === 'markdown' && target.imageSrc)
    ? target
    : null
}

// The image under the pointer can differ from the editor selection, especially in the viewer.
function resolveImageSource(context?: CommandContext): string {
  const target = imageTarget(context)
  if (!target?.imageSrc) throw new Error('图片目标已失效')
  if (target.kind !== 'altium-drawing' && target.tabId) activeEditorSurface(target.tabId)
  return target.imageSrc
}

function canUseSelection(context?: CommandContext): boolean {
  const target = editorTarget(context)
  return Boolean(target && targetRange(target)?.selectedText)
}

async function mountSelection(context?: CommandContext): Promise<void> {
  const { target } = resolveSurface(context)
  const range = targetRange(target)
  if (!range) throw new Error('编辑器选区已失效')
  const lineCount = range.endLine - range.startLine + 1
  const bytes = new TextEncoder().encode(range.sourceSnapshot).byteLength
  if (lineCount > MAX_FILE_RANGE_LINES || bytes > MAX_FILE_RANGE_BYTES) {
    throw new Error(`选区最多 ${MAX_FILE_RANGE_LINES} 行且不超过 ${MAX_FILE_RANGE_BYTES / 1024}KB`)
  }

  const agentStore = useAgentStore.getState()
  const conversationId = agentStore.activeConversationId
  const activeConversation = agentStore.conversations[agentStore.activeConversationId]
  const activeWorkspaceKey = activeConversation?.runtime.workspaceRef
    ? workspaceRefKey(activeConversation.runtime.workspaceRef)
    : null
  if (target.workspaceKey !== activeWorkspaceKey) throw new Error('当前会话已切换到其他项目')
  const snapshotHash = await hashMarkdownSnapshotSha256(range.sourceSnapshot)
  resolveSurface(context)
  if (useAgentStore.getState().activeConversationId !== conversationId) {
    throw new Error('当前会话已切换')
  }
  const name = target.filePath.split('/').pop() ?? '未命名'
  const label = `${name}:L${range.startLine}-L${range.endLine}`
  const alreadyMounted = useAgentStore
    .getState()
    .conversations[
      conversationId
    ]?.mountedResources?.some((item) => item.kind === 'file-range' && item.label === label && item.ref.type === 'file-range' && item.ref.snapshotHash === snapshotHash && item.ref.selectedText === range.selectedText)
  if (alreadyMounted) {
    useUIStore.getState().setAgentPanelMode('right', 'user')
    useToastStore.getState().show('这段内容已在会话中', 'info')
    requestAnimationFrame(focusAgentComposer)
    return
  }
  const resource: AgentMountedResource = {
    id: `file-range:${target.filePath || target.tabId}:${range.startLine}:${range.endLine}:${Date.now()}`,
    kind: 'file-range',
    label,
    detail: `${target.filePath || '未保存文档'} 第 ${range.startLine}-${range.endLine} 行`,
    ref: {
      type: 'file-range',
      path: target.filePath || undefined,
      tabId: target.tabId,
      ...(target.kind === 'editor' && target.editorKind === 'markdown'
        ? { format: 'markdown' as const }
        : {}),
      startLine: range.startLine,
      endLine: range.endLine,
      startColumn: range.startColumn,
      endColumn: range.endColumn,
      selectedText: range.selectedText,
      sourceSnapshot: range.sourceSnapshot,
      snapshotHash,
      dirty: target.dirty,
    },
  }
  useAgentStore.getState().addMountedResource(resource, conversationId)
  useUIStore.getState().setAgentPanelMode('right', 'user')
  // Pictures in the selection go along as images, not just as paths in the text.
  const images =
    target.filePath && isMarkdownDocumentPath(target.filePath)
      ? await attachMarkdownImages({
          conversationId,
          markdown: range.sourceSnapshot,
          documentPath: target.filePath,
          workspaceRoot: target.workspaceKey,
        })
      : null
  const extra = images ? describeMarkdownImageAttach(images) : ''
  useToastStore.getState().show(extra ? `已添加到会话，${extra}` : '已添加到会话', 'success')
  requestAnimationFrame(focusAgentComposer)
}

/**
 * ⌘L and the command palette carry no target: use the focused editor's own selection. Problems
 * surface as a toast here because a shortcut has no menu to show a disabled reason in.
 */
function selectionSurface(): EditorContextSurface | null {
  const focused = getFocusedEditorSurface()
  if (focused) return focused
  // The palette takes focus away; the active editor still holds its selection.
  const tab = useTabStore.getState().getActiveTab()
  if (tab?.type === 'editor') return getEditorContextSurface(tab.id)
  if (tab?.type === 'workspace-home') return getEmbeddedEditorSurface()
  return null
}

async function sendSelection(context?: CommandContext): Promise<void> {
  if (editorTarget(context)) return mountSelection(context)
  const target = selectionSurface()?.getSelectionTarget?.() ?? null
  if (!target?.range?.selectedText) {
    useToastStore.getState().show('先在编辑器里选中要添加到会话的内容', 'info')
    return
  }
  try {
    await mountSelection({ source: context?.source ?? 'shortcut', target })
  } catch (error) {
    useToastStore
      .getState()
      .show(error instanceof Error ? error.message : '无法添加到会话', 'error')
  }
}

function tableTarget(context?: CommandContext): MarkdownTableTarget | null {
  const target = editorTarget(context)
  return target?.kind === 'editor' && target.editorKind === 'markdown'
    ? (target.table ?? null)
    : null
}

function runTableAction(context: CommandContext | undefined, action: MarkdownEditorAction): void {
  const { surface } = resolveSurface(context)
  if (!surface.runMarkdownAction?.(action)) throw new Error('表格选区已变化')
}

/** Context-only action for recording a selected diary passage into a long-term plan on Home. */
export const RECORD_TO_HOME_COMMAND_ID = 'diary.recordToHome'

function resolveRecordToHomeContext(context?: CommandContext) {
  const target = editorTarget(context)
  if (!target || !target.filePath) return null
  const range = targetRange(target)
  if (!range?.selectedText?.trim()) return null

  const page = useDiaryNavigation.getState().page
  if (page !== '今天' && page !== '日记') return null
  const expectedTabId = page === '今天' ? `today:${target.filePath}` : `day:${target.filePath}`
  if (target.tabId !== expectedTabId) return null

  const tabState = useTabStore.getState()
  const activeTab = tabState.tabs.find((item) => item.id === tabState.activeTabId)
  if (activeTab?.type !== 'workspace-home' || activeTab.settingsSection) return null

  const workspaceState = useWorkspaceStore.getState()
  const activeRef = workspaceState.activeWorkspaceRef
  if (activeRef.kind !== 'local' || target.workspaceKey !== workspaceRefKey(activeRef)) {
    return null
  }
  if (workspaceState.settingsSnapshot?.workspacePath !== activeRef.path) return null
  if (workspaceState.settingsSnapshot?.settings.type !== 'diary') return null

  const diaryDate = resolveDiaryDateByPath(useDiaryCalendar.getState().days, target.filePath)
  if (!diaryDate) return null

  return {
    target,
    range,
    workspacePath: activeRef.path,
    planDirectory: workspaceState.settingsSnapshot.settings.diary?.planDirectory ?? '计划',
    diaryDate,
  }
}

function openRecordToHomePopover(context?: CommandContext): void {
  const resolved = resolveRecordToHomeContext(context)
  if (!resolved) throw new Error('当前日记选区不可记到主页')
  const { surface } = resolveSurface(context)
  const rawMarkdown = surface.getSelectionRecordMarkdown?.()
  const selectedText = rawMarkdown && rawMarkdown.trim() ? rawMarkdown : resolved.range.selectedText
  if (!selectedText.trim()) throw new Error('选中的日记内容为空')

  const rect = surface.getSelectionRect?.() ?? null
  const fallbackX = Math.round((typeof window !== 'undefined' ? window.innerWidth : 1280) / 3)
  const fallbackY = Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) / 2)
  const anchor = rect
    ? { x: Math.round(rect.left), y: Math.round(rect.bottom + 6) }
    : { x: fallbackX, y: fallbackY }

  useDiaryRecordCaptureStore.getState().openCapture({
    workspacePath: resolved.workspacePath,
    workspaceName: resolveLocalWorkspaceDisplayName(resolved.workspacePath),
    planDirectory: resolved.planDirectory,
    diaryDate: resolved.diaryDate,
    diaryFilePath: resolved.target.filePath,
    selectedText,
    anchor,
    returnFocus: surface.focus ? () => surface.focus?.() : null,
  })
}

export function createEditorContextCommands(): Command[] {
  return [
    ...MARKDOWN_TABLE_COMMANDS.map(
      (spec): Command => ({
        id: spec.id,
        label: spec.label,
        shortcut: spec.shortcut,
        contextOnly: true,
        category: '编辑器',
        risk: spec.destructive ? 'destructive' : 'local-write',
        visible: (context) => {
          const table = tableTarget(context)
          return Boolean(table && spec.scopes.includes(table.scope))
        },
        enabled: spec.blocked
          ? (context) => {
              const table = tableTarget(context)
              const reason = table ? spec.blocked?.(table) : '表格目标已失效'
              return { enabled: !reason, reason: reason ?? undefined }
            }
          : undefined,
        checked: spec.checked
          ? (context) => {
              const table = tableTarget(context)
              return Boolean(table && spec.checked?.(table))
            }
          : undefined,
        action: (context) => runTableAction(context, spec.action),
      }),
    ),
    {
      id: 'editor.cut',
      label: '剪切',
      contextOnly: true,
      category: '编辑器',
      risk: 'local-write',
      enabled: canUseSelection,
      action: (context) => resolveSurface(context).surface.cut(),
    },
    {
      id: 'editor.copy',
      label: '复制',
      contextOnly: true,
      category: '编辑器',
      visible: (context) => !imageTarget(context),
      enabled: canUseSelection,
      action: (context) => resolveSurface(context).surface.copy(),
    },
    {
      id: 'editor.paste',
      label: '粘贴',
      contextOnly: true,
      category: '编辑器',
      risk: 'local-write',
      action: (context) => resolveSurface(context).surface.paste(),
    },
    {
      id: 'editor.selectAll',
      label: '全选',
      contextOnly: true,
      category: '编辑器',
      action: (context) => {
        if (!context?.target && (context?.source === 'shortcut' || context?.source === 'toolbar')) {
          getFocusedEditorSurface()?.selectAll()
          return
        }
        resolveSurface(context).surface.selectAll()
      },
    },
    {
      id: 'editor.copyLinkAddress',
      label: '复制链接地址',
      contextOnly: true,
      category: '编辑器',
      visible: (context) => {
        const target = editorTarget(context)
        return Boolean(target?.kind === 'editor' && target.linkUrl)
      },
      action: async (context) => {
        const { target } = resolveSurface(context)
        if (target.kind !== 'editor' || !target.linkUrl) throw new Error('链接目标已失效')
        await copyTextToClipboard(target.linkUrl)
      },
    },
    {
      id: 'editor.copyImage',
      label: '复制图片',
      contextOnly: true,
      category: '编辑器',
      visible: (context) => Boolean(imageTarget(context)),
      action: async (context) => {
        await copyRenderedImage(resolveImageSource(context))
        useToastStore.getState().show('图片已复制', 'success')
      },
    },
    {
      id: 'editor.copyImageSource',
      label: '复制图片来源',
      contextOnly: true,
      category: '编辑器',
      visible: (context) => Boolean(imageTarget(context)),
      action: async (context) => copyTextToClipboard(resolveImageSource(context)),
    },
    {
      id: SEND_SELECTION_COMMAND_ID,
      label: '添加到会话',
      category: '编辑器',
      configurable: true,
      shortcutPolicy: {
        scope: 'editor',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyL', modifiers: ['primary'] }],
      },
      enabled: (context) => {
        const target = editorTarget(context)
        // Without a target (⌘L, palette) the action reads the editor's selection itself.
        if (!target) return true
        const range = targetRange(target)
        if (!range) return false
        const lineCount = range.endLine - range.startLine + 1
        const bytes = new TextEncoder().encode(range.sourceSnapshot).byteLength
        return {
          enabled: lineCount <= MAX_FILE_RANGE_LINES && bytes <= MAX_FILE_RANGE_BYTES,
          reason: `选区最多 ${MAX_FILE_RANGE_LINES} 行且不超过 ${MAX_FILE_RANGE_BYTES / 1024}KB`,
        }
      },
      action: sendSelection,
    },
    {
      id: RECORD_TO_HOME_COMMAND_ID,
      label: '记到主页…',
      contextOnly: true,
      category: '日记',
      risk: 'local-write',
      visible: (context) => resolveRecordToHomeContext(context) !== null,
      action: openRecordToHomePopover,
    },
  ]
}

export const editorMenuContributions: MenuContribution[] = [
  ...MARKDOWN_TABLE_COMMANDS.map(
    (spec, index): MenuContribution => ({
      id: spec.id.replace('markdown.table.', 'editor.table-'),
      targetKinds: ['editor'],
      group: spec.group,
      order: (index + 1) * 10,
      commandId: spec.id,
    }),
  ),
  {
    id: 'editor.cut',
    targetKinds: ['editor', 'markdown-selection'],
    group: '20-edit',
    order: 10,
    commandId: 'editor.cut',
  },
  {
    id: 'editor.copy',
    targetKinds: ['editor', 'markdown-selection'],
    group: '20-edit',
    order: 20,
    commandId: 'editor.copy',
  },
  {
    id: 'editor.paste',
    targetKinds: ['editor', 'markdown-selection'],
    group: '20-edit',
    order: 30,
    commandId: 'editor.paste',
  },
  {
    id: 'editor.select-all',
    targetKinds: ['editor', 'markdown-selection'],
    group: '20-edit',
    order: 40,
    commandId: 'editor.selectAll',
  },
  {
    id: 'editor.copy-link-address',
    targetKinds: ['editor'],
    group: '40-copy',
    order: 10,
    commandId: 'editor.copyLinkAddress',
  },
  {
    id: 'editor.copy-image',
    targetKinds: ['editor', 'rendered-image', 'altium-drawing'],
    group: '01-image',
    order: 10,
    commandId: 'editor.copyImage',
  },
  {
    id: 'editor.copy-image-source',
    targetKinds: ['editor', 'rendered-image'],
    group: '01-image',
    order: 20,
    commandId: 'editor.copyImageSource',
  },
  {
    id: 'editor.send-selection',
    targetKinds: ['editor', 'markdown-selection'],
    group: '40-send',
    order: 10,
    commandId: SEND_SELECTION_COMMAND_ID,
  },
  {
    id: 'editor.record-to-home',
    targetKinds: ['editor', 'markdown-selection'],
    group: '40-send',
    order: 20,
    commandId: RECORD_TO_HOME_COMMAND_ID,
  },
  {
    id: 'editor.save-as',
    targetKinds: ['editor', 'markdown-selection'],
    group: '90-manage',
    order: 10,
    commandId: 'workbench.saveAs',
    icon: '💾',
    // 今天、计划等页面里的编辑器固定对应自己的文件
    when: (context) => {
      const tabId = editorTarget(context)?.tabId
      return useTabStore.getState().tabs.some((tab) => tab.id === tabId && tab.type === 'editor')
    },
  },
]
