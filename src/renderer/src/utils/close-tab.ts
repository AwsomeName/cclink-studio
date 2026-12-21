import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { protectManagedDrafts } from '../features/personal-app/protect-managed-drafts'
import type { Tab } from '../types'
import { useToastStore } from '../components/common/Toast'
import { editorKeyForPath, useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { resolveConversationTab } from './conversation-tab'
import { resolveDraftSavePath } from './draft-save-location'
import { recordTerminalLifecycleEvent } from './terminal-lifecycle'
import {
  hasPendingEditorChanges,
  pendingEditorChanges,
  runEditorSaveGuard,
} from '../features/editor-save-guard'
import { clearRemoteFileDraft, getRemoteFileDraft } from './remote-file-draft-registry'
import { confirmAgentRoleDraftExit } from '../features/agent-roles/agent-role-draft-policy'
import { clearAgentRoleDraftController } from '../features/agent-roles/agent-role-draft-registry'
import { getMediaProjectDraft } from '../features/media-production/media-project-draft-registry'
import { captureTabsBeforeClose, recordClosedTabs } from '../features/tab-recovery/tab-recovery'
import { forgetClosedAltiumTab } from '../components/workbench/altium-view-memory'
import type { TabCloseReason } from '../features/tab-recovery/recently-closed-model'

interface CloseOptions {
  /** 该 Tab 会记入“最近关闭”：保留未保存登录环境，直到记录被恢复或清空。 */
  retainDraft?: boolean
}

function ownsEditorDraft(tab: Tab): boolean {
  // A missing HTML preview shares a path with its source, never its close decision.
  return tab.type === 'editor' || (!!tab.localOpenError && tab.localOriginalType !== 'browser')
}

function getEditorFileKey(tab: Tab): string {
  return tab.filePath ?? `virtual:${tab.id}`
}

function getDefaultDraftName(tab: Tab): string {
  const title = tab.title.trim() || '未命名.md'
  return title.toLowerCase().endsWith('.md') ? title : `${title}.md`
}

async function showSaveError(error: unknown): Promise<void> {
  await window.cclinkStudio.dialog.showMessageBox({
    type: 'error',
    title: '保存失败',
    message: '草稿没有保存成功',
    detail: error instanceof Error ? error.message : String(error),
    buttons: ['知道了'],
    defaultId: 0,
    cancelId: 0,
  })
}

// A close confirmation belongs to one instance of this tab. Its id can
// return after A → B → A; never resolve the confirmation against that copy.
type ClosingTab = Tab & { current: () => boolean; finish: () => boolean }

async function saveVirtualDraftAsFile(tab: ClosingTab, fileKey: string): Promise<boolean> {
  const editorStore = useEditorStore.getState()
  const draft = editorStore.files[fileKey]
  if (!draft) return false
  const result = await window.cclinkStudio.dialog.showSaveDialog({
    title: '保存草稿',
    editorSaveAs: true,
    defaultPath: resolveDraftSavePath(getDefaultDraftName(tab)),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  if (!tab.current() || result.canceled || !result.filePath) return false

  try {
    await runEditorSaveGuard(fileKey)
    const current = useEditorStore.getState().files[fileKey]
    if (!tab.current() || !current || current.sessionId !== draft.sessionId) return false
    const targetKey = editorKeyForPath(result.filePath)
    const target = useEditorStore.getState().files[targetKey]
    if (target?.dirty || target?.saving || hasPendingEditorChanges(targetKey))
      throw new Error('目标文件有未保存的修改，请先保存它或换个文件名')
    const saved = await window.cclinkStudio.fs.saveTextDocument({
      filePath: result.filePath,
      content: current.currentContent,
      saveAsId: result.saveAsId,
      expectedHash: result.markdownTargetHash,
    })
    if (saved.status !== 'saved') throw Error('另存为的目标已变化，请重新选择')
    const latest = useEditorStore.getState().files[fileKey]
    if (
      !tab.current() ||
      !latest ||
      latest.sessionId !== draft.sessionId ||
      !useTabStore.getState().tabs.some((item) => item.id === tab.id && !item.filePath)
    )
      return false
    if (latest.currentContent !== current.currentContent || hasPendingEditorChanges(fileKey)) {
      useToastStore.getState().show('已保存较早版本，草稿仍有新修改，请再次保存', 'info')
      return false
    }
    editorStore.closeFile(fileKey)
    return true
  } catch (error) {
    await showSaveError(error)
    return false
  }
}

async function closeVirtualDraft(tab: ClosingTab, fileKey: string): Promise<boolean> {
  const editorStore = useEditorStore.getState()
  const file = editorStore.files[fileKey]
  const hasContent = Boolean(file?.currentContent.trim())

  if (!hasContent) {
    editorStore.closeFile(fileKey)
    return tab.finish()
  }

  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '关闭草稿',
    message: '要如何处理这个未命名草稿？',
    detail: '保存到文件会正式落盘；保留草稿会关闭 Tab，但仍留在项目区的草稿列表；丢弃会删除草稿。',
    buttons: ['保存到文件', '保留草稿', '丢弃'],
    defaultId: 1,
    cancelId: 1,
  })

  if (!tab.current() || useEditorStore.getState().files[fileKey] !== file) return false
  if (response === 0) {
    const saved = await saveVirtualDraftAsFile(tab, fileKey)
    if (!saved) return false
    return tab.finish()
  }

  if (response === 1) {
    return tab.finish()
  }

  if (response === 2) {
    editorStore.closeFile(fileKey)
    return tab.finish()
  }
  return false
}

export function dirtyExternalEditors() {
  return useTabStore
    .getState()
    .tabs.filter(
      (tab) =>
        tab.localExternal &&
        tab.filePath &&
        ownsEditorDraft(tab) &&
        (useEditorStore.getState().files[tab.filePath]?.dirty ||
          hasPendingEditorChanges(tab.filePath)),
    )
}

export async function confirmExternalEditorsOnQuit(tabs: Tab[]): Promise<boolean> {
  const target = captureActiveWorkspaceTarget()
  const discarded = new Map<string, ReturnType<typeof useEditorStore.getState>['files'][string]>()
  for (const tab of tabs) {
    const current = () =>
      isWorkspaceTargetCurrent(target) &&
      useTabStore.getState().tabs.some((t) => t.id === tab.id && t.filePath === tab.filePath)
    if (
      !current() ||
      !tab.filePath ||
      !(await closeNamedEditorFile(
        { ...tab, current, finish: () => true },
        tab.filePath,
        (path) => {
          discarded.set(path, useEditorStore.getState().files[path])
        },
      ))
    )
      return false
  }
  if (
    !isWorkspaceTargetCurrent(target) ||
    dirtyExternalEditors().some(
      (tab) =>
        !tab.localOpenError &&
        discarded.get(tab.filePath!) !== useEditorStore.getState().files[tab.filePath!],
    )
  )
    return false
  for (const [path, file] of discarded)
    useEditorStore.getState().updateContent(path, file.savedContent)
  return true
}

async function closeNamedEditorFile(
  tab: ClosingTab,
  fileKey: string,
  onDiscard?: (path: string) => void,
): Promise<boolean> {
  const pending = pendingEditorChanges(fileKey)
  if (pending) {
    try {
      await pending
      if (!tab.current()) return false
    } catch (error) {
      await showSaveError(error)
      return false
    }
    if (
      !useTabStore.getState().tabs.some((item) => item.id === tab.id && item.filePath === fileKey)
    )
      return false
  }
  const editorStore = useEditorStore.getState()
  const file = editorStore.files[fileKey]

  if (!file?.dirty) {
    if (!onDiscard) editorStore.closeFile(fileKey)
    return tab.finish()
  }

  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: onDiscard ? '退出 Studio' : '关闭文件',
    message: tab.localOpenError
      ? `“${tab.title}”暂时不可用，保留未保存的草稿吗？`
      : `要保存对“${tab.title}”的修改吗？`,
    detail: tab.localOpenError
      ? '可以返回标签复制草稿，或恢复原文件后重试。'
      : '不保存会丢弃本次未保存的修改。',
    buttons: tab.localOpenError ? ['保留草稿', '放弃修改', '取消'] : ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
  })

  if (tab.localOpenError && response === 0) return !!onDiscard && tab.current()
  if (!tab.current() || useEditorStore.getState().files[fileKey] !== file) return false
  if (response === 0) {
    try {
      const saving = editorStore.saveFile(fileKey)
      const sessionId = useEditorStore.getState().files[fileKey]?.sessionId
      const result = await saving
      if (!tab.current()) return false
      if (result === 'moved') {
        await showSaveError(new Error('文件在保存期间已移动，请在新位置重新保存'))
        return false
      }
      if (result !== 'saved') return false
      // Saving writes the snapshot captured at the start of the request. If the
      // user edits again while that request is in flight, EditorStore preserves
      // newer buffer as dirty. Resolve by session because a path migration may
      // have happened while saving; never treat a missing old key as clean.
      const latestFiles = useEditorStore.getState().files
      const latestEntry =
        sessionId === undefined
          ? ([fileKey, latestFiles[fileKey]] as const)
          : Object.entries(latestFiles).find(([, candidate]) => candidate.sessionId === sessionId)
      if (!latestEntry?.[1] || latestEntry[1].dirty) return false
      if (!onDiscard) editorStore.closeFile(latestEntry[0])
      return tab.finish()
    } catch (error) {
      await showSaveError(error)
      return false
    }
  }

  if (response === 1) {
    if (onDiscard) onDiscard(fileKey)
    else editorStore.closeFile(fileKey)
    return tab.finish()
  }
  return false
}

