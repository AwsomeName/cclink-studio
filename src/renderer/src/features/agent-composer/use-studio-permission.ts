import { useState } from 'react'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../../components/common/Toast'
import type { PermissionMode } from '../../types'

// Studio owns this preference. The bootstrap settings subscription mirrors it into the local Agent.
export function useStudioPermission() {
  const permissionMode = useSettingsStore((s) => s.settings.permissionMode)
  const loading = useSettingsStore((s) => s.loading)
  const [saving, setSaving] = useState(false)
  const onPermissionModeChange = async (mode: PermissionMode) => {
    const store = useSettingsStore.getState()
    if (saving || store.loading || mode === store.settings.permissionMode) return
    setSaving(true)
    try {
      if (!(await store.updateSettings({ permissionMode: mode })))
        useToastStore
          .getState()
          .show(useSettingsStore.getState().error || '权限模式保存失败，已保持原模式', 'error')
    } finally {
      setSaving(false)
    }
  }
  return {
    permissionMode,
    onPermissionModeChange,
    permissionDisabledReason: loading || saving ? '正在同步 Studio 权限模式' : undefined,
  }
}
