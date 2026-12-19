import { useWorkspaceStore } from '../../../stores/workspace-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../stores/agent-store'
import { useFsStore } from '../../../stores/fs-store'
import { useTabStore } from '../../../stores/tab-store'
import { resolveMenuContributions } from '../menu-contribution-registry'
import { createFileContextCommands } from './file-context-actions'
import {
  createTabContextCommands,
  renameWorkbenchTab,
  tabMenuContributions,
} from './tab-context-actions'

beforeEach(() => {
  vi.unstubAllGlobals()
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useFsStore.setState(useFsStore.getInitialState(), true)
})

describe('renameWorkbenchTab', () => {
  it('renames browser tabs', async () => {
    useTabStore.getState().openTab({
      type: 'browser',
      title: '浏览器',
      icon: '🌐',
      forceNew: true,
    })
    const tab = useTabStore.getState().tabs[0]

    await expect(renameWorkbenchTab(tab.id, '  知乎工作台  ')).resolves.toBe(true)
    expect(useTabStore.getState().tabs[0].title).toBe('知乎工作台')
  })

  it('keeps the current title when the new title is empty or cancelled', async () => {
    useTabStore.getState().openTab({
      type: 'agent-role',
      title: '设置',
      icon: '◇',
      agentRole: { roleId: 'fact-checker', version: 1 },
    })
    const tab = useTabStore.getState().tabs[0]

    await expect(renameWorkbenchTab(tab.id, '   ')).resolves.toBe(false)
    await expect(renameWorkbenchTab(tab.id, null)).resolves.toBe(false)
    expect(useTabStore.getState().tabs[0].title).toBe('设置')
  })

  it('keeps conversation tabs and their backing conversations in sync', async () => {
    const conversationId = useAgentStore.getState().createConversation({
      surface: 'workbench-tab',
      activate: false,
    })
    useTabStore.getState().openTab({
      type: 'conversation',
      title: '新工作会话',
      icon: '🤖',
      conversation: {
        surface: 'workbench-tab',
        runtime: useAgentStore.getState().conversations[conversationId].runtime,
        sessionId: conversationId,
      },
    })
    const tab = useTabStore.getState().tabs[0]

    await expect(renameWorkbenchTab(tab.id, '设计复盘')).resolves.toBe(true)
    expect(useTabStore.getState().tabs[0].title).toBe('设计复盘')
    expect(useAgentStore.getState().conversations[conversationId].title).toBe('设计复盘')
  })

  it('delegates file-backed tabs to the file rename operation', async () => {
    const confirmRename = vi.fn().mockResolvedValue(true)
    useFsStore.setState({ confirmRename })
    useTabStore.getState().openTab({
      type: 'editor',
      title: '旧名称.md',
      icon: '📄',
      filePath: '/project/旧名称.md',
    })
    const tab = useTabStore.getState().tabs[0]

    await expect(renameWorkbenchTab(tab.id, '新名称.md')).resolves.toBe(true)
    expect(confirmRename).toHaveBeenCalledWith('/project/旧名称.md', '新名称.md')
    expect(useTabStore.getState().tabs[0].title).toBe('旧名称.md')
  })

  it('reports file rename failures without changing the tab title', async () => {
    const confirmRename = vi.fn().mockResolvedValue(false)
    useFsStore.setState({ confirmRename, operationError: '重命名失败: 目标文件已存在' })
    useTabStore.getState().openTab({
      type: 'editor',
      title: '旧名称.md',
      icon: '📄',
      filePath: '/project/旧名称.md',
    })
    const tab = useTabStore.getState().tabs[0]
    const command = createTabContextCommands().find((item) => item.id === 'workbench.renameTab')!

    await expect(
      command.action({
        source: 'context-menu',
        target: {
          kind: 'tab',
          workspaceKey: null,
          tabId: tab.id,
          tabType: 'editor',
        },
        inputValue: '新名称.md',
      }),
    ).rejects.toThrow('目标文件已存在')
    expect(useTabStore.getState().tabs[0].title).toBe('旧名称.md')
  })
})

function openBrowserTabs(...titles: string[]): string[] {
  for (const title of titles) {
    useTabStore.getState().openTab({ type: 'browser', title, icon: '🌐', forceNew: true })
  }
  return useTabStore.getState().tabs.map((tab) => tab.id)
}

describe('tab management context commands', () => {
  it('closes only tabs to the right of the target', async () => {
    const [first, second] = openBrowserTabs('一', '二', '三')
    const command = createTabContextCommands().find(
      (item) => item.id === 'workbench.closeTabsToRight',
    )!

    await command.action({
      source: 'context-menu',
      target: { kind: 'tab', workspaceKey: null, tabId: second, tabType: 'browser' },
    })

    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([first, second])
  })

  it('keeps the target while closing every other tab', async () => {
    const [, second] = openBrowserTabs('一', '二', '三')
    const command = createTabContextCommands().find(
      (item) => item.id === 'workbench.closeOtherTabs',
    )!

    await command.action({
      source: 'context-menu',
      target: { kind: 'tab', workspaceKey: null, tabId: second, tabType: 'browser' },
    })

    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([second])
  })
})

