// @vitest-environment jsdom
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import {
  localWorkspaceRef,
  remoteWorkspaceRef,
  workspaceRefKey,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import {
  ProjectConversation,
  type ProjectSession,
} from '../components/agent-panel/project-conversation'
import { registerFloatingSurface } from '../components/common/floating-surface-registry'
import { CompanySpaceDialog } from '../features/workspace-open/CompanySpaceDialog'
import { useFixedSpacesStore } from '../features/workspace-open/fixed-spaces-store'
import { WorkspaceOpenSurface } from '../features/workspace-open/WorkspaceOpenSurface'
import { useWorkspaceOpenStore } from '../features/workspace-open/workspace-open-store'
import {
  cancelScheduledAgentComposerFocus,
  scheduleAgentComposerFocus,
} from '../features/markdown/markdown-navigation'
import { useAgentStore } from '../stores/agent-store'
import { reconcileFixedWorkspacePage, useAppPageStore } from '../stores/app-page-store'
import { useBrowserStore } from '../stores/browser-store'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { useUIStore } from '../stores/ui-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import { setWorkspaceStateOwnerKey } from './workspace-state'
import {
  applyWorkspaceRuntimeTransition,
  prepareWorkspaceRuntimeTransition,
} from './workspace-transition'

function makeSnapshot(
  ref: WorkspaceRef,
  sections: Record<string, unknown> = {},
): WorkspaceStateSnapshot {
  const key = workspaceRefKey(ref)
  return {
    version: 1,
    workspaceId: key ?? 'global',
    ownerKey: 'local:owner-1',
    workspaceKey: key,
    workspacePath: ref.kind === 'local' ? ref.path : null,
    sections: {
      tabs: { tabs: [], activeTabId: null },
      browserTabs: { tabs: {} },
      editorDrafts: { files: {} },
      agentConversations: {
        conversations: {},
        conversationOrder: [],
        activeConversationId: null,
      },
      ...sections,
    },
    updatedAt: Date.now(),
  }
}

function makeSession(ref: WorkspaceRef, runtime: 'local' | 'remote' = 'local'): ProjectSession {
  return {
    title: '会话',
    context: { activeWorkspaceRef: ref },
    runtime,
    variant: 'side',
    timelineKey: `${workspaceRefKey(ref) ?? 'global'}-${runtime}`,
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

function AgentComposerHarness({ session }: { session: ProjectSession }) {
  const mode = useUIStore((s) => s.agentPanelMode)
  const content = useUIStore((s) => s.agentContentMode)
  if (mode === 'hidden') return null
  return (
    <div hidden={content === 'list'} inert={content === 'list'}>
      <ProjectConversation session={session} />
    </div>
  )
}

const projectA = localWorkspaceRef('/workspace/a')
const projectB = localWorkspaceRef('/workspace/b')
const remoteProject = remoteWorkspaceRef(
  {
    endpointId: 'host-1',
    endpointName: 'Mac Mini',
    workspaceId: 'ws-remote',
    path: '/remote/project',
  },
  'codexhost',
)

let host: HTMLDivElement
let root: Root
let nextFrameId = 1
const frames = new Map<number, FrameRequestCallback>()
let nextGeneration = 1
let snapshots = new Map<string | null, WorkspaceStateSnapshot>()

async function flushFrames(): Promise<void> {
  const queued = Array.from(frames.entries())
  frames.clear()
  await React.act(async () => {
    for (const [, cb] of queued) cb(performance.now())
  })
}

async function switchWorkspace(ref: WorkspaceRef): Promise<boolean> {
  const transition = await prepareWorkspaceRuntimeTransition(ref)
  return applyWorkspaceRuntimeTransition(transition)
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
  nextFrameId = 1
  frames.clear()
  nextGeneration = 1
  snapshots = new Map<string | null, WorkspaceStateSnapshot>([
    [workspaceRefKey(projectA), makeSnapshot(projectA)],
    [workspaceRefKey(projectB), makeSnapshot(projectB)],
    [workspaceRefKey(remoteProject), makeSnapshot(remoteProject)],
  ])
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrameId++
    frames.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  HTMLElement.prototype.scrollTo = vi.fn()
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      window: { focusRenderer: vi.fn().mockResolvedValue(undefined) },
      workspaceState: {
        setActiveLocalWorkspace: vi.fn(async (workspacePath: string | null) => ({
          success: true,
          activeWorkspace: { workspacePath, generation: ++nextGeneration },
        })),
        get: vi.fn(async (workspaceKey: string | null) => {
          return snapshots.get(workspaceKey) ?? makeSnapshot(projectB)
        }),
        setSection: vi.fn().mockResolvedValue({ success: true }),
        getSettings: vi.fn().mockResolvedValue(null),
        listCompanySpaces: vi.fn().mockResolvedValue([]),
      },
      browser: { reconcileViews: vi.fn().mockResolvedValue(undefined) },
      terminal: { listSessions: vi.fn().mockResolvedValue([]) },
      personalApp: { workspace: vi.fn().mockResolvedValue({ dirty: false }) },
    },
  })
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(
    {
      ...useUIStore.getInitialState(),
      agentPanelMode: 'right',
      agentContentMode: 'chat',
    },
    true,
  )
  useWorkspaceOpenStore.setState(useWorkspaceOpenStore.getInitialState(), true)
  useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  setWorkspaceStateOwnerKey('local:owner-1')
  useWorkspaceStore.getState().commitActiveWorkspace(projectA, 1)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  cancelScheduledAgentComposerFocus()
  await React.act(async () => root.unmount())
  document.body.replaceChildren()
  frames.clear()
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('workspace switch composer focus', () => {
  it('focuses the agent composer directly when switching to another local or remote project', async () => {
    const session = makeSession(projectB)
    const stripButton = document.body.appendChild(document.createElement('button'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))
    stripButton.focus()

    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)

    stripButton.focus()
    await React.act(async () => {
      expect(await switchWorkspace(remoteProject)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })

  it('does not steal focus when re-opening the already active workspace', async () => {
    const session = makeSession(projectA)
    const stripButton = document.body.appendChild(document.createElement('button'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))
    stripButton.focus()

    await React.act(async () => {
      expect(await switchWorkspace(projectA)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(stripButton)
  })

  it('keeps the agent panel hidden when the target project layout has it hidden', async () => {
    snapshots.set(
      workspaceRefKey(projectB),
      makeSnapshot(projectB, {
        layout: { version: 1, agentPanelMode: 'hidden', agentContentMode: 'chat' },
      }),
    )
    const session = makeSession(projectB)
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))

    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
    })
    await flushFrames()
    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    expect(session.input.textareaRef.current).toBeNull()
  })

  it('skips composer focus when entering settings, and focuses after leaving settings for another project', async () => {
    const session = makeSession(projectB)
    const button = document.body.appendChild(document.createElement('button'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))
    button.focus()

    useAppPageStore.setState({ page: 'settings', settingsIntent: 'settings' })
    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
    })
    await flushFrames()
    expect(document.activeElement).toBe(button)

    // Leaving settings for another project reconciles appPage back to workbench before rAF.
    await React.act(async () => {
      expect(await switchWorkspace(projectA)).toBe(true)
      reconcileFixedWorkspacePage('workbench', 'settings')
    })
    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })

  it('waits for floating surfaces (e.g. project opener / history) to close before focusing the composer', async () => {
    const session = makeSession(projectB)
    const modalInput = document.body.appendChild(document.createElement('input'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))

    const unregister = registerFloatingSurface()
    modalInput.focus()
    try {
      await React.act(async () => {
        expect(await switchWorkspace(projectB)).toBe(true)
      })
      await flushFrames()
      // Still open: do not steal focus from the surface.
      expect(document.activeElement).toBe(modalInput)
    } finally {
      modalInput.remove()
      unregister()
    }

    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })

  it('does not let WorkspaceOpenSurface restore focus to its anchor button after switching projects, but still restores on cancel', async () => {
    const session = makeSession(projectB)
    const anchorRef = React.createRef<HTMLButtonElement>()

    function SurfaceHarness() {
      return (
        <>
          <button ref={anchorRef} type="button">
            打开项目
          </button>
          <AgentComposerHarness session={session} />
          <WorkspaceOpenSurface anchorRef={anchorRef} />
        </>
      )
    }

    await React.act(async () => root.render(<SurfaceHarness />))
    anchorRef.current!.focus()

    // Cancel without switching project -> restores focus to anchor button.
    await React.act(async () => {
      useWorkspaceOpenStore.getState().show('more')
    })
    await React.act(async () => {
      useWorkspaceOpenStore.getState().close()
    })
    expect(document.activeElement).toBe(anchorRef.current)

    // Switch project while surface is open, then close -> focuses composer instead of anchor.
    await React.act(async () => {
      useWorkspaceOpenStore.getState().show('more')
    })
    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
    })
    await React.act(async () => {
      useWorkspaceOpenStore.getState().close()
    })
    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })

  it('does not steal focus when another flow cancels composer focus or focuses another editable control', async () => {
    const session = makeSession(projectB)
    const terminalInput = document.body.appendChild(document.createElement('textarea'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))

    // Explicit cancellation (e.g. revealConversationTerminal) suppresses focus.
    const button = document.body.appendChild(document.createElement('button'))
    button.focus()
    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
      cancelScheduledAgentComposerFocus()
    })
    await flushFrames()
    expect(document.activeElement).toBe(button)

    // Another editable control focused before the frame (e.g. SpaceAgentPanel) keeps focus.
    await React.act(async () => {
      expect(await switchWorkspace(projectA)).toBe(true)
      terminalInput.focus()
    })
    await flushFrames()
    expect(document.activeElement).toBe(terminalInput)

    // A contenteditable editor focused before the frame keeps focus.
    const richEditor = document.body.appendChild(document.createElement('div'))
    richEditor.setAttribute('contenteditable', 'true')
    richEditor.tabIndex = 0
    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
      richEditor.focus()
    })
    await flushFrames()
    expect(document.activeElement).toBe(richEditor)
  })

  it('cancels deferred floating-surface focus if the user interacts before an unrelated surface closes', async () => {
    const session = makeSession(projectB)
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))

    const unregister = registerFloatingSurface()
    try {
      await React.act(async () => {
        expect(await switchWorkspace(projectB)).toBe(true)
      })
      // User clicks or presses a key while the unrelated surface is still open.
      window.dispatchEvent(new Event('pointerdown'))
    } finally {
      unregister()
    }

    await flushFrames()
    expect(document.activeElement).not.toBe(session.input.textareaRef.current?.element)
  })

  it('does not let CompanySpaceDialog restore previous focus after switching projects, but still restores on cancel', async () => {
    const session = makeSession(projectB)
    const trigger = document.body.appendChild(document.createElement('button'))

    await React.act(async () =>
      root.render(
        <>
          <AgentComposerHarness session={session} />
          <CompanySpaceDialog />
        </>,
      ),
    )

    // Cancel without switching -> restores focus to trigger.
    trigger.focus()
    await React.act(async () => {
      useFixedSpacesStore.setState({ setup: { section: 'overview', generation: 1 } })
    })
    await React.act(async () => {
      useFixedSpacesStore.setState({ setup: null })
    })
    expect(document.activeElement).toBe(trigger)

    // Switch project while dialog is open, then close -> focuses composer instead of trigger.
    trigger.focus()
    await React.act(async () => {
      useFixedSpacesStore.setState({ setup: { section: 'overview', generation: 2 } })
    })
    await React.act(async () => {
      expect(await switchWorkspace(projectB)).toBe(true)
    })
    await React.act(async () => {
      useFixedSpacesStore.setState({ setup: null })
    })
    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })

  it('cancels stale outgoing composer focus frames when deferring focus behind an open floating surface', async () => {
    const session = makeSession(projectB)
    const modalInput = document.body.appendChild(document.createElement('input'))
    await React.act(async () => root.render(<AgentComposerHarness session={session} />))

    // Stale scheduled focus from the outgoing workspace is still queued.
    scheduleAgentComposerFocus()
    const unregister = registerFloatingSurface()
    modalInput.focus()
    try {
      await React.act(async () => {
        expect(await switchWorkspace(projectB)).toBe(true)
      })
      await flushFrames()
      // Stale frame was cancelled: must not steal focus from the open surface or cancel our deferred focus.
      expect(document.activeElement).toBe(modalInput)
    } finally {
      modalInput.remove()
      unregister()
    }

    await flushFrames()
    expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  })
})
