import { useDataSourceStore } from '../../../stores/data-source-store'
import {
  createDataSourceContextCommands,
  dataSourceMenuContributions,
} from './data-source-context-actions'
import { createLocalEntryContextCommands } from './local-entry-context-actions'
import { parseMessageParts } from '@shared/message-parts'
import { agentSendMessageInputSchema } from '@shared/ipc/agent-schema'
import { splitInlineReferences } from '../../agent-conversations/payload'
import { terminalChoiceError } from '../../agent-composer/inline-terminal-grants'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../types'
import { useAgentStore } from '../../../stores/agent-store'
import { useTabStore } from '../../../stores/tab-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import {
  buildActiveContextChips,
  buildResourceCandidates,
  createConversationRuntimeForWorkspace,
} from '../../../features/agent-conversations/view-model'
import { openBrowserTabIds, operatedBrowserResourceId } from '../../agent-conversations/tab-mounts'
import { resolveContextMenu } from '../resolve-context-menu'
import {
  attachLocalFiles,
  createTabConversationCommands,
  tabConversationContributions,
} from './tab-conversation-actions'

const workspace = { kind: 'local' as const, path: '/project' }
const commands = createTabConversationCommands()

function conversation(path = '/project'): string {
  return useAgentStore.getState().createConversation({
    runtime: createConversationRuntimeForWorkspace({ kind: 'local', path }),
  })
}

function openTab(
  type: 'browser' | 'remote-desktop' | 'file-preview' | 'part',
  title: string,
  filePath?: string,
) {
  useTabStore
    .getState()
    .openTab({ type, title, icon: '', filePath, forceNew: true, workspaceRef: workspace })
  return useTabStore.getState().tabs.at(-1)!
}

const context = (tabId: string, inputValue?: string) => ({
  source: 'context-menu' as const,
  target: { kind: 'tab' as const, workspaceKey: '/project', tabId, tabType: 'browser' },
  inputValue,
})
const menu = (tabId: string) =>
  resolveContextMenu({
    contributions: tabConversationContributions,
    commands,
    context: context(tabId),
  }).items
const run = (id: string, tabId: string, value?: string) =>
  commands.find((item) => item.id === id)!.action(context(tabId, value))
const mounted = (id: string) =>
  useAgentStore.getState().conversations[id].mountedResources.map((item) => item.id)

function inline(id: string) {
  const { input } = useAgentStore.getState().conversations[id]
  const payload = splitInlineReferences(input)
  agentSendMessageInputSchema.parse(payload)
  return parseMessageParts(input).refs
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
})

