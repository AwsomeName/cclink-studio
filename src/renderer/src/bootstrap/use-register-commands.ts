import { createCompanyWorkspaceCommands } from '../features/company-workspace/company-workspace-commands'
import { macKeyboard } from '@shared/keybindings'
import { useSettingsStore } from '../stores/settings-store'
import { trackRecentTabs } from './commands/terminal-navigation'
import { useEffect } from 'react'
import { useCommandStore } from '../stores/command-store'
import { useTabStore } from '../stores/tab-store'
import { revealSettingsAgent } from '../stores/app-page-store'
import { useUIStore } from '../stores/ui-store'
import { createAgentCommands } from './commands/agent-commands'
import { createVoiceInputCommands } from '../features/voice-input/voice-input-commands'
import { createBrowserCommands } from './commands/browser-commands'
import { createDiagnosticsCommands } from './commands/diagnostics-commands'
import { createFileCommands } from './commands/file-commands'
import { createSettingsCommands } from './commands/settings-commands'
import { createTabCommands } from './commands/tab-commands'
import { createViewCommands } from './commands/view-commands'
import { createWindowCommands } from './commands/window-commands'
import { createWorkbenchCommands } from './commands/workbench-commands'
import { createMarkdownCommands } from './commands/markdown-commands'
import { createWorkspaceCommands } from './commands/workspace-commands'

/** 注册核心命令。 */
export function useRegisterCommands(): void {
  const standard = useSettingsStore(
    (s) => macKeyboard() && s.settings.macShortcutLayout === 'standard',
  )
  const terminalFirst = useSettingsStore(
    (s) => macKeyboard() && s.settings.macNewTabTarget === 'terminal',
  )
  useEffect(trackRecentTabs, [])
  const toggleSidebar = useUIStore((s) => s.toggleSidebar)
  const toggleAgentPanel = useUIStore((s) => s.toggleAgentPanel)
  const setAgentPanelMode = useUIStore((s) => s.setAgentPanelMode)
  const resetAgentLayout = useUIStore((s) => s.resetAgentLayout)
  const registerCommands = useCommandStore((s) => s.registerCommands)

  useEffect(() => {
    registerCommands([
      ...createViewCommands({
        toggleSidebar,
        toggleAgentPanel: () => {
          if (revealSettingsAgent()) return useUIStore.getState().showAgentChat()
          toggleAgentPanel()
          const { activeTabId, setTabLayout } = useTabStore.getState()
          if (activeTabId)
            setTabLayout(
              activeTabId,
              useUIStore.getState().agentPanelVisible ? 'standard' : 'focus',
            )
        },
        focusAgentPanel: () => setAgentPanelMode('center', 'user'),
        resetAgentLayout,
      }),
      ...createTabCommands(standard, terminalFirst),
      ...createFileCommands(),
      ...createSettingsCommands(),
      ...createAgentCommands(),
      ...createVoiceInputCommands(),
      ...createBrowserCommands(),
      ...createDiagnosticsCommands(),
      ...createWindowCommands(),
      ...createWorkbenchCommands(standard),
      ...createMarkdownCommands(standard),
      ...createWorkspaceCommands(),
      ...createCompanyWorkspaceCommands(),
    ])
  }, [
    standard,
    terminalFirst,
    registerCommands,
    toggleSidebar,
    toggleAgentPanel,
    setAgentPanelMode,
    resetAgentLayout,
  ])
}
