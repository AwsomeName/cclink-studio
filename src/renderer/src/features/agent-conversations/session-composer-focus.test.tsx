// @vitest-environment jsdom
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import type { CclinkRemoteSession } from '@shared/cclink'
import type { CodexHostSessionSummary } from '@shared/codexhost-session'
import {
  ProjectConversation,
  type ProjectSession,
} from '../../components/agent-panel/project-conversation'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { createThreadContextCommands } from '../context-actions/domains/thread-context-actions'
import { createRemoteThreadContextCommands } from '../context-actions/domains/remote-thread-context-actions'
import {
  createCodexHostThreadContextCommands,
  openCodexHostSession,
} from '../context-actions/domains/codexhost-thread-context-actions'
import { createConversationRuntimeForWorkspace } from './view-model'
import { ProjectSessionsDock } from './project-sessions-dock'
import {
  openConversationInWorkbench,
  openRemoteConversationInWorkbench,
} from './conversation-workbench'
import { revealAgentChatAndFocus } from './project-conversations'
import { openProjectConversation } from './local-session-sidebar'
import { scheduleAgentComposerFocus } from '../markdown/markdown-navigation'

vi.mock('../codexhost-workspace/codexhost-session-store', async (original) => ({
  ...(await original<typeof import('../codexhost-workspace/codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))

const localRef = localWorkspaceRef('/local-project')
const codexHostRef = remoteWorkspaceRef(
  {
    endpointId: 'host-1',
    endpointName: 'Mac Mini',
    workspaceId: 'ws-host',
    path: '/remote/codexhost',
  },
  'codexhost',
)
const cclinkRef = remoteWorkspaceRef({
  endpointId: 'agent-1',
  workspaceId: 'ws-cclink',
  path: '/remote/cclink',
})

function makeSession(
  variant: 'side' | 'center' = 'side',
  runtime: 'local' | 'remote' = 'local',
): ProjectSession {
  return {
    title: '会话',
    context: { activeWorkspaceRef: localRef },
    runtime,
    variant,
    timelineKey: `${runtime}-${variant}`,
    status: { tone: 'ready', label: '就绪', detail: '' },
    diagnostics: { state: 'enabled', label: '诊断', onInvoke: vi.fn() },
    permissions: [],
    notices: [],
    timeline: [],
    input: {
      textareaRef: React.createRef(),
      available: true,
      running: false,
      value: '',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
      stopCapability: { state: 'enabled' },
      toolbar: { runtime: { label: 'Codex' } },
    },
  }
}

function makeCclinkSession(id: string): CclinkRemoteSession {
  return {
    id,
    name: '远程会话 ' + id,
    workspaceId: cclinkRef.workspaceId,
    workspacePath: cclinkRef.path,
    serverId: cclinkRef.endpointId,
    status: 'idle',
    createdAt: 1,
    updatedAt: 2,
    messageCount: 0,
    contextUsage: 0,
  }
}

function makeCodexHostSession(id: string): CodexHostSessionSummary {
  return {
    id,
    machineId: codexHostRef.endpointId,
    workspacePath: codexHostRef.path,
    title: '远程主机会话 ' + id,
    harness: 'codex',
    createdAt: 1,
    updatedAt: 2,
  }
}

function SidePanelVisibilityHarness({ session }: { session: ProjectSession }) {
  const mode = useUIStore((s) => s.agentPanelMode)
  const content = useUIStore((s) => s.agentContentMode)
  if (mode === 'hidden') return null
  return (
    <div hidden={content === 'list'} inert={content === 'list'}>
      <ProjectConversation session={session} />
    </div>
  )
}

let host: HTMLDivElement
let root: Root
let frames: Map<number, FrameRequestCallback>
let nextFrameId: number

async function flushFrames(): Promise<void> {
  const pending = Array.from(frames.entries())
  frames.clear()
  await React.act(async () => {
    for (const [, callback] of pending) callback(performance.now())
  })
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  frames = new Map()
  nextFrameId = 1
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrameId++
    frames.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      window: { focusRenderer: vi.fn().mockResolvedValue(undefined) },
      browser: {},
      codexHostWorkspace: {
        listSessions: vi.fn().mockResolvedValue({ success: true, data: { sessions: [] } }),
        readSession: vi.fn().mockResolvedValue({ success: false, error: { message: 'noop' } }),
      },
    },
  })
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useCommandStore.setState({ commands: [], paletteOpen: false })
  useCommandStore
    .getState()
    .registerCommands([
      ...createThreadContextCommands(),
      ...createRemoteThreadContextCommands(),
      ...createCodexHostThreadContextCommands(),
    ])
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await React.act(async () => root.unmount())
  document.body.replaceChildren()
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('unified session composer focus (local, CCLink remote, CodexHost remote)', () => {
  it('focuses the side composer when clicking a local session in the left dock, even from hidden/list state', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(localRef)
    const runtime = createConversationRuntimeForWorkspace(localRef)
    const first = useAgentStore.getState().createConversation({ runtime })
    const second = useAgentStore.getState().createConversation({ runtime })
    useAgentStore.getState().renameConversation(first, '本地会话 A')
    useAgentStore.getState().renameConversation(second, '本地会话 B')
    useUIStore.setState({ agentPanelMode: 'hidden', agentContentMode: 'list' })

    const side = makeSession('side', 'local')
    await React.act(async () =>
      root.render(
        <>
          <ProjectSessionsDock
            workspace={localRef}
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <SidePanelVisibilityHarness session={side} />
        </>,
      ),
    )
    expect(side.input.textareaRef.current).toBeNull()

    const row = host.querySelector<HTMLButtonElement>(`button[data-conversation-id="${first}"]`)!
    row.focus()
    await React.act(async () => {
      row.click()
    })
    expect(useAgentStore.getState().activeConversationId).toBe(first)
    expect(useUIStore.getState()).toMatchObject({
      agentPanelMode: 'right',
      agentContentMode: 'chat',
    })
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
  })

  it('focuses the side composer when clicking a CodexHost remote session in the left dock', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(codexHostRef)
    const key = workspaceRefKey(codexHostRef)!
    useCodexHostSessionStore.setState({
      links: { [codexHostRef.endpointId]: 'online' },
      loadWorkspace: vi.fn().mockResolvedValue(undefined),
      workspaces: {
        [key]: {
          selectedSessionId: 'ch-2',
          data: {
            machineName: 'Mac Mini',
            link: 'online',
            chatEnabled: true,
            sessions: [makeCodexHostSession('ch-1'), makeCodexHostSession('ch-2')],
          },
        },
      },
    })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'list' })

    const side = makeSession('side', 'remote')
    await React.act(async () =>
      root.render(
        <>
          <ProjectSessionsDock
            workspace={codexHostRef}
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <SidePanelVisibilityHarness session={side} />
        </>,
      ),
    )

    const row = host.querySelector<HTMLButtonElement>('button[data-conversation-id="ch-1"]')!
    row.focus()
    await React.act(async () => {
      row.click()
    })
    expect(useCodexHostSessionStore.getState().workspaces[key]?.selectedSessionId).toBe('ch-1')
    expect(useUIStore.getState().agentContentMode).toBe('chat')
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
  })

  it('focuses the side composer when clicking a CCLink remote session in the left dock', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(cclinkRef)
    useCclinkStore.setState({
      sessions: [makeCclinkSession('cc-1'), makeCclinkSession('cc-2')],
      selectedSessionId: 'cc-2',
      loadMessages: vi.fn().mockResolvedValue(undefined),
    })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'chat' })

    const side = makeSession('side', 'remote')
    await React.act(async () =>
      root.render(
        <>
          <ProjectSessionsDock
            workspace={cclinkRef}
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <SidePanelVisibilityHarness session={side} />
        </>,
      ),
    )

    const row = host.querySelector<HTMLButtonElement>('button[data-conversation-id="cc-1"]')!
    row.focus()
    await React.act(async () => {
      row.click()
    })
    expect(useCclinkStore.getState().selectedSessionId).toBe('cc-1')
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
  })

  it('focuses the composer from right-side list opens for both local and CodexHost sessions', async () => {
    const side = makeSession('side', 'local')
    await React.act(async () => root.render(<SidePanelVisibilityHarness session={side} />))

    // Local right-side list open
    useWorkspaceStore.getState().commitActiveWorkspace(localRef)
    const runtime = createConversationRuntimeForWorkspace(localRef)
    const id = useAgentStore.getState().createConversation({ runtime })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'list' })
    await React.act(async () => {
      await openProjectConversation(useAgentStore.getState().conversations[id], (shouldFocus) =>
        revealAgentChatAndFocus({ shouldFocus }),
      )
    })
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)

    // Blur and switch to CodexHost right-side list open
    side.input.textareaRef.current?.blur()
    useWorkspaceStore.getState().commitActiveWorkspace(codexHostRef)
    const key = workspaceRefKey(codexHostRef)!
    useCodexHostSessionStore.setState({
      links: { [codexHostRef.endpointId]: 'online' },
      workspaces: {
        [key]: {
          selectedSessionId: null,
          data: {
            machineName: 'Mac Mini',
            link: 'online',
            chatEnabled: true,
            sessions: [makeCodexHostSession('ch-9')],
          },
        },
      },
    })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'list' })
    await React.act(async () => {
      await openCodexHostSession({
        source: 'toolbar',
        target: {
          kind: 'codexhost-thread',
          workspaceKey: key,
          sessionId: 'ch-9',
        },
      })
    })
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
  })

  it('focuses the opened workbench tab composer for both local and remote conversations without focusing the side panel', async () => {
    const side = makeSession('side', 'local')
    const tabSession = makeSession('center', 'local')

    function TabHarness() {
      const activeTabId = useTabStore((s) => s.activeTabId)
      return (
        <>
          <ProjectConversation session={side} />
          {activeTabId && (
            <div data-workbench-content-tab={activeTabId}>
              <ProjectConversation session={tabSession} />
            </div>
          )}
        </>
      )
    }

    await React.act(async () => root.render(<TabHarness />))

    // Local tab open
    useWorkspaceStore.getState().commitActiveWorkspace(localRef)
    const runtime = createConversationRuntimeForWorkspace(localRef)
    const localId = useAgentStore.getState().createConversation({ runtime })
    await React.act(async () => {
      expect(openConversationInWorkbench(localId)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(tabSession.input.textareaRef.current)

    // Remote tab open
    tabSession.input.textareaRef.current?.blur()
    useWorkspaceStore.getState().commitActiveWorkspace(cclinkRef)
    useCclinkStore.setState({ sessions: [makeCclinkSession('cc-tab')] })
    await React.act(async () => {
      expect(openRemoteConversationInWorkbench('cc-tab', cclinkRef)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(tabSession.input.textareaRef.current)
  })

  it('cancels stale scheduled focus when a workspace or session changes before the next frame', async () => {
    const side = makeSession('side', 'local')
    await React.act(async () => root.render(<ProjectConversation session={side} />))
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()

    let stillCurrent = true
    scheduleAgentComposerFocus({ shouldFocus: () => stillCurrent })
    stillCurrent = false
    await flushFrames()
    expect(document.activeElement).toBe(other)
  })

  it('retries once on the next frame if the composer mounts after the first animation frame', async () => {
    const side = makeSession('side', 'local')
    await React.act(async () => root.render(<div />))
    scheduleAgentComposerFocus()
    // Frame 1 runs before React has committed the newly revealed composer.
    await flushFrames()
    expect(frames.size).toBe(1)

    await React.act(async () => root.render(<ProjectConversation session={side} />))
    const onFocus = vi.fn()
    host.addEventListener('focusin', onFocus)
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
    expect(onFocus).toHaveBeenCalledTimes(1)
    side.input.textareaRef.current?.blur()
    await flushFrames()
    expect(document.activeElement).not.toBe(side.input.textareaRef.current)
  })

  it('still reveals and focuses a dock row after workspace generation changes without remounting the dock', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(localRef)
    const runtime = createConversationRuntimeForWorkspace(localRef)
    const first = useAgentStore.getState().createConversation({ runtime })
    useAgentStore.getState().createConversation({ runtime })
    useUIStore.setState({ agentPanelMode: 'hidden', agentContentMode: 'list' })

    const side = makeSession('side', 'local')
    await React.act(async () =>
      root.render(
        <>
          <ProjectSessionsDock
            workspace={localRef}
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <SidePanelVisibilityHarness session={side} />
        </>,
      ),
    )

    // Advance workspace generation without re-rendering the already mounted dock row.
    useWorkspaceStore.setState((s) => ({ generation: s.generation + 1 }))

    const row = host.querySelector<HTMLButtonElement>(`button[data-conversation-id="${first}"]`)!
    await React.act(async () => {
      row.click()
    })
    expect(useUIStore.getState()).toMatchObject({
      agentPanelMode: 'right',
      agentContentMode: 'chat',
    })
    await flushFrames()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
  })

  it('does not reveal or focus after switching project-hub sources during an archived restore in the dock', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(localRef)
    useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo-a' })
    const runtime = createConversationRuntimeForWorkspace(localRef)
    const archivedId = useAgentStore.getState().createConversation({ runtime, hubSource: 'repo-a' })
    await useAgentStore.getState().archiveConversation(archivedId)
    useAgentStore.setState({
      restoreArchivedConversation: vi.fn(async (id: string) => {
        useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo-b' })
        const current = useAgentStore.getState().conversations[id]
        useAgentStore.setState((s) => ({
          selectedHubConversationId: id,
          conversations: { ...s.conversations, [id]: { ...current, archivedAt: null } },
        }))
      }),
    })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'list' })

    const side = makeSession('side', 'local')
    const other = document.body.appendChild(document.createElement('input'))
    await React.act(async () =>
      root.render(
        <>
          <ProjectSessionsDock
            workspace={localRef}
            hubSource="repo-a"
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <SidePanelVisibilityHarness session={side} />
        </>,
      ),
    )

    const archivedTab = host.querySelector<HTMLButtonElement>('button[aria-label^="已归档"]')!
    await React.act(async () => {
      archivedTab.click()
    })
    const row = host.querySelector<HTMLButtonElement>(
      `button[data-conversation-id="${archivedId}"]`,
    )!
    other.focus()
    await React.act(async () => {
      row.click()
    })
    await flushFrames()
    expect(useUIStore.getState().agentContentMode).toBe('list')
    expect(document.activeElement).toBe(other)
  })
})