describe('file-backed tab path context commands', () => {
  beforeEach(() =>
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/project' }),
  )
  it('copies the absolute and workspace-relative file paths through the shared file commands', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    useFsStore.setState({ workspacePath: '/project' })
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'note.md',
      icon: '📄',
      filePath: '/project/docs/note.md',
      workspaceRef: { kind: 'local', path: '/project' },
    })
    const tab = useTabStore.getState().tabs[0]
    const context = {
      source: 'context-menu' as const,
      target: {
        kind: 'tab' as const,
        workspaceKey: '/project',
        tabId: tab.id,
        tabType: tab.type,
      },
    }
    const commands = createFileContextCommands()

    await commands.find((item) => item.id === 'fileTree.copyAbsolutePath')!.action(context)
    await commands.find((item) => item.id === 'fileTree.copyRelativePath')!.action(context)

    expect(writeText).toHaveBeenNthCalledWith(1, '/project/docs/note.md')
    expect(writeText).toHaveBeenNthCalledWith(2, 'docs/note.md')
  })

  it('shows path actions only for local file-backed tabs', () => {
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'note.md',
      icon: '📄',
      filePath: '/project/note.md',
      workspaceRef: { kind: 'local', path: '/project' },
    })
    useWorkspaceStore.getState().commitActiveWorkspace({
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'endpoint-1',
      workspaceId: 'workspace-1',
      path: '/remote',
    })
    useTabStore.getState().openTab({
      type: 'remote-file',
      title: 'remote.md',
      icon: '📄',
      filePath: '/remote/remote.md',
      workspaceRef: {
        kind: 'remote',
        transport: 'cclink',
        endpointId: 'endpoint-1',
        workspaceId: 'workspace-1',
        path: '/remote',
      },
      remoteFile: {
        serverId: 'endpoint-1',
        workspaceId: 'workspace-1',
        workspacePath: '/remote',
        path: '/remote/remote.md',
      },
    })
    const [localTab, remoteTab] = useTabStore.getState().tabs
    const contributionIds = (tabId: string, workspaceKey: string) =>
      resolveMenuContributions(tabMenuContributions, {
        source: 'context-menu',
        target: { kind: 'tab', workspaceKey, tabId, tabType: 'editor' },
      }).map((item) => item.id)

    expect(contributionIds(localTab.id, '/project')).toEqual(
      expect.arrayContaining(['tab.copy-absolute-path', 'tab.copy-relative-path']),
    )
    expect(contributionIds(remoteTab.id, 'cclink://endpoint-1/workspace-1')).not.toEqual(
      expect.arrayContaining(['tab.copy-absolute-path', 'tab.copy-relative-path']),
    )
  })
})

describe('pinned tab commands', () => {
  it('toggles the clicked tab and preserves it when closing other tabs', async () => {
    const [first, second, third] = openBrowserTabs('一', '二', '三')
    const commands = createTabContextCommands()
    const context = (tabId: string) => ({
      source: 'context-menu' as const,
      target: { kind: 'tab' as const, workspaceKey: null, tabId, tabType: 'browser' },
    })
    const pin = commands.find((item) => item.id === 'workbench.toggleTabPinned')!
    await pin.action(context(first))
    expect(pin.contextLabel?.(context(first))).toBe('解除固定')
    expect(useTabStore.getState().activeTabId).toBe(third)
    await commands.find((item) => item.id === 'workbench.closeOtherTabs')!.action(context(second))
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([first, second])
    await pin.action(context(first))
    expect(pin.contextLabel?.(context(first))).toBe('固定标签')
    await commands.find((item) => item.id === 'workbench.closeOtherTabs')!.action(context(second))
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([second])
  })

  it('skips a pinned tab to the right, including a projection with mixed ordering', async () => {
    const [first, second, third] = openBrowserTabs('一', '二', '三')
    useTabStore.setState({
      tabs: useTabStore.getState().tabs.map((tab) => ({ ...tab, pinned: tab.id === third })),
    })
    await createTabContextCommands()
      .find((item) => item.id === 'workbench.closeTabsToRight')!
      .action({
        source: 'context-menu',
        target: { kind: 'tab', workspaceKey: null, tabId: first, tabType: 'browser' },
      })
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([first, third])
    expect(useTabStore.getState().tabs.some((tab) => tab.id === second)).toBe(false)
  })
})

it('does not offer file opening conversions for an unnamed draft', () => {
  useTabStore.getState().openTab({ type: 'editor', title: '未命名', icon: 'x' })
  const command = createTabContextCommands().find(
    (item) => item.id === 'workbench.openAs.markdown',
  )!
  expect(command.enabled?.({ source: 'palette' })).toBe(false)
})

