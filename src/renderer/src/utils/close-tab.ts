import { colabEndpoint } from '@shared/colab-compute'
import { confirmColabClose } from '../features/hosts/colab-view'
import { ownsEditorDraft } from './owns-editor-draft'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { protectManagedDrafts } from '../features/personal-app/protect-managed-drafts'
import type { Tab } from '../types'
import { useToastStore } from '../components/common/Toast'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { resolveConversationTab } from './conversation-tab'
import { saveEditorAs } from './save-editor-as'
import { recordTerminalLifecycleEvent } from './terminal-lifecycle'
import { terminalAccess } from './terminal-access'
import { isTerminalAccessEnded, type TerminalAccess } from '../stores/terminal-store'
import type { TerminalOperationResult } from '@shared/ipc/terminal'
import type { TerminalTabRef } from '@shared/terminal'
import { hasPendingEditorChanges, pendingEditorChanges } from '../features/editor-save-guard'
import { clearRemoteFileDraft, getRemoteFileDraft } from './remote-file-draft-registry'
import { getMediaProjectDraft } from '../features/media-production/media-project-draft-registry'
import { captureTabsBeforeClose, recordClosedTabs } from '../features/tab-recovery/tab-recovery'
import { forgetClosedAltiumTab } from '../components/workbench/altium-view-memory'
import type { TabCloseReason } from '../features/tab-recovery/recently-closed-model'

interface CloseOptions {
  /** 该 Tab 会记入“最近关闭”：保留未保存登录环境，直到记录被恢复或清空。 */
  retainDraft?: boolean
  confirmedEndpoints?: Set<string>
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
    const saved = await saveEditorAs({
      tabId: tab.id,
      closingDraft: { current: tab.current, name: getDefaultDraftName(tab) },
    })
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
  return (
    ['starting', 'running', 'blocked'].includes(tab.terminal?.status ?? 'idle') &&
    !isTerminalAccessEnded(terminalAccess(tab.terminal))
  )
}

/**
 * CodexHost 的 terminatePty 在可写时结束进程，只读时只解绑。确认框打开期间
 * 输入权可能变化，此时不能按原来的说明继续。
 */
async function terminateRemoteTerminal(
  terminal: TerminalTabRef,
  confirmedAccess: TerminalAccess | undefined,
): Promise<TerminalOperationResult> {
  if (terminal.runtime.transport === 'codexhost') {
    const access = terminalAccess(terminal)
    if (isTerminalAccessEnded(access)) return { success: true }
    if (access === 'reconnecting')
      return { success: false, error: '与 CodexHost 的连接尚未恢复。标签已保留，重连后可重试。' }
    // 确认时仍在连接、随后变为可写，与用户确认的“终止并关闭”一致。
    const connected = confirmedAccess === undefined && access === 'writable'
    if (access !== confirmedAccess && !connected)
      return { success: false, error: '终端的输入权刚刚发生变化。标签已保留，请重新关闭。' }
  }
  try {
    return await window.cclinkStudio.terminal.terminatePty(
      confirmedAccess === 'readonly'
        ? { terminalSessionId: terminal.sessionId!, viewOnly: true }
        : terminal.sessionId!,
    )
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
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

const closingColab = new Set<string>()
async function closeTerminalView(tab: ClosingTab, options: CloseOptions): Promise<boolean> {
  const terminal = tab.terminal
  const endpoint = colabEndpoint(terminal?.runtime.hostId)
  if (endpoint && !options.confirmedEndpoints?.has(endpoint)) {
    if (!(await confirmColabClose(endpoint, tab.current))) return false
    options.confirmedEndpoints?.add(endpoint)
  }
  if (
    terminal?.runtime.location === 'remote' &&
    terminal.sessionId &&
    terminalHasActiveProcess(tab)
  ) {
    const codexHost = terminal.runtime.transport === 'codexhost'
    const access = terminalAccess(terminal)
    const readonly = access === 'readonly'
    const cancelId = readonly ? 1 : 2
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'question',
      title: '关闭远程 Terminal',
      message: readonly
        ? '这个终端由其他窗口控制，当前窗口只读。'
        : access === 'reconnecting'
          ? '连接已中断，无法确认远端 Shell 是否仍在运行。'
          : '这个远程 Terminal 中仍有正在运行的 Shell。',
      detail: readonly
        ? '只会移除当前窗口的视图，远端进程不受影响。'
        : access === 'reconnecting'
          ? '重连后才能终止远端进程。只关闭视图不会结束它。'
          : codexHost
            ? '可以终止远端进程，或只关闭视图并保留进程。'
            : '可以终止远程 PTY，或只关闭视图并让它在租约内继续运行。',
      buttons: readonly ? ['关闭视图', '取消'] : ['终止并关闭', '保留进程', '取消'],
      defaultId: readonly ? 0 : 1,
      cancelId,
    })
    if (!tab.current() || response === cancelId) return false
    if (response === 0) {
      const result = await terminateRemoteTerminal(terminal, access)
      if (!result.success) {
        await window.cclinkStudio.dialog.showMessageBox({
          type: 'error',
          title: '远程 Terminal 关闭失败',
          message: readonly ? '未能释放当前窗口的终端视图' : '无法确认远程 PTY 已经终止',
          detail: result.error || '远程 Terminal 后端未返回成功结果',
          buttons: ['知道了'],
          defaultId: 0,
          cancelId: 0,
        })
        return false
      }
      await recordTerminalLifecycleEvent(
        terminal,
        'closed',
        codexHost && access !== 'writable'
          ? '远程 Terminal 视图已关闭'
          : '远程 Terminal 已终止并关闭',
      )
      return tab.finish()
    }
    if (codexHost) {
      await recordTerminalLifecycleEvent(
        terminal,
        'closed',
        '远程 Terminal 视图已关闭，未请求终止远端进程',
      )
      return tab.finish()
    }
  }
  if (
    terminal?.runtime.location === 'local' &&
    terminal.sessionId &&
    terminalHasActiveProcess(
      endpoint ? (useTabStore.getState().tabs.find((t) => t.id === tab.id) ?? tab) : tab,
    )
  ) {
    const choice = endpoint ? 'end' : await chooseLocalTerminalClose(terminal.sessionId)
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
          item.terminal?.sessionId === initial.terminal?.sessionId &&
          item.terminal?.runtime.hostId === initial.terminal?.runtime.hostId,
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
    const endpoint = colabEndpoint(tab.terminal?.runtime.hostId)
    if (!endpoint) return closeTerminalView(tab, options)
    if (closingColab.has(endpoint)) return false
    closingColab.add(endpoint)
    try {
      return await closeTerminalView(tab, options)
    } finally {
      closingColab.delete(endpoint)
    }
  }

  if (tab.type === 'promotion' && tab.writing && tab.dirty) {
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'question',
      title: '关闭稿件',
      message: '“' + tab.title + '”有未保存的修改',
      buttons: ['放弃修改', '继续编辑'],
      defaultId: 1,
      cancelId: 1,
    })
    if (
      response !== 0 ||
      !tab.current() ||
      useTabStore.getState().tabs.find((t) => t.id === tab.id)?.writing !== tab.writing
    )
      return false
    return tab.finish()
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
  const confirmedEndpoints = new Set<string>()
  let completed = true
  try {
    for (const tabId of tabIds) {
      if (
        !isWorkspaceTargetCurrent(target) ||
        !(await closeOneTab(tabId, { retainDraft: capture.entries.has(tabId), confirmedEndpoints }))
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