describe('sending a Tab to a conversation', () => {
  it('offers mounting first for a source, but only sends a query as an inline reference', async () => {
    const id = conversation()
    const data = createDataSourceContextCommands()
    useDataSourceStore.setState({
      sources: [
        {
          id: 'db',
          name: 'logs',
          type: 'elasticsearch',
          endpoint: 'private',
          defaultCollection: 'events',
        } as ReturnType<typeof useDataSourceStore.getState>['sources'][number],
      ],
    })
    const ctx = {
      source: 'context-menu' as const,
      target: {
        kind: 'data-source' as const,
        workspaceKey: '/project',
        sourceId: 'db',
        sourceName: 'logs',
      },
    }
    const rows = resolveContextMenu({
      contributions: dataSourceMenuContributions,
      commands: data,
      context: ctx,
    }).items.filter((row) => row.contribution.group === '10-conversation')
    expect(rows.map((row) => row.label)).toEqual(['挂载到会话', '发送到会话', '发送到其他会话…'])
    for (const row of rows.slice(0, 2))
      await data.find((c) => c.id === row.contribution.commandId)!.action(ctx)
    expect(mounted(id)).toEqual(['data-source:db'])
    expect(inline(id)[0].ref.sourceId).toBe('db')
    expect(useAgentStore.getState().conversations[id].input).not.toContain('private')
    useTabStore.getState().openTab({
      type: 'data-source-query',
      title: 'events',
      icon: '',
      workspaceRef: workspace,
      dataSourceQuery: { sourceId: 'db', collection: 'events' },
    })
    const tab = useTabStore.getState().tabs.at(-1)!
    expect(menu(tab.id).map((row) => row.label)).not.toContain('挂载到会话')
    await run('workbench.sendTabToConversation', tab.id)
    expect(inline(id)).toHaveLength(2)
    expect(mounted(id)).toHaveLength(1)
  })

  it('keeps Finder files as cards and revalidates project files in the folder browser', async () => {
    const id = conversation()
    const path = '/project/book.pdf'
    const resolveLocalFile = vi
      .fn()
      .mockResolvedValue({ path, workspacePath: '/project', size: 10 })
    vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile } } })
    try {
      await attachLocalFiles([path], id)
      expect(useAgentStore.getState().conversations[id].mountedResources[0]).toMatchObject({
        messageOnly: true,
        ref: { path },
      })
      expect(useAgentStore.getState().conversations[id].input).toBe('')
      const ctx = {
        source: 'context-menu' as const,
        target: {
          kind: 'local-entry' as const,
          tabId: 'folder',
          workspaceKey: '/project',
          fileType: 'file' as const,
          path,
          name: 'book.pdf',
          inCurrentProject: true,
        },
      }
      const command = createLocalEntryContextCommands().find((c) => c.id === 'localEntry.attach')!
      await command.action(ctx)
      expect(inline(id)[0].ref.path).toBe(path)
      resolveLocalFile.mockResolvedValue({
        path: '/outside.pdf',
        workspacePath: '/project',
        size: 1,
      })
      await expect(command.action(ctx)).rejects.toThrow('当前项目')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('defers the inline terminal grant until send and still revokes a persistent grant', async () => {
    const id = conversation()
    const access = vi.fn().mockResolvedValue('local-grant')
    vi.stubGlobal('window', { cclinkStudio: { terminal: { access } } })
    try {
      const tab = {
        type: 'terminal',
        title: 'build',
        id: 'build',
        terminal: { sessionId: 'pty', runtime: { workspaceRef: workspace } },
      } as unknown as Tab
      useTabStore.setState({ tabs: [tab] })
      await run('workbench.sendTabToConversation', tab.id)
      expect(access).not.toHaveBeenCalled()
      expect(mounted(id)).toEqual([])
      const terminal = inline(id)[0]
      expect(terminal.ref.tabId).toBe(tab.id)
      expect(terminalChoiceError(terminal, id)).toBeUndefined()
      expect(terminalChoiceError(terminal, 'foreign')).toBeTruthy()
      const other = conversation()
      await run('workbench.sendTabToOtherConversation', tab.id, id)
      expect(mounted(other)).toEqual([])
      expect(access).not.toHaveBeenCalled()
      expect(inline(id)).toHaveLength(1)
      await run('workbench.mountTabToConversation', tab.id)
      expect(access).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'mount', conversationId: id, sessionId: 'pty' }),
      )
      expect(useAgentStore.getState().conversations[id].mountedResources[0].ref.terminalMount).toBe(
        'local-grant',
      )
      await run('workbench.removeTabFromConversation', tab.id)
      expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'local-grant' })
      access.mockImplementationOnce(async () => {
        useAgentStore.getState().switchConversation(other)
        return 'stale-grant'
      })
      await expect(run('workbench.mountTabToConversation', tab.id)).rejects.toThrow('切换')
      expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'stale-grant' })
      expect(mounted(id)).toEqual([])
      expect(mounted(other)).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('excludes local external documents, HTML and folders from Agent menus, targets and drafts', async () => {
    const id = conversation()
    const store = useTabStore.getState()
    const path = '/private/outside.md'
    store.openTab({
      type: 'editor',
      filePath: path,
      title: 'outside',
      icon: '',
      localExternal: true,
    })
    store.openTab({
      type: 'browser',
      filePath: '/private/page.html',
      title: 'page',
      icon: '',
      localExternal: true,
    })
    store.openTab({
      type: 'folder-browser',
      folderBrowser: { path: '/private' },
      title: 'private',
      icon: '',
    })
    const { tabs } = useTabStore.getState()
    expect(tabs).toHaveLength(3)
    for (const tab of tabs) {
      expect(menu(tab.id)).toEqual([])
      await expect(run('workbench.sendTabToConversation', tab.id)).rejects.toThrow()
    }
    expect(mounted(id)).toEqual([])
    const editorFiles = { [path]: { dirty: true } }
    expect(buildResourceCandidates({ tabs, selectedPath: path, editorFiles })).toEqual([])
    expect(openBrowserTabIds(tabs, workspace.path).size).toBe(0)
    const chips = buildActiveContextChips({
      activeWorkspaceRef: workspace,
      tabs,
      editorFiles,
      activeTab: tabs[0],
      scope: { kind: 'browser', instanceId: tabs[1]!.id },
    })
    expect(chips.map((chip) => chip.kind)).toEqual(['workspace', 'scope'])
  })

  it('only offers browser resources in their own view', async () => {
    const id = conversation()
    const store = useTabStore.getState()
    const regular = openTab('browser', '项目')
    store.selectScope('hub:one')
    openTab('browser', '资料')
    const research = useTabStore.getState().getActiveTab()!
    await run('workbench.sendTabToConversation', research.id)
    await expect(run('workbench.sendTabToConversation', regular.id)).rejects.toThrow()
    expect(inline(id)[0].ref.tabId).toBe(research.id)
    expect(mounted(id)).toEqual([])
    store.selectScope()
    await expect(run('workbench.sendTabToConversation', research.id)).rejects.toThrow()
    const { tabs } = useTabStore.getState()
    expect(openBrowserTabIds(tabs, workspace.path)).toEqual(new Set([regular.id]))
    expect(buildResourceCandidates({ tabs }).map((item) => item.id)).toEqual([
      `browser:${regular.id}`,
    ])
  })

  it('inserts into the current conversation, keeping persistent removal separate', async () => {
    const id = conversation()
    const tab = openTab('browser', '知乎')
    expect(menu(tab.id).map((item) => item.label)).toEqual([
      '发送到会话',
      '挂载到会话',
      '发送到其他会话…',
    ])

    await run('workbench.sendTabToConversation', tab.id)
    expect(inline(id)[0].ref.tabId).toBe(tab.id)
    expect(mounted(id)).toEqual([])
    conversation()
    await run('workbench.sendTabToOtherConversation', tab.id, id)
    expect(inline(id)).toHaveLength(1)
    await run('workbench.mountTabToConversation', tab.id)
    expect(mounted(id)).toEqual([`browser:${tab.id}`])
    expect(menu(tab.id).at(-1)!.label).toBe('从会话「新会话」移除')

    await run('workbench.removeTabFromConversation', tab.id)
    expect(mounted(id)).toEqual([])
  })

  it('sends to another conversation of this project only, and switches to it', async () => {
    const foreign = conversation('/other')
    const other = conversation()
    const current = conversation()
    const tab = openTab('file-preview', 'a.png', '/project/a.png')
    const choices = tabConversationContributions.find(
      (c) => c.id === 'tab.send-to-other-conversation',
    )!.choices!(context(tab.id))!
    expect(choices.map((item) => item.value)).toEqual(['new', other])

    await run('workbench.sendTabToOtherConversation', tab.id, other)
    expect(mounted(other)).toEqual([])
    expect(inline(other)[0].ref.path).toBe('/project/a.png')
    expect(mounted(current)).toEqual([])
    expect(useAgentStore.getState().activeConversationId).toBe(other)
    await expect(run('workbench.sendTabToOtherConversation', tab.id, foreign)).rejects.toThrow(
      '会话已不存在',
    )
  })

  it('hides the entries for Tabs with nothing to mount and explains remote projects', () => {
    conversation()
    expect(menu(openTab('remote-desktop', '桌面').id)).toEqual([])
    const tab = openTab('browser', '网页')
    useWorkspaceStore.setState({
      activeWorkspaceRef: {
        kind: 'remote',
        transport: 'cclink',
        endpointId: 'e',
        workspaceId: 'w',
        path: '/r',
      },
    })
    expect(menu(tab.id).map((item) => item.enabled)).toEqual([false, false, false])
    expect(menu(tab.id)[0].disabledReason).toContain('远程会话')
  })

  it('makes the page sent last the operated one, also when it is sent again', async () => {
    const id = conversation()
    const first = openTab('browser', '一')
    const second = openTab('browser', '二')
    for (const tab of [first, second, first]) {
      await run('workbench.mountTabToConversation', tab.id)
    }
    const resources = useAgentStore.getState().conversations[id].mountedResources
    expect(mounted(id)).toEqual([`browser:${second.id}`, `browser:${first.id}`])
    expect(operatedBrowserResourceId(resources, new Set([first.id, second.id]))).toBe(
      `browser:${first.id}`,
    )
    // The last page was closed: the page marked in the composer is also the one sent last to main.
    expect(operatedBrowserResourceId(resources, new Set([second.id]))).toBe(`browser:${second.id}`)
    expect(operatedBrowserResourceId(resources, new Set())).toBeNull()
    useTabStore.getState().closeTab(first.id)
    expect(mounted(id)).toEqual([`browser:${second.id}`])
    useTabStore.getState().closeTab(second.id)
    expect(mounted(id)).toEqual([])
  })

  it('cleans page and context-menu mounts across local drafts and queues only', async () => {
    const foreign = conversation('/other')
    const other = conversation()
    const id = conversation()
    const tab = openTab('browser', '腾讯云')
    await run('workbench.sendTabToConversation', tab.id)
    const agent = useAgentStore.getState()
    for (const target of [foreign, other, id]) {
      agent.addMountedResource(
        {
          id: 'selection',
          kind: 'browser',
          label: '网页选区',
          ref: {
            type: 'browser',
            tabId: tab.id,
            workspaceKey: target === foreign ? '/other' : '/project',
            selectedText: '文字',
          },
        },
        target,
      )
      agent.addMountedResource(
        {
          id: 'file',
          kind: 'file',
          label: '文件',
          ref: { type: 'file', path: '/project/notes.md' },
        },
        target,
      )
    }
    agent.addMountedResource(
      {
        id: 'cross',
        kind: 'browser',
        label: 'A',
        ref: { type: 'browser', tabId: tab.id, workspaceKey: '/project' },
      },
      foreign,
    )
    expect(mounted(foreign)).toEqual(['selection', 'file'])
    expect(mounted(other)).toContain('selection')
    agent.enqueueMessage('打开新网页', other)
    useTabStore.getState().closeTab(tab.id)
    expect(mounted(id)).toEqual(['file'])
    expect(mounted(other)).toEqual(['file'])
    expect(mounted(foreign)).toEqual(['selection', 'file'])
    const queued = useAgentStore.getState().conversations[other].queuedMessages![0]
    expect(queued.mountedResources.map((item) => item.id)).toEqual(['file'])
  })

  it('sends a part as a folder', async () => {
    const id = conversation()
    const tab = openTab('part', '支架', '/project/parts/支架')
    await run('workbench.sendTabToConversation', tab.id)
    expect(mounted(id)).toEqual([])
    expect(inline(id)[0].ref).toMatchObject({
      type: 'folder',
      path: '/project/parts/支架',
    })
  })
})

