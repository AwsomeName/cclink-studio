import { useBrowserStore } from '../../stores/browser-store'
import { isHtmlFilePath } from '../../utils/html-files'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore, type ToastAction } from '../../components/common/Toast'
import { dismissIdleFirstUse, isSettingsWorkspace } from '../workspace-open/fixed-spaces-store'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import {
  isMacPackagePath,
  packageOpenError,
  localOpenAnchor,
  isCurrentProjectFile,
  localFileOwnership,
  type LocalFileInfo,
} from '@shared/local-open'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { revealCurrentWorkspaceWorkbench } from '../../stores/app-page-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { findLocalTab, localFileDraft } from './local-file-draft'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isWorkspaceFile } from '@shared/tab-workspace'

import { folderTitle, revealTabScope, useTabStore } from '../../stores/tab-store'

/**
 * ADR 0082: open local files and folders from anywhere on the disk. Files go through the same
 * Tab drafts as the file tree; only a file outside the active project is marked `localExternal`.
 */

function revealLocalTab() {
  revealCurrentWorkspaceWorkbench(
    isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef),
  )
  revealTabScope()
  revealTabFromConversation()
  dismissIdleFirstUse()
}

function fileName(path: string) {
  return path.split(/[\\/]/).at(-1) || path
}

function reportError(error: unknown) {
  useToastStore.getState().show(error instanceof Error ? error.message : String(error), 'error')
}

function checkFileIdentity(before: LocalFileInfo, after: LocalFileInfo) {
  if (after.path !== before.path || after.workspacePath !== before.workspacePath)
    throw Error('文件或所属项目已变化，请重新打开')
}

type RestoreHtmlView = 'editor' | 'browser'
type OpenFailure = { path: string; error: unknown; retry?: () => void }

export function showLocalOpenFailures(
  failures: OpenFailure[],
  switchToMatchedWorkspace: boolean,
  retryTabId?: string,
  restoreHtmlView?: RestoreHtmlView,
) {
  const destination = captureActiveWorkspaceTarget()
  const denied: OpenFailure[] = []
  const others: OpenFailure[] = []
  for (const item of failures) {
    const group = String(item.error).includes('ACCESS_DENIED:') ? denied : others
    group.push(item)
  }
  const describe = ({ path, error }: OpenFailure) => {
    const reason = (error instanceof Error ? error.message : String(error))
      .replace(/^.*?Error: /, '')
      .replace(/^(ACCESS_DENIED|PROTECTED_PATH): /, '')
    return `「${fileName(path)}」${reason}`
  }
  const actions: ToastAction[] = []
  const retry = () => {
    if (!isWorkspaceTargetCurrent(destination)) return reportError('项目已切换，请重新打开文件')
    if (denied.length === 1 && denied[0]?.retry) return denied[0].retry()
    void openLocalFile(
      denied.map((item) => item.path),
      { switchToMatchedWorkspace, retryTabId, restoreHtmlView },
    )
  }
  // The shared toast has two action slots. Group permission failures and page through
  // other paths so each Finder action always points to the named file.
  if (denied.length && !others.length) {
    actions.push(
      {
        label: '打开系统设置',
        run: () => void window.cclinkStudio.fs.openFilePrivacySettings().catch(reportError),
      },
      { label: '重试', run: retry },
    )
  } else {
    if (denied.length)
      actions.push({
        label: '处理权限问题',
        run: () => {
          if (!isWorkspaceTargetCurrent(destination))
            return reportError('项目已切换，请重新打开文件')
          showLocalOpenFailures(denied, switchToMatchedWorkspace, retryTabId, restoreHtmlView)
        },
      })
    const path = others[0]!.path
    if (others.length > 1 && denied.length)
      actions.push({
        label: '查看其他文件',
        run: () => showLocalOpenFailures(others, switchToMatchedWorkspace),
      })
    else {
      actions.push({
        label: '在 Finder 中显示',
        detail: path,
        run: () => void window.cclinkStudio.fs.revealLocalPath(path).catch(reportError),
      })
      if (others.length > 1)
        actions.push({
          label: '下一个文件',
          run: () => showLocalOpenFailures(others.slice(1), switchToMatchedWorkspace),
        })
    }
  }
  useToastStore.getState().show(failures.map(describe).join(' · '), 'error', { actions })
}

// Invalidate only after a successful write. Opening via Finder remains a pure focus operation.
export async function refreshLocalHtmlPreview(path: string) {
  if (!isHtmlFilePath(path)) return
  const key = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
  const preview = findLocalTab(useTabStore.getState().tabs, key, path, undefined, {
    requiredType: 'browser',
  })
  if (preview?.type !== 'browser' || !useBrowserStore.getState().tabs[preview.id]) return
  try {
    await window.cclinkStudio.browser.reload(preview.id)
  } catch (error) {
    console.warn('[HTML] 刷新预览失败', error)
    reportError('文件已保存，网页预览刷新失败，请手动刷新')
  }
}

