import { useEffect, useRef } from 'react'
import { useSettingsStore } from '../stores/settings-store'
import { useTabStore } from '../stores/tab-store'

// v3：Claude Agent SDK 移出安装包，未安装适配组件的用户需要看到按需一键安装入口（ADR 0093）。
export const COMPONENT_SETUP_PAGE_VERSION = 3

export function shouldOpenComponentSetupPage(seenVersion: number): boolean {
  return seenVersion < COMPONENT_SETUP_PAGE_VERSION
}

/** 新安装或升级缺少 Claude 适配组件时，打开一次组件管理页（不阻断工作台）。 */
export function useComponentSetupOnboarding(workspaceReady: boolean): void {
  const loading = useSettingsStore((state) => state.loading)
  const seenVersion = useSettingsStore((state) => state.settings.componentSetupPageSeenVersion)
  const claudeRuntimeSource = useSettingsStore((state) => state.settings.claudeRuntimeSource)
  const agentEngine = useSettingsStore((state) => state.settings.agentEngine)
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const openTab = useTabStore((state) => state.openTab)
  const handled = useRef(false)

  useEffect(() => {
    if (workspaceReady) void loadSettings()
  }, [loadSettings, workspaceReady])

  useEffect(() => {
    if (!workspaceReady || loading || handled.current) return
    if (!shouldOpenComponentSetupPage(seenVersion)) return

    handled.current = true
    void (async () => {
      let open = seenVersion < 2
      if (!open) {
        const sdk = await window.cclinkStudio?.runtimeComponents
          ?.getManagedClaudeSdkStatus?.()
          .catch(() => null)
        const managed = await window.cclinkStudio?.runtimeComponents
          ?.getManagedClaudeStatus?.()
          .catch(() => null)
        const usesClaude =
          claudeRuntimeSource === 'managed' ||
          agentEngine === 'local-claude-code' ||
          Boolean(managed?.installedVersions?.length)
        open = Boolean(usesClaude && sdk && sdk.health !== 'healthy')
      }
      if (open) {
        openTab({
          type: 'settings',
          title: '组件管理',
          icon: '🧩',
          settingsSection: 'components',
        })
      }
      void updateSettings({ componentSetupPageSeenVersion: COMPONENT_SETUP_PAGE_VERSION })
    })()
  }, [
    agentEngine,
    claudeRuntimeSource,
    loading,
    openTab,
    seenVersion,
    updateSettings,
    workspaceReady,
  ])
}
