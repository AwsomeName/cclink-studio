import type { GitTransferInput } from '@shared/git'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import {
  beginWorkspaceRuntimeTransition,
  cancelWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
} from '../../utils/workspace-transition'
import { openWorkspaceRef } from './workspace-open-controller'
import { useWorkspaceOpenStore } from './workspace-open-store'

/** Reserve the selection before resolving a path. A completed clone or create
 * owns its files, but cannot take over another selection or a reopened dialog. */
export function beginLocalWorkspaceOpen() {
  const generation = beginWorkspaceRuntimeTransition()
  const surface = useWorkspaceOpenStore.getState()
  const source = captureActiveWorkspaceTarget()
  const current = () =>
    isWorkspaceRuntimeTransitionCurrent(generation) &&
    (!surface.open || useWorkspaceOpenStore.getState() === surface)
  const assertPending = () => {
    if (!current() || !isWorkspaceTargetCurrent(source))
      throw Error('打开请求已失效，已保留本地文件，请重新选择项目')
  }
  async function open(path: string, refreshSettings = false) {
    assertPending()
    const unsubscribe = surface.open
      ? useWorkspaceOpenStore.subscribe(() => {
          if (!current()) cancelWorkspaceRuntimeTransition(generation)
        })
      : undefined
    const ref = await openWorkspaceRef({ kind: 'local', path }, { generation }).finally(() =>
      unsubscribe?.(),
    )
    if (ref.kind !== 'local') throw Error('未打开本地项目')
    const target = captureActiveWorkspaceTarget()
    const assertCurrent = () => {
      if (!current() || !isWorkspaceTargetCurrent(target)) throw Error('项目已切换，已停止后续导航')
    }
    assertCurrent()
    if (refreshSettings) {
      await useWorkspaceStore.getState().refreshSettings()
      assertCurrent()
    }
    return { ref, assertCurrent }
  }
  return { assertPending, open }
}

export async function downloadWorkspace(input: GitTransferInput & { action: 'clone' }) {
  const result = await window.cclinkStudio.git.transfer(input)
  if (!result.success) throw Error(result.error.message)
  return result.snapshot
}
export async function cloneAndOpenWorkspace(input: GitTransferInput & { action: 'clone' }) {
  const request = beginLocalWorkspaceOpen()
  return request.open((await downloadWorkspace(input)).workspacePath, true)
}
