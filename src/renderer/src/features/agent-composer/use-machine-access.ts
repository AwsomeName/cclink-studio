import { useCallback, useEffect } from 'react'
import { isOwnerConversationId } from '@shared/owner/profile'
import { useToastStore } from '../../components/common/Toast'
import { useSettingsStore } from '../../stores/settings-store'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'

export interface MachineAccessControl {
  project?: boolean
  enabled: boolean
  onChange(enabled: boolean): void
}

const NOTICE_KEY = 'cclink.personal-space-full-access-notice.v1'

/**
 * Separate My Space and automatic project switches (ADRs 0060, 0078). This only displays and
 * stores the setting; the main process decides the actual grant for every message.
 */
export function useMachineAccess(
  conversationId: string,
  active: WorkspaceRef,
  supported: boolean,
): MachineAccessControl | undefined {
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
  const settings = useSettingsStore((state) => state.settings)
  const project =
    supported &&
    active.kind === 'local' &&
    active.path !== personalPath &&
    ordinaryAgentChat(conversationId) &&
    settings.permissionMode === 'auto'
  const enabled = project
    ? settings.autoProjectAccess === 'machine'
    : settings.personalSpaceFullAccess
  const loading = useSettingsStore((state) => state.loading)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const showToast = useToastStore((state) => state.show)
  const applies =
    !!personalPath &&
    active.kind === 'local' &&
    active.path === personalPath &&
    !isOwnerConversationId(conversationId) &&
    !/^(?:article-publishing|image-research)-/.test(conversationId)

  useEffect(() => {
    if (project || !applies || loading || !enabled || localStorage.getItem(NOTICE_KEY)) return
    localStorage.setItem(NOTICE_KEY, '1')
    // The success style is the one the status bar widens for, so the sentence stays readable.
    showToast('我的空间对话可读写全机文件，可在权限菜单关闭', 'success', { durationMs: 10_000 })
  }, [project, applies, enabled, loading, showToast])

  const onChange = useCallback(
    (next: boolean) => {
      void updateSettings(
        project
          ? { autoProjectAccess: next ? 'machine' : 'workspace' }
          : { personalSpaceFullAccess: next },
      ).then((saved) => {
        if (!saved)
          showToast(
            useSettingsStore.getState().error || '全机访问设置保存失败，已保持原状',
            'error',
          )
        else
          showToast(
            next ? '全机访问已开启，下一条消息起生效' : '全机访问已关闭，下一条消息起生效',
            'success',
          )
      })
    },
    [project, showToast, updateSettings],
  )
  return applies || project ? { project, enabled, onChange } : undefined
}