async function closeConversationView(tab: ClosingTab): Promise<boolean> {
  const conversationTarget = resolveConversationTab(tab)
  if (!conversationTarget) return false
  return tab.finish()
}

async function closeRemoteFile(tab: ClosingTab): Promise<boolean> {
  if (!tab.dirty) {
    clearRemoteFileDraft(tab.id)
    return tab.finish()
  }
  const draft = getRemoteFileDraft(tab.id)
  if (!draft) {
    await showSaveError('远程文件编辑状态不可用，已阻止关闭以避免丢失修改')
    return false
  }
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '关闭远程文件',
    message: `要保存对“${tab.title}”的修改吗？`,
    detail: '保存会通过当前远程 Agent 写入；不保存会丢弃本次修改。',
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
  })
  if (response === 2) return false
  if (!tab.current()) return false
  if (response === 0 && !(await draft.save())) return false
  if (!tab.current()) return false
  if (response === 1) draft.discard()
  clearRemoteFileDraft(tab.id)
  return tab.finish()
}

function terminalHasActiveProcess(tab: Tab): boolean {
  return ['starting', 'running', 'blocked'].includes(tab.terminal?.status ?? 'idle')
}

/** An idle shell ends with its tab; a running command is the user's call. */
async function chooseLocalTerminalClose(sessionId: string): Promise<'end' | 'keep' | 'cancel'> {
  const activity = await window.cclinkStudio.terminal
    .inspectActivity(sessionId)
    .catch(() => ({ state: 'unknown' as const, command: undefined }))
  if (activity.state === 'idle') return 'end'
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '关闭终端',
    message:
      activity.state === 'unknown' ? '这个终端里可能还有命令在跑。' : '这个终端里还有命令没结束。',
    detail: [activity.command, '留在后台的终端可以从左侧终端面板重新打开。']
      .filter(Boolean)
      .join('\n\n'),
    buttons: ['结束并关闭', '留在后台', '取消'],
    defaultId: 1,
    cancelId: 2,
  })
  return response === 0 ? 'end' : response === 1 ? 'keep' : 'cancel'
}

