import { createCompanyWorkspaceCommands } from '../features/company-workspace/company-workspace-commands'
import { useEffect } from 'react'
import { useCommandStore } from '../stores/command-store'
import { useTabStore } from '../stores/tab-store'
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
      ...createTabCommands(),
      ...createFileCommands(),
      ...createSettingsCommands(),
      ...createAgentCommands(),
      ...createVoiceInputCommands(),
      ...createBrowserCommands(),
      ...createDiagnosticsCommands(),
      ...createWindowCommands(),
      ...createWorkbenchCommands(),
      ...createMarkdownCommands(),
      ...createWorkspaceCommands(),
      ...createCompanyWorkspaceCommands(),
    ])
  }, [registerCommands, toggleSidebar, toggleAgentPanel, setAgentPanelMode, resetAgentLayout])
}
