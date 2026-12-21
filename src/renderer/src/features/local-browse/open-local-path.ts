import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore, type ToastAction } from '../../components/common/Toast'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { localOpenAnchor, type LocalFileInfo } from '@shared/local-open'
import { useFsStore } from '../../stores/fs-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { findLocalTab, localFileDraft } from './local-file-draft'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isWorkspaceFile } from '@shared/tab-workspace'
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
): Promise<void> {
  const target = captureActiveWorkspaceTarget()
  const paths = typeof requested === 'string' ? [requested] : requested
  const files = new Map<string, LocalFileInfo>()
  const failures: OpenFailure[] = []
  for (const path of paths) {
    try {
      const info = await window.cclinkStudio.fs.resolveLocalFile(path)
      files.set(info.path.normalize('NFC'), info)
    } catch (error) {
      failures.push({ path, error })
    }
    if (!isWorkspaceTargetCurrent(target)) return
  }
  const previous = target.ref
  const current = previous.kind === 'local' ? previous.path : null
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
    let first: string | undefined
    for (const info of files.values()) {
      const { path } = info
      const inside =
        root && isWorkspaceFile(path, root) && (!info.workspacePath || info.workspacePath === root)
      const draft = localFileDraft(info, inside ? root : null)
      const tabs = useTabStore.getState()
      const existing = findLocalTab(tabs.tabs, workspaceRefKey(ref), path, draft.type)
      if (existing) {
        first ??= existing.id
        continue
      }
      tabs.openTab({
        ...draft,
        ...(inside && root
          ? { workspaceRef: { kind: 'local', path: root } }
          : { localExternal: true, matchedLocalRoot: info.workspacePath ?? undefined }),
      })
      first ??= useTabStore.getState().activeTabId ?? undefined
    }
    if (first) await activateOrFocusTab(first)
    if (failures.length && !switched) showFailures(failures, switchToMatchedWorkspace)
    if (switched) {
      const label =
        previous.kind === 'remote'
          ? '返回远程项目'
          : previous.kind === 'global'
            ? '返回未归档'
            : '返回原项目'
      useToastStore
        .getState()
        .show(
          `已切换到「${fileName(anchor)}」并打开 ${files.size === 1 ? fileName([...files.values()][0]!.path) : files.size + ' 个文件'}`,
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