async function closeTerminalView(tab: ClosingTab): Promise<boolean> {
  const terminal = tab.terminal
  if (
    terminal?.runtime.location === 'remote' &&
    terminal.sessionId &&
    terminalHasActiveProcess(tab)
  ) {
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'question',
      title: '关闭远程 Terminal',
      message: '这个远程 Terminal 中仍有正在运行的 Shell。',
      detail: '可以终止远程 PTY，或只关闭视图并让它在租约内继续运行。',
      buttons: ['终止并关闭', '保留进程', '取消'],
      defaultId: 1,
      cancelId: 2,
    })
    if (!tab.current() || response === 2) return false
    if (response === 0) {
      const result = await window.cclinkStudio.terminal.terminatePty(terminal.sessionId)
      if (!result.success) {
        await window.cclinkStudio.dialog.showMessageBox({
          type: 'error',
          title: '远程 Terminal 关闭失败',
          message: '无法确认远程 PTY 已经终止',
          detail: result.error || '远程 Terminal 后端未返回成功结果',
          buttons: ['知道了'],
          defaultId: 0,
          cancelId: 0,
        })
        return false
      }
      await recordTerminalLifecycleEvent(terminal, 'closed', '远程 Terminal 已终止并关闭')
      return tab.finish()
    }
  }
  if (
    terminal?.runtime.location === 'local' &&
    terminal.sessionId &&
    terminalHasActiveProcess(tab)
  ) {
    const choice = await chooseLocalTerminalClose(terminal.sessionId)
    if (!tab.current()) return false
    if (choice === 'cancel') return false
    if (choice === 'end') {
      const result = await window.cclinkStudio.terminal.terminatePty(terminal.sessionId)
      if (!result.success) {
        await window.cclinkStudio.dialog.showMessageBox({
          type: 'error',
          title: '终端没有关闭',
          message: '没能结束这个终端',
          detail: result.error || '请稍后重试。',
          buttons: ['知道了'],
          defaultId: 0,
          cancelId: 0,
        })
        return false
      }
      await recordTerminalLifecycleEvent(terminal, 'closed', 'Terminal 已结束并关闭')
      return tab.finish()
    }
  }
  const message = terminalHasActiveProcess(tab)
    ? 'Terminal 视图已关闭，进程保留'
    : 'Terminal 视图已关闭'
  await recordTerminalLifecycleEvent(terminal, 'closed', message)
  return tab.finish()
}