export async function openLocalFile(
  requested: string | readonly string[],
  {
    switchToMatchedWorkspace = false,
    workspaceOnly = false,
    retryTabId,
    restoreHtmlView,
    background,
    current: stillCurrent,
  }: {
    background?: (id: string, created: boolean) => void
    current?: () => boolean
    restoreHtmlView?: RestoreHtmlView
    switchToMatchedWorkspace?: boolean
    workspaceOnly?: boolean | 'include-linked-directories'
    retryTabId?: string
  } = {},
): Promise<string | undefined> {
  const target = captureActiveWorkspaceTarget()
  const paths = typeof requested === 'string' ? [requested] : requested
  const files = new Map<string, LocalFileInfo>()
  const failures: OpenFailure[] = []
  const previous = target.ref
  const current = previous.kind === 'local' ? previous.path : null
  const checkScope = (requested: string, info: LocalFileInfo) => {
    if (!workspaceOnly || isCurrentProjectFile(info.path, current, info.workspacePath)) return
    // FileService only follows an external directory to an ordinary file. Keep its actual
    // ownership and external-save rules, and still reject direct paths to other projects.
    if (
      workspaceOnly === 'include-linked-directories' &&
      current &&
      isWorkspaceFile(requested, current) &&
      !isWorkspaceFile(info.path, current)
    )
      return
    throw Error('文件不在会话所属工作空间内')
  }
  const unchecked = new Set<LocalFileInfo>()
  // Only an explicit HTML restore requires the exact view. Finder still prefers a preview.
  const lookupTab = (key: string | null, path: string) =>
    findLocalTab(useTabStore.getState().tabs, key, path, undefined, {
      retryTabId,
      requiredType: isHtmlFilePath(path) ? restoreHtmlView : undefined,
    })
  const checkExisting = useTabStore.getState().tabs.some((tab) => tab.filePath && !tab.remoteFile)
  for (const path of paths) {
    try {
      let identity: LocalFileInfo | undefined
      // Resolve identities before switching. Only sample new files in the destination.
      if (checkExisting || switchToMatchedWorkspace || workspaceOnly) {
        const info = await window.cclinkStudio.fs.resolveLocalFile(path, 'identity')
        if (!isWorkspaceTargetCurrent(target)) return
        checkScope(path, info)
        if (workspaceOnly === 'include-linked-directories') identity = info
        const existing = lookupTab(workspaceRefKey(previous), info.path)
        const switches =
          switchToMatchedWorkspace && info.workspacePath && info.workspacePath !== current
        if (switches || (existing && !existing.localOpenError)) {
          const verified = switches
            ? await window.cclinkStudio.fs.resolveLocalFile(path, 'availability')
            : info
          if (!isWorkspaceTargetCurrent(target)) return
          if (identity) checkFileIdentity(identity, verified)
          checkScope(path, verified)
          files.set(verified.path.normalize('NFC'), verified)
          unchecked.add(verified)
          continue
        }
      }
      const info = await window.cclinkStudio.fs.resolveLocalFile(path)
      if (identity) checkFileIdentity(identity, info)
      checkScope(path, info)
      files.set(info.path.normalize('NFC'), info)
    } catch (error) {
      failures.push({ path, error })
    }
    if (!isWorkspaceTargetCurrent(target)) return
  }
  const anchor = switchToMatchedWorkspace ? localOpenAnchor([...files.values()], current) : null
  const switched = anchor && anchor !== current
  try {
    if (switched) await openWorkspaceRef({ kind: 'local', path: anchor })
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    const root = ref.kind === 'local' ? ref.path : null
    if (switched && root !== anchor) throw Error('目标项目已变化，请重新打开')
    const destination = captureActiveWorkspaceTarget()
    const opened: string[] = []
    for (const info of files.values()) {
      const { path } = info
      const inside = isCurrentProjectFile(path, root, info.workspacePath)
      const ownership = localFileOwnership(info, root)
      let checked = info
      const lookup = () => lookupTab(workspaceRefKey(ref), path)
      let existing = lookup()
      // A mixed Finder selection may have changed workspace, or the tab closed during the picker.
      if ((!existing || existing.localOpenError) && unchecked.has(info)) {
        try {
          checked = await window.cclinkStudio.fs.resolveLocalFile(path)
          checkFileIdentity(info, checked)
        } catch (error) {
          if (!isWorkspaceTargetCurrent(destination)) return
          failures.push({ path, error })
          continue
        }
        if (!isWorkspaceTargetCurrent(destination)) return
        existing = lookup()
      }
      if (stillCurrent && !stillCurrent()) return
      // A retry belongs to this view, even when the same HTML file also has a preview.
      if (retryTabId && !existing) {
        failures.push({ path, error: Error('原标签或文件路径已变化，请重新打开') })
        continue
      }
      if (
        existing &&
        (existing.localOpenError ||
          existing.localExternal !== ownership.localExternal ||
          existing.matchedLocalRoot !== ownership.matchedLocalRoot)
      ) {
        if (checked.reason && useEditorStore.getState().files[path]?.dirty) {
          failures.push({ path, error: Error(checked.reason) })
          opened.push(existing.id)
          continue
        }
        // Preserve the editor (including HTML source), its identity and any pending changes.
        const replace =
          existing.localOpenError ||
          existing.type === 'project-document' ||
          existing.type === 'hardware-gerber'
        const draft = replace
          ? {
              localOpenError: undefined,
              localOriginalType: undefined,
              localPreviewReason: undefined,
              initialUrl: undefined,
              hardwareGerber: undefined,
              ...localFileDraft(checked, inside ? root : null, existing.localOriginalType),
            }
          : {}
        useTabStore.setState((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === existing?.id
              ? {
                  ...tab,
                  ...draft,
                  ...ownership,
                }
              : tab,
          ),
        }))
      }
      if (existing) {
        opened.push(existing.id)
        continue
      }
      const draft = localFileDraft(checked, inside ? root : null, restoreHtmlView)
      if (!background) revealTabScope()
      useTabStore.getState().openTab({
        ...draft,
        background,
        ...(inside && root ? { workspaceRef: { kind: 'local', path: root } } : ownership),
      })
      if (!background) {
        const id = useTabStore.getState().activeTabId
        if (id) opened.push(id)
      }
    }
    const first = opened[0]
    if (first && background) background(first, false)
    else if (first) await activateOrFocusTab(first, revealLocalTab)
    if (!isWorkspaceTargetCurrent(destination)) return
    if (failures.length && (!switched || !first)) {
      if (workspaceOnly)
        reportError(
          failures
            .map(({ path, error }) => path + ' · ' + String(error).replace(/^.*?Error: /, ''))
            .join(' · '),
        )
      else showLocalOpenFailures(failures, switchToMatchedWorkspace, retryTabId, restoreHtmlView)
    }
    if (switched && first) {
      const label =
        previous.kind === 'remote'
          ? '返回远程项目'
          : previous.kind === 'global'
            ? '返回未归档'
            : '返回原项目'
      useToastStore
        .getState()
        .show(
          `已切换到「${fileName(anchor)}」并打开 ${opened.length === 1 ? (useTabStore.getState().tabs.find((tab) => tab.id === first)?.title ?? '文件') : opened.length + ' 个文件'}`,
          'info',
          {
            durationMs: 8000,
            actions: [
              {
                label,
                run: () => {
                  const result =
                    previous.kind === 'global'
                      ? useFsStore.getState().closeWorkspace()
                      : openWorkspaceRef(previous)
                  void result.catch(reportError)
                },
              },
              ...(failures.length
                ? [
                    {
                      label: `查看 ${failures.length} 个未打开的文件`,
                      run: () =>
                        showLocalOpenFailures(
                          failures,
                          switchToMatchedWorkspace,
                          retryTabId,
                          restoreHtmlView,
                        ),
                    },
                  ]
                : []),
            ],
          },
        )
    }
    return first
  } catch (error) {
    reportError(error)
  }
}

