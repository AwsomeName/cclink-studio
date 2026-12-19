import { macKeyboard } from '@shared/keybindings'
import { useTabStore } from '../../stores/tab-store'
import { useEditorStore } from '../../stores/editor-store'
import { useAgentStore } from '../../stores/agent-store'
import type { Command } from '../../stores/command-store'

export function createWindowCommands(): Command[] {
  return [
    {
      id: 'window.reload',
      label: '重新加载窗口',
      category: '窗口',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: macKeyboard() ? [] : [{ code: 'KeyR', modifiers: ['primary'] }],
      },
      action: () => {
        const dirty =
          useTabStore.getState().tabs.some((t) => t.dirty) ||
          Object.values(useEditorStore.getState().files).some((file) => file.dirty)
        const busy = Object.values(useAgentStore.getState().conversations).some(
          (c) => c.loading || c.activeRunId,
        )
        if (dirty) throw new Error('请先保存所有更改再重新加载窗口')
        if (busy) throw new Error('请先结束运行中的 Agent 任务')
        if (window.confirm('重新加载 Studio 窗口？未提交的输入可能丢失。'))
          return window.cclinkStudio.window.reload()
      },
    },
    {
      id: 'window.toggleDevtools',
      label: '切换开发者工具',
      category: '窗口',
      action: () => window.cclinkStudio.window.toggleDevtools(),
    },
  ]
}