async function closeScheduledTaskView(tab: ClosingTab): Promise<boolean> {
  if (!tab.dirty) {
    return tab.finish()
  }
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '关闭定时任务',
    message: `“${tab.title}”有未保存的修改`,
    detail: '放弃修改会保留最近已保存的任务定义；新建草稿将被丢弃。',
    buttons: ['放弃修改', '继续编辑'],
    defaultId: 1,
    cancelId: 1,
  })
  if (response !== 0) return false
  return tab.finish()
}

async function closeMediaProjectView(tab: ClosingTab): Promise<boolean> {
  if (!tab.dirty) {
    return tab.finish()
  }
  const draft = getMediaProjectDraft(tab.id)
  if (!draft) {
    await showSaveError('宣发视频工程编辑状态不可用，已阻止关闭以避免丢失修改')
    return false
  }
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '关闭宣发视频工程',
    message: `要保存对“${tab.title}”的修改吗？`,
    detail: '不保存会丢弃本次未保存的分镜和品牌设置。',
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
  })
  if (response === 2) return false
  if (!tab.current()) return false
  if (response === 0 && !(await draft.save())) return false
  if (!tab.current()) return false
  return tab.finish()
}

async function closeWebResourceDraft(tab: ClosingTab, options: CloseOptions): Promise<boolean> {
  const draftId = tab.webResourceDraftRef?.draftId
  if (!draftId || !tab.workspaceRef) return false
  const sharedDraftTabs = useTabStore
    .getState()
    .tabs.filter((item) => item.id !== tab.id && item.webResourceDraftRef?.draftId === draftId)
  if (sharedDraftTabs.length > 0) {
    return tab.finish()
  }
  if (options.retainDraft) {
    return tab.finish()
  }
  try {
    const result = await window.cclinkStudio.webResources.cancelDraft({
      workspaceRef: tab.workspaceRef,
      draftId,
      tabId: tab.id,
    })
    if (!result.success) throw new Error(result.error.message)
    return tab.finish()
  } catch (error) {
    await showSaveError(error)
    return false
  }
}

