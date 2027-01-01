import { create } from 'zustand'
import { useAppPageStore, waitForSettingsNavigationIdle } from '../../stores/app-page-store'
import type { CloudStatus, UploadSource } from '@shared/cloud-storage'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import { StaleContextTargetError } from '../context-actions/context-target'
import { openDriveSettings } from './navigation'
import { useToastStore } from '../../components/common/Toast'

type Selection = {
  moveToTrash: boolean
  root: string
  filePath: string
  target: WorkspaceTarget
  source: UploadSource
  status: CloudStatus
}
export const useUpload = create<{ selection?: Selection }>(() => ({}))
export async function selectUpload(
  root: string,
  filePath?: string,
  valid = () => true,
  moveToTrash = false,
  returning = false,
) {
  const target = captureActiveWorkspaceTarget()
  function check() {
    if (
      target.ref.kind !== 'local' ||
      target.ref.path !== root ||
      !isWorkspaceTargetCurrent(target) ||
      !valid()
    )
      throw new StaleContextTargetError('文件或项目已变化，请重新选择')
  }
  check()
  const api = window.cclinkStudio.cloudStorage
  const result = await api.query({ action: 'status' })
  check()
  if (!result.ok) throw Error(result.safeMessage)
  if (!result.status.authorized) {
    if (returning) return
    openDriveSettings()
    await waitForSettingsNavigationIdle()
    if (useAppPageStore.getState().page !== 'settings') return
    // Keep only the original intent for this settings visit. Take a fresh
    // workspace generation and inspect the source again on return.
    const off = useAppPageStore.subscribe(({ page, navigating }) => {
      if (navigating || page === 'settings') return
      off()
      const ref = captureActiveWorkspaceTarget().ref
      if (page === 'workbench' && ref.kind === 'local' && ref.path === root)
        void selectUpload(root, filePath, () => true, moveToTrash, true).catch(showUploadError)
    })
    return
  }
  if (!filePath) {
    const picked = await window.cclinkStudio.dialog.showOpenDialog({
      title: '选择上传到 Google Drive 的文件',
      defaultPath: root,
    })
    if (picked.canceled || !picked.filePaths.length) return
    filePath = picked.filePaths[0]
  }
  check()
  const inspected = await api.command({
    action: 'inspect',
    filePath,
    workspacePath: root,
    revision: result.status.revision,
    connectionId: 'default',
  })
  check()
  if (!inspected.ok || !inspected.source)
    throw new StaleContextTargetError(inspected.ok ? '文件已变化' : inspected.safeMessage)
  useUpload.setState({
    selection: {
      moveToTrash,
      root,
      filePath,
      target,
      status: inspected.status,
      source: inspected.source,
    },
  })
}
function showUploadError(e: unknown) {
  useToastStore.getState().show(e instanceof Error ? e.message : '请选择有效文件', 'error')
}
export function pickUpload(root: string) {
  void selectUpload(root).catch(showUploadError)
}