it('keeps the captured product node inline after selection changes', async () => {
  const id = conversation()
  const productSelection = JSON.stringify(['p', 'screen', 'f', 'drawer'])
  const tab = {
    id: 'dev',
    type: 'app-development',
    title: 'App 开发 · 抽屉',
    icon: '',
    workspaceRef: workspace,
    productSelection,
  } as Tab
  useTabStore.setState({ tabs: [tab] })
  expect(menu(tab.id)).toHaveLength(2)
  await run('workbench.sendTabToConversation', tab.id)
  expect(inline(id)).toMatchObject([
    {
      ref: { type: 'product-node', productNode: { nodeId: 'drawer', productId: 'p' } },
    },
  ])
  useTabStore.setState({ tabs: [{ ...tab, productSelection: undefined }] })
  expect(inline(id)[0].ref.productNode?.nodeId).toBe('drawer')
  expect(mounted(id)).toEqual([])
})

it('rejects a stale App development tab before switching local conversations', async () => {
  const other = conversation()
  const active = conversation()
  const tab = {
    id: 'stale-dev',
    type: 'app-development',
    title: 'App 开发',
    icon: '',
    workspaceRef: { kind: 'local', path: '/other' },
    productSelection: JSON.stringify(['p', 'feature', 'f', 'f']),
  } as Tab
  useTabStore.setState({ tabs: [tab] })
  expect(menu(tab.id).map((i) => i.disabledReason)).toEqual([
    '这个标签属于其他项目',
    '这个标签属于其他项目',
  ])
  await expect(run('workbench.sendTabToOtherConversation', tab.id, other)).rejects.toThrow(
    '其他项目',
  )
  expect(useAgentStore.getState().activeConversationId).toBe(active)
  expect(mounted(other)).toEqual([])
})

it.each([['app-development', 'tab']] as const)(
  'sends the %s Tab only in this message with a strict resource ref',
  async (type, kind) => {
    const id = conversation()
    const tab = { id: 'device-or-app', type, title: type, icon: '', workspaceRef: workspace }
    useTabStore.setState({ tabs: [tab] })
    expect(
      menu(tab.id).some((i) => i.commandId === 'workbench.sendTabToConversation' && i.enabled),
    ).toBe(true)
    await run('workbench.sendTabToConversation', tab.id)
    expect(mounted(id)).toEqual([])
    const refs = inline(id)
    expect(refs).toHaveLength(1)
    expect(refs[0].kind).toBe(kind)
    expect(refs[0].ref).toEqual({ type: kind, workspaceKey: '/project', tabId: tab.id })
    const { input } = useAgentStore.getState().conversations[id]
    expect(agentSendMessageInputSchema.parse(splitInlineReferences(input))).toMatchObject({
      resources: [{ kind, ref: refs[0].ref }],
    })
  },
)
