import { resolveConversationSelection } from '../conversation-selection'
import { mountTerminalSelection } from './terminal-context-actions'
import { insertCurrentReference, showInserted } from '../../agent-composer/current-reference'
import { resolveRemoteWorkspaceFilePath } from '@shared/remote-file-path'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { remoteSelectionTarget, insertRemoteSelection } from '../../agent-composer/remote-selection'
import { insertLocalSelection } from '../../agent-composer/local-selection'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { AgentMountedResource } from '../../../types'
import {
  getActiveEditorSurface,
  getEditorContextSurface,
  getFocusedEditorSurface,
  SEND_SELECTION_COMMAND_ID,
  type MarkdownEditorAction,
} from '../editor-context-surface'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { useTabStore } from '../../../stores/tab-store'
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
import {
  revealAgentChatAndFocus,
  revealChatLayout,
  selectedProjectConversation,
  selectionMountConversation,
} from '../../agent-conversations/project-conversations'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { copyRenderedImage } from '../../../utils/image-clipboard'
import type { CommandContext, ContextTarget } from '../context-target'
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

function requireActiveEditorSurface(tabId: string) {
  const surface = getActiveEditorSurface(tabId)
  if (!surface) {
    if (!getEditorContextSurface(tabId)) throw new Error('编辑器操作面已销毁')
    throw new Error('编辑器 Tab 已切换')
  }
  return surface
}

function resolveSurface(context?: CommandContext) {
  const target = editorTarget(context)
  if (!target) throw new Error('编辑器目标已失效')
  const surface = requireActiveEditorSurface(target.tabId)
  const expected = target.range?.selectedText ?? ''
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
  if (target.kind !== 'altium-drawing' && target.tabId) requireActiveEditorSurface(target.tabId)
  return target.imageSrc
}

function canUseSelection(context?: CommandContext): boolean {
  const target = editorTarget(context)
  return Boolean(target && target.range?.selectedText)
}

function selectionLimit(range: NonNullable<EditorTarget['range']>) {
  const lines = range.textOnly
    ? range.selectedText.split('\n').length
    : range.endLine - range.startLine + 1
  const bytes = new TextEncoder().encode(range.sourceSnapshot).byteLength
  return {
    enabled: lines <= MAX_FILE_RANGE_LINES && bytes <= MAX_FILE_RANGE_BYTES,
    reason: `选区最多 ${MAX_FILE_RANGE_LINES} 行且不超过 ${MAX_FILE_RANGE_BYTES / 1024}KB`,
  }
}

function mountWorkspace(target: EditorTarget) {
  const { activeWorkspaceRef, committing } = useWorkspaceStore.getState()
  if (committing || target.workspaceKey !== workspaceRefKey(activeWorkspaceRef)) {
    throw new Error('当前会话已切换到其他项目')
  }
  return activeWorkspaceRef
}