export function listenForExternalOpen() {
  const api = window.cclinkStudio.fs
  if (!api?.onExternalOpenPending) return
  let pending = Promise.resolve()
  let disposed = false
  const drain = () => {
    pending = pending
      .then(async () => {
        if (disposed) return
        const batches = await api.workbenchReadyForExternalOpen()
        for (const batch of batches) await openLocalFile(batch, { switchToMatchedWorkspace: true })
      })
      .catch(reportError)
  }
  const unsubscribe = api.onExternalOpenPending(drain)
  drain()
  return () => {
    disposed = true
    unsubscribe()
  }
}

export function openFolderBrowser(path: string): void {
  if (isMacPackagePath(path)) return reportError(packageOpenError)
  revealLocalTab()
  useTabStore.getState().openTab({
    type: 'folder-browser',
    title: folderTitle(path),
    icon: '📁',
    folderBrowser: { path },
  })
}

/** 「＋」→ 打开文件…：系统选择器选一个或多个本机文件。 */
export async function pickAndOpenLocalFiles(): Promise<void> {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: '打开文件',
    multiSelections: true,
  })
  if (result.canceled) return
  await openLocalFile(result.filePaths)
}

/** 「＋」→ 打开文件夹…：系统选择器只定起点，之后整盘可浏览。 */
export async function pickAndBrowseLocalFolder(): Promise<void> {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: '打开文件夹',
    selectDirectory: true,
  })
  const path = result.canceled ? undefined : result.filePaths[0]
  if (path) openFolderBrowser(path)
}
