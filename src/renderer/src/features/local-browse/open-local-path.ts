import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore, type ToastAction } from '../../components/common/Toast'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import {
  isMacPackagePath,
  packageOpenError,
  localOpenAnchor,
  isCurrentProjectFile,
  type LocalFileInfo,
} from '@shared/local-open'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { findLocalTab, localFileDraft } from './local-file-draft'
import { workspaceRefKey } from '@shared/workspace-ref'

import { folderTitle, useTabStore } from '../../stores/tab-store'

/**
 * ADR 0082: open local files and folders from anywhere on the disk. Files go through the same
 * Tab drafts as the file tree; only a file outside the active project is marked `localExternal`.
 */

function fileName(path: string) {
  return path.split(/[\\/]/).at(-1) || path
}

function reportError(error: unknown) {
  useToastStore.getState().show(error instanceof Error ? error.message : String(error), 'error')
}

type OpenFailure = { path: string; error: unknown }

function showFailures(failures: OpenFailure[], switchToMatchedWorkspace: boolean) {
  const { path, error } =
    failures.find((item) => String(item.error).includes('ACCESS_DENIED:')) ?? failures[0]!
  const describe = ({ path, error }: OpenFailure) => {
    const reason = (error instanceof Error ? error.message : String(error))
      .replace(/^.*?Error: /, '')
      .replace(/^(ACCESS_DENIED|PROTECTED_PATH): /, '')
    return `「${fileName(path)}」${reason}`
  }
  const denied = String(error).includes('ACCESS_DENIED:')
  const actions: ToastAction[] = denied
    ? [
        {
          label: '打开系统设置',
          run: () => void window.cclinkStudio.fs.openFilePrivacySettings().catch(reportError),
        },
        {
          label: '重试',
          run: () =>
            void openLocalFile(
              failures.map((item) => item.path),
              { switchToMatchedWorkspace },
            ),
        },
      ]
    : [
        {
          label: '在 Finder 中显示',
          run: () => void window.cclinkStudio.fs.revealLocalPath(path).catch(reportError),
        },
      ]
  useToastStore.getState().show(failures.map(describe).join(' · '), 'error', { actions })
}

export async function openLocalFile(
  requested: string | readonly string[],
  { switchToMatchedWorkspace = false } = {},
): Promise<string | undefined> {
  const target = captureActiveWorkspaceTarget()
  const paths = typeof requested === 'string' ? [requested] : requested
  const files = new Map<string, LocalFileInfo>()
  const failures: OpenFailure[] = []
  const previous = target.ref
  const current = previous.kind === 'local' ? previous.path : null
  const unchecked = new Set<LocalFileInfo>()
  const checkExisting = useTabStore.getState().tabs.some((tab) => tab.filePath && !tab.remoteFile)
  for (const path of paths) {
    try {
      // Resolve identities before switching. Only sample new files in the destination.
      if (checkExisting || switchToMatchedWorkspace) {
        const info = await window.cclinkStudio.fs.resolveLocalFile(path, 'identity')
        if (!isWorkspaceTargetCurrent(target)) return
        const existing = findLocalTab(
          useTabStore.getState().tabs,
          workspaceRefKey(previous),
          info.path,
        )
        const switches =
          switchToMatchedWorkspace && info.workspacePath && info.workspacePath !== current
        if (switches || (existing && !existing.localOpenError)) {
          const verified = switches
            ? await window.cclinkStudio.fs.resolveLocalFile(path, 'availability')
            : info
          if (!isWorkspaceTargetCurrent(target)) return
          files.set(verified.path.normalize('NFC'), verified)
          unchecked.add(verified)
          continue
        }
      }
      const info = await window.cclinkStudio.fs.resolveLocalFile(path)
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
    if (files.size) {
      useAppPageStore.getState().showWorkbench()
      useTabStore.getState().selectScope(undefined)
    }
    const destination = captureActiveWorkspaceTarget()
    const opened: string[] = []
    for (const info of files.values()) {
      const { path } = info
      const inside = isCurrentProjectFile(path, root, info.workspacePath)
      let checked = info
      const lookup = () => findLocalTab(useTabStore.getState().tabs, workspaceRefKey(ref), path)
      let existing = lookup()
      // A mixed Finder selection may have changed workspace, or the tab closed during the picker.
      if ((!existing || existing.localOpenError) && unchecked.has(info)) {
        try {
          checked = await window.cclinkStudio.fs.resolveLocalFile(path)
          if (checked.path !== path || checked.workspacePath !== info.workspacePath)
            throw Error('文件或所属项目已变化，请重新打开')
        } catch (error) {
          if (!isWorkspaceTargetCurrent(destination)) return
          failures.push({ path, error })
          continue
        }
        if (!isWorkspaceTargetCurrent(destination)) return
        existing = lookup()
      }
      if (existing?.localOpenError) {
        if (checked.reason && useEditorStore.getState().files[path]?.dirty) {
          failures.push({ path, error: Error(checked.reason) })
          opened.push(existing.id)
          continue
        }
        const draft = localFileDraft(checked, inside ? root : null)
        useTabStore.setState((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === existing?.id
              ? {
                  ...tab,
                  localOpenError: undefined,
                  localOriginalType: undefined,
                  localPreviewReason: undefined,
                  initialUrl: undefined,
                  ...draft,
                  matchedLocalRoot: checked.workspacePath ?? undefined,
                }
              : tab,
          ),
        }))
      }
      if (existing) {
        opened.push(existing.id)
        continue
      }
      const draft = localFileDraft(checked, inside ? root : null)
      useTabStore.getState().openTab({
        ...draft,
        ...(inside && root
          ? { workspaceRef: { kind: 'local', path: root } }
          : { localExternal: true, matchedLocalRoot: info.workspacePath ?? undefined }),
      })
      const id = useTabStore.getState().activeTabId
      if (id) opened.push(id)
    }
    const first = opened[0]
    if (first) await activateOrFocusTab(first)
    if (!isWorkspaceTargetCurrent(destination)) return
    if (failures.length && (!switched || !first)) showFailures(failures, switchToMatchedWorkspace)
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
                      run: () => showFailures(failures, switchToMatchedWorkspace),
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