describe('remote desktop identity actions', () => {
  const command = (id: string) => {
    const found = createTabContextCommands().find((item) => item.id === id)
    if (!found) throw new Error(`missing ${id}`)
    return found
  }

  it('sets a short name, cycles the color and resets to automatic', async () => {
    useTabStore.getState().openTab({
      type: 'remote-desktop',
      title: '家里 Mac',
      icon: '🖥',
      forceNew: true,
    })
    const tab = useTabStore.getState().tabs[0]
    const context = { target: { kind: 'tab', tabId: tab.id } } as never

    await command('workbench.setDesktopShortName').action({
      ...(context as object),
      inputValue: ' 卧室电脑 ',
    } as never)
    expect(useTabStore.getState().tabs[0].desktopIdentity).toEqual({ shortName: '卧室' })

    await command('workbench.cycleDesktopColor').action(context)
    const color = useTabStore.getState().tabs[0].desktopIdentity?.color
    expect(color).toBeDefined()
    await command('workbench.cycleDesktopColor').action(context)
    expect(useTabStore.getState().tabs[0].desktopIdentity?.color).not.toBe(color)

    expect(command('workbench.resetDesktopIdentity').visible?.(context)).toBe(true)
    await command('workbench.resetDesktopIdentity').action(context)
    expect(useTabStore.getState().tabs[0].desktopIdentity).toBeUndefined()
    expect(command('workbench.resetDesktopIdentity').visible?.(context)).toBe(false)
  })

  it('only shows the identity entries on remote desktop tabs', () => {
    useTabStore.getState().openTab({ type: 'browser', title: '浏览器', icon: '🌐', forceNew: true })
    const tab = useTabStore.getState().tabs[0]
    const context = { target: { kind: 'tab', tabId: tab.id } } as never
    expect(command('workbench.setDesktopShortName').visible?.(context)).toBe(false)
    const ids = tabMenuContributions
      .filter((item) => item.when?.(context) ?? true)
      .map((item) => item.id)
    expect(ids).not.toContain('tab.desktop-short-name')
    expect(ids).not.toContain('tab.desktop-color')
  })
})

it.each(['codexhost', 'cclink'] as const)(
  'keeps %s HTML in its own tab while switching from a line hit to preview and back',
  async (transport) => {
    const ref = {
      kind: 'remote',
      transport,
      endpointId: 'host',
      workspaceId: 'w',
      path: '/project',
    } as const
    const path = '/project/index.html'
    const file = { path, serverId: 'host', workspaceId: 'w', workspacePath: '/project' }
    const tab = {
      id: 'remote-html',
      title: 'index.html',
      icon: '🌐',
      type: 'remote-file',
      workspaceRef: ref,
      filePath: path,
      remoteFile: { ...file, line: 7 },
    } as const
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
    for (const mode of ['html', 'source', 'html']) {
      const command = createTabContextCommands().find(
        (item) => item.id === 'workbench.openAs.' + mode,
      )!
      await command.action({
        source: 'toolbar',
        target: {
          kind: 'tab',
          tabId: tab.id,
          tabType: tab.type,
          workspaceKey: transport + '://host/w',
        },
      })
      const tabs = useTabStore.getState().tabs
      expect(tabs).toHaveLength(1)
      expect(tabs[0]).toMatchObject({
        id: tab.id,
        type: tab.type,
        workspaceRef: ref,
        remoteFile: file,
      })
      expect(tabs[0].remoteFile?.line).toBeUndefined()
      expect(tabs[0].editorPresentation).toBe(mode === 'source' ? 'source' : undefined)
    }
  },
)

it('offers graphical preview only for a verified remote text projection and keeps the source in the same tab', async () => {
  const path = '/project/board.kicad_pcb'
  const tab = {
    id: 'remote-board',
    title: 'board.kicad_pcb',
    icon: '',
    type: 'remote-file',
    filePath: path,
    remoteFile: { path, serverId: 'host', workspaceId: 'w', workspacePath: '/project', line: 3 },
  } as const
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  const commands = createTabContextCommands()
  const preview = commands.find((item) => item.id === 'workbench.openAs.preview')!
  const source = commands.find((item) => item.id === 'workbench.openAs.source')!
  const context = {
    source: 'toolbar',
    target: { kind: 'tab', tabId: tab.id, tabType: tab.type, workspaceKey: 'codexhost://host/w' },
  } as const
  expect(preview.enabled?.(context)).toBe(false)
  useTabStore.getState().setRemoteTextPreview(tab.id, true)
  expect(preview.enabled?.(context)).toBe(true)
  await preview.action(context)
  expect(useTabStore.getState().tabs[0].remoteFile?.line).toBeUndefined()
  await source.action(context)
  expect(useTabStore.getState().tabs).toMatchObject([{ id: tab.id, editorPresentation: 'source' }])
  useTabStore.getState().setRemoteTextPreview(tab.id, false)
  expect(preview.enabled?.(context)).toBe(false)
})
