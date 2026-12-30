import type { KeyboardEvent, MouseEvent } from 'react'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'
import {
  checkLocalEntry,
  type LocalEntryTarget,
} from '../context-actions/domains/local-entry-context-actions'
import { prepareVideoNavigation } from './video-navigation'
import { openLocalFile } from '../local-browse/open-local-path'

export type VideoFileTarget = LocalEntryTarget & {
  finderOnly: NonNullable<LocalEntryTarget['finderOnly']>
}

export function videoFileTarget(
  workspaceKey: string,
  path: string,
  finderOnly: VideoFileTarget['finderOnly'],
  fileType: 'file' | 'directory' = 'file',
): VideoFileTarget {
  return {
    kind: 'local-entry',
    workspaceKey,
    tabId: useTabStore.getState().activeTabId ?? '',
    name: path.split(/[\\/]/).at(-1) ?? '',
    path,
    fileType,
    finderOnly,
  }
}

export function videoFileMenu(target: VideoFileTarget) {
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault()
      event.stopPropagation()
      useContextMenuStore
        .getState()
        .show({ target, x: event.clientX, y: event.clientY, focusReturn: event.currentTarget })
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      useContextMenuStore
        .getState()
        .show(buildKeyboardContextMenuInput(target, event.target as HTMLElement))
    },
  }
}

export function FinderButton({
  target,
  className = 'video-icon-btn',
}: {
  target: VideoFileTarget
  className?: string
}) {
  const { label, disabledReason } = target.finderOnly
  const title = disabledReason ? label + '（' + disabledReason + '）' : label
  const reveal = async () => {
    const result = await useCommandStore
      .getState()
      .executeCommand('localEntry.reveal', { source: 'toolbar', target })
    if (!result.ok) useToastStore.getState().show(result.message ?? '无法在 Finder 中显示', 'error')
  }
  return (
    <button
      type="button"
      className={className}
      title={title}
      aria-label={title}
      disabled={!!disabledReason}
      onClick={() => void reveal()}
    >
      ↗
    </button>
  )
}

export function outputTarget(root: string, path: string) {
  return videoFileTarget(root, path, {
    label: '在 Finder 中显示成片',
    missingMessage: '成片文件已删除或移动，请重新导出',
  })
}

export async function openVideoFile(target: VideoFileTarget) {
  const workspace = captureActiveWorkspaceTarget()
  const tabId = useTabStore.getState().activeTabId
  const current = () =>
    isWorkspaceTargetCurrent(workspace) && useTabStore.getState().activeTabId === tabId
  if (!(await prepareVideoNavigation()) || !current()) return
  try {
    await checkLocalEntry(target)
    if (current()) await openLocalFile(target.path, { current })
  } catch (error) {
    useToastStore.getState().show(error instanceof Error ? error.message : String(error), 'error')
  }
}

export function OutputButton({
  target,
  unavailable,
}: {
  target: VideoFileTarget
  unavailable: string
}) {
  const exported = target.fileType === 'file'
  const title = exported ? '在 Tab 中播放成片' : unavailable
  return (
    <button
      type="button"
      className="video-icon-btn"
      title={title}
      aria-label={title}
      disabled={!exported}
      onClick={() => void openVideoFile(target)}
    >
      ▷
    </button>
  )
}
