import { describe, expect, it, vi } from 'vitest'
import { registerEditorContextSurface } from '../../features/context-actions/editor-context-surface'
import { registerTerminalContextSurface } from '../../features/context-actions/terminal-context-surface'
import { registerScheduledTaskDraft } from '../../features/scheduled-tasks/scheduled-task-draft-registry'
import { useTabStore } from '../../stores/tab-store'
import { createWorkbenchCommands } from './workbench-commands'

describe('workbench.save', () => {
  it('delegates Cmd+S to the active scheduled task draft', async () => {
    const save = vi.fn(async () => true)
    const unregister = registerScheduledTaskDraft('scheduled-task-1', { save })
    useTabStore.setState({
      tabs: [
        {
          id: 'scheduled-task-1',
          type: 'scheduled-task',
          title: '每日简报',
          icon: '🕘',
          dirty: true,
          workspaceRef: { kind: 'local', path: '/tmp/project' },
          scheduledTask: { taskId: 'task-1', draftKey: 'task-1' },
        },
      ],
      activeTabId: 'scheduled-task-1',
    })
    try {
      const command = createWorkbenchCommands().find(
        (candidate) => candidate.id === 'workbench.save',
      )!

      expect(command.enabled?.({ source: 'shortcut' })).toMatchObject({ enabled: true })
      await command.action()
      expect(save).toHaveBeenCalledOnce()
    } finally {
      unregister()
      useTabStore.setState({ tabs: [], activeTabId: null })
    }
  })
})

describe('workbench.find', () => {
  it('delegates editor find to the existing editor surface', () => {
    useTabStore.setState({
      tabs: [{ id: 'editor-1', type: 'editor', title: 'test', icon: '' }],
      activeTabId: 'editor-1',
    })
    const openFind = vi.fn()
    const unregister = registerEditorContextSurface('editor-1', {
      getSelectionText: () => '',
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      selectAll: vi.fn(),
      openFind,
      closeFind: vi.fn(),
    })
    const command = createWorkbenchCommands().find(
      (candidate) => candidate.id === 'workbench.find',
    )!
    const context = {
      source: 'shortcut' as const,
      target: {
        kind: 'editor' as const,
        workspaceKey: null,
        tabId: 'editor-1',
        filePath: '/tmp/example.md',
        editorKind: 'markdown' as const,
        range: null,
        dirty: false,
      },
    }

    expect(command.enabled?.(context)).toMatchObject({ enabled: true })
    command.action(context)
    expect(openFind).toHaveBeenCalledOnce()
    useTabStore.setState({ tabs: [], activeTabId: null })
    expect(command.enabled?.(context)).toMatchObject({ enabled: false })
    unregister()
  })

  it('delegates terminal find without registering a second terminal.find command', () => {
    const openFind = vi.fn()
    const unregister = registerTerminalContextSurface('terminal-1', {
      getSelectionText: () => '',
      copy: vi.fn(),
      paste: vi.fn(),
      clear: vi.fn(),
      openFind,
      closeFind: vi.fn(),
    } as never)
    const commands = createWorkbenchCommands()
    const context = {
      source: 'context-menu' as const,
      target: {
        kind: 'terminal' as const,
        workspaceKey: null,
        tabId: 'terminal-tab-1',
        sessionId: 'terminal-1',
        status: 'running' as const,
        selectionText: '',
      },
    }

    expect(commands.some((command) => command.id === 'terminal.find')).toBe(false)
    commands.find((command) => command.id === 'workbench.find')?.action(context)
    expect(openFind).toHaveBeenCalledOnce()
    unregister()
  })
})

describe('workbench.saveAs', () => {
  it('follows the right-clicked editor and skips editors embedded in a page', () => {
    useTabStore.setState({
      tabs: [
        { id: 'home', type: 'workspace-home', title: '首页', icon: '' },
        { id: 'note', type: 'editor', title: 'a.md', icon: '', filePath: '/p/a.md' },
      ],
      activeTabId: 'note',
    })
    const command = createWorkbenchCommands().find((item) => item.id === 'workbench.saveAs')!
    const enabled = (tabId: string) =>
      command.enabled?.({
        source: 'context-menu',
        target: {
          kind: 'editor',
          workspaceKey: null,
          tabId,
          filePath: '/p/a.md',
          editorKind: 'markdown',
          range: null,
          dirty: false,
        },
      })
    try {
      expect(enabled('note')).toMatchObject({ enabled: true })
      expect(enabled('plan:/p/a.md')).toMatchObject({ enabled: false })
    } finally {
      useTabStore.setState({ tabs: [], activeTabId: null })
    }
  })
})