async function mountSelection(context?: CommandContext): Promise<void> {
  const { target, surface } = resolveSurface(context)
  const range = target.range
  if (!range) throw new Error('编辑器选区已失效')
  const limit = selectionLimit(range)
  if (!limit.enabled) throw new Error(limit.reason)

  const checkSelection = () => {
    if (resolveSurface(context).surface !== surface) throw new Error('编辑器已切换')
    // Equal text can occur at different positions, or in a table whose other
    // rows changed while the menu was open. Only attach the verified snapshot.
    if (surface.getSelectionTarget) {
      const current = surface.getSelectionTarget()
      if (
        !current?.range ||
        current.filePath !== target.filePath ||
        current.range.startLine !== range.startLine ||
        current.range.endLine !== range.endLine ||
        current.range.sourceSnapshot !== range.sourceSnapshot
      )
        throw new Error('编辑器选区已变化')
    }
  }

  const workspace = mountWorkspace(target)
  if (workspace.kind === 'remote') {
    const key = remoteSelectionTarget(workspace).key
    const snapshotHash = await hashMarkdownSnapshotSha256(range.sourceSnapshot)
    checkSelection()
    const active = mountWorkspace(target)
    if (active.kind !== 'remote' || !sameWorkspaceIdentity(active, workspace))
      throw Error('此选区属于其他工作空间')
    const full = resolveRemoteWorkspaceFilePath(workspace, target.filePath)
    if (!full) throw Error('此选区属于其他工作空间')
    const path = full
      .slice(workspace.path.replace(/[\\/]+$/, '').length)
      .replace(/^[\\/]+/, '')
      .replaceAll('\\', '/')
    const name = path.split('/').at(-1)
    const inserted = insertRemoteSelection(
      workspace,
      {
        id: target.tabId,
        kind: 'file-range',
        label: range.textOnly
          ? name + ' · 选区文字'
          : name + ':L' + range.startLine + '-L' + range.endLine,
        ref: {
          type: 'file-range',
          workspaceKey: target.workspaceKey,
          path,
          selectedText: range.selectedText,
          sourceSnapshot: range.sourceSnapshot,
          snapshotHash,
          dirty: target.dirty,
          ...(range.textOnly
            ? {}
            : {
                startLine: range.startLine,
                endLine: range.endLine,
                startColumn: range.startColumn,
                endColumn: range.endColumn,
              }),
        },
      },
      key,
    )
    if (inserted) useToastStore.getState().show('已放入输入框', 'success')
    revealAgentChatAndFocus()
    return
  }
  let destination = selectionMountConversation(workspace)
  if (!destination) {
    // A collapsed panel has no composer. Reveal without taking focus from the
    // editor until React has committed the chat and the selection is verified.
    const expectedId = selectedProjectConversation(useAgentStore.getState(), workspace)?.id
    const ui = useUIStore.getState()
    if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
    revealChatLayout()
    ui.showAgentChat()
    for (let frame = 0; frame < 60 && !destination; frame++) {
      await new Promise(requestAnimationFrame)
      const { agentPanelMode, agentContentMode } = useUIStore.getState()
      if (agentPanelMode !== 'right' || agentContentMode !== 'chat') break
      destination = selectionMountConversation(mountWorkspace(target))
    }
    if (!destination) throw new Error('请先在右侧打开当前项目的可编辑会话，再添加选区。')
    if (expectedId && destination.id !== expectedId) throw new Error('当前会话已切换')
    checkSelection()
  }

  const conversationId = destination.id
  const snapshotHash = await hashMarkdownSnapshotSha256(range.sourceSnapshot)
  checkSelection()
  const chat = selectionMountConversation(mountWorkspace(target))
  if (chat?.id !== conversationId) throw new Error('当前会话已切换')
  const name = target.filePath.split('/').pop() ?? '未命名'
  const label = range.textOnly
    ? `${name} · 选区文字`
    : `${name}:L${range.startLine}-L${range.endLine}`
  const resource: AgentMountedResource = {
    id: `file-range:${target.filePath || target.tabId}:${range.textOnly ? 'text' : range.startLine + ':' + range.endLine}:${Date.now()}`,
    kind: 'file-range',
    label,
    detail: range.textOnly
      ? '仅选中的文字'
      : `${target.filePath || '未保存文档'} 第 ${range.startLine}-${range.endLine} 行`,
    ref: {
      type: 'file-range',
      workspaceKey: target.workspaceKey,
      path: target.filePath || undefined,
      tabId: target.tabId,
      ...(range.textOnly
        ? {}
        : {
            ...(target.kind === 'editor' && target.editorKind === 'markdown'
              ? { format: 'markdown' as const }
              : {}),
            startLine: range.startLine,
            endLine: range.endLine,
            startColumn: range.startColumn,
            endColumn: range.endColumn,
          }),
      selectedText: range.selectedText,
      sourceSnapshot: range.sourceSnapshot,
      snapshotHash,
      dirty: target.dirty,
    },
  }
  let referenceId: string | undefined
  if (
    !insertLocalSelection(chat, resource, (id) => {
      referenceId = id
    })
  )
    return
  // Pictures in the selection go along as images, not just as paths in the text.
  const images =
    !range.textOnly && target.filePath && isMarkdownDocumentPath(target.filePath)
      ? await attachMarkdownImages({
          conversationId,
          referenceId,
          markdown: range.sourceSnapshot,
          documentPath: target.filePath,
          workspaceRoot: target.workspaceKey,
        })
      : null
  if (
    images &&
    (useAgentStore.getState().activeConversationId !== conversationId ||
      useWorkspaceStore.getState().activeWorkspaceRef !== workspace)
  )
    return
  const extra = images ? describeMarkdownImageAttach(images) : ''
  useToastStore.getState().show(extra ? `已放入输入框，${extra}` : '已放入输入框', 'success')
  revealAgentChatAndFocus({ conversationId })
}

async function sendSelection(context?: CommandContext): Promise<void> {
  const target =
    context?.target ?? resolveConversationSelection(document.activeElement, context?.source)
  if (target === undefined) return
  if (!target) {
    useToastStore.getState().show('先选中要发送到会话的内容', 'info')
    return
  }
  const captured = { source: context?.source ?? 'shortcut', target }
  if (target.kind === 'terminal') return mountTerminalSelection(captured)
  if (target.kind === 'conversation-selection' || target.kind === 'page-selection') {
    if (target.kind === 'page-selection' && useTabStore.getState().activeTabId !== target.tabId)
      throw Error('页面已切换，请重新选择')
    if (!target.text.trim()) throw Error('选区已失效')
    const label =
      target.kind === 'page-selection'
        ? target.title + ' · 选区'
        : target.assistant
          ? '助手回复选区'
          : '对话选区'
    if (
      insertCurrentReference({
        id: crypto.randomUUID(),
        kind: 'file-range',
        label,
        ref: {
          type: 'file-range',
          workspaceKey: target.workspaceKey,
          selectedText: target.text,
          sourceSnapshot: target.text,
        },
      })
    )
      showInserted()
    return
  }
  return mountSelection(captured)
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
  const range = target.range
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
      label: '发送到会话',
      category: '编辑器',
      configurable: true,
      shortcutPolicy: {
        scope: 'interface',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyL', modifiers: ['primary'] }],
      },
      enabled: (context) => {
        const target = editorTarget(context)
        if (!target) return true
        const range = target.range
        if (!range) return false
        return selectionLimit(range)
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
    hint: '仅本条消息',
    commandId: SEND_SELECTION_COMMAND_ID,
    showShortcut: true,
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
