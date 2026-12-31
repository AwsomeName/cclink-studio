import { localResourceActions } from './tab-conversation-actions'
import { isMacPackagePath, packageOpenError } from '@shared/local-open'
import { useToastStore } from '../../../components/common/Toast'
import type { Command } from '../../../stores/command-store'
import { useFsStore } from '../../../stores/fs-store'
import { useTabStore } from '../../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../../stores/workspace-store'
import { openLocalFile, showLocalOpenFailures } from '../../local-browse/open-local-path'
import type { CommandContext, ContextTarget } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

/** ADR 0082: actions on an entry of a folder tab. No file operations in the first version. */

export type LocalEntryTarget = Extract<ContextTarget, { kind: 'local-entry' }>

function localEntry(context?: CommandContext): LocalEntryTarget | null {
  return context?.target?.kind === 'local-entry' ? context.target : null
}

function requireLocalEntry(context?: CommandContext): LocalEntryTarget {
  const target = localEntry(context)
  if (!target) throw new Error('文件目标已失效')
  return target
}

const isPackage = (target: Pick<LocalEntryTarget, 'path' | 'linkTarget'>) =>
  isMacPackagePath(target.path) || isMacPackagePath(target.linkTarget ?? '')
const canOpen = (context: CommandContext) => {
  const target = localEntry(context)
  return !!target && !target.finderOnly && !isPackage(target)
}
const isDirectory = (context: CommandContext) => localEntry(context)?.fileType === 'directory'
const isFile = (context: CommandContext) => localEntry(context)?.fileType === 'file'

/** Opens an entry the way a double click does: folders in the same tab, files in their own. */
export async function openLocalEntry(
  target: Pick<LocalEntryTarget, 'tabId' | 'path' | 'fileType' | 'linkTarget' | 'unresolvedLink'>,
) {
  if (isPackage(target)) throw new Error(packageOpenError)
  let type = target.fileType
  if (target.unresolvedLink) {
    // A failed listing cannot tell whether the target is a directory or a file.
    const workspace = captureActiveWorkspaceTarget()
    const current = () =>
      isWorkspaceTargetCurrent(workspace) &&
      useTabStore.getState().tabs.some((tab) => tab.id === target.tabId)
    try {
      type = (await window.cclinkStudio.fs.stat(target.path)).type
      if (!current()) return
    } catch (failure) {
      if (!current()) return
      const error = /EACCES|EPERM/.test(String(failure))
        ? Error('ACCESS_DENIED: macOS 未允许 CCLink Studio 读取链接目标')
        : failure
      showLocalOpenFailures(
        [{ path: target.path, error, retry: () => void openLocalEntry(target) }],
        false,
      )
      return
    }
  }
  if (type === 'file') {
    await openLocalFile(target.path)
    return
  }
  const tabs = useTabStore.getState()
  const tab = tabs.tabs.find((item) => item.id === target.tabId)
  if (tab?.type !== 'folder-browser') throw new Error('文件夹标签已关闭')
  tabs.setFolderBrowser(tab.id, { ...tab.folderBrowser, path: target.path })
}

export async function checkLocalEntry(target: LocalEntryTarget) {
  const message = target.finderOnly?.missingMessage
  if (!message) return
  try {
    if ((await window.cclinkStudio.fs.stat(target.path)).type !== target.fileType)
      throw new Error(message)
  } catch (error) {
    if (/ENOENT|ENOTDIR|不存在/.test(String(error))) throw new Error(message)
    throw error
  }
}

const fileActions = localResourceActions(
  'local-entry',
  '文件',
  'localEntry',
  'local-entry.attach',
  'localEntry.attach',
  (ctx) => {
    const { path, workspaceKey, name } = requireLocalEntry(ctx)
    return {
      id: 'file:' + path,
      label: name,
      detail: path,
      kind: 'file',
      ref: { type: 'file', path, workspaceKey },
    }
  },
  undefined,
  (context) => isFile(context) && canOpen(context) && !!localEntry(context)?.inCurrentProject,
)

export function createLocalEntryContextCommands(): Command[] {
  return [
    {
      id: 'localEntry.open',
      label: '打开',
      contextOnly: true,
      category: '文件',
      visible: canOpen,
      action: (context) => openLocalEntry(requireLocalEntry(context)),
    },
    {
      id: 'localEntry.openWithSystem',
      label: '用系统应用打开',
      contextOnly: true,
      category: '文件',
      visible: (context) => isFile(context) && canOpen(context),
      action: (context) => window.cclinkStudio.fs.openPath(requireLocalEntry(context).path),
    },
    {
      id: 'localEntry.openAsProject',
      label: '作为项目打开…',
      contextOnly: true,
      category: '文件',
      visible: (context) =>
        isDirectory(context) && !localEntry(context)?.unresolvedLink && canOpen(context),
      action: (context) =>
        useFsStore.getState().openWorkspacePicker({
          defaultPath: requireLocalEntry(context).path,
          title: '作为项目打开',
        }),
    },
    {
      id: 'localEntry.reveal',
      label: '在 Finder 中显示',
      contextOnly: true,
      category: '文件',
      contextLabel: (context) => localEntry(context)?.finderOnly?.label ?? '在 Finder 中显示',
      enabled: (context) => {
        const reason = localEntry(context)?.finderOnly?.disabledReason
        return reason ? { enabled: false, reason } : true
      },
      action: async (context) => {
        const target = requireLocalEntry(context)
        if (target.finderOnly) {
          const workspace = captureActiveWorkspaceTarget()
          await checkLocalEntry(target)
          if (!isWorkspaceTargetCurrent(workspace)) return
          if (target.fileType === 'directory') return window.cclinkStudio.fs.openPath(target.path)
        }
        return window.cclinkStudio.fs.revealLocalPath(target.path)
      },
    },
    ...fileActions.commands,
    {
      id: 'localEntry.copyPath',
      shortcut: '⌥⌘C',
      label: '复制路径',
      visible: (context) => !localEntry(context)?.finderOnly,
      contextOnly: true,
      category: '文件',
      action: async (context) => {
        try {
          await navigator.clipboard.writeText(requireLocalEntry(context).path)
          useToastStore.getState().show('已复制路径', 'success')
        } catch (error) {
          useToastStore.getState().show(`复制失败: ${String(error)}`, 'error')
        }
      },
    },
  ]
}

export const localEntryMenuContributions: MenuContribution[] = [
  {
    id: 'local-entry.open',
    targetKinds: ['local-entry'],
    group: '10-open',
    order: 10,
    commandId: 'localEntry.open',
  },
  {
    id: 'local-entry.open-with-system',
    targetKinds: ['local-entry'],
    group: '10-open',
    order: 20,
    commandId: 'localEntry.openWithSystem',
    icon: '↗',
  },
  {
    id: 'local-entry.open-as-project',
    targetKinds: ['local-entry'],
    group: '10-open',
    order: 30,
    commandId: 'localEntry.openAsProject',
    icon: '📁',
  },
  {
    id: 'local-entry.reveal',
    targetKinds: ['local-entry'],
    group: '40-copy',
    order: 10,
    commandId: 'localEntry.reveal',
    icon: '↗',
  },
  ...fileActions.contributions,
  {
    id: 'local-entry.copy-path',
    targetKinds: ['local-entry'],
    group: '40-copy',
    order: 20,
    commandId: 'localEntry.copyPath',
    icon: '📎',
  },
]