async function closeOneTab(tabId: string, options: CloseOptions): Promise<boolean> {
  const target = captureActiveWorkspaceTarget()
  const initial = useTabStore.getState().tabs.find((item) => item.id === tabId)
  if (!initial || initial.type === 'workspace-home' || !isWorkspaceTargetCurrent(target))
    return false
  const current = () =>
    isWorkspaceTargetCurrent(target) &&
    useTabStore
      .getState()
      .tabs.some(
        (item) =>
          item.id === tabId &&
          item.type === initial.type &&
          item.filePath === initial.filePath &&
          item.terminal?.sessionId === initial.terminal?.sessionId,
      )
  const tab: ClosingTab = {
    ...initial,
    current,
    finish: () => {
      if (!current()) return false
      useTabStore.getState().closeTab(tabId)
      return true
    },
  }

  if (resolveConversationTab(tab)) {
    return closeConversationView(tab)
  }

  if (tab.type === 'terminal') {
    return closeTerminalView(tab)
  }

  if (tab.type === 'scheduled-task') {
    return closeScheduledTaskView(tab)
  }

  if (tab.type === 'media-production') {
    return closeMediaProjectView(tab)
  }

  if (tab.type === 'workspace-frontend' && tab.frontendId === 'legacy') {
    const app = useCustomNavigation.getState().current
    if (
      app &&
      tab.workspaceRef?.kind === 'local' &&
      tab.workspaceRef.path === app.root &&
      app.state.mode
    ) {
      try {
        const result = await window.cclinkStudio.personalApp.workspace({
          action: 'checkAppLeave',
          workspacePath: app.root,
          instance: app.instance,
        })
        if (result.error) useToastStore.getState().show(result.error, 'error')
        if (
          result.error ||
          result.dirty ||
          useCustomNavigation.getState().current?.instance !== app.instance
        )
          return false
      } catch {
        useToastStore.getState().show('无法核对应用表单，请稍后再试。', 'error')
        return false
      }
    }
  }
  if (tab.type === 'browser') {
    try {
      await protectManagedDrafts([tab])
    } catch {
      return false
    }
  }
  if (!tab.current()) return false
  if (tab.type === 'browser' && tab.webResourceDraftRef) {
    return closeWebResourceDraft(tab, options)
  }

  if (tab.type === 'remote-file') return closeRemoteFile(tab)

  if (tab.type === 'owner' && tab.ownerAffair?.ownerId) {
    const { confirmBotPageClose } = await import('../features/owner/bot-setting-drafts')
    if (!(await confirmBotPageClose(tab.ownerAffair.ownerId))) return false
  }
  if (tab.type === 'agent-role') {
    if (!(await confirmAgentRoleDraftExit(tab.id))) return false
    if (!tab.current()) return false
    clearAgentRoleDraftController(tab.id)
    return tab.finish()
  }

  if (!ownsEditorDraft(tab)) {
    return tab.finish()
  }

  const fileKey = getEditorFileKey(tab)
  if (!tab.filePath) {
    return closeVirtualDraft(tab, fileKey)
  }

  return closeNamedEditorFile(tab, fileKey)
}

/** 关闭单个 Tab（⌘W、Tab 上的关闭按钮），可用 ⌘⇧T 或“最近关闭”找回。 */
export async function closeTabWithDraftPolicy(tabId: string): Promise<boolean> {
  const capture = captureTabsBeforeClose([tabId], 'close')
  const closed = await closeOneTab(tabId, { retainDraft: capture.entries.has(tabId) })
  if (closed) {
    forgetClosedAltiumTab(tabId)
    recordClosedTabs(capture, 1)
  }
  return closed
}

/**
 * 一次关闭多个 Tab（关闭其他 / 关闭右侧）。整批记入“最近关闭”，并在状态栏给出撤销；
 * 记录中的网页保留未保存登录环境，恢复后登录状态仍在。遇到用户取消即停止，已关闭的照常记录。
 */
export async function closeTabsWithDraftPolicy(
  tabIds: string[],
  reason: Exclude<TabCloseReason, 'close'> = 'close-others',
): Promise<boolean> {
  const target = captureActiveWorkspaceTarget()
  const capture = captureTabsBeforeClose(tabIds, reason)
  let completed = true
  try {
    for (const tabId of tabIds) {
      if (
        !isWorkspaceTargetCurrent(target) ||
        !(await closeOneTab(tabId, { retainDraft: capture.entries.has(tabId) }))
      ) {
        completed = false
        break
      }
      forgetClosedAltiumTab(tabId)
    }
  } finally {
    if (isWorkspaceTargetCurrent(target)) recordClosedTabs(capture, tabIds.length)
  }
  return completed
}
