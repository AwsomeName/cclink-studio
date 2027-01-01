import { showAffairDiscussion } from '../task-tabs/task-actions'
import { askAi } from './diary-ai'
import { closeProjectView } from './close-project'
import { openReminderWorkspace } from '../reminders/reminder-navigation'
import { visitConversation } from '../agent-conversations/visit-conversation'
import {
  createProjectConversation,
  startProjectConversation,
} from '../agent-conversations/project-conversations'
import { createShellContextCommands } from '../context-actions/domains/shell-context-actions'
import { workspaceRefKey } from '@shared/workspace-ref'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { projectStripEntries, useOpenProjectsStore } from '../../stores/open-projects-store'
import { useTabStore } from '../../stores/tab-store'
import { normalizeWorkspaceLayout, useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  flushPendingWorkspaceStateWrites,
  setWorkspaceStateOwnerKey,
  setWorkspaceStatePath,
} from '../../utils/workspace-state'
import { beginWorkspaceRuntimeTransition } from '../../utils/workspace-transition'
import {
  reconcileFixedWorkspacePage,
  waitForSettingsNavigationIdle,
  useAppPageStore,
} from '../../stores/app-page-store'
import {
  installSettingsWorkspaceNavigation,
  openMemoryWorkbench,
  openSettingsWorkbench,
  returnFromSettings,
} from '../../components/settings/settings-workspace-navigation'
import {
  clearDiaryRepositoryDraft,
  getDiaryRepositoryDraft,
  patchDiaryRepositoryDraft,
  resetDiaryRepositoryDraftsForTests,
} from './diary-repository-draft-store'
import { openResearchBoard, returnFromResearchBoard } from '../project-hub/navigation'
import { ensureHubConversation } from '../project-hub/HubAgent'
import { openPersonalSpace, useFixedSpacesStore } from './fixed-spaces-store'
import { beginLocalWorkspaceOpen, cloneAndOpenWorkspace } from './local-workspace-open'
import { useWorkspaceOpenStore } from './workspace-open-store'
import { openWorkspaceRef, pickLocalWorkspace } from './workspace-open-controller'

function snapshot(
  workspaceKey: string,
  sections: Record<string, unknown> = {},
): WorkspaceStateSnapshot {
  return {
    version: 1,
    workspaceId: workspaceKey,
    ownerKey: 'local:owner',
    workspaceKey,
    workspacePath: null,
    sections,
    updatedAt: Date.now(),
  }
}

const localRef = localWorkspaceRef('/workspace/local')
const remoteA = remoteWorkspaceRef({
  endpointId: 'agent-1',
  workspaceId: 'workspace-a',
  path: '/srv/a',
  label: 'A',
})
const remoteB = remoteWorkspaceRef({
  endpointId: 'agent-1',
  workspaceId: 'workspace-b',
  path: '/srv/b',
  label: 'B',
})

beforeEach(() => {
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        ensurePersonalSpace: vi.fn(async () => ({
          version: 1,
          personal: { workspacePath: '/workspace/default', projectId: 'personal-id' },
          company: null,
          legacyDefaultPath: '',
        })),
        ensureDefaultWorkspace: vi.fn(async () => ({
          success: true,
          workspacePath: '/workspace/default',
        })),
        get: vi.fn(async (workspaceKey: string) =>
          snapshot(workspaceKey, {
            tabs: { tabs: [], activeTabId: null },
            browserTabs: { tabs: {} },
            editorDrafts: { files: {} },
          }),
        ),
        setActiveLocalWorkspace: vi.fn(async (workspacePath: string | null) => ({
          success: true,
          activeWorkspace: { workspacePath, generation: 2 },
        })),
        setSection: vi.fn(async () => ({ success: true })),
        resolveLocalWorkspace: vi.fn(async (path: string) => ({
          valid: true,
          workspacePath: path,
        })),
      },
      fs: { readDir: vi.fn(async () => []), watchDir: vi.fn(async () => vi.fn()) },
      settings: { set: vi.fn(async () => ({ success: true })) },
      dialog: {
        showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/workspace/picked'] })),
      },
      browser: { reconcileViews: vi.fn(async () => undefined) },
      terminal: { listSessions: vi.fn(async () => []) },
      cclink: {
        openWorkspace: vi.fn(),
        listServers: vi.fn(),
      },
    },
  })
  vi.stubGlobal('localStorage', {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
  })
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useBrowserTaskStore.setState(useBrowserTaskStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useFsStore.setState(useFsStore.getInitialState(), true)
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  useFixedSpacesStore.setState({ spaces: null, setup: null, firstUse: false })
  useWorkspaceStore.getState().commitActiveWorkspace(localRef)
  setWorkspaceStateOwnerKey('local:owner')
})

afterEach(() => {
  vi.unstubAllGlobals()
  setWorkspaceStatePath(null)
  setWorkspaceStateOwnerKey(null)
})

