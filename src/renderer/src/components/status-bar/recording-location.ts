import type { RecordingSnapshot } from '@shared/recording'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFsStore } from '../../stores/fs-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import type { FileTreeNode } from '../../utils/workspace-tree'

type Clip = Extract<RecordingSnapshot, { id: string }>

export function recordingFolder(tree: FileTreeNode[]) {
  return tree.find((node) => node.name === '录屏')
}

async function validateClip(clip: Clip) {
  const result = await window.cclinkStudio.window.recording({ action: 'reveal', id: clip.id })
  if (result.phase === 'failed') throw new Error(result.message)
  if (
    result.phase !== 'saved' ||
    result.id !== clip.id ||
    !result.fileName ||
    result.workspacePath !== clip.workspacePath ||
    result.fileName !== clip.fileName
  )
    throw new Error('录屏结果已更新，请从录屏目录查看')
}

// A setup request stays in the active workspace. Only an attested clip can switch back.
export async function openRecordingLocation(source: string | Clip): Promise<void> {
  const clip = typeof source === 'string' ? undefined : source
  const path = typeof source === 'string' ? source : source.workspacePath
  const initial = captureActiveWorkspaceTarget()
  if (clip && (initial.ref.kind !== 'local' || initial.ref.path !== path)) {
    await validateClip(clip)
    if (!isWorkspaceTargetCurrent(initial) || useFsStore.getState().switchingPath)
      throw new Error('项目正在切换，请稍后重试')
    if (!useOpenProjectsStore.getState().openProjectPaths.includes(path))
      throw new Error('录制时的项目已关闭，请先重新打开该项目')
    await openWorkspaceRef(localWorkspaceRef(path))
  }

  const target = captureActiveWorkspaceTarget()
  function current() {
    const fs = useFsStore.getState()
    if (
      !isWorkspaceTargetCurrent(target) ||
      target.ref.kind !== 'local' ||
      target.ref.path !== path ||
      fs.workspacePath !== path ||
      fs.switchingPath
    )
      throw new Error('当前项目已改变，请重新打开录屏面板')
    return fs
  }
  // The sidebar may have been hidden during recording, with no file watcher attached.
  if (!(await current().refreshDir(path))) throw new Error('无法读取项目目录，请检查访问权限')
  const folder = recordingFolder(current().tree)
  if (!folder) throw new Error('录屏目录不存在或已移动')
  if (folder.type !== 'directory' || folder.symbolicLink)
    throw new Error('录屏路径不是普通文件夹，请检查项目目录')
  if (!(await current().refreshDir(folder.path)))
    throw new Error('无法读取录屏目录，请检查访问权限')
  if (clip) await validateClip(clip)
  const fs = current()
  const node = recordingFolder(fs.tree)
  if (!node || node.path !== folder.path || node.symbolicLink || !node.children)
    throw new Error('录屏目录已改变，请重试')
  const selection = clip
    ? node.children.find(
        (child) => child.name === clip.fileName && child.type === 'file' && !child.symbolicLink,
      )
    : node
  if (!selection) throw new Error('未在录屏目录中找到本次录制的视频')
  if (!node.expanded) await fs.toggleDir(node.path)
  current().setSelectedPath(selection.path)
  useUIStore.getState().showPanel('files')
  useAppPageStore.getState().showWorkbench()
}
