import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../../components/common/Toast'
import type { PermissionMode } from '../../types'

// Studio owns this preference. The bootstrap settings subscription mirrors it into the local Agent.
export function useStudioPermission() {
  const permissionMode = useSettingsStore((s) => s.settings.permissionMode)
  const loading = useSettingsStore((s) => s.loading)
  // Shared across all mounted instances — prevents concurrent duplicate submissions.
  const permissionSaving = useSettingsStore((s) => s.permissionSaving)
  const onPermissionModeChange = async (mode: PermissionMode) => {
    const store = useSettingsStore.getState()
    if (store.permissionSaving || store.loading || mode === store.settings.permissionMode) return
    store.setPermissionSaving(true)
    try {
      if (!(await store.updateSettings({ permissionMode: mode })))
        useToastStore
          .getState()
          .show(useSettingsStore.getState().error || '权限模式保存失败，已保持原模式', 'error')
    } finally {
      // Always release so other panels can retry even if the caller unmounted.
      useSettingsStore.getState().setPermissionSaving(false)
    }
  }
  return {
    permissionMode,
    onPermissionModeChange,
    permissionDisabledReason: loading || permissionSaving ? '正在同步 Studio 权限模式' : undefined,
  }
}