describe('workspace-open-controller', () => {
  it.each(['codexhost', 'cclink'] as const)(
    'opens the same fixed Hub from %s and from personal space',
    async (transport) => {
      const remote = { ...remoteA, transport }
      const api = window.cclinkStudio.workspaceState
      const path = '/workspace/hub'
      api.resolveFixedSpace = vi.fn(async () => ({ success: true, workspacePath: path }))
      api.getFixedSpaces = vi.fn(async () => ({
        ...(await api.ensurePersonalSpace()),
        hub: { workspacePath: path, projectId: 'hub-id' },
      }))
      const data = { directory: '/read-only/source' } as Parameters<typeof ensureHubConversation>[0]
      useOpenProjectsStore.getState().addRemoteProject(remote)
      useWorkspaceStore.getState().commitActiveWorkspace(remote)
      expect(ensureHubConversation(data)).toBeNull()
      expect(await openResearchBoard()).toBe(true)
      expect(api.resolveFixedSpace).toHaveBeenCalledWith('hub')
      expect(api.setActiveLocalWorkspace).toHaveBeenCalledWith(
        path,
        'selection',
        expect.objectContaining({ expected: expect.objectContaining({ ref: remote }) }),
      )
      expect(useAppPageStore.getState().page).toBe('project-hub')
      const id = ensureHubConversation(data)!
      const conversation = useAgentStore.getState().conversations[id]
      expect(conversation.runtime.workspaceRef).toEqual(localWorkspaceRef(path))
      expect(conversation.hubSource).toBe(data.directory)
      expect(window.cclinkStudio.cclink.openWorkspace).not.toHaveBeenCalled()
      if (transport === 'codexhost') {
        await returnFromResearchBoard()
        expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remote)
      }
      await openPersonalSpace()
      expect(ensureHubConversation(data)).toBeNull()
      expect(await openResearchBoard()).toBe(true)
      expect(ensureHubConversation(data)).toBe(id)
    },
  )

  it.each(['codexhost', 'cclink'] as const)(
    'keeps the local draft when a personal reminder is opened from %s',
    async (transport) => {
      await openWorkspaceRef(localRef)
      const store = useAgentStore.getState()
      store.setInput('unsent')
      await openWorkspaceRef({ ...remoteA, transport }, { confirmedRemote: true })
      const target = await openReminderWorkspace(null)
      window.setTimeout = vi.fn() as unknown as typeof window.setTimeout
      askAi('reminder', target)
      expect(useWorkspaceStore.getState().activeWorkspaceRef.kind).toBe('global')
      expect(useAgentStore.getState().input).toBe('reminder')
      await openWorkspaceRef(localRef)
      expect(useAgentStore.getState().conversations[store.activeConversationId].input).toBe(
        'unsent',
      )
      expect(() => askAi('stale request', target)).toThrow(/工作区已切换/)
      askAi('second request')
      expect(useAgentStore.getState().conversations[store.activeConversationId].input).toBe(
        'unsent',
      )
      expect(useAgentStore.getState().input).toBe('second request')
    },
  )

  it('keeps image-only drafts separate from prefilled requests', async () => {
    await openWorkspaceRef(localRef)
    window.setTimeout = vi.fn() as unknown as typeof window.setTimeout
    const store = useAgentStore.getState()
    const id = store.activeConversationId
    const image = {
      id: 'img',
      name: 'draft.png',
      mediaType: 'image/png' as const,
      data: 'AA==',
      size: 1,
    }
    store.addPendingImages([image], id)
    askAi('reminder')
    const after = useAgentStore.getState()
    expect(after.activeConversationId).not.toBe(id)
    expect(after.conversations[id].pendingImages).toEqual([image])
    expect(after.conversations[id].input).toBe('')
    expect(after.input).toBe('reminder')
  })

  it.each([localRef, { ...remoteA, transport: 'codexhost' as const }])(
    'closes the last $kind view without a personal workspace',
    async (ref) => {
      vi.mocked(window.cclinkStudio.workspaceState.ensurePersonalSpace).mockResolvedValue({
        version: 1,
        personal: null,
        company: null,
        legacyDefaultPath: '',
      })
      await openWorkspaceRef(ref)
      await closeProjectView(ref)
      expect(useWorkspaceStore.getState().activeWorkspaceRef.kind).toBe('global')
      expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([])
      expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([])
    },
  )

  it('uses the neighboring remote view when the last local view closes', async () => {
    const remote = { ...remoteA, transport: 'codexhost' as const }
    await openWorkspaceRef(remote)
    await openWorkspaceRef(localRef)
    await closeProjectView(localRef)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remote)
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([])
  })

  it('does not mark a terminal created after switching during a remote capability check', async () => {
    const remote = { ...remoteA, transport: 'cclink' as const }
    await openWorkspaceRef(remote, { confirmedRemote: true })
    let resume!: () => void
    const online = new Promise<void>((resolve) => {
      resume = resolve
    })
    Object.assign(window.cclinkStudio, {
      remote: {
        getStatus: async () => {
          await online
          return { state: 'online', capabilities: { shell: { pty: true } } }
        },
      },
    })
    window.cclinkStudio.terminal.recordLifecycleEvent = vi.fn()
    const create = createShellContextCommands().find((c) => c.id === 'sidebar.createCurrent')!
    const pending = create.action({
      source: 'context-menu',
      target: { kind: 'sidebar', panelId: 'terminal', workspaceKey: workspaceRefKey(remote) },
    })
    await openWorkspaceRef(localRef)
    resume()
    await expect(pending).rejects.toThrow(/切换/)
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).not.toHaveBeenCalled()
    expect(useTabStore.getState().tabs.some((t) => t.type === 'terminal')).toBe(false)
  })

  it('checks the conversation again after awaiting a source lookup', async () => {
    const api = window.cclinkStudio.workspaceState
    const path = '/workspace/hub'
    api.resolveFixedSpace = vi.fn(async () => ({ success: true, workspacePath: path }))
    const fixed = {
      ...(await api.ensurePersonalSpace()),
      hub: { workspacePath: path, projectId: 'hub-id' },
      hubDirectory: '/source',
    }
    api.getFixedSpaces = vi.fn(async () => fixed)
    await openResearchBoard()
    useAppPageStore.setState({ hubSource: '/source' })
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    const first = startProjectConversation(ref, undefined, 'first')
    const second = startProjectConversation(ref, undefined, 'second')
    const visiting = visitConversation(first, { workspaceKey: path })
    useAgentStore.setState(({ conversations }) => ({
      conversations: {
        ...conversations,
        [first]: { ...conversations[first], createdAt: conversations[first].createdAt + 1 },
      },
    }))
    await expect(visiting).rejects.toThrow(/来源会话/)
    expect(useAgentStore.getState().activeConversationId).toBe(second)
  })

  it('returns to the original project only for a matching, live notification', async () => {
    await openWorkspaceRef(localRef)
    const id = createProjectConversation(localRef, undefined, undefined, 'draft A')
    const run = {
      conversationId: id,
      runId: 'notice-run',
      workspaceKey: workspaceRefKey(localRef),
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    const store = useAgentStore.getState()
    store.applyRuntimeRunStatus({ ...run, status: 'running', completedAt: null })
    store.applyRuntimeRunStatus({ ...run, status: 'succeeded', completedAt: Date.now() })
    const other = localWorkspaceRef('/workspace/other')
    await openWorkspaceRef(other)
    await expect(visitConversation(id, { ...run, runId: 'old' })).rejects.toThrow(/来源会话/)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(other)
    await visitConversation(id, run)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(useTabStore.getState().getActiveTab()?.conversation?.sessionId).toBe(id)
  })

  it('keeps an affair discussion in its source when creating and revisiting it', async () => {
    const api = window.cclinkStudio.workspaceState
    const root = '/workspace/hub'
    api.resolveFixedSpace = vi.fn(async () => ({ success: true, workspacePath: root }))
    api.getFixedSpaces = vi.fn(async () => ({
      ...(await api.ensurePersonalSpace()),
      hub: { workspacePath: root, projectId: 'hub-id' },
    }))
    await openResearchBoard()
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    useAppPageStore.setState({ hubSource: '/source-a' })
    let bound: string | null = null
    Object.assign(window.cclinkStudio, {
      projectAffair: {
        getSession: async () => ({ success: true, data: bound }),
        bindSession: async ({ conversationId }: { conversationId: string }) => {
          bound = conversationId
          return { success: true, data: null }
        },
      },
    })
    const open = () => showAffairDiscussion(root + '/交办/demo/事务.md', 'demo', { create: true })
    const id = await open()
    expect(id).toBeTruthy()
    expect(useAgentStore.getState().conversations[id!].hubSource).toBe('/source-a')
    expect(await open()).toBe(id)
    useAppPageStore.setState({ hubSource: '/source-b' })
    const other = startProjectConversation(ref)
    await expect(open()).rejects.toThrow(/来源/)
    expect(useAgentStore.getState().activeConversationId).toBe(other)
  })

  it('rejects a notification for a different source without changing the selected Hub thread', async () => {
    const api = window.cclinkStudio.workspaceState
    const path = '/workspace/hub'
    api.resolveFixedSpace = vi.fn(async () => ({ success: true, workspacePath: path }))
    const fixed = {
      ...(await api.ensurePersonalSpace()),
      hub: { workspacePath: path, projectId: 'hub-id' },
      hubDirectory: '/source-a',
    }
    api.getFixedSpaces = vi.fn(async () => fixed)
    await openResearchBoard()
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    const offline = startProjectConversation(ref, undefined, 'offline')
    expect(useAgentStore.getState().activeConversationId).toBe(offline)
    useAppPageStore.setState({ hubSource: '/source-a' })
    const a = startProjectConversation(ref, undefined, 'draft A')
    fixed.hubDirectory = '/source-b'
    useAppPageStore.setState({ hubSource: '/source-b' })
    const b = startProjectConversation(ref, undefined, 'draft B')
    await expect(visitConversation(a)).rejects.toThrow(/来源/)
    expect(useAgentStore.getState().activeConversationId).toBe(b)
    expect(useAgentStore.getState().conversations[b].input).toBe('draft B')
    await visitConversation(b)
    expect(useAgentStore.getState().activeConversationId).toBe(b)
  })

  it('keeps the previous workspace when the Hub cannot be resolved or navigation is superseded', async () => {
    const api = window.cclinkStudio.workspaceState
    api.resolveFixedSpace = vi.fn(async () => ({
      success: false,
      workspacePath: null,
      error: '原目录不可用',
    }))
    await expect(openResearchBoard()).rejects.toThrow('原目录不可用')
    api.resolveFixedSpace = vi.fn(async () => {
      beginWorkspaceRuntimeTransition()
      return { success: true, workspacePath: '/workspace/hub' }
    })
    expect(await openResearchBoard()).toBe(false)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(api.setActiveLocalWorkspace).not.toHaveBeenCalled()
  })

  it('returns the activated default identity for commands that continue after the transition', async () => {
    const ref = await openPersonalSpace()
    expect(ref).toEqual(localWorkspaceRef('/workspace/default'))
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(ref)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({ type: 'workspace-home' })
  })

  it('opens the personal landing page after restoring a centered Agent, preserving existing documents', async () => {
    const ref = localWorkspaceRef('/workspace/default')
    const note = {
      id: 'personal-note',
      type: 'editor',
      title: '原笔记.md',
      icon: '📄',
      filePath: ref.path + '/原笔记.md',
      workspaceRef: ref,
    }
    vi.mocked(window.cclinkStudio.workspaceState.get).mockResolvedValue(
      snapshot(ref.path, {
        layout: { agentPanelMode: 'center', agentPanelModeSource: 'user', activePanel: 'files' },
        tabs: { tabs: [note], activeTabId: note.id },
      }),
    )
    await openPersonalSpace()
    expect(useUIStore.getState()).toMatchObject({
      activePanel: 'workspace-home',
      agentPanelMode: 'right',
    })
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      type: 'workspace-home',
      workspaceRef: ref,
    })
    expect(useTabStore.getState().tabs).toContainEqual(expect.objectContaining({ id: note.id }))
    useTabStore.getState().activateTab(note.id)
    await openPersonalSpace()
    expect(useTabStore.getState().getActiveTab()?.type).toBe('workspace-home')
    expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'workspace-home')).toHaveLength(
      1,
    )
    expect(useTabStore.getState().tabs).toContainEqual(expect.objectContaining({ id: note.id }))
  })

  it('does not open a personal landing page when a later navigation cancels initialization', async () => {
    const previousPanel = useUIStore.getState().activePanel
    vi.mocked(window.cclinkStudio.workspaceState.ensurePersonalSpace).mockImplementation(
      async () => {
        beginWorkspaceRuntimeTransition()
        return {
          version: 1,
          personal: { workspacePath: '/workspace/default', projectId: 'personal-id' },
          company: null,
          legacyDefaultPath: '',
        }
      },
    )
    await openPersonalSpace()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(useUIStore.getState().activePanel).toBe(previousPanel)
    expect(useTabStore.getState().tabs).toHaveLength(0)
  })

  it('returns no target when a later workspace transition cancels default initialization', async () => {
    vi.mocked(window.cclinkStudio.workspaceState.ensurePersonalSpace).mockImplementation(
      async () => {
        beginWorkspaceRuntimeTransition()
        return { version: 1, personal: null, company: null, legacyDefaultPath: '' }
      },
    )
    await expect(openPersonalSpace()).resolves.toBeNull()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
  })

  it('keeps the latest width when the picker reopens the current workspace during a pending layout write', async () => {
    await flushPendingWorkspaceStateWrites()
    let savedLayout = normalizeWorkspaceLayout({ sidebarWidth: 200, agentPanelModeSource: 'user' })
    beginWorkspaceStateRestore()
    useUIStore.getState().hydrateFromWorkspaceState(savedLayout)
    endWorkspaceStateRestore()
    useFsStore.setState({ workspacePath: localRef.path })
    vi.mocked(window.cclinkStudio.dialog.showOpenDialog).mockResolvedValueOnce({
      canceled: false,
      filePaths: [localRef.path],
    })
    vi.mocked(window.cclinkStudio.workspaceState.get).mockImplementation(async () =>
      snapshot(localRef.path, { layout: structuredClone(savedLayout) }),
    )
    let releaseWrite: (() => void) | undefined
    let firstLayoutWrite = true
    vi.mocked(window.cclinkStudio.workspaceState.setSection).mockImplementation(
      async (_key, section, value) => {
        if (section === 'layout') {
          if (firstLayoutWrite) {
            firstLayoutWrite = false
            await new Promise<void>((resolve) => {
              releaseWrite = resolve
            })
          }
          savedLayout = normalizeWorkspaceLayout(value)
        }
        return { success: true }
      },
    )
    useUIStore.getState().setSidebarWidth(300)
    await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'))
    try {
      await expect(pickLocalWorkspace()).resolves.toBe(true)
      // 磁盘仍是 200；打开完成后释放 300 写入，再执行一次会保存整个布局的真实 UI 操作。
      expect(savedLayout.sidebarWidth).toBe(200)
      releaseWrite!()
      await flushPendingWorkspaceStateWrites()
      expect(savedLayout.sidebarWidth).toBe(300)
      useUIStore.getState().hideSidebar()
      await flushPendingWorkspaceStateWrites()
      expect(useUIStore.getState()).toMatchObject({ sidebarWidth: 300, sidebarVisible: false })
      expect(savedLayout).toMatchObject({ sidebarWidth: 300, sidebarVisible: false })
      expect(useFsStore.getState()).toMatchObject({
        workspacePath: localRef.path,
        picking: false,
        loading: false,
        switchingPath: null,
      })
    } finally {
      releaseWrite!()
      await flushPendingWorkspaceStateWrites()
    }
  })

  it('preserves the restored layout after the complete local picker flow and persistence drain', async () => {
    const layout = {
      activePanel: 'browser',
      sidebarVisible: false,
      sidebarWidth: 420,
      leftSessionsExpanded: true,
      delegatedTasksCollapsed: false,
      leftSessionsHeight: 275,
      independentSessions: { '["/workspace/picked",null,"task"]': 123 },
      sessionPins: { '["/workspace/picked",null,"example"]': 100 },
      shortcutHeight: 128,
      agentPanelWidth: 600,
      agentPanelMode: 'hidden',
      agentPanelVisible: false,
      agentPanelLastVisibleMode: 'right',
      agentPanelModeSource: 'user',
    }
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getSnapshot.mockResolvedValueOnce(
      snapshot('/workspace/picked', {
        layout: { ...layout, openPagesExpanded: false, pinnedTools: ['browser'] },
      }),
    )
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    await expect(pickLocalWorkspace()).resolves.toBe(true)
    await flushPendingWorkspaceStateWrites()
    expect(useFsStore.getState()).toMatchObject({
      workspacePath: '/workspace/picked',
      picking: false,
      loading: false,
      switchingPath: null,
    })
    expect(useUIStore.getState()).toMatchObject(layout)
    expect(
      setSection.mock.calls.filter(
        ([key, section]) => key === '/workspace/picked' && section === 'layout',
      ),
    ).toEqual([])
    // 完整流程之后的真实用户修改才产生目标 layout 写入。
    useUIStore.getState().setAgentPanelWidth(620)
    await flushPendingWorkspaceStateWrites()
    expect(setSection).toHaveBeenCalledWith(
      '/workspace/picked',
      'layout',
      {
        ...layout,
        agentPanelWidth: 620,
        agentContentMode: 'chat',
        agentListWidth: 200,
        capabilities: { legacy: false, order: [], hidden: [], visible: [] },
        hiddenWorkModes: [],
      },
      'local:owner',
    )
  })

  it('commits a confirmed remote ref without changing the restored tab or current layout', async () => {
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getSnapshot.mockResolvedValueOnce(
      snapshot('cclink://agent-1/workspace-a', {
        layout: {
          activePanel: 'browser',
          sidebarVisible: false,
          sidebarWidth: 312,
          agentPanelMode: 'hidden',
          agentPanelVisible: false,
          agentPanelModeSource: 'user',
        },
        tabs: {
          tabs: [
            {
              id: 'tab-first',
              type: 'editor',
              title: 'First',
              icon: 'file',
              workspaceRef: remoteA,
            },
            {
              id: 'tab-restored',
              type: 'editor',
              title: 'Restored',
              icon: 'file',
              workspaceRef: remoteA,
            },
          ],
          activeTabId: 'tab-restored',
        },
        browserTabs: { tabs: {} },
        editorDrafts: { files: {} },
      }),
    )
    useUIStore.setState({
      activePanel: 'browser',
      sidebarVisible: false,
      sidebarWidth: 312,
      agentPanelMode: 'hidden',
      agentPanelVisible: false,
      agentPanelModeSource: 'user',
    })

    await expect(openWorkspaceRef(remoteA, { confirmedRemote: true })).resolves.toEqual(remoteA)

    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remoteA)
    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([remoteA])
    expect(useTabStore.getState().activeTabId).toBe('tab-restored')
    expect(useUIStore.getState()).toMatchObject({
      activePanel: 'browser',
      sidebarVisible: false,
      sidebarWidth: 312,
      agentPanelMode: 'hidden',
      agentPanelVisible: false,
      agentPanelModeSource: 'user',
    })
  })

  it.each([false, true])(
    'late clone cannot replace the subsequent remote selection (sync=%s)',
    async (projectSync) => {
      let finish!: () => void
      const transfer = vi.fn(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ success: true, snapshot: { workspacePath: '/clone' } })
          }),
      )
      Object.assign(window.cclinkStudio, { git: { transfer } })
      const pending = cloneAndOpenWorkspace({ action: 'clone', projectSync })
      await openWorkspaceRef(remoteB, { confirmedRemote: true })
      finish()
      await expect(pending).rejects.toThrow('打开请求已失效')
      expect(window.cclinkStudio.workspaceState.resolveLocalWorkspace).not.toHaveBeenCalled()
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remoteB)
      expect(useFsStore.getState().workspacePath).toBeNull()
    },
  )

  it('shares a single generation across resolution, activation and delayed home settings', async () => {
    let finish!: () => void
    const api = window.cclinkStudio.workspaceState
    const response = new Promise((resolve) => {
      finish = () => resolve({ workspacePath: '/created' })
    })
    const settings = vi.fn(() => response)
    Object.assign(api, { getSettings: settings })
    const request = beginLocalWorkspaceOpen()
    const pending = request.open('/created', true)
    await vi.waitFor(() => expect(settings).toHaveBeenCalled())
    await openWorkspaceRef(remoteA, { confirmedRemote: true })
    finish()
    await expect(pending).rejects.toThrow()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remoteA)
    expect(useWorkspaceStore.getState().settingsSnapshot).toBeNull()
  })

  it('invalidates pending local selection on dialog reopen, owner round trip and reselect', async () => {
    const ui = useWorkspaceOpenStore.getState()
    ui.show('create')
    try {
      const create = beginLocalWorkspaceOpen()
      ui.close()
      ui.show('create')
      await expect(create.open('/created')).rejects.toThrow('打开请求已失效')
      const generation = beginWorkspaceRuntimeTransition()
      setWorkspaceStateOwnerKey('local:other')
      setWorkspaceStateOwnerKey('local:owner')
      await expect(openWorkspaceRef(localRef, { generation })).rejects.toThrow('工作空间已发生变化')
      const stale = beginWorkspaceRuntimeTransition()
      useFsStore.setState({ workspacePath: localRef.path })
      await openWorkspaceRef(localRef)
      await expect(
        openWorkspaceRef({ kind: 'local', path: '/old' }, { generation: stale }),
      ).rejects.toThrow('工作空间已发生变化')
      expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    } finally {
      ui.close()
    }
  })

  it('rejects an older remote discovery generation so only the later selection commits', async () => {
    const staleGeneration = beginWorkspaceRuntimeTransition()
    const currentGeneration = beginWorkspaceRuntimeTransition()

    await expect(
      openWorkspaceRef(remoteA, { confirmedRemote: true, generation: staleGeneration }),
    ).rejects.toThrow('工作空间已发生变化')
    await expect(
      openWorkspaceRef(remoteB, { confirmedRemote: true, generation: currentGeneration }),
    ).resolves.toEqual(remoteB)

    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remoteB)
    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([remoteB])
  })

  it('preserves the current workspace when target state preparation fails', async () => {
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getSnapshot.mockRejectedValueOnce(new Error('state unavailable'))

    await expect(openWorkspaceRef(remoteA, { confirmedRemote: true })).rejects.toThrow(
      'state unavailable',
    )
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([])
  })

  it('refreshes a stale startup device projection once before failing over to UI', async () => {
    const openWorkspace = window.cclinkStudio.cclink.openWorkspace as ReturnType<typeof vi.fn>
    const listServers = window.cclinkStudio.cclink.listServers as ReturnType<typeof vi.fn>
    openWorkspace.mockRejectedValueOnce(new Error('远程设备不在线')).mockResolvedValueOnce({
      id: remoteA.workspaceId,
      path: remoteA.path,
      name: 'A',
      serverId: remoteA.endpointId,
      kind: 'directory',
      exists: true,
    })
    listServers.mockResolvedValue([
      {
        id: remoteA.endpointId,
        name: 'Agent A',
        hostname: 'agent-a',
        os: 'linux',
        status: 'online',
        agentVersion: '1.0.0',
        lastSeen: Date.now(),
        workspaces: [],
      },
    ])
    useCclinkStore.setState({
      initialized: true,
      service: { configured: true },
      session: { loggedIn: true, user: null },
      realtime: { state: 'online' },
    })

    await expect(openWorkspaceRef(remoteA)).resolves.toMatchObject(remoteA)
    expect(listServers).toHaveBeenCalledOnce()
    expect(openWorkspace).toHaveBeenCalledTimes(2)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toMatchObject(remoteA)
  })

  it('logs the failing stage when the refreshed device projection is still not online', async () => {
    const openWorkspace = window.cclinkStudio.cclink.openWorkspace as ReturnType<typeof vi.fn>
    const listServers = window.cclinkStudio.cclink.listServers as ReturnType<typeof vi.fn>
    openWorkspace.mockRejectedValue(new Error('远程设备不在线'))
    listServers.mockResolvedValue([
      {
        id: remoteA.endpointId,
        name: 'Agent A',
        hostname: 'agent-a',
        os: 'linux',
        status: 'connecting',
        agentVersion: '1.0.0',
        lastSeen: Date.now(),
        workspaces: [],
      },
    ])
    useCclinkStore.setState({
      initialized: true,
      service: { configured: true },
      session: { loggedIn: true, user: null },
      realtime: { state: 'online' },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await expect(openWorkspaceRef(remoteA)).rejects.toThrow('远程设备不在线')

    expect(warn).toHaveBeenCalledWith(
      '[WorkspaceOpen] 远程项目打开失败',
      expect.objectContaining({
        endpointId: remoteA.endpointId,
        workspaceId: remoteA.workspaceId,
        stage: 'refresh-retry',
        realtimeBefore: 'online',
        realtimeAfter: 'online',
        serverStatus: 'connecting',
        message: '远程设备不在线',
      }),
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain(remoteA.path)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    warn.mockRestore()
  })

  const memory = localWorkspaceRef('/workspace/记忆')
  function setupMemory() {
    installSettingsWorkspaceNavigation()
    const api = window.cclinkStudio.workspaceState
    const fixed = {
      settings: { workspacePath: '/workspace/设置', projectId: 'settings' },
      hub: { workspacePath: '/workspace/项目管理', projectId: 'hub' },
      memory: { workspacePath: memory.path, projectId: 'memory' },
    }
    api.resolveFixedSpace = vi.fn(async (role: keyof typeof fixed) => ({
      success: true,
      workspacePath: fixed[role].workspacePath,
    })) as typeof api.resolveFixedSpace
    api.getFixedSpaces = vi.fn(async () => ({ ...(await api.ensurePersonalSpace()), ...fixed }))
  }
  it.each([
    localRef,
    remoteA,
    { ...remoteA, transport: 'codexhost' as const },
    { kind: 'global' as const },
  ])(
    'binds memory locally and returns to $kind $transport after Settings and Hub',
    async (origin) => {
      setupMemory()
      if (origin.kind === 'global') useWorkspaceStore.getState().commitActiveWorkspace(origin)
      else await openWorkspaceRef(origin, { confirmedRemote: true })
      if (origin.kind === 'remote' && origin.transport === 'cclink') {
        useCclinkStore.setState({
          initialized: true,
          service: { configured: true },
          session: { loggedIn: true, user: null },
          realtime: { state: 'online' },
        })
        vi.mocked(window.cclinkStudio.cclink.openWorkspace).mockResolvedValue({
          id: origin.workspaceId,
          path: origin.path,
          name: 'A',
          serverId: origin.endpointId,
          kind: 'directory',
          exists: true,
        } as never)
      }
      const app = useAppPageStore.getState
      const original = useAgentStore.getState().activeConversationId
      expect(await openMemoryWorkbench()).toBe(true)
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(memory)
      expect(app().memoryReturnTarget).toEqual(origin)
      expect(
        projectStripEntries(useOpenProjectsStore.getState(), useFixedSpacesStore.getState().spaces),
      ).not.toContainEqual(memory)
      const chat = useAgentStore.getState()
      expect(chat.activeConversationId).not.toBe(original)
      chat.setInput('独立记忆草稿')
      expect(await openSettingsWorkbench('connections:github')).toBe(true)
      expect(app().settingsReturnTarget).toEqual(memory)
      expect(await returnFromSettings()).toBe(true)
      expect(app().page).toBe('memory')
      expect(useAgentStore.getState().conversations[chat.activeConversationId]).toMatchObject({
        input: '独立记忆草稿',
        runtime: { workspaceRef: memory },
      })
      expect(await openResearchBoard()).toBe(true)
      await returnFromResearchBoard()
      expect(app().page).toBe('memory')
      expect(app().memoryReturnTarget).toEqual(origin)
      app().showWorkbench()
      await waitForSettingsNavigationIdle()
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toMatchObject(origin)
      expect(app().page).toBe('workbench')
    },
  )

  it('pops a nested fixed page, restores WeChat and never reopens a closed origin', async () => {
    setupMemory()
    await openWorkspaceRef(localRef)
    const app = useAppPageStore.getState
    app().openWechat()
    await openMemoryWorkbench()
    await openSettingsWorkbench()
    await openMemoryWorkbench()
    expect(app().memoryReturnTarget).toEqual(localRef)
    app().showWorkbench()
    await waitForSettingsNavigationIdle()
    expect(app().page).toBe('wechat')
    app().showWorkbench()
    await openMemoryWorkbench()
    useOpenProjectsStore.getState().removeProject(localRef.path)
    app().showWorkbench()
    await waitForSettingsNavigationIdle()
    expect(useWorkspaceStore.getState().activeWorkspaceRef.kind).toBe('global')
    expect(app().memoryReturnTarget).toBeUndefined()
    reconcileFixedWorkspacePage('memory', 'workbench')
    expect(app().page).toBe('memory')
    reconcileFixedWorkspacePage('workbench', 'memory')
    expect(app().page).toBe('workbench')
  })

  it('switches to the fixed settings workspace from local or remote projects, returns to settingsReturnTarget, and retains diary repository form drafts', async () => {
    installSettingsWorkspaceNavigation()
    resetDiaryRepositoryDraftsForTests()
    const api = window.cclinkStudio.workspaceState
    const settingsPath = '/workspace/cclink-settings'
    api.resolveFixedSpace = vi.fn(async (role: string) => ({
      success: true,
      workspacePath: role === 'settings' ? settingsPath : '/workspace/default',
    }))
    api.getFixedSpaces = vi.fn(async () => ({
      ...(await api.ensurePersonalSpace()),
      settings: { workspacePath: settingsPath, projectId: 'settings-id' },
    }))

    // 1. Open local project and store an uncommitted repository draft before jumping to GitHub settings
    await openWorkspaceRef(localRef)
    patchDiaryRepositoryDraft(localRef.path, { mode: 'create', name: 'public-diary' })

    expect(await openSettingsWorkbench('connections:github')).toBe(true)
    expect(api.resolveFixedSpace).toHaveBeenCalledWith('settings')
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localWorkspaceRef(settingsPath))
    expect(useAppPageStore.getState().page).toBe('settings')
    expect(useAppPageStore.getState().settingsReturnTarget).toEqual(localRef)

    // Secondary directed jump inside settings does not clobber the original settingsReturnTarget
    expect(await openSettingsWorkbench('editor')).toBe(true)
    expect(useAppPageStore.getState().settingsReturnTarget).toEqual(localRef)

    // Return to workbench restores localRef and keeps the uncommitted draft
    expect(await returnFromSettings()).toBe(true)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(getDiaryRepositoryDraft(localRef.path)).toMatchObject({
      mode: 'create',
      name: 'public-diary',
    })

    // 2. Enter settings from a CodexHost remote project and return cleanly
    const remote = { ...remoteA, transport: 'codexhost' as const }
    await openWorkspaceRef(remote)
    expect(await openSettingsWorkbench('search-service')).toBe(true)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localWorkspaceRef(settingsPath))
    expect(await returnFromSettings()).toBe(true)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(remote)

    // Closing the local project clears its transient repository draft
    clearDiaryRepositoryDraft(localRef.path)
    expect(getDiaryRepositoryDraft(localRef.path)).toBeUndefined()
  })

  it('migrates live conversations and replaces the old tab when opening a renamed folder in the same session', async () => {
    const oldPath = '/workspace/old-name'
    const newPath = '/workspace/new-name'
    const api = window.cclinkStudio.workspaceState
    const conv = {
      id: 'conv-renamed',
      title: '历史研究会话',
      createdAt: 100,
      updatedAt: 200,
      surface: 'assistant-panel',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'codex',
        workspaceRef: localWorkspaceRef(oldPath),
      },
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: '分析基因表达' }],
          rawText: '分析基因表达',
          timestamp: 150,
        },
      ],
    }
    vi.mocked(api.get).mockImplementation(async (workspaceKey, ownerKey) => {
      if (workspaceKey === oldPath) {
        return {
          version: 1,
          workspaceId: 'old',
          ownerKey: ownerKey ?? null,
          workspaceKey: oldPath,
          workspacePath: oldPath,
          updatedAt: 200,
          sections: {
            agentConversations: {
              schemaVersion: 2,
              conversations: { 'conv-renamed': conv },
              conversationOrder: ['conv-renamed'],
              activeConversationId: 'conv-renamed',
            },
          },
        }
      }
      if (workspaceKey === newPath) {
        return {
          version: 1,
          workspaceId: 'new',
          ownerKey: ownerKey ?? null,
          workspaceKey: newPath,
          workspacePath: newPath,
          updatedAt: 200,
          relocatedFromPaths: [oldPath],
          sections: {
            agentConversations: {
              schemaVersion: 2,
              conversations: {
                'conv-renamed': {
                  ...conv,
                  runtime: { ...conv.runtime, workspaceRef: localWorkspaceRef(newPath) },
                },
              },
              conversationOrder: ['conv-renamed'],
              activeConversationId: 'conv-renamed',
            },
          },
        }
      }
      return {
        version: 1,
        workspaceId: workspaceKey ?? 'global',
        ownerKey: ownerKey ?? null,
        workspaceKey: workspaceKey ?? null,
        workspacePath: workspaceKey ?? null,
        updatedAt: 1,
        sections: {},
      }
    })

    await openWorkspaceRef(localWorkspaceRef(oldPath))
    expect(useAgentStore.getState().conversations['conv-renamed']?.runtime.workspaceRef).toEqual(
      localWorkspaceRef(oldPath),
    )

    // Opening the renamed folder must NOT throw cross-workspace ID conflict and must keep the conversation
    await openWorkspaceRef(localWorkspaceRef(newPath))
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localWorkspaceRef(newPath))
    expect(useAgentStore.getState().conversations['conv-renamed']?.runtime.workspaceRef).toEqual(
      localWorkspaceRef(newPath),
    )
    expect(useOpenProjectsStore.getState().openProjectPaths).toContain(newPath)
    expect(useOpenProjectsStore.getState().openProjectPaths).not.toContain(oldPath)
  })

  it('closes an active missing project even when its immediate neighbor also fails to open', async () => {
    const missingActive = localWorkspaceRef('/workspace/renamed-active')
    const missingNeighbor = localWorkspaceRef('/workspace/renamed-neighbor')
    const healthy = localWorkspaceRef('/workspace/healthy')
    const api = window.cclinkStudio.workspaceState
    await openWorkspaceRef(healthy)
    await openWorkspaceRef(missingNeighbor)
    await openWorkspaceRef(missingActive)

    vi.mocked(api.resolveLocalWorkspace).mockImplementation(async (path: string) =>
      path === healthy.path
        ? { valid: true, workspacePath: path }
        : { valid: false, workspacePath: null, error: 'ENOENT: no such file or directory' },
    )
    api.inspectWorkspaceEntry = vi.fn(async (path: string) =>
      path === healthy.path
        ? { name: 'healthy', type: 'general' as const, displayPath: path, projectId: 'p-h' }
        : null,
    )

    await closeProjectView(missingActive)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(healthy)
    expect(useOpenProjectsStore.getState().openProjectPaths).not.toContain(missingActive.path)
  })

  it('stops immediately on user cancel during close without cascading prompts across neighbors', async () => {
    const p1 = localWorkspaceRef('/workspace/p1')
    const p2 = localWorkspaceRef('/workspace/p2')
    const p3 = localWorkspaceRef('/workspace/p3')
    await openWorkspaceRef(p1)
    await openWorkspaceRef(p2)
    await openWorkspaceRef(p3)

    // Simulate dirty brief draft on p3 where the user cancels the first confirmation
    const { setBriefDraft } = await import('./workspace-brief-draft')
    setBriefDraft(p3.path, {
      value: { version: 1, summary: 'draft', facts: [] },
      expectedGitMode: 'non-git',
      revision: null,
      tracked: false,
      dirty: true,
    })
    const previousConfirm = window.confirm
    const confirmSpy = vi.fn(() => false)
    window.confirm = confirmSpy
    try {
      await expect(closeProjectView(p3)).rejects.toThrow('已取消切换')
      // protectBriefDraft asks "save?" (false) then "abandon?" (false) -> 2 confirms for 1 attempt, never 6+
      expect(confirmSpy).toHaveBeenCalledTimes(2)
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(p3)
      expect(useOpenProjectsStore.getState().openProjectPaths).toContain(p3.path)
    } finally {
      setBriefDraft(p3.path, null)
      window.confirm = previousConfirm
    }
  })

  it('falls back to global when closing the only missing project and personal space is unavailable', async () => {
    const onlyMissing = localWorkspaceRef('/workspace/only-missing')
    const api = window.cclinkStudio.workspaceState
    await openWorkspaceRef(onlyMissing)

    vi.mocked(api.ensurePersonalSpace).mockRejectedValueOnce(new Error('personal unavailable'))
    vi.mocked(api.resolveLocalWorkspace).mockResolvedValue({
      valid: false,
      workspacePath: null,
      error: 'ENOENT: no such file or directory',
    })
    api.inspectWorkspaceEntry = vi.fn(async () => null)

    await closeProjectView(onlyMissing)
    expect(useWorkspaceStore.getState().activeWorkspaceRef.kind).toBe('global')
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([])
  })

  it('preserves newer in-memory messages, unsent drafts, and memory-only conversations after rename, while blocking if a relocated session is still running', async () => {
    const oldPath = '/workspace/mem-old'
    const newPath = '/workspace/mem-new'
    const api = window.cclinkStudio.workspaceState
    const diskConv = {
      id: 'conv-sync',
      title: '同步会话',
      createdAt: 100,
      updatedAt: 200,
      surface: 'assistant-panel',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'codex',
        workspaceRef: localWorkspaceRef(oldPath),
      },
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: '旧消息' }],
          rawText: '旧消息',
          timestamp: 150,
        },
      ],
    }
    vi.mocked(api.get).mockImplementation(async (workspaceKey, ownerKey) => {
      if (workspaceKey === oldPath) {
        return {
          version: 1,
          workspaceId: 'old',
          ownerKey: ownerKey ?? null,
          workspaceKey: oldPath,
          workspacePath: oldPath,
          updatedAt: 200,
          sections: {
            agentConversations: {
              schemaVersion: 2,
              conversations: { 'conv-sync': diskConv },
              conversationOrder: ['conv-sync'],
              activeConversationId: 'conv-sync',
            },
          },
        }
      }
      if (workspaceKey === newPath) {
        return {
          version: 1,
          workspaceId: 'new',
          ownerKey: ownerKey ?? null,
          workspaceKey: newPath,
          workspacePath: newPath,
          updatedAt: 200,
          relocatedFromPaths: [oldPath],
          sections: {
            agentConversations: {
              schemaVersion: 2,
              conversations: {
                'conv-sync': {
                  ...diskConv,
                  runtime: { ...diskConv.runtime, workspaceRef: localWorkspaceRef(newPath) },
                },
              },
              conversationOrder: ['conv-sync'],
              activeConversationId: 'conv-sync',
            },
          },
        }
      }
      return {
        version: 1,
        workspaceId: workspaceKey ?? 'global',
        ownerKey: ownerKey ?? null,
        workspaceKey: workspaceKey ?? null,
        workspacePath: workspaceKey ?? null,
        updatedAt: 1,
        sections: {},
      }
    })

    await openWorkspaceRef(localWorkspaceRef(oldPath))

    // Mutate in-memory conversation after rename (newer updatedAt + unsent draft) AND create a memory-only chat
    useAgentStore.setState((state) => {
      const existing = state.conversations['conv-sync']!
      return {
        conversations: {
          ...state.conversations,
          'conv-sync': {
            ...existing,
            updatedAt: 300,
            input: '未发送草稿',
            messages: [
              ...existing.messages,
              {
                id: 'm2',
                role: 'user',
                content: [{ type: 'text', text: '改名后新消息' }],
                rawText: '改名后新消息',
                timestamp: 300,
              },
            ],
          },
          'conv-mem-only': {
            ...existing,
            id: 'conv-mem-only',
            title: '仅在内存的会话',
            createdAt: 250,
            updatedAt: 260,
          },
        },
        conversationOrder: [...state.conversationOrder, 'conv-mem-only'],
      }
    })

    // First verify that an actively running relocated session produces a clear actionable error
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'conv-sync': {
          ...state.conversations['conv-sync']!,
          activeRunId: 'run-live',
          loading: true,
        },
      },
    }))
    await expect(openWorkspaceRef(localWorkspaceRef(newPath))).rejects.toThrow(
      '原目录位置仍有正在运行的会话，请先停止该会话后再打开移动后的项目',
    )

    // Once stopped, opening newPath preserves both the newer messages/draft and the memory-only conversation
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'conv-sync': { ...state.conversations['conv-sync']!, activeRunId: null, loading: false },
      },
    }))
    await openWorkspaceRef(localWorkspaceRef(newPath))
    const after = useAgentStore.getState().conversations
    expect(after['conv-sync']?.runtime.workspaceRef).toEqual(localWorkspaceRef(newPath))
    expect(after['conv-sync']?.updatedAt).toBe(300)
    expect(after['conv-sync']?.input).toBe('未发送草稿')
    expect(after['conv-sync']?.messages).toHaveLength(2)
    expect(after['conv-mem-only']?.runtime.workspaceRef).toEqual(localWorkspaceRef(newPath))
  })
})

describe('company folder selection', () => {
  const path = '/workspace/picked'
  const old = localRef.path
  const inspect = vi.fn()
  const tasks = vi.fn()
  const prepare = vi.fn()
  const folder = async () => import('./company-folder-switch')
  const prompt = async (kind: string) => {
    const { useCompanyPrompt } = await folder()
    await vi.waitFor(() => expect(useCompanyPrompt.getState().prompt?.kind).toBe(kind))
    return useCompanyPrompt.getState().prompt!
  }
  beforeEach(async () => {
    const api = window.cclinkStudio
    const spaces = await api.workspaceState.ensurePersonalSpace()
    useFixedSpacesStore.setState({
      spaces: { ...spaces, company: { workspacePath: old, projectId: old } },
    })
    const projects = useOpenProjectsStore.getState()
    projects.addProject(old)
    projects.toggleWorkspacePinned(old)
    inspect.mockReset().mockImplementation(async (workspacePath: string) => ({
      state: 'company',
      projectId: workspacePath,
      workspacePath,
      name: '示例',
    }))
    prepare.mockReset().mockImplementation(async ({ workspacePath }) => ({
      workspacePath,
      projectId: workspacePath,
    }))
    tasks.mockReset().mockResolvedValue({ success: true, tasks: [] })
    Object.assign(api.workspaceState, {
      inspectCompanySpace: inspect,
      prepareCompanySpace: prepare,
    })
    Object.assign(api, {
      scheduledTasks: { inspect: tasks },
      webAffairs: { getSnapshot: async () => ({ success: true, data: { affairs: [] } }) },
    })
  })
  function retained() {
    expect(useFixedSpacesStore.getState().spaces?.company?.workspacePath).toBe(old)
    expect(useOpenProjectsStore.getState().pinnedWorkspaceKeys).toContain(old)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localRef)
  }
  it('does not inspect work on picker cancel, invalid target, or creation cancel', async () => {
    const { changeCompanyFolder } = await folder()
    vi.mocked(window.cclinkStudio.dialog.showOpenDialog).mockResolvedValueOnce({
      canceled: true,
      filePaths: [],
    })
    await changeCompanyFolder('pick')
    expect(inspect).not.toHaveBeenCalled()
    for (const state of ['unavailable', 'empty']) {
      inspect.mockResolvedValueOnce({ state, workspacePath: path, hasFiles: true })
      const switching = changeCompanyFolder('pick')
      ;(await prompt(state === 'empty' ? 'create' : 'error')).answer()
      await switching
    }
    retained()
    expect(tasks).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
  })
  it('retains the downloaded folder and offers re-selection before old work', async () => {
    const { changeCompanyFolder } = await folder()
    inspect.mockResolvedValueOnce({ state: 'empty', workspacePath: path, hasFiles: true })
    const switching = changeCompanyFolder('download')
    ;(await prompt('download')).answer({ action: 'continue', path })
    const decision = await prompt('create')
    expect(decision.downloaded).toBe(true)
    expect(decision.candidate?.workspacePath).toBe(path)
    decision.answer()
    await switching
    expect(tasks).not.toHaveBeenCalled()
    retained()
  })
  it.each(['cancel', 'save-error'])('protects the old draft and tasks on %s', async (reason) => {
    const { changeCompanyFolder } = await folder()
    const saveFile = vi.fn().mockRejectedValue(Error('disk full'))
    const files = {
      '/draft.md': { dirty: true, loading: false, currentContent: '原稿', savedContent: '' },
    }
    useEditorStore.setState({ files, saveFile })
    inspect.mockResolvedValueOnce({ state: 'empty', workspacePath: path })
    const switching = changeCompanyFolder('pick')
    const create = await prompt('create')
    expect(tasks).not.toHaveBeenCalled()
    create.answer({ action: 'continue', name: '新建' })
    const work = await prompt('work')
    expect(tasks).toHaveBeenCalledWith(old)
    work.answer(reason === 'cancel' ? undefined : { action: 'continue', save: true, stop: true })
    await switching
    expect(saveFile).toHaveBeenCalledTimes(reason === 'cancel' ? 0 : 1)
    expect(prepare).not.toHaveBeenCalled()
    expect(useEditorStore.getState().files).toEqual(files)
    retained()
  })
  it('does not publish a new company or remove the pinned tab if activation fails', async () => {
    const { changeCompanyFolder } = await folder()
    vi.mocked(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).mockResolvedValueOnce({
      success: false,
      error: 'failed',
    })
    await changeCompanyFolder('pick')
    expect(prepare).toHaveBeenCalledOnce()
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).toHaveBeenCalledOnce()
    retained()
  })
  it.each([true, false])(
    'reports Git isolation only for an actual write (%s)',
    async (gitIsolationWritten) => {
      const { changeCompanyFolder } = await folder()
      const { useToastStore } = await import('../../components/common/Toast')
      prepare.mockResolvedValueOnce({ workspacePath: path, projectId: path, gitIsolationWritten })
      await changeCompanyFolder('pick')
      expect(useToastStore.getState().message.includes('已设置公司经营数据不进 Git')).toBe(
        gitIsolationWritten,
      )
      expect(useFixedSpacesStore.getState().spaces?.company).not.toHaveProperty(
        'gitIsolationWritten',
      )
    },
  )
  it('removes the old pin and rechecks both folder and work on undo', async () => {
    const { changeCompanyFolder, useCompanyPrompt } = await folder()
    const { useToastStore } = await import('../../components/common/Toast')
    await changeCompanyFolder('pick')
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([path])
    expect(useOpenProjectsStore.getState().pinnedWorkspaceKeys).not.toContain(old)
    expect(useToastStore.getState().action?.label).toBe('撤销')
    useToastStore.getState().action!.run()
    await vi.waitFor(() => expect(useCompanyPrompt.getState().busy).toBe(false))
    expect(inspect).toHaveBeenLastCalledWith(old)
    expect(tasks).toHaveBeenLastCalledWith(path)
    retained()
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([old])
  })
})
